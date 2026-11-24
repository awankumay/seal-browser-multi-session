import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionSpec } from "@seal-msb/shared";
import { loadConfig } from "../../src/config.js";
import {
  ContainerSessionDriver,
  buildRunArgs,
  podChromiumArgs,
} from "../../src/runtime/containerSession.js";
import { tempDir } from "../helpers/fakes.js";

const base = {
  ADMIN_USERNAME: "a",
  ADMIN_PASSWORD_HASH: "scrypt:1024:8:1:AAAA:AAAA",
  SESSION_SECRET: "x".repeat(40),
  NODE_ENV: "test",
};
const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({
  planId: "low",
  tier: "low",
  render: "software",
  cpuCores: 2,
  memoryMb: 1024,
  width: 1280,
  height: 720,
  fps: 15,
  guaranteed: false,
  ...over,
});
const input = {
  sessionId: "s1",
  profileDir: "/data/sessions/s1/profile",
  runtimeDir: "/run/seal-msb/s1",
  width: 1280,
  height: 720,
  depth: 24,
  user: "1001:1001",
  chromiumArgs: ["--x", "https://game.example/"],
};

/** Value following a flag (all occurrences). */
const after = (args: string[], flag: string) =>
  args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));

describe("session container arguments", () => {
  const cfg = loadConfig({ ...base, SESSION_RUNTIME: "container" }).container;

  it("drops privileges and mounts only the session profile and runtime directory", () => {
    const args = buildRunArgs(cfg, { ...input, spec: null });
    expect(args.slice(0, 4)).toEqual(["run", "--rm", "--name", "msb-s1"]);
    expect(after(args, "--cap-drop")).toEqual(["ALL"]);
    expect(after(args, "--security-opt")).toEqual(["no-new-privileges"]);
    expect(args).toContain("--read-only");
    expect(after(args, "--user")).toEqual(["1001:1001"]);
    expect(after(args, "--pids-limit")).toEqual(["1024"]);
    expect(after(args, "-v")).toEqual([
      "/data/sessions/s1/profile:/profile:rw",
      "/run/seal-msb/s1:/run/session:rw",
    ]);
    expect(args).not.toContain("--privileged");
    expect(args).not.toContain("--device");
    // No package: no CPU/memory limits, only the process limit.
    expect(args).not.toContain("--cpus");
    expect(args.slice(-3)).toEqual([
      "seal-msb-session:latest",
      "--x",
      "https://game.example/",
    ]);
  });

  it("turns the package into CPU, memory and GPU limits", () => {
    const low = buildRunArgs(cfg, { ...input, fps: 15, spec: spec() });
    expect(after(low, "--cpus")).toEqual(["2"]);
    expect(after(low, "--memory")).toEqual(["1024m"]);
    expect(after(low, "--memory-swap")).toEqual(["1024m"]);
    expect(after(low, "--cpu-shares")).toEqual(["512"]);
    expect(after(low, "-e")).toContain("MSB_FPS=15");

    const high = buildRunArgs(cfg, {
      ...input,
      spec: spec({ render: "gpu", guaranteed: true, memoryMb: 2048 }),
      gpuGroup: 109,
    });
    expect(after(high, "--cpu-shares")).toEqual(["2048"]);
    expect(after(high, "--device")).toEqual(["/dev/dri"]);
    expect(after(high, "--group-add")).toEqual(["109"]);
  });

  it("honours the OCI runtime, seccomp profile and network settings", () => {
    const c = loadConfig({
      ...base,
      SESSION_CONTAINER_OCI_RUNTIME: "runsc",
      SESSION_CONTAINER_SECCOMP: "/etc/seal-msb/seccomp.json",
      SESSION_CONTAINER_NETWORK: "msb-egress",
    }).container;
    const args = buildRunArgs(c, { ...input, spec: null });
    expect(after(args, "--runtime")).toEqual(["runsc"]);
    expect(after(args, "--security-opt")).toEqual([
      "no-new-privileges",
      "seccomp=/etc/seal-msb/seccomp.json",
    ]);
    expect(after(args, "--network")).toEqual(["msb-egress"]);
    expect(() =>
      loadConfig({ ...base, SESSION_CONTAINER_NETWORK: "host; rm -rf /" }),
    ).toThrow();
  });

  it("runs Chromium without debugging ports and with the profile inside the pod", () => {
    const browser = loadConfig({
      ...base,
      CHROMIUM_EXTRA_ARGS: "--remote-debugging-port=9222 --lang=id",
    }).browser;
    const args = podChromiumArgs(browser, {
      width: 1280,
      height: 720,
      webglMode: "swiftshader",
      startUrl: "https://game.example/",
    });
    expect(args).toContain("--user-data-dir=/profile");
    expect(args).toContain("--no-sandbox");
    expect(args).toContain("--lang=id");
    expect(args.some((a) => a.startsWith("--remote-debugging"))).toBe(false);
    expect(args.at(-1)).toBe("https://game.example/");
  });

  it("sends all traffic through the egress proxy when one is set", () => {
    const config = loadConfig({
      ...base,
      SESSION_EGRESS_PROXY: "http://msb-egress:3128",
    });
    const args = podChromiumArgs(
      config.browser,
      { width: 1280, height: 720, startUrl: "https://game.example/" },
      config.container.egressProxy,
    );
    expect(args).toContain("--proxy-server=http://msb-egress:3128");
    expect(args).toContain("--proxy-bypass-list=<-loopback>");
    expect(args).toContain(
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    );
    expect(
      podChromiumArgs(config.browser, {
        width: 1280,
        height: 720,
        startUrl: "https://game.example/",
      }).some((a) => a.startsWith("--proxy")),
    ).toBe(false);
    expect(() =>
      loadConfig({ ...base, SESSION_EGRESS_PROXY: "socks5://x:1080" }),
    ).toThrow(/SESSION_EGRESS_PROXY/);
  });
});

/**
 * A stand-in for the docker CLI: `run` creates the VNC socket in the mounted runtime
 * directory and stays up until `stop`; every call is appended to calls.log.
 */
function fakeCli(dir: string): string {
  const file = path.join(dir, "fake-docker.mjs");
  writeFileSync(
    file,
    `#!/usr/bin/env node
import fs from 'node:fs';
const dir = ${JSON.stringify(dir)};
const [cmd, ...rest] = process.argv.slice(2);
fs.appendFileSync(dir + '/calls.log', JSON.stringify([cmd, ...rest]) + '\\n');
if (cmd === 'run') {
  const mount = rest[rest.findIndex((a, i) => rest[i - 1] === '-v' && a.endsWith(':/run/session:rw'))];
  fs.writeFileSync(mount.split(':')[0] + '/vnc.sock', '');
  fs.writeFileSync(dir + '/run.pid', String(process.pid));
  process.on('SIGTERM', () => process.exit(0));
  setInterval(() => {}, 1000);
} else if (cmd === 'stop') {
  try { process.kill(Number(fs.readFileSync(dir + '/run.pid', 'utf8')), 'SIGTERM'); } catch {}
} else if (cmd === 'inspect') {
  console.log('4242');
}
`,
  );
  chmodSync(file, 0o755);
  return file;
}

describe("ContainerSessionDriver", () => {
  it("starts one pod per session, exposes its VNC socket and removes it on stop", async () => {
    const dir = tempDir();
    const config = loadConfig({
      ...base,
      SESSION_RUNTIME: "container",
      SESSION_CONTAINER_CLI: fakeCli(dir),
      SESSION_CONTAINER_USER: "1001",
    });
    const driver = new ContainerSessionDriver(config.container, config);
    const runtimeDir = path.join(dir, "run", "s1");
    const closes: string[] = [];
    const display = await driver.display.start(
      {
        sessionId: "s1",
        displayNumber: 100,
        width: 1280,
        height: 720,
        depth: 24,
        fps: 15,
        runtimeDir,
        timeoutMs: 5000,
      },
      { onFatalExit: () => undefined, onLog: () => undefined },
    );
    expect(display.vncSocketPath()).toBeNull();
    const browser = await driver.browser.launch(
      {
        sessionId: "s1",
        mode: "playwright",
        profileDir: path.join(dir, "profiles", "s1"),
        startUrl: "https://game.example/",
        env: display.env,
        width: 1280,
        height: 720,
        spec: spec(),
        startTimeoutMs: 5000,
        navigationTimeoutMs: 5000,
      },
      {
        onUnexpectedClose: (why) => closes.push(why),
        onNavigate: () => undefined,
        onLog: () => undefined,
      },
    );
    expect(display.vncSocketPath()).toBe(path.join(runtimeDir, "vnc.sock"));
    expect(display.pids()).toEqual([4242]);
    expect(browser.controllable).toBe(false);

    await browser.close(2000);
    await display.stop();
    expect(display.vncSocketPath()).toBeNull();
    expect(existsSync(path.join(runtimeDir, "vnc.sock"))).toBe(false);
    expect(closes).toEqual([]);

    const calls = readFileSync(path.join(dir, "calls.log"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as string[]);
    expect(calls.map((c) => c[0])).toEqual([
      "rm",
      "run",
      "inspect",
      "stop",
      "rm",
    ]);
    const run = calls[1]!;
    expect(after(run, "--user")).toEqual(["1001:1001"]);
    expect(after(run, "--memory")).toEqual(["1024m"]);
  });

  it("reports a pod that dies on its own as an unexpected close", async () => {
    const dir = tempDir();
    const config = loadConfig({
      ...base,
      SESSION_CONTAINER_CLI: fakeCli(dir),
      SESSION_CONTAINER_USER: "1001",
    });
    const driver = new ContainerSessionDriver(config.container, config);
    const runtimeDir = path.join(dir, "run", "s2");
    await driver.display.start(
      {
        sessionId: "s2",
        displayNumber: 101,
        width: 1280,
        height: 720,
        depth: 24,
        runtimeDir,
        timeoutMs: 5000,
      },
      { onFatalExit: () => undefined, onLog: () => undefined },
    );
    const closed = new Promise<string>(
      (resolve) =>
        void driver.browser.launch(
          {
            sessionId: "s2",
            mode: "manual",
            profileDir: path.join(dir, "p2"),
            startUrl: "https://game.example/",
            env: {},
            width: 1280,
            height: 720,
            startTimeoutMs: 5000,
            navigationTimeoutMs: 5000,
          },
          {
            onUnexpectedClose: resolve,
            onNavigate: () => undefined,
            onLog: () => undefined,
          },
        ),
    );
    await new Promise((r) => setTimeout(r, 300));
    process.kill(
      Number(readFileSync(path.join(dir, "run.pid"), "utf8")),
      "SIGTERM",
    );
    expect(await closed).toMatch(/container exit/);
  });
});

describe("ContainerSessionDriver with encrypted profiles", () => {
  it("mounts the plaintext profile from the runtime dir and seals it on stop", async () => {
    const dir = tempDir();
    const config = loadConfig({
      ...base,
      SESSION_CONTAINER_CLI: fakeCli(dir),
      SESSION_CONTAINER_USER: "1001",
      PROFILE_MASTER_KEY: "ab".repeat(32),
    });
    const driver = new ContainerSessionDriver(config.container, config);
    const runtimeDir = path.join(dir, "run", "s3");
    const profileDir = path.join(dir, "sessions", "s3", "profile");
    mkdirSync(path.join(profileDir, "Default"), { recursive: true });
    writeFileSync(path.join(profileDir, "Default", "Cookies"), "secret-cookie");
    const display = await driver.display.start(
      { sessionId: "s3", displayNumber: 102, width: 1280, height: 720, depth: 24, runtimeDir, timeoutMs: 5000 },
      { onFatalExit: () => undefined, onLog: () => undefined },
    );
    const browser = await driver.browser.launch(
      { sessionId: "s3", mode: "manual", profileDir, startUrl: "https://game.example/", env: {}, width: 1280, height: 720, startTimeoutMs: 5000, navigationTimeoutMs: 5000 },
      { onUnexpectedClose: () => undefined, onNavigate: () => undefined, onLog: () => undefined },
    );
    const run = readFileSync(path.join(dir, "calls.log"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as string[])
      .find((c) => c[0] === "run")!;
    expect(after(run, "-v")[0]).toBe(`${path.join(runtimeDir, "profile")}:/profile:rw`);
    expect(existsSync(profileDir)).toBe(false);
    expect(readFileSync(path.join(runtimeDir, "profile", "Default", "Cookies"), "utf8")).toBe("secret-cookie");

    await browser.close(2000);
    await display.stop();
    expect(existsSync(path.join(runtimeDir, "profile"))).toBe(false);
    const sealed = readFileSync(path.join(dir, "sessions", "s3", "profile.sealed"));
    expect(sealed.includes(Buffer.from("secret-cookie"))).toBe(false);
  });
});

describe("ContainerSessionDriver with a UID per tenant", () => {
  it("runs each tenant's pods as that tenant's own host user and gives it the profile", async () => {
    if ((process.getuid?.() ?? -1) !== 0) return; // chown to another UID needs root
    const dir = tempDir();
    const config = loadConfig({
      ...base,
      DATA_DIR: path.join(dir, "data"),
      SESSION_CONTAINER_CLI: fakeCli(dir),
      SESSION_TENANT_UID_BASE: "300000",
      PROFILE_MASTER_KEY: "cd".repeat(32),
    });
    const driver = new ContainerSessionDriver(config.container, config);
    const users: string[] = [];
    for (const [sid, tenant] of [["a1", "tenant-a"], ["b1", "tenant-b"], ["a2", "tenant-a"]] as const) {
      const runtimeDir = path.join(dir, "run", sid);
      const display = await driver.display.start(
        { sessionId: sid, displayNumber: 110, width: 1280, height: 720, depth: 24, runtimeDir, timeoutMs: 5000 },
        { onFatalExit: () => undefined, onLog: () => undefined },
      );
      const browser = await driver.browser.launch(
        { sessionId: sid, tenantId: tenant, mode: "manual", profileDir: path.join(dir, "sessions", sid, "profile"), startUrl: "https://game.example/", env: {}, width: 1280, height: 720, startTimeoutMs: 5000, navigationTimeoutMs: 5000 },
        { onUnexpectedClose: () => undefined, onNavigate: () => undefined, onLog: () => undefined },
      );
      const st = statSync(path.join(runtimeDir, "profile"));
      users.push(`${st.uid}:${st.gid}`);
      const run = readFileSync(path.join(dir, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]).filter((c) => c[0] === "run").at(-1)!;
      expect(after(run, "--user")).toEqual([users.at(-1)]);
      await browser.close(2000);
      await display.stop();
    }
    expect(users).toEqual(["300000:300000", "300001:300001", "300000:300000"]);
    expect(JSON.parse(readFileSync(path.join(dir, "data", "tenant-uids.json"), "utf8"))).toEqual({ "tenant-a": 300000, "tenant-b": 300001 });
  });
});

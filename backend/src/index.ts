import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { ManualBrowserDriver, ModeBrowserDriver } from './browser/manualBrowser.js';
import { PlaywrightBrowserDriver } from './browser/playwrightBrowser.js';
import { XvfbDisplayDriver } from './display/xvfbDisplay.js';
import { ContainerSessionDriver } from './runtime/containerSession.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function readVersion(): string {
  try {
    return (JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
}

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env, readVersion());
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(78); // EX_CONFIG: systemd will not hammer-restart a misconfigured service
    }
    throw err;
  }
  if (!config.paths.frontendDist) config.paths.frontendDist = path.resolve(here, '..', '..', 'frontend', 'dist');
  const logger = createLogger(config.logLevel);
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    logger.warn('Running as root is not supported for production; use the dedicated service user (see docs/installation.md)');
  }

  const pods = config.sessionRuntime === 'container' ? new ContainerSessionDriver(config.container, config) : null;
  if (pods) logger.info({ image: config.container.image, network: config.container.network, egressProxy: config.container.egressProxy ?? null }, 'sessions run in containers (SESSION_RUNTIME=container)');
  if (pods) {
    // Sessions cannot start without a working profile key: say so now, not at the first start.
    await pods
      .checkProfileKeys()
      .then((kid) => kid && logger.info({ kid, kms: config.container.vault ? 'vault' : 'local' }, 'profile encryption key ready'))
      .catch((err: Error) => logger.error({ err: err.message }, 'profile encryption key is not usable: sessions will fail to start until this is fixed'));
    if (config.container.tenantUidBase > 0) logger.info({ base: config.container.tenantUidBase }, 'session pods run with a host UID per tenant');
  }
  if (pods && config.mode === 'saas' && !config.container.egressProxy) {
    logger.warn('SESSION_EGRESS_PROXY is not set: session pods can reach any address their network allows (see deploy/egress)');
  }
  const instance = await buildApp({
    config,
    logger,
    displayDriver: pods?.display ?? new XvfbDisplayDriver(config.display),
    browserDriver:
      pods?.browser ??
      new ModeBrowserDriver({
        playwright: new PlaywrightBrowserDriver(config.browser),
        manual: new ManualBrowserDriver(config.browser),
      }),
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      logger.error('graceful shutdown timed out; exiting');
      process.exit(1);
    }, config.browser.shutdownTimeoutMs + 10_000);
    force.unref();
    try {
      await instance.close();
      logger.info('shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));

  await instance.app.listen({ host: config.host, port: config.port });
  logger.info({ host: config.host, port: config.port, maxSessions: config.maxSessions, gameUrl: config.gameUrl }, 'Seal Miriel multi-session browser listening');
  if (!['127.0.0.1', '::1', 'localhost'].includes(config.host)) {
    logger.warn({ host: config.host }, 'HOST is not loopback: make sure a firewall/reverse proxy protects this port');
  }
  void instance.manager.restoreOnBoot();
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

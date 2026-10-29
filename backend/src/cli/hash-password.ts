/**
 * Generate ADMIN_PASSWORD_HASH. Reads the password from stdin (no echo when
 * interactive) so it never appears in shell history or the process list.
 *   npm run hash-password            (interactive)
 *   printf '%s' "$PW" | npm run -s hash-password
 */
import { hashPassword } from '../auth/password.js';

async function readPassword(): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  const ask = (prompt: string) =>
    new Promise<string>((resolve) => {
      process.stderr.write(prompt);
      let value = '';
      stdin.setRawMode(true);
      stdin.resume();
      stdin.setEncoding('utf8');
      const onData = (ch: string) => {
        for (const c of ch) {
          if (c === '\r' || c === '\n') {
            stdin.setRawMode(false);
            stdin.pause();
            stdin.off('data', onData);
            process.stderr.write('\n');
            resolve(value);
            return;
          }
          if (c === '\u0003') process.exit(130);
          if (c === '\u007f') value = value.slice(0, -1);
          else value += c;
        }
      };
      stdin.on('data', onData);
    });
  const a = await ask('New admin password (min 12 chars): ');
  const b = await ask('Repeat password: ');
  if (a !== b) {
    console.error('Passwords do not match');
    process.exit(1);
  }
  return a;
}

const password = await readPassword();
try {
  process.stdout.write(`${await hashPassword(password)}\n`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

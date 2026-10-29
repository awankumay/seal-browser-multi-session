/** Validate the environment (e.g. /etc/seal-msb/seal-msb.env) without starting anything. */
import { ConfigError, loadConfig } from '../config.js';

try {
  const c = loadConfig(process.env);
  console.log('Configuration OK');
  console.log(`  listen        ${c.host}:${c.port}`);
  console.log(`  game URL      ${c.gameUrl}`);
  console.log(`  max sessions  ${c.maxSessions}`);
  console.log(`  data dir      ${c.paths.data}`);
  console.log(`  log dir       ${c.paths.logs}`);
  console.log(`  cookie secure ${c.auth.cookieSecure}`);
  console.log(`  sandbox       ${c.browser.sandbox}`);
  console.log(`  automation    ${c.automation.enabled ? `enabled (${c.automation.allowedRoutines.join(', ') || 'no routines'})` : 'disabled'}`);
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

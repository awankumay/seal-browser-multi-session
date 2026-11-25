import { describe, expect, it } from 'vitest';
import { ConfigError, isAllowedStartUrl, loadConfig } from '../../src/config.js';

const base = {
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD_HASH: 'scrypt:1024:8:1:c2FsdA==:aGFzaA==',
  SESSION_SECRET: 'y'.repeat(40),
};

describe('configuration', () => {
  it('applies safe defaults', () => {
    const c = loadConfig(base);
    expect(c.host).toBe('127.0.0.1');
    expect(c.maxSessions).toBe(2);
    expect(c.gameUrl).toBe('https://seal-miriel.my.id/');
    expect(c.auth.cookieSecure).toBe(true);
    expect(c.browser.sandbox).toBe(true);
    expect(c.automation.enabled).toBe(false);
    expect(c.allowedStartOrigins).toEqual(['https://seal-miriel.my.id']);
  });

  it('treats empty variables as unset', () => {
    const c = loadConfig({ ...base, MAX_SESSIONS: '', AUTO_STOP_ON_MEMORY_PERCENT: '' });
    expect(c.maxSessions).toBe(2);
    expect(c.resources.autoStopOnMemoryPercent).toBeNull();
  });

  it('names the app from APP_NAME, defaulting to Seal Miriel Sessions', () => {
    expect(loadConfig(base).appName).toBe('Seal Miriel Sessions');
    expect(loadConfig({ ...base, APP_NAME: ' ' }).appName).toBe('Seal Miriel Sessions');
    expect(loadConfig({ ...base, APP_NAME: ' Guild Kita ' }).appName).toBe('Guild Kita');
    expect(() => loadConfig({ ...base, APP_NAME: 'x'.repeat(41) })).toThrow(ConfigError);
  });

  it('allows up to four sessions and more only up to the hard cap', () => {
    expect(loadConfig({ ...base, MAX_SESSIONS: '4' }).maxSessions).toBe(4);
    expect(() => loadConfig({ ...base, MAX_SESSIONS: '9' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, MAX_SESSIONS: '0' })).toThrow(ConfigError);
  });

  it('rejects missing secrets without echoing values', () => {
    try {
      loadConfig({ ADMIN_USERNAME: 'admin', ADMIN_PASSWORD_HASH: 'hunter2', SESSION_SECRET: 'short-secret-value' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const msg = (err as Error).message;
      expect(msg).toContain('ADMIN_PASSWORD_HASH');
      expect(msg).toContain('SESSION_SECRET');
      expect(msg).not.toContain('hunter2');
      expect(msg).not.toContain('short-secret-value');
    }
  });

  it('refuses insecure cookies in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/);
    expect(loadConfig({ ...base, NODE_ENV: 'development', COOKIE_SECURE: 'false' }).auth.cookieSecure).toBe(false);
  });

  it('restricts start URLs to allowed origins', () => {
    const c = loadConfig({ ...base, ALLOWED_START_ORIGINS: 'https://example.org' });
    expect(isAllowedStartUrl(c, 'https://seal-miriel.my.id/play?x=1')).toBe(true);
    expect(isAllowedStartUrl(c, 'https://example.org/a')).toBe(true);
    expect(isAllowedStartUrl(c, 'https://evil.example/')).toBe(false);
    expect(isAllowedStartUrl(c, 'file:///etc/passwd')).toBe(false);
    expect(isAllowedStartUrl(c, 'javascript:alert(1)')).toBe(false);
  });
});

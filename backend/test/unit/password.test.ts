import { describe, expect, it } from 'vitest';
import { hashPassword, safeEqual, verifyPassword } from '../../src/auth/password.js';

describe('password hashing', () => {
  it('hashes with scrypt and verifies', async () => {
    const hash = await hashPassword('a long enough password', { N: 1024 });
    expect(hash).toMatch(/^scrypt:1024:8:1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword('a long enough password', hash)).toBe(true);
    expect(await verifyPassword('a long enough passworD', hash)).toBe(false);
  });

  it('uses a random salt', async () => {
    const a = await hashPassword('a long enough password', { N: 1024 });
    const b = await hashPassword('a long enough password', { N: 1024 });
    expect(a).not.toBe(b);
  });

  it('rejects short passwords', async () => {
    await expect(hashPassword('short')).rejects.toThrow(/at least 12/);
  });

  it('rejects malformed or hostile stored hashes', async () => {
    expect(await verifyPassword('x', 'plain-text')).toBe(false);
    expect(await verifyPassword('x', 'scrypt:abc:8:1:AA==:AA==')).toBe(false);
    expect(await verifyPassword('x', `scrypt:${2 ** 24}:8:1:AA==:AA==`)).toBe(false);
  });

  it('compares strings in constant time', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

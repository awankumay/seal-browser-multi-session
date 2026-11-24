import type { Db } from '../db/db.js';
import type { AdminSession, LoginDeviceInfo, LoginPersistence } from './adminSessions.js';

interface Row {
  id_hash: string;
  username: string;
  principal: unknown;
  csrf_token: string;
  created_at: Date | string;
  expires_at: Date | string;
  device: unknown;
}

/** Logins of one realm in PostgreSQL (migration 3). Only the hash of the cookie value is stored. */
export function pgLogins<P extends { userId: string }>(db: Db, realm: 'customer' | 'superadmin'): LoginPersistence<P> {
  return {
    async load() {
      const rows = await db.query<Row>('SELECT id_hash, username, principal, csrf_token, created_at, expires_at, device FROM login_sessions WHERE realm = $1', [realm]);
      return rows.map((r) => ({
        idHash: r.id_hash,
        session: {
          username: r.username,
          principal: (typeof r.principal === 'string' ? JSON.parse(r.principal) : r.principal) as P,
          csrfToken: r.csrf_token,
          createdAt: new Date(r.created_at).getTime(),
          expiresAt: new Date(r.expires_at).getTime(),
          ...(r.device ? { device: (typeof r.device === 'string' ? JSON.parse(r.device) : r.device) as LoginDeviceInfo } : {}),
        },
      }));
    },
    async save(idHash: string, s: AdminSession<P>) {
      await db.query(
        'INSERT INTO login_sessions (id_hash, realm, user_id, username, principal, csrf_token, created_at, expires_at, device) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (id_hash) DO NOTHING',
        [idHash, realm, s.principal.userId, s.username, JSON.stringify(s.principal), s.csrfToken, new Date(s.createdAt).toISOString(), new Date(s.expiresAt).toISOString(), s.device ? JSON.stringify(s.device) : null],
      );
    },
    async delete(idHash: string) {
      await db.query('DELETE FROM login_sessions WHERE id_hash = $1', [idHash]);
    },
  };
}

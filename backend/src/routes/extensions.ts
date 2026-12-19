import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { extensionIdSchema, extensionTelegramSchema, type ExtensionsResponse } from '@seal-msb/shared';
import { HttpError, parseOrThrow } from '../errors.js';
import { EXTENSION_MAX_UPLOAD_BYTES, ExtensionError, type ExtensionStore } from '../extensions/store.js';
import type { SessionManager } from '../sessions/manager.js';

const idParams = z.object({ id: extensionIdSchema }).strict();

export function extensionRoutes(app: FastifyInstance, deps: { extensions: ExtensionStore; manager: SessionManager }): void {
  const { extensions, manager } = deps;
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ExtensionError) throw new HttpError(err.status, err.status === 404 ? 'NOT_FOUND' : 'BAD_EXTENSION', err.message);
      throw err;
    }
  };
  const body = (): ExtensionsResponse => ({ extensions: extensions.list(), telegram: extensions.telegramInfo(), maxUploadBytes: EXTENSION_MAX_UPLOAD_BYTES });

  app.get('/api/extensions', async () => body());

  // Not under /api/extensions/, where an extension named "Telegram" would have the same path.
  app.put('/api/extension-config/telegram', async (req) => {
    const telegram = parseOrThrow(extensionTelegramSchema, req.body);
    await wrap(() => extensions.setTelegram(telegram));
    return body();
  });
  app.delete('/api/extension-config/telegram', async () => {
    await wrap(() => extensions.setTelegram(null));
    return body();
  });

  // The ZIP is sent as the raw request body (no multipart parser needed).
  app.register(async (scope) => {
    scope.addContentTypeParser(['application/zip', 'application/x-zip-compressed', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: EXTENSION_MAX_UPLOAD_BYTES }, (_req, buf, done) =>
      done(null, buf),
    );
    scope.post('/api/extensions', { bodyLimit: EXTENSION_MAX_UPLOAD_BYTES }, async (req, reply) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'BAD_EXTENSION', 'Kirim ZIP extension sebagai body request (content-type application/zip)');
      const zip = req.body;
      const { extension, updated } = await wrap(() => extensions.install(zip));
      req.log.info({ extension: extension.id, version: extension.version, updated }, 'extension uploaded');
      return reply.code(updated ? 200 : 201).send({ extension, updated });
    });
  });

  app.delete('/api/extensions/:id', async (req) => {
    const { id } = parseOrThrow(idParams, req.params);
    await wrap(() => extensions.remove(id));
    await manager.forgetExtension(id);
    return { ok: true };
  });
}

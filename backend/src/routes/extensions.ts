import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ExtensionsResponse } from '@seal-msb/shared';
import { HttpError, parseOrThrow } from '../errors.js';
import { EXTENSION_MAX_UPLOAD_BYTES, ExtensionError, type ExtensionStore } from '../extensions/store.js';

const idParams = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/) }).strict();
const patchBody = z.object({ enabled: z.boolean() }).strict();

export function extensionRoutes(app: FastifyInstance, deps: { extensions: ExtensionStore }): void {
  const { extensions } = deps;
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ExtensionError) throw new HttpError(err.status, err.status === 404 ? 'NOT_FOUND' : 'BAD_EXTENSION', err.message);
      throw err;
    }
  };
  const body = (): ExtensionsResponse => ({ extensions: extensions.list(), maxUploadBytes: EXTENSION_MAX_UPLOAD_BYTES });

  app.get('/api/extensions', async () => body());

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

  app.patch('/api/extensions/:id', async (req) => {
    const { id } = parseOrThrow(idParams, req.params);
    const { enabled } = parseOrThrow(patchBody, req.body ?? {});
    return wrap(() => extensions.setEnabled(id, enabled));
  });

  app.delete('/api/extensions/:id', async (req) => {
    const { id } = parseOrThrow(idParams, req.params);
    await wrap(() => extensions.remove(id));
    return { ok: true };
  });
}

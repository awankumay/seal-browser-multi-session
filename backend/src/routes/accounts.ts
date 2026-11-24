import type { FastifyInstance } from 'fastify';
import { acceptInviteSchema, forgotPasswordSchema, registerSchema, resetPasswordSchema, tokenSchema } from '@seal-msb/shared';
import type { AppConfig } from '../config.js';
import { HttpError, parseOrThrow } from '../errors.js';
import type { AccountService } from '../accounts/accounts.js';
import type { AdminSessionStore } from '../auth/adminSessions.js';
import type { PlanService } from '../plans/plans.js';

/** SaaS self-service: register, verify e-mail, forgot/reset password, accept invite. All public and rate limited. */
export function accountRoutes(app: FastifyInstance, config: AppConfig, accounts: AccountService, logins: AdminSessionStore, plans: PlanService): void {
  const limited = { policy: 'public' as const, rateLimit: { max: config.auth.loginRateLimitMax, timeWindow: config.auth.loginRateLimitWindowMs } };

  app.post('/api/auth/register', { config: limited }, async (req, reply) => {
    // Sign-up can be closed (REGISTRATION_ENABLED=false): customers then come in by invite.
    if (!config.saas.registration) throw new HttpError(404, 'REGISTRATION_CLOSED', 'Pendaftaran publik ditutup. Minta undangan ke admin.');
    await accounts.register(parseOrThrow(registerSchema, req.body ?? {}), req.ip);
    // Same answer for new and existing e-mails.
    return reply.code(202).send({ ok: true });
  });

  app.post('/api/auth/verify-email', { config: limited }, async (req) => {
    const { tenantId } = await accounts.verifyEmail(parseOrThrow(tokenSchema, req.body ?? {}).token, req.ip);
    // New tenants start with one Trial slot (TRIAL_HOURS); given once per tenant.
    if (tenantId) await plans.grantTrial(tenantId);
    return { ok: true };
  });

  app.post('/api/auth/forgot-password', { config: limited }, async (req, reply) => {
    await accounts.forgotPassword(parseOrThrow(forgotPasswordSchema, req.body ?? {}).email, req.ip);
    return reply.code(202).send({ ok: true });
  });

  app.post('/api/auth/reset-password', { config: limited }, async (req) => {
    const body = parseOrThrow(resetPasswordSchema, req.body ?? {});
    const userId = await accounts.resetPassword(body.token, body.password, req.ip);
    // Every device of that user is logged out; their viewer streams close with the logins.
    logins.destroyForUser(userId);
    return { ok: true };
  });

  app.post('/api/auth/accept-invite', { config: limited }, async (req) => {
    const body = parseOrThrow(acceptInviteSchema, req.body ?? {});
    await accounts.acceptInvite(body.token, body.password, body.displayName, req.ip);
    return { ok: true };
  });
}

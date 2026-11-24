import { browserSupportsWebAuthn, startAuthentication, startRegistration, WebAuthnError } from '@simplewebauthn/browser';
import { api } from './api';

export const passkeysSupported = () => browserSupportsWebAuthn();

/** Plain-language reason a passkey prompt did not complete. */
export function passkeyErrorText(err: unknown): string {
  const name = err instanceof WebAuthnError ? (err.cause as Error | undefined)?.name : (err as Error | undefined)?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return 'Passkey dibatalkan atau waktunya habis.';
  if (name === 'InvalidStateError') return 'Passkey untuk perangkat ini sudah terdaftar.';
  if (name === 'SecurityError') return 'Passkey hanya bisa dipakai di alamat resmi layanan ini (HTTPS).';
  return (err as Error).message;
}

export async function signInWithPasskey() {
  const { flowId, options } = await api.passkeyLoginOptions();
  return api.passkeyLogin(flowId, await startAuthentication({ optionsJSON: options }));
}

export async function addPasskey(name?: string) {
  const { flowId, options } = await api.passkeyRegisterOptions();
  return api.addPasskey(flowId, await startRegistration({ optionsJSON: options }), name);
}

export async function stepUpWithPasskey() {
  const { flowId, options } = await api.stepUpPasskeyOptions();
  return api.stepUpPasskey(flowId, await startAuthentication({ optionsJSON: options }));
}

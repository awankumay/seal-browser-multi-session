/**
 * URLs can carry tokens in query strings or fragments (OAuth redirects,
 * password-reset links). Only origin + path is ever logged or shown.
 */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    // about:, data:, blob:, chrome-error: (failed navigation) etc. have no meaningful origin.
    if (u.origin === 'null') return u.protocol;
    return `${u.origin}${u.pathname}`;
  } catch {
    return null;
  }
}

/** Trim and strip control characters from strings that reach logs or the UI. */
export function safeText(text: string | null | undefined, max = 200): string | null {
  if (text == null) return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

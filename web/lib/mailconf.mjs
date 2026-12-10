// Server only. The Gmail connection's settings, all from the environment (names only here; values never in the repository):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   the OAuth client of type "Web application"
//   MAIL_REDIRECT_URI                        https, path exactly /mail/google/callback; the ONLY address Google is told to return to. It is
//                                            built from this setting, never from the request's Host header, so connecting works only on
//                                            the deployment this address points to.
//   MAIL_TOKEN_KEY (MAIL_TOKEN_KEY_VERSION, MAIL_TOKEN_KEY_V<n>)   see mailcrypto.mjs
// A missing or malformed setting is not explained: the page says "Gmail connection is not set up yet" and nothing else.
import { keyring } from './mailcrypto.mjs';

export const CALLBACK_PATH = '/mail/google/callback';
export const MAIL_SCOPE = 'openid email https://www.googleapis.com/auth/gmail.send';

// -> { ok: true, clientId, clientSecret, redirectUri, ring } or { ok: false }
export function mailConfig(env = process.env) {
  try {
    const clientId = String(env.GOOGLE_CLIENT_ID ?? '').trim();
    const clientSecret = String(env.GOOGLE_CLIENT_SECRET ?? '').trim();
    if (!clientId || !clientSecret || clientId.length > 300 || clientSecret.length > 300) return { ok: false };
    const u = new URL(String(env.MAIL_REDIRECT_URI ?? '').trim());
    if (u.protocol !== 'https:' || u.pathname !== CALLBACK_PATH || u.search || u.hash || u.username || u.password) return { ok: false };
    return { ok: true, clientId, clientSecret, redirectUri: u.href, ring: keyring(env) };
  } catch { return { ok: false }; }
}

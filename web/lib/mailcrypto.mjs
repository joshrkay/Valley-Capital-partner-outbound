// Server only. Seals and opens a principal's Gmail refresh token: AES-256-GCM with Node's built-in crypto, nothing else.
//   * the key is MAIL_TOKEN_KEY: the base64 of exactly 32 bytes (see docs/gmail-setup.md);
//   * every write uses a fresh random 12-byte IV;
//   * the principal's email (lower-cased) is the additional authenticated data, so a sealed token copied to another principal's row cannot
//     be opened;
//   * every row records the key VERSION it was sealed under. Rotation: MAIL_TOKEN_KEY_VERSION names the current key's version (default 1);
//     an older key is kept as MAIL_TOKEN_KEY_V<n> (n = its version) for as long as rows sealed under it should still open.
// Nothing here logs, and no error carries a key, a token or any part of either.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// The connection is not set up (no key, a malformed key, a missing setting, or the database part is not applied yet). Plain, and the only
// text a page shows for any of those causes.
export const NOT_SET_UP_TEXT = 'Gmail connection is not set up yet';
export class NotSetUp extends Error { constructor() { super(NOT_SET_UP_TEXT); this.name = 'NotSetUp'; } }
// A sealed token that does not open (wrong key, a changed row, a copied row). The message is fixed.
export class Unreadable extends Error { constructor() { super('The stored connection could not be opened.'); this.name = 'Unreadable'; } }

const lower = (v) => String(v ?? '').trim().toLowerCase();

// The base64 of exactly 32 bytes (44 characters, one "=" of padding). Anything else is "not set up", whatever is wrong with it.
export function parseKey(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9+/]{43}=$/.test(s)) throw new NotSetUp();
  const key = Buffer.from(s, 'base64');
  if (key.length !== 32) throw new NotSetUp();
  return key;
}

const versionOf = (v, fallback) => {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new NotSetUp();
  return n;
};

// { current: { version, key }, keyFor(version) -> Buffer | null }
export function keyring(env = process.env) {
  const current = { version: versionOf(env.MAIL_TOKEN_KEY_VERSION, 1), key: parseKey(env.MAIL_TOKEN_KEY) };
  return {
    current,
    keyFor(version) {
      if (version === current.version) return current.key;
      const old = env[`MAIL_TOKEN_KEY_V${version}`];
      if (!old) return null;
      try { return parseKey(old); } catch { return null; }
    },
  };
}

// -> { ct, iv, tag, keyVersion }: base64 text, ready for the database function.
export function seal({ ring, principal, plaintext }) {
  const aad = lower(principal);
  if (!aad || typeof plaintext !== 'string' || !plaintext) throw new Unreadable();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ring.current.key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { ct: ct.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), keyVersion: ring.current.version };
}

export function open({ ring, principal, ct, iv, tag, keyVersion }) {
  const key = ring.keyFor(Number(keyVersion));
  if (!key) throw new Unreadable();   // the key this row was sealed under is no longer configured: the principal connects again
  try {
    const ivB = Buffer.from(String(iv), 'base64'); const tagB = Buffer.from(String(tag), 'base64');
    if (ivB.length !== 12 || tagB.length !== 16) throw new Unreadable();
    const d = createDecipheriv('aes-256-gcm', key, ivB);
    d.setAAD(Buffer.from(lower(principal), 'utf8'));
    d.setAuthTag(tagB);
    return Buffer.concat([d.update(Buffer.from(String(ct), 'base64')), d.final()]).toString('utf8');
  } catch { throw new Unreadable(); }
}

// What the place modules share (Denver: src/denver.mjs; Austin: src/austin.mjs; docs/denver.md, docs/austin.md). Pure: no network, no clock, no file, no deal module. These are the
// strict readers every stored value goes through, the decision gate's reader, the shard and date helpers, and the document head and byte-cap check. Moving them here changed no
// stored Denver document and no Denver shard (test/denver-pin.test.mjs holds that).

export const UNREADABLE = 'unreadable';
// The marker for a value that is not on its closed list or does not fit its code shape (shown on the page in the app's words and counted per field in the state).
export const NOT_ON_LIST = 'not on the list';

// Text that looks like an email address or a phone number is never stored.
export const looksPersonal = (s) => /@/.test(s) || /\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/.test(s) || /\d{10,}/.test(s.replace(/[-. ()]/g, ''));

const blank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
// A text value that must fit a strict pattern. `personal: false` skips the email and phone check, for a value whose own pattern is already strict and whose shape (digits and
// dashes) the check would misread (a permit number is not a phone number).
export const text = (v, re, { upper = false, personal = true } = {}) => {
  if (blank(v)) return null;
  if (typeof v !== 'string') return UNREADABLE;
  const t = (upper ? v.trim().toUpperCase() : v.trim()).replace(/\s+/g, ' ');
  return re.test(t) && (!personal || !looksPersonal(t)) ? t : UNREADABLE;
};
// Text from the service is never stored unless it equals an entry of a closed list in the rule file; anything else is the fixed marker.
export const closedFrom = (v, list) => {
  if (blank(v)) return null;
  if (typeof v !== 'string') return UNREADABLE;
  const t = v.trim().replace(/\s+/g, ' ').toUpperCase();
  return (list ?? []).find((x) => x.toUpperCase() === t) ?? NOT_ON_LIST;
};
export const num = (v, { min = 0, max = 1e11, int = false, zeroIsNone = false } = {}) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) return UNREADABLE;
  if (zeroIsNone && v === 0) return null;
  if (v < min || v > max || (int && !Number.isInteger(v))) return UNREADABLE;
  return Math.round(v * 100) / 100;
};
export const ymd = (y, m, d) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export const validYmd = (s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; };
export const ymdOf = (x) => (x instanceof Date ? x.toISOString() : String(x)).slice(0, 10);
export const yearsBack = (now, years) => { const d = new Date(`${ymdOf(now)}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() - years); return d.toISOString().slice(0, 10); };
export const addrNumber = (v) => { if (v === null || v === undefined || v === '') return null; const s = typeof v === 'number' ? String(v) : v; return typeof s === 'string' && /^\d{1,6}$/.test(s.trim()) ? Number(s.trim()) : UNREADABLE; };
export const zip5 = (v) => { if (v === null || v === undefined || v === '') return null; const s = typeof v === 'number' ? String(v).padStart(5, '0') : v; return typeof s === 'string' && /^\d{5}(?:-?\d{4})?$/.test(s.trim()) ? s.trim().slice(0, 5) : UNREADABLE; };
export const shardName = (n) => String(n).padStart(2, '0');

// ---- The decision gate -----------------------------------------------------------------------------------------------------------------------------------
// Whether a network pull and a spike may run: config.json place.<key>, `enabled` true AND a `decided` text of the form the county sources use ("A principal's decision of
// <date>: <text>", a real calendar date, then text that is not blank). Anything else refuses before any request. No environment variable is read.
export function placeDecision(config, key, sentence) {
  const c = config?.place?.[key];
  const m = typeof c?.decided === 'string' ? /^A principal's decision of (\d{4}-\d{2}-\d{2}): (\S.*)$/s.exec(c.decided.trim()) : null;
  const decided = !!m && validYmd(m[1]);
  return c?.enabled === true && decided ? { allowed: true, reason: null } : { allowed: false, reason: sentence };
}

// ---- Stored documents ------------------------------------------------------------------------------------------------------------------------------------
export const docHead = ({ pullId, now }) => ({ schema: 1, pullId, pulledOn: ymdOf(now) });
export const sizeOf = (o) => Buffer.byteLength(JSON.stringify(o));
// The state document is sealed last: `state.bytes` becomes the size of every other document, the state itself and eight bytes of join. Returns { ok: true, bytes } or, over the
// cap, { ok: false, bytes, problem } with nothing stored. `state` carries `bytes: 0` before this call, so its own size is counted with the field in place.
export function sealBytes(docs, state, maxStoredBytes) {
  const bytes = Object.values(docs).reduce((s, d) => s + sizeOf(d), 0);
  state.bytes = bytes + sizeOf(state) + 8;
  if (state.bytes > maxStoredBytes) return { ok: false, bytes: state.bytes, problem: `this would store ${state.bytes} bytes, over the cap of ${maxStoredBytes}` };
  return { ok: true, bytes: state.bytes };
}
// A parse reason that takes more than `max` percent of the rows read means the service's shape is not what was expected. Returns a sentence or null.
export function dropShareProblem({ dropped, read, noun, reason, max }) {
  const share = read ? dropped / read * 100 : 0;
  return share > max ? `${dropped} of ${read} ${noun} (${Math.round(share * 10) / 10} percent) were dropped for an unreadable ${reason}, over the limit of ${max} percent` : null;
}

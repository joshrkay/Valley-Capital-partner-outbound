// Sourcer Workbench — input boundary (src/sourcer-workbench.mjs and the src/workbench-*.mjs tabs).
// Everything a browser posts is checked here before any module sees it: known fields only, typed, bounded in length.
// An InputError is a problem the person at the keyboard can fix (HTTP 400); anything else is a fault (HTTP 500, logged).
import { SECTORS, HOLDER_KINDS, CAPITAL_STRUCTURES } from './sourcing.mjs';
import { VETERAN_SEATS, LINKEDIN_STAGES } from './cre-veteran.mjs';

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_TEXT_CHARS = 5000;
export const MAX_NAME_CHARS = 200;
export const MAX_PRINCIPAL_NAME_CHARS = 120;   // src/market-intel.mjs and src/improve.mjs refuse a longer `by`
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const LIENS = Object.freeze(['first', 'second', 'mezzanine']);
export const NO_DATA_DIR = 'No private data folder is attached. Set OUTBOUND_DATA_DIR to your data folder (outside this repository) and restart the workbench.';

// `details` (optional) rides back to the browser in the envelope's data, e.g. the per-row problems of a refused import.
export class InputError extends Error {
  constructor(message, details = null) {
    super(message);
    this.details = details;
  }
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;   // a one-line field holds no tab, line break or other control character

export function checkField(name, rule, v) {
  if (rule.type === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new InputError(`${name} must be a non-negative number.`);
    return v;
  }
  if (rule.type === 'boolean') {
    if (typeof v !== 'boolean') throw new InputError(`${name} must be true or false.`);
    return v;
  }
  // A reference number (FDIC certificate, SEC CIK) is often typed as a number in a lead file; it is kept as text.
  const text = rule.type === 'ref' && typeof v === 'number' && Number.isFinite(v) ? String(v) : v;
  if (typeof text !== 'string') throw new InputError(`${name} must be a string.`);
  const s = text.trim();
  const max = rule.max ?? (rule.type === 'text' ? MAX_TEXT_CHARS : MAX_NAME_CHARS);
  if (s.length > max) throw new InputError(`${name} is longer than ${max} characters.`);
  if (rule.type !== 'text' && CONTROL_CHARS.test(s)) throw new InputError(`${name} must be one line of plain text.`);
  if (rule.type === 'enum' && !rule.values.includes(s)) throw new InputError(`${name} must be one of: ${rule.values.join(', ')}.`);
  if (rule.type === 'date' && !DATE_RE.test(s)) throw new InputError(`${name} must be YYYY-MM-DD.`);
  return s;
}

// Keeps only the fields the spec names; anything else in the body is dropped, never passed on.
export function validateFields(spec, body, what = 'Request body') {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError(`${what} must be a JSON object.`);
  const out = {};
  for (const [name, rule] of Object.entries(spec)) {
    const v = body[name];
    const empty = v === undefined || v === null || (typeof v === 'string' && !v.trim());
    if (empty) {
      if (rule.required) throw new InputError(`${name} is required.`);
      continue;
    }
    out[name] = checkField(name, rule, v);
  }
  return out;
}

export const SPECS = Object.freeze({
  screen: {
    sector: { type: 'enum', values: SECTORS, required: true },
    metro: { type: 'string', required: true },
    balance: { type: 'number' }, size: { type: 'number' }, noi: { type: 'number' }, occupancy: { type: 'number' }, pipOrCapex: { type: 'number' },
    lien: { type: 'enum', values: LIENS },
    capitalStructure: { type: 'enum', values: CAPITAL_STRUCTURES },
    maturityDate: { type: 'date' }, foreclosureSaleDate: { type: 'date' },
    paymentStatus: { type: 'string' },
    holderKind: { type: 'enum', values: HOLDER_KINDS },
  },
  ownership: {
    assetId: { type: 'string' }, titleEntity: { type: 'string' }, titleEvidence: { type: 'string' }, recordedLender: { type: 'string' },
    currentHolder: { type: 'string' }, holderKind: { type: 'enum', values: HOLDER_KINDS }, fdicCert: { type: 'ref' }, mergedInto: { type: 'string' },
    cmbsTrustCik: { type: 'ref' }, specialServicer: { type: 'string' }, asOf: { type: 'date' },
    foreclosedToLender: { type: 'boolean' }, sba504FirstLien: { type: 'boolean' }, fdicReceivership: { type: 'boolean' },
    hasPayoffOrNoteEndorsement: { type: 'boolean' }, hasAssignmentChainVerified: { type: 'boolean' }, hasTitleUpdate: { type: 'boolean' },
  },
  linkedin: {
    seat: { type: 'enum', values: VETERAN_SEATS, required: true },
    stage: { type: 'enum', values: LINKEDIN_STAGES },
    metro: { type: 'string', required: true },
    sector: { type: 'enum', values: [...SECTORS, 'all'] },
    targetFirstName: { type: 'string' },
    specialty: { type: 'string' },
  },
  lint: {
    text: { type: 'text', required: true },
    seat: { type: 'enum', values: VETERAN_SEATS },
    stage: { type: 'enum', values: LINKEDIN_STAGES },
  },
});

export function validateInput(kind, body) {
  const spec = SPECS[kind];
  if (!spec) throw new InputError(`Unknown request kind "${kind}".`);
  return validateFields(spec, body);
}

export function requireDataDir(dir) {
  if (!dir) throw new InputError(NO_DATA_DIR);
  return dir;
}

// The modules refuse bad input with a plain Error whose message a principal can act on; that is a 400, not a fault.
// A programming error or a file-system failure (it carries a `code`) is passed through untouched so it is logged as a 500.
export function asInputError(fn) {
  try {
    return fn();
  } catch (err) {
    const fault = !(err instanceof Error) || err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError || err instanceof SyntaxError || err.code;
    if (fault || err instanceof InputError) throw err;
    throw new InputError(err.message);
  }
}

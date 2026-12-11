// The data-room document register (docs/data-room.md). A seller's file is never copied: not into the repository, and not into the
// private data folder either. The register holds its SHA-256, its size, its name and where it was read from, and every later read
// checks the hash first. So there is one copy of an NDA document (the principal's), a figure can always be traced to the exact bytes it
// came from, and a file that has moved or changed is an error a principal can act on rather than a silently different answer.
import { readFileSync, statSync, existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, basename, extname } from 'node:path';
import { REPO, insideRepo } from './paths.mjs';
import { readJson, writeJson, audit, safeId } from './store.mjs';
import { SECTORS, HOLDER_KINDS, resolveMetro } from './sourcing.mjs';

// A real calendar day. Kept here, not imported: the deal modules are walled off from everything else (test/deals-handoff.test.mjs).
export const validYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export const DOC_KINDS = Object.freeze(['loan_tape', 't12', 'rent_roll', 'appraisal', 'str_report', 'pca', 'note', 'other']);
export const FORMAT_BY_EXTENSION = Object.freeze({ '.csv': 'csv', '.tsv': 'tsv', '.tab': 'tsv', '.txt': 'txt', '.pdf': 'pdf' });
// The Messages API takes a request of up to 32 MB, and base64 makes a PDF a third larger, so 20 MB of PDF is the most that fits.
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const DOC_ID_HEX = 12;

const plain = (x) => typeof x === 'string' && x.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(x);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const needBy = (by, what) => { if (!plain(by)) throw new Error(`Say who is ${what} (--by): a named principal.`); return by.trim(); };

export function roomDir(dir, dealId) {
  if (typeof dir !== 'string' || !dir) throw new Error('The private data folder (dir) is required.');
  if (insideRepo(dir)) throw new Error('The data folder is inside the repository. Deal documents and figures must live outside it.');
  return join(dir, 'dataroom', safeId(dealId));
}
export const registerPath = (dir, dealId) => join(roomDir(dir, dealId), 'register.json');

export function loadRegister({ dir, dealId }) {
  const reg = readJson(registerPath(dir, dealId), null);
  if (!reg) throw new Error(`No data room is open for "${dealId}". Open one first: say the sector, the metro and who holds the loan.`);
  return reg;
}

// Opens the room: what the asset is. A sector decides which documents are expected and how a rent roll is read; the metro and holder
// kind are what the handoff packet needs. Opening twice is refused, so a profile is never changed underneath figures already read.
export function openDataRoom({ dir, dealId, sector, metro, holderKind = 'bank', assetId = null, by, now = new Date(), root = REPO }) {
  const who = needBy(by, 'opening this data room');
  if (!SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use one of: ${SECTORS.join(', ')}.`);
  if (!HOLDER_KINDS.includes(holderKind)) throw new Error(`Unknown holder kind "${holderKind}". Use one of: ${HOLDER_KINDS.join(', ')}.`);
  const metroObj = resolveMetro(JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8')).metros, metro);
  if (!metroObj) throw new Error(`"${metro}" is not one of the target metros. Use a metro name or its CBSA code.`);
  if (assetId !== null && !plain(assetId)) throw new Error('assetId must be plain text (the loan or asset identifier on the seller tape).');
  const path = registerPath(dir, dealId);
  if (readJson(path, null)) throw new Error(`A data room is already open for "${dealId}".`);
  const reg = { dealId, assetId: assetId ?? dealId, sector, metro: String(metroObj.cbsa), state: metroObj.state ?? null, holderKind, openedBy: who, openedAt: now.toISOString(), documents: [], resolutions: {} };
  writeJson(path, reg);
  audit(dir, { type: 'dataroom_open', dealId, sector, metro: reg.metro, by: who });
  return reg;
}

const PDF_MAGIC = '%PDF-';

function inspectFile(file) {
  if (!plain(file)) throw new Error('Give the path of the file to register.');
  const abs = resolve(file);
  if (insideRepo(abs)) throw new Error(`${abs} is inside the repository. A seller's document must stay outside it: register it from the private folder it was saved to.`);
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`No file at ${abs}.`);
  const format = FORMAT_BY_EXTENSION[extname(abs).toLowerCase()];
  if (!format) throw new Error(`"${basename(abs)}" is not a format this reader takes. Export it as CSV, TSV or plain text (${Object.keys(FORMAT_BY_EXTENSION).join(', ')}), or supply the PDF.`);
  const size = statSync(abs).size;
  if (!size) throw new Error(`${abs} is empty.`);
  if (size > MAX_FILE_BYTES) throw new Error(`${basename(abs)} is ${size} bytes; the limit is ${MAX_FILE_BYTES}. Split it, or export the pages that matter.`);
  const bytes = readFileSync(abs);
  if (format === 'pdf' && bytes.subarray(0, PDF_MAGIC.length).toString('latin1') !== PDF_MAGIC) throw new Error(`"${basename(abs)}" is named .pdf but is not a PDF file, so it is not registered.`);
  return { path: realpathSync(abs), originalName: basename(abs), format, size: bytes.length, sha256: sha256(bytes) };
}

// Registers one document: metadata only. `asOf` is the date the document speaks to (a statement's period end, a rent roll's date,
// an appraisal's valuation date); a figure read from a document with no date is flagged, because its age cannot be judged.
// The same bytes registered again are the same document: from a new location the stored path is updated (the file moved).
export function registerDocument({ dir, dealId, file, kind, by, asOf = null, now = new Date() }) {
  const who = needBy(by, 'registering this document');
  if (!DOC_KINDS.includes(kind)) throw new Error(`Unknown document kind "${kind}". Use one of: ${DOC_KINDS.join(', ')}.`);
  if (asOf !== null && (!validYmd(asOf) || asOf > now.toISOString().slice(0, 10))) throw new Error('asOf must be a real date (YYYY-MM-DD) that is not in the future.');
  const reg = loadRegister({ dir, dealId });
  const seen = inspectFile(file);
  const id = `doc-${seen.sha256.slice(0, DOC_ID_HEX)}`;
  const existing = reg.documents.find((d) => d.sha256 === seen.sha256);
  if (existing && existing.kind !== kind) throw new Error(`This file is already registered as ${existing.kind} (${existing.id}). The same file cannot be two kinds of document.`);
  if (existing && existing.path === seen.path) return { ...existing, duplicate: true };
  const doc = existing ? { ...existing, path: seen.path, originalName: seen.originalName, relocatedBy: who, relocatedAt: now.toISOString() }
    : { id, kind, ...seen, asOf, by: who, at: now.toISOString() };
  writeJson(registerPath(dir, dealId), { ...reg, documents: existing ? reg.documents.map((d) => (d.id === doc.id ? doc : d)) : [...reg.documents, doc] });
  audit(dir, { type: existing ? 'dataroom_relocate' : 'dataroom_register', dealId, docId: doc.id, kind, by: who });
  return existing ? { ...doc, relocated: true } : doc;
}

export const listDocuments = ({ dir, dealId }) => loadRegister({ dir, dealId }).documents;

// Reads a registered document's bytes, refusing anything but the exact file that was registered.
export function loadDocument({ dir, dealId, docId }) {
  const doc = loadRegister({ dir, dealId }).documents.find((d) => d.id === docId);
  if (!doc) throw new Error(`No document "${docId}" is registered for "${dealId}".`);
  if (insideRepo(doc.path)) throw new Error(`${doc.id} points inside the repository (${doc.path}). Move the file out and register it again.`);
  if (!existsSync(doc.path)) throw new Error(`${doc.id} (${doc.originalName}, ${doc.kind}) is no longer at ${doc.path}. Put it back, or register it again from where it is now: the same file keeps its id and its figures.`);
  const bytes = readFileSync(doc.path);
  if (sha256(bytes) !== doc.sha256) throw new Error(`${doc.id} (${doc.originalName}) has changed since it was registered on ${doc.at.slice(0, 10)}: its hash no longer matches. Figures are tied to the original. Register the new version as a new document.`);
  return { doc, bytes };
}

// When two confirmed documents disagree on a field the packet carries neither value. A principal settles it here, by choosing which
// document's figure to use and saying why. The disagreement stays visible in the packet; nothing is ever picked silently.
export function resolveConflict({ dir, dealId, field, docId, by, reason, now = new Date() }) {
  const who = needBy(by, 'settling this conflict');
  if (!plain(field)) throw new Error('Name the field in conflict.');
  if (!plain(reason)) throw new Error('Say why this document is the one to use (--reason).');
  const reg = loadRegister({ dir, dealId });
  if (!reg.documents.some((d) => d.id === docId)) throw new Error(`No document "${docId}" is registered for "${dealId}".`);
  const resolution = { docId, by: who, at: now.toISOString(), reason: reason.trim() };
  writeJson(registerPath(dir, dealId), { ...reg, resolutions: { ...reg.resolutions, [field]: resolution } });
  audit(dir, { type: 'dataroom_resolve', dealId, field, docId, by: who });
  return resolution;
}

// Track 1: sequential public-source refresh, private desk snapshots, and offline seller tape parsing.
import { lstatSync, mkdirSync, readlinkSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { REPO, insideRepo } from './paths.mjs';
import { readJson, writeJson } from './store.mjs';
import { loadRules } from './rules.mjs';
import { parseCsvRows } from './csv.mjs';
import { SECTORS, HOLDER_KINDS, resolveMetro, resolveOwnershipChain, validateHandoffPacket } from './sourcing.mjs';
import { buildMorningDesk } from './sourcer-desk.mjs';
import { buildShadowNetwork } from './shadow-network.mjs';
import { runFdic } from './sources/fdic.mjs';
import { runScoring } from './score.mjs';
import { runEdgar } from './sources/edgar.mjs';
import { runEnforcement } from './sources/enforcement.mjs';
import { runOccOrders } from './sources/occorders.mjs';
import { runMergerApps } from './sources/mergerapps.mjs';
import { runFdicSales } from './sources/fdicsales.mjs';
import { runSba504 } from './sources/sba504.mjs';
import { enabledSourceIds, runnable, runNoticeSource } from './sources/notices.mjs';
import { COUNTY_SOURCES } from './counties.mjs';
import { readLoanState } from './loans.mjs';
import { lookupParcels } from './parcels.mjs';
import { buildLedger } from './sales.mjs';

export const SYNC_SOURCES = Object.freeze([
  'fdic', 'score', 'edgar', 'enforcement', 'occorders', 'mergerapps', 'fdicsales', 'sba504', 'notices', 'sales',
]);

// Only explicitly enabled real county sources run, under the existing terms and block gates.
// A refused or failed county must not prevent a later county from running.
async function refreshNotices({ dir, rules, now }) {
  const counties = rules.config.counties ?? {};
  const summary = { countiesOk: 0, countiesFailed: 0, countiesSkipped: 0, rowsRead: 0, added: 0, changed: 0 };
  for (const id of enabledSourceIds(counties)) {
    const source = Object.hasOwn(COUNTY_SOURCES, id) ? COUNTY_SOURCES[id] : null;
    try {
      if (!source || !runnable(source, { counties, now, state: readLoanState(dir).sources?.[id] }).ok) {
        summary.countiesSkipped++;
        continue;
      }
      const result = await runNoticeSource({
        dir, source, counties, now,
        parcels: (args) => lookupParcels({ ...args, counties }),
      });
      if (result.outcome === 'ok') summary.countiesOk++;
      else summary.countiesFailed++;
      summary.rowsRead += result.read ?? 0;
      summary.added += result.added ?? 0;
      summary.changed += result.changed ?? 0;
    } catch {
      summary.countiesFailed++;
    }
  }
  return { outcome: summary.countiesFailed ? 'failed' : summary.countiesOk ? 'ok' : 'skipped', summary };
}

// Reuse each adapter's own validation, source-access gates and rate limits. No force pulls,
// placeholder overrides, or activation of sources that the principal has not enabled.
const LIVE_RUNNERS = {
  fdic: ({ dir, rules, now }) => runFdic({ dir, metros: rules.metros, now }),
  score: ({ dir, rules, now }) => runScoring({ dir, buybox: rules.buybox, scoring: rules.scoring, metros: rules.metros, now }),
  edgar: ({ dir, rules, now }) => runEdgar({ dir, metros: rules.metros, buybox: rules.buybox, scoring: rules.scoring, sec: rules.config.sec, now }),
  enforcement: ({ dir, rules, now }) => runEnforcement({ dir, enforcement: rules.config.enforcement, now }),
  occorders: ({ dir, rules, now }) => runOccOrders({ dir, enforcement: rules.config.enforcement, now }),
  mergerapps: ({ dir, rules, now }) => runMergerApps({ dir, mergers: rules.config.mergers, now }),
  fdicsales: ({ dir, rules, now }) => runFdicSales({ dir, fdic: rules.config.fdic, personalDomains: rules.config.personalDomains, now }),
  sba504: ({ dir, rules, now }) => runSba504({ dir, sba504: rules.config.sba504, buybox: rules.buybox, metros: rules.metros, cacheDir: join(dir, 'cache', 'sba504'), now }),
  notices: refreshNotices,
  sales: ({ dir, rules, now }) => buildLedger({ dir, config: rules.config, now }),
};

// Counts are allowlisted even when an injected runner returns an arbitrary payload.
// No raw records, identifiers, free-text notes or exception messages enter the report.
const COUNT_KEYS = [
  'count', 'total', 'rows', 'rowsRead', 'rowsWritten', 'rowsChanged', 'records', 'items', 'banks', 'candidates', 'loans',
  'leads', 'requests', 'files', 'pages', 'filings', 'cmbsTrusts', 'loansRead', 'loansKept', 'trustErrors',
  'reports', 'servicers', 'dispositions', 'dispositionsNew', 'fieldIssues', 'actionsRead', 'orders', 'ordersNew',
  'terminations', 'terminationsNew', 'inUniverse', 'docsRead', 'docsUnreadable', 'releasesRead', 'unparsed',
  'weeks', 'applications', 'applicationsNew', 'listed', 'pagesRead', 'sales', 'salesNew', 'pdfsRead',
  'pdfsUnreadable', 'receiverships', 'matched', 'added', 'changed', 'unchanged', 'skipped', 'unlisted',
  'statusChanged', 'events', 'supported', 'unsupported', 'countiesOk', 'countiesFailed', 'countiesSkipped',
];

function countsFrom(result) {
  const counts = {};
  for (const key of COUNT_KEYS) {
    const value = result?.summary?.[key] ?? result?.counts?.[key] ?? result?.[key];
    if (Number.isSafeInteger(value) && value >= 0) counts[key] = value;
    else if (Array.isArray(value)) counts[key] = value.length;
  }
  return counts;
}

function selectedSources(only) {
  if (only === null || only === undefined) return [...SYNC_SOURCES];
  const requested = (Array.isArray(only) ? only : String(only).split(',')).map((s) => String(s).trim().toLowerCase());
  if (requested.some((id) => !SYNC_SOURCES.includes(id))) throw new Error('Unknown sourcing sync step. Choose from: ' + SYNC_SOURCES.join(', '));
  return SYNC_SOURCES.filter((id) => requested.includes(id));
}

function assertPrivatePath(path) {
  if (insideRepo(path)) throw new Error('Sourcing data directory or snapshot is inside the repository. Choose a private folder outside it.');
}

// Reject symbolic links inside adapter-owned output trees, including dangling
// ones (the existing path resolver cannot follow a not-yet-created target).
// The caller may choose an external root reached through a valid symlink.
function assertOutputTree(path) {
  assertPrivatePath(path);
  let stat;
  try { stat = lstatSync(path); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  if (stat.isSymbolicLink()) {
    assertPrivatePath(resolve(dirname(path), readlinkSync(path)));
    throw new Error('Sourcing output paths must not be symbolic links.');
  }
  if (stat.isDirectory()) for (const name of readdirSync(path)) assertOutputTree(join(path, name));
}

function snapshotPaths(dir) {
  const base = join(dir, 'sourcing');
  const paths = { desk: join(base, 'latest-desk.json'), shadow: join(base, 'latest-shadow.json'), sync: join(base, 'last-sync.json') };
  assertPrivatePath(base);
  for (const path of Object.values(paths)) {
    assertOutputTree(path);
    assertOutputTree(`${path}.tmp-${process.pid}`);
  }
  return paths;
}

function stepOutcome(result) {
  const statuses = [result?.status, result?.outcome];
  if (result?.blocked || statuses.some((s) => ['failed', 'error', 'blocked', 'suspect'].includes(s))) return 'failed';
  if (statuses.some((s) => ['skipped', 'refused', 'unconfigured'].includes(s))) return 'skipped';
  if (result?.ok === false || result?.error || result?.errors?.length) return 'failed';
  return 'ok';
}

export async function runSourcingSync({ dir, rules, only = null, dryRun = false, now = new Date(), runners = null } = {}) {
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('A private data directory is required.');
  assertPrivatePath(dir);
  const ids = selectedSources(only);
  const asOfDate = now.toISOString().slice(0, 10);
  const paths = snapshotPaths(dir);
  const report = {
    asOfDate, dryRun, plannedSteps: ids, steps: [],
    counts: { total: ids.length, ok: 0, failed: 0, skipped: 0 },
    deskCounts: null, shadowCounts: null,
  };
  if (!dryRun) {
    if (runners === null) for (const name of ['sources', 'candidates', 'paper', 'regulatory', 'sba504', 'cache', 'loans', 'sales', 'audit.jsonl']) {
      assertOutputTree(join(dir, name));
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  // An injected map is authoritative: omitted runners are skipped, never silently replaced by live calls.
  const adapters = runners ?? LIVE_RUNNERS;
  let activeRules = rules;
  for (const id of ids) {
    const step = { id, status: 'skipped', durationMs: 0, summary: {}, error: null };
    if (!dryRun) {
      const start = Date.now();
      try {
        const runner = adapters instanceof Map ? adapters.get(id) : Object.hasOwn(adapters, id) ? adapters[id] : null;
        if (typeof runner !== 'function') {
          step.error = 'No runner configured.';
        } else {
          if (runners === null && !activeRules) activeRules = loadRules();
          const result = await runner({ dir, rules: activeRules, now, asOfDate });
          step.status = stepOutcome(result);
          step.summary = countsFrom(result);
          if (step.status === 'failed') step.error = 'Adapter reported failure or suspect data; check the private source run log.';
          if (step.status === 'skipped') step.error = 'Adapter was skipped or refused by its configuration or access gate.';
        }
      } catch {
        step.status = 'failed';
        step.error = 'Adapter threw an error; check its configuration and private source run log.';
      } finally {
        step.durationMs = Math.max(0, Date.now() - start);
      }
    }
    report.steps.push(step);
    report.counts[step.status]++;
  }
  if (!dryRun) {
    assertPrivatePath(dir);
    snapshotPaths(dir);
    const shadow = buildShadowNetwork({ dir, asOfDate });
    const desk = buildMorningDesk({ dir, asOfDate });
    report.deskCounts = desk.counts;
    report.shadowCounts = { totalObservations: shadow.totalObservations, totalFirms: shadow.totalFirms, byKindCounts: shadow.byKindCounts };
    mkdirSync(join(dir, 'sourcing'), { recursive: true, mode: 0o700 });
    writeJson(paths.desk, desk);
    writeJson(paths.shadow, shadow);
    writeJson(paths.sync, report);
  }
  return report;
}

export function renderSyncReport(report) {
  const lines = [
    `Track 1 sourcing sync — ${report.asOfDate}${report.dryRun ? ' (dry run; no network or writes)' : ''}`,
    `Steps: ${report.counts.total} | OK: ${report.counts.ok} | Failed: ${report.counts.failed} | Skipped: ${report.counts.skipped}`,
    ...report.steps.map((s) => {
      const counts = Object.entries(s.summary).map(([k, n]) => `${k}=${n}`).join(', ');
      return `- ${s.id}: ${report.dryRun ? 'planned' : s.status} (${s.durationMs} ms)${counts ? ` — ${counts}` : ''}${s.error ? ` — ${s.error}` : ''}`;
    }),
  ];
  if (report.deskCounts) lines.push(`Desk: ${report.deskCounts.totalLeads} leads, ${report.deskCounts.actToday} to act on, ${report.deskCounts.ownershipDetectiveQueue} ownership checks.`);
  if (report.shadowCounts) lines.push(`Shadow network: ${report.shadowCounts.totalFirms} firms, ${report.shadowCounts.totalObservations} observations.`);
  if (!report.dryRun) lines.push('Private snapshots saved under sourcing/.');
  return lines.join('\n');
}

export { parseCsvRows };

const key = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const clean = (v) => {
  const s = String(v ?? '').trim();
  return !s || /^(?:n\/?a|not available|null|unknown|[-–—]+)$/i.test(s) ? null : s;
};

const HEADERS = {
  id: ['loan id', 'asset id', 'loan asset id', 'loan number', 'loan no', 'asset number', 'asset no', 'loan identifier', 'asset identifier', 'loan', 'id'],
  label: ['property name', 'asset name', 'collateral name', 'property', 'asset', 'name'],
  sector: ['sector', 'property type', 'sector property type', 'asset type', 'collateral type', 'property sector', 'asset class'],
  metro: ['cbsa', 'cbsa code', 'metro cbsa', 'metro city cbsa', 'metro', 'msa', 'market', 'city', 'property city'],
  balance: ['upb', 'upb usd', 'current upb', 'unpaid principal balance', 'unpaid balance', 'loan balance', 'principal balance', 'outstanding principal balance', 'outstanding balance', 'current balance', 'balance'],
  owed: ['total owed payoff', 'total owed', 'total payoff', 'payoff', 'payoff amount', 'total due', 'total debt', 'total outstanding'],
  size: ['property size', 'size', 'units keys sqft', 'units keys sqft size'],
  units: ['units', 'unit count', 'number of units', 'num units', 'total units'],
  keys: ['keys', 'key count', 'rooms', 'room count', 'number of rooms', 'number of keys', 'total keys', 'total rooms'],
  sqft: ['sqft', 'sq ft', 'sf', 'square feet', 'square footage', 'rentable sqft', 'rentable area', 'gla', 'nra'],
  noi: ['t12 noi', 'noi t12', 'ttm noi', 'noi ttm', 'trailing 12 month noi', 'net operating income t12', 'net operating income', 'noi'],
  occupancy: ['occupancy', 'occupancy pct', 'occupancy percent', 'occupancy rate', 'physical occupancy', 'occ'],
  rate: ['interest rate', 'current interest rate', 'loan rate', 'note rate', 'coupon', 'rate'],
  maturityDate: ['maturity date', 'loan maturity date', 'loan maturity', 'maturity', 'matures'],
  paymentStatus: ['payment status', 'loan status', 'performance status', 'delinquency status', 'status'],
  lien: ['lien position', 'lien priority', 'mortgage position', 'lien'],
  pipOrCapex: ['pip estimate', 'deferred capex', 'required capex', 'capex pip', 'pip capex', 'pip or capex', 'capex', 'pip', 'capital expenditures', 'property improvement plan'],
  lender: ['current holder', 'debt holder', 'note holder', 'holder', 'lender holder', 'lender name', 'lender', 'bank', 'seller'],
  titleEntity: ['title entity', 'title owner', 'title holder', 'property owner', 'owner entity', 'owner'],
  borrower: ['borrower entity', 'borrower name', 'borrower', 'obligor', 'title borrower entity', 'title borrower'],
  holderKind: ['holder kind', 'holder type', 'lender type', 'seller type'],
};

function columnIndexes(headers) {
  return Object.fromEntries(Object.entries(HEADERS).map(([name, aliases]) => [
    name, aliases.map(key).flatMap((alias) => headers.map((h, i) => h === alias ? i : -1).filter((i) => i >= 0)),
  ]));
}

function sectorOf(value) {
  if (!value) return null;
  const k = key(value);
  if (['hotel', 'hotels', 'motel', 'motels', 'hotelmotel', 'lodging', 'str', 'shorttermrental', 'shorttermrentals', 'shorttermrentalportfolio', 'shorttermrentalportfolios', 'hospitality'].includes(k)) return 'hospitality';
  if (['apartment', 'apartments', 'mf', 'multifamily', 'multifamilyhousing', 'apartmentbuilding', 'apartmentcomplex'].includes(k)) return 'multifamily';
  if (['retail', 'shopping', 'shoppingcenter', 'shoppingcentre', 'strip', 'stripmall', 'stripcenter', 'retailshoppingcenter'].includes(k)) return 'retail';
  return value.toLowerCase();
}

function holderKindOf(value) {
  const k = key(value);
  if (['bank', 'commercialbank', 'creditunion', 'savingsbank', 'lender'].includes(k)) return 'bank';
  if (['trust', 'cmbs', 'cmbstrust'].includes(k)) return 'trust';
  if (['other', 'debtfund', 'privatecredit', 'fdic', 'servicer'].includes(k)) return 'other';
  return value?.toLowerCase() ?? null;
}

function numberOf(value) {
  if (value === null) return null;
  let s = value.trim().replace(/^USD\s*/i, '').replace(/^\$/, '');
  if (/^\(.*\)$/.test(s)) s = '-' + s.slice(1, -1).replace(/^\$/, '');
  s = s.trim();
  if (!/^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(s)) return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function ratioOf(value) {
  if (value === null) return null;
  const percent = value.endsWith('%');
  const n = numberOf(percent ? value.slice(0, -1).trim() : value);
  if (n === null || n < 0) return null;
  const ratio = percent || n > 1 ? n / 100 : n;
  return ratio <= 1 ? ratio : null;
}

function dateOf(value) {
  if (!value) return null;
  let ymd = value;
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value);
  if (us) ymd = `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  const iso = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(ymd);
  if (!iso) return null;
  ymd = `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const date = new Date(`${ymd}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === ymd ? ymd : null;
}

function lienOf(value) {
  if (!value) return null;
  const k = key(value);
  if (['1', '1st', 'first', '1stlien', 'firstlien', 'firstmortgage', 'senior', 'seniorlien'].includes(k)) return 'first';
  if (['2', '2nd', 'second', '2ndlien', 'secondlien', 'secondmortgage', 'junior', 'juniorlien'].includes(k)) return 'second';
  return value.toLowerCase();
}

function statusOf(value) {
  if (!value) return null;
  const k = key(value);
  if (['npl', 'nonperforming', 'nonaccrual', 'default', 'defaulted', 'specialservicing'].includes(k)) return 'nonperforming';
  if (['foreclosure', 'inforeclosure'].includes(k)) return 'in_foreclosure';
  if (['90dayspastdue', '90pastdue', 'pastdue90', 'late90plus', '90dpd'].includes(k)) return 'late_90_plus';
  if (['maturednonperforming', 'maturitydefault'].includes(k)) return 'matured_nonperforming';
  if (['current', 'performing'].includes(k)) return 'performing';
  return value.toLowerCase().replace(/\s+/g, '_');
}

export function ingestLoanTapeCsv({
  csvText, defaultMetro = null, defaultSector = null, defaultHolderKind = 'bank',
  sourceName = 'bank_tape', asOfDate = '2026-12-10',
} = {}) {
  if (typeof sourceName !== 'string' || !sourceName.trim()) throw new Error('sourceName must be a non-empty string.');
  if (dateOf(asOfDate) !== asOfDate || !asOfDate) throw new Error('asOfDate must be a valid YYYY-MM-DD date.');
  if (!HOLDER_KINDS.includes(holderKindOf(defaultHolderKind))) throw new Error('defaultHolderKind must be bank, trust, or other.');
  const rows = parseCsvRows(csvText);
  const result = { totalRows: 0, parsedRows: 0, skippedRows: 0, warnings: [], leads: [], packets: [] };
  const blank = (row) => row.every((v) => !v.trim());
  const headerIndex = rows.findIndex((row) => !blank(row));
  if (headerIndex < 0) return result;
  const headers = rows[headerIndex].map(key);
  const columns = columnIndexes(headers);
  const metros = readJson(join(REPO, 'metros.json'), { metros: [] }).metros;
  const seenIds = new Set();
  const warn = (rowNum, message) => result.warnings.push(`Row ${rowNum}: ${message}`);

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i], rowNum = i + 1;
    result.totalRows++;
    if (blank(row) || row.length > headers.length) {
      result.skippedRows++;
      warn(rowNum, blank(row) ? 'blank row skipped.' : 'more fields than headers; row skipped.');
      continue;
    }
    const get = (name) => columns[name].map((index) => clean(row[index])).find((v) => v !== null) ?? null;
    if (!Object.keys(columns).some((name) => get(name) !== null)) {
      result.skippedRows++;
      warn(rowNum, 'no recognized loan fields; row skipped.');
      continue;
    }

    const id = get('id') ?? `${sourceName}#row${rowNum}`;
    if (seenIds.has(id)) warn(rowNum, 'duplicate loan identifier; retained as a separate row.');
    seenIds.add(id);
    const label = get('label');
    const sectorRaw = get('sector');
    const sector = sectorOf(sectorRaw ?? clean(defaultSector));
    const metroRaw = get('metro');
    const metroInput = metroRaw ?? clean(defaultMetro);
    // Prefer canonical CBSA. A common city/state form is also accepted.
    const metroObj = resolveMetro(metros, metroInput) ?? resolveMetro(metros, metroInput?.replace(/,\s*[A-Za-z]{2}$/, ''));
    const metro = metroObj ? String(metroObj.cbsa) : metroInput;
    if (!SECTORS.includes(sector)) warn(rowNum, 'missing or unsupported property sector.');
    if (!metroObj) warn(rowNum, 'missing or unrecognized target metro.');
    const holderKind = holderKindOf(get('holderKind') ?? defaultHolderKind);
    if (!HOLDER_KINDS.includes(holderKind)) warn(rowNum, 'unrecognized holder kind.');

    const numberField = (name, parse = numberOf, allowNegative = false) => {
      const raw = get(name);
      const n = parse(raw);
      if (raw !== null && (n === null || (!allowNegative && n < 0))) {
        warn(rowNum, `invalid ${name}; left unknown.`);
        return null;
      }
      return n;
    };
    const balance = numberField('balance');
    const owed = numberField('owed');
    // Avoid treating a retail floor area as a room/unit count when a tape has
    // separate size columns for several sectors.
    const sizeColumns = sector === 'hospitality' ? ['keys', 'units', 'size']
      : sector === 'multifamily' ? ['units', 'size'] : sector === 'retail' ? ['sqft', 'size'] : ['size', 'units', 'keys', 'sqft'];
    let size = null;
    for (const column of sizeColumns) {
      if (get(column) === null) continue;
      const n = numberField(column);
      if (n > 0) { size = n; break; }
      if (n === 0) warn(rowNum, 'zero property size; left unknown.');
    }
    const noi = numberField('noi', numberOf, true);
    const occupancy = numberField('occupancy', ratioOf);
    const rate = numberField('rate', ratioOf);
    const pipOrCapex = numberField('pipOrCapex');
    const maturityRaw = get('maturityDate');
    const maturityDate = dateOf(maturityRaw);
    if (maturityRaw !== null && maturityDate === null) warn(rowNum, 'invalid maturity date; left unknown.');
    const paymentStatus = statusOf(get('paymentStatus'));
    const lien = lienOf(get('lien'));
    const lender = get('lender');
    const borrower = get('borrower');
    const titleEntity = get('titleEntity') ?? borrower;
    const evidenceRef = `${sourceName}#row${rowNum}`;
    const ownershipInput = {
      assetId: id, holderKind, titleEntity, titleEvidence: titleEntity ? evidenceRef : null,
      recordedLender: lender, asOf: asOfDate,
    };
    // A seller-reported holder or borrower does not prove an assignment chain or updated title.
    const ownership = resolveOwnershipChain(ownershipInput);
    const lead = {
      id, label: label ?? id, sourceKind: sourceName, sector, metro, balance, owed, size, noi,
      occupancy, rate, maturityDate, paymentStatus, lien: lien ?? 'unknown', pipOrCapex, holderKind,
      ownershipInput,
    };
    const values = {
      loan_balance: balance, total_owed_payoff: owed, property_size: size, noi_t12: noi, occupancy,
      loan_rate: rate, loan_maturity: maturityDate, payment_status: paymentStatus, lien_position: lien,
      [sector === 'hospitality' ? 'pip_estimate' : 'deferred_capex']: pipOrCapex,
      property_name: label, current_holder: lender, title_entity: get('titleEntity'), borrower_entity: borrower,
    };
    const facts = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null && value !== undefined)
      .map(([name, value]) => [name, { value, source: sourceName, asOf: asOfDate, evidenceRef }]));
    const handoffPacket = {
      schemaVersion: '1.0', track: 'sourcing_handoff', assetId: id, sector, metro, holderKind, facts,
      ownership: ownership.handoffBlock,
    };
    const packetValidation = validateHandoffPacket(handoffPacket);
    if (!packetValidation.ok) warn(rowNum, 'handoff packet needs correction before analysis.');
    // The two arrays are index-aligned; each packet retains its own validation.
    result.leads.push(lead);
    result.packets.push({ handoffPacket, packetValidation });
    result.parsedRows++;
  }
  return result;
}

export function renderTapeIngestReport(result) {
  const valid = result.packets.filter((p) => p.packetValidation.ok).length;
  return [
    'Seller loan tape — ingest summary (counts only)',
    `Rows: ${result.totalRows} | Parsed: ${result.parsedRows} | Skipped: ${result.skippedRows}`,
    `Leads: ${result.leads.length} | Handoff packets: ${result.packets.length} | Valid: ${valid} | Needs correction: ${result.packets.length - valid}`,
    `Warnings: ${result.warnings.length}. All packets are provisional until the principal confirms the supplied facts and ownership.`,
    ...result.warnings.map((warning) => `- ${warning}`),
  ].join('\n');
}

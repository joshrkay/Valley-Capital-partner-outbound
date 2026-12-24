// Track 1 Sourcing — Shadow-Network Extractor (docs/sourcing-and-analysis.md).
// Extracts, normalizes, deduplicates, and ranks the high-alpha off-market sourcing ecosystem:
//   1. Creditors' rights & workout law firms (lender's counsel / trustee's counsel from foreclosure & court filings)
//   2. Court-appointed receivers (from receivership dockets & mandates)
//   3. Active commercial investment-sales & debt brokers (from comps/listings/broker activity)
//   4. Loan-sale advisors & CMBS special servicers (from EDGAR CMBS loans & FDIC/sales ledger)
//
// Firms/organizations only: never stores personal phone numbers, emails, or borrower solicitation lists.
// Pure deterministic code: zero LLM calls, zero network calls, never touches outreach drafts or restricted folders.
import { WATCH_SIGNAL_TYPES } from './sources/edgar.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { SECTORS, resolveMetro } from './sourcing.mjs';

export const SHADOW_KINDS = Object.freeze([
  'counsel',
  'receiver',
  'broker',
  'advisor',
  'servicer',
]);

const KIND_LABELS = Object.freeze({
  counsel: "Creditors' Rights / Workout Counsel",
  receiver: 'Court-Appointed Receiver',
  broker: 'Commercial Investment-Sales / Debt Broker',
  advisor: 'Loan-Sale Advisor',
  servicer: 'CMBS Special Servicer',
});

const VETERAN_ANGLE_BY_KIND = Object.freeze({
  counsel: 'Win-win counsel angle: introduce us when a lender client prefers a clean loan sale over riding OREO — when we buy a note, we are glad to retain your firm to finish closing/enforcement.',
  receiver: 'Receiver readiness angle: confirm dry powder, no financing contingency, and experience closing court-supervised / receiver sales cleanly without retrades.',
  broker: 'Broker execution angle: lead with exact $1M–$25M first-lien box, 48-hour basis feedback on broken refis / heavy-PIP / rollover deals, and strict fee protection.',
  advisor: 'Advisor registration angle: complete buyer-list registration and Master CA cleanly, share exact sector/metro box, and give crisp pass reasons to earn repeat flow.',
  servicer: 'Servicer disposition angle: get on the active note-sale and REO distribution desk with verified proof of funds and zero post-award retrade.',
});

const VETERAN_SEAT_MAP = Object.freeze({
  counsel: 'counsel',
  receiver: 'counsel',
  broker: 'broker',
  advisor: 'advisor',
  servicer: 'servicer',
});

const LAW_FIRM_HINTS = /\b(?:llp|pllc|p\.?c\.?|p\.?a\.?|law\s+(?:firm|office|group)|attorneys?|counsel|legal|&\s+[a-z]+)/i;
const INDIVIDUAL_ONLY_HINTS = /^(?:mr\.?|ms\.?|mrs\.?|dr\.?)\s+/i;

export function normalizeFirmKey(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(l\.?l\.?p\.?|p\.?l\.?l\.?c\.?|l\.?l\.?c\.?|p\.?c\.?|p\.?a\.?|inc\.?|incorporated|corp\.?|corporation|ltd\.?|co\.?|company|group|partners|associates)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function cleanName(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

function safeReadJson(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function daysSince(ymd, asOfYmd) {
  if (!ymd || !asOfYmd) return null;
  const a = Date.parse(`${String(ymd).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(asOfYmd).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.max(0, Math.floor((b - a) / 86400000));
}

function recencyWeight(ymd, asOfYmd) {
  const days = daysSince(ymd, asOfYmd);
  if (days === null) return 0.5;
  // Half-life of 180 days: recent court filings & active brokers rank sharply higher
  return Math.pow(0.5, days / 180);
}

// Extract counsel / trustee / receiver observations from county notice documents (loans/docs/*.json shape or custom records).
export function extractFromCountyDocs(docs = []) {
  const obs = [];
  for (const doc of docs) {
    if (!doc || typeof doc !== 'object') continue;
    const isCommercial = doc.scope?.lead === true
      || doc.commercial === true
      || SECTORS.includes(doc.sector)
      || SECTORS.includes(doc.property?.sector);
    // Keep strictly commercial / buy-box leads (ignore residential homes)
    if (doc.scope?.lead === false || doc.commercial === false) continue;
    if (!isCommercial && doc.scope && doc.scope.lead !== true) continue;

    const metro = String(doc.cbsa ?? doc.metro ?? doc.property?.cbsa ?? '').trim() || null;
    const sector = doc.sector ?? doc.property?.sector ?? doc.scope?.sector ?? null;
    const date = doc.recorded ?? doc.documentDate ?? doc.saleDate ?? doc.foreclosure?.saleDate ?? doc.date ?? null;
    const balance = Number(doc.outstanding ?? doc.amount ?? doc.loan?.outstanding ?? doc.loan?.amount ?? 0) || 0;
    const lender = cleanName(doc.holder ?? doc.beneficiary ?? doc.lender ?? doc.loan?.holder ?? doc.loan?.beneficiary ?? '');
    const sourceRef = doc.id ?? doc.number ?? doc.recordingRef ?? 'county-filing';

    const counselRaw = cleanName(doc.attorneyFirm ?? doc.lenderCounsel ?? doc.counsel ?? doc.trusteeAttorney ?? doc.foreclosure?.attorney ?? '');
    if (counselRaw && !INDIVIDUAL_ONLY_HINTS.test(counselRaw)) {
      obs.push({
        firmName: counselRaw,
        kind: 'counsel',
        metro,
        sector,
        date,
        balance,
        lender: lender || null,
        source: 'county_foreclosure_filing',
        ref: String(sourceRef),
        isLawFirmShape: LAW_FIRM_HINTS.test(counselRaw),
      });
    }

    const receiverRaw = cleanName(doc.receiverFirm ?? doc.receiver ?? doc.foreclosure?.receiver ?? '');
    if (receiverRaw) {
      obs.push({
        firmName: receiverRaw,
        kind: 'receiver',
        metro,
        sector,
        date,
        balance,
        lender: lender || null,
        source: 'court_receivership_filing',
        ref: String(sourceRef),
      });
    }
  }
  return obs;
}

// Extract CMBS special servicers from stored EDGAR loans (sources/edgar/loans.json shape).
export function extractFromCmbsLoans(loansObj = {}) {
  const obs = [];
  const list = Array.isArray(loansObj) ? loansObj : Object.values(loansObj ?? {});
  for (const l of list) {
    if (!l || typeof l !== 'object') continue;
    const servicer = cleanName(l.specialServicer ?? '');
    if (!servicer || servicer.toLowerCase() === 'unknown') continue;
    // Early warnings (low occupancy, low coverage) are a watch list: they neither count as distress nor exclude a loan.
    const signals = (Array.isArray(l.signals) ? l.signals : []).filter((s) => !WATCH_SIGNAL_TYPES.includes(s.type ?? s));
    const activeDistress = signals.some((s) => ['special_servicing', 'note_sale', 'delinquent', 'maturity_soon'].includes(s.type ?? s));
    if (signals.length > 0 && !activeDistress) continue;
    const metros = Array.isArray(l.metros) ? l.metros : (l.metro ? [l.metro] : [null]);
    const sectors = Array.isArray(l.sectors) ? l.sectors : (l.sector ? [l.sector] : [null]);
    obs.push({
      firmName: servicer,
      kind: 'servicer',
      metro: metros[0] ? String(metros[0]) : null,
      sector: sectors[0] ?? null,
      date: l.period ?? l.asOf ?? null,
      balance: Number(l.balance) || 0,
      lender: cleanName(l.trust ?? (l.cik ? `CMBS Trust ${l.cik}` : '')) || null,
      source: 'sec_edgar_cmbs',
      ref: String(l.key ?? l.cik ?? 'edgar-loan'),
    });
  }
  return obs;
}

// Extract brokers, counsel, receivers, advisors from structured manual/external activity records.
export function extractFromCustomRecords(records = []) {
  const obs = [];
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    const firmName = cleanName(r.firmName ?? r.firm ?? r.name ?? '');
    const kind = String(r.kind ?? '').trim().toLowerCase();
    if (!firmName || !SHADOW_KINDS.includes(kind)) continue;
    obs.push({
      firmName,
      kind,
      metro: r.metro ? String(r.metro) : null,
      sector: SECTORS.includes(r.sector) ? r.sector : null,
      date: r.date ?? null,
      balance: Number(r.balance) || 0,
      lender: cleanName(r.lender ?? r.seller ?? '') || null,
      source: cleanName(r.source ?? 'principal_recorded') || 'principal_recorded',
      ref: String(r.ref ?? r.id ?? 'custom'),
      specialty: cleanName(r.specialty ?? '') || null,
    });
  }
  return obs;
}

// Read stored private data-dir sources safely (read-only; never fails if folders are absent).
export function collectShadowObservationsFromDir(dir) {
  if (!dir || !existsSync(dir)) return [];
  const obs = [];

  // 1. County foreclosure docs (loans/docs/*.json)
  const countyDocsDir = join(dir, 'loans', 'docs');
  if (existsSync(countyDocsDir)) {
    for (const f of readdirSync(countyDocsDir).filter((x) => x.endsWith('.json'))) {
      const payload = safeReadJson(join(countyDocsDir, f));
      const docs = Array.isArray(payload) ? payload : Object.values(payload?.documents ?? payload?.docs ?? {});
      obs.push(...extractFromCountyDocs(docs));
    }
  }

  // 2. Stored EDGAR CMBS loans (sources/edgar/loans.json)
  const edgarLoans = safeReadJson(join(dir, 'sources', 'edgar', 'loans.json'));
  if (edgarLoans) obs.push(...extractFromCmbsLoans(edgarLoans.loans ?? edgarLoans));

  // 3. Stored sales ledger (sales/ledger.json) — FDIC advisors & marketed listing advisors
  const ledger = safeReadJson(join(dir, 'sales', 'ledger.json'));
  const events = Array.isArray(ledger?.events) ? ledger.events : Object.values(ledger?.events ?? {});
  for (const e of events) {
    const advisor = cleanName(e?.sale?.advisor ?? e?.listing?.advisor ?? '');
    if (advisor) {
      obs.push({
        firmName: advisor,
        kind: 'advisor',
        metro: e?.asset?.metro ? String(e.asset.metro) : null,
        sector: SECTORS.includes(e?.asset?.sector) ? e.asset.sector : null,
        date: e?.date ?? null,
        balance: Number(e?.asset?.balance) || 0,
        lender: cleanName(e?.seller?.name ?? '') || null,
        source: e?.kind ?? 'sales_ledger',
        ref: String(e?.id ?? 'ledger'),
      });
    }
  }

  return obs;
}

export function buildShadowNetwork({
  observations = [],
  dir = null,
  metros = null,
  kind = null,
  metro = null,
  sector = null,
  asOfDate = '2026-12-10',
  root = REPO,
}) {
  const metroList = metros ?? (safeReadJson(join(root, 'metros.json'))?.metros ?? []);
  if (kind && !SHADOW_KINDS.includes(kind)) {
    throw new Error(`Unknown shadow-network kind "${kind}". Use one of: ${SHADOW_KINDS.join(', ')}.`);
  }
  if (sector && !SECTORS.includes(sector)) {
    throw new Error(`Unknown sector "${sector}". Use one of: ${SECTORS.join(', ')}.`);
  }
  const metroObj = metro ? resolveMetro(metroList, metro) : null;
  if (metro && !metroObj) throw new Error(`Unknown metro "${metro}".`);
  const targetCbsa = metroObj?.cbsa ?? null;

  const allObs = [
    ...(dir ? collectShadowObservationsFromDir(dir) : []),
    ...observations,
  ];

  // Filter observations if metro/sector/kind filters provided
  const filtered = allObs.filter((o) => {
    if (kind && o.kind !== kind) return false;
    if (targetCbsa && o.metro && String(o.metro) !== String(targetCbsa)) return false;
    if (targetCbsa && !o.metro) return false;
    if (sector && o.sector && o.sector !== sector) return false;
    if (sector && !o.sector) return false;
    return true;
  });

  // Aggregate by normalized firm key + kind
  const byFirm = new Map();
  const targetMetroSet = new Set(metroList.map((m) => String(m.cbsa)));

  for (const o of filtered) {
    const slug = normalizeFirmKey(o.firmName);
    if (!slug) continue;
    const key = `${o.kind}:${slug}`;
    const rec = byFirm.get(key) ?? {
      key,
      firmName: o.firmName,
      kind: o.kind,
      kindLabel: KIND_LABELS[o.kind],
      veteranSeat: VETERAN_SEAT_MAP[o.kind],
      veteranAngle: VETERAN_ANGLE_BY_KIND[o.kind],
      observationsCount: 0,
      recentActivityScore: 0,
      totalBalance: 0,
      metros: new Set(),
      sectors: new Set(),
      lendersSeen: new Set(),
      sources: new Set(),
      latestDate: null,
      sampleRefs: [],
    };
    rec.observationsCount++;
    rec.recentActivityScore += recencyWeight(o.date, asOfDate);
    rec.totalBalance += Number(o.balance) || 0;
    if (o.metro) rec.metros.add(String(o.metro));
    if (o.sector && SECTORS.includes(o.sector)) rec.sectors.add(o.sector);
    if (o.lender) rec.lendersSeen.add(o.lender);
    if (o.source) rec.sources.add(o.source);
    if (o.date && (!rec.latestDate || String(o.date) > rec.latestDate)) rec.latestDate = String(o.date).slice(0, 10);
    if (o.ref && rec.sampleRefs.length < 5 && !rec.sampleRefs.includes(o.ref)) rec.sampleRefs.push(o.ref);
    byFirm.set(key, rec);
  }

  // Deterministic ranking score (0-100):
  //   35% recent filing/deal velocity + 25% unique lenders/sellers connected +
  //   20% target-metro & buy-box sector fit + 20% distressed volume ($)
  const ranked = [...byFirm.values()].map((r) => {
    const inTargetMetros = [...r.metros].filter((c) => targetMetroSet.has(c)).length;
    const velocityPts = Math.min(1, r.recentActivityScore / 5) * 35;
    const lenderPts = Math.min(1, r.lendersSeen.size / 4) * 25;
    const fitPts = ((inTargetMetros > 0 ? 0.6 : 0) + (r.sectors.size > 0 ? 0.4 : 0)) * 20;
    const balancePts = Math.min(1, r.totalBalance / 50000000) * 20;
    const score = Math.round((velocityPts + lenderPts + fitPts + balancePts) * 10) / 10;

    const metroLabels = [...r.metros].map((c) => metroList.find((m) => String(m.cbsa) === c)?.label ?? c).sort();
    const sectorsList = [...r.sectors].sort();
    const lendersList = [...r.lendersSeen].sort();

    return {
      key: r.key,
      firmName: r.firmName,
      kind: r.kind,
      kindLabel: r.kindLabel,
      score,
      priority: score >= 65 ? 'TIER_1_CALL_FIRST' : score >= 35 ? 'TIER_2_CULTIVATE' : 'TIER_3_MONITOR',
      observationsCount: r.observationsCount,
      uniqueLendersCount: lendersList.length,
      lendersSeen: lendersList,
      metros: metroLabels,
      metroCodes: [...r.metros].sort(),
      sectors: sectorsList,
      totalBalance: Math.round(r.totalBalance),
      latestDate: r.latestDate,
      sources: [...r.sources].sort(),
      sampleRefs: r.sampleRefs,
      veteranSeat: r.veteranSeat,
      veteranAngle: r.veteranAngle,
      nextAction: `Map decision-maker at ${r.firmName} (${r.kindLabel}) -> run: npm run outbound -- veteran linkedin --seat ${r.veteranSeat} --metro "${metroLabels[0] ?? 'Austin'}" --sector ${sectorsList[0] ?? 'all'} --stage connect`,
    };
  }).sort((a, b) => b.score - a.score || b.observationsCount - a.observationsCount || a.firmName.localeCompare(b.firmName));

  const byKindCounts = Object.fromEntries(SHADOW_KINDS.map((k) => [k, ranked.filter((x) => x.kind === k).length]));

  return {
    track: 'sourcing_shadow_network',
    asOfDate,
    filters: { kind, metro: metroObj?.label ?? null, sector },
    totalObservations: filtered.length,
    totalFirms: ranked.length,
    byKindCounts,
    firms: ranked,
  };
}

export function renderShadowNetwork(report) {
  const lines = [
    `=== TRACK 1 SOURCING: SHADOW-NETWORK RANKING (as of ${report.asOfDate}) ===`,
    `Firms ranked: ${report.totalFirms} (from ${report.totalObservations} commercial observations)`,
    `Breakdown: ${Object.entries(report.byKindCounts).map(([k, n]) => `${k}=${n}`).join(' | ')}`,
    '',
  ];
  if (!report.firms.length) {
    lines.push('No shadow-network firms extracted yet. Feed county filings / EDGAR CMBS data in OUTBOUND_DATA_DIR or pass --file PATH.');
    return lines.join('\n');
  }
  for (const f of report.firms) {
    const bal = f.totalBalance > 0 ? `$${f.totalBalance.toLocaleString('en-US')}` : 'balance n/a';
    lines.push(`[${f.priority}] ${f.firmName} — ${f.kindLabel} (Score ${f.score}/100)`);
    lines.push(`  Activity: ${f.observationsCount} record(s) | ${f.uniqueLendersCount} lender/trust link(s) | ${bal} | Latest: ${f.latestDate ?? 'n/a'}`);
    lines.push(`  Metros: ${f.metros.join(', ') || 'n/a'} | Sectors: ${f.sectors.join(', ') || 'n/a'}`);
    if (f.lendersSeen.length) lines.push(`  Connected lenders/trusts: ${f.lendersSeen.slice(0, 5).join('; ')}`);
    lines.push(`  Veteran angle: ${f.veteranAngle}`);
    lines.push(`  Next: ${f.nextAction}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

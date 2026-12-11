// Track 1: Sourcing engine (docs/sourcing-and-analysis.md).
// Pure, read-only sourcing intelligence: source catalog queries, metro x sector coverage matrix,
// prioritized gap roadmap, asset-specific sourcing plans, private data-dir counts-only audit,
// and Sourcing -> Analysis handoff packet validation.
// Strictly decoupled from underwriting analysis and from all outreach/model-facing code.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';

export const SECTORS = Object.freeze(['hospitality', 'multifamily', 'retail']);
export const HOLDER_KINDS = Object.freeze(['bank', 'trust', 'other']);
export const CAPITAL_STRUCTURES = Object.freeze([
  'bank_whole_loan',
  'sba_504_first_lien',
  'cmbs_trust',
  'debt_fund_bridge_clo',
  'fdic_receivership',
  'oreo_fee_simple',
  'unknown_or_unverified',
]);
export const OWNERSHIP_VERIFICATION_STATES = Object.freeze([
  'verified_current',
  'recorded_only',
  'inferred',
  'unknown',
]);
export const ACCESS_RANK = Object.freeze({
  automated_live: 1,
  built_switched_off: 2,
  offline_approved: 3,
  manual_pdf: 4,
  seller_request: 5,
  paid_license: 6,
  blocked: 7,
});

const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function loadSourcingCatalog(root = REPO) {
  const catalog = JSON.parse(readFileSync(join(root, 'sourcing-catalog.json'), 'utf8'));
  const metrosDoc = JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8'));
  const countyRegistry = existsSync(join(root, 'sources.json'))
    ? JSON.parse(readFileSync(join(root, 'sources.json'), 'utf8'))
    : { sources: [] };
  if (!Array.isArray(catalog.sources) || !Array.isArray(catalog.domains) || !Array.isArray(catalog.layers)) {
    throw new Error('sourcing-catalog.json is missing required layers, domains, or sources arrays.');
  }
  return { catalog, metros: metrosDoc.metros ?? [], countyRegistry };
}

export function resolveMetro(metros, query) {
  if (!query) return null;
  const q = String(query).trim().toLowerCase();
  return metros.find((m) =>
    String(m.cbsa).toLowerCase() === q
    || String(m.label).toLowerCase() === q
    || String(m.name).toLowerCase().includes(q)
  ) ?? null;
}

export function resolveCounty(metros, countyInput, metroObj = null) {
  if (!countyInput) return null;
  const q = String(countyInput).trim().toLowerCase().replace(/\s+county$/, '');
  const pool = metroObj ? [metroObj] : metros;
  for (const m of pool) {
    for (const [fips, name] of Object.entries(m.counties ?? {})) {
      if (fips === q || name.toLowerCase() === q) return { fips, name, metro: m };
    }
  }
  return null;
}

function sourceMatchesMetro(src, cbsa) {
  if (!cbsa) return true;
  if (src.metros === 'all') return true;
  return Array.isArray(src.metros) && src.metros.includes(String(cbsa));
}

function sourceMatchesCounty(src, fips) {
  if (!fips) return true;
  if (src.counties === 'all') return true;
  return Array.isArray(src.counties) && src.counties.includes(String(fips));
}

export function querySources({ catalog, metros = [], metro = null, county = null, sector = null, layer = null, access = null, domain = null, field = null }) {
  if (sector && !SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use one of: ${SECTORS.join(', ')}.`);
  const metroObj = metro ? resolveMetro(metros, metro) : null;
  if (metro && !metroObj) throw new Error(`Unknown metro "${metro}". Use a target CBSA code or metro name (Austin, Denver, Los Angeles, Phoenix, Las Vegas, San Diego).`);
  const countyObj = county ? resolveCounty(metros, county, metroObj) : null;
  if (county && !countyObj) throw new Error(`Unknown county "${county}"${metroObj ? ` in ${metroObj.label}` : ''}.`);
  const targetCbsa = metroObj?.cbsa ?? countyObj?.metro?.cbsa ?? null;
  const targetFips = countyObj?.fips ?? null;

  return catalog.sources
    .filter((s) => (!sector || s.sectors.includes(sector)))
    .filter((s) => sourceMatchesMetro(s, targetCbsa))
    .filter((s) => sourceMatchesCounty(s, targetFips))
    .filter((s) => (!layer || s.layer === layer))
    .filter((s) => (!access || s.access === access))
    .filter((s) => (!domain || (s.domains ?? []).includes(domain)))
    .filter((s) => (!field || (s.fieldsProvided ?? []).includes(field)))
    .sort((a, b) => (ACCESS_RANK[a.access] ?? 99) - (ACCESS_RANK[b.access] ?? 99) || a.id.localeCompare(b.id));
}

function domainStatus(matchingSources) {
  const accesses = new Set(matchingSources.map((s) => s.access));
  if (accesses.has('automated_live')) return 'automated_live';
  if (accesses.has('built_switched_off')) return 'ready_to_enable';
  if (accesses.has('offline_approved')) return 'offline_pilot';
  if (accesses.has('manual_pdf')) return 'manual_free';
  if (accesses.has('seller_request')) return 'seller_only';
  if (accesses.has('paid_license')) return 'paid_only';
  return 'gap';
}

export function buildCoverageMatrix({ catalog, metros, sector = null, metro = null }) {
  if (sector && !SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use one of: ${SECTORS.join(', ')}.`);
  const targetMetros = metro ? [resolveMetro(metros, metro)].filter(Boolean) : metros;
  if (metro && !targetMetros.length) throw new Error(`Unknown metro "${metro}".`);
  const targetSectors = sector ? [sector] : [...SECTORS];

  const rows = [];
  const summaryCounts = { automated_live: 0, ready_to_enable: 0, offline_pilot: 0, manual_free: 0, seller_only: 0, paid_only: 0, gap: 0 };

  for (const m of targetMetros) {
    for (const sec of targetSectors) {
      const domainCells = {};
      for (const d of catalog.domains) {
        if (!d.sectors.includes(sec)) continue;
        const matched = catalog.sources.filter((s) =>
          s.sectors.includes(sec)
          && (s.domains ?? []).includes(d.id)
          && sourceMatchesMetro(s, m.cbsa)
        );
        const status = domainStatus(matched);
        summaryCounts[status] = (summaryCounts[status] ?? 0) + 1;
        domainCells[d.id] = {
          status,
          sourceCount: matched.length,
          bestSources: matched
            .slice()
            .sort((a, b) => (ACCESS_RANK[a.access] ?? 99) - (ACCESS_RANK[b.access] ?? 99))
            .slice(0, 3)
            .map((s) => ({ id: s.id, access: s.access, cost: s.cost })),
        };
      }
      rows.push({
        cbsa: m.cbsa,
        metro: m.label,
        state: m.state,
        sector: sec,
        domains: domainCells,
      });
    }
  }

  return {
    generatedFor: { metros: targetMetros.map((m) => m.label), sectors: targetSectors },
    domains: catalog.domains.map((d) => ({ id: d.id, label: d.label, criticalForSourcing: !!d.criticalForSourcing })),
    summaryCounts,
    rows,
  };
}

export function prioritizeSourcingGaps({ catalog, metros, countyRegistry = { sources: [] } }) {
  const gaps = [];

  // 1. Highest leverage: adapters already built in this repo that are switched off awaiting principal decision/config
  for (const s of catalog.sources.filter((x) => x.access === 'built_switched_off')) {
    gaps.push({
      priority: 'P0_QUICK_WIN',
      category: 'enable_existing_adapter',
      sourceId: s.id,
      title: `Enable built adapter: ${s.name}`,
      metrosAffected: s.metros === 'all' ? metros.map((m) => m.label) : metros.filter((m) => s.metros.includes(m.cbsa)).map((m) => m.label),
      sectors: s.sectors,
      effort: 'low',
      cost: s.cost,
      blocker: s.caveats,
      action: s.nextAction,
      command: s.command,
    });
  }

  // 2. High leverage: free verified public files without adapters yet (HUD multifamily, Census BPS)
  for (const s of catalog.sources.filter((x) => x.access === 'manual_pdf' && x.rightsStatus === 'verified_allowed' && !x.adapter)) {
    gaps.push({
      priority: 'P1_HIGH_ROI_BUILD',
      category: 'build_free_adapter',
      sourceId: s.id,
      title: `Build free public adapter: ${s.name}`,
      metrosAffected: s.metros === 'all' ? metros.map((m) => m.label) : metros.filter((m) => s.metros.includes(m.cbsa)).map((m) => m.label),
      sectors: s.sectors,
      effort: 'medium',
      cost: s.cost,
      blocker: s.caveats,
      action: s.nextAction,
      command: null,
    });
  }

  // 3. County foreclosure notice coverage gap from sources.json
  const countySources = (countyRegistry.sources ?? []).filter((x) => x.countyFips);
  const enabledCounties = countySources.filter((x) => x.enabled);
  const disabledCounties = countySources.filter((x) => !x.enabled);
  gaps.push({
    priority: 'P1_CORE_DEALFLOW',
    category: 'county_foreclosure_coverage',
    sourceId: 'county-foreclosures-expansion-gap',
    title: `Expand county foreclosure notice coverage (${enabledCounties.length} of ${countySources.length} tracked counties enabled)`,
    metrosAffected: metros.map((m) => m.label),
    sectors: [...SECTORS],
    effort: 'medium_to_high',
    cost: 'low_per_report',
    blocker: `${disabledCounties.length} tracked counties are blocked by anti-bot portals, commercial-use rules, or unread terms; only ${enabledCounties.map((c) => `${c.county} ${c.state}`).join(', ') || 'none'} is enabled.`,
    action: 'Use lawful offline/CD/public-records channels (e.g., Travis Daily CD, Maricopa commercial-purpose request, LA County terms read) before paying for a national notice feed.',
    command: 'npm run outbound -- opportunities rollout-report',
  });

  // 4. Sector/metro blind spots (Phoenix & Austin hotels; blocked parcel/hazard feeds)
  for (const s of catalog.sources.filter((x) => x.access === 'blocked' && x.id !== 'county-foreclosures-expansion-gap')) {
    gaps.push({
      priority: 'P2_UNLOCK_RIGHTS',
      category: 'rights_or_bulk_unlock',
      sourceId: s.id,
      title: `Resolve rights / bulk path: ${s.name}`,
      metrosAffected: s.metros === 'all' ? metros.map((m) => m.label) : metros.filter((m) => s.metros.includes(m.cbsa)).map((m) => m.label),
      sectors: s.sectors,
      effort: 'medium',
      cost: s.cost,
      blocker: s.caveats,
      action: s.nextAction,
      command: null,
    });
  }

  // 5. Explicit metro-sector blind spots where free submarket data is thin
  gaps.push({
    priority: 'P2_SUBMARKET_BLINDSPOT',
    category: 'hotel_submarket_gap',
    sourceId: 'tourism-lodging-reports',
    title: 'Close hotel submarket benchmark gap in Phoenix & Austin (no free property receipts / limited tourism submarkets)',
    metrosAffected: ['Phoenix', 'Austin'],
    sectors: ['hospitality'],
    effort: 'low',
    cost: 'zero_from_seller',
    blocker: 'Texas SB 1086 prohibits public property-level hotel receipts; Phoenix lacks a free weekly tourism submarket table comparable to LVCVA or San Diego Tourism.',
    action: 'Make seller STR report mandatory in hotel data-room requests; approve one-off STR submarket trend purchase only on live hotel bids lacking seller STR data.',
    command: 'npm run outbound -- opportunities market-import --from-file PATH --by NAME',
  });

  return {
    totalGaps: gaps.length,
    countyCoverage: {
      tracked: countySources.length,
      enabled: enabledCounties.length,
      enabledList: enabledCounties.map((c) => `${c.county}, ${c.state} (${c.countyFips})`),
    },
    gaps,
  };
}

const DATAROOM_CHECKLISTS = Object.freeze({
  common: [
    { id: 'dr-payoff', priority: 'P0', item: 'Current payoff statement / loan ledger (UPB, accrued & default interest, protective advances, tax/insurance escrows, legal fees)' },
    { id: 'dr-note', priority: 'P0', item: 'Promissory note, deed of trust/mortgage, allonges, assignments, and any forbearance/modification agreements' },
    { id: 'dr-title', priority: 'P0', item: 'Current title commitment/update, tax delinquency status, and foreclosure/litigation/bankruptcy pleadings' },
    { id: 'dr-t12', priority: 'P0', item: 'Trailing 12-month (T-12) monthly operating statement + prior 2 full years of financials' },
    { id: 'dr-appraisal', priority: 'P1', item: 'Most recent appraisal or BPO (noting valuation date and comps) + Phase I ESA / PCA if in file' },
  ],
  hospitality: [
    { id: 'dr-str', priority: 'P0', item: 'STR report (trailing 12–24 months occupancy, ADR, RevPAR, and comp-set index penetration)' },
    { id: 'dr-franchise', priority: 'P0', item: 'Franchise/license agreement, comfort letter, latest QA inspection score, and estimated PIP (Property Improvement Plan) cost' },
    { id: 'dr-mgmt', priority: 'P1', item: 'Hotel management agreement (check whether terminable upon foreclosure/sale without penalty)' },
    { id: 'dr-pace', priority: 'P1', item: 'Group booking pace report, seasonality mix, and OTA commission share' },
  ],
  multifamily: [
    { id: 'dr-rentroll', priority: 'P0', item: 'Current unit-by-unit rent roll (in-place rent, market rent, lease start/end, concessions, delinquencies, vacant/down units)' },
    { id: 'dr-capex', priority: 'P0', item: 'Deferred maintenance / down-unit turn log and 24-month capital expenditure history' },
    { id: 'dr-aged-ar', priority: 'P1', item: 'Aged delinquency / eviction report and utility bill-back (RUBS) summary' },
    { id: 'dr-regulatory', priority: 'P1', item: 'Any affordability covenants, LURA/LIHTC restrictions, Section 8 HAP contracts, or local rent-control notices' },
  ],
  retail: [
    { id: 'dr-retail-rentroll', priority: 'P0', item: 'Current rent roll with lease start/expiration dates, base rent PSF, NNN/CAM recovery terms, and renewal options' },
    { id: 'dr-leases', priority: 'P0', item: 'Major/anchor leases and abstracts (specifically co-tenancy clauses, kick-out rights, exclusive-use covenants, and go-dark provisions)' },
    { id: 'dr-tenant-sales', priority: 'P1', item: 'Tenant gross sales reports (if required by leases) and aged AR / tenant default notices' },
    { id: 'dr-rollover', priority: 'P1', item: '36-month lease rollover schedule with estimated TI/LC and downtime assumptions' },
  ],
});

const REQUIRED_FIELDS_BY_SECTOR = Object.freeze({
  hospitality: ['loan_balance', 'total_owed_payoff', 'loan_rate', 'loan_maturity', 'payment_status', 'lien_position', 'property_size', 'year_built', 'noi_t12', 'occupancy', 'hotel_str_occupancy_adr_revpar', 'pip_estimate'],
  multifamily: ['loan_balance', 'total_owed_payoff', 'loan_rate', 'loan_maturity', 'payment_status', 'lien_position', 'property_size', 'year_built', 'noi_t12', 'occupancy', 'in_place_rents', 'deferred_capex'],
  retail: ['loan_balance', 'total_owed_payoff', 'loan_rate', 'loan_maturity', 'payment_status', 'lien_position', 'property_size', 'year_built', 'noi_t12', 'occupancy', 'lease_rollover_schedule', 'tenant_sales_co_tenancy'],
});

export function buildSourcingPlan({ catalog, metros, sector, metro, county = null, holderKind = 'bank', knownFields = [] }) {
  if (!SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use one of: ${SECTORS.join(', ')}.`);
  if (!HOLDER_KINDS.includes(holderKind)) throw new Error(`Unknown holderKind "${holderKind}". Use one of: ${HOLDER_KINDS.join(', ')}.`);
  const metroObj = resolveMetro(metros, metro);
  if (!metroObj) throw new Error(`Unknown metro "${metro}". Use a target CBSA code or metro name.`);
  const countyObj = county ? resolveCounty(metros, county, metroObj) : null;
  if (county && !countyObj) throw new Error(`Unknown county "${county}" in ${metroObj.label}.`);

  const matched = querySources({ catalog, metros, metro: metroObj.cbsa, county: countyObj?.fips ?? null, sector });
  const knownSet = new Set(knownFields.map((x) => String(x).trim()).filter(Boolean));
  const requiredFields = REQUIRED_FIELDS_BY_SECTOR[sector];
  const missingFields = requiredFields.filter((f) => !knownSet.has(f));

  const runNow = matched.filter((s) => s.access === 'automated_live');
  const enableFirst = matched.filter((s) => s.access === 'built_switched_off' || s.access === 'offline_approved');
  const manualFree = matched.filter((s) => s.access === 'manual_pdf');
  const sellerRoom = matched.filter((s) => s.access === 'seller_request');
  const paidEscalation = matched.filter((s) => s.access === 'paid_license');
  const blocked = matched.filter((s) => s.access === 'blocked');

  const checklist = [...DATAROOM_CHECKLISTS.common, ...DATAROOM_CHECKLISTS[sector]];
  const holderNotes = holderKind === 'bank'
    ? 'Bank holder: verify FDIC Call Report distress, enforcement orders, pending Fed H.2 mergers, SEC 8-K loan-sale disclosures, and county foreclosure filings.'
    : holderKind === 'trust'
      ? 'CMBS trust holder: verify latest SEC EDGAR ABS-EE loan tape, special servicer workout code, appraisal reduction / valuation date, and liquidation history.'
      : 'Non-bank / private lender holder: rely on recorded chain, county notices, and direct seller loan file; FDIC bank scoring does not apply.';

  return {
    track: 'sourcing',
    target: {
      sector,
      metro: { cbsa: metroObj.cbsa, label: metroObj.label, name: metroObj.name, state: metroObj.state },
      county: countyObj ? { fips: countyObj.fips, name: countyObj.name } : null,
      holderKind,
      holderNotes,
    },
    readiness: {
      requiredFieldCount: requiredFields.length,
      knownFieldCount: requiredFields.length - missingFields.length,
      missingFields,
      readyForAnalysisHandoff: missingFields.length === 0,
    },
    steps: {
      step1_runAutomatedAdapters: runNow.map((s) => ({ id: s.id, name: s.name, command: s.command, fieldsProvided: s.fieldsProvided, caveats: s.caveats })),
      step2_enableOrImportLocalSources: enableFirst.map((s) => ({ id: s.id, name: s.name, access: s.access, command: s.command, nextAction: s.nextAction })),
      step3_collectFreeReportsManually: manualFree.map((s) => ({ id: s.id, name: s.name, fieldsProvided: s.fieldsProvided, command: s.command, caveats: s.caveats })),
      step4_requestSellerDataRoom: {
        sources: sellerRoom.map((s) => ({ id: s.id, name: s.name, fieldsProvided: s.fieldsProvided })),
        checklist,
      },
      step5_paidEscalationOnlyIfStillMissing: paidEscalation.map((s) => ({ id: s.id, name: s.name, cost: s.cost, fieldsProvided: s.fieldsProvided, nextAction: s.nextAction })),
      blockedSourcesToNote: blocked.map((s) => ({ id: s.id, name: s.name, blocker: s.caveats, nextAction: s.nextAction })),
    },
    sourcingAgentScope: {
      automatedToolTasks: [
        'Run verified public adapters (FDIC, EDGAR CMBS, Census area, SBA 504 for hotels, county notices) and pull dated snapshots.',
        'Extract structured numeric facts from principal-provided seller PDFs/Excel tapes with mandatory page/cell quotes.',
        'Flag stale valuations (>12 months), conflicting balances, and missing P0 seller data-room items.',
      ],
      humanPrincipalGates: [
        'Approve any new public source terms/robots check before enabling switched-off adapters.',
        'Download broker/tourism PDFs by hand and verify internal-use rights before `opportunities market-import`.',
        'Verify NDA boundaries before sending any seller file to an external LLM API.',
        'Confirm extracted numbers before emitting the Sourcing -> Analysis Handoff Packet.',
      ],
    },
  };
}

export function auditSourcingDataDir({ dir, catalog }) {
  if (!dir) throw new Error('OUTBOUND_DATA_DIR is required to audit stored sourcing datasets.');
  const exists = existsSync(dir);
  const datasets = [];
  for (const s of catalog.sources) {
    if (!s.dataPath) continue;
    const full = join(dir, s.dataPath);
    const present = exists && existsSync(full);
    let bytes = 0;
    let mtimeIso = null;
    if (present) {
      const st = statSync(full);
      bytes = st.size;
      mtimeIso = st.mtime.toISOString().slice(0, 10);
    }
    datasets.push({
      id: s.id,
      name: s.name,
      layer: s.layer,
      access: s.access,
      dataPath: s.dataPath,
      present,
      bytes,
      lastModified: mtimeIso,
      command: s.command,
    });
  }
  const presentCount = datasets.filter((d) => d.present).length;
  return {
    dataDirExists: exists,
    trackedDatasets: datasets.length,
    presentDatasets: presentCount,
    missingDatasets: datasets.length - presentCount,
    datasets,
  };
}

// Explicit Sourcing -> Analysis Handoff Packet validator.
// Every sourced numeric fact must declare where it came from and when, preventing unsourced/hallucinated figures from entering analysis.
export function validateHandoffPacket(packet) {
  const errors = [];
  const warnings = [];
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
    return { ok: false, errors: ['Packet must be a JSON object.'], warnings };
  }
  if (packet.schemaVersion !== '1.0') errors.push('packet.schemaVersion must be "1.0".');
  if (packet.track !== 'sourcing_handoff') errors.push('packet.track must be "sourcing_handoff".');
  if (!packet.assetId || typeof packet.assetId !== 'string') errors.push('packet.assetId must be a non-empty string.');
  if (!SECTORS.includes(packet.sector)) errors.push(`packet.sector must be one of: ${SECTORS.join(', ')}.`);
  if (!packet.metro || typeof packet.metro !== 'string') errors.push('packet.metro (CBSA code) is required.');
  if (!HOLDER_KINDS.includes(packet.holderKind)) errors.push(`packet.holderKind must be one of: ${HOLDER_KINDS.join(', ')}.`);
  if (!packet.facts || typeof packet.facts !== 'object' || Array.isArray(packet.facts)) {
    errors.push('packet.facts must be an object mapping canonical field names to sourced fact objects.');
  } else {
    for (const [k, f] of Object.entries(packet.facts)) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) {
        errors.push(`facts.${k} must be an object with { value, source, asOf, evidenceRef }.`);
        continue;
      }
      if (f.value === undefined || f.value === null || f.value === '') errors.push(`facts.${k}.value is required.`);
      if (typeof f.value === 'number' && !Number.isFinite(f.value)) errors.push(`facts.${k}.value must be a finite number.`);
      if (!f.source || typeof f.source !== 'string') errors.push(`facts.${k}.source is required.`);
      if (!f.asOf || !VALID_DATE.test(String(f.asOf))) errors.push(`facts.${k}.asOf must be YYYY-MM-DD.`);
      if (!f.evidenceRef || typeof f.evidenceRef !== 'string') errors.push(`facts.${k}.evidenceRef (doc/page/cell/URL/filing id) is required.`);
      if (f.source === 'principal_estimate') warnings.push(`facts.${k} is a principal_estimate (not primary-sourced).`);
    }
  }
  if (packet.ownership !== undefined) {
    const o = packet.ownership;
    if (!o || typeof o !== 'object' || Array.isArray(o)) {
      errors.push('packet.ownership must be an object describing titleOwner, debtHolder, and verificationStatus.');
    } else {
      if (!CAPITAL_STRUCTURES.includes(o.capitalStructure)) {
        errors.push(`packet.ownership.capitalStructure must be one of: ${CAPITAL_STRUCTURES.join(', ')}.`);
      }
      if (!OWNERSHIP_VERIFICATION_STATES.includes(o.verificationStatus)) {
        errors.push(`packet.ownership.verificationStatus must be one of: ${OWNERSHIP_VERIFICATION_STATES.join(', ')}.`);
      }
      if (o.verificationStatus !== 'verified_current') {
        warnings.push(`ownership.verificationStatus is "${o.verificationStatus}" (current holder not yet independently verified).`);
      }
    }
  } else {
    warnings.push('packet.ownership is missing; Sourcing has not yet documented who owns the property, who holds the debt, and who controls the decision.');
  }
  if (packet.sourcingSignoff && typeof packet.sourcingSignoff === 'object') {
    if (!packet.sourcingSignoff.by || !VALID_DATE.test(String(packet.sourcingSignoff.on ?? ''))) {
      errors.push('packet.sourcingSignoff must include { by, on (YYYY-MM-DD) }.');
    }
  } else {
    warnings.push('packet.sourcingSignoff is missing; analysis will treat this handoff as provisional/unconfirmed.');
  }

  return { ok: errors.length === 0, errors, warnings };
}

// ---- Plain-text CLI renderers ----------------------------------------------------------------------------------------------------

export function renderCatalog(sources) {
  if (!sources.length) return 'No sourcing entries matched those filters.';
  const lines = [`Sourcing catalog (${sources.length} source${sources.length === 1 ? '' : 's'}):`];
  for (const s of sources) {
    lines.push(`- ${s.id} [${s.access} | ${s.cost} | ${s.rightsStatus}]`);
    lines.push(`  ${s.name} (${s.layer}; sectors: ${s.sectors.join(', ')})`);
    lines.push(`  Fields: ${s.fieldsProvided.join(', ')}`);
    if (s.command) lines.push(`  Run: ${s.command}`);
    lines.push(`  Next: ${s.nextAction}`);
  }
  return lines.join('\n');
}

export function renderCoverageMatrix(matrix) {
  const lines = [
    `Sourcing coverage matrix (${matrix.generatedFor.metros.join(', ')} | ${matrix.generatedFor.sectors.join(', ')})`,
    `Summary: ${Object.entries(matrix.summaryCounts).filter(([, n]) => n > 0).map(([k, n]) => `${k}=${n}`).join(', ')}`,
    '',
  ];
  for (const r of matrix.rows) {
    lines.push(`${r.metro} (${r.state}, ${r.cbsa}) — ${r.sector.toUpperCase()}`);
    for (const d of matrix.domains) {
      const cell = r.domains[d.id];
      if (!cell) continue;
      const top = cell.bestSources.map((s) => s.id).join(', ') || 'none';
      lines.push(`  - ${d.label.padEnd(52)} ${cell.status.padEnd(16)} (${top})`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export function renderSourcingGaps(report) {
  const lines = [
    `Prioritized Sourcing Gap Roadmap (${report.totalGaps} items; counties enabled: ${report.countyCoverage.enabled}/${report.countyCoverage.tracked})`,
    '',
  ];
  for (const g of report.gaps) {
    lines.push(`[${g.priority}] ${g.title}`);
    lines.push(`  Metros: ${g.metrosAffected.join(', ')} | Sectors: ${g.sectors.join(', ')} | Effort: ${g.effort} | Cost: ${g.cost}`);
    lines.push(`  Blocker: ${g.blocker}`);
    lines.push(`  Action: ${g.action}`);
    if (g.command) lines.push(`  Command: ${g.command}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export function renderSourcingPlan(plan) {
  const t = plan.target;
  const lines = [
    `=== TRACK 1: SOURCING PLAN ===`,
    `Target: ${t.sector.toUpperCase()} in ${t.metro.label}, ${t.metro.state} (${t.metro.cbsa})${t.county ? ` — ${t.county.name} County (${t.county.fips})` : ''} | Holder: ${t.holderKind}`,
    `Holder guidance: ${t.holderNotes}`,
    `Handoff readiness: ${plan.readiness.knownFieldCount}/${plan.readiness.requiredFieldCount} required fields known (${plan.readiness.readyForAnalysisHandoff ? 'READY FOR ANALYSIS' : `missing: ${plan.readiness.missingFields.join(', ')}`})`,
    '',
    `1. Run automated adapters now (${plan.steps.step1_runAutomatedAdapters.length}):`,
    ...plan.steps.step1_runAutomatedAdapters.map((s) => `   - ${s.name}\n     Cmd: ${s.command}`),
    '',
    `2. Built or offline sources needing activation (${plan.steps.step2_enableOrImportLocalSources.length}):`,
    ...(plan.steps.step2_enableOrImportLocalSources.length
      ? plan.steps.step2_enableOrImportLocalSources.map((s) => `   - ${s.name} [${s.access}]\n     Action: ${s.nextAction}`)
      : ['   - None for this geography.']),
    '',
    `3. Free manual reports to pull by hand (${plan.steps.step3_collectFreeReportsManually.length}):`,
    ...(plan.steps.step3_collectFreeReportsManually.length
      ? plan.steps.step3_collectFreeReportsManually.map((s) => `   - ${s.name}\n     Caveat: ${s.caveats}`)
      : ['   - None for this geography.']),
    '',
    `4. Seller Data-Room Request List (${plan.steps.step4_requestSellerDataRoom.checklist.length} items):`,
    ...plan.steps.step4_requestSellerDataRoom.checklist.map((c) => `   - [${c.priority}] ${c.item}`),
    '',
    `5. Paid vendor escalation (only if Steps 1–4 leave a material gap):`,
    ...plan.steps.step5_paidEscalationOnlyIfStillMissing.map((s) => `   - ${s.name} (${s.cost}): ${s.nextAction}`),
  ];
  if (plan.steps.blockedSourcesToNote.length) {
    lines.push('', `Blocked / unread public sources to note (${plan.steps.blockedSourcesToNote.length}):`);
    for (const b of plan.steps.blockedSourcesToNote) lines.push(`   - ${b.name}: ${b.blocker}`);
  }
  return lines.join('\n');
}

export function renderSourcingAudit(audit) {
  const lines = [
    `Private data-dir sourcing audit (counts only; no prospect names):`,
    `Folder exists: ${audit.dataDirExists ? 'yes' : 'no'} | Present: ${audit.presentDatasets}/${audit.trackedDatasets}`,
    '',
  ];
  for (const d of audit.datasets) {
    lines.push(`- [${d.present ? 'OK  ' : 'MISS'}] ${d.id.padEnd(28)} ${d.dataPath.padEnd(36)} ${d.present ? `${d.bytes} bytes, ${d.lastModified}` : `run: ${d.command ?? 'manual import'}`}`);
  }
  return lines.join('\n');
}

// ---- "Who Owns What" Ownership & Decision-Seat Resolution (Track 1 Sourcing -> Track 2 Analysis) --------------------------------

const DECISION_SEATS_BY_STRUCTURE = Object.freeze({
  bank_whole_loan: {
    primaryDecisionSeats: ['special_assets', 'loan_officer (routing only)'],
    intermediaryRoutes: ['advisor (if bank > $10B or marketed process)', 'counsel', 'broker'],
    borrowerContactRule: 'STRICTLY PROHIBITED without bank consent — bank confidentiality promise applies.',
  },
  sba_504_first_lien: {
    primaryDecisionSeats: ['special_assets (1st-lien bank)', 'loan_officer (routing only)'],
    intermediaryRoutes: ['counsel (verify SBA/CDC intercreditor & notice rules)', 'broker'],
    borrowerContactRule: 'STRICTLY PROHIBITED without 1st-lien bank consent.',
  },
  cmbs_trust: {
    primaryDecisionSeats: ['servicer (Special Servicer Asset Manager / Loan Sale Desk)'],
    intermediaryRoutes: ['advisor (Ten-X / Mission Capital / Eastdil)', 'broker'],
    borrowerContactRule: 'Do not contact borrower or property staff on an active special-servicer process.',
  },
  debt_fund_bridge_clo: {
    primaryDecisionSeats: ['special_assets (Fund Head of Asset Management / Workouts)'],
    intermediaryRoutes: ['broker (debt/investment sales)', 'advisor'],
    borrowerContactRule: 'Maintain lender confidentiality unless direct equity/DPO consent is documented.',
  },
  fdic_receivership: {
    primaryDecisionSeats: ['advisor (FDIC retained loan-sale advisor)'],
    intermediaryRoutes: ['FDIC formal bidder registration & proof of funds'],
    borrowerContactRule: 'STRICTLY PROHIBITED under FDIC bidder confidentiality rules.',
  },
  oreo_fee_simple: {
    primaryDecisionSeats: ['special_assets (Bank OREO Manager / Special Servicer REO Desk)'],
    intermediaryRoutes: ['broker (local listing broker)', 'advisor'],
    borrowerContactRule: 'Prior borrower has been foreclosed out; communicate ONLY through the lender/listing broker.',
  },
  unknown_or_unverified: {
    primaryDecisionSeats: ['Unresolved — verify current holder before outreach or bidding'],
    intermediaryRoutes: ['County recorder chain / O&E title check / FDIC merger lookup / EDGAR CMBS search'],
    borrowerContactRule: 'Hold outreach until ownership and holder chain are confirmed.',
  },
});

export function resolveOwnershipChain({
  assetId = 'unnamed-asset',
  titleEntity = null,
  titleEvidence = null,
  foreclosedToLender = false,
  recordedLender = null,
  currentHolder = null,
  holderKind = 'bank',
  fdicCert = null,
  mergedInto = null,
  cmbsTrustCik = null,
  specialServicer = null,
  sba504FirstLien = false,
  fdicReceivership = false,
  hasPayoffOrNoteEndorsement = false,
  hasAssignmentChainVerified = false,
  hasTitleUpdate = false,
  asOf = null,
}) {
  // 1. Determine capital structure
  let capitalStructure = 'unknown_or_unverified';
  if (foreclosedToLender) capitalStructure = 'oreo_fee_simple';
  else if (fdicReceivership) capitalStructure = 'fdic_receivership';
  else if (cmbsTrustCik || holderKind === 'trust') capitalStructure = 'cmbs_trust';
  else if (sba504FirstLien) capitalStructure = 'sba_504_first_lien';
  else if (holderKind === 'bank' && (currentHolder || mergedInto || recordedLender || fdicCert)) capitalStructure = 'bank_whole_loan';
  else if (holderKind === 'other' && (currentHolder || recordedLender)) capitalStructure = 'debt_fund_bridge_clo';

  // 2. Resolve effective debt/title holder name (accounting for mergers/receivership/CMBS)
  const resolvedHolder = fdicReceivership
    ? `FDIC as Receiver${recordedLender ? ` (formerly ${recordedLender})` : ''}`
    : (currentHolder ?? mergedInto ?? (specialServicer ? `${specialServicer} (Special Servicer${cmbsTrustCik ? `, Trust CIK ${cmbsTrustCik}` : ''})` : null) ?? recordedLender ?? null);

  // 3. Determine verification status conservatively — recorded beneficiary alone is NEVER verified_current
  let verificationStatus = 'unknown';
  if (foreclosedToLender && hasTitleUpdate && titleEntity) {
    verificationStatus = 'verified_current';
  } else if (resolvedHolder && hasPayoffOrNoteEndorsement && hasAssignmentChainVerified) {
    verificationStatus = 'verified_current';
  } else if (cmbsTrustCik && specialServicer && asOf) {
    verificationStatus = 'verified_current';
  } else if (recordedLender || titleEntity || fdicCert || cmbsTrustCik) {
    verificationStatus = hasAssignmentChainVerified || mergedInto ? 'inferred' : 'recorded_only';
  }

  // 4. Identify exact verification gaps before Analysis / Bidding
  const gaps = [];
  if (!titleEntity) gaps.push('Identify current fee-simple title entity (SPE LLC or OREO entity) from county vesting deed or title O&E.');
  if (!hasTitleUpdate) gaps.push('Order/review current title update or O&E to confirm vesting, lien priority, and super-priority tax/municipal liens.');
  if (!foreclosedToLender) {
    if (!resolvedHolder) gaps.push('Identify current note holder from recorded Deed of Trust, assignments, FDIC merger history, or CMBS ABS-EE filing.');
    if (recordedLender && !hasAssignmentChainVerified && !cmbsTrustCik) {
      gaps.push('Recorded beneficiary alone does NOT prove current holder: check county assignments/releases and FDIC M&A history for successor bank.');
    }
    if (!hasPayoffOrNoteEndorsement && !cmbsTrustCik) {
      gaps.push('Obtain seller payoff statement / loan tape and endorsed note/allonge to prove current UPB, accrued interest, and standing.');
    }
    if (sba504FirstLien) {
      gaps.push('SBA 504 structure: verify 1st-lien bank current balance (FOIA shows original amount only) and review CDC/SBA 2nd-lien subordination/notice terms.');
    }
  } else {
    gaps.push('OREO/REO structure: confirm trustee/sheriff deed extinguished junior liens and check any statutory redemption or delinquent property/HOT tax liens.');
  }

  const seats = DECISION_SEATS_BY_STRUCTURE[capitalStructure];
  return {
    track: 'sourcing_ownership',
    assetId,
    capitalStructure,
    verificationStatus,
    readyForActionableAnalysis: verificationStatus === 'verified_current' && hasTitleUpdate,
    layers: {
      layer1_titleOwner: {
        entity: titleEntity ?? 'unknown',
        isLenderOwnedOreo: !!foreclosedToLender,
        evidence: titleEvidence ?? 'not provided',
      },
      layer2_debtHolder: {
        currentHolder: foreclosedToLender ? 'None — loan extinguished into OREO/REO' : (resolvedHolder ?? 'unknown'),
        recordedOriginalLender: recordedLender ?? 'unknown',
        successorAfterMerger: mergedInto ?? null,
        fdicCert: fdicCert ? String(fdicCert) : null,
        cmbsTrustCik: cmbsTrustCik ? String(cmbsTrustCik) : null,
        specialServicer: specialServicer ?? null,
        sba504Structure: !!sba504FirstLien,
        capitalStructure,
      },
      layer3_decisionSeats: seats,
    },
    verificationGaps: gaps,
    handoffBlock: {
      capitalStructure,
      verificationStatus,
      titleEntity: titleEntity ?? 'unknown',
      currentHolder: foreclosedToLender ? (titleEntity ?? 'OREO owner') : (resolvedHolder ?? 'unknown'),
      primaryDecisionSeats: seats.primaryDecisionSeats,
      hasTitleUpdate: !!hasTitleUpdate,
    },
  };
}

export function renderOwnershipResolution(res) {
  const l1 = res.layers.layer1_titleOwner;
  const l2 = res.layers.layer2_debtHolder;
  const l3 = res.layers.layer3_decisionSeats;
  const lines = [
    `=== TRACK 1 SOURCING: WHO OWNS WHAT (${res.assetId}) ===`,
    `Capital structure: ${res.capitalStructure} | Verification: ${res.verificationStatus.toUpperCase()} | Actionable for Analysis: ${res.readyForActionableAnalysis ? 'YES' : 'NO (verify gaps first)'}`,
    '',
    `Layer 1 — Property / Title Owner:`,
    `  Entity: ${l1.entity}${l1.isLenderOwnedOreo ? ' (Lender-Owned OREO/REO — Equity Purchase, Not a Loan)' : ''}`,
    `  Evidence: ${l1.evidence}`,
    '',
    `Layer 2 — Debt Holder & Capital Stack:`,
    `  Current holder: ${l2.currentHolder}`,
    `  Recorded original lender: ${l2.recordedOriginalLender}${l2.successorAfterMerger ? ` -> Successor: ${l2.successorAfterMerger}` : ''}`,
    ...(l2.fdicCert ? [`  FDIC Cert: ${l2.fdicCert}`] : []),
    ...(l2.cmbsTrustCik ? [`  CMBS Trust CIK: ${l2.cmbsTrustCik} | Special Servicer: ${l2.specialServicer ?? 'unknown'}`] : []),
    ...(l2.sba504Structure ? ['  Structure note: SBA 504 (~50% Bank 1st Lien + ~40% CDC/SBA 2nd Lien)'] : []),
    '',
    `Layer 3 — Who Controls the Decision & Route:`,
    `  Primary decision seats: ${l3.primaryDecisionSeats.join(', ')}`,
    `  Intermediary routes: ${l3.intermediaryRoutes.join(', ')}`,
    `  Confidentiality rule: ${l3.borrowerContactRule}`,
    '',
    `Verification steps before final Analysis / Bidding (${res.verificationGaps.length}):`,
    ...(res.verificationGaps.length ? res.verificationGaps.map((g) => `  - ${g}`) : ['  - Ownership and debt chain verified.']),
  ];
  return lines.join('\n');
}

// 10-Year CRE Veteran Knowledge, LinkedIn Outreach Drafter (Human-Sent Only),
// "Tourist Detector" Voice Linter, and Objection Coach (docs/cre-veteran-playbook.md).
// Pure code: no network, no LinkedIn automation, no LLM calls, no prospect data stored.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { resolveMetro } from './sourcing.mjs';

export const VETERAN_SEATS = Object.freeze(['broker', 'loan_officer', 'special_assets', 'servicer', 'advisor', 'counsel']);
export const LINKEDIN_STAGES = Object.freeze(['connect', 'dm', 'followup']);
export const LINKEDIN_CONNECT_MAX_CHARS = 300;
export const LINKEDIN_DM_WARN_CHARS = 650;

export function loadCreKnowledge(root = REPO) {
  const knowledge = JSON.parse(readFileSync(join(root, 'cre-knowledge.json'), 'utf8'));
  const terminology = JSON.parse(readFileSync(join(root, 'terminology.json'), 'utf8'));
  const metrosDoc = JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8'));
  if (!knowledge.seats || !knowledge.ownershipLayers || !Array.isArray(knowledge.objections)) {
    throw new Error('cre-knowledge.json is missing required seats, ownershipLayers, or objections.');
  }
  return { knowledge, terminology, metros: metrosDoc.metros ?? [] };
}

export function getSeatGuide({ knowledge, seat }) {
  if (!VETERAN_SEATS.includes(seat)) {
    throw new Error(`Unknown seat "${seat}". Use one of: ${VETERAN_SEATS.join(', ')}.`);
  }
  return { seat, ...knowledge.seats[seat] };
}

const SEAT_WRONG_TERMS = Object.freeze({
  special_assets: [
    { pattern: /\bnote sale\b/i, say: 'loan sale', reason: 'Community and regional banks say "loan sale", not "note sale".' },
    { pattern: /\bREO\b/, say: 'OREO', reason: 'Banks say "OREO" (Other Real Estate Owned), not "REO".' },
  ],
  loan_officer: [
    { pattern: /\bnote sale\b/i, say: 'loan sale', reason: 'Commercial bankers say "loan sale", not "note sale".' },
    { pattern: /\bREO\b/, say: 'OREO', reason: 'Banks say "OREO", not "REO".' },
  ],
  servicer: [
    { pattern: /\bloan sale\b/i, say: 'note sale', reason: 'CMBS special servicers say "note sale", not "loan sale".' },
    { pattern: /\bOREO\b/i, say: 'REO', reason: 'CMBS special servicers say "REO", not "OREO".' },
  ],
});

const EXTRA_TOURIST_PATTERNS = Object.freeze([
  { id: 'wholesaler_slang', pattern: /\b(?:wholesale|wholesaling|assign(?:ing|ment)?\s+(?:the\s+)?contract|motivated seller|distressed opportunity|off[- ]market pocket)\b/i, reason: 'Wholesaler / residential-flipper language destroys institutional CRE credibility.' },
  { id: 'hype_exclamation', pattern: /!/, reason: 'Exclamation marks read as promotional/salesy; 10-year CRE principals write plainly.' },
  { id: 'borrower_violation', pattern: /\b(?:contact(?:ing)? (?:the )?(?:borrower|owner|gm|hotel staff)|talk(?:ing)? to the borrower)\b/i, reason: 'Never imply you will contact a lender\'s borrower or property staff without explicit seller consent.' },
]);

export function lintVeteranVoice({ text, seat = 'broker', stage = 'dm', knowledge, terminology }) {
  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new Error('Text to lint must be a non-empty string.');
  }
  if (!VETERAN_SEATS.includes(seat)) {
    throw new Error(`Unknown seat "${seat}". Use one of: ${VETERAN_SEATS.join(', ')}.`);
  }
  const issues = [];
  const warnings = [];

  const checkList = (patterns, code, bucket, msgPrefix) => {
    for (const p of patterns ?? []) {
      const re = new RegExp(p, 'i');
      const m = text.match(re);
      if (m) bucket.push({ code, match: m[0], reason: `${msgPrefix}: "${m[0]}".` });
    }
  };

  checkList(terminology.banned, 'BANNED_PHRASE', issues, 'Banned or regulatory-leak phrase');
  checkList(terminology.brokerPhrases, 'DAISY_CHAIN_PHRASE', issues, 'Sounds like a middleman/broker rather than a direct principal');
  checkList(terminology.bluntAsks, 'BLUNT_ASK', issues, 'Blunt amateur ask');
  checkList(terminology.cliches, 'AI_CLICHE', warnings, 'Cold-outreach cliché');
  checkList(terminology.observational, 'FAKE_FLATTERY', warnings, 'Unsourced observational flattery');

  // Unapproved firm claims (only allow claim phrases that map to an approved claim id)
  for (const cp of terminology.claimPhrases ?? []) {
    if (cp.claim) continue;
    const m = text.match(new RegExp(cp.pattern, 'i'));
    if (m) issues.push({ code: 'UNAPPROVED_CLAIM', match: m[0], reason: `Unapproved firm claim / pricing boast: "${m[0]}".` });
  }

  // Seat-specific terminology check
  for (const rule of SEAT_WRONG_TERMS[seat] ?? []) {
    const m = text.match(rule.pattern);
    if (m) issues.push({ code: 'WRONG_SEAT_TERM', match: m[0], reason: `${rule.reason} Use "${rule.say}".` });
  }

  // Tourist tells
  for (const tp of EXTRA_TOURIST_PATTERNS) {
    const m = text.match(tp.pattern);
    if (m) {
      const target = tp.id === 'hype_exclamation' ? warnings : issues;
      target.push({ code: tp.id.toUpperCase(), match: m[0], reason: tp.reason });
    }
  }

  // Length discipline
  const chars = text.trim().length;
  if (stage === 'connect' && chars > LINKEDIN_CONNECT_MAX_CHARS) {
    issues.push({ code: 'LINKEDIN_CONNECT_TOO_LONG', match: `${chars} chars`, reason: `LinkedIn connection note is ${chars} characters (hard max ${LINKEDIN_CONNECT_MAX_CHARS}).` });
  } else if (stage === 'dm' && chars > LINKEDIN_DM_WARN_CHARS) {
    warnings.push({ code: 'LINKEDIN_DM_LONG', match: `${chars} chars`, reason: `LinkedIn DM is ${chars} characters; keep initial messages concise (under ${LINKEDIN_DM_WARN_CHARS} chars).` });
  }

  // Positive veteran-fluency signals
  const seatVocab = knowledge.seats[seat]?.vocabulary?.use ?? [];
  const matchedInsiderTerms = seatVocab.filter((term) => {
    const core = term.split(/[/(]/)[0].trim();
    return core.length >= 3 && text.toLowerCase().includes(core.toLowerCase());
  });

  const verdict = issues.length > 0 ? 'BLOCK' : warnings.length > 0 ? 'WARN' : 'PASS';
  return {
    verdict,
    seat,
    stage,
    charCount: chars,
    issues,
    warnings,
    matchedInsiderTerms,
  };
}

const SECTOR_PHRASES = Object.freeze({
  hospitality: 'hospitality / hotel',
  multifamily: 'multifamily',
  retail: 'retail',
  all: 'hospitality, multifamily, and retail',
});

export function draftLinkedinOutreach({
  knowledge,
  terminology,
  metros,
  seat,
  stage = 'connect',
  metro = 'Austin',
  sector = 'all',
  targetFirstName = '[First Name]',
  specialty = null,
}) {
  if (!VETERAN_SEATS.includes(seat)) {
    throw new Error(`Unknown seat "${seat}". Use one of: ${VETERAN_SEATS.join(', ')}.`);
  }
  if (!LINKEDIN_STAGES.includes(stage)) {
    throw new Error(`Unknown stage "${stage}". Use one of: ${LINKEDIN_STAGES.join(', ')}.`);
  }
  if (!(sector in SECTOR_PHRASES)) {
    throw new Error(`Unknown sector "${sector}". Use one of: hospitality, multifamily, retail, all.`);
  }
  const metroObj = resolveMetro(metros, metro);
  if (!metroObj) {
    throw new Error(`Unknown metro "${metro}". Use one of the six target metros (Austin, Denver, Los Angeles, Phoenix, Las Vegas, San Diego).`);
  }

  const seatObj = knowledge.seats[seat];
  const tplKey = stage === 'connect' ? 'connectionNote' : stage === 'dm' ? 'postAcceptDm' : 'followUp';
  const sectorFocus = SECTOR_PHRASES[sector];
  const resolvedSpecialty = specialty ?? (sector === 'all' ? 'commercial investment sales and debt' : `${sectorFocus} and debt`);

  const draftText = seatObj.linkedinPlaybook[tplKey]
    .replaceAll('{{firstName}}', targetFirstName)
    .replaceAll('{{metro}}', metroObj.label)
    .replaceAll('{{sectorFocus}}', sectorFocus)
    .replaceAll('{{specialty}}', resolvedSpecialty);

  const lint = lintVeteranVoice({ text: draftText, seat, stage, knowledge, terminology });

  return {
    channel: 'linkedin_note',
    deliveryMode: 'HUMAN_PRINCIPAL_MANUAL_SEND_ONLY',
    automationWarning: 'NEVER automate LinkedIn connections or DMs. A principal sends this manually from their real profile after checking the suppression list.',
    seat,
    seatLabel: seatObj.label,
    stage,
    metro: { cbsa: metroObj.cbsa, label: metroObj.label, state: metroObj.state },
    sector,
    draftText,
    lint,
    preSendChecklist: [
      'Confirm the person is NOT on the suppression list and the institution has no active reply/meeting/opt-out.',
      'Confirm your LinkedIn profile matches Valley Capital Partners\' exact buy box before connecting.',
      'Never mention any specific troubled property, borrower name, Call Report ratio, or enforcement order.',
      'Send manually from your own LinkedIn account, then log the touch via `outbound guard record`.',
    ],
  };
}

export function getObjectionPlaybook({ knowledge, topic = null }) {
  const all = knowledge.objections ?? [];
  if (!topic) return all;
  const q = String(topic).trim().toLowerCase();
  return all.filter((o) =>
    o.id.toLowerCase().includes(q)
    || o.question.toLowerCase().includes(q)
    || o.whatTheyAreTesting.toLowerCase().includes(q)
    || o.veteranResponse.toLowerCase().includes(q)
  );
}

export function getLinkedinProfileBlueprint({ knowledge, principalName = '[Principal Name]' }) {
  const bp = knowledge.linkedinProfileBlueprint;
  return {
    principalName,
    headline: bp.headlineTemplate,
    about: bp.aboutTemplate,
    principles: bp.principles,
    contentPillars: bp.contentPillars,
  };
}

// ---- Plain-text CLI renderers ----------------------------------------------------------------------------------------------------

export function renderSeatGuide(guide) {
  const lines = [
    `=== 10-YEAR CRE VETERAN SEAT GUIDE: ${guide.label} (${guide.seat}) ===`,
    `Role in sourcing: ${guide.roleInSourcing}`,
    '',
    `Veteran mental model:`,
    `  ${guide.veteranMentalModel}`,
    '',
    `What they actually care about:`,
    ...guide.whatTheyCareAbout.map((x) => `  - ${x}`),
    '',
    `Words to USE:   ${guide.vocabulary.use.join(', ')}`,
    `Words to AVOID: ${guide.vocabulary.avoid.join(', ')}`,
    '',
    `LinkedIn templates (human-sent only):`,
    `  [Connect]   ${guide.linkedinPlaybook.connectionNote}`,
    `  [Post-DM]   ${guide.linkedinPlaybook.postAcceptDm}`,
    `  [Follow-up] ${guide.linkedinPlaybook.followUp}`,
  ];
  return lines.join('\n');
}

export function renderVeteranLint(res) {
  const lines = [
    `Veteran Voice Check: ${res.verdict} (seat: ${res.seat}, stage: ${res.stage}, ${res.charCount} chars)`,
    `Insider terms used: ${res.matchedInsiderTerms.join(', ') || 'none'}`,
  ];
  if (res.issues.length) {
    lines.push('BLOCKING issues:');
    for (const i of res.issues) lines.push(`  - [${i.code}] ${i.reason}`);
  }
  if (res.warnings.length) {
    lines.push('Warnings:');
    for (const w of res.warnings) lines.push(`  - [${w.code}] ${w.reason}`);
  }
  if (!res.issues.length && !res.warnings.length) lines.push('Clean — reads peer-to-peer with zero tourist tells or guard violations.');
  return lines.join('\n');
}

export function renderLinkedinDraft(d) {
  const lines = [
    `=== LINKEDIN SOURCING DRAFT (${d.seat} / ${d.stage} / ${d.metro.label} / ${d.sector}) ===`,
    `Delivery: ${d.deliveryMode}`,
    `Voice check: ${d.lint.verdict} (${d.lint.charCount} chars)`,
    '',
    d.draftText,
    '',
    `Pre-send checks (human principal):`,
    ...d.preSendChecklist.map((c) => `  - ${c}`),
  ];
  if (d.lint.issues.length) {
    lines.push('', 'LINT BLOCKERS:', ...d.lint.issues.map((i) => `  - [${i.code}] ${i.reason}`));
  }
  return lines.join('\n');
}

export function renderObjections(list) {
  if (!list.length) return 'No objection playbooks matched that topic.';
  const lines = [`=== 10-YEAR CRE VETERAN OBJECTION PLAYBOOK (${list.length}) ===`, ''];
  for (const o of list) {
    lines.push(`[${o.id}] "${o.question}"`);
    lines.push(`  What they are really testing: ${o.whatTheyAreTesting}`);
    lines.push(`  Veteran response: ${o.veteranResponse}`);
    lines.push(`  Never say: ${o.neverSay.join(' | ')}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export function renderProfileBlueprint(bp) {
  const lines = [
    `=== LINKEDIN PRINCIPAL PROFILE BLUEPRINT (${bp.principalName}) ===`,
    '',
    `Headline:`,
    `  ${bp.headline}`,
    '',
    `About:`,
    ...bp.about.split('\n').map((l) => `  ${l}`),
    '',
    `Rules:`,
    ...bp.principles.map((p) => `  - ${p}`),
    '',
    `Authority content pillars (aggregate public data only — never name banks, borrowers, or properties):`,
    ...bp.contentPillars.map((c) => `  - ${c.title}: ${c.exampleAngle}`),
  ];
  return lines.join('\n');
}

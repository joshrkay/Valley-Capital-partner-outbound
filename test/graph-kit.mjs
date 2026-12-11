// Shared set-up for the pipeline graph tests (test/graph-*.test.mjs). Every bank, person, property, page and figure is invented;
// every folder is a throwaway outside the repository; every model client is a fake. No network and no live model.
import { join } from 'node:path';
import { appendFileSync } from 'node:fs';
import { makeDir, put, account, ctxWith, SENDER, sent, fakeClient, textReply, loadJson } from './kit.mjs';
import { readJsonl } from '../src/store.mjs';
import { loadRules } from '../src/rules.mjs';
import { loadCreKnowledge } from '../src/cre-veteran.mjs';
import { loadAnalysisPlaybooks } from '../src/analysis.mjs';
import { importListingComps } from '../src/market-intel.mjs';
import { registerDocument } from '../src/dataroom.mjs';
import { startThread, resumeThread } from '../src/graph/pipeline.mjs';

// No test may reach the network: any attempt fails loudly.
globalThis.fetch = () => { throw new Error('network call in a test'); };

export const DAY = '2026-12-10';
export const NOW = new Date(`${DAY}T15:00:00Z`);
export const BY = 'Pat Example';
export const DEAL = 'saguaro-01';
export const rules = loadRules();
export const { knowledge } = loadCreKnowledge();
export const { playbooks, metros } = loadAnalysisPlaybooks();
export const methods = loadJson('methods.json');

const LENDER = 'First Desert Community Bank';
export const LEAD = Object.freeze({
  id: 'lead-001', label: 'Saguaro Suites Hotel', sector: 'hospitality', metro: 'Phoenix', county: 'Maricopa', state: 'AZ', balance: 9_500_000, size: 105, noi: 720_000,
  pipOrCapex: 1_800_000, maturityDate: '2027-02-15', holderKind: 'bank', paymentStatus: 'nonperforming',
  ownershipInput: { titleEntity: 'Saguaro Hospitality Holdings LLC', recordedLender: LENDER, fdicCert: 12345 },
});

// ---- Fake models ---------------------------------------------------------------------------------------------------------------------
const FDIC = 'https://banks.data.fdic.gov/bankfind-suite/bankfind/details/12345';
const FDIC_TEXT = 'First Desert Community Bank, Phoenix, AZ. FDIC Certificate 12345. Status: Inactive. On March 1, 2023 First Desert Community Bank merged into Canyon State Bank, Tucson, AZ.';
const NIC = 'https://www.ffiec.gov/npw/Institution/Profile/900001';
const NIC_TEXT = 'Canyon State Bank, Tucson, AZ. Institution status: Active. Canyon State Bank acquired First Desert Community Bank in 2023.';
const fetchBlocks = (id, url, text) => [
  { type: 'server_tool_use', id, name: 'web_fetch', input: { url } },
  { type: 'web_fetch_tool_result', tool_use_id: id, content: { type: 'web_fetch_result', url, retrieved_at: `${DAY}T10:00:00Z`, content: { type: 'document', title: 'Page', source: { type: 'text', media_type: 'text/plain', data: text } } } },
];
const finding = (o) => ({ id: 'a', question_id: 'successor', claim_type: 'successor', subject: LENDER, value_name: 'Canyon State Bank', value_kind: 'bank', value_id: '', effective_date: '2023-03-01', quote: 'First Desert Community Bank merged into Canyon State Bank', source_url: FDIC, source_title: 'BankFind', contact_name: '', contact_role: '', contact_email: '', contact_phone: '', ...o });
const researchReply = () => ({
  content: [...fetchBlocks('f0', FDIC, FDIC_TEXT), ...fetchBlocks('f1', NIC, NIC_TEXT), { type: 'text', text: JSON.stringify({ findings: [finding({}), finding({ id: 'b', quote: 'Canyon State Bank acquired First Desert Community Bank in 2023', source_url: NIC })], gaps: [] }) }],
  stop_reason: 'end_turn', usage: { input_tokens: 4000, output_tokens: 1000 }, model: 'fake-model',
});
const supportReply = (params) => {
  const items = JSON.parse(params.messages[0].content.replace(/^<items>|<\/items>$/g, ''));
  return textReply({ verdicts: items.map((i) => ({ id: i.id, supports: 'yes' })) });
};
// A research turn, then the support check for every finding it is shown. `failFirst` makes the first call fail, as a dropped connection would.
export const detectiveClient = ({ failFirst = false } = {}) => fakeClient([...(failFirst ? [new Error('connection reset (invented)')] : []), researchReply(), supportReply]);

export const SPONSOR_MARK = 'SPONSOR-ONLY-PHRASE the claim sits above the collateral value so the collateral sets the price';
export const SKEPTIC_MARK = 'SKEPTIC-ONLY-PHRASE the income will not hold through a contested foreclosure';
export const sponsorRead = (over = {}) => ({
  stance: 'pursue_with_conditions', summary: SPONSOR_MARK, challenges: [],
  risks: [{ category: 'franchise_management', risk: 'A flag loss on transfer would break the payoff case.', evidenceNeeded: 'The franchise agreement and comfort letter.' }],
  questions: ['Is the loan on non-accrual?'],
  paths: [{ path: 'dpo', case: 'The borrower has a refinance gap and a reason to pay off at a discount.', dependsOn: 'A refinance term sheet in hand.' }],
  ...over,
});
export const skepticRead = (over = {}) => ({
  stance: 'proceed_only_if_cleared', summary: SKEPTIC_MARK,
  challenges: [{ assumption: 'capRate', direction: 'higher', proposedValue: 0.11, reason: 'Distressed limited-service hotels trade wider than the table cap rate.', evidenceNeeded: 'The document that settles it.' }],
  risks: [{ category: 'tax_liens', risk: 'Unpaid occupancy and property taxes would prime the mortgage.', evidenceNeeded: 'A tax certificate.' }],
  questions: ['Are property and occupancy taxes current?'],
  ...over,
});
const replies = (list) => fakeClient(list.map((r) => (r instanceof Error || typeof r === 'function' ? r : textReply(r))));
export const allCalls = (client) => JSON.stringify(client.calls.map((c) => c.params));

// ---- A data folder with one researched bank account whose letter (step 1) already went ----------------------------------------------
const listings = () => [1, 2, 3, 4].map((n) => ({
  sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix', source: 'crexi', url: `https://www.crexi.com/properties/${n}/invented`,
  status: 'active', seenOn: '2026-12-01', askingPrice: 10_500_000 + n * 1000, size: 100, priceReduced: n === 1,
}));

// clients: pass `sponsor`/`skeptic` as arrays of replies (objects, Errors or functions), or leave them for one usable read each.
export function world({ acct = account(), research = { riskScreen: { approach: 'ok', reasons: [] } }, sponsor = [sponsorRead()], skeptic = [skepticRead()], chair = null, detective = null, withMethods = true } = {}) {
  const dir = makeDir();
  put(dir, `facts/${acct.id}.json`, []);
  put(dir, 'senders.json', { senders: [SENDER] });
  put(dir, `accounts/${acct.id}.json`, acct);
  put(dir, 'touches.jsonl', `${JSON.stringify({ ...sent(acct.id, 1, 'letter', '2026-12-01'), institution: acct.name })}\n`);
  if (research) put(dir, `research/${acct.id}.json`, research);
  importListingComps({ dir, records: listings(), by: BY, metros, now: DAY });
  const clients = { detective: detective ?? detectiveClient(), sponsor: replies(sponsor), skeptic: replies(skeptic), ...(chair ? { chair: replies(chair) } : {}) };
  const deps = {
    clients, rules, knowledge, playbooks, methods: withMethods ? methods : null, now: () => NOW,
    // The guard's context as the command line builds it: the touch log is read fresh, so a send recorded between two steps is seen.
    ctx: () => ({ ...ctxWith(), touches: readJsonl(join(dir, 'touches.jsonl')) }),
  };
  return { dir, deps, clients, acct };
}

export const start = (w, over = {}) => startThread({ dir: w.dir, lead: LEAD, by: BY, deps: w.deps, threadId: 'thread-one', ...over });
export const answer = (w, gate, a, over = {}) => resumeThread({ dir: w.dir, threadId: 'thread-one', gate, answer: a, by: BY, deps: w.deps, ...over });
// What a principal does outside the graph: sends the approved draft, so the send is on the touch log.
export const principalSends = (w, step = 2) => appendFileSync(join(w.dir, 'touches.jsonl'), `${JSON.stringify({ ...sent(w.acct.id, step, 'email', DAY), institution: w.acct.name })}\n`);

// ---- The seller's documents, registered by a principal with the dataroom commands ----------------------------------------------------
const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const csv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\n');
const MONTHS = ['Dec-25', 'Jan-26', 'Feb-26', 'Mar-26', 'Apr-26', 'May-26', 'Jun-26', 'Jul-26', 'Aug-26', 'Sep-26', 'Oct-26', 'Nov-26'];
const flat = (label, monthly, total = monthly * 12) => [label, ...MONTHS.map(() => monthly), total];
const TAPE = csv([
  ['Loan ID', 'Property Name', 'Property Type', 'Metro', 'UPB', 'Total Payoff', 'Units', 'Interest Rate', 'Lien Position', 'Status'],
  ['L-100', 'Invented Suites', 'Hotel', 'Phoenix', '$9,000,000', '$9,500,000', 100, '6.75%', 'First', 'Non-performing'],
]);
const T12 = csv([
  ['Invented Suites - Trailing 12'], [], ['', ...MONTHS, 'Total'], ['Income'],
  flat('Room Revenue', 294000), flat('Other Income', 6000), flat('Total Revenue', 300000),
  ['Operating Expenses'],
  flat('Real Estate Taxes', 20000), flat('Insurance', 10000), flat('Utilities', 20000), flat('Repairs & Maintenance', 20000), flat('Payroll', 100000), flat('Management Fee', 10000),
  flat('Total Operating Expenses', 180000), flat('Net Operating Income', 120000),
]);
const STR = csv([
  ['Invented Suites - STR style export'], ['', ...MONTHS, 'Total'],
  ['Rooms', ...MONTHS.map(() => 100), ''], ['Rooms Available', ...MONTHS.map(() => 3000), 36000], ['Rooms Sold', ...MONTHS.map(() => 2100), 25200],
  ['Room Revenue', ...MONTHS.map(() => '$294,000'), '$3,528,000'], ['Occupancy', ...MONTHS.map(() => '70.0%'), '70.0%'],
  ['ADR', ...MONTHS.map(() => '$140.00'), '$140.00'], ['RevPAR', ...MONTHS.map(() => '$98.00'), '$98.00'],
]);
export function registerDocuments(w, dealId = DEAL) {
  const inbox = makeDir();
  const add = (name, data, kind, extra = {}) => { put(inbox, name, data); return registerDocument({ dir: w.dir, dealId, file: join(inbox, name), kind, by: BY, now: NOW, ...extra }); };
  return { tape: add('tape.csv', TAPE, 'loan_tape', { asOf: '2026-12-01' }), t12: add('t12.csv', T12, 't12'), str: add('str.csv', STR, 'str_report') };
}

// ---- Walking a thread to a gate -------------------------------------------------------------------------------------------------------
export const CHASE = Object.freeze({ decision: 'chase', accountId: 'acme-bank', submarket: 'North Phoenix' });
export const REPLIED = Object.freeze({ outcome: 'replied', category: 'interested', replyDate: DAY });
export const ROOM = Object.freeze({ stage: 'data_room_open', dealId: DEAL, assetId: 'L-100' });

export async function toOutreachGate(w) { await start(w); return answer(w, 'gate_chase', CHASE); }
export async function toDocumentsGate(w) { await toOutreachGate(w); principalSends(w); return answer(w, 'gate_outreach', REPLIED); }
export async function toPacketGate(w) {
  await toDocumentsGate(w);
  await answer(w, 'gate_documents', { stage: 'nda_sent' });
  await answer(w, 'gate_documents', { stage: 'nda_signed' });
  return answer(w, 'gate_documents', ROOM);
}
export async function toDecisionGate(w) { await toPacketGate(w); registerDocuments(w); return answer(w, 'gate_packet', { action: 'rebuild' }); }

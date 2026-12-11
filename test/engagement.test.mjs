// The engagement pipeline (src/engagement.mjs): lead -> who decides -> worth a touch -> submarket -> draft -> approval -> a Gmail draft.
// Invented banks, people and listings; a fake Gmail; no network and no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { makeDir, put, account, ctxWith, SENDER, sent, loadJson, REPO } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { loadRules } from '../src/rules.mjs';
import { loadCreKnowledge, VETERAN_SEATS } from '../src/cre-veteran.mjs';
import { lintOutput, approveDraft } from '../src/draft.mjs';
import { createGmailDraft } from '../src/mailbox.mjs';
import { importListingComps } from '../src/market-intel.mjs';
import {
  SEAT_AUDIENCE, evaluateLead, buildHouseFacts, composeVeteranOutput, findLeadLeaks, planEngagement, writeEngagementDraft, renderEngagementPlan,
} from '../src/engagement.mjs';

const rules = loadRules();
const { knowledge } = loadCreKnowledge();
const metros = loadJson('metros.json').metros;
const DAY = '2026-12-10';
const NOW = new Date(`${DAY}T15:00:00Z`);

const LEAD = {
  id: 'lead-001', label: 'Saguaro Suites Hotel', sector: 'hospitality', metro: 'Phoenix', balance: 9_500_000, size: 105, noi: 720_000, pipOrCapex: 1_800_000,
  maturityDate: '2027-02-15', holderKind: 'bank', paymentStatus: 'nonperforming',
  ownershipInput: { titleEntity: 'Saguaro Hospitality Holdings LLC', recordedLender: 'First Desert Community Bank', fdicCert: 12345 },
};
const listings = () => [1, 2, 3, 4].map((n) => ({
  sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix', source: 'crexi', url: `https://www.crexi.com/properties/${n}/invented`,
  status: 'active', seenOn: '2026-12-01', askingPrice: 10_500_000 + n * 1000, size: 100, priceReduced: n === 1,
}));
const marketBrief = (sector) => ({ asOfDate: DAY, talkingPoints: [{ id: 'asking_basis', use: 'outreach_safe', comps: 5, text: `The 5 ${sector} listings we track in North Scottsdale are asking a median of about $105,000 a unit, and about a third have cut price.` }] });

// A data folder with one researched bank account whose letter (step 1) already went, so the next step is the email.
function world({ acct = account(), research = { riskScreen: { approach: 'ok', reasons: [] } }, withListings = true, facts = [] } = {}) {
  const dir = makeDir();
  if (facts) put(dir, `facts/${acct.id}.json`, facts);
  put(dir, 'senders.json', { senders: [SENDER] });
  put(dir, `accounts/${acct.id}.json`, acct);
  put(dir, 'touches.jsonl', `${JSON.stringify({ ...sent(acct.id, 1, 'letter', '2026-12-01'), institution: acct.name })}\n`);
  if (research) put(dir, `research/${acct.id}.json`, research);
  if (withListings) importListingComps({ dir, records: listings(), by: 'Pat Example', metros, now: DAY });
  return dir;
}
const ctxFor = (dir) => ({ ...ctxWith(), touches: readJsonl(join(dir, 'touches.jsonl')) });
const draft = (dir, over = {}) => writeEngagementDraft({ dir, account: readJson(join(dir, 'accounts', 'acme-bank.json')), lead: LEAD, submarket: 'North Phoenix', senderId: 'pat', date: DAY, ctx: ctxFor(dir), rules, knowledge, now: NOW, ...over });

test('a lead is resolved to the seat that decides, and gated: out of box, no holder, or nothing urgent means no touch', () => {
  const ok = evaluateLead({ lead: LEAD, asOfDate: DAY });
  assert.equal(ok.worthATouch, true);
  assert.equal(ok.whoToContact.seat, 'special_assets');
  assert.equal(ok.whoToContact.capitalStructure, 'bank_whole_loan');
  assert.match(ok.notes.join(' '), /not verified/);

  assert.deepEqual(evaluateLead({ lead: { ...LEAD, balance: 400_000 }, asOfDate: DAY }).holds.map((h) => h.code), ['OUT_OF_BOX']);
  const noHolder = evaluateLead({ lead: { ...LEAD, ownershipInput: {} }, asOfDate: DAY });
  assert.equal(noHolder.worthATouch, false);
  assert.ok(noHolder.holds.some((h) => h.code === 'HOLDER_UNKNOWN'));
  const cmbs = evaluateLead({ lead: { ...LEAD, holderKind: 'trust', ownershipInput: { cmbsTrustCik: '1234567', specialServicer: 'Invented Servicing' } }, asOfDate: DAY });
  assert.equal(cmbs.whoToContact.seat, 'servicer');
});

test('every seat, sector and channel passes the house linter, with or without a market line; the one exception is a house rule, not a template fault', () => {
  for (const seat of VETERAN_SEATS) for (const sector of ['hospitality', 'multifamily', 'retail']) for (const withMarket of [true, false]) for (const channel of ['email', 'letter']) for (const metroLabel of ['Phoenix', 'Los Angeles']) {
    const houseFacts = buildHouseFacts({ knowledge, brief: withMarket ? marketBrief(sector) : null });
    const out = composeVeteranOutput({ knowledge, rules, seat, sector, metroLabel, channel, houseFacts });
    const acct = account({ audience: SEAT_AUDIENCE[seat], type: SEAT_AUDIENCE[seat], sectors: [sector] });
    const { errors } = lintOutput({ channel, account: acct, out, facts: houseFacts, allFacts: houseFacts, rules, sender: SENDER });
    // The bank's required confidentiality claim is approved for hospitality only (claims.json); the linter must say so rather than pass.
    const expected = SEAT_AUDIENCE[seat] === 'bank' && sector !== 'hospitality' ? ['CLAIM_WRONG_SECTOR'] : [];
    assert.deepEqual(errors.map((e) => e.code), expected, `${seat}/${sector}/${withMarket ? 'market' : 'no market'}/${channel}/${metroLabel}: ${JSON.stringify(errors)}`);
    assert.equal(out.personalization.length, withMarket ? 1 : 0);
  }
});

test('each seat hears its own words: a bank reads "loan sale" and OREO, a servicer reads "note sale" and REO', () => {
  const body = (seat) => composeVeteranOutput({ knowledge, rules, seat, sector: 'hospitality', metroLabel: 'Phoenix', channel: 'email', houseFacts: buildHouseFacts({ knowledge }) });
  const servicer = `${body('servicer').subject} ${body('servicer').body}`;
  assert.match(servicer, /note sales/);
  assert.ok(!/\bloan sale\b|\bOREO\b/.test(servicer));
  const bank = body('special_assets').body;
  assert.match(bank, /OREO/);
  assert.ok(!/\bnote sale\b|\bREO\b/.test(bank));
});

test('the plan carries the whole chain and a preview, and nothing of the lead is in the message', () => {
  const dir = world();
  const plan = planEngagement({ lead: LEAD, submarket: 'North Phoenix', dir, asOfDate: DAY, rules, knowledge });
  assert.equal(plan.preview.seat, 'special_assets');
  assert.deepEqual(plan.preview.errors, []);
  assert.match(plan.preview.body, /The 4 hotel listings we track in North Phoenix are asking a median of about \$105,000 a key/);
  for (const secret of ['Saguaro', 'First Desert', 'lead-001', '9500000', '9,500,000']) assert.ok(!`${plan.preview.subject} ${plan.preview.body}`.includes(secret), secret);
  const text = renderEngagementPlan(plan);
  assert.match(text, /Who holds it: First Desert Community Bank/);
  assert.match(text, /Worth a touch: YES/);
  // A lead that is not worth a touch gets no preview at all.
  assert.equal(planEngagement({ lead: { ...LEAD, balance: 400_000 }, dir, asOfDate: DAY, rules, knowledge }).preview, null);
  // The plan reads only.
  assert.equal(readJson(join(dir, 'drafts', 'acme-bank', '2-email.json'), null), null);
});

test('the leak check catches a lead detail in a message, including the balance with commas', () => {
  assert.deepEqual(findLeadLeaks({ text: 'We buy hotel loans in Phoenix.', lead: LEAD }), []);
  assert.deepEqual(findLeadLeaks({ text: 'About the Saguaro Suites Hotel loan of $9,500,000.', lead: LEAD }).sort(), ['9500000', 'saguaro suites hotel']);
});

test('end to end: draft through the linter and guard, a principal approves, and it becomes a draft in the sender\'s own Gmail', async () => {
  const dir = world();
  const r = draft(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.status, r.channel, r.step, r.seat, r.marketLineUsed], ['draft', 'email', 2, 'special_assets', true]);
  assert.match(r.text, /^Subject: Direct buyer for Phoenix hotel loans and OREO\n\nHi Jordan,/);
  assert.ok(r.text.endsWith(rules.config.optOut.email), 'the fixed opt-out sentence is the last line');
  assert.ok(r.text.includes(SENDER.address));
  const rec = readJson(join(dir, 'drafts', 'acme-bank', '2-email.json'));
  assert.deepEqual([rec.origin, rec.model, rec.costUsd], ['veteran_engagement', null, 0]);
  assert.ok(!JSON.stringify(rec).includes('Saguaro') && !JSON.stringify(rec).includes('First Desert'), 'the stored draft holds nothing of the lead');

  const acct = readJson(join(dir, 'accounts', 'acme-bank.json'));
  const approved = approveDraft({ dir, account: acct, channel: 'email', step: 2, by: 'Pat Example', ctx: ctxFor(dir), rules, now: NOW });
  assert.equal(approved.ok, true, JSON.stringify(approved));

  const created = [];
  const gmail = { profile: async () => ({ emailAddress: SENDER.mailbox }), createDraft: async (raw) => { created.push(raw); return { id: 'd1', message: { threadId: 't1' } }; } };
  const made = await createGmailDraft({ dir, account: acct, step: 2, ctx: ctxFor(dir), client: gmail, by: 'Pat Example', now: NOW });
  assert.equal(made.ok, true, JSON.stringify(made));
  const mime = Buffer.from(created[0], 'base64url').toString('utf8');
  assert.match(mime, /^From: Pat Example <pat@example\.test>\r\nTo: jordan@acmebank\.test\r\nSubject: Direct buyer for Phoenix hotel loans and OREO\r\n/);
  assert.ok(mime.includes('about $105,000 a key'));
});

test('approval still refuses a hand-edited figure, and the house facts do not loosen the check for a model-written draft', () => {
  const dir = world();
  draft(dir);
  const file = join(dir, 'drafts', 'acme-bank', '2-email.json');
  const acct = readJson(join(dir, 'accounts', 'acme-bank.json'));
  const rec = readJson(file);
  put(dir, 'drafts/acme-bank/2-email.json', { ...rec, output: { ...rec.output, body: rec.output.body.replace('$105,000', '$61,500') } });
  assert.ok(approveDraft({ dir, account: acct, channel: 'email', step: 2, by: 'Pat Example', ctx: ctxFor(dir), rules, now: NOW }).errors.some((e) => e.code === 'FIGURE_NOT_IN_FACTS'));
  // The same record without the engagement origin gets no house facts: its figures are unsupported.
  put(dir, 'drafts/acme-bank/2-email.json', { ...rec, origin: undefined });
  assert.ok(approveDraft({ dir, account: acct, channel: 'email', step: 2, by: 'Pat Example', ctx: ctxFor(dir), rules, now: NOW }).errors.some((e) => e.code === 'FIGURE_NOT_IN_FACTS'));
});

test('the same gates as the model\'s drafter: no research, a risk screen, the guard, the sequence, a seat for the wrong audience, a lead not worth it', () => {
  assert.equal(draft(world({ research: null })).blocked, 'no_research');
  assert.equal(draft(world({ facts: null })).blocked, 'no_research');
  // A research file with no readable risk screen is not a clearance.
  assert.equal(draft(world({ research: {} })).blocked, 'risk');
  assert.equal(draft(world({ research: { riskScreen: { approach: 'proceed' } } })).blocked, 'risk');
  assert.equal(draft(world({ research: { riskScreen: { approach: 'do_not_approach', reasons: ['Invented reason.'] } } })).blocked, 'risk');
  const wait = world({ research: { riskScreen: { approach: 'wait', reasons: ['Invented reason.'] } } });
  assert.equal(draft(wait).blocked, 'risk');
  assert.equal(draft(wait, { ackRisk: true }).ok, true);

  const dir = world();
  assert.equal(draft(dir, { ctx: { ...ctxFor(dir), kill: true } }).blocked, 'guard');
  assert.equal(draft(dir, { seat: 'servicer' }).blocked, 'seat');
  assert.equal(draft(dir, { lead: { ...LEAD, balance: 400_000 } }).blocked, 'lead');
  // After the email (step 2) the next step is a LinkedIn note, which this drafter does not write.
  const later = { ...ctxFor(dir), touches: [...ctxFor(dir).touches, { ...sent('acme-bank', 2, 'email', '2026-12-05'), institution: 'Acme Community Bank' }] };
  assert.equal(draft(dir, { ctx: later }).blocked, 'channel');
});

test('with no comps the message falls back to the sector line and says what to look up; a multifamily bank draft is blocked by the claim rule', () => {
  const dir = world({ withListings: false });
  const r = draft(dir);
  assert.deepEqual([r.status, r.marketLineUsed], ['draft', false]);
  assert.match(r.text, /The hotel loans we see are mostly stuck on two things/);
  assert.match(r.marketGaps.join(' '), /Crexi or LoopNet/);

  const mf = world({ acct: account({ sectors: ['multifamily'] }), withListings: false });
  const blocked = draft(mf, { lead: null, sector: 'multifamily', metro: 'Austin' });
  assert.equal(blocked.status, 'blocked');
  assert.deepEqual(blocked.errors.map((e) => e.code), ['CLAIM_WRONG_SECTOR']);
  assert.deepEqual(blocked.next, []);
});

test('the module calls no model and no network, and never loads the private relationship network or deals', () => {
  const src = readFileSync(join(REPO, 'src', 'engagement.mjs'), 'utf8');
  assert.ok(!/\bfetch\s*\(|anthropic|callJson|node:https?/i.test(src));
  assert.ok(!/['"`](?:network|routes|deals)\//.test(src) && !/from '\.\/(?:network|routes|deals|underwrite)\.mjs'/.test(src));
});

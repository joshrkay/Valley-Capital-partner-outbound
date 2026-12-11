// Conversations (src/conversations.mjs): what happens after a lender replies. Invented banks and people; no network and no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { makeDir, put, account, ctxWith, SENDER, sent, fakeClient, textReply, loadJson, REPO } from './kit.mjs';
import { readJson, readJsonl, listFiles } from '../src/store.mjs';
import { loadRules } from '../src/rules.mjs';
import { loadCreKnowledge } from '../src/cre-veteran.mjs';
import { lintOutput } from '../src/draft.mjs';
import { CATEGORIES } from '../src/mailbox.mjs';
import { loadMethods, recordVerdict } from '../src/improve.mjs';
import { expandBody } from '../src/lint.mjs';
import {
  loadConversationPlaybook, validatePlaybook, classifyObjection, classifyObjectionWithModel, planResponse, writeResponseDraft, composeResponse,
  findResponseLeaks, conversationMethod, renderConversationCard, TEMPLATE_AUDIENCES, UNKNOWN, SUGGESTION_NOTICE,
  STAGES, recordStage, readStages, threadStatus, allowedNextStages, conversationResult, renderThreadStatus,
} from '../src/conversations.mjs';

const rules = loadRules();
const { knowledge } = loadCreKnowledge();
const playbook = loadConversationPlaybook();
const methods = loadMethods();
const DAY = '2026-12-10';
const NOW = new Date(`${DAY}T15:00:00Z`);
const SECTORS = ['hospitality', 'multifamily', 'retail'];
const SEAT_OF = { bank: 'special_assets', servicer: 'servicer', broker: 'broker', counsel: 'counsel' };
const respondEntries = playbook.entries.filter((e) => e.action === 'respond');

const REPLY_EVENT = (id = 'acme-bank', type = 'reply') => ({ type, accountId: id, institution: 'Acme Community Bank', date: '2026-12-08' });
const history = (id = 'acme-bank') => [sent(id, 1, 'letter', '2026-12-01'), sent(id, 2, 'email', '2026-12-05')];
const ctxReplied = (extra = [], over = {}) => ctxWith({ touches: [...history(), REPLY_EVENT(), ...extra], ...over });
const reply = (over = {}) => ({ category: 'interested', date: '2026-12-08', subject: 'Re: Direct buyer', snippet: 'Happy to talk. What do you need from us?', ...over });
const plan = (over = {}) => planResponse({ dir: makeDir(), account: account(), reply: reply(), senderId: 'pat', playbook, rules, knowledge, ctx: ctxReplied(), now: NOW, ...over });

test('the playbook loads, covers every category, and a no-message entry can never carry a template', () => {
  for (const c of CATEGORIES.filter((x) => x !== 'reply')) assert.ok(playbook.entries.some((e) => e.id === c), c);
  for (const id of ['opt_out', 'bounce', 'out_of_office', 'not_now', 'not_now_next_quarter']) assert.equal(playbook.entries.find((e) => e.id === id).templates, undefined, id);
  const withTemplate = (id) => ({ ...playbook, entries: playbook.entries.map((e) => (e.id === id ? { ...e, templates: respondEntries[0].templates } : e)) });
  for (const id of ['opt_out', 'bounce', 'out_of_office', 'not_now']) assert.throws(() => validatePlaybook(withTemplate(id)), /must carry no template/, id);
  // A closed category cannot be re-labelled as a response either.
  assert.throws(() => validatePlaybook({ ...playbook, entries: playbook.entries.map((e) => (e.id === 'opt_out' ? { ...e, action: 'respond', templates: respondEntries[0].templates } : e)) }), /must have the action "closed"/);
  assert.throws(() => validatePlaybook({ ...playbook, entries: playbook.entries.filter((e) => e.id !== 'bounce') }), /no entry for the "bounce"/);
  assert.throws(() => validatePlaybook({ ...playbook, timing: { ...playbook.timing, notNowRevisitDays: 0 } }), /notNowRevisitDays/);
  // House wording only: no address, no link and no figure anywhere in a template.
  for (const e of respondEntries) for (const t of Object.values(e.templates)) assert.ok(!/\d|@|https?:/.test(`${t.subject} ${t.opener} ${t.ask}`), e.id);
});

test('every template, for every audience and sector it is written for, passes the house linter', () => {
  let checked = 0;
  for (const entry of respondEntries) for (const [audience, template] of Object.entries(entry.templates)) for (const sector of SECTORS) {
    assert.ok(TEMPLATE_AUDIENCES.includes(audience));
    const out = composeResponse({ playbook, template, rules, audience, sector });
    const acct = account({ audience, type: audience, sectors: [sector] });
    const { errors } = lintOutput({ channel: 'email', account: acct, out, facts: [], allFacts: [], rules, sender: SENDER });
    // The bank's required confidentiality claim is approved for hospitality only (claims.json); the linter must say so rather than pass.
    const expected = audience === 'bank' && sector !== 'hospitality' ? ['CLAIM_WRONG_SECTOR'] : [];
    assert.deepEqual(errors.map((e) => e.code), expected, `${entry.id}/${audience}/${sector}: ${JSON.stringify(errors)}\n${expandBody(out.body, rules.claims, '')}`);
    assert.deepEqual(findResponseLeaks({ out }), [], `${entry.id}/${audience}/${sector}`);
    checked += 1;
  }
  assert.ok(checked >= 100, `${checked} template cases`);
});

test('each audience hears its own words: a bank reads "loan sale" and OREO, a servicer reads "note sale" and REO', () => {
  const all = (audience) => respondEntries.map((e) => e.templates[audience]).filter(Boolean).map((t) => `${t.subject} ${t.opener} ${t.ask}`).join(' ');
  assert.match(all('bank'), /loan sale/);
  assert.match(all('bank'), /OREO/);
  assert.ok(!/\bnote sale|\bREO\b/.test(all('bank')));
  assert.match(all('servicer'), /note sale/);
  assert.match(all('servicer'), /\bREO\b/);
  assert.ok(!/\bloan sale\b|\bOREO\b/.test(all('servicer')));
  // Nobody is asked for a price, a list, or told a deadline; no reply promises anything about funds in its own words.
  for (const audience of TEMPLATE_AUDIENCES) assert.ok(!/proof of funds|cents on the dollar|quarter-end|what you have|borrower's name/i.test(all(audience)), audience);
});

test('the rules match an objection, say "unknown" when nothing matches, and never pick between two', () => {
  const sort = (snippet, category = 'reply') => classifyObjection({ category, subject: 'Re: hello', snippet, playbook });
  const cases = {
    no_loan_sales: 'Thanks, but we do not sell loans.',
    proof_of_funds: 'Before we go further, please send me your proof of funds.',
    nda_first: "We'd need an NDA first.",
    pricing: "What's your pricing on these?",
    working_with_borrower: 'We are working it out with the borrower at the moment.',
    talk_to_broker: 'You should talk to our broker about that.',
    not_now_next_quarter: 'Not right now, maybe next quarter.',
    borrower_inquiry: 'Is this a borrower inquiry?',
    loan_sold_or_paid_off: 'That one paid off in the spring.',
  };
  for (const [id, snippet] of Object.entries(cases)) assert.deepEqual(sort(snippet), { id, source: 'keywords', candidates: [] }, id);
  assert.deepEqual(sort('Thank you for your note. Let me think about it.'), { id: UNKNOWN, source: 'none', candidates: [] });
  // Two objections in one reply: no guess, both named.
  const two = classifyObjection({ category: 'interested', subject: '', snippet: 'Send an NDA and tell me your pricing.', playbook });
  assert.deepEqual([two.id, two.source, two.candidates.sort()], [UNKNOWN, 'ambiguous', ['nda_first', 'pricing']]);
  // With no objection, a sorted category is its own entry; an opt-out, bounce or auto-reply is never read for objections.
  assert.equal(sort('Yes, let us talk.', 'interested').id, 'interested');
  assert.equal(sort('Not my area.', 'wrong_person').id, 'wrong_person');
  for (const c of ['opt_out', 'bounce', 'out_of_office']) assert.deepEqual(sort('What is your pricing? Send an NDA.', c), { id: c, source: 'category', candidates: [] });
  assert.throws(() => sort('x', 'angry'), /Unknown reply category/);
});

test('an opt-out or a bounce can never yield a draft: by category, by the log, or by a suppression entry', () => {
  for (const category of ['opt_out', 'bounce']) {
    const card = plan({ reply: reply({ category, snippet: 'We would love to talk. Send an NDA.' }) });
    assert.deepEqual([card.action, card.draft, card.closed, card.entry], ['closed', null, true, category]);
    assert.match(card.status, /closed to outreach/);
    assert.equal(card.proposedVerdict, null);
  }
  // The log outranks the category handed in: an account that opted out or bounced stays closed even if a later reply looks warm.
  for (const type of ['opt_out', 'bounce']) {
    const card = plan({ ctx: ctxReplied([REPLY_EVENT('acme-bank', type)]) });
    assert.deepEqual([card.action, card.draft, card.category], ['closed', null, type]);
  }
  // A suppressed person or address closes it too, whatever the reply says.
  const person = plan({ ctx: ctxReplied([], { suppression: [{ type: 'person', value: 'Jordan Sample', reason: 'opt_out' }] }) });
  assert.deepEqual([person.action, person.draft], ['closed', null]);
  assert.match(person.closedBecause, /SUPPRESSED_PERSON/);
  const address = plan({ ctx: ctxReplied([], { suppression: [{ type: 'email', value: 'jordan@acmebank.test', reason: 'opt_out' }] }) });
  assert.equal(address.draft, null);
  // Every category and every objection, on a closed account: still no draft.
  for (const category of CATEGORIES) for (const snippet of ['Send an NDA.', 'What is your pricing?', '']) {
    assert.equal(plan({ reply: reply({ category, snippet }), ctx: ctxReplied([REPLY_EVENT('acme-bank', 'opt_out')]) }).draft, null, `${category}/${snippet}`);
  }
  assert.match(renderConversationCard(plan({ reply: reply({ category: 'opt_out' }) })), /CLOSED:.*No draft\.$/s);
});

test('out of office waits for a date, not-now sets a dated revisit, and neither writes a word', () => {
  const ooo = plan({ reply: reply({ category: 'out_of_office', snippet: 'I am out. For urgent matters contact Alex.' }) });
  assert.deepEqual([ooo.action, ooo.draft, ooo.revisitOn], ['wait', null, '2026-12-15']);
  assert.equal(plan({ reply: reply({ category: 'out_of_office', returnDate: '2027-01-04' }) }).revisitOn, '2027-01-06');
  assert.throws(() => plan({ reply: reply({ category: 'out_of_office', returnDate: 'January' }) }), /returnDate/);

  const notNow = plan({ reply: reply({ category: 'not_now', snippet: 'Nothing for you today.' }) });
  assert.deepEqual([notNow.action, notNow.draft, notNow.revisitOn, notNow.entry], ['revisit', null, '2027-03-08', 'not_now']);
  // "Next quarter" moves the date to two weeks into the next quarter; a recognized objection explains it but still sends nothing.
  const quarter = plan({ reply: reply({ category: 'not_now', snippet: 'Try me again next quarter.' }) });
  assert.deepEqual([quarter.action, quarter.draft, quarter.revisitOn, quarter.objection], ['revisit', null, '2027-01-15', 'not_now_next_quarter']);
  const workout = plan({ reply: reply({ category: 'not_now', snippet: 'We are working it out with the borrower.' }) });
  assert.deepEqual([workout.action, workout.draft, workout.objection], ['revisit', null, 'working_with_borrower']);
  assert.match(workout.likelyMeans, /forbearance or modification/);
  // The same wait when the sorter left it as a plain reply.
  const plain = plan({ reply: reply({ category: 'reply', snippet: 'Maybe after year-end.' }) });
  assert.deepEqual([plain.action, plain.draft, plain.revisitOn], ['revisit', null, '2027-01-15']);
});

test('interested gets an NDA and data-room ask, the document checklist and the hard stops', () => {
  const card = plan();
  assert.deepEqual([card.action, card.entry, card.draft.status, card.nextStep.id], ['respond', 'interested', 'suggestion', 'nda']);
  assert.deepEqual(card.draft.errors, []);
  assert.match(card.draft.text, /^Subject: Next step on a confidentiality agreement\n\nHi Jordan,/);
  assert.match(card.draft.text, /We sign a confidentiality agreement, yours or ours, before any loan-level information is shared\./);
  assert.match(card.draft.text, /twelve months of operating statements, the franchise agreement and the latest appraisal/);
  assert.ok(card.draft.text.endsWith(rules.config.optOut.email) && card.draft.text.includes(SENDER.address));
  assert.ok(card.documentChecklist.some((d) => /Loan tape/.test(d)) && card.documentChecklist.some((d) => /STR report/.test(d)));
  assert.ok(card.whenDocumentsArrive.length > 0);
  assert.ok(card.hardStops.some((h) => /No price/.test(h)) && card.hardStops.some((h) => /borrower/.test(h)) && card.hardStops.some((h) => /approved claims/.test(h)));
  assert.equal(card.status, SUGGESTION_NOTICE);
  const shown = renderConversationCard(card);
  assert.match(shown, /Suggested reply/);
  assert.match(shown, /does not send it and does not put it in your mailbox/);
  // The multifamily checklist is its own; a bank multifamily reply is blocked by the claim rule, not quietly passed.
  const mf = plan({ account: account({ sectors: ['multifamily'] }) });
  assert.ok(mf.documentChecklist.some((d) => /rent roll/i.test(d)));
  assert.deepEqual([mf.draft.status, mf.draft.errors.map((e) => e.code)], ['blocked', ['CLAIM_WRONG_SECTOR']]);
  assert.match(renderConversationCard(mf), /BLOCKED, do not use as written/);
});

test('every response entry yields a clean suggestion for every audience it is written for', () => {
  for (const entry of respondEntries) for (const audience of Object.keys(entry.templates)) {
    const acct = account({ audience, type: audience });
    const category = entry.kind === 'category' ? entry.id : entry.categories.find((c) => c !== 'not_now');
    const card = plan({ account: acct, seat: SEAT_OF[audience], reply: reply({ category, snippet: '', ...(entry.kind === 'objection' ? { objection: entry.id } : {}) }) });
    assert.deepEqual([card.entry, card.action, card.draft?.status, card.draft?.errors], [entry.id, 'respond', 'suggestion', []], `${entry.id}/${audience}: ${JSON.stringify(card.draft?.errors ?? card.blocked)}`);
    assert.ok(!/\d/.test(card.draft.bodyRaw), 'no number in what the template wrote');
  }
});

test('wrong person: a short thank-you that asks who handles it, never a guessed name, and a proposed ownership verdict', () => {
  const card = plan({ reply: reply({ category: 'wrong_person', snippet: 'I do not handle that. Try Morgan Riverton in credit admin.' }), methods });
  assert.deepEqual([card.entry, card.draft.status], ['wrong_person', 'suggestion']);
  assert.match(card.draft.text, /who handles loan sales or special assets at the bank/);
  assert.ok(!/Morgan|Riverton/.test(JSON.stringify(card)), 'the name in the reply is not carried anywhere on the card');
  assert.deepEqual(card.proposedVerdict, { element: 'ownership', key: 'acme-bank', result: 'wrong_seat', command: 'outbound improve record --element ownership --key acme-bank --result wrong_seat --by NAME' });
  // The verdict is a proposal the improvement loop accepts as it stands; nothing was recorded here.
  const dir = makeDir();
  assert.equal(recordVerdict({ dir, methods, element: card.proposedVerdict.element, key: card.proposedVerdict.key, result: card.proposedVerdict.result, by: 'Pat Example', now: NOW }).result, 'wrong_seat');
  const sold = plan({ reply: reply({ category: 'wrong_person', snippet: 'That loan was sold last year.' }), methods });
  assert.deepEqual([sold.entry, sold.proposedVerdict.result], ['loan_sold_or_paid_off', 'sold_or_paid_off']);
  const advisor = plan({ reply: reply({ category: 'wrong_person', snippet: 'Please speak with our advisor.' }) });
  assert.deepEqual([advisor.entry, advisor.proposedVerdict], ['talk_to_broker', null]);
  assert.match(advisor.draft.text, /Could you tell me who that is/);
});

test('an unrecognized reply gets no draft and no guess; a principal can name the objection', () => {
  const card = plan({ reply: reply({ category: 'reply', snippet: 'Interesting. Let me look into a few things.' }) });
  assert.deepEqual([card.action, card.entry, card.draft, card.objection], ['read', UNKNOWN, null, UNKNOWN]);
  assert.match(card.recommendedAction, /--objection/);
  const both = plan({ reply: reply({ snippet: 'Send an NDA and your pricing.' }) });
  // Interested, but two objections at once: the interested entry answers; the candidates are shown, none is chosen.
  assert.deepEqual([both.entry, both.candidates.sort()], ['interested', ['nda_first', 'pricing']]);
  const named = plan({ reply: reply({ snippet: 'Send an NDA and your pricing.', objection: 'pricing' }) });
  assert.deepEqual([named.entry, named.objectionSource, named.draft.status], ['pricing', 'principal', 'suggestion']);
  assert.match(named.draft.text, /I would be guessing if I gave you a number today/);
  assert.throws(() => plan({ reply: reply({ objection: 'haggle' }) }), /not an objection in the playbook/);
  assert.throws(() => plan({ reply: reply({ category: 'interested', objection: 'no_loan_sales' }) }), /does not apply to a reply sorted as interested/);
});

test('fail closed: no recorded reply, no sender, a seat for the wrong audience, an audience with no wording, a bad reply', () => {
  assert.throws(() => plan({ ctx: ctxWith({ touches: history() }) }), /No reply from acme-bank is on record/);
  assert.throws(() => plan({ reply: reply({ category: 'maybe' }) }), /Unknown reply category/);
  assert.throws(() => plan({ reply: reply({ date: 'yesterday' }) }), /needs its date/);
  assert.throws(() => plan({ reply: 'interested' }), /one object/);
  assert.deepEqual(plan({ senderId: null }).blocked.map((b) => b.code), ['SENDER_UNKNOWN']);
  assert.deepEqual(plan({ senderId: 'nobody' }).blocked.map((b) => b.code), ['SENDER_UNKNOWN']);
  const mismatch = plan({ seat: 'servicer' });
  assert.deepEqual([mismatch.draft, mismatch.blocked.map((b) => b.code)], [null, ['SEAT_MISMATCH']]);
  assert.deepEqual(plan({ account: account({ audience: 'fund', type: 'fund' }) }).blocked.map((b) => b.code), ['NO_SEAT']);
  assert.deepEqual(plan({ sector: 'office' }).blocked.map((b) => b.code), ['SECTOR_UNKNOWN']);
  // A broker told "talk to our broker" has no wording: the card says so instead of borrowing another audience's.
  const broker = plan({ account: account({ audience: 'broker', type: 'broker' }), reply: reply({ category: 'reply', snippet: 'Talk to our advisor.' }) });
  assert.deepEqual([broker.draft, broker.blocked.map((b) => b.code)], [null, ['NO_TEMPLATE']]);
  assert.match(renderConversationCard(broker), /Cannot draft:/);
});

test('the guard still applies to a reply: the kill switch, an asset under NDA, the contact rules; only the ended sequence rules do not', () => {
  assert.ok(plan({ ctx: ctxReplied([], { kill: true }) }).draft.errors.some((e) => e.code === 'GUARD_KILL_SWITCH'));
  assert.ok(plan({ account: account({ contact: { emailStatus: 'unverified', roleConfirmed: true, provenance: [] } }) }).draft.errors.some((e) => e.code === 'GUARD_EMAIL_UNVERIFIED'));
  const asset = plan({ ctx: ctxReplied([], { suppression: [{ type: 'asset', value: 'confidentiality agreement', reason: 'test of the asset rule' }] }) });
  assert.deepEqual([asset.draft.status, asset.draft.errors.map((e) => e.code)], ['blocked', ['GUARD_SUPPRESSED_ASSET_NAMED']]);
  // The clean case really did pass through a stopped sequence: the guard would refuse an automated touch here.
  assert.deepEqual(plan().draft.errors, []);
  // An institution-wide suppression closes the account.
  assert.equal(plan({ ctx: ctxReplied([], { suppression: [{ type: 'institution', value: 'Acme Community Bank', reason: 'principal decision' }] }) }).draft, null);
});

test('leak checks: no figure, nothing of the lead, nothing the lender wrote, nothing marked private', () => {
  const out = (body, subject = 'A note') => ({ subject, body, personalization: [] });
  assert.deepEqual(findResponseLeaks({ out: out('Thank you. We sign your form. {{claim:nda-first}}') }), []);
  assert.deepEqual(findResponseLeaks({ out: out('We could be near 62 for it.') }).map((l) => l.code), ['FIGURE_IN_RESPONSE']);
  const theirs = { subject: 'Re: Saguaro Suites', snippet: 'The Saguaro Suites loan to Desert Sun Holdings is at $9,500,000.' };
  assert.deepEqual(findResponseLeaks({ out: out('Thank you for the detail on Saguaro Suites.'), reply: theirs }).map((l) => l.code), ['REPLY_DETAIL_LEAK']);
  assert.deepEqual(findResponseLeaks({ out: out('About the 9.5 balance, or 9,500,000.'), reply: theirs }).map((l) => l.code), ['FIGURE_IN_RESPONSE', 'REPLY_DETAIL_LEAK']);
  const lead = { id: 'lead-001', label: 'Saguaro Suites Hotel', sector: 'hospitality', metro: 'Phoenix', balance: 9_500_000, ownershipInput: { recordedLender: 'First Desert Community Bank' } };
  assert.deepEqual(findResponseLeaks({ out: out('Regarding First Desert Community Bank and the saguaro suites hotel.'), lead }).map((l) => l.code), ['LEAD_DETAIL_LEAK', 'LEAD_DETAIL_LEAK']);
  assert.deepEqual(findResponseLeaks({ out: out('As our friend at Juniper Advisory mentioned.'), forbidden: ['Juniper Advisory'] }).map((l) => l.code), ['PRIVATE_DETAIL_LEAK']);

  // End to end: the lender named the property, the borrower and the balance. None of it is on the card or in the stored record.
  const dir = makeDir();
  const r = writeResponseDraft({ dir, account: account(), reply: reply({ ...theirs, objection: 'pricing' }), lead, senderId: 'pat', playbook, rules, knowledge, ctx: ctxReplied(), methods, now: NOW });
  const stored = readFileSync(r.recordPath, 'utf8') + readFileSync(r.path, 'utf8');
  for (const secret of ['Saguaro', 'Desert Sun', 'First Desert', '9,500,000', '9500000', 'lead-001']) assert.ok(!stored.includes(secret), secret);
  assert.equal(r.status, 'suggestion');
  // A context-only fact about the account (an asset, a risk) reaches the linter's own leak check.
  put(dir, 'facts/acme-bank.json', [{ id: 'f1', use: 'context', claim: 'Holds a loan on the Copper Canyon Lodge.', quote: 'Copper Canyon Lodge', publisher: 'invented' }]);
  const tampered = { ...playbook, entries: playbook.entries.map((e) => (e.id === 'interested' ? { ...e, templates: { ...e.templates, bank: { ...e.templates.bank, opener: 'Thank you for the note on the Copper Canyon Lodge.' } } } : e)) };
  const leak = planResponse({ dir, account: account(), reply: reply(), senderId: 'pat', playbook: tampered, rules, knowledge, ctx: ctxReplied(), now: NOW });
  assert.equal(leak.draft.status, 'blocked');
  assert.ok(leak.draft.errors.some((e) => e.code === 'CONTEXT_LEAK') && leak.draft.errors.some((e) => e.code === 'NAME_NOT_IN_FACTS'));
});

test('a card is stored under conversations/, never in drafts/, audited, numbered, and tagged with its method version', () => {
  const dir = makeDir();
  const write = (over = {}) => writeResponseDraft({ dir, account: account(), reply: reply(), senderId: 'pat', playbook, rules, knowledge, ctx: ctxReplied(), methods, now: NOW, ...over });
  const first = write();
  assert.deepEqual([first.ok, first.status, first.action, first.methodVersion], [true, 'suggestion', 'respond', 'v1']);
  assert.ok(first.path.endsWith(join('conversations', 'acme-bank', `${DAY}-1.md`)));
  const rec = readJson(first.recordPath);
  assert.deepEqual(rec.method, { element: 'conversation', version: 'v1', entry: 'interested', seat: 'special_assets', sector: 'hospitality' });
  assert.deepEqual([rec.origin, rec.model, rec.costUsd, rec.draft.status], ['conversation_playbook', null, 0, 'suggestion']);
  assert.ok(!('snippet' in rec) && !JSON.stringify(rec).includes('What do you need from us'), 'no word of the reply is stored');
  assert.match(readFileSync(first.path, 'utf8'), /Suggested reply/);
  // A second card the same day does not overwrite the first.
  assert.ok(write({ reply: reply({ objection: 'nda_first' }) }).path.endsWith(`${DAY}-2.md`));
  assert.deepEqual(listFiles(join(dir, 'conversations', 'acme-bank'), '.json'), [`${DAY}-1.json`, `${DAY}-2.json`]);
  // Nothing lands where approval, the Gmail draft step or the send check look, and no status they act on is ever used.
  assert.equal(existsSync(join(dir, 'drafts')), false);
  assert.ok(!['draft', 'approved', 'sending', 'sent'].includes(rec.draft.status));
  const log = readJsonl(join(dir, 'audit.jsonl')).filter((l) => l.type === 'conversation_card');
  assert.deepEqual(log.map((l) => [l.accountId, l.entry, l.action, l.status]), [['acme-bank', 'interested', 'respond', 'suggestion'], ['acme-bank', 'nda_first', 'respond', 'suggestion']]);
  // Without methods the card is untagged; a closed account is stored as a card with no draft.
  assert.equal(write({ methods: null }).card.method, null);
  const closed = write({ reply: reply({ category: 'opt_out' }) });
  assert.deepEqual([closed.status, closed.action, readJson(closed.recordPath).draft], ['no_draft', 'closed', null]);
});

test('a challenger version writes only where it has its own wording, and is tagged as the champion everywhere else', () => {
  const split = { ...methods, elements: { ...methods.elements, conversation: { ...methods.elements.conversation, challenger: 'v2', challengerShare: 0.5 } } };
  const v2 = { ...playbook, entries: playbook.entries.map((e) => (e.id === 'interested' ? { ...e, templatesVersions: { v2: { bank: { ...e.templates.bank, subject: 'A second wording' } } } } : e)) };
  validatePlaybook(v2);
  const keys = Array.from({ length: 40 }, (_, i) => `acct-${i}`);
  const seen = new Set();
  for (const key of keys) {
    const bank = conversationMethod({ playbook: v2, methods: split, entryId: 'interested', audience: 'bank', key });
    seen.add(bank.version);
    assert.equal(bank.template.subject, bank.version === 'v2' ? 'A second wording' : 'Next step on a confidentiality agreement');
    assert.equal(conversationMethod({ playbook: v2, methods: split, entryId: 'interested', audience: 'servicer', key }).version, 'v1');
    assert.equal(conversationMethod({ playbook: v2, methods: split, entryId: 'pricing', audience: 'bank', key }).version, 'v1');
  }
  assert.deepEqual([...seen].sort(), ['v1', 'v2']);
});

test('the model-assisted sort: asked only when the rules cannot place a reply, and an answer outside the offered ids is rejected', async () => {
  const cfg = { model: 'claude-haiku-5-5', effort: 'low', maxTokens: 200 };
  const prices = { 'claude-haiku-5-5': { in: 0.1, out: 0.5 } };
  const ask = (client, over = {}) => classifyObjectionWithModel({ client, cfg, prices, category: 'reply', subject: 'Re: hello', snippet: 'Our credit committee would want to understand your capital first.', playbook, ...over });

  const good = fakeClient([textReply({ id: 'proof_of_funds' })]);
  const r = await ask(good);
  assert.deepEqual([r.id, r.source, r.model], ['proof_of_funds', 'model', 'claude-haiku-5-5']);
  assert.ok(r.costUsd > 0 && r.usage.input_tokens === 1000);
  const sentParams = good.calls[0].params;
  assert.deepEqual([sentParams.model, sentParams.output_config.effort, sentParams.max_tokens], ['claude-haiku-5-5', 'low', 200]);
  const offered = sentParams.output_config.format.schema.properties.id.enum;
  assert.ok(offered.includes(UNKNOWN) && offered.includes('pricing') && !offered.includes('opt_out') && !offered.includes('interested'));

  // Out of set: an id that is not in the playbook, a category id, free text. All become "unknown".
  for (const bad of ['counter_offer', 'opt_out', 'interested', 'Reply with a price of 62.']) {
    const rejected = await ask(fakeClient([textReply({ id: bad })]));
    assert.deepEqual([rejected.id, rejected.rejected], [UNKNOWN, true], bad);
    assert.ok(!JSON.stringify(rejected).includes(bad) || bad === 'interested' || bad === 'opt_out', 'the rejected answer is not carried');
  }
  assert.deepEqual([(await ask(fakeClient([textReply({ id: UNKNOWN })]))).id, (await ask(fakeClient([textReply({ id: UNKNOWN })]))).rejected], [UNKNOWN, false]);
  const failed = await ask(fakeClient([new Error('boom')]));
  assert.deepEqual([failed.id, failed.modelFailed], [UNKNOWN, true]);
  assert.deepEqual((await ask(fakeClient([textReply('not json')]))).id, UNKNOWN);

  // The rules win and cost nothing: no call when they match, and never for an opt-out, a bounce or an auto-reply.
  const idle = fakeClient([textReply({ id: 'pricing' })]);
  assert.deepEqual([(await ask(idle, { snippet: 'We need an NDA first.' })).id, idle.calls.length], ['nda_first', 0]);
  for (const category of ['opt_out', 'bounce', 'out_of_office']) assert.equal((await ask(idle, { category })).id, category);
  assert.equal(idle.calls.length, 0);
  // Two rule matches: the model is offered those two only, and an answer outside them is rejected.
  const tie = fakeClient([textReply({ id: 'pricing' }), textReply({ id: 'proof_of_funds' })]);
  assert.equal((await ask(tie, { category: 'interested', snippet: 'Send an NDA and your pricing.' })).id, 'pricing');
  assert.deepEqual(tie.calls[0].params.output_config.format.schema.properties.id.enum.sort(), ['nda_first', 'pricing', UNKNOWN].sort());
  assert.deepEqual([(await ask(tie, { category: 'interested', snippet: 'Send an NDA and your pricing.' })).id], [UNKNOWN]);
  // The model's choice still goes through every rule: it can drive a response only as an objection that fits the category.
  const card = plan({ reply: reply({ category: 'reply', snippet: 'Our committee would want to understand your capital.', objection: r.id, objectionSource: 'model' }) });
  assert.deepEqual([card.entry, card.objectionSource, card.draft.status], ['proof_of_funds', 'model', 'suggestion']);
  assert.ok(!/proof of funds/i.test(card.draft.bodyRaw), 'a bank reply makes no statement about funds in its own words');
  await assert.rejects(() => ask(null), /needs a client/);
});

test('the stage tracker: forward moves, invalid moves refused, a stalled thread can wake, declined is final', () => {
  const dir = makeDir();
  const move = (stage, over = {}) => recordStage({ dir, accountId: 'acme-bank', stage, by: 'Pat Example', now: NOW, ...over });
  assert.deepEqual(threadStatus({ dir, accountId: 'acme-bank', asOfDate: DAY }).allowedNext, ['replied']);
  assert.throws(() => move('nda_signed'), /no stage yet; "nda_signed" cannot follow it\. Next can be: replied/);
  assert.equal(move('replied', { date: '2026-12-01' }).stage, 'replied');
  assert.throws(() => move('replied'), /cannot follow/);
  assert.throws(() => move('nda_signed'), /cannot follow/);
  assert.throws(() => move('data_room_open'), /cannot follow/);
  assert.throws(() => move('nda_sent', { date: '2026-11-20' }), /cannot be dated before/);
  assert.throws(() => move('nda_sent', { date: '2027-01-01' }), /in the future/);
  assert.throws(() => move('nda_sent', { by: '' }), /--by NAME/);
  assert.throws(() => move('closed_won'), /Unknown stage/);
  assert.throws(() => recordStage({ dir, accountId: '../x', stage: 'replied', by: 'Pat Example', now: NOW }), /Invalid id/);
  move('nda_sent', { date: '2026-12-02' });
  // It goes quiet, then wakes: from stalled the thread may only move to what its last real stage allowed.
  move('stalled', { date: '2026-12-05' });
  assert.deepEqual(allowedNextStages(readStages(dir, 'acme-bank')), ['nda_signed', 'declined']);
  assert.throws(() => move('documents_received'), /cannot follow/);
  move('nda_signed', { date: '2026-12-08' });
  move('documents_received', { date: '2026-12-09' });   // by secure transfer, no data room
  const status = threadStatus({ dir, accountId: 'acme-bank', asOfDate: DAY, stalledAfterDays: playbook.timing.stalledAfterDays });
  assert.deepEqual([status.stage, status.furthest, status.daysAtStage, status.possiblyStalled, status.allowedNext], ['documents_received', 'documents_received', 1, false, ['stalled', 'declined']]);
  assert.equal(threadStatus({ dir, accountId: 'acme-bank', asOfDate: '2027-01-15', stalledAfterDays: 21 }).possiblyStalled, true);
  assert.match(renderThreadStatus(status), /documents received since 2026-12-09/);
  move('declined');
  assert.throws(() => move('replied'), /A declined thread is closed/);
  assert.deepEqual(readStages(dir, 'acme-bank').map((s) => s.stage), ['replied', 'nda_sent', 'stalled', 'nda_signed', 'documents_received', 'declined']);
  assert.ok(readStages(dir, 'acme-bank').every((s) => Object.keys(s).sort().join() === 'account,by,date,recordedAt,stage,type'), 'the log holds no free text');
  assert.equal(readJsonl(join(dir, 'audit.jsonl')).filter((l) => l.type === 'conversation_stage').length, 6);
  assert.deepEqual([...STAGES], ['replied', 'nda_sent', 'nda_signed', 'data_room_open', 'documents_received', 'stalled', 'declined']);
});

test('a stage maps to the improvement-loop result in methods.json, which the loop then accepts', () => {
  const h = (...stages) => stages.map((stage) => ({ stage }));
  const result = (...stages) => conversationResult({ history: h(...stages), methods, accountId: 'acme-bank' });
  assert.deepEqual([result().result, result('replied').result, result('replied', 'nda_sent').result], [null, null, null]);
  assert.deepEqual([result('replied', 'stalled').result, result('replied', 'nda_sent', 'declined').result], ['stalled', 'declined']);
  for (const reached of ['nda_signed', 'data_room_open', 'documents_received']) assert.equal(result('replied', 'nda_sent', 'nda_signed', reached).result, 'nda_or_data_room');
  // Reaching the agreement is the result, even if the thread later went quiet or was declined.
  assert.deepEqual([result('replied', 'nda_sent', 'nda_signed', 'stalled').result, result('replied', 'nda_sent', 'nda_signed', 'declined').good], ['nda_or_data_room', true]);
  assert.equal(result('replied', 'stalled').good, false);
  const done = result('replied', 'nda_sent', 'nda_signed');
  assert.equal(done.command, 'outbound improve record --element conversation --key acme-bank --result nda_or_data_room --by NAME');
  // Every result the map can give is one methods.json names, and the loop takes it.
  const dir = makeDir();
  for (const r of ['nda_or_data_room', 'stalled', 'declined']) {
    assert.ok(methods.elements.conversation.results.includes(r));
    assert.equal(recordVerdict({ dir, methods, element: 'conversation', key: 'acme-bank', result: r, by: 'Pat Example', now: NOW }).result, r);
  }
  const drifted = { ...methods, elements: { ...methods.elements, conversation: { ...methods.elements.conversation, results: ['won', 'lost'] } } };
  assert.throws(() => conversationResult({ history: h('replied', 'stalled'), methods: drifted }), /have drifted/);
  assert.throws(() => conversationResult({ history: [], methods: { elements: {} } }), /no "conversation" element/);
});

test('the module sends nothing, makes no Gmail draft, writes no touch or verdict, and never loads the network or deals', () => {
  for (const file of ['conversations.mjs', 'conversation-stages.mjs']) {
    const src = readFileSync(join(REPO, 'src', file), 'utf8');
    assert.ok(!/\bfetch\s*\(|node:https?|createGmailDraft|gmailClient|createDraft|recordTouch|recordEvent|recordVerdict|addSuppression/.test(src), file);
    assert.ok(!/['"`](?:network|routes|deals|drafts)\//.test(src) && !/from '\.\/(?:network|shadow-network|routes|deals|underwrite|gmailsend|sendgate)\.mjs'/.test(src), file);
    assert.ok(!/claude-(?:haiku|sonnet|opus|fable)/.test(src), 'no model id in source');
  }
  // The rule file holds wording only: no address, phone number, link or dollar figure.
  const raw = readFileSync(join(REPO, 'conversation-playbook.json'), 'utf8');
  assert.ok(!/[\w.+-]+@[\w-]+\.\w+|https?:\/\/|\$\d|\b\d{3}[-.]\d{4}\b/.test(raw));
  // A whole plan-and-store run touches nothing but the card, its text and the audit log.
  const dir = makeDir();
  const ctx = ctxReplied();
  const before = ctx.touches.length;
  writeResponseDraft({ dir, account: account(), reply: reply(), senderId: 'pat', playbook, rules, knowledge, ctx, methods, now: NOW });
  assert.equal(ctx.touches.length, before);
  for (const absent of ['touches.jsonl', 'suppression.json', 'improve', 'drafts', 'mailbox']) assert.equal(existsSync(join(dir, absent)), false, absent);
});

test('an opt-out from a colleague at the same institution closes the account; a colleague\'s bounce does not', () => {
  const colleague = (type) => ({ type, accountId: 'acme-bank-other', institution: 'Acme Community Bank', date: '2026-12-09' });
  const closed = plan({ ctx: ctxReplied([colleague('opt_out')]) });
  assert.deepEqual([closed.action, closed.closed, closed.draft], ['closed', true, null]);
  const elsewhere = plan({ ctx: ctxReplied([{ ...colleague('opt_out'), institution: 'Mesa Verde Bank' }]) });
  assert.equal(elsewhere.action, 'respond');
  assert.equal(plan({ ctx: ctxReplied([colleague('bounce')]) }).action, 'respond');
});

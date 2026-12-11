// The outreach half of the pipeline graph (src/graph/nodes-outreach.mjs, src/graph/gates.mjs): the chase, the draft, the reply a
// principal reports, and the endings. Invented data, fake clients, a throwaway folder outside the repository. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { account } from './kit.mjs';
import { readJsonl } from '../src/store.mjs';
import { CATEGORIES } from '../src/mailbox.mjs';
import { REPLY_CATEGORIES } from '../src/graph/gates.mjs';
import { resumeThread } from '../src/graph/pipeline.mjs';
import { DAY, BY, world, start, answer, principalSends, detectiveClient, CHASE, REPLIED, toOutreachGate, toDocumentsGate } from './graph-kit.mjs';

const touchTypes = (w) => readJsonl(join(w.dir, 'touches.jsonl')).map((e) => e.type);
const recorded = (view) => view.record.outcomes.recorded.map((r) => `${r.element}=${r.result}`);

test('a blocked draft is reported as blocked and not worked around: the thread says why and offers only to redraft or close', async () => {
  // A multifamily lead to a bank: the bank's required confidentiality claim is approved for hospitality only, so the linter blocks it.
  const w = world({ acct: account({ sectors: ['multifamily'] }) });
  await start(w, { lead: { id: 'lead-mf', label: 'Invented Court Apartments', sector: 'multifamily', metro: 'Phoenix', balance: 4_200_000, size: 40, noi: 313_440, maturityDate: '2027-02-15', holderKind: 'bank', paymentStatus: 'nonperforming', ownershipInput: { titleEntity: 'Invented Court LLC', recordedLender: 'First Desert Community Bank', fdicCert: 12345 } } });
  const view = await answer(w, 'gate_chase', { decision: 'chase', accountId: 'acme-bank' });
  assert.deepEqual([view.status, view.pending.gate, view.record.draft.status, view.record.draft.blockedBy], ['waiting', 'gate_outreach', 'blocked', 'lint']);
  assert.ok(view.record.draft.errors.some((e) => e.code === 'CLAIM_WRONG_SECTOR'));
  const step = view.activity.at(-1);
  assert.deepEqual([step.node, step.event], ['outreach', 'blocked']);
  assert.match(step.summary, /BLOCKED and was not worked around: .*CLAIM_WRONG_SECTOR/);
  assert.ok(view.pending.context.some((c) => c.label === 'Blocked by' && /CLAIM_WRONG_SECTOR/.test(c.value)));
  assert.ok(view.pending.context.some((c) => c.label === 'Blocked' && /not worked around/.test(c.value)));

  // Nothing went out, so "replied" and "no reply" are refused even if a send is on the log; redraft and not_sent are the ways on.
  principalSends(w);
  await assert.rejects(answer(w, 'gate_outreach', REPLIED), /The draft is blocked, so nothing went out from this thread/);
  await assert.rejects(answer(w, 'gate_outreach', { outcome: 'no_reply' }), /The draft is blocked/);
  const again = await answer(w, 'gate_outreach', { outcome: 'redraft' });
  assert.deepEqual([again.pending.gate, again.record.draft.status], ['gate_outreach', 'blocked']);   // the cause was not fixed, so it is blocked again
  assert.equal(again.activity.filter((a) => a.node === 'outreach').length, 2);
  const closed = await answer(w, 'gate_outreach', { outcome: 'not_sent' });
  assert.deepEqual([closed.status, closed.record.decision.decision, closed.record.decision.reason, closed.record.conversation], ['done', 'closed', 'not_sent', null]);
  assert.deepEqual(recorded(closed), ['lead=in_box_real']);   // the chase was the principal's choice; a draft that never went teaches the screen nothing
});

test('a draft refused before it exists (no research on the account) is reported the same way', async () => {
  const w = world({ research: null });
  const view = await toOutreachGate(w);
  assert.deepEqual([view.record.draft.written, view.record.draft.status, view.record.draft.path], [false, 'blocked', null]);
  assert.match(view.activity.at(-1).summary, /^No draft: /);
  assert.ok(!existsSync(join(w.dir, 'drafts', 'acme-bank')) || readdirSync(join(w.dir, 'drafts', 'acme-bank')).length === 0);
});

test('an outcome is recorded only against a send that is on the touch log', async () => {
  const w = world();
  await toOutreachGate(w);
  await assert.rejects(answer(w, 'gate_outreach', REPLIED), /The touch log shows no send to acme-bank for step 2\. Record the send first/);
  await assert.rejects(answer(w, 'gate_outreach', { outcome: 'no_reply' }), /touch log shows no send/);
  assert.deepEqual(touchTypes(w), ['touch']);
  principalSends(w);
  const view = await answer(w, 'gate_outreach', { outcome: 'no_reply' });
  assert.deepEqual([view.status, view.record.reply.outcome, view.record.conversation], ['done', 'no_reply', null]);
  assert.deepEqual(recorded(view), ['lead=in_box_real', 'screen=chased_no_response']);
  assert.deepEqual(touchTypes(w), ['touch', 'touch']);   // no reply event is invented
});

test('an opt-out ends the thread: it goes on the touch log, the account is closed, and no response is drafted', async () => {
  const w = world();
  await toOutreachGate(w);
  principalSends(w);
  const view = await answer(w, 'gate_outreach', { outcome: 'replied', category: 'opt_out', replyDate: DAY });
  assert.deepEqual([view.status, view.pending, view.record.conversation], ['done', null, null]);
  assert.ok(!view.activity.some((a) => a.node === 'conversations'), 'the Conversations agent ran after an opt-out');
  assert.ok(!existsSync(join(w.dir, 'conversations')), 'a coaching card or a suggested reply was written after an opt-out');
  assert.deepEqual(touchTypes(w), ['touch', 'touch', 'opt_out']);
  assert.match(view.activity.find((a) => a.node === 'log_reply').summary, /reported an opt-out from acme-bank; it is on the touch log\. The account is closed to outreach and no response is drafted\./);
  assert.deepEqual([view.record.reply.eventType, view.record.decision.decision, view.record.decision.reason], ['opt_out', 'closed', 'opt_out']);
  // An opt-out is not a conversation, so the screen is not credited with one.
  assert.deepEqual(recorded(view), ['lead=in_box_real']);
  // The guard now refuses the account: a second thread for the same account gets no draft.
  const deps = { ...w.deps, clients: { ...w.clients, detective: detectiveClient() } };
  const next = await start(w, { threadId: 'thread-two', deps });
  assert.equal(next.pending.gate, 'gate_chase');
  const blocked = await resumeThread({ dir: w.dir, threadId: 'thread-two', gate: 'gate_chase', answer: CHASE, by: BY, deps });
  assert.deepEqual([blocked.record.draft.status, blocked.record.draft.written], ['blocked', false]);
});

test('a bounce closes the thread too, and a reply the mailbox sync already logged is not logged twice', async () => {
  const w = world();
  await toOutreachGate(w);
  principalSends(w);
  const bounced = await answer(w, 'gate_outreach', { outcome: 'replied', category: 'bounce', replyDate: DAY });
  assert.deepEqual([bounced.status, bounced.record.conversation, touchTypes(w).at(-1)], ['done', null, 'bounce']);

  const v = world();
  await toOutreachGate(v);
  principalSends(v);
  const { recordEvent } = await import('../src/guard.mjs');
  recordEvent(v.dir, { accountId: 'acme-bank', institution: v.acct.name, type: 'reply', date: DAY, person: v.acct.person }, v.deps.ctx());
  const view = await answer(v, 'gate_outreach', REPLIED);
  assert.equal(view.record.reply.logged, 'already_on_log');
  assert.deepEqual(touchTypes(v), ['touch', 'touch', 'reply']);
});

test('passing at the chase gate closes the thread with the principal\'s reason and drafts nothing', async () => {
  const w = world();
  await start(w);
  const view = await answer(w, 'gate_chase', { decision: 'pass', passReason: 'duplicate' });
  assert.deepEqual([view.status, view.record.decision.decision, view.record.decision.stage, view.record.draft], ['done', 'pass', 'chase', null]);
  assert.deepEqual(recorded(view), ['lead=duplicate']);
  assert.ok(!existsSync(join(w.dir, 'drafts')));
  const other = world();
  await start(other);
  assert.deepEqual(recorded(await answer(other, 'gate_chase', { decision: 'pass', passReason: 'other' })), []);
});

test('a conversation that stalls or is declined closes the thread with the result the stages give', async () => {
  const w = world();
  const atDocs = await toDocumentsGate(w);
  assert.equal(atDocs.pending.gate, 'gate_documents');
  const view = await answer(w, 'gate_documents', { stage: 'declined' });
  assert.deepEqual([view.status, view.record.conversation.stage, view.record.dealId], ['done', 'declined', null]);
  assert.deepEqual(recorded(view), ['lead=in_box_real', 'screen=chased_conversation', 'conversation=declined']);
  assert.ok(!existsSync(join(w.dir, 'dataroom')));
});

test('the reply categories a principal may report are the ones the mailbox sorts replies into', () => {
  assert.deepEqual([...REPLY_CATEGORIES], [...CATEGORIES]);
});

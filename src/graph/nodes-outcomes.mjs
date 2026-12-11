// The last node of the pipeline graph (docs/agent-graph.md, docs/improvement-loop.md): what this thread taught the improvement loop.
// A verdict is RECORDED only where a principal's own answer at a gate decided it; everything else is PROPOSED, with the command a
// principal runs once the truth is known. Nothing here infers a result from a model, and nothing here edits methods.json.
import { recordVerdict, methodVersion } from '../improve.mjs';
import { replyToOwnershipVerdict } from '../detective.mjs';
import { readStages, conversationResult } from '../conversation-stages.mjs';
import { CLOSING_CATEGORIES } from './gates.mjs';

const NOT_A_CONVERSATION = Object.freeze([...CLOSING_CATEGORIES, 'out_of_office']);
const words = (s) => String(s ?? '').replaceAll('_', ' ');
const command = (element, key, result) => `outbound improve record --element ${element} --key ${key} --result ${result} --by NAME`;

// The verdicts the principal's answers decided: [{ element, key, result, by, basis }].
function decided(state, dir, methods) {
  const out = [];
  const { answers, lead, reply, accountId, dealId } = state;
  const chase = answers.gate_chase;
  if (chase?.decision === 'chase') out.push({ element: 'lead', key: lead.id, result: 'in_box_real', by: chase.by, basis: 'the principal chose to chase it' });
  else if (chase?.passReason && chase.passReason !== 'other') out.push({ element: 'lead', key: lead.id, result: chase.passReason, by: chase.by, basis: 'the reason the principal gave for passing' });

  if (reply?.outcome === 'no_reply') out.push({ element: 'screen', key: lead.id, result: 'chased_no_response', by: reply.by, basis: 'the principal closed the thread with no reply' });
  else if (reply?.outcome === 'replied' && !NOT_A_CONVERSATION.includes(reply.category)) out.push({ element: 'screen', key: lead.id, result: 'chased_conversation', by: reply.by, basis: 'the principal reported a reply a person wrote' });

  // The stage log is the principal's own record; the result follows from it by rule (src/conversation-stages.mjs).
  if (accountId && methods.elements.conversation) {
    const history = readStages(dir, accountId);
    const result = conversationResult({ history, methods, accountId });
    if (result.decided) out.push({ element: 'conversation', key: accountId, result: result.result, by: history.at(-1).by, basis: 'the stages the principal recorded' });
  }
  const final = answers.gate_decision;
  if (final?.ownershipVerdict) out.push({ element: 'ownership', key: lead.id, result: final.ownershipVerdict, by: final.by, basis: 'the principal\'s reading of the seller\'s documents' });
  if (final?.dataroomVerdict && dealId) out.push({ element: 'dataroom', key: dealId, result: final.dataroomVerdict, by: final.by, basis: 'the principal\'s check of the figures' });
  return out;
}

// What is still open: a result nobody has decided yet, with the command that records it.
function proposals(state, methods, recorded) {
  const out = [];
  const { lead, reply, conversation, dealId, decision } = state;
  const has = (element) => recorded.some((r) => r.element === element);
  if (!has('ownership')) {
    const fromReply = reply?.category ? replyToOwnershipVerdict({ category: reply.category, leadId: lead.id, methods }) : null;
    const fromCard = conversation?.proposedVerdict?.element === 'ownership' ? conversation.proposedVerdict.result : null;
    const result = fromReply?.proposed ? fromReply.result : fromCard;
    if (result) out.push({ element: 'ownership', key: lead.id, result, reason: fromReply?.proposed ? fromReply.reason : 'the playbook entry the reply matched', command: command('ownership', lead.id, result) });
  }
  if (dealId && decision?.stage === 'decision' && methods.elements.underwriting) {
    out.push({ element: 'underwriting', key: dealId, result: null, reason: `the principal decided to ${decision.decision}; the result is known only when the loan trades`, command: command('underwriting', dealId, methods.elements.underwriting.results.join('|')) });
  }
  if (dealId && !has('dataroom') && methods.elements.dataroom) {
    out.push({ element: 'dataroom', key: dealId, result: null, reason: 'whether the figures held is known from the closing documents', command: command('dataroom', dealId, methods.elements.dataroom.results.join('|')) });
  }
  return out;
}

export async function recordOutcomes(state, t) {
  const { methods } = t.deps;
  const closing = state.decision ?? { decision: 'closed', stage: state.stage, reason: state.reply?.outcome === 'replied' ? state.reply.category : state.reply?.outcome ?? state.conversation?.stage ?? 'ended', by: null, at: t.at };
  if (!methods) {
    return { update: { decision: closing, outcomes: { recorded: [], proposals: [], note: 'No method registry was given, so nothing is recorded for the improvement loop.' }, status: 'done' }, summary: 'Thread closed. No method registry was given, so no verdict is recorded.' };
  }
  const recorded = [];
  for (const d of decided(state, t.dir, methods)) {
    const element = methods.elements[d.element];
    // A result methods.json does not list is not forced in; it is reported and left for a principal.
    if (!element || element.derived || !element.results.includes(d.result)) continue;
    const version = methodVersion({ methods, element: d.element, key: d.key });
    const rec = recordVerdict({ dir: t.dir, methods, element: d.element, key: d.key, result: d.result, version, by: d.by, now: t.now });
    recorded.push({ element: rec.element, key: rec.key, result: rec.result, version: rec.version, by: rec.by, basis: d.basis });
  }
  const open = proposals(state, methods, recorded);
  return {
    update: { decision: closing, outcomes: { recorded, proposals: open }, status: 'done' },
    event: 'recorded',
    summary: `Thread closed (${words(closing.decision)}${closing.reason ? `: ${words(closing.reason)}` : ''}). Recorded for the improvement loop: ${recorded.map((r) => `${r.element} = ${words(r.result)}`).join(', ') || 'nothing'}. Proposed, for a principal to record: ${open.map((p) => `${p.element}${p.result ? ` = ${words(p.result)}` : ''}`).join(', ') || 'nothing'}.`,
  };
}

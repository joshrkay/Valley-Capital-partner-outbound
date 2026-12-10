// Server only. The Send and Settle buttons' reads and actions, written against the send engine with no framework code.
// The engine is loaded here, in the web app; cli.mjs and the worker never import it (test/gmailsend.test.mjs checks that). With the Gmail callback route, this is the
// only web file that loads the module that can send (web/test/send.test.mjs checks that); every page reads the decision from src/sendgate.mjs instead.
//
// RULES: a press passes the engine ids and the signed-in principal, nothing else. In particular it NEVER passes `clock`, `now`, `timeoutMs`
// or `fetchImpl`: the engine stamps its own deadline from its own clock and posts for at most its own 30 seconds, and the web app must not
// be able to move either (web/test/send.test.mjs fails if any file under web/ passes `clock` to sendDraft or resolveSend).
import { join } from 'node:path';
import { engine, loadRules } from './engine.mjs';

const STUCK_OR_READY = new Set(['approved', 'sending', 'send_unknown']);

// The principal's own email drafts that are approved or whose send is unsettled. Shows exactly what the Approvals page shows for a draft
// (the account's name, the person's NAME, the step, the subject and the text); never the person's address.
export async function listSendable(client, principal) {
  const [send, senders, store] = await Promise.all(['src/gmailsend.mjs', 'src/senders.mjs', 'src/store.mjs'].map(engine));
  const { result } = await client.unitOfWork(['drafts/', 'accounts/', 'senders.json'], (dir) => {
    const mine = send.senderForPrincipal(senders.readSenders(dir), principal);
    if (!mine) return { noSender: true, items: [] };
    const items = [];
    for (const acct of store.listFiles(join(dir, 'drafts'), '')) {
      const account = store.readJson(join(dir, 'accounts', `${acct}.json`), null);
      for (const f of store.listFiles(join(dir, 'drafts', acct), '.json')) {
        const d = store.readJson(join(dir, 'drafts', acct, f));
        if (d.channel !== 'email' || d.sender !== mine.id || !STUCK_OR_READY.has(d.status)) continue;
        items.push({ account: acct, accountName: account?.name ?? acct, person: account?.person?.name ?? '', step: d.step, status: d.status, subject: d.subject ?? '', text: d.text ?? '', approvedAt: d.approvedAt ?? '' });
      }
    }
    return { noSender: false, items: items.sort((a, b) => String(b.approvedAt).localeCompare(String(a.approvedAt))) };
  });
  return result;
}

// The decision the engine's send gate makes (src/sendgate.mjs sendDecision): sending switched on, and no kill switch (config, the KILL document, OUTBOUND_KILL). `rest`, when
// given, is read for the KILL document; without it only the config and the environment are known. A KILL document that cannot be read counts as paused: the decision
// is returned with `unreadable: true`, `allowed: false` and the code KILL_UNREADABLE (only when nothing else already says why: sending off, or a kill switch, win).
// No error text, path or value is kept.
export async function sendingState(rest = null, env = process.env) {
  const { sendDecision } = await engine('src/sendgate.mjs');
  let killFile = false, unreadable = false;
  if (rest?.killDocument) { try { killFile = (await rest.killDocument()) === true; } catch { unreadable = true; } }
  const d = sendDecision({ config: (await loadRules()).config, killFile, env });
  if (!unreadable) return d;
  return d.allowed ? { ...d, allowed: false, code: 'KILL_UNREADABLE', unreadable: true } : { ...d, unreadable: true };
}
export async function sendingIsOn(rest = null, env = process.env) { return (await sendingState(rest, env)).allowed; }

// One press. Returns the engine's answer unchanged (codes), for lib/send-view.mjs to put into words.
export async function sendNow({ client, principal, id, step, getAccessToken, deps }) {
  const send = deps?.sendDraft ?? (await engine('src/gmailsend.mjs')).sendDraft;
  const rules = deps?.rules ?? await loadRules();
  return send({ client, id, step, principal: { email: principal.email, name: principal.name }, rules, getAccessToken });
}

// "It was sent" / "It was not sent", after looking in Gmail's Sent folder. The engine decides whether the draft may be settled yet.
export async function settleNow({ client, principal, id, step, outcome, deps }) {
  const resolve = deps?.resolveSend ?? (await engine('src/gmailsend.mjs')).resolveSend;
  const rules = deps?.rules ?? await loadRules();
  return resolve({ client, draft: { account: id, step }, outcome, principal: { email: principal.email, name: principal.name }, rules });
}

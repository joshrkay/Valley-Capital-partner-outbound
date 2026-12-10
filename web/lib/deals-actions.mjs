// The Deals pages' server actions, with their dependencies passed in so they can be tested without Next (web/app/deals/actions.js wires the real
// ones). Each checks the signed-in principal (who is recorded as `by`), runs the engine's own function in a unit of work, says in one plain message
// what happened, and goes back to the deal. Nothing is sent, and nothing contacts anyone. A refusal's reason is plain words: it names the field and
// never the text of a database or engine error beyond the engine's own sentence.
import * as ops from './deals-ops.mjs';

export const SAVED_RUN_WORDS = 'Saved this run. Earlier runs stay readable under "Saved runs".';

const formGetter = (fd) => (k) => (fd.has(k) ? String(fd.get(k) ?? '') : null);
const words = (e) => {
  const m = String(e?.message ?? 'That could not be done.');
  if (/Conflict|changed since it was loaded|created by someone else/i.test(m)) return 'Someone else changed this deal while you were working. Reload the page and try again.';
  return m;
};

// `deps`: { requirePrincipal, flash, redirect } (redirect throws, as Next's does).
async function run(deps, fn, back) {
  const ctx = await deps.requirePrincipal();
  if (ctx.denied) return deps.redirect('/login');
  let to = back;
  let msg;
  try { const r = await fn(ctx); msg = r.msg; if (r.to) to = r.to; } catch (e) { msg = { kind: 'error', text: words(e) }; }
  await deps.flash(msg.kind, msg.text);
  return deps.redirect(to);
}

export const create = (fd, deps, o = ops) => run(deps, async (ctx) => {
  const { id } = await o.createDeal(ctx.client, { get: formGetter(fd), by: ctx.principal.name });
  return { msg: { kind: 'ok', text: 'Deal created. Add what you know; every number needs where it came from.' }, to: `/deals/${id}` };
}, '/deals');

export const start = (fd, deps, o = ops) => run(deps, async (ctx) => {
  const r = await o.startFromRow(ctx.client, { rowId: String(fd.get('rowId') ?? ''), by: ctx.principal.name });
  const text = r.existing ? 'A deal was already started from that row. Here it is.' : `Deal started from the row. Copied: ${r.copied.length} numbers. ${r.notCopied.join(' ')}`;
  return { msg: { kind: 'ok', text }, to: `/deals/${r.id}` };
}, '/deals');

export const saveInputs = (fd, deps, o = ops) => {
  const id = String(fd.get('id') ?? '');
  return run(deps, async (ctx) => {
    const r = await o.saveDealInputs(ctx.client, { id, get: formGetter(fd), by: ctx.principal.name });
    return { msg: { kind: 'ok', text: r.changed ? 'Saved. The page now shows what was stored, and the numbers below use it.' : 'Nothing changed.' } };
  }, /^deal-[0-9a-f]{10}$/.test(id) ? `/deals/${id}` : '/deals');
};

export const saveRun = (fd, deps, o = ops) => {
  const id = String(fd.get('id') ?? '');
  return run(deps, async (ctx) => {
    const r = await o.saveDealRun(ctx.client, { id, by: ctx.principal.name });
    return { msg: { kind: 'ok', text: `${SAVED_RUN_WORDS} This is run ${r.n}${r.provisional ? ', marked provisional because it uses a rule-file value that no principal has confirmed' : ''}.` } };
  }, /^deal-[0-9a-f]{10}$/.test(id) ? `/deals/${id}` : '/deals');
};

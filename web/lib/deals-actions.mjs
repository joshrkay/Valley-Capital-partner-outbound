// The Deals pages' server actions, with their dependencies passed in so they can be tested without Next (web/app/deals/actions.js wires the real
// ones). Each checks the signed-in principal (who is recorded as `by`), runs the engine's own function in a unit of work, says in one plain message
// what happened, and goes back to the deal. Nothing is sent, and nothing contacts anyone. A refusal's reason is plain words: it names the field and
// never the text of a database or engine error beyond the engine's own sentence.
import * as ops from './deals-ops.mjs';
import { timeWords } from './deals-view.mjs';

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
  let to = typeof back === 'function' ? await back() : back;   // the board's query is cleaned only after the principal check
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

// Pick one of the stored Denver parcels, or clear the deal's parcel. The form carries the deal, the parcel's 13 digits and the deal's updatedAt as drawn; who did it is
// the signed-in principal. Both go back to the deal.
export const pickParcel = (fd, deps, o = ops) => {
  const id = String(fd.get('id') ?? '');
  return run(deps, async (ctx) => {
    await o.pickDenverParcel(ctx.client, { id, parcel: String(fd.get('parcel') ?? ''), seen: String(fd.get('seen') ?? '') || null, by: ctx.principal.name });
    return { msg: { kind: 'ok', text: 'Saved the Denver parcel on this deal, as a public-record value dated the day the tables were pulled.' } };
  }, /^deal-[0-9a-f]{10}$/.test(id) ? `/deals/${id}` : '/deals');
};
export const clearParcel = (fd, deps, o = ops) => {
  const id = String(fd.get('id') ?? '');
  return run(deps, async (ctx) => {
    await o.clearDenverParcel(ctx.client, { id, seen: String(fd.get('seen') ?? '') || null, by: ctx.principal.name });
    return { msg: { kind: 'ok', text: 'Cleared the Denver parcel. The panel reads the street again.' } };
  }, /^deal-[0-9a-f]{10}$/.test(id) ? `/deals/${id}` : '/deals');
};

// Record, or remove, the publisher's sub-market this deal sits in. The form carries the deal, its updatedAt as drawn, the metro and kind the list was drawn for, and the chosen pair.
const back = (id) => (/^deal-[0-9a-f]{10}$/.test(id) ? `/deals/${id}` : '/deals');
export const recordSubmarket = (fd, deps, o = ops) => {
  const id = String(fd.get('id') ?? '');
  return run(deps, async (ctx) => {
    const r = await o.recordSubmarket(ctx.client, { id, seen: String(fd.get('seen') ?? '') || null, metro: String(fd.get('metro') ?? ''), type: String(fd.get('type') ?? ''), pair: String(fd.get('pair') ?? ''), source: String(fd.get('source') ?? ''), asOf: String(fd.get('asOf') ?? ''), by: ctx.principal.name });
    return { msg: { kind: 'ok', text: r.changed ? 'Recorded. The published benchmarks for that sub-market now show on this deal; nothing about the grade or the numbers changed.' : 'Nothing changed.' } };
  }, back(id));
};
export const removeSubmarket = (fd, deps, o = ops) => {
  const id = String(fd.get('id') ?? '');
  return run(deps, async (ctx) => {
    const r = await o.removeSubmarket(ctx.client, { id, seen: String(fd.get('seen') ?? '') || null, metro: String(fd.get('metro') ?? ''), type: String(fd.get('type') ?? ''), publisher: String(fd.get('publisher') ?? ''), by: ctx.principal.name });
    return { msg: { kind: 'ok', text: r.changed ? 'Removed the recorded sub-market.' : 'Nothing changed.' } };
  }, back(id));
};

export const saveRun = (fd, deps, o = ops) => {
  const id = String(fd.get('id') ?? '');
  return run(deps, async (ctx) => {
    const r = await o.saveDealRun(ctx.client, { id, by: ctx.principal.name });
    return { msg: { kind: 'ok', text: `${SAVED_RUN_WORDS} This is run ${r.n}${r.provisional ? ', marked provisional because it uses a rule-file value that no principal has confirmed' : ''}.` } };
  }, /^deal-[0-9a-f]{10}$/.test(id) ? `/deals/${id}` : '/deals');
};

// Move a deal to another stage. The form carries the deal, the stage to go to, a reason code, the stage as it was drawn (`expectFrom`), the deal's `updatedAt`
// as it was drawn (`seen`), a tick box for each warning shown, and the board's query as codes. Who moved it is the signed-in principal, never a form value.
// "Already there" is said as a plain message and writes nothing. The redirect goes back to the board with the same query (cleaned to codes again), or to the
// deal when the move was made from its page.
export const move = (fd, deps, o = ops) => {
  const id = String(fd.get('id') ?? '');
  const onDeal = fd.get('back') === 'deal' && /^deal-[0-9a-f]{10}$/.test(id);
  const where = async () => (onDeal ? `/deals/${id}` : `/deals${await Promise.resolve().then(() => o.cleanQuery(String(fd.get('q') ?? ''))).catch(() => '')}`);
  return run(deps, async (ctx) => {
    const flags = [...fd.keys()].filter((k) => k.startsWith('flag:') && fd.get(k)).map((k) => k.slice(5));
    const r = await o.moveDealStage(ctx.client, { id, to: String(fd.get('to') ?? ''), reason: String(fd.get('reason') ?? '') || null, expectFrom: String(fd.get('expectFrom') ?? ''), seen: String(fd.get('seen') ?? ''), flags, by: ctx.principal.name, rest: ctx.rest });
    const to = await where();
    if (r.already) return { to, msg: { kind: 'ok', text: `Already at ${r.toLabel}${r.by ? `, moved by ${r.by}${r.at ? ` at ${timeWords(r.at)}` : ''}` : ''}.` } };
    return { to, msg: { kind: 'ok', text: `Moved to ${r.toLabel}.` } };
  }, where);
};

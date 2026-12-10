// What the two Deals pages load, with the principal check and the id check in front of every read, so a test can prove with a denied principal that no
// deal operation runs (web/test/deals.test.mjs). The pages (web/app/deals/page.jsx and [id]/page.jsx) call these and draw what comes back.
import * as ops from './deals-ops.mjs';

// `ctx` is what requirePrincipal() returned: { denied: true, email } or { denied: false, client, principal }.
export async function listData(ctx, o = ops) {
  if (ctx.denied) return { kind: 'denied', email: ctx.email };
  try { return { kind: 'ok', d: await o.dealsList(ctx.client, { rest: ctx.rest }) }; } catch (e) { return { kind: 'error', text: `The deals could not be loaded: ${e.message}` }; }
}

// `rawId` is the address segment as Next gives it (percent-encoded), `rawRun` the ?run= value. A malformed or wrong id is the page's own refusal.
export async function dealData(ctx, rawId, rawRun, o = ops) {
  if (ctx.denied) return { kind: 'denied', email: ctx.email };
  const id = o.dealIdOf(rawId);
  if (!id) return { kind: 'notDeal', text: 'That is not a deal.' };
  const run = typeof rawRun === 'string' && /^\d{1,4}$/.test(rawRun) ? rawRun : null;
  try {
    const d = await o.dealPage(ctx.client, id, { run, rest: ctx.rest });
    return d ? { kind: 'ok', id, run, d } : { kind: 'missing', text: 'There is no such deal.' };
  } catch (e) { return { kind: 'error', text: /^This deal's record could not be read\./.test(e.message) ? e.message : `This deal could not be loaded: ${e.message}` }; }
}

// The board's data: the principal check and the load are one function, like the list's. `params` are the page's searchParams.
export async function boardData(ctx, params, o = ops) {
  if (ctx.denied) return { kind: 'denied', email: ctx.email };
  try { return { kind: 'ok', d: await o.boardPage(ctx.client, { params, rest: ctx.rest }) }; } catch (e) { return { kind: 'error', text: `The deals could not be loaded: ${e.message}` }; }
}

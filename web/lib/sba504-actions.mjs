// The SBA 504 page's server actions, with their dependencies passed in so they can be tested without Next (web/app/sba504/actions.js wires the real
// ones). Each action checks the signed-in principal, re-reads the search from the form's hidden copy of the URL's query and checks it again with the
// engine's own rules, then goes back to the same search with a one-time message. Nothing is sent.
import * as ops from './ops.mjs';
import { readQuery, spFromString, queryOf, plainRefusal } from './sba504-view.mjs';

// `deps`: { requirePrincipal, flash, redirect } (redirect throws, as Next's does).
export async function back(fd, fn, deps) {
  const ctx = await deps.requirePrincipal();
  if (ctx.denied) return deps.redirect('/login');
  const q = readQuery(spFromString(String(fd.get('q') ?? '')));
  let msg;
  try { msg = await fn(ctx, q); } catch (e) { msg = { kind: 'error', text: plainRefusal(e.message) }; }
  await deps.flash(msg.kind, msg.text);
  return deps.redirect(`/sba504${queryOf(q.values)}`);
}

// "Refresh from the SBA": the standing refresh, queued (the same function the Status page's button uses).
export const refresh = (fd, o = ops) => async (ctx) => { await o.queueSba504(ctx.client, { force: fd.get('force') === 'on' }); return { kind: 'ok', text: 'SBA 504 refresh queued. It runs at the worker\'s next pass; the page shows the new file after that.' }; };

// Queue a search the stored data cannot answer, under a name: the SBA's full file is read by the worker, and the result appears under saved searches.
export const queueSearch = (fd, o = ops) => async (ctx, q) => {
  const name = String(fd.get('name') ?? '').trim();
  await o.queueSba504(ctx.client, { filters: q.filters, name });
  return { kind: 'ok', text: `Search "${name}" queued. It appears under saved searches after the worker's next run.` };
};

// Save a search the stored data can answer: the engine's own save, in a unit of work, now.
export const saveSearch = (fd, o = ops) => async (ctx, q) => {
  const name = String(fd.get('name') ?? '').trim();
  const r = await o.saveSba504Search(ctx.client, { name, filters: q.filters });
  return r.stored ? { kind: 'ok', text: `Saved as "${name}": ${r.found} loans.` } : { kind: 'error', text: r.reason };
};

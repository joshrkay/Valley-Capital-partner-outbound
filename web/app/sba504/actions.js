'use server';
import { redirect } from 'next/navigation';
import { requirePrincipal, flash } from '../../lib/session.mjs';
import * as ops from '../../lib/ops.mjs';
import { readQuery, spFromString, queryOf, plainRefusal } from '../../lib/sba504-view.mjs';

// Each action checks the signed-in principal, re-reads the search from the form's hidden copy of the URL's query and checks it again with the
// engine's own rules, then goes back to the same search with a one-time message. Nothing is sent.
async function back(fd, fn) {
  const ctx = await requirePrincipal();
  if (ctx.denied) redirect('/login');
  const q = readQuery(spFromString(String(fd.get('q') ?? '')));
  let msg;
  try { msg = await fn(ctx, q); } catch (e) { msg = { kind: 'error', text: plainRefusal(e.message) }; }
  await flash(msg.kind, msg.text);
  redirect(`/sba504${queryOf(q.values)}`);
}

// "Refresh from the SBA": the standing refresh, queued (the same function the Status page's button uses).
export const refreshAction = async (fd) => back(fd, async (ctx) => { await ops.queueSba504(ctx.client, { force: fd.get('force') === 'on' }); return { kind: 'ok', text: 'SBA 504 refresh queued. It runs at the worker\'s next pass; the page shows the new file after that.' }; });

// Queue a search the stored data cannot answer, under a name: the SBA's full file is read by the worker, and the result appears under saved searches.
export const queueSearchAction = async (fd) => back(fd, async (ctx, q) => {
  const name = String(fd.get('name') ?? '').trim();
  await ops.queueSba504(ctx.client, { filters: q.filters, name });
  return { kind: 'ok', text: `Search "${name}" queued. It appears under saved searches after the worker's next run.` };
});

// Save a search the stored data can answer: the engine's own save, in a unit of work, now.
export const saveSearchAction = async (fd) => back(fd, async (ctx, q) => {
  const name = String(fd.get('name') ?? '').trim();
  const r = await ops.saveSba504Search(ctx.client, { name, filters: q.filters });
  return r.stored ? { kind: 'ok', text: `Saved as "${name}": ${r.found} loans.` } : { kind: 'error', text: r.reason };
});

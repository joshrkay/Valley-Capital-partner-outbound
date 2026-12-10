// "Rebuild this list" on a bank's people card: the server action's logic, with its dependencies passed in so it can be tested without Next (the same shape as
// web/lib/sba504-actions.mjs; web/app/candidates/[key]/people-actions.js wires the real ones). It checks the signed-in principal, queues people.build for this
// bank only (ops.queuePeopleBuild checks the key and the duplicates), and goes back to the bank's page with a one-time plain message. The message, the redirect
// address and the job's parameters hold no name, title, page address or host, and never the text of a database or engine error.
import * as ops from './ops.mjs';

export const MESSAGES = Object.freeze({
  queued: ['ok', 'Rebuild queued. The worker runs hourly; this list updates after it runs.'],
  already: ['ok', 'A rebuild is already queued.'],
  not_set_up: ['error', 'The rebuild job is not set up yet: the migration 20261210120000_jobs_people.sql has not been applied.'],
  bad_key: ['error', 'This page is not a bank the directory can be rebuilt for.'],
  failed: ['error', 'The rebuild could not be queued.'],
});

// `deps`: { requirePrincipal, flash, redirect } (redirect throws, as Next's does).
export async function rebuild(fd, deps, o = ops) {
  const ctx = await deps.requirePrincipal();
  if (ctx.denied) return deps.redirect('/login');
  const key = String(fd.get('key') ?? '');
  let status;
  try { ({ status } = await o.queuePeopleBuild(ctx.client, ctx.rest, key)); } catch { status = 'failed'; }
  const [kind, text] = MESSAGES[status] ?? MESSAGES.failed;
  await deps.flash(kind, text);
  return deps.redirect(/^fdic:\d{1,10}$/.test(key) ? `/candidates/${encodeURIComponent(key)}` : '/candidates');
}

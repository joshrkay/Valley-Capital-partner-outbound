// Server-only principal gate for the read-only opportunity projection. Deliberately returns
// no exception message: malformed source records, IDs or infrastructure details must not leak.
import { engine } from './engine.mjs';

export async function opportunitiesData(ctx) {
  if (!ctx || ctx.denied !== false) return { kind: 'denied', email: ctx?.email };
  try {
    const [{ LOADS }, { readOpportunities }] = await Promise.all([engine('src/uow.mjs'), engine('src/opportunities.mjs')]);
    const { result } = await ctx.client.unitOfWork(LOADS.opportunities, (dir) => readOpportunities(dir));
    return { kind: 'ok', d: result };
  } catch {
    return { kind: 'error', text: 'The stored opportunities could not be loaded.' };
  }
}

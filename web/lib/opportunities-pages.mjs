// Server-only principal gate for the read-only opportunity projection. Deliberately returns
// no exception message: malformed source records, IDs or infrastructure details must not leak.
import { engine } from './engine.mjs';
import { qualificationSummaries } from './opportunity-qualification.mjs';

export async function opportunitiesData(ctx, review=null, includeReviews=false) {
  if (!ctx || ctx.denied !== false) return { kind: 'denied', email: ctx?.email };
  try {
    const [{ LOADS }, { readOpportunities },{SALES_AFFIDAVITS_REL,readMaricopaSales}] = await Promise.all([engine('src/uow.mjs'), engine('src/opportunities.mjs'),engine('src/maricopa-sales-layout.mjs')]);
    const { result } = await ctx.client.unitOfWork([...LOADS.opportunities,SALES_AFFIDAVITS_REL], (dir) => {const r=readOpportunities(dir);return {...r,salesEvidence:readMaricopaSales(dir,{assessor:r.assessor})};});
    if (typeof review==='string'&&/^deal-[a-f0-9]{10}$/.test(review)) {
      const row=result.rows.find(r=>r.reviewId===review);
      if(row) {
        const { collateralReview }=await engine('src/opportunities-collateral.mjs');
        result.review=await collateralReview({row,load:paths=>ctx.client.load(paths)});
      }
    }
    if(includeReviews) result.qualificationStatuses=await qualificationSummaries(ctx,result.rows.map(r=>r.reviewId));
    return { kind: 'ok', d: result };
  } catch {
    return { kind: 'error', text: 'The stored opportunities could not be loaded.' };
  }
}

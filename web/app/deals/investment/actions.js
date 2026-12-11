'use server';
import { requirePrincipal } from '../../../lib/session.mjs';
import { investmentData } from '../../../lib/deals-investment.mjs';
export async function analyzeScenarioAction(_prev,fd){
 return investmentData(await requirePrincipal(),fd.get('scenario'));
}

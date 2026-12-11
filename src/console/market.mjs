// Deal Desk console — Market: the national macro brief, the submarket brief and the two composed into one view
// (src/macro.mjs, src/market-intel.mjs, docs/macro-layer.md). The submarket brief and the listings paste box are the workbench's own
// panel and handlers (src/workbench-market.mjs), reused as they are. Nothing on this page is fetched from a listing site.
import { SECTORS } from '../sourcing.mjs';
import { buildMacroBrief, renderMacroBrief, composeMarketView, renderMarketView } from '../macro.mjs';
import { buildSubmarketBrief } from '../market-intel.mjs';
import { latestPack } from '../market.mjs';
import { loadMethods } from '../improve.mjs';
import { buildMarketIntelState, panelMarket } from '../workbench-market.mjs';
import { validateFields, requireDataDir, asInputError } from '../workbench-input.mjs';
import { metrosOf, attempt } from './data.mjs';
import { esc, badge, field, sel, answer, card, empty, resultBox, notice } from './parts.mjs';

const MAX_SUBMARKET_CHARS = 120;
export const USE_WORDS = Object.freeze({ outreach_safe: ['May go in a message', 'good'], internal_only: ['Call prep only', 'hot'] });
const useOf = (use) => USE_WORDS[use] ?? USE_WORDS.internal_only;   // an unknown flag is treated as the stricter one
const LEVEL_WORDS = Object.freeze({ macro: 'National', metro: 'Metro', submarket: 'Submarket' });

const pointItems = (points) => points.map((p) => ({ badge: useOf(p.use)[0], tone: useOf(p.use)[1], text: p.text }));

// ---- The composed view, as an action a form asks for (reads only) ------------------------------------------------------------------------

const VIEW_SPEC = Object.freeze({
  sector: { type: 'enum', values: SECTORS, required: true },
  metro: { type: 'string' },
  submarket: { type: 'string', max: MAX_SUBMARKET_CHARS },
});

export function createMarketViewHandler(ctx) {
  return function marketView(body) {
    const input = validateFields(VIEW_SPEC, body);
    const dir = requireDataDir(ctx.dir);
    const methods = attempt(() => loadMethods(ctx.root)).value;   // null leaves the view untagged, as the modules allow
    const macroBrief = asInputError(() => buildMacroBrief({ dir, asOfDate: ctx.asOfDate, sector: input.sector, methods }));
    if (!input.metro) {
      return {
        headline: macroBrief.talkingPoints.length ? 'National picture' : 'Nothing current to say yet', tone: 'good', text: renderMacroBrief(macroBrief),
        blocks: [
          macroBrief.talkingPoints.length ? { heading: `National, ${input.sector}`, items: pointItems(macroBrief.talkingPoints) } : { heading: `National, ${input.sector}`, note: 'No current figure is on file.' },
          ...(macroBrief.gaps.length ? [{ heading: 'To fill in', items: macroBrief.gaps.map((g) => ({ text: g })) }] : []),
          { heading: 'Caveat', note: macroBrief.caveat },
        ],
      };
    }
    const submarketBrief = asInputError(() => buildSubmarketBrief({ dir, sector: input.sector, metro: input.metro, submarket: input.submarket ?? null, asOfDate: ctx.asOfDate, metros: metrosOf(ctx) }));
    const view = asInputError(() => composeMarketView({ macroBrief, submarketBrief, marketPack: attempt(() => latestPack(dir)).value, methods }));
    return {
      headline: view.outreachSafe.length ? `${view.outreachSafe.length} point(s) may go in a message` : 'Nothing here may go in a message yet', tone: view.outreachSafe.length ? 'good' : 'neutral',
      text: renderMarketView(view),
      blocks: [
        ...view.levels.map((l) => ({
          heading: `${LEVEL_WORDS[l.level] ?? l.level}${l.title && l.level !== 'macro' ? `: ${l.title}` : ''}`,
          ...(l.points.length ? { items: pointItems(l.points) } : { note: 'Nothing current to say at this level.' }),
        })),
        ...(view.gaps.length ? [{ heading: 'To fill in', items: view.gaps.map((g) => ({ badge: LEVEL_WORDS[g.level] ?? g.level, text: g.text })) }] : []),
        { heading: 'Caveats', items: view.caveats.map((c) => ({ text: c })) },
      ],
    };
  };
}

// ---- Page ---------------------------------------------------------------------------------------------------------------------------------

function nationalCard(ctx) {
  const r = attempt(() => buildMacroBrief({ dir: ctx.dir, asOfDate: ctx.asOfDate, sector: null }));
  if (!r.ok) return { card: card('The national picture', notice(`The macro brief could not be built: ${r.error}`)), points: 0, gaps: 0 };
  const b = r.value;
  const points = b.talkingPoints.length
    ? `<ul class="items">${b.talkingPoints.map((p) => `<li>${badge(useOf(p.use)[0], useOf(p.use)[1])} ${esc(p.text)}</li>`).join('')}</ul>`
    : empty('No current national figure is on file yet.');
  const gaps = b.gaps.length ? `<h3>To fill in (${b.gaps.length})</h3><ul class="plain">${b.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : '';
  return {
    points: b.talkingPoints.length, gaps: b.gaps.length,
    card: card('The national picture', `${points}${gaps}<p class="muted">${esc(b.caveat)}</p><details><summary>The full brief, as the command line prints it</summary><pre>${esc(renderMacroBrief(b))}</pre></details>`),
  };
}

export async function pageMarket(ctx) {
  const national = nationalCard(ctx);
  const metros = metrosOf(ctx);
  const labels = metros.map((m) => m.label);
  const state = { marketIntel: buildMarketIntelState({ dir: ctx.dir }), metros, sectors: [...SECTORS] };
  const lead = national.points
    ? [`${national.points} current national point(s) on file${national.gaps ? `; ${national.gaps} figure(s) missing or out of date` : ''}.`, 'Build the view for the sector and metro of the lead you are working.']
    : ['No current market figure is on file yet.', ctx.dir ? 'Bring the national figures in at the command line (npm run outbound -- macro sync), then build a view here.' : 'Attach your data folder (OUTBOUND_DATA_DIR) and restart; then bring the figures in.'];
  const viewForm = ctx.dir ? `<form class="grid" data-api="/api/market-view" data-out="market-view-out">
      ${field('Sector', sel('sector', SECTORS, 'hospitality'))}${field('Metro (leave empty for the national picture only)', sel('metro', labels, null, '(national only)'))}
      ${field('Submarket (optional)', `<input name="submarket" type="text" maxlength="${MAX_SUBMARKET_CHARS}" placeholder="whole metro">`)}
      <div class="actions"><button type="submit">Build the market view</button></div></form>${resultBox('market-view-out')}` : empty(state.marketIntel.reason);
  return {
    title: 'Market', tab: 'market',
    html: `<h1>Market</h1>${answer(lead[0], lead[1])}
      <div class="cols"><div>${national.card}${card('One view: national, metro and submarket', `<p class="muted">Each point says whether it may go in a message or is call prep only. Nothing is re-worded or re-rounded here.</p>${viewForm}`)}</div>
      <div>${card('Submarket brief and listings', panelMarket(state))}</div></div>`,
  };
}

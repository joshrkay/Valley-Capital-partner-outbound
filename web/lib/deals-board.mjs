// The board's query, grouping and sorting (web/app/deals/page.jsx). Pure: no data of its own and no imports. The page address holds CODES only: a stage, a
// metro's code, a kind of property, a grade band, a sort and a direction. Never a name, an address or a deal's id. A value that is not one of the known codes
// is ignored, and the page says that something was ignored (never what it was, so nothing typed into an address is echoed back).
export const GRADE_BANDS = Object.freeze(['strong', 'fair', 'weak', 'none']);
export const GRADE_FILTER_WORDS = Object.freeze({ strong: 'Overall strong', fair: 'Overall fair', weak: 'Overall weak', none: 'Not enough data to grade' });
export const SORTS = Object.freeze(['grade', 'place', 'position', 'holder', 'balance', 'days', 'updated']);
export const SORT_WORDS = Object.freeze({ grade: 'Grade (overall points)', place: 'Place points', position: 'Position points', holder: 'Holder points', balance: 'Unpaid balance', days: 'Days in stage', updated: 'Last changed' });
export const DIRS = Object.freeze(['desc', 'asc']);
export const DIR_WORDS = Object.freeze({ desc: 'Highest first', asc: 'Lowest first' });
export const ELSEWHERE = 'elsewhere';
export const DEFAULT_QUERY = Object.freeze({ stages: Object.freeze([]), metro: null, type: null, grade: null, sort: 'grade', dir: 'desc' });

const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).flatMap((x) => String(x).split(',')).map((x) => x.trim()).filter(Boolean);
const one = (v) => { const a = list(v); return a.length ? { value: a[0], extra: a.length > 1 } : null; };

// The parameters of a query string ("?stage=found&stage=bid") as { name: value | [values] }.
export function paramsOf(raw) {
  const out = {};
  for (const [k, v] of new URLSearchParams(String(raw ?? '').replace(/^\?/, ''))) out[k] = k in out ? [].concat(out[k], v) : v;
  return out;
}

// `sp`: the page's searchParams. `known`: { stages, metros (cbsa codes), types (keys) }. Returns the query as chosen, and the notes for what was ignored.
export function readBoardQuery(sp = {}, known = {}) {
  const notes = [];
  if (Object.keys(sp).some((k) => !['stage', 'metro', 'type', 'grade', 'sort', 'dir'].includes(k))) notes.push('Ignored: an unknown setting in the address.');
  const q = { stages: [], metro: null, type: null, grade: null, sort: DEFAULT_QUERY.sort, dir: DEFAULT_QUERY.dir };
  const stages = list(sp.stage);
  const okStages = stages.filter((s) => (known.stages ?? []).includes(s));
  q.stages = [...new Set(okStages)];
  if (okStages.length < stages.length) notes.push('A stage in the address is not one of the stages, so it was ignored.');
  const pick = (name, allowed, label, extra = []) => {
    const r = one(sp[name]);
    if (!r) return null;
    if (r.extra) notes.push(`Only one ${label} can be chosen; the first was used.`);
    if (!allowed.includes(r.value) && !extra.includes(r.value)) { notes.push(`The ${label} in the address is not one this board knows, so it was ignored.`); return null; }
    return r.value;
  };
  q.metro = pick('metro', known.metros ?? [], 'metro', [ELSEWHERE]);
  q.type = pick('type', known.types ?? [], 'kind of property');
  q.grade = pick('grade', GRADE_BANDS, 'grade band');
  q.sort = pick('sort', SORTS, 'sort') ?? DEFAULT_QUERY.sort;
  q.dir = pick('dir', DIRS, 'direction') ?? DEFAULT_QUERY.dir;
  return { ...q, notes };
}

// The query as an address suffix, codes only, in a fixed order, with every default left out: '' for the plain board, else '?stage=found&stage=bid&sort=balance'.
export function queryOfBoard(q = {}) {
  const parts = [];
  for (const s of q.stages ?? []) parts.push(['stage', s]);
  if (q.metro) parts.push(['metro', q.metro]);
  if (q.type) parts.push(['type', q.type]);
  if (q.grade) parts.push(['grade', q.grade]);
  if (q.sort && q.sort !== DEFAULT_QUERY.sort) parts.push(['sort', q.sort]);
  if (q.dir && q.dir !== DEFAULT_QUERY.dir) parts.push(['dir', q.dir]);
  return parts.length ? `?${parts.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}` : '';
}
export const isDefault = (q) => queryOfBoard(q) === '';

// ---- Filtering, sorting, grouping ---------------------------------------------------------------------------------------------------------------------
// A card the lib reads: { id, ok, stage, cbsa, type, band ('strong'|'fair'|'weak'|'none'), keys: { grade, place, position, holder, balance, days, updated } }.
// An unreadable deal ({ ok: false }) has no fields to filter or sort by, so it is never filtered out: it stays in its own section, where it can be found.
export function filterCards(cards, q) {
  return cards.filter((c) => {
    if (!c.ok) return true;
    if (q.stages?.length && !q.stages.includes(c.stage)) return false;
    if (q.metro && (q.metro === ELSEWHERE ? !!c.cbsa : c.cbsa !== q.metro)) return false;
    if (q.type && c.type !== q.type) return false;
    if (q.grade && c.band !== q.grade) return false;
    return true;
  });
}
// Highest first by default. A card with nothing to sort by (not enough data) goes last in either direction. Ties keep a fixed order (newest created first).
export function sortCards(cards, q) {
  const key = SORTS.includes(q.sort) ? q.sort : DEFAULT_QUERY.sort;
  const sign = q.dir === 'asc' ? 1 : -1;
  return [...cards].sort((a, b) => {
    const x = a.keys?.[key] ?? null;
    const y = b.keys?.[key] ?? null;
    if (x === null && y === null) return a.order - b.order;
    if (x === null) return 1;
    if (y === null) return -1;
    return x === y ? a.order - b.order : (x < y ? -1 : 1) * sign;
  });
}
// The open stages in their order, then the closed stages together in one section; each group sorted. Unreadable deals come last, in their own list.
// `stageInfo`: { open: [...], closed: [...] }. With a stage filter only those stages are listed (a stage with nothing in it still shows, empty).
export function groupByStage(cards, q, stageInfo) {
  const shown = filterCards(cards, q);
  const readable = shown.filter((c) => c.ok);
  const wanted = (s) => !q.stages?.length || q.stages.includes(s);
  const col = (s) => ({ stage: s, cards: sortCards(readable.filter((c) => c.stage === s), q) });
  const closed = stageInfo.closed.filter(wanted).map(col);
  return {
    open: stageInfo.open.filter(wanted).map(col),
    closed: { stages: closed, count: closed.reduce((n, g) => n + g.cards.length, 0) },
    unreadable: shown.filter((c) => !c.ok),
  };
}

// What the latest SAVED run says, for a card: when it was saved, whether it was provisional, and the lowest and highest of the exits' highest bids.
export function runOf(deal, summary) {
  const l = summary?.latest ?? null;
  return { ranOn: l?.ranOn ?? null, provisional: l ? !!l.provisional : null, notWorked: !!l && l.exitsWorked === 0, noBid: !!l && l.exitsWorked > 0 && (l.bidLow ?? null) === null, bidLow: l?.bidLow ?? null, bidHigh: l?.bidHigh ?? null };
}

// A card's link: the deal's page, with no query string (a deal's id is in the path only, never in the board's own address).
export const cardHref = (id) => `/deals/${id}`;

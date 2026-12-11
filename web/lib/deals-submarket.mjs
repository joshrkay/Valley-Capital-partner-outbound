// Recorded sub-markets on the deal page (docs/underwriting.md, "Published market benchmarks"). Pure: no imports and no data of its own. A principal may record that a deal sits in a
// publisher's named sub-market; the stored benchmarks for exactly that publisher and name then show for the deal. Nothing here guesses an area from a ZIP code or a city, and nothing
// validates a stored record: the engine's marketEvidenceFor does that, and these functions are called only with the records of a store it has already accepted.
//
// `records` are the stored, engine-validated benchmark records. A row is shaped exactly as the engine shapes its own rows (src/opportunities-market.mjs, marketEvidenceFor): the same
// fields, the approval without the approver's name, `status` by the engine's review window (`staleAfterDays`, the engine's STALE_DAYS, passed in), the same sort.

const DAY = 86400000;
const status = (end, now, staleAfterDays) => ((Date.parse(now) - Date.parse(end)) / DAY > staleAfterDays ? 'stale' : 'current');

// One stored record as the engine's row for it. `now` is a year-month-day.
export function shapeRow(r, { now, staleAfterDays }) {
  return {
    id: r.id, sector: r.sector, metro: r.metro, metric: r.metric, unit: r.unit, definition: r.definition, value: r.value,
    // Rebuilt field by field, as the engine does: an extra key inside a stored scope or period is never passed on.
    scope: r.scope.kind === 'named-submarket' ? { kind: r.scope.kind, name: r.scope.name } : { kind: r.scope.kind, code: r.scope.code },
    period: { start: r.period.start, end: r.period.end },
    source: { publisher: r.source.publisher, title: r.source.title, url: r.source.url, retrievedOn: r.source.retrievedOn, approval: { internalUse: true, method: 'manual', on: r.source.approval.on } },
    status: status(r.period.end, now, staleAfterDays),
  };
}
// The engine's order: latest period first, then id.
export const byEngineOrder = (a, b) => b.period.end.localeCompare(a.period.end) || a.id.localeCompare(b.id);

const named = (r) => r?.scope?.kind === 'named-submarket';
// The publisher and area name pairs stored for a metro and kind of property, each once, in a fixed order.
export function pairsFor(records, metro, type) {
  const seen = new Map();
  for (const r of records ?? []) if (named(r) && r.metro === metro && r.sector === type) seen.set(JSON.stringify([r.source.publisher, r.scope.name]), { publisher: r.source.publisher, name: r.scope.name });
  return [...seen.values()].sort((a, b) => a.publisher.localeCompare(b.publisher) || a.name.localeCompare(b.name));
}
export const hasPair = (pairs, publisher, name) => pairs.some((p) => p.publisher === publisher && p.name === name);

export const REASON_CHANGED = 'This was recorded for a different metro or kind of property than this deal has now, so it is not used.';
export const REASON_NO_FIGURE = 'No stored figure is for this publisher\'s area of that name in this deal\'s metro and kind of property, so it is not used.';
export const REASON_UNAVAILABLE = 'The stored market benchmarks are not available, so it is not used.';

// What the recorded entries give: the rows to show (each marked `recorded`), and every entry with whether it is used and, if not, why. An entry applies only while its metro and kind
// equal the deal's current ones, and matches a record only when the publisher and the name equal the entry's exactly (case-sensitive, no trimming, no fuzzy match).
// `available: false` is a store that cannot be read: nothing is matched and every entry is listed as not used.
export function submarketView({ records, entries, metro, type, now, staleAfterDays, available = true }) {
  const rows = [], list = [];
  for (const entry of entries ?? []) {
    if (entry.metro !== metro || entry.type !== type) { list.push({ entry, used: false, reason: REASON_CHANGED }); continue; }
    if (!available) { list.push({ entry, used: false, reason: REASON_UNAVAILABLE }); continue; }
    const hits = (records ?? []).filter((r) => named(r) && r.metro === metro && r.sector === type && r.source.publisher === entry.publisher && r.scope.name === entry.name);
    if (!hits.length) { list.push({ entry, used: false, reason: REASON_NO_FIGURE }); continue; }
    list.push({ entry, used: true, reason: null });
    for (const r of hits) rows.push({ ...shapeRow(r, { now, staleAfterDays }), recorded: { name: entry.name, publisher: entry.publisher, source: entry.source, asOf: entry.asOf } });
  }
  return { rows, list };
}

// The engine's figures for the deal's one property plus the sub-market rows now shown. The count of stored values left out for not being geographically matched goes down by the rows
// shown (each is a stored named-submarket value the engine counted), and the metrics with no current figure are worked out again over everything shown.
// `one`: the engine's row for the property ({ benchmarks, unmatchedScopeCount }); `metricNames`: the engine's metrics for the deal's kind of property.
export function withSubmarkets(one, rows, metricNames) {
  const benchmarks = [...one.benchmarks, ...rows].sort(byEngineOrder);
  const current = new Set(benchmarks.filter((b) => b.status === 'current').map((b) => b.metric));
  return { benchmarks, unmatchedScopeCount: one.unmatchedScopeCount - rows.length, missing: metricNames.filter((m) => !current.has(m)) };
}

// Words.
export const FORM_TITLE = 'Record the publisher\'s sub-market this deal sits in';
export const FORM_HELP = 'Choose an area one of the stored publishers has drawn for this metro and kind of property, only if you know the property is in it. Nothing is worked out from the ZIP code or the city.';
export const NO_SUBMARKETS = 'No stored benchmarks are for a named sub-market of this metro and kind of property, so there is nothing to record.';
export const RECORDED_TITLE = 'Recorded sub-markets';
export const RECORDED_NOT_USED = 'Recorded, not used';
export const recordedWords = (rec, sourceLabel, dateText) => `${rec.name}, an area drawn by ${rec.publisher}. A principal recorded this deal as sitting in it (${sourceLabel}, as of ${dateText}).`;
export const LIST_UNREADABLE = 'The sub-markets recorded on this deal\'s record could not be read, so none of them is used.';
export const BASIS_NOTE = 'Recording or removing a sub-market saves this deal. Like any save of a deal linked to an opportunity, that changes what the opportunity\'s qualification review was based on: a review already made will report that its basis changed, and the opportunity is no longer qualified until a principal reviews it again.';
export const SUBMARKET_SCOPE = 'Recorded sub-market';

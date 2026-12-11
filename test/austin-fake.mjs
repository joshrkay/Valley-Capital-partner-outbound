// A fake Socrata service for the tests: invented permit rows, a fetch that never leaves the process, and a record of every request. It answers the metadata and the nine fixed request
// forms (it rebuilds each from the rule file and refuses a request that is none of them), applying the filters of the where texts to the rows, the keyset bound, the order and the
// limit, and it REFUSES any other host. A row's null values are left out of the answer, as Socrata does.
import { loadAustinRules, buildRequest, bucketClasses, KINDS } from '../src/austin.mjs';
import { LICENCE_DESCRIPTION, manyRows } from './austin-kit.mjs';

const base = loadAustinRules();
const res = (status, body, headers = {}) => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text), arrayBuffer: async () => bytes.buffer,
    body: { getReader: () => ({ read: async () => { if (at >= bytes.length) return { done: true }; const v = bytes.slice(at, at + 4000); at += 4000; return { done: false, value: v }; }, cancel: async () => {} }) } };
};
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));
const yr = (a) => Number(a.calendar_year_issued);
const groupBy = (rows, keyOf, init, add) => { const m = new Map(); for (const a of rows) { const k = keyOf(a); if (!m.has(k)) m.set(k, init(a)); add(m.get(k), a); } return [...m.values()]; };
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// o: { rows (permit rows), edit (seconds), editAfter (a function of the number of metadata reads), description, id, retype, pageCap, countOff, errorIn200, bodyJunk, failStatus, redirectTo, stuck, dupRow,
//      failMeta (an HTTP status for the metadata request), countEvery (a service whose count(column) counts every permit, like count(*)),
//      extraAttrs (added to every page row: for a hostile response), plantedNames (put in the metadata's top-values blocks), tooLong (a grouped answer as long as its limit), dropClass (the classes list lacks one) }
export function fakeAustin(o = {}) {
  const rules = o.rules ?? base;
  const rows = o.rows ?? manyRows(300);
  const calls = [];
  let metaReads = 0;
  const S = rules.supply;
  const noStatusOut = (a) => typeof a.status_current !== 'string' || (!S.excludeStatuses.includes(a.status_current) && !S.excludeStatusPrefixes.some((p) => a.status_current.startsWith(p)));   // a permit with no status is counted (the where text says so)
  const pf = (Y) => (a) => a.permittype === 'BP' && a.permit_class_mapped === 'Commercial' && yr(a) >= Y && rules.permits.workClasses.includes(a.work_class)
    && (rules.permits.remodelMinSqft === 0 || a.work_class !== 'Remodel' || Number(a.remodel_repair_sqft) >= rules.permits.remodelMinSqft);
  const sbase = (Y) => (a) => a.permittype === 'BP' && a.work_class === S.workClass && yr(a) >= Y && bucketClasses(rules).includes(a.permit_class);
  const fetchImpl = async (input, init = {}) => {
    const u = new URL(String(input));
    const rec = { url: String(input), host: u.host, method: init.method ?? 'GET', path: u.pathname, params: Object.fromEntries(u.searchParams), headers: init.headers ?? {}, raw: u.search };
    calls.push(rec);
    if (u.host !== 'data.austintexas.gov') { rec.status = 599; throw new Error(`unexpected host ${u.host}`); }
    if (o.redirectTo && u.pathname.startsWith('/resource/')) { rec.status = 302; return res(302, '', { location: o.redirectTo }); }
    if (u.pathname === `/api/views/${rules.datasetId}.json`) {
      metaReads += 1;
      if (o.failMeta) { rec.status = o.failMeta; return res(o.failMeta, 'error'); }
      rec.status = 200;
      const edit = o.editAfter ? o.editAfter(metaReads) : (o.edit ?? 1796821738);
      const planted = o.plantedNames ?? { top: [{ item: 'JORDAN PLANTED', count: '9' }, { item: 'SAMPLE HOLDINGS PLANTED', count: '8' }] };
      return res(200, { id: o.id ?? rules.datasetId, name: 'Issued Construction Permits', licenseId: 'USGOV_WORKS', license: { name: 'Public Domain U.S. Government', termsLink: 'https://www.usa.gov/government-works' }, attribution: 'City of Austin, Texas - data.austintexas.gov',
        description: o.description ?? LICENCE_DESCRIPTION, rowsUpdatedAt: edit, owner: { displayName: 'PAT EXAMPLE PLANTED' },
        columns: [...rules.fields, ...rules.neverFields].map((fieldName) => ({ fieldName, dataTypeName: o.retype?.[fieldName] ?? rules.fieldTypes[fieldName] ?? 'text', ...(/contractor|applicant|description|legal|permit_location/.test(fieldName) ? { cachedContents: planted } : {}) })) });
    }
    if (u.pathname !== `/resource/${rules.datasetId}.json`) { rec.status = 404; return res(404, 'not found'); }
    const Y = /calendar_year_issued >= (\d{4})/.exec(rec.params.$where ?? '')?.[1];
    const after = /project_id > (\d+)/.exec(rec.params.$where ?? '')?.[1];
    const kind = KINDS.filter((k) => k !== 'meta').find((k) => { const w = buildRequest(rules, k, { year: Y ? Number(Y) : null, after: after === undefined ? null : Number(after) }); return w.params.$select === rec.params.$select && (w.params.$where ?? '') === (rec.params.$where ?? '') && (w.params.$group ?? '') === (rec.params.$group ?? '') && (w.params.$order ?? '') === (rec.params.$order ?? ''); });
    rec.kind = kind;
    if (!kind || !Object.keys(rec.params).every((k) => ['$select', '$where', '$group', '$order', '$limit'].includes(k))) { rec.status = 400; return res(400, { message: 'query.soql.no-such-form' }); }
    if (o.failStatus && kind === 'page') { rec.status = o.failStatus; return res(o.failStatus, 'error'); }
    rec.status = 200;
    const year = Y ? Number(Y) : 0;
    const limit = Number(rec.params.$limit ?? 0);
    if (kind === 'count:all') return res(200, [{ count: String(rows.length) }]);
    if (kind === 'count:permits') return res(200, [{ count: String(o.countOff ?? rows.filter(pf(year)).length) }]);
    if (kind === 'latest') return res(200, [{ latest: rows.map((a) => a.issue_date).filter(Boolean).sort().at(-1) ?? undefined }]);
    if (kind === 'classes') {
      const g = groupBy(rows.filter((a) => a.permittype === 'BP' && a.work_class === S.workClass && yr(a) >= year), (a) => a.permit_class, (a) => ({ permit_class: a.permit_class, n: 0 }), (g2) => { g2.n += 1; });
      const have = new Set(g.map((x) => x.permit_class));
      const extra = bucketClasses(rules).filter((c) => !have.has(c) && c !== o.dropClass).map((permit_class) => ({ permit_class, n: 1 }));   // the fake always lists every class unless told to drop one
      return res(200, [...g, ...extra].filter((x) => x.permit_class !== o.dropClass).map((x) => ({ ...x, n: String(x.n) })));
    }
    if (kind === 'page') {
      if (o.errorIn200) return res(200, { error: true, message: 'SECRET MARKER' });
      if (o.bodyJunk) return res(200, '<html>maintenance</html>');
      const cap = Math.min(limit, o.pageCap ?? 5000);
      const data = rows.filter(pf(year)).slice().sort((a, b) => Number(a.project_id) - Number(b.project_id));
      const rest = data.filter((a) => o.stuck || (o.overlap ? Number(a.project_id) >= Number(after) : Number(a.project_id) > Number(after)));   // overlap: a service whose next page starts at the previous last id
      const names = rec.params.$select.split(',');
      const page = rest.slice(0, cap).map((a) => clean({ ...Object.fromEntries(names.map((n) => [n, a[n]])), ...(o.extraAttrs ?? {}) }));
      if (o.dupRow && page.length > 1) page[1] = page[0];
      return res(200, page);
    }
    // The grouped answers.
    let out;
    if (kind === 'supply') {
      const caps = (a) => (a.housing_units === undefined || Number(a.housing_units) <= S.maxUnitsPerPermit) && (a.total_new_add_sqft === undefined || Number(a.total_new_add_sqft) <= S.maxSqftPerPermit);
      out = groupBy(rows.filter(sbase(year)).filter(caps).filter(noStatusOut), (a) => `${a.original_zip}|${a.calendar_year_issued}|${a.permit_class}`, (a) => ({ original_zip: a.original_zip, calendar_year_issued: a.calendar_year_issued, permit_class: a.permit_class, n: 0, u: null, uc: 0, s: null, sc: 0 }),
        (g, a) => { g.n += 1; if (o.countEvery) { g.uc += 1; g.sc += 1; } if (a.housing_units !== undefined) { g.u = (g.u ?? 0) + Number(a.housing_units); if (!o.countEvery) g.uc += 1; } if (a.total_new_add_sqft !== undefined) { g.s = (g.s ?? 0) + Number(a.total_new_add_sqft); if (!o.countEvery) g.sc += 1; } });   // count(column) counts only the rows with a value; a sum over none is null
      out = out.map((g) => clean({ ...g, n: String(g.n), u: g.u === null ? null : String(g.u), uc: String(g.uc), s: g.s === null ? null : String(g.s), sc: String(g.sc) }));
    } else if (kind === 'excluded') {
      const over = (a) => Number(a.housing_units) > S.maxUnitsPerPermit || Number(a.total_new_add_sqft) > S.maxSqftPerPermit;
      out = groupBy(rows.filter(sbase(year)).filter(over).filter(noStatusOut), (a) => `${a.original_zip}|${a.calendar_year_issued}`, (a) => ({ original_zip: a.original_zip, calendar_year_issued: a.calendar_year_issued, n: 0 }), (g) => { g.n += 1; }).map((g) => clean({ ...g, n: String(g.n) }));
    } else {
      out = groupBy(rows.filter((a) => a.permittype === 'BP' && yr(a) >= year), (a) => `${a.original_zip}|${a.jurisdiction}`, (a) => clean({ original_zip: a.original_zip, jurisdiction: a.jurisdiction, n: 0 }), (g) => { g.n += 1; }).map((g) => ({ ...g, n: String(g.n) }));
    }
    out.sort((a, b) => cmp(`${a.original_zip}|${a.calendar_year_issued}|${a.permit_class}|${a.jurisdiction}`, `${b.original_zip}|${b.calendar_year_issued}|${b.permit_class}|${b.jurisdiction}`));
    if (o.tooLong) out = Array.from({ length: limit }, (_, i) => ({ original_zip: '78701', calendar_year_issued: '2025', permit_class: 'x', n: String(i) }));
    return res(200, out.slice(0, limit));
  };
  return { fetchImpl, calls, dataCalls: () => calls.filter((c) => c.kind && !['meta', 'count:all', 'count:permits', 'latest', 'classes'].includes(c.kind)), rows, rules };
}
export const DECIDED = { place: { austin: { enabled: true, decided: "A principal's decision of 2027-01-05: the City's licence allows an internal, stored, weekly pull (a test fixture, not a real decision)." } } };

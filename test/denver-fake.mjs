// A fake Denver service for the tests: invented parcels and permits, a fetch that never leaves the process, and a record of every request. It answers the item information, the
// layer definition, the count and the keyset pages of the two layers, applying the class filter and the OBJECTID bound of the `where` text, and it REFUSES any other host.
import { loadDenverRules, kindOf } from '../src/denver.mjs';
import { LICENCE, parcelAttrs, permitAttrs, manyParcels, manyPermits } from './denver-kit.mjs';

const rules = loadDenverRules();
const ESRI = { oid: 'esriFieldTypeOID', text: 'esriFieldTypeString', number: 'esriFieldTypeDouble', date: 'esriFieldTypeDate', either: 'esriFieldTypeString' };
const res = (status, body, headers = {}) => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text), arrayBuffer: async () => bytes.buffer,
    body: { getReader: () => ({ read: async () => { if (at >= bytes.length) return { done: true }; const v = bytes.slice(at, at + 4000); at += 4000; return { done: false, value: v }; }, cancel: async () => {} }) } };
};
const keep = (a) => { const c = a.PROP_CLASS; return rules.layers.parcels.keepClasses.includes(c) || rules.layers.parcels.keepClassPrefixes.some((p) => String(c).startsWith(p)); };

// o: { parcels, permits (attribute lists), edit (ms), editAfter (a function of the number of layer reads, for a layer edited mid-pull), licence, itemId, pageCap, errorIn200, retype, extraAttrs (added to every
//      row: for a hostile response), dupRow, countOff, failStatus (every data page), redirectTo, bodyJunk }
export function fakeDenver(o = {}) {
  const parcels = o.parcels ?? manyParcels(300, { mixed: true });
  const permits = o.permits ?? manyPermits(900, parcels);
  const calls = [];
  let layerReads = 0;
  const fetchImpl = async (input, init = {}) => {
    const u = new URL(String(input));
    const rec = { url: String(input), host: u.host, method: init.method ?? 'GET', path: u.pathname, params: Object.fromEntries(u.searchParams), headers: init.headers ?? {} };
    calls.push(rec);
    if (u.host !== 'services1.arcgis.com') { rec.status = 599; throw new Error(`unexpected host ${u.host}`); }
    const m = /\/services\/([A-Za-z0-9_]+)\/FeatureServer\/(?:(info\/itemInfo)|(\d+)(\/query)?)$/.exec(u.pathname);
    if (!m) { rec.status = 404; return res(404, 'not found'); }
    const key = m[1] === rules.layers.parcels.service ? 'parcels' : m[1] === rules.layers.permits.service ? 'permits' : null;
    if (!key) { rec.status = 404; return res(404, 'not found'); }
    const L = rules.layers[key];
    if (o.redirectTo && rec.params.where && !rec.params.returnCountOnly) { rec.status = 302; return res(302, '', { location: o.redirectTo }); }
    rec.status = 200;
    if (m[2]) return res(200, { id: o.itemId ?? L.itemId, owner: 'The_City_and_County_of_Denver', licenseInfo: o.licence ?? LICENCE });
    if (!m[4]) {
      layerReads += 1;
      const edit = o.editAfter ? o.editAfter(layerReads, key) : (o.edit ?? Date.UTC(2026, 11, 9, 12, 10));
      const names = [...L.fields, ...L.neverFields];
      return res(200, { id: L.layer, name: key, editingInfo: { dataLastEditDate: edit }, fields: names.map((name) => ({ name, type: o.retype?.[name] ?? ESRI[kindOf(name)] })) });
    }
    const data = (key === 'parcels' ? parcels.filter(keep) : permits).slice().sort((a, b) => a.OBJECTID - b.OBJECTID);
    if (rec.params.returnCountOnly === 'true') return res(200, { count: o.countOff?.[key] ?? data.length });
    if (o.failStatus) { rec.status = o.failStatus; return res(o.failStatus, 'error'); }
    const after = Number(/OBJECTID > (\d+)/.exec(rec.params.where)[1]);
    const cap = Math.min(Number(rec.params.resultRecordCount), o.pageCap ?? 2000);
    const rest = data.filter((a) => o.stuck || a.OBJECTID > after);   // stuck: a service that ignores the bound, so the same page comes back every time
    const page = rest.slice(0, cap);
    const names = rec.params.outFields.split(',');
    const features = page.map((a) => ({ attributes: { ...Object.fromEntries(names.map((n) => [n, a[n] ?? null])), ...(o.extraAttrs ?? {}) } }));
    if (o.dupRow && features.length > 1) features[1] = features[0];
    if (o.bodyJunk) return res(200, '<html>maintenance</html>');
    if (o.errorIn200) return res(200, { error: { code: 500, message: 'SECRET MARKER' } });
    return res(200, { features, ...(rest.length > cap ? { exceededTransferLimit: true } : {}) });
  };
  return { fetchImpl, calls, dataCalls: () => calls.filter((c) => c.params.where && !c.params.returnCountOnly), parcels, permits };
}
export const DECIDED = { place: { denver: { enabled: true, decided: "A principal's decision of 2027-01-05: Denver's open-data terms allow an internal, stored, weekly pull (a test fixture, not a real decision)." } } };
export { parcelAttrs, permitAttrs };

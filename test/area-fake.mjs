// A fake Census API for the area tests: invented geographies only, a fetch that never leaves the process, and a record of every request. It answers the data
// requests of src/area.mjs's request list, and the next-vintage metadata probes, and it REFUSES any request without a key, as the real one does.
export const KEY = 'PLANTEDKEY0123456789abcdef0123456789abcd';
const METRO_COUNTIES = { '04': ['04013', '04021'], '06': ['06037', '06059', '06073'], '08': ['08001', '08005', '08014', '08019', '08031', '08035', '08039', '08047', '08059', '08093'], '32': ['32003'], '48': ['48021', '48055', '48209', '48453', '48491'] };
const ZCTAS = [...Array.from({ length: 40 }, (_, i) => String(78700 + i)), '10001', '85001', '90210', '80202'];

// A response with a body that can be read in chunks, so the client's size cap is exercised the way it is on the network.
const res = (status, body, headers = {}) => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text), arrayBuffer: async () => bytes.buffer,
    body: { getReader: () => ({ read: async () => { if (at >= bytes.length) return { done: true }; const v = bytes.slice(at, at + 1000); at += 1000; return { done: false, value: v }; }, cancel: async () => {} }) } };
};
const num = (geo, salt) => String(((Number(geo) * 7 + salt * 13) % 9000) + 1000);

function acs(url, o) {
  const get = url.searchParams.get('get').split(',');
  const level = url.searchParams.get('for').startsWith('zip') ? 'zcta' : 'county';
  const st = (url.searchParams.get('in') ?? '').replace('state:', '');
  const geos = level === 'zcta' ? ZCTAS : [...(METRO_COUNTIES[st] ?? []), `${st}999`];
  const geoCols = level === 'zcta' ? ['zip code tabulation area'] : ['state', 'county'];
  const header = [...get, ...geoCols];
  const rows = geos.filter((g) => !(o.dropCounty && g === o.dropCounty)).map((g) => [...get.map((c, i) => {
    if (o.suppressAll) return /M$/.test(c) ? '-222222222' : /E$/.test(c) ? '-666666666' : null;
    if (/EA$|MA$/.test(c)) return null;
    if (/^B25064_001E$/.test(c) && g === '78705') return '250001';
    return /M$/.test(c) ? String(Number(num(g, i)) % 400) : num(g, i);
  }), ...(level === 'zcta' ? [g] : [g.slice(0, 2), g.slice(2)])]);
  return [header, ...rows];
}
function cbp(url) {
  const get = url.searchParams.get('get').split(',');
  const level = url.searchParams.get('for').startsWith('zip') ? 'zip' : 'county';
  const st = (url.searchParams.get('in') ?? '').replace('state:', '');
  const geos = level === 'zip' ? ZCTAS : [...(METRO_COUNTIES[st] ?? []), `${st}999`];
  const header = [...get, 'NAICS2017', 'LFO', 'EMPSZES', ...(level === 'zip' ? ['zip code'] : ['state', 'county'])];
  const rows = geos.map((g, i) => [...get.map((c) => ({ ESTAB: num(g, 1), EMP: i % 5 === 0 && level === 'zip' ? null : num(g, 2) + '0', PAYANN: num(g, 3) + '00', EMP_N: level === 'county' ? 'G' : null, EMP_F: i % 5 === 0 && level === 'zip' ? 'D' : null, ESTAB_F: null, PAYANN_F: i % 5 === 0 && level === 'zip' ? 'D' : null }[c] ?? null)),
    url.searchParams.get('NAICS2017'), '001', '001', ...(level === 'zip' ? [g] : [g.slice(0, 2), g.slice(2)])]);
  return [header, ...rows];
}

// o: { nextAvailable, failAt (the nth data request, 1-based, answers failStatus), failStatus, echoUrl (a failing body repeats the request URL), throwWithUrl,
//      failPath (a path piece: failures start at its failAt-th request and persist), truncateAt (the body is cut), badBody, redirectTo, dropCounty, suppressAll, rateLimitFirst (the first data request answers 429 with Retry-After) }
export function fakeCensus(o = {}) {
  const calls = [];   // { url (full, with the key), params, probe, status }
  let dataN = 0, limited = false, pathN = 0;
  const fetchImpl = async (input, init = {}) => {
    const full = String(input);
    const url = new URL(full);
    const probe = url.pathname.endsWith('/geography.json');
    const rec = { url: full, host: url.host, probe, hasKey: url.searchParams.has('key'), signal: !!init.signal };
    calls.push(rec);
    if (url.host !== 'api.census.gov') { rec.status = 599; throw new Error(`unexpected host ${url.host}`); }
    if (!url.searchParams.has('key')) { rec.status = 400; return res(400, 'error: A key is required'); }
    if (probe) {
      const v = Number(url.pathname.split('/')[2]);
      const ok = o.nextAvailable && v >= 2024;
      rec.status = ok ? 200 : 404;
      return ok ? res(200, { default: [] }) : res(404, '<html>not found</html>');
    }
    dataN += 1; rec.n = dataN;
    if (o.failPath && url.pathname.includes(o.failPath)) pathN += 1;
    const hit = o.failAt && (o.failPath ? url.pathname.includes(o.failPath) && pathN >= o.failAt : dataN === o.failAt);
    if (o.rateLimitFirst && !limited) { limited = true; rec.status = 429; return res(429, 'slow down', { 'retry-after': '3' }); }
    if (o.throwWithUrl && hit) { rec.status = 0; throw new Error(`socket hang up while calling ${full}`); }
    if (o.redirectTo && (o.failAt ? hit : dataN === 1)) { rec.status = 302; return res(302, '', { location: `${o.redirectTo}?key=${url.searchParams.get('key')}` }); }
    if (hit && !o.badBody && !o.truncateAt) { rec.status = o.failStatus ?? 500; return res(rec.status, o.echoUrl ? `Error for ${full}` : 'internal error', {}); }
    const json = url.pathname.includes('/cbp') ? cbp(url) : acs(url, o);
    if (o.badBody && (o.failAt ? hit : dataN === 1)) { rec.status = 200; return res(200, '<html>maintenance</html>'); }
    rec.status = 200;
    return res(200, o.truncateAt && hit ? JSON.stringify(json).slice(0, 200) : json);
  };
  return { fetchImpl, calls, dataCalls: () => calls.filter((c) => !c.probe), probes: () => calls.filter((c) => c.probe) };
}
export const ZCTA_COUNT = ZCTAS.length;
export const respond = res;   // a response with a readable body, for a test that rewrites what the fake sent

// The hotel brand route (PRD E22, "brand"; docs/sba-504.md): brands.json (the rule file), the brand counts the routes action reads from the bank's
// own SBA 504 file, the brand routes built from them, their checklist and rendering, the roll-up across banks, and what the routes action may
// load. Every name, brand and company below is invented ("Example Inns", "Sample Suites", "Invented Lodge", "Quillon" brands and parents).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { put } from './kit.mjs';
import { rules, ID, KEY, NOW, BY, ACCOUNT, world } from './routes-kit.mjs';
import { addPerson, addFirm } from '../src/network.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, applyPlanToDir } from '../src/uow.mjs';
import { removeNetworkEntry, buildRoutes, chooseRoute, readRoutes, renderRoutes, routesLoads, validateRoutesRules, ROUTE_TYPES } from '../src/routes.mjs';
import { validateBrands, parseBrands, loadBrands, brandCounts, brandRollup, brandUnits, franchiseKey, readBankBrands, bankFileRel, isPlaceholder, NEEDS_REFRESH } from '../src/brands.mjs';
import { nameKey } from '../src/sba504.mjs';

const REPO = new URL('..', import.meta.url).pathname;
const long = (s) => `${s} / ${s} Express - ${s} Suites, ${s} Plus`;   // the SBA's long compound strings
const fam = (o = {}) => ({ _note: 'Invented.', id: 'example-family', name: 'Example Inns brands', parent: 'Example Hospitality Holdings', franchiseNames: ['Example Inns', 'Sample Suites'], sourceUrl: 'https://holdings.example.org/brands', checkedOn: '2026-11-01', note: 'An invented family.', ...o });
const file = (...families) => ({ _note: 'Invented.', families });
const bankFile = (byFranchise, over = {}) => ({ key: KEY, asOf: '2026-09-30', contextOnly: true, counts: { projects: 9 }, brands: { byFranchise, noFranchise: { projects: 1, firstMortgageDollars: 900000 } }, ...over });
const CENSUS = [{ name: 'Example Inns', projects: 3, firstMortgageDollars: 6200000 }, { name: 'Sample Suites', projects: 2, firstMortgageDollars: 3000000 }, { name: long('Invented Lodge'), projects: 1, firstMortgageDollars: 2500000 }];
const withBank = (o = {}, doc = bankFile(CENSUS)) => { const dir = world(o); put(dir, `sba504/banks/fdic-99999.json`, doc); return dir; };
const R2 = (brands) => ({ ...rules, brands: parseBrands(brands) });
const brandRoutes = (rec) => rec.routes.filter((r) => r.type === 'brand');

// ---- brands.json ------------------------------------------------------------------------------------------------------------------------
test('the shipped brands.json loads, every entry is a [CONFIRM] placeholder, and none is used', () => {
  const b = loadBrands(REPO);
  assert.ok(b.families.length >= 5 && b.families.length <= 15, 'a small number of families');
  assert.ok(b.families.every((f) => !f.confirmed && /\[CONFIRM/.test(f.note) && isPlaceholder(f) && f.sourceUrl === null && f.checkedOn === null));
  assert.equal(rules.brands.families.length, b.families.length, 'loadRules loads it with the other rule files');
  assert.match(JSON.parse(readFileSync(join(REPO, 'brands.json'), 'utf8'))._note, /mostly NOT match the real strings/);
  assert.deepEqual(brandUnits([{ name: 'Courtyard', projects: 1, firstMortgageDollars: 1 }], b).map((u) => u.family), [null], 'a placeholder covers nothing');
});

test('the loader refuses what is not about a company, a login or tracking URL, a name under two families, and a malformed entry', () => {
  assert.deepEqual(validateBrands(file(fam())), []);
  const bad = (f, re) => assert.match(validateBrands(file(f)).join(' | '), re);
  bad(fam({ contact: 'Pat Example' }), /unknown field "contact".*never a person/);
  bad(fam({ owner: 'Pat Example' }), /unknown field "owner"/);
  bad(fam({ note: 'Ask pat@example.org about it' }), /email address or a phone number/);
  bad(fam({ parent: 'Call 555-010-0199' }), /parent/);
  for (const url of ['https://holdings.example.org/members/brands', 'https://holdings.example.org/login', 'https://portal.holdings.example.org/brands', 'https://holdings.example.org/brands?utm_source=x', 'http://holdings.example.org/brands', 'https://user:pw@holdings.example.org/brands'])
    bad(fam({ sourceUrl: url }), /sourceUrl/);
  assert.deepEqual(validateBrands(file(fam({ sourceUrl: null }))), [], 'no public page yet: a placeholder, not an error');
  assert.equal(parseBrands(file(fam({ sourceUrl: null }))).families[0].confirmed, false);
  bad(fam({ checkedOn: '2026-02-30' }), /checkedOn/);
  assert.equal(parseBrands(file(fam({ franchiseNames: [] }))).families[0].confirmed, false, 'a family with no name is a placeholder');
  bad(fam({ franchiseNames: ['Example Inns', 'EXAMPLE  inns'] }), /listed twice/);
  assert.match(validateBrands(file(fam(), fam({ id: 'other-family', name: 'Other', franchiseNames: ['example-inns!'] }))).join(' | '), /is also listed under example-family: a name belongs to one family/);
  assert.match(validateBrands(file(fam(), fam({ id: 'other-family', name: 'Other', note: 'PLACEHOLDER [CONFIRM]', franchiseNames: ['EXAMPLE INNS'], sourceUrl: null, checkedOn: null }))).join(' | '), /also listed under example-family/, 'a placeholder cannot reuse a name either');
  bad({ ...fam(), id: 'Bad Id' }, /family id/);
  assert.match(validateBrands({ families: [fam(), fam()] }).join(' | '), /used twice/);
  assert.match(validateBrands({ families: 'x' }).join(' | '), /list of brand families/);
  assert.match(validateBrands({ families: [], extra: 1 }).join(' | '), /unknown field "extra"/);
  assert.throws(() => parseBrands(file(fam({ contact: 'x' }))), /brands.json: .*contact/);
  assert.equal(validateBrands(file(fam({ franchiseNames: [long('Invented Lodge')] }))).length, 0, 'a long compound name is a name');
  bad(fam({ franchiseNames: ['x'.repeat(401)] }), /is not a name/);
});

test('a franchise name is matched whole, by the normalised string: case, spacing and punctuation aside, never a part of it', () => {
  assert.equal(franchiseKey(' Example  INNS '), franchiseKey('example inns.'));
  for (const s of ['Example Inns', long('Sample Suites'), 'EXAMPLE-INNS & SUITES']) assert.equal(franchiseKey(s), nameKey(s), `the engine's brand filter reads "${s}" the same way`);
  const b = parseBrands(file(fam({ franchiseNames: [long('Example Inns')] })));
  const u = (name) => brandUnits([{ name, projects: 1, firstMortgageDollars: 1 }], b)[0];
  assert.equal(u(long('example inns')).family, 'example-family');
  assert.equal(u('Example Inns').family, null, 'a part of a covered string is not covered');
  assert.equal(u(`${long('Example Inns')} / Another`).family, null, 'nor is a longer string that contains it');
});

test('counts by franchise name: names equal under the normal form are one line, loans with no name are their own line, and only counts and dollars are kept', () => {
  const loans = [
    { franchise: { name: 'Example Inns' }, firstMortgageDollars: 100, id: 'sba504:aaaa', site: { street: '1 Quillon Way' } },
    { franchise: { name: 'EXAMPLE  INNS.' }, firstMortgageDollars: 50 }, { franchise: { name: null }, firstMortgageDollars: 7 }, { franchise: { name: '  ' }, firstMortgageDollars: 3 }, {},
    { franchise: { name: 'Sample Suites' }, firstMortgageDollars: 500 },
  ];
  const c = brandCounts(loans);
  assert.deepEqual(c, { byFranchise: [{ name: 'Sample Suites', projects: 1, firstMortgageDollars: 500 }, { name: 'EXAMPLE INNS.', projects: 2, firstMortgageDollars: 150 }], noFranchise: { projects: 3, firstMortgageDollars: 10 } });
  assert.deepEqual(brandCounts([...loans].reverse()), c, 'the same whatever the order of the loans');
  assert.ok(!/Quillon|sba504:/.test(JSON.stringify(c)));
});

// ---- the brand route -----------------------------------------------------------------------------------------------------------------------
test('with no bank file, or one written before brand counts, there is no brand route and the record says why in a plain sentence', () => {
  const none = buildRoutes({ dir: world(), id: ID, rules, now: NOW, env: {} });
  assert.deepEqual(brandRoutes(none), []);
  assert.equal(none.inputs.brands.status, 'no-file');
  const old = buildRoutes({ dir: withBank({}, { key: KEY, asOf: '2026-09-30', counts: { projects: 4 } }), id: ID, rules, now: NOW, env: {} });
  assert.deepEqual(brandRoutes(old), []);
  assert.equal(old.inputs.brands.status, 'needs-refresh');
  assert.equal(old.inputs.brands.note, NEEDS_REFRESH);
  assert.match(renderRoutes(old), /SBA 504 data needs a refresh/);
  const nokey = buildRoutes({ dir: world({ account: ACCOUNT({ institutionKey: null }) }), id: ID, rules, now: NOW, env: {} });
  assert.equal(nokey.inputs.brands.status, 'not-fdic');
  assert.deepEqual(readBankBrands({ dir: world(), key: 'bank-x' }).status, 'not-fdic');
  const empty = buildRoutes({ dir: withBank({}, bankFile([])), id: ID, rules, now: NOW, env: {} });
  assert.deepEqual([brandRoutes(empty).length, empty.inputs.brands.status], [0, 'none']);
});

test('one route per franchise name when no family is confirmed: a company target, a census as evidence, observed, listed with no bridge and saying so', () => {
  const dir = withBank({ network: false });
  const rec = buildRoutes({ dir, id: ID, rules, now: NOW, env: {} });
  const b = brandRoutes(rec);
  assert.equal(b.length, 3);
  assert.deepEqual(b.map((r) => r.target.name), ['Example Inns', 'Sample Suites', long('Invented Lodge')], 'largest dollars first');
  for (const r of b) {
    assert.deepEqual([r.target.kind, r.bridge, r.tier, r.match, r.target.parent, r.target.family], ['brand', null, 'observed', null, null, null]);
    assert.equal(r.evidence.census.length, 1);
    assert.deepEqual([r.evidence.findings, r.evidence.ledger, r.evidence.county, r.evidence.network], [[], [], [], []]);
    assert.match(r.reasoning, /No one in the firm's network is at this brand yet\.$/);
    assert.equal(r.maxAgeDays, 200);
    assert.equal(r.current, true);
    assert.equal(r.asOf, '2026-09-30', 'the evidence date is the SBA file\'s as-of date');
  }
  const ev = b[0].evidence.census[0];
  assert.deepEqual([ev.kind, ev.asOf, ev.hotels, ev.firstMortgageDollars, ev.tier], ['census', '2026-09-30', 3, 6200000, 'reported']);
  assert.equal(ev.labels.length, 3);
  assert.match(ev.labels.join(' '), /as approved.*named at approval.*A hotel may have changed flag/s);
  assert.deepEqual(Object.keys(ev).sort(), ['asOf', 'assetSpecific', 'date', 'firstMortgageDollars', 'franchiseNames', 'hotels', 'id', 'kind', 'labels', 'tier']);
  assert.ok(!JSON.stringify(rec.routes.filter((r) => r.type === 'brand')).match(/Quillon|street|address|sba504:/i), 'no loan, no address');
  assert.deepEqual(rec.routes.map((r) => r.type), ['brand', 'brand', 'brand', 'direct']);
  assert.equal(rec.inputs.brands.status, 'ok');
  assert.equal(rec.inputs.brands.brands, 3);
  assert.equal(buildRoutes({ dir, id: ID, rules, now: NOW, env: {} }).routes.map((r) => r.id).join(), rec.routes.map((r) => r.id).join(), 'the same ids and order again');
});

test('a confirmed family rolls its franchise names up and names the parent; a placeholder is not used; a name no family covers keeps its own route', () => {
  const dir = withBank({ network: false });
  const confirmed = R2(file(fam({ franchiseNames: ['example inns', 'SAMPLE SUITES'] })));
  const rec = buildRoutes({ dir, id: ID, rules: confirmed, now: NOW, env: {} });
  const b = brandRoutes(rec);
  assert.deepEqual(b.map((r) => [r.target.name, r.target.parent, r.target.family, r.evidence.census[0].hotels, r.evidence.census[0].firstMortgageDollars]), [['Example Inns brands', 'Example Hospitality Holdings', 'example-family', 5, 9200000], [long('Invented Lodge'), null, null, 1, 2500000]]);
  assert.deepEqual(b[0].target.franchiseNames, ['Example Inns', 'Sample Suites']);
  assert.match(b[0].reasoning, /^Example Inns brands \(parent: Example Hospitality Holdings\) is a hotel brand on 5 hotels that Acme Community Bank holds first mortgages on \(SBA 504 census as of 2026-09-30: 5 hotels, \$9,200,000 of first mortgages as approved\)\./);
  const placeholder = R2(file(fam({ note: 'PLACEHOLDER [CONFIRM]', sourceUrl: null, checkedOn: null, franchiseNames: ['Example Inns', 'Sample Suites'] })));
  assert.deepEqual(brandRoutes(buildRoutes({ dir, id: ID, rules: placeholder, now: NOW, env: {} })).map((r) => r.target.name), ['Example Inns', 'Sample Suites', long('Invented Lodge')]);
});

test('a brand is bridged exactly as a firm is: a network firm or a person at the brand or its confirmed parent, by the normalised name, with the consent and hold rules unchanged; bridged routes come first', () => {
  const dir = withBank({ network: false });
  addFirm({ dir, name: 'Example Inns Brands, LLC', kind: 'other', relationship: 'sat on their lender panel', knownBy: BY, by: BY, now: NOW });
  addPerson({ dir, name: 'Dana Invented', organization: 'The Example Hospitality Holdings Inc.', title: 'Director', relationship: 'former colleague', knownBy: BY, introConsent: 'yes', by: BY, now: NOW });
  addPerson({ dir, name: 'Lee Sample', organization: 'Sample Suites', relationship: 'old friend', knownBy: BY, introConsent: 'no', by: BY, now: NOW });
  addPerson({ dir, name: 'Sam Near', organization: 'Example Inns Corp Extra', relationship: 'x', knownBy: BY, by: BY, now: NOW });
  const brands = R2(file(fam()));
  const rec = buildRoutes({ dir, id: ID, rules: brands, now: NOW, env: {} });
  const b = brandRoutes(rec);
  const family = b.filter((r) => r.target.family === 'example-family');
  assert.deepEqual(family.map((r) => [r.bridge.kind, r.bridge.name, r.match]).sort(), [['firm', 'Example Inns Brands, LLC', 'firm-name'], ['person', 'Dana Invented', 'works-at-the-firm']].sort());
  assert.ok(family.every((r) => r.tier === 'observed'));
  assert.deepEqual(b.map((r) => !!r.bridge), [true, true, false], 'bridged first, then the brand nobody is at');
  assert.equal(b.at(-1).target.name, long('Invented Lodge'));
  assert.ok(!b.some((r) => r.bridge?.name === 'Sam Near'), 'normalised equality only: a longer name is a different firm');
  assert.ok(!b.some((r) => r.bridge?.name === 'Lee Sample'), 'a person who said no is never a route');
  assert.equal(rec.leftOut.declined, 1);
  addPerson({ dir, name: 'Kim Unknown', organization: 'Example Hospitality Holdings', relationship: 'met once', knownBy: BY, by: BY, now: NOW });
  const strict = { ...brands, routes: { ...rules.routes, consent: { ...rules.routes.consent, required: true } } };
  const held = buildRoutes({ dir, id: ID, rules: strict, now: NOW, env: {} });
  assert.ok(held.held.some((r) => r.type === 'brand' && r.heldBecause === 'CONSENT_NEEDED'), 'a brand route through someone who has not agreed is held when routes.json requires it');
  assert.ok(brandRoutes(held).every((r) => !(r.bridge?.kind === 'person' && r.bridge.introConsent !== 'yes')));
  // Suppression applies to a brand as to any party.
  const supp = withBank({ network: false, suppression: [{ type: 'institution', value: 'Example Inns' }] });
  addFirm({ dir: supp, name: 'Example Inns', kind: 'other', knownBy: BY, by: BY, now: NOW });
  assert.ok(buildRoutes({ dir: supp, id: ID, rules, now: NOW, env: {} }).held.some((r) => r.type === 'brand' && r.heldBecause === 'SUPPRESSED_PARTY'));
});

test('the order: brand sits after advisor and before forum in routes.json, and the validator wants it everywhere', () => {
  assert.deepEqual(rules.routes.order.types, ['board', 'counsel', 'advisor', 'brand', 'forum', 'direct']);
  assert.ok(ROUTE_TYPES.includes('brand'));
  assert.equal(rules.routes.tiers.brand, 'observed');
  assert.match(rules.routes.tiers.brandNote, /government's record.*lender as at approval.*franchise as the file records/s);
  assert.equal(rules.routes.currency.maxAgeDays.brand, 200);
  assert.deepEqual(validateRoutesRules(rules.routes), []);
  const a = structuredClone(rules.routes); delete a.currency.maxAgeDays.brand;
  assert.match(validateRoutesRules(a).join(), /currency.maxAgeDays.brand/);
  const t = structuredClone(rules.routes); t.tiers.brand = 'strong';
  assert.match(validateRoutesRules(t).join(), /tiers.brand/);
  const o = structuredClone(rules.routes); o.order.types = o.order.types.filter((x) => x !== 'brand');
  assert.match(validateRoutesRules(o).join(), /order.types/);
  const dir = withBank({});
  const types = buildRoutes({ dir, id: ID, rules, now: NOW, env: {} }).routes.map((r) => r.type);
  assert.ok(types.indexOf('brand') > types.indexOf('advisor') && types.indexOf('brand') < types.indexOf('forum'), types.join());
});

test('the evidence goes stale: a census older than 200 days is listed as not current', () => {
  const dir = withBank({ network: false });
  const rec = buildRoutes({ dir, id: ID, rules, now: new Date('2027-05-01T12:00:00Z'), env: {} });
  assert.ok(brandRoutes(rec).every((r) => r.current === false && r.asOf === '2026-09-30'));
  assert.match(renderRoutes(rec), /NOT CURRENT/);
});

test('the checklist for a chosen brand route: check the flag, approach the brand\'s team about its hotels in general, ask about an assignee, never name a hotel, a borrower, a bank or a loan', () => {
  const dir = withBank({ network: false });
  addPerson({ dir, name: 'Dana Invented', organization: 'Example Inns', title: 'Director', relationship: 'former colleague', knownBy: BY, introConsent: 'yes', by: BY, now: NOW });
  const rec = buildRoutes({ dir, id: ID, rules, now: NOW, env: {} });
  const bridged = brandRoutes(rec).find((r) => r.bridge), bare = brandRoutes(rec).find((r) => !r.bridge);
  const { checklist: c } = chooseRoute({ dir, id: ID, routeId: bridged.id, by: BY, rules, now: NOW, env: {} });
  const ask = c.ask.join('\n');
  assert.match(ask, /Check that the hotels still carry the flag/);
  assert.match(ask, /franchise lender-relations or development team of Example Inns, as a prospective note buyer and future owner .* in the firm's metros in general/);
  assert.match(ask, /how the brand handles a lender's assignee/);
  assert.match(ask, /Ask Dana Invented of Example Inns \(former colleague\)/);
  assert.match(c.never.join('\n'), /Never name a hotel, a borrower, a bank or a loan to the brand/);
  assert.match(c.never.join('\n'), /never to a hotel's owner or operator/);
  assert.equal(c.drafted, false);
  assert.match(c.cite.join('\n'), /SBA 504 census as of 2026-09-30: 3 hotels, \$6,200,000 .*For your own context only/s);
  assert.ok(!ask.match(/Acme Community Bank|Quillon/), 'the lines for the brand name no bank');
  const c2 = chooseRoute({ dir, id: ID, routeId: bare.id, by: BY, rules, now: NOW, env: {} }).checklist;
  assert.match(c2.ask.join('\n'), /No one in the firm's network is at this brand yet/);
  const md = readRoutes({ dir, id: ID }).markdown;
  assert.match(md, /\*\*Brand\*\*: Sample Suites · observed · id `r-/);
  assert.match(md, /Evidence: SBA 504 census as of 2026-09-30 \(2 hotels, \$3,000,000 of first mortgages as approved\)/);
  assert.match(md, /Brand routes \(the bank's SBA 504 file, as of 2026-09-30\)/);
  assert.match(md, /## Chosen route\n\n### Brand/);
});

test('a very long franchise name is shortened in the written routes and kept whole under it', () => {
  const dir = withBank({ network: false });
  const md = renderRoutes(buildRoutes({ dir, id: ID, rules, now: NOW, env: {} }));
  const name = long('Invented Lodge');
  assert.ok(name.length > 60);
  assert.ok(md.includes(`Franchise name as the SBA's file gives it: "${name}"`) || md.includes(`"${name}"`), 'the whole name is there');
  const head = md.split('\n').find((l) => l.includes('**Brand**') && l.includes('Invented Lodge'));
  assert.ok(head.length < 260);
});

test('removing a network entry drops the brand routes that used it, as for any route', () => {
  const dir = withBank({ network: false });
  addFirm({ dir, name: 'Example Inns', kind: 'other', knownBy: BY, by: BY, now: NOW });
  const rec = buildRoutes({ dir, id: ID, rules, now: NOW, env: {} });
  assert.equal(brandRoutes(rec).filter((r) => r.bridge).length, 1);
  const id = brandRoutes(rec).find((r) => r.bridge).bridge.id;
  removeNetworkEntry({ dir, id, by: BY, now: NOW });
  assert.deepEqual(brandRoutes(readRoutes({ dir, id: ID }).record).map((r) => r.bridge?.id ?? null), [null, null], 'the bridged route went; a build lists the brand again with no one at it');
  assert.ok(brandRoutes(buildRoutes({ dir, id: ID, rules, now: NOW, env: {} })).every((r) => !r.bridge));
});

// ---- what the routes action loads ----------------------------------------------------------------------------------------------------------
test('the routes action loads exactly one SBA 504 document: its own bank\'s file, and only for an FDIC certificate', () => {
  const sba = (list) => list.filter((p) => /sba504/.test(p));
  assert.deepEqual(sba(routesLoads(ID, KEY)), ['sba504/banks/fdic-99999.json']);
  assert.deepEqual(sba(routesLoads(ID)), []);
  assert.deepEqual(sba(routesLoads(ID, 'not-a-key')), []);
  assert.deepEqual(sba(routesLoads(ID, 'fdic:12/../x')), []);
  assert.equal(bankFileRel('fdic:123'), 'sba504/banks/fdic-123.json');
  assert.deepEqual(sba(LOADS.routes), [], 'the static list names no sba504/ path, so no folder is loaded');
  assert.deepEqual(routesLoads(ID, KEY).filter((p) => /^(base|loans|review|state|searches)/.test(p.replace('sba504/', ''))), []);
});

test('parity: a build in a unit of work loaded with only routesLoads reads the bank file and stores the same thing as on a folder; the bank file is not rewritten', async () => {
  const scrub = (v) => JSON.parse(JSON.stringify(v).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<ts>'));
  const a = withBank({ network: true }), b = withBank({ network: true });
  const ra = buildRoutes({ dir: a, id: ID, rules, now: NOW, env: {} });
  const prefixes = routesLoads(ID, KEY);
  const snap = snapshotFromDir(b, prefixes);
  assert.ok(snap.docs['sba504/banks/fdic-99999.json']);
  assert.ok(!Object.keys(snap.docs).some((p) => p.startsWith('sba504/') && p !== 'sba504/banks/fdic-99999.json'));
  const { result, plan } = await withUnitOfWork({ load: async () => snap, flush: async (p) => applyPlanToDir(p, b) }, prefixes, async (root) => {
    for (const p of ['sba504/loans.json', 'sba504/base/19740.json', 'sba504/review.json', 'sba504/state.json', 'sba504/banks/fdic-1.json']) assert.throws(() => readJson(join(root, p)), /was not loaded/, p);
    return buildRoutes({ dir: root, id: ID, rules, now: NOW, env: {} });
  });
  assert.deepEqual(scrub(result), scrub(ra));
  assert.ok(!plan.docs.some((d) => d.path.startsWith('sba504/')), 'nothing in sba504/ is written');
});

// ---- the roll-up across banks -------------------------------------------------------------------------------------------------------------
test('the roll-up: each whole franchise string once, with hotels, dollars, matched banks and its confirmed family; placeholders cover nothing', () => {
  const loans = [
    { franchise: { name: 'Example Inns' }, firstMortgageDollars: 100, bank: 'fdic:1' }, { franchise: { name: 'Example Inns' }, firstMortgageDollars: 100, bank: 'fdic:1' },
    { franchise: { name: 'example inns' }, firstMortgageDollars: 100, bank: 'fdic:2' }, { franchise: { name: 'Sample Suites' }, firstMortgageDollars: 900, bank: 'fdic:2' },
    { franchise: { name: long('Invented Lodge') }, firstMortgageDollars: 5, bank: null }, { franchise: { name: null }, firstMortgageDollars: 40, bank: 'fdic:3' },
  ];
  const brands = parseBrands(file(fam({ franchiseNames: ['Example Inns'] })));
  const t = brandRollup(loans, brands);
  assert.deepEqual(t.rows.map((r) => [r.name, r.projects, r.firstMortgageDollars, r.banks, r.family?.id ?? null]), [['Example Inns', 3, 300, 2, 'example-family'], ['Sample Suites', 1, 900, 1, null], [long('Invented Lodge'), 1, 5, 0, null]]);
  assert.deepEqual([t.distinct, t.uncovered, t.withFranchise, t.noFranchise, t.banks, t.banksWithBrand], [3, 2, 5, { projects: 1, firstMortgageDollars: 40 }, 3, 2]);
  assert.deepEqual(t.families.map((f) => [f.id, f.names, f.projects, f.banks]), [['example-family', 1, 3, 2]]);
  assert.equal(brandRollup(loans, rules.brands).uncovered, 3, 'the shipped placeholders cover nothing');
});

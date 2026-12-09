// Third review of the brand route (docs/sba-504.md section 11): a count of very few hotels is one loan and says so, a contact who declined is not "no one",
// a suppressed parent holds a route, the brand file's checks, and a broken brands.json that stops only what uses it. Every name is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, applyPlanToDir } from '../src/uow.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { rules, ID, KEY, NOW, BY, world } from './routes-kit.mjs';
import { addPerson } from '../src/network.mjs';
import { loadRules } from '../src/rules.mjs';
import { buildRoutes, chooseRoute, readRoutes, renderRoutes, validateRoutesRules } from '../src/routes.mjs';
import { validateBrands, parseBrands, loadBrandsSafe, needBrands, brandUnits, franchiseKey, isPlaceholder } from '../src/brands.mjs';
import { nameKey } from '../src/sba504.mjs';

const REPO = new URL('..', import.meta.url).pathname;
const fam = (o = {}) => ({ _note: 'Invented.', id: 'example-family', name: 'Example Inns brands', parent: 'Example Hospitality Holdings', franchiseNames: ['Example Inns', 'Sample Suites'], sourceUrl: 'https://holdings.example.org/brands', checkedOn: '2026-11-01', note: 'An invented family.', ...o });
const file = (...families) => ({ _note: 'Invented.', families });
const CENSUS = [{ name: 'Example Inns', projects: 3, firstMortgageDollars: 6200000 }, { name: 'Sample Suites', projects: 2, firstMortgageDollars: 3000000 }, { name: 'Invented Lodge', projects: 1, firstMortgageDollars: 2500000 }];
const bankFile = (byFranchise) => ({ key: KEY, asOf: '2026-09-30', contextOnly: true, counts: { projects: 9 }, brands: { byFranchise, noFranchise: { projects: 1, firstMortgageDollars: 900000 } } });
const withBank = (o = {}) => { const dir = world({ network: false, ...o }); put(dir, 'sba504/banks/fdic-99999.json', bankFile(CENSUS)); return dir; };
const brandRoutes = (rec) => rec.routes.filter((r) => r.type === 'brand');
const R2 = (brands) => ({ ...rules, brands: parseBrands(brands) });

// ---- 2. a brand route can point at one loan, and says so ----------------------------------------------------------------------------------------
test('F2: a unit of fewer hotels than the rule file\'s threshold carries a flag, and the reasoning, the checklist and the written routes say it is one loan for principals only', () => {
  assert.equal(rules.routes.brandCensus.fewHotelsBelow, 3);
  assert.deepEqual(validateRoutesRules(rules.routes), []);
  for (const bad of [0, 2.5, '3', undefined]) { const r = structuredClone(rules.routes); r.brandCensus.fewHotelsBelow = bad; assert.match(validateRoutesRules(r).join(), /brandCensus.fewHotelsBelow/); }
  const dir = withBank();
  const rec = buildRoutes({ dir, id: ID, rules, now: NOW, env: {} });
  const by = Object.fromEntries(brandRoutes(rec).map((r) => [r.target.name, r]));
  assert.equal(by['Example Inns'].evidence.census[0].fewHotels, undefined, 'three hotels is not below the threshold');
  assert.equal(by['Sample Suites'].evidence.census[0].fewHotels, true);
  assert.equal(by['Invented Lodge'].evidence.census[0].fewHotels, true);
  assert.doesNotMatch(by['Example Inns'].reasoning, /loan-level/);
  assert.match(by['Invented Lodge'].reasoning, /This count describes a single loan: it is loan-level detail, for principals only, and must never be mentioned to the brand or to anyone outside the firm\./);
  assert.match(by['Sample Suites'].reasoning, /describes only 2 loans/);
  const md = readRoutes({ dir, id: ID }).markdown;
  assert.match(md, /\*\*Single-loan detail:\*\* This count describes a single loan/);
  const { checklist: c } = chooseRoute({ dir, id: ID, routeId: by['Invented Lodge'].id, by: BY, rules, now: NOW, env: {} });
  assert.match(c.cite.join('\n'), /1 hotel.*This count describes a single loan.*never be mentioned to the brand/s);
  assert.match(c.never.join('\n'), /single loan.*Never say the count to the brand/s);
  const strict = { ...rules, routes: { ...rules.routes, brandCensus: { ...rules.routes.brandCensus, fewHotelsBelow: 1 } } };
  assert.ok(brandRoutes(buildRoutes({ dir, id: ID, rules: strict, now: NOW, env: {} })).every((r) => !r.evidence.census[0].fewHotels), 'the threshold is the rule file\'s');
});

// ---- 3. a person who declined is not "no one" ---------------------------------------------------------------------------------------------------
test('F3: a network person at the brand who declined introductions makes an unbridged route that says so, names no one, and tells principals not to ask again', () => {
  const dir = withBank();
  addPerson({ dir, name: 'Lee Sample', organization: 'Sample Suites', relationship: 'old friend', knownBy: BY, introConsent: 'no', by: BY, now: NOW });
  const rec = buildRoutes({ dir, id: ID, rules, now: NOW, env: {} });
  const by = Object.fromEntries(brandRoutes(rec).map((r) => [r.target.name, r]));
  assert.equal(by['Sample Suites'].bridge, null);
  assert.equal(by['Sample Suites'].bridgeDeclined, true);
  assert.equal(by['Example Inns'].bridgeDeclined, undefined);
  assert.match(by['Sample Suites'].reasoning, /Someone the firm knows at this brand has declined to make introductions: do not ask them again\.$/);
  assert.doesNotMatch(by['Sample Suites'].reasoning, /No one in the firm's network/);
  assert.match(by['Example Inns'].reasoning, /No one in the firm's network is at this brand yet\.$/);
  assert.equal(rec.leftOut.declined, 1, 'counted as for the other route types');
  const { checklist: c } = chooseRoute({ dir, id: ID, routeId: by['Sample Suites'].id, by: BY, rules, now: NOW, env: {} });
  const ask = c.ask.join('\n');
  assert.match(ask, /has declined to make introductions: do not ask them again/);
  assert.doesNotMatch(ask, /No one in the firm's network is at this brand yet/);
  const everything = JSON.stringify(rec.routes.filter((r) => r.type === 'brand')) + readRoutes({ dir, id: ID }).markdown + JSON.stringify(c);
  assert.doesNotMatch(everything, /Lee Sample/, 'the person who declined is not named');
  // A second person at the brand who agreed makes a bridged route; nothing is flagged then.
  addPerson({ dir, name: 'Dana Invented', organization: 'Sample Suites', relationship: 'former colleague', knownBy: BY, introConsent: 'yes', by: BY, now: NOW });
  const again = brandRoutes(buildRoutes({ dir, id: ID, rules, now: NOW, env: {} })).find((r) => r.target.name === 'Sample Suites');
  assert.equal(again.bridge.name, 'Dana Invented');
  assert.equal(again.bridgeDeclined, undefined);
});

// ---- 4. a suppressed parent holds a brand route -------------------------------------------------------------------------------------------------
test('F4: suppressing the brand\'s parent company holds its route, as suppressing the brand or the bridge does', () => {
  const brands = R2(file(fam()));
  const dir = withBank({ suppression: [{ type: 'institution', value: 'Example Hospitality Holdings' }] });
  const rec = buildRoutes({ dir, id: ID, rules: brands, now: NOW, env: {} });
  assert.ok(rec.held.some((r) => r.type === 'brand' && r.target.parent === 'Example Hospitality Holdings' && r.heldBecause === 'SUPPRESSED_PARTY'));
  assert.ok(brandRoutes(rec).every((r) => r.target.parent !== 'Example Hospitality Holdings'));
  const free = withBank();
  assert.ok(brandRoutes(buildRoutes({ dir: free, id: ID, rules: brands, now: NOW, env: {} })).some((r) => r.target.parent === 'Example Hospitality Holdings'));
});

// ---- 5. brands.json -------------------------------------------------------------------------------------------------------------------------------
test('F5a: a family is confirmed only with no confirm marker in any form, a sound public page, a real day not in the future, and a name; anything else is a placeholder, not an error', () => {
  const now = new Date('2026-12-09T12:00:00Z');
  assert.equal(isPlaceholder(fam(), now), false);
  for (const note of ['PLACEHOLDER [CONFIRM]', 'check this [confirm]', 'The parent (confirm with a principal)', 'TODO: the parent', 'to be confirmed', 'Unconfirmed parent', 'not yet confirmed', '{CONFIRM}', 'TBD']) assert.equal(isPlaceholder(fam({ note }), now), true, note);
  assert.equal(isPlaceholder(fam({ note: 'Parent confirmed on its public page.' }), now), false, 'a plain statement that it was confirmed is not a marker');
  assert.equal(isPlaceholder(fam({ sourceUrl: null }), now), true);
  assert.equal(isPlaceholder(fam({ sourceUrl: 'https://holdings.example.org/login' }), now), true);
  assert.equal(isPlaceholder(fam({ checkedOn: null }), now), true);
  assert.equal(isPlaceholder(fam({ checkedOn: '2026-12-10' }), now), true, 'a day in the future');
  assert.equal(isPlaceholder(fam({ checkedOn: '2026-12-09' }), now), false);
  assert.equal(isPlaceholder(fam({ franchiseNames: [] }), now), true);
  assert.equal(isPlaceholder(fam({ franchiseNames: ['!!!'] }), now), true, 'a name with no letter or digit counts for nothing');
  // On load: placeholders raise no error and cover nothing.
  const b = parseBrands(file(fam({ checkedOn: '2999-01-01' }), fam({ id: 'second', name: 'Second', franchiseNames: ['Quillon Lodge'], note: 'TODO' })));
  assert.deepEqual(b.families.map((f) => f.confirmed), [false, false]);
  assert.deepEqual(brandUnits([{ name: 'Example Inns', projects: 1, firstMortgageDollars: 1 }], b).map((u) => u.family), [null]);
});

test('F5b: a broken brands.json does not break loadRules or unrelated commands; the commands that use brands stop with one plain sentence', () => {
  const root = mkdtempSync(join(tmpdir(), 'brands-root-'));
  for (const f of ['config.json', 'contacts.json', 'models.json', 'claims.json', 'terminology.json', 'playbooks.json', 'metros.json', 'buybox.json', 'scoring.json', 'triage.json', 'routes.json', 'brands.json']) cpSync(join(REPO, f), join(root, f));
  cpSync(join(REPO, 'site-snapshot'), join(root, 'site-snapshot'), { recursive: true });
  assert.equal(loadRules(root).brands.error, null);
  const doc = JSON.parse(readFileSync(join(root, 'brands.json'), 'utf8'));
  doc.families[0].contact = 'Pat Example';
  writeFileSync(join(root, 'brands.json'), JSON.stringify(doc));
  const r = loadRules(root);
  assert.ok(r.config && r.routes && r.metros, 'every other rule file still loads');
  assert.deepEqual(r.brands.families, []);
  assert.match(r.brands.error, /^brands\.json cannot be used.*unknown field "contact"/s);
  assert.throws(() => needBrands(r.brands), /brands\.json cannot be used/);
  writeFileSync(join(root, 'brands.json'), '{ not json');
  assert.match(loadRules(root).brands.error, /^brands\.json cannot be used/);
  // The routes build stops with the sentence; a deletion request's rebuild (brandsStrict: false) never waits on it.
  const dir = withBank();
  assert.throws(() => buildRoutes({ dir, id: ID, rules: r, now: NOW, env: {} }), /brands\.json cannot be used/);
  const rec = buildRoutes({ dir, id: ID, rules: r, now: NOW, env: {}, brandsStrict: false });
  assert.deepEqual(brandRoutes(rec).map((x) => x.target.family), [null, null, null], 'rebuilt with no family confirmed');
  assert.equal(loadBrandsSafe(REPO).error, null);
});

test('F5c: a franchise name may hold the characters real strings carry; control characters, angle brackets, a web address, an email address and a phone number are still refused', () => {
  const ok = (n) => assert.deepEqual(validateBrands(file(fam({ franchiseNames: [n] }))), [], n);
  const no = (n, re) => assert.match(validateBrands(file(fam({ franchiseNames: [n] }))).join(' | '), re ?? /is not a name/, JSON.stringify(n));
  for (const n of ['Joe’s Example Inn', 'Example – Suites', 'Example Inn®', 'Example Suites™', 'Café Example Inn', 'Hotel @ The Lake', 'Stay@Home Inn', 'Example Inn (Plus) / Sample, Ltd. #2 100% *']) ok(n);
  no('Bad<Name', /angle brackets/); no('Bad>Name'); no('Bad\u0007Name'); no('Bad\tName'); no('Bad​Name'); no('Bad\nName');
  no('see http://example.org', /web address/); no('www.example.org inn', /web address/); no('mail pat@example.org', /email address/); no('Inn 555-010-0199', /phone number/);
  no(' ', /is not a name/);
});

test('F5d: accented letters fold to their base letter in the family\'s names and the SBA\'s strings alike, so a name can be matched', () => {
  assert.equal(franchiseKey('Café Example Inn'), 'CAFEEXAMPLEINN');
  assert.equal(franchiseKey('CAFE EXAMPLE INN'), franchiseKey('Café Example Inn'));
  assert.equal(franchiseKey('Café Example Inn'), 'CAFEEXAMPLEINN', 'a combining accent folds too');
  assert.equal(nameKey('Café Example Inn'), franchiseKey('Café Example Inn'), 'the SBA 504 brand filter reads it the same way');
  const b = parseBrands(file(fam({ franchiseNames: ['Café Example Inn'] })));
  assert.equal(brandUnits([{ name: 'CAFE EXAMPLE INN', projects: 1, firstMortgageDollars: 1 }], b)[0].family, 'example-family');
  assert.equal(brandUnits([{ name: 'Café Example Inn', projects: 1, firstMortgageDollars: 1 }], parseBrands(file(fam({ franchiseNames: ['CAFE EXAMPLE INN'] }))))[0].family, 'example-family');
});

// ---- 6. the deletion request ------------------------------------------------------------------------------------------------------------------
test('F6: a deletion request loads the bank files (it rebuilds every account\'s routes, and reads which accounts only after the accounts are loaded) but never loads or writes the SBA 504 loans, and never writes any sba504/ document', async () => {
  const dir = withBank({ network: true });
  buildRoutes({ dir, id: ID, rules, now: NOW, env: {} });
  assert.ok(LOADS.forget.includes('sba504/banks/'));
  assert.ok(LOADS.forget.includes('contactbook/'));
  assert.ok(!LOADS.forget.some((p) => p.startsWith('sba504/') && p !== 'sba504/banks/'), 'only the bank files, never the loans, the base, a search or the review list');
  put(dir, 'sba504/loans.json', { 'sba504:aa': { site: { street: '1 Quillon Way' } } });
  const before = readFileSync(join(dir, 'sba504', 'banks', 'fdic-99999.json'), 'utf8');
  let plan;
  const { result } = await withUnitOfWork({ load: async (prefixes) => snapshotFromDir(dir, prefixes), flush: async (p) => { plan = p; applyPlanToDir(p, dir); } }, LOADS.forget,
    (root) => { assert.throws(() => readJson(join(root, 'sba504', 'loans.json')), /was not loaded/); return forgetPerson({ dir: root, id: ID, by: BY, reason: 'Asked by email to be removed.', confirm: 'Acme Community Bank', now: NOW, rules }); });
  assert.ok(result.counts);
  assert.deepEqual(plan.docs.filter((d) => d.path.startsWith('sba504/')), [], 'no sba504/ document is written');
  assert.equal(readFileSync(join(dir, 'sba504', 'banks', 'fdic-99999.json'), 'utf8'), before);
  assert.ok(plan.docs.some((d) => d.path === 'routes/acme-bank.json'), 'the routes were rebuilt');
});

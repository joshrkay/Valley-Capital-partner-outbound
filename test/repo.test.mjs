// Checks on the committed files themselves: the claims match the site, the config is coherent, and no prospect data is tracked in git.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadRules } from '../src/rules.mjs';
import { REPO } from './kit.mjs';

const rules = loadRules();
const flat = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#39;|&apos;/g, ' ').replace(/\s+/g, ' ').toLowerCase();
const strip = (s) => s.replace(/[.\s]+$/, '').replace(/\s+/g, ' ').toLowerCase();

test('every approved claim is a sentence that appears word for word on the page it cites', () => {
  for (const c of rules.claims.filter((x) => x.approved)) {
    assert.ok(c.source, `${c.id} has no source`);
    const page = flat(readFileSync(join(REPO, 'site-snapshot', c.source), 'utf8'));
    assert.ok(page.includes(strip(c.text)), `Claim "${c.id}" no longer matches ${c.source}. The website changed (or the snapshot is stale): run npm run sync-site, then update the claim or re-approve it.\n  claim: ${c.text}`);
  }
});

test('claims that are not approved say so, have no source, and are never usable', () => {
  for (const c of rules.claims.filter((x) => !x.approved)) assert.equal(c.source, '', `${c.id} is unapproved but cites a source`);
  const ids = rules.claims.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate claim ids');
  for (const a of Object.values(rules.config.requiredClaims)) for (const list of Object.values(a)) for (const id of list) assert.ok(rules.claims.find((c) => c.id === id && c.approved), `required claim ${id} is not approved`);
});

test('every link target exists on the site', () => {
  for (const [aud, paths] of Object.entries(rules.config.linkTargets)) for (const p of paths) assert.ok(rules.pages.has(p), `${aud}: ${p} is not a page on the site`);
});

test('the sequence is coherent: steps count up from 1, every channel is allowed, none is banned', () => {
  const seq = rules.config.sequence;
  seq.forEach((s, i) => { assert.equal(s.step, i + 1); assert.ok(rules.config.channels.allowed.includes(s.channel)); assert.ok(!rules.config.channels.banned[s.channel]); });
  assert.equal(seq[0].afterDays, 0);
  for (const ch of rules.config.channels.allowed) assert.ok(rules.config.senderRequired[ch], `no sender requirements for ${ch}`);
  for (const banned of ['ai_voice', 'ringless_voicemail', 'sms']) assert.ok(rules.config.channels.banned[banned], `${banned} must stay banned`);
});

test('playbooks: unique question ids, known kinds, every type has a person question and a risk screen, and every account type has terminology', () => {
  const { types, kinds } = rules.playbooks;
  for (const [type, pb] of Object.entries(types)) {
    const ids = pb.questions.map((q) => q.id);
    assert.equal(new Set(ids).size, ids.length, `${type}: duplicate ids`);
    pb.questions.forEach((q) => { assert.ok(q.id.startsWith(`${type}.`), q.id); assert.ok(['government', 'regulator', 'company', 'press'].includes(q.standard)); assert.ok(q.where.length, q.id); });
    assert.ok(pb.questions.some((q) => q.required && /people|identity|record/.test(q.id)), `${type}: no required identity or people question`);
    assert.ok(type === 'bank' || rules.terminology.audiences[type], `${type}: no terminology entry`);
  }
  for (const k of ['asset', 'risk', 'person', 'regulatory']) assert.ok(kinds.includes(k));
});

test('every regular expression in the rule files compiles', () => {
  const t = rules.terminology;
  for (const p of [...t.banned, ...t.cliches, ...t.observational, ...t.brokerPhrases, ...t.bluntAsks, ...t.claimPhrases.map((c) => c.pattern), ...Object.values(t.audiences).flatMap((a) => a.avoid.map((x) => x.pattern)), ...rules.bankAvoid.map((x) => x.pattern)]) assert.doesNotThrow(() => new RegExp(p, 'i'), p);
});

test('every configured model has a price, so cost is always reported', () => {
  const m = rules.models;
  for (const k of ['research', 'structure', 'audit', 'draft']) assert.ok(m.prices[m[k].model], `${k}: no price for ${m[k].model}`);
});

// A tracked file that belongs in the data folder. `sources/` is anchored to the root because src/sources/ is code; the data folder's
// sources/ would sit at the root of a misplaced data dir. The data-folder names are checked for data formats only: web/app/accounts/page.jsx
// is a route, not an account. contacts/ holds the known list and vendor tests (PRD E7-S2); contacts.json at the root is a rule file.
// network/ and routes/ (PRD E22) hold the firm's own relationships and the routes built from them: web/app/network/page.jsx is a page, not
// the network. backtest/ (PRD E17) holds the point-in-time panel, the labels and the reports, which name banks: src/backtest/ is code.
const dataFormat = (f) => /(\.(json|jsonl|md|txt)|\/[^/.]+)$/.test(f);
const isDataFile = (f) => /(^|\/)(suppression\.json|touches\.jsonl|audit\.jsonl|senders\.json|runs\.jsonl|changes\.jsonl|KILL|\.env)$/.test(f)
  || (dataFormat(f) && /(^|\/)(accounts|research|briefs|drafts|facts|data|candidates|pilot|paper|triage|sales|contacts|network|routes|backtest|intermediaries|market|loans|contactbook|people|detective|conversations|dataroom|panel|signals|improve|agent-briefs)\//.test(f))
  || /^sources\//.test(f);

test('DATA RULE: the data-folder names cover the firm\'s network and the routes, and leave code and rule files alone', () => {
  for (const f of ['network/network.json', 'routes/acme-bank.json', 'routes/acme-bank.md', 'backup/network/network.json', 'web/routes/x.json', 'network/people'])
    assert.equal(isDataFile(f), true, `${f} is a data file`);
  for (const f of ['routes.json', 'src/routes.mjs', 'src/network.mjs', 'web/app/network/page.jsx', 'web/app/network/actions.js', 'web/app/accounts/[id]/routes.jsx', 'test/routes.test.mjs'])
    assert.equal(isDataFile(f), false, `${f} is code or a rule file`);
});

test('DATA RULE: the backtest (PRD E17) is a data folder: its panel, labels and reports name banks, and are never tracked', () => {
  for (const f of ['backtest/labels.json', 'backtest/panel/state.json', 'backtest/panel/financials/12345.json', 'backtest/panel/sod/2025.json', 'backtest/report-0123456789abcdef.json', 'backtest/report-0123456789abcdef.md', 'backtest/runs.jsonl', 'backtest/holdout.jsonl', 'data/backtest/labels.json'])
    assert.equal(isDataFile(f), true, `${f} is a data file`);
  for (const f of ['src/backtest/panel.mjs', 'src/backtest/run.mjs', 'test/backtest-run.test.mjs', 'test/backtest-kit.mjs', 'docs/prd-next-five.md'])
    assert.equal(isDataFile(f), false, `${f} is code or a rule file`);
});

test('DATA RULE: county loan documents (loans/) name borrowers and lenders, so they are a data folder and never tracked', () => {
  for (const f of ['loans/docs/example-county.json', 'loans/banks/fdic-9001.json', 'loans/review.json', 'loans/events.json', 'loans/state.json', 'data/loans/docs/x.json'])
    assert.equal(isDataFile(f), true, `${f} is a data file`);
  for (const f of ['src/loans.mjs', 'src/lenders.mjs', 'src/counties.mjs', 'src/sources/notices.mjs', 'src/sources/counties/example.mjs', 'test/loans.test.mjs', 'test/county-notices-fake.mjs', 'web/lib/loans-view.mjs', 'web/app/candidates/[key]/loans.jsx', 'docs/county-loans.md'])
    assert.equal(isDataFile(f), false, `${f} is code or a rule file`);
  assert.match(readFileSync(join(REPO, '.gitignore'), 'utf8'), /^\/loans\/$/m, '.gitignore backstops a loans/ folder at the root');
});

test('DATA RULE: the rule knows every data folder, contacts/ included, and leaves code and rule files alone', () => {
  for (const f of ['contacts/known.json', 'contacts/vendors.json', 'contacts/vendor-tests/contact-co-2026-11-14.md', 'x/contacts/known.json', 'accounts/acme.json', 'pilot/acme.truth.json', 'suppression.json', 'sources/fdic/state.json'])
    assert.equal(isDataFile(f), true, f);
  for (const f of ['contacts.json', 'web/app/accounts/[id]/contact.jsx', 'web/app/accounts/page.jsx', 'src/sources/fdic.mjs', 'src/forget.mjs', 'test/forget.test.mjs'])
    assert.equal(isDataFile(f), false, f);
});

test('DATA RULE: the people directory (people/) names people at banks, so it is a data folder and never tracked; people.json and the code are not', () => {
  for (const f of ['people/fdic-99999.json', 'data/people/fdic-1.json']) assert.equal(isDataFile(f), true, `${f} is a data file`);
  for (const f of ['people.json', 'src/people.mjs', 'test/people.test.mjs', 'docs/people-directory.md', 'web/lib/people-view.mjs', 'web/app/candidates/[key]/people.jsx']) assert.equal(isDataFile(f), false, `${f} is code or a rule file`);
  assert.match(readFileSync(join(REPO, '.gitignore'), 'utf8'), /^\/people\/$/m, '.gitignore backstops a people/ folder at the root');
});

test('DATA RULE: no prospect data file is tracked in git in this repository', () => {
  let files;
  try { files = execFileSync('git', ['ls-files'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean); } catch { return; }   // no git: skip
  const bad = files.filter(isDataFile);
  // Database dumps and spreadsheet exports are how prospect data most often leaks. Invented test fixtures may use them under test/fixtures/.
  // Schema SQL is allowed in supabase/migrations/ and test/sql/; a seed file, or SQL anywhere else, is not.
  const schemaSql = (f) => /^supabase\/migrations\/[^/]+\.sql$/.test(f) || /^test\/sql\/[^/]+\.sql$/.test(f);
  bad.push(...files.filter((f) => /\.(sql|csv|tsv|xlsx|dump)$/i.test(f) && !f.startsWith('test/fixtures/') && !schemaSql(f)));
  bad.push(...files.filter((f) => /(^|\/)seed[^/]*\.sql$/i.test(f)));
  // Migrations hold structure only: no email address (a principal's or a prospect's) may appear in them.
  for (const f of files.filter((x) => x.startsWith('supabase/'))) if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(readFileSync(join(REPO, f), 'utf8'))) bad.push(`${f} (contains an email address)`);
  assert.deepEqual(bad, [], 'prospect data must never be committed; it lives in OUTBOUND_DATA_DIR outside the repo');
});

test('DATA RULE: call briefs, call notes, outcomes and reports (PRD E15) are never tracked in git', () => {
  let files;
  try { files = execFileSync('git', ['ls-files'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean); } catch { return; }
  // calls/ and reports/ are data folders at any depth, except as names of code (web routes or src modules ending in .mjs/.jsx/.js).
  const bad = files.filter((f) => /(^|\/)outcomes\.jsonl$/.test(f)
    || (/(^|\/)(calls|reports)\//.test(f) && /\.(json|jsonl|md|txt)$/.test(f))
    || /(^|\/)\d{4}-\d{2}-\d{2}-(prep|notes|followup)\.(json|md)$/.test(f));
  assert.deepEqual(bad, [], 'call notes, briefs and outcomes are prospect data: they live in OUTBOUND_DATA_DIR and the database only');
});

test('preferred terms exist for the audiences that have researched vocabulary, and match the terminology guide', () => {
  assert.ok(rules.terminology.prefer.bank.includes('loan sale'));
  assert.ok(rules.terminology.prefer.servicer.includes('note sale'));
  const guide = readFileSync(join(REPO, 'site-snapshot', 'docs/terminology.md'), 'utf8').toLowerCase();
  for (const w of rules.terminology.prefer.bank) assert.ok(guide.includes(w.toLowerCase()), `"${w}" is not in the website's docs/terminology.md (snapshot)`);
});

test('DATA RULE: intermediaries/ (next-five E19) is a data folder: its registry, records and registrations are never tracked', () => {
  for (const f of ['intermediaries/registry.json', 'intermediaries/manual.json', 'intermediaries/registrations.json', 'data/intermediaries/registry.json'])
    assert.equal(isDataFile(f), true, `${f} is a data file`);
  for (const f of ['src/intermediaries.mjs', 'test/intermediaries.test.mjs', 'web/app/intermediaries/page.jsx', 'web/app/intermediaries/actions.js'])
    assert.equal(isDataFile(f), false, `${f} is code`);
});

test('DATA RULE: market/ (next-five E20) is a data folder, never tracked', () => {
  for (const f of ['market/2026-06-30.json', 'market/2026-06-30.md']) assert.equal(isDataFile(f), true, `${f} is a data file`);
  for (const f of ['src/market.mjs', 'test/market.test.mjs', 'web/app/market/page.jsx']) assert.equal(isDataFile(f), false, `${f} is code`);
});

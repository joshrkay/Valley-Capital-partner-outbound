// A data folder for the people directory tests (docs/people-directory.md): one bank with an account, a brief that names people, a disclosure
// sweep, a confirmed filer and a bank list. Invented names only. Nothing here reaches a network or a model.
import { makeDir, put, account } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { loadPeopleRules } from '../src/people.mjs';

export const KEY = 'fdic:99999';
export const OTHER = 'fdic:11111';
export const NOW = new Date('2026-12-09T12:00:00Z');
export const BANK = 'Acme Community Bank';
// The shipped rules, with the press and event hosts a principal would list (they ship empty): the invented hosts the fixtures use.
export const rules = () => ({ ...loadRules(), people: { ...loadPeopleRules(), pressHosts: ['news.test'], eventHosts: ['events.test'] } });

export const finding = (id, over = {}) => ({
  id, question_id: 'bank.people', kind: 'person', claim: 'A person holds a role.', quote: '', source_url: '', source_title: 'Page', publisher: 'Acme Community Bank', published: '2026-10-01',
  evidence_tier: 'company', status: 'verified', corroborations: 1, entities: [], ...over,
});
export const person = (name, role, affiliation = BANK) => ({ type: 'person', name, affiliation, role });

export const FINDINGS = () => [
  finding('F1', { source_url: 'https://acmebank.test/leadership', quote: 'Jordan Sample, Chief Credit Officer, Acme Community Bank, leads credit administration.', entities: [person('Jordan Sample', 'Chief Credit Officer')] }),
  finding('F2', { source_url: 'https://news.test/acme-names-credit-chief', quote: 'Acme Community Bank named Jordan Sample its Chief Credit Officer.', published: '2026-11-02', evidence_tier: 'press', status: 'verified_pool', entities: [person('Jordan Sample', 'chief credit officer')] }),
  finding('F3', { source_url: 'https://news.test/special-assets', quote: 'Sam Example heads special assets at Acme Community Bank.', published: '2026-09-15', evidence_tier: 'press', entities: [person('Sam Example', 'Head of Special Assets')] }),
  finding('F4', { source_url: 'https://acmebank.test/about/team', quote: 'Pat Example, Vice President, Acme Community Bank', entities: [person('Pat Example', 'Vice President')] }),
  finding('F5', { source_url: 'https://www.linkedin.com/in/sam-example', quote: 'Sam Example, Head of Special Assets at Acme Community Bank', evidence_tier: 'other', entities: [person('Sam Example', 'Head of Special Assets')] }),
  finding('F6', { source_url: 'https://acmebank.test/news/unchecked', quote: 'Taylor Placeholder, Chief Lending Officer, Acme Community Bank', status: 'unchecked', entities: [person('Taylor Placeholder', 'Chief Lending Officer')] }),
  finding('F7', { question_id: 'bank.board', source_url: 'https://acmebank.test/board', quote: 'Morgan Director sits on the board of Acme Community Bank', entities: [person('Morgan Director', 'Director')] }),
  finding('F8', { source_url: 'https://news.test/zeta', quote: 'Riley Elsewhere, Chief Credit Officer of Zeta Bank, said', evidence_tier: 'press', entities: [person('Riley Elsewhere', 'Chief Credit Officer', 'Zeta Bank')] }),
  finding('F9', { question_id: 'bank.memberships', source_url: 'https://events.test/speakers', quote: 'Robin Lee, Chief Executive Officer, Acme Community Bank, speaks at 10:00.', evidence_tier: 'other', entities: [person('Robin Lee', 'Chief Executive Officer')] }),
];

export const SWEEP_FACTS = () => [
  { id: 'F1', topic: 'person', scope: 'category', statement: 'The chief credit officer is named.', sourceUrl: 'https://www.acmebank.test/team/jordan', sourceDate: '2026-09', quote: 'Jordan Sample, Chief Credit Officer', personName: 'Jordan Sample', personTitle: 'Chief Credit Officer', host: 'acmebank.test', primary: true, sourceMatch: 'own_site', quoteCheck: 'verified' },
  { id: 'F2', topic: 'person', scope: 'category', statement: 'The head of special assets is named.', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/proxy.htm', sourceDate: '2026-04-01', quote: 'Sam Example, Head of Special Assets', personName: 'Sam Example', personTitle: 'Head of Special Assets', host: 'sec.gov', primary: true, sourceMatch: 'filer', quoteCheck: 'verified' },
  { id: 'F3', topic: 'person', scope: 'category', statement: 'Someone', sourceUrl: 'https://acmebank.test/people/unverified', sourceDate: '2026-04-01', quote: 'Quinn Unchecked, President', personName: 'Quinn Unchecked', personTitle: 'President', host: 'acmebank.test', primary: true, sourceMatch: 'own_site', quoteCheck: 'unchecked' },
  { id: 'F4', topic: 'sale', scope: 'loan', statement: 'A sale.', sourceUrl: 'https://acmebank.test/sale', sourceDate: '2026-04-01', quote: 'a sale of a loan', host: 'acmebank.test', primary: true, sourceMatch: 'own_site', quoteCheck: 'verified' },
];

export function world({ sweep = true, research = true, extraFindings = [] } = {}) {
  const dir = makeDir();
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'sources/fdic/institutions.json', { 99999: { CERT: '99999', NAME: BANK, WEBADDR: 'www.acmebank.test', status: 'active' }, 11111: { CERT: '11111', NAME: 'Sample Bank', WEBADDR: 'samplebank.test', status: 'active' } });
  put(dir, 'sources/edgar/filers.json', { [KEY]: { ciks: { '0001234567': { status: 'confirmed', filer: 'Acme Bancorp' } } } });
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: KEY }));
  put(dir, 'accounts/other-bank.json', account({ id: 'other-bank', name: 'Sample Bank', aliases: [], institutionKey: OTHER, domains: [{ domain: 'samplebank.test' }], person: { name: 'Jordan Sample', title: 'President', email: 'jordan@samplebank.test' } }));
  if (research) {
    put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', findings: [...FINDINGS(), ...extraFindings], dropped: [], run: {} });
    put(dir, 'research/other-bank.json', { account: 'other-bank', date: '2026-11-21', mode: 'person', findings: [finding('F1', { source_url: 'https://samplebank.test/team', quote: 'Jordan Sample, President, Sample Bank', entities: [person('Jordan Sample', 'President', 'Sample Bank')] })], dropped: [], run: {} });
  }
  if (sweep) put(dir, 'sweeps/fdic-99999.json', { key: KEY, cert: '99999', name: BANK, date: '2026-12-01', status: 'ok', facts: SWEEP_FACTS(), verdicts: {}, basis: {}, checks: {}, history: [] });
  return dir;
}

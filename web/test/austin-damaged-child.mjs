// Run by web/test/deals-austin.test.mjs in a child process whose ENGINE_ROOT is a COPY of the engine with a damaged austin.json: it loads an Austin deal's page, a Denver deal's page and a
// Texas deal outside the Austin counties, with nothing stubbed, and prints what came back as one JSON line. Invented data only; the fake database is in memory.
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { restReader } from '../lib/rest.mjs';
import * as ops from '../lib/deals-ops.mjs';

const { platformClient } = await import(pathToFileURL(join(process.env.ENGINE_ROOT, 'src/platform/client.mjs')).href);
const getter = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);
const fake = fakePostgrest();
const opts = { url: 'https://example-project.supabase.test', key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl };
const client = platformClient(opts), rest = restReader(opts);
const out = {};
for (const [name, county, metro] of [['austin', '48453', '12420'], ['denver', '08031', '19740'], ['bastrop', '48021', '12420']]) {
  const { id } = await ops.createDeal(client, { get: getter({ type: 'multifamily', metro }), by: 'Pat Example' });
  const seen = fake.docs.get(`deals/${id}.json`).body.updatedAt;
  await ops.saveDealInputs(client, { id, get: getter({ id, seen, form: 'deal', type: 'multifamily', metro, street: '4417 E Quillon Way', 'v:property.county': county, 's:property.county': 'public_record', 'd:property.county': '2026-11-01' }), by: 'Pat Example' });
  try {
    const p = await ops.dealPage(client, id, { now: new Date('2026-12-13T12:00:00Z'), rest });
    out[name] = { page: 'renders', austin: p.austin };
  } catch (e) { out[name] = { page: 'throws', message: String(e?.message ?? e) }; }
}
process.stdout.write(`${JSON.stringify(out)}\n`);

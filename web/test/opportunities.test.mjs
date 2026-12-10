import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { opportunitiesData } from '../lib/opportunities-pages.mjs';

test('a denied principal cannot read the opportunities', async () => {
  const ctx = { denied: true, email: 'denied@example.test', client: { unitOfWork() { assert.fail('denied read'); } } };
  assert.equal((await opportunitiesData(ctx)).kind, 'denied');
});
test('the principal dashboard reads the same synthetic opportunity as the engine, without a write', async () => {
  const fake = fakePostgrest({ principals: ['pat@example.test'] });
  const client = platformClient({ url: 'https://example-project.supabase.test', key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl });
  const path = 'sources/edgar/loans.json', key = 'cmbs:1111111:3';
  fake.docs.set(path, { path, kind: 'json', body: { [key]: {
    key, cik:'1111111', assetNumber:'3', assetLevel: true, period:'2026-10-31',
    properties: [{name:'Invented Hotel', metro:{cbsa:'38060'}, sector:'hospitality'}],
    _source:{source:'edgar', endpoint:'ABS-EE 0001111111-26-000001 exh_102.xml', fetchedAt:'2026-11-01T00:00:00Z'},
  } }, text:null, version:1 });
  const d = await opportunitiesData({ denied:false, client });
  assert.equal(d.kind,'ok');
  assert.equal(d.d.rows.length,1);
  assert.equal(d.d.rows[0].properties[0].name,'Invented Hotel');
  assert.equal(d.d.rows[0].status, 'research-lead');
  assert.equal(d.d.rows[0].source.period,'2026-10-31');
  const reads = fake.calls.filter((c)=> c.path === 'documents');
  assert.ok(reads.length && reads.every((r)=>r.query.or.includes(path)));
  assert.ok(!fake.calls.some((c)=> c.path.includes('flush_uow')));
});
test('database access is still checked with the caller’s token', async () => {
  const fake = fakePostgrest({ principals: ['pat@example.test'] });
  const path = 'sources/edgar/loans.json', key = 'cmbs:1111111:3';
  fake.docs.set(path, { path, kind: 'json', body: { [key]: { key, cik: '1111111', assetNumber:'3',
    assetLevel:true, properties:[{name:'Hidden Collateral', metro:{cbsa:'38060'}, sector:'hospitality'}] } }, text:null, version:1 });
  const client = platformClient({ url: 'https://example-project.supabase.test', key: 'anon-key', accessToken: 'user:other@example.test', fetchImpl: fake.fetchImpl });
  const result = await opportunitiesData({ denied: false, client });
  // The database refuses the unauthorized read independently of the page's gate.
  assert.ok(result.kind === 'error' || (result.kind === 'ok' && result.d.rows.length === 0));
  assert.doesNotMatch(JSON.stringify(result), /Hidden Collateral/);
});
test('the page mounts the principal-only data gate and banner', () => {
  const page=readFileSync(new URL('../app/opportunities/page.jsx',import.meta.url),'utf8');
  assert.match(page,/opportunitiesData\(await requirePrincipal\(\),/);
  assert.match(page,/<ContextOnlyBanner\s*\/>/);
  assert.match(page,/row\.source\.period/);
  assert.match(page,/row\.unknowns/);
});

test('selected collateral review reads the exact linked deal only, then its area facts; no grade or loan status is copied', async () => {
 const fake=fakePostgrest({principals:['pat@example.test']});
 const client=platformClient({url:'https://example-project.supabase.test',key:'anon-key',accessToken:'user:pat@example.test',fetchImpl:fake.fetchImpl});
 const key='cmbs:1111111:3', path='sources/edgar/loans.json';
 const put=(path,body)=>fake.docs.set(path,{path,kind:'json',body,text:null,version:1});
 put(path,{[key]:{key,cik:'1111111',assetNumber:'3',assetLevel:true,period:'2026-10-31',properties:[{name:'Invented Hotel',metro:{cbsa:'19740'},sector:'hospitality',state:'CO'}]}});
 const list=await opportunitiesData({denied:false,client});
 const id=list.d.rows[0].reviewId;
 put(`deals/${id}.json`,{id,startedFrom:{kind:'cmbs',rowId:key},property:{zip:{value:'80202',source:'public_record',asOf:'2026-10-31'}},income:{noi:{value:1000000,source:'broker',asOf:'2026-10-31'}},grade:99,loan:{paymentStatus:'late_90_plus'}});
 put('area/state.json',{acs5:{vintage:2024,period:'2020-2024'},cbp:{vintage:2023}});
 put('area/acs/zcta/802.json',{vintage:2024,geos:{'80202':{B25064_001:[1850,124]}}});
 fake.calls.length=0;
 const review=(await opportunitiesData({denied:false,client},id)).d.review;
 assert.equal(review.linkedDealId,id);
 assert.equal(review.economics.find(f=>f.field==='income.noi').value,1000000);
 assert.equal(review.area.facts.zip.find(f=>f.id==='B25064_001').value,1850);
 assert.doesNotMatch(JSON.stringify(review),/late_90_plus|"grade":99/);
 const reads=fake.calls.filter(c=>c.path==='documents').map(c=>c.query.or);
 assert.equal(reads.length,3);
 assert.ok(reads[1].includes(`deals/${id}.json`)&&!reads[1].includes('area/'));
 assert.ok(reads[2].includes('area/')&&!reads[2].includes('deals/'));
 fake.calls.length=0;
 const denied=await opportunitiesData({denied:true,client},id);
 assert.equal(denied.kind,'denied');assert.equal(fake.calls.length,0);
});

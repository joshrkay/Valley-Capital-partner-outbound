import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { countyRolloutData } from '../lib/opportunity-rollout.mjs';
import { opportunitiesData } from '../lib/opportunities-pages.mjs';
import { COUNTY_ROLLOUT_LOADS } from '../../src/opportunities-rollout.mjs';
import { PINAL_SNAPSHOT_REL } from '../../src/origination-assessor.mjs';
test('county rollout readiness is principal-only, counts-only and visibly blocked by absent evidence',async()=>{
  assert.equal((await countyRolloutData({denied:true,client:{unitOfWork(){assert.fail('denied read');}}})).kind,'denied');
  const fake=fakePostgrest({principals:['pat@example.test']});
  const client=platformClient({url:'https://example-project.supabase.test',key:'anon-key',accessToken:'user:pat@example.test',fetchImpl:fake.fetchImpl});
  fake.docs.set(PINAL_SNAPSHOT_REL,{path:PINAL_SNAPSHOT_REL,kind:'json',version:1,text:null,body:{schema:1,countyFips:'04021',asOf:'2026-12-01',scope:'pilot-sample',source:{sha256:'1'.repeat(64)},
    reconciliation:{expectedRows:1,classMapReviewedOn:'2026-12-10',offlineVerified:true,liveVerified:false},rows:[{id:'parcel:04021:11111111',apn:'11111111',classCodes:['TEST1'],sector:'hospitality',status:'research-lead',reasons:[],units:null,parcelState:'active'}]}});
  const r=await countyRolloutData({denied:false,client});
  assert.equal(r.kind,'ok');assert.equal(r.d.status,'blocked');assert.equal(r.d.activationAuthorized,false);
  assert.doesNotMatch(JSON.stringify(r.d),/11111111|TEST1/);
  const gets=fake.calls.filter(c=>c.path==='documents');
  assert.ok(gets.length&&gets.every(g=>COUNTY_ROLLOUT_LOADS.every(rel=>g.query.or.includes(rel))));
  assert.ok(!fake.calls.some(c=>c.path.includes('flush_uow')));
  const opportunities=await opportunitiesData({denied:false,client});
  assert.equal(opportunities.d.pinalAssessor.rows[0].apn,'11111111');
  const page=readFileSync(new URL('../app/opportunities/page.jsx',import.meta.url),'utf8');
  const rollout=readFileSync(new URL('../app/opportunities/rollout/page.jsx',import.meta.url),'utf8');
  assert.match(page,/countyName="Pinal"/);assert.match(rollout,/countyRolloutData\(await requirePrincipal\(\)\)/);
  assert.match(rollout,/offline pilot import is not an activation/);
});

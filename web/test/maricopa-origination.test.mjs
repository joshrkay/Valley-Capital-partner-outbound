import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { opportunitiesData } from '../lib/opportunities-pages.mjs';
import { MARICOPA_SNAPSHOT_REL } from '../../src/origination-assessor.mjs';

test('principal dashboard displays the same offline-only assessor pilot projection; model-facing source fields are not shown',async()=>{
  const fake=fakePostgrest({principals:['pat@example.test']});
  const client=platformClient({url:'https://example-project.supabase.test',key:'anon-key',accessToken:'user:pat@example.test',fetchImpl:fake.fetchImpl});
  const body={schema:1,countyFips:'04013',asOf:'2026-12-01',scope:'pilot-sample',
    source:{sha256:'1'.repeat(64),url:'https://invented-untrusted.invalid'},
    reconciliation:{expectedRows:1,classMapReviewedOn:'2026-12-10',offlineVerified:true,liveVerified:false},
    rows:[{id:'parcel:04013:11111111',apn:'11111111',classCodes:['TEST1'],sector:'hospitality',status:'research-lead',reasons:[],units:null,parcelState:'active',owner:'INVENTED_PERSON_ONLY'}]};
  fake.docs.set(MARICOPA_SNAPSHOT_REL,{path:MARICOPA_SNAPSHOT_REL,kind:'json',body,text:null,version:1});
  const result=await opportunitiesData({denied:false,client});
  assert.equal(result.kind,'ok');
  assert.equal(result.d.assessor.rows[0].apn,'11111111');
  assert.equal(result.d.assessor.rows[0].status,'research-lead');
  assert.equal(result.d.assessor.reconciliation.liveVerified,false);
  assert.doesNotMatch(JSON.stringify(result),/invented-untrusted|INVENTED_PERSON_ONLY/);
  assert.ok(!fake.calls.some(c=>c.path.includes('flush_uow')));
  const page=readFileSync(new URL('../app/opportunities/page.jsx',import.meta.url),'utf8');
  const section=readFileSync(new URL('../app/opportunities/maricopa-section.jsx',import.meta.url),'utf8');
  assert.match(page,/<MaricopaSection assessor=\{assessor\}/);
  assert.match(section,/live verification pending/);
  assert.match(section,/r\.apn/);
  assert.match(section,/r\.classCodes/);
  assert.match(section,/Needs review/);
});

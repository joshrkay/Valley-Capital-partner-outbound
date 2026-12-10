import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { opportunitiesData } from '../lib/opportunities-pages.mjs';
import { MARICOPA_SNAPSHOT_REL } from '../../src/origination-assessor.mjs';
import { RECORDED_DEBT_REL } from '../../src/origination-recorded-debt.mjs';
import { createHash } from 'node:crypto';
test('principal can see recorded-only institutional roles, dates and missing verified facts; no source raw names',async()=>{
  const fake=fakePostgrest({principals:['pat@example.test']});
  const client=platformClient({url:'https://example-project.supabase.test',key:'anon-key',accessToken:'user:pat@example.test',fetchImpl:fake.fetchImpl});
  const store=(path,body)=>fake.docs.set(path,{path,kind:'json',body,text:null,version:1});
  const rows=[{id:'parcel:04013:11111111',apn:'11111111',classCodes:['TEST1'],sector:'hospitality',status:'research-lead',reasons:[],units:null,parcelState:'active'}],asOf='2026-12-01',assessorSha256='1'.repeat(64);
  store(MARICOPA_SNAPSHOT_REL,{schema:1,countyFips:'04013',asOf,scope:'pilot-sample',source:{sha256:assessorSha256},reconciliation:{expectedRows:1,classMapReviewedOn:'2026-12-10',offlineVerified:true,liveVerified:false},rows});
  const rootDocumentNumber='TEST-1',recordedOn='2021-01-01',key='fdic:9001';
  store(RECORDED_DEBT_REL,{schema:1,countyFips:'04013',asOf:'2026-12-10',scope:'pilot-sample',source:{sha256:'2'.repeat(64)},assessorSha256,
    assessorFrameSha256:createHash('sha256').update(JSON.stringify([asOf,rows])).digest('hex'),offlineVerified:true,liveVerified:false,unlinked:[],
    chains:[{id:'recorder:04013:TEST-1',rootDocumentNumber,apns:['11111111'],status:'recorded-evidence',reasons:[],originalLender:null,
      recordedBeneficiary:{key,role:'beneficiary',documentNumber:rootDocumentNumber,recordedOn},originalPrincipal:null,reportedUnpaidBalance:null,
      currentHolder:'Invented Private Person',currentBalance:123,lienPosition:'first',
      documents:[{documentNumber:rootDocumentNumber,recordedOn,documentType:'deed_of_trust',rootRef:null,roles:[{role:'beneficiary',match:'matched',key,rawName:'Invented Private Person'}]}]}]});
  const result=await opportunitiesData({denied:false,client});
  assert.equal(result.kind,'ok');
  const chain=result.d.recordedDebt.chains[0];
  assert.equal(chain.recordedBeneficiary.key,key);
  assert.equal(chain.currentHolder,null);assert.equal(chain.currentBalance,null);assert.equal(chain.lienPosition,null);
  assert.doesNotMatch(JSON.stringify(result.d),/Invented Private Person/);
  assert.ok(!fake.calls.some(c=>c.path.includes('flush_uow')));
  const page=readFileSync(new URL('../app/opportunities/page.jsx',import.meta.url),'utf8');
  const view=readFileSync(new URL('../app/opportunities/recorded-debt-section.jsx',import.meta.url),'utf8');
  assert.match(page,/<RecordedDebtSection debt=\{recordedDebt\}/);
  assert.match(view,/recorded date, not the current debt holder/);
  assert.match(view,/Current holder, current balance, first lien and current status/);
});

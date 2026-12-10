import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pilotReportData } from '../lib/opportunity-pilot.mjs';
import { freezeCoveragePilot,recordCoverageWeek,PILOT_REL } from '../../src/opportunities-pilot.mjs';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { readJson } from '../../src/store.mjs';
test('aggregate report principal gate and database RLS remain intact; without evidence report not run',async()=>{
 const fake=fakePostgrest({principals:['pat@example.test']});
 const client=platformClient({url:'https://example-project.supabase.test',key:'anon-key',accessToken:'user:pat@example.test',fetchImpl:fake.fetchImpl});
 assert.equal((await pilotReportData({denied:true,client})).kind,'denied');
 assert.equal(fake.calls.length,0);
 const result=await pilotReportData({denied:false,client});
 assert.equal(result.d.status,'not-run');
 const q=fake.calls.filter(c=>c.path==='documents').map(c=>c.query.or);
 assert.ok(q.length&&q.every(s=>s.includes(PILOT_REL)));
});
test('private dashboard reads only stored pilot and returns counts, never individual assets or unapproved vendor information',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'pilot-dashboard-'));
 try{
  freezeCoveragePilot({dir,by:'Invented Principal',now:'2026-11-01',manifest:{protocol:'valley-origination-coverage-v1',start:'2026-11-01',frame:'partial',recorder:'unavailable',
   frameCells:['04013','04021'].flatMap(county=>['hospitality','multifamily','retail'].map(sector=>county==='04013'&&sector==='hospitality'?{county,sector,status:'authorized',frameN:1,excludedCount:0,sourceRef:'Privateframefile',sourceSha256:'a'.repeat(64),selectionEvidence:'Private selection',classMappingVersion:'1',approvedBy:'Invented Principal',approvedOn:'2026-10-31'}:{county,sector,status:'unavailable'})),
   members:[{id:'private-id',kind:'property',stratum:'R',sector:'hospitality',county:'04013',assetReference:'PrivateAsset',eligibilityEvidence:'Private eligibility record'}]}});
  recordCoverageWeek({dir,by:'Invented Principal',now:'2026-12-10',input:{week:4,source:'public',kind:'public',observedOn:'2026-11-28',status:'available',rights:{approvedBy:'Invented Principal',approvedOn:'2026-10-31',internalUse:true,manual:true,reference:'Private rights'},costUsd:20,researchMinutes:15,outcomes:[{id:'private-id',field:'parcelRecord',status:'valid',verifiedBy:'Private reviewer',evidence:'Private proof',asOf:'2026-11-28'}]}});
  const fake=fakePostgrest({principals:['pat@example.test']});
  const put=body=>fake.docs.set(PILOT_REL,{path:PILOT_REL,kind:'json',body,text:null,version:1});put(readJson(join(dir,PILOT_REL)));
  const get=accessToken=>platformClient({url:'https://example-project.supabase.test',key:'anon-key',accessToken,fetchImpl:fake.fetchImpl});
  const result=await pilotReportData({denied:false,client:get('user:pat@example.test')});
  assert.equal(result.kind,'ok');assert.equal(result.d.status,'incomplete');
  assert.equal(result.d.sources.public.groups[0].metrics.parcelRecord.valid,1);
  assert.doesNotMatch(JSON.stringify(result),/PrivateAsset|private-id|Private reviewer|Invented Principal/);
  const denied=await pilotReportData({denied:false,client:get('user:other@example.test')});
  assert.ok(denied.kind==='error'||denied.d?.status==='not-run');
  assert.doesNotMatch(JSON.stringify(denied),/PrivateAsset|private-id/);
  const page=readFileSync(new URL('../app/opportunities/pilot-report/page.jsx',import.meta.url),'utf8');
  assert.match(page,/pilotReportData\(await requirePrincipal\(\)\)/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

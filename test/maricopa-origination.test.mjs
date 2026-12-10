import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { loadRules } from '../src/rules.mjs';
import { MARICOPA_SNAPSHOT_REL, importMaricopa, readMaricopa } from '../src/origination-assessor.mjs';
import { readOpportunities } from '../src/opportunities.mjs';
import { LOADS, covers, withUnitOfWork } from '../src/uow.mjs';

const config = { place: { maricopaOrigination: {
  enabled:true, decided:"A principal's decision of 2026-12-10: synthetic approved offline fixture."
} } };
const fixture = [
  { apn:'111-11-111', classCode:'TEST1', parcelState:'active', owner:'INVENTED_PERSON_ONLY', note:'not retained' },
  { apn:'11111111', classCode:'TEST1', parcelState:'active' },
  { apn:'222-22-222', classCode:'TEST2', units:7, parcelState:'active' },
  { apn:'333-33-333', classCode:'TEST3', parcelState:'active' },
  { apn:'33333333', classCode:'TEST1', parcelState:'active' },
  { apn:'444-44-444', classCode:'TEST1', parcelState:'split' },
  { apn:'44444444a', classCode:'TEST3', parcelState:'active' },
  { apn:'55555555', classCode:'TEST9', parcelState:'active' },
  { apn:'66666666', classCode:'TEST2', units:4, parcelState:'active' },
];
const setup = (rows = fixture) => {
  const root = mkdtempSync(join(tmpdir(),'maricopa-origination-test-'));
  const dir = join(root,'outbound-data'); mkdirSync(dir);
  const file = join(root,'import.json'), manifest = join(root,'manifest.json');
  const bytes = JSON.stringify({schema:1,countyFips:'04013',rows});
  writeFileSync(file,bytes);
  const manifestData = {schema:1,countyFips:'04013',asOf:'2026-12-01',scope:'pilot-sample',
    expectedRows:rows.length, expectedSha256:createHash('sha256').update(bytes).digest('hex'),
    classMap:{TEST1:'hospitality',TEST2:'multifamily',TEST3:'retail'}, classMapReviewedOn:'2026-12-10'};
  writeFileSync(manifest,JSON.stringify(manifestData));
  return {root,dir,file,manifest,manifestData};
};
const cleanup = (x) => rmSync(x.root,{recursive:true,force:true});

test('authorized hand file import reconciles source receipt, deduplicates APN, and exposes distinct uncertain parcels for principal review only', () => {
  const x=setup();
  try {
    const counts = importMaricopa({...x,config});
    assert.deepEqual(counts,{read:9,distinct:7,duplicate:2,leads:2,review:4,outOfScope:1,liveVerified:false});
    const a=readMaricopa(x.dir);
    assert.equal(a.sourcePresent,true);
    assert.equal(a.reconciliation.liveVerified,false);
    assert.equal(a.source.kind,'maricopa_assessor_file');
    assert.equal(a.asOf,'2026-12-01');
    const by = (apn) => a.rows.find((r)=>r.apn===apn);
    assert.equal(by('11111111').id,'parcel:04013:11111111');
    assert.equal(by('11111111').sector,'hospitality');
    assert.equal(by('11111111').status,'research-lead');
    assert.equal(by('22222222').sector,'multifamily');
    assert.deepEqual(by('33333333').classCodes,['TEST1','TEST3']);
    assert.equal(by('33333333').status,'needs-review');
    assert.ok(by('44444444').reasons.includes('parcel-split-or-retired'));
    assert.ok(by('44444444A').reasons.includes('related-apns-unresolved'));
    assert.equal(by('55555555').sector,null);
    assert.equal(by('66666666').status,'out-of-scope');
    assert.doesNotMatch(JSON.stringify(a),/INVENTED_PERSON_ONLY|not retained/);
    assert.deepEqual(readOpportunities(x.dir).assessor,a);
    const before = readFileSync(join(x.dir,MARICOPA_SNAPSHOT_REL),'utf8');
    assert.deepEqual(importMaricopa({...x,config}),counts);
    assert.equal(readFileSync(join(x.dir,MARICOPA_SNAPSHOT_REL),'utf8'),before);
  } finally {cleanup(x);}
});

test('no actual approval means no file access or writes; failed receipt reconciliation preserves old snapshot', () => {
  const x=setup();
  try {
    assert.throws(()=>importMaricopa({dir:x.dir,file:'missing',manifest:'missing',config:loadRules().config}),/principal.*decision/i);
    assert.throws(()=>importMaricopa({...x,config:{place:{maricopaOrigination:{enabled:true}}}}),/principal.*decision/i);
    const result=spawnSync(process.execPath,['cli.mjs','opportunities','import-maricopa','--file','missing','--manifest','missing'],{
      cwd:new URL('..',import.meta.url),env:{...process.env,OUTBOUND_DATA_DIR:x.dir},encoding:'utf8',
    });
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/principal.*decision/i);
    assert.equal(existsSync(join(x.dir,MARICOPA_SNAPSHOT_REL)),false);
    importMaricopa({...x,config});
    const before = readFileSync(join(x.dir,MARICOPA_SNAPSHOT_REL),'utf8');
    writeFileSync(x.manifest,JSON.stringify({...x.manifestData,expectedRows:99}));
    assert.throws(()=>importMaricopa({...x,config}),/reconciliation/i);
    assert.equal(readFileSync(join(x.dir,MARICOPA_SNAPSHOT_REL),'utf8'),before);
    writeFileSync(x.manifest,JSON.stringify({...x.manifestData,expectedSha256:'0'.repeat(64)}));
    assert.throws(()=>importMaricopa({...x,config}),/reconciliation/i);
    assert.equal(readFileSync(join(x.dir,MARICOPA_SNAPSHOT_REL),'utf8'),before);
    writeFileSync(x.manifest,JSON.stringify({...x.manifestData,asOf:'2026-11-01'}));
    assert.throws(()=>importMaricopa({...x,config}),/newer/);
    assert.equal(readFileSync(join(x.dir,MARICOPA_SNAPSHOT_REL),'utf8'),before);
  } finally {cleanup(x);}
});

test('assessor snapshot projection remains a principal-only read-only UOW', async () => {
  const x=setup();
  try {
    importMaricopa({...x,config});
    const snapshot=JSON.parse(readFileSync(join(x.dir,MARICOPA_SNAPSHOT_REL),'utf8'));
    assert.deepEqual(Object.entries(LOADS).filter(([,paths])=>paths.some(p=>covers(p,MARICOPA_SNAPSHOT_REL))).map(([action])=>action),['opportunities']);
    for(const action of ['research','draft','approve','callPrep','callDesk','score','sweep','triage']){
      assert.ok(!LOADS[action]?.some((prefix)=>covers(prefix,MARICOPA_SNAPSHOT_REL)),action);
    }
    const {result,plan}=await withUnitOfWork({load:async()=>({docs:{[MARICOPA_SNAPSHOT_REL]:snapshot}}),flush:async()=>assert.fail('unexpected write')}, LOADS.opportunities,(dir)=>readOpportunities(dir));
    assert.equal(result.assessor.rows.filter((r)=>r.status==='research-lead').length,2);
    assert.equal(plan.docs.length,0);
  } finally {cleanup(x);}
});

test('raw assessor input and receipt cannot enter the outbound snapshot tree, even with source approval',()=>{
 const x=setup();
 try{
  const raw=join(x.dir,'..raw-assessor.json'),receipt=join(x.dir,'raw-receipt.json');
  writeFileSync(raw,readFileSync(x.file));writeFileSync(receipt,readFileSync(x.manifest));
  assert.throws(()=>importMaricopa({...x,file:raw,config}),/outside.*OUTBOUND_DATA_DIR/i);
  assert.throws(()=>importMaricopa({...x,manifest:receipt,config}),/outside.*OUTBOUND_DATA_DIR/i);
  const outsideAlias=join(x.root,'data-alias');symlinkSync(x.dir,outsideAlias);
  assert.throws(()=>importMaricopa({...x,file:join(outsideAlias,'..raw-assessor.json'),config}),/outside.*OUTBOUND_DATA_DIR/i);
  const insideAlias=join(x.dir,'external-alias');symlinkSync(x.root,insideAlias);
  assert.throws(()=>importMaricopa({...x,file:join(insideAlias,'import.json'),config}),/outside.*OUTBOUND_DATA_DIR/i);
  assert.equal(existsSync(join(x.dir,MARICOPA_SNAPSHOT_REL)),false);
  assert.throws(()=>importMaricopa({...x,file:raw,config:loadRules().config}),/principal.*decision/i,'permission gate wins before any file is read');
 }finally{cleanup(x);}
});

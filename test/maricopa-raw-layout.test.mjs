import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {normalizeMaricopaRaw,LAYOUTS} from '../src/maricopa-raw-layout.mjs';
import {importMaricopa} from '../src/origination-assessor.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const config={place:{maricopaOrigination:{enabled:true,decided:"A principal's decision of 2026-12-01: authorized offline file."}}};
const apt=(apn,econ='E01',puc='0410',units='10')=>{const a=Array(39).fill('');a[0]=econ;a[1]=apn;a[2]='PRIVATE-COMPLEX';a[3]=puc;a[8]=units;a[9]='0';a[10]='0';a[11]='0';a[12]='0';a[29]='PRIVATE-OWNER';a[38]=units;return a.join('|');};
const commercial=(apn,id='000001',area='10000')=>{const a=Array(20).fill('');a[0]='07';a[1]=apn;a[2]=id;a[3]='041';a[4]='0100';a[6]='PRIVATE-DESCRIPTION';a[12]=area;a[13]='2000';return a.join('|')};
const evidence=(apn,extra={})=>({apn,classCode:'0410',parcelState:'active',reference:'independent-parcel-record',reviewedBy:'Independent Reviewer',reviewedOn:'2026-12-01',...extra});
function run(product,lines,refs,fn,override={}){
 const root=mkdtempSync(join(tmpdir(),'maricopa-raw-')),dir=join(root,'data');mkdirSync(dir);
 const file=join(root,'source.txt'),manifest=join(root,'receipt.json'),out=join(root,'normalized.json');
 const raw=lines.join('\n')+'\n';writeFileSync(file,raw);
 const m={schema:1,countyFips:'04013',scope:'pilot-sample',product,asOf:'2026-12-01',taxYear:2026,expectedRows:lines.length,expectedSha256:sha(raw),
  layout:{sha256:LAYOUTS[product].sha256,reviewedBy:'Layout Reviewer',reviewedOn:'2026-12-01',reference:'layout-review',headerless:true,encoding:'utf-8',countyId:product==='R117'?'07':null},
  rights:{approvedBy:'Principal',approvedOn:'2026-12-01',validThrough:'2026-12-31',reference:'direct-custodian-receipt',commercialPurpose:true,internalRetention:true,normalize:true,source:'direct-custodian-file'},
  receipt:{verifiedBy:'Custodian Reviewer',reference:'independent-file-count'},classMap:{'0410':'multifamily','0100':'retail'},classMapReviewedOn:'2026-12-01',apnEvidence:refs,...override};
 writeFileSync(manifest,JSON.stringify(m));
 try{return fn({dir,file,manifest,out,config,now:'2026-12-10'},root,m);}finally{rmSync(root,{recursive:true,force:true});}
}
test('R122 preserves distinct economic units; only independently confirmed single parcel matching PUC and total yields exact units',()=>{
 run('R122',[apt('12345678'),apt('12345678'),apt('12345679','E02'),apt('12345680','E03')],[evidence('12345678',{economicUnit:'E01',singleParcelEconomicUnit:true}),evidence('12345679',{economicUnit:'E02',singleParcelEconomicUnit:false}),evidence('12345680',{classCode:'0100',economicUnit:'E03',singleParcelEconomicUnit:true})],(args,root,m)=>{
  const r=normalizeMaricopaRaw(args);assert.equal(r.rawRows,4);assert.equal(r.exactDuplicates,1);assert.equal(r.distinctParcels,3);assert.equal(r.verifiedUnitParcels,1);assert.equal(r.liveVerified,false);
  const bytes=readFileSync(args.out),o=JSON.parse(bytes);assert.deepEqual(o.rows,[{apn:'12345678',classCode:'0410',parcelState:'active',units:10},{apn:'12345679',classCode:'0410',parcelState:'active',units:null},{apn:'12345680',classCode:null,parcelState:'active',units:null}]);assert.doesNotMatch(bytes.toString(),/PRIVATE-|E01|E02|E03/);
  assert.doesNotMatch(JSON.stringify(r),/12345678|E01|PRIVATE-/);
  // Normalized output is consumable only after a separately reviewed downstream receipt.
  const post=join(root,'downstream.json');writeFileSync(post,JSON.stringify({schema:1,countyFips:'04013',scope:'pilot-sample',asOf:m.asOf,expectedRows:3,expectedSha256:sha(bytes),classMap:m.classMap,classMapReviewedOn:m.classMapReviewedOn}));
  const counts=importMaricopa({dir:args.dir,file:args.out,manifest:post,config});assert.equal(counts.leads,1);assert.equal(counts.liveVerified,false);
 });
});
test('R117 occupancy codes never become PUC and improvements are not duplicate parcels or combined floor areas',()=>{
 run('R117',[commercial('12345678'),commercial('12345678','000002'),commercial('12345679')],[evidence('12345678',{classCode:'0100'})],args=>{
  const r=normalizeMaricopaRaw(args);assert.equal(r.distinctComponents,3);assert.equal(r.multiComponentParcels,1);assert.equal(r.exactDuplicates,0);
  const o=JSON.parse(readFileSync(args.out));assert.deepEqual(o.rows,[{apn:'12345678',classCode:'0100',parcelState:'active',units:null},{apn:'12345679',classCode:null,parcelState:'unknown',units:null}]);assert.doesNotMatch(JSON.stringify(o),/PRIVATE-|10000|000001/);
 });
});
test('rejects wrong count, layout, malformed rows, gate and pre-existing output without overwriting',()=>{
 for(const override of [{expectedRows:2},{expectedSha256:'a'.repeat(64)},{layout:{sha256:'a'.repeat(64)}},{rights:{}}]){
  run('R117',[commercial('12345678')],[],args=>{assert.throws(()=>normalizeMaricopaRaw(args));assert.equal(existsSync(args.out),false);},override);
 }
 run('R117',[commercial('12345678')+'|extra'],[],args=>{assert.throws(()=>normalizeMaricopaRaw(args),/layout|columns/i);assert.equal(existsSync(args.out),false)});
 run('R117',[commercial('12345678')],[],args=>{assert.throws(()=>normalizeMaricopaRaw({...args,config:{}}),/decision/i);writeFileSync(args.out,'keep');assert.throws(()=>normalizeMaricopaRaw(args));assert.equal(readFileSync(args.out,'utf8'),'keep');});
});
test('conflicting component versions, inconsistent counts and cross-parcel economic-unit ties never produce unit counts',()=>{
 const malformed=apt('12345681','E04').split('|');malformed[38]='11';
 run('R122',[apt('12345678','E01'),apt('12345678','E01','0410','11'),apt('12345679','E02'),apt('12345680','E02'),malformed.join('|')],[
  evidence('12345678',{economicUnit:'E01',singleParcelEconomicUnit:true}),evidence('12345679',{economicUnit:'E02',singleParcelEconomicUnit:true}),evidence('12345680',{economicUnit:'E02',singleParcelEconomicUnit:true}),evidence('12345681',{economicUnit:'E04',singleParcelEconomicUnit:true})
 ],args=>{
  const r=normalizeMaricopaRaw(args),o=JSON.parse(readFileSync(args.out));
  assert.equal(r.conflictingComponents,1);assert.equal(r.ambiguousEconomicUnits,1);assert.equal(r.verifiedUnitParcels,0);assert.ok(o.rows.every(x=>x.units===null));assert.equal(o.rows[0].classCode,null);assert.equal(o.provenance.rawRows,5);assert.equal(o.provenance.normalizedRows,4);
 });
});
test('cannot place output/input in outbound private snapshot tree and reject malformed exact APN',()=>{
 run('R117',[commercial('12345678')],[],args=>{
  assert.throws(()=>normalizeMaricopaRaw({...args,out:join(args.dir,'raw-output.json')}),/outside/i);
  assert.throws(()=>normalizeMaricopaRaw({...args,file:join(args.dir,'hidden.txt')}),/outside/i);
  assert.equal(existsSync(join(args.dir,'raw-output.json')),false);
 });
 run('R117',[commercial('123456789')],[],args=>{assert.throws(()=>normalizeMaricopaRaw(args),/APN/i);assert.equal(existsSync(args.out),false);});
});

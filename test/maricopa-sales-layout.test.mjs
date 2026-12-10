import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash} from 'node:crypto';
import {importMaricopaSales,readMaricopaSales,SALES_LAYOUT,SALES_AFFIDAVITS_REL} from '../src/maricopa-sales-layout.mjs';
import {importMaricopa} from '../src/origination-assessor.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const decision={enabled:true,decided:"A principal's decision of 2026-12-01: approved offline file."};
const config={place:{maricopaOrigination:decision,maricopaSalesAffidavit:decision}};
const row=(apn,deed,over={})=>{const c=Array(44).fill('');Object.entries({1:apn,2:'112026',3:'1000000',4:deed,5:'11202026',6:'A',7:'WD',15:'PRIVATE-GRANTOR',22:'PRIVATE-GRANTEE',32:'N',35:'N',36:'0',37:'N',40:'001',42:'N',...over}).forEach(([n,v])=>c[n-1]=v);return c.join('|')};
const ids=['12345678','12345679','12345680'];
function withRaw(lines,fn,over={}){
 const root=mkdtempSync(join(tmpdir(),'maricopa-sale-')),dir=join(root,'data');mkdirSync(dir);
 const file=join(root,'raw.txt'),manifest=join(root,'receipt.json'),assessor=join(root,'a.json'),assessorReceipt=join(root,'a-receipt.json');
 const data=JSON.stringify({schema:1,countyFips:'04013',rows:ids.map(apn=>({apn,classCode:'0100',parcelState:'active',units:null}))});writeFileSync(assessor,data);
 writeFileSync(assessorReceipt,JSON.stringify({schema:1,countyFips:'04013',scope:'pilot-sample',asOf:'2026-12-01',expectedRows:ids.length,expectedSha256:sha(data),classMapReviewedOn:'2026-12-01',classMap:{'0100':'retail'}}));
 importMaricopa({dir,file:assessor,manifest:assessorReceipt,config});
 const raw=lines.join('\n')+'\n';writeFileSync(file,raw);
 const m={schema:1,countyFips:'04013',scope:'pilot-sample',product:'R102',asOf:'2026-12-01',taxYear:2026,expectedRows:lines.length,expectedSha256:sha(raw),
 layout:{sha256:SALES_LAYOUT.sha256,reviewedBy:'reviewer',reviewedOn:'2026-12-01',reference:'layout-ref',headerless:true,encoding:'utf-8'},
 rights:{approvedBy:'principal',approvedOn:'2026-12-01',validThrough:'2026-12-31',reference:'rights-ref',commercialPurpose:true,internalRetention:true,normalize:true,source:'direct-custodian-file'},
 receipt:{verifiedBy:'independent',reference:'receipt-ref'},flagReview:{reviewedBy:'reviewer',reviewedOn:'2026-12-01',reference:'flag code record',maps:Object.fromEntries(['partial','multi','related','personal'].map(k=>[k,{Y:true,N:false}]))},
 ...over};writeFileSync(manifest,JSON.stringify(m));
 try{return fn({dir,file,manifest,config,now:'2026-12-10'},root,m);}finally{rmSync(root,{recursive:true,force:true});}
}
test('deduplicate by exact deed, retain private eligible APN evidence and never allocate multi-parcel price',()=>withRaw([
 row(ids[0],'202600001'),row(ids[0],'202600001'),row(ids[1],'202600002',{35:'Y',36:'1'}),row(ids[2],'202600002',{35:'Y',36:'1'}),row('99999999','202600003')
],args=>{
 const pre=importMaricopaSales({...args,commit:false});assert.equal(pre.stored,false);assert.equal(existsSync(join(args.dir,SALES_AFFIDAVITS_REL)),false);
 const result=importMaricopaSales({...args,commit:true});assert.equal(result.distinctDeeds,3);assert.equal(result.eligibleDeeds,2);assert.equal(result.exactDuplicates,1);assert.doesNotMatch(JSON.stringify(result),/202600001|12345678|PRIVATE-/);
 const r=readMaricopaSales(args.dir,{config,now:args.now});assert.equal(r.sales.length,2);assert.equal(r.sales[0].reportedConsiderationUsd,1000000);assert.equal(r.sales[0].propertyReportedPriceUsd,1000000);assert.equal(r.sales[0].armsLength,'unverified');assert.equal(r.sales[1].reportedConsiderationUsd,1000000);assert.equal(r.sales[1].propertyReportedPriceUsd,null);assert.equal(r.sales[1].reportedParcelCount,2);assert.equal(r.sales[1].propertyIds.length,2);
 assert.doesNotMatch(readFileSync(join(args.dir,SALES_AFFIDAVITS_REL),'utf8'),/PRIVATE-|99999999/);
}));
test('unknown flags, conflicting same-deed price, partial interest and personal property never yield a property price',()=>withRaw([
 row(ids[0],'202600001',{32:'?',42:'Y',43:'1000'}),row(ids[1],'202600002',{32:'Y',33:'50'}),row(ids[2],'202600003'),row(ids[2],'202600003',{3:'999'})
],args=>{importMaricopaSales({...args,commit:true});const r=readMaricopaSales(args.dir,{config,now:args.now});assert.ok(r.sales.every(s=>s.propertyReportedPriceUsd===null));assert.equal(r.sales[0].flags.partial,null);assert.equal(r.sales[2].reportedConsiderationUsd,null);assert.equal(r.sales[2].conflicted,true);assert.equal(readMaricopaSales(args.dir,{config,now:'2027-01-01'}).sales.length,0);}));
test('fails closed on separate source rights, wrong layout/hash/width and no public source access',()=>{
 for(const over of [{expectedSha256:'a'.repeat(64)},{expectedRows:2},{flagReview:null},{layout:{sha256:'a'.repeat(64)}}])withRaw([row(ids[0],'202600001')],args=>{assert.throws(()=>importMaricopaSales({...args,commit:true}));assert.equal(existsSync(join(args.dir,SALES_AFFIDAVITS_REL)),false);},over);
 withRaw([row(ids[0],'202600001')+'|extra'],args=>assert.throws(()=>importMaricopaSales({...args,commit:true}),/column/i));
 withRaw([row(ids[0],'202600001')],args=>assert.throws(()=>importMaricopaSales({...args,config:{place:{maricopaOrigination:decision}},commit:true}),/decision/i));
});
test('read projection withdraws stale snapshot or revoked rights; never exposes fields outside allowlist',()=>withRaw([row(ids[0],'202600001')],args=>{
 importMaricopaSales({...args,commit:true});
 assert.equal(readMaricopaSales(args.dir,{config:{},now:args.now}).sales.length,0);
 const path=join(args.dir,SALES_AFFIDAVITS_REL),stored=JSON.parse(readFileSync(path));
 stored.sales[0].grantor='PRIVATE-GRANTOR';writeFileSync(path,JSON.stringify(stored));
 assert.doesNotMatch(JSON.stringify(readMaricopaSales(args.dir,{config,now:args.now})),/PRIVATE-GRANTOR/);
 stored.sales[0].propertyReportedPriceUsd=123;writeFileSync(path,JSON.stringify(stored));assert.throws(()=>readMaricopaSales(args.dir,{config,now:args.now}),/unreadable/);
}));

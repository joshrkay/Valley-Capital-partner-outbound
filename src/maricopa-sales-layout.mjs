// Principal-only, hand-delivered R102 sale context. No loans, appraisals, distress or outreach inferred.
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {insideRepo} from './paths.mjs';
import {readJson,writeJson} from './store.mjs';
import {placeDecision,validYmd} from './place.mjs';
import {maricopaApn,readMaricopa} from './origination-assessor.mjs';
import {validateLayoutReceipt,rawLayoutRows,readPrivateRawFile} from './maricopa-raw-layout.mjs';
import {loadRules} from './rules.mjs';
export const SALES_AFFIDAVITS_REL='origination-sales/sales-affidavits.json';
export const SALES_LAYOUT=Object.freeze({columns:44,sha256:'bfac9a3263f642ae366a451d7fc84a093d39b43cd3124a8eed88248527d58146',url:'https://www.mcassessor.maricopa.gov/file/data_sales/R102_Sales%20Affidavit_Layout_ST42025.pdf'});
const layouts={R102:SALES_LAYOUT};
const sha=x=>createHash('sha256').update(x).digest('hex');
const ymd=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&validYmd(x);
const text=x=>typeof x==='string'&&x.length>0&&x.length<=300&&x===x.trim()&&!/[\x00-\x1f\x7f]/.test(x);
const fail=m=>{throw Error(m+' Nothing stored.');};
const gate=config=>placeDecision(config,'maricopaSalesAffidavit','A principal has not recorded a decision on R102 sales affidavit commercial rights; no file was read.');
const flagColumns={partial:31,multi:34,related:36,personal:41};
const flags=Object.keys(flagColumns);
const saleMonth=x=>/^\d{6}$/.test(x)&&ymd(x.slice(2)+'-'+x.slice(0,2)+'-01')?x.slice(2)+'-'+x.slice(0,2):null;
const deedDate=x=>/^\d{8}$/.test(x)&&ymd(x.slice(4)+'-'+x.slice(0,2)+'-'+x.slice(2,4))?x.slice(4)+'-'+x.slice(0,2)+'-'+x.slice(2,4):null;
const money=x=>typeof x==='string'&&/^\d{1,12}(\.\d{1,2})?$/.test(x)&&x.length<=12&&Number.isFinite(Number(x))&&Number(x)>0?Number(x):null;
const count=x=>/^\d{1,4}$/.test(x)?Number(x)+1:null;
const sourceRef=x=>typeof x==='string'&&x.length<=50&&/^(?=.*\d)[A-Z0-9][A-Z0-9./ -]*$/i.test(x);
const projection=assessor=>sha(JSON.stringify({source:assessor.source?.sha256,asOf:assessor.asOf,rows:assessor.rows.map(r=>[r.id,r.status])}));
const unique=xs=>[...new Set(xs)];
function validateFlags(m,now){
 const r=m.flagReview;
 if(!r||!text(r.reviewedBy)||!text(r.reference)||!ymd(r.reviewedOn)||r.reviewedOn<m.asOf||r.reviewedOn>now||!r.maps||Object.keys(r.maps).length!==4)fail('Independent flag code review is required.');
 for(const f of flags){
  const map=r.maps[f];
  if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>20||!Object.values(map).includes(true)||!Object.values(map).includes(false)||Object.entries(map).some(([k,v])=>!/^\S$/.test(k)||typeof v!=='boolean'))fail('Flag map must explicitly distinguish affirmative and negative codes.');
 }
 return r.maps;
}
function parseRows(raw,m,maps){
 return rawLayoutRows(raw,m,layouts).map(({c,fingerprint})=>{
  const apn=maricopaApn(c[0]);if(!apn||c[0].length>11||!sourceRef(c[3]))fail('Exact parcel or deed reference is invalid.');
  const month=saleMonth(c[1]),recordedOn=deedDate(c[4]);
  // A blank or ambiguous date cannot be converted into an event date. Future dates are invalid evidence.
  if(month&&month>m.asOf.slice(0,7)||recordedOn&&recordedOn>m.asOf)fail('Reported sale or deed date exceeds the source vintage.');
  const f=Object.fromEntries(flags.map(k=>[k,Object.hasOwn(maps[k],c[flagColumns[k]])?maps[k][c[flagColumns[k]]]:null]));
  const assessorCode=/^[A-Z0-9]{1,3}$/i.test(c[39])?c[39]:null,deedStatus=/^[A-Z0-9]{1,2}$/i.test(c[5])?c[5]:null,deedType=/^[A-Z0-9]{1,2}$/i.test(c[6])?c[6]:null;
  return {apn,deed:c[3],month,recordedOn,price:money(c[2]),flags:f,reportedParcelCount:count(c[35]),assessorCode,deedStatus,deedType,fingerprint};
 });
}
function summarize(rows,eligible){
 let exactDuplicates=0;
 const deeds=new Map();
 for(const r of rows){if(!deeds.has(r.deed))deeds.set(r.deed,new Map());const versions=deeds.get(r.deed);if(versions.has(r.fingerprint))exactDuplicates++;else versions.set(r.fingerprint,r);}
 const sales=[];
 for(const [deed,versions] of [...deeds].sort(([a],[b])=>a.localeCompare(b))){
  const v=[...versions.values()],apns=unique(v.map(r=>r.apn)),matched=apns.filter(a=>eligible.has(a)).sort();
  if(!matched.length)continue;
  const unanimous=f=>{const values=unique(v.map(f));return values.length===1?values[0]:null;};
  const conflicting=flags.some(k=>unique(v.map(r=>r.flags[k])).length>1)||[r=>r.price,r=>r.month,r=>r.recordedOn,r=>r.reportedParcelCount,r=>r.assessorCode,r=>r.deedStatus,r=>r.deedType].some(f=>unique(v.map(f)).length>1)||apns.some(a=>v.filter(r=>r.apn===a).length>1);
  const f=Object.fromEntries(flags.map(k=>[k,unanimous(r=>r.flags[k])])),reportedParcelCount=unanimous(r=>r.reportedParcelCount);
  const multi=f.multi===true||apns.length>1||reportedParcelCount>1;
  // The source count is other parcels (0 means single parcel); contradictory indications are unresolved.
  const countConflict=f.multi===false&&(multi||reportedParcelCount!==1)||f.multi===true&&reportedParcelCount!==null&&reportedParcelCount<2||reportedParcelCount!==null&&apns.length>reportedParcelCount;
  const conflicted=conflicting||countConflict,price=conflicted?null:unanimous(r=>r.price),month=unanimous(r=>r.month),recordedOn=unanimous(r=>r.recordedOn);
  const propertyReportedPriceUsd=!conflicted&&month&&recordedOn&&apns.length===1&&reportedParcelCount===1&&flags.every(k=>f[k]===false)?price:null;
  sales.push({id:'sale:04013:'+sha(deed).slice(0,24),deedReference:deed,propertyIds:matched.map(a=>eligible.get(a)),observedParcelCount:apns.length,reportedParcelCount,
   saleMonth:month,recordedOn,flags:f,assessorCode:unanimous(r=>r.assessorCode),deedStatus:unanimous(r=>r.deedStatus),deedType:unanimous(r=>r.deedType),reportedConsiderationUsd:price,propertyReportedPriceUsd,armsLength:'unverified',conflicted});
 }
 return {sales,distinctDeeds:deeds.size,exactDuplicates};
}
export function importMaricopaSales({dir,file,manifest,config,now=new Date().toISOString().slice(0,10),commit=false}){
 const access=gate(config);if(!access.allowed)throw Error(access.reason);
 if(!ymd(now)||typeof dir!=='string'||insideRepo(dir)||insideRepo(join(dir,SALES_AFFIDAVITS_REL))||[file,manifest].some(p=>typeof p!=='string'||insideRepo(p)||insideRepo(p,dir)))fail('Private sales files must be outside repository and OUTBOUND_DATA_DIR.');
 let m,receipt;try{receipt=readPrivateRawFile(manifest,2*1024*1024);m=JSON.parse(receipt.toString('utf8'));}catch{fail('Private sales receipt unreadable.');}
 validateLayoutReceipt(m,now,layouts);const maps=validateFlags(m,now);
 const assessor=readMaricopa(dir);if(!assessor.sourcePresent)fail('Approved exact assessor sample is required.');
 const eligible=new Map(assessor.rows.filter(r=>r.status==='research-lead').map(r=>[r.apn,r.id]));
 const raw=readPrivateRawFile(file,20*1024*1024),rows=parseRows(raw,m,maps),{sales,distinctDeeds,exactDuplicates}=summarize(rows,eligible);
 const result={rawRows:rows.length,rawSha256:m.expectedSha256,layoutSha256:SALES_LAYOUT.sha256,distinctDeeds,eligibleDeeds:sales.length,exactDuplicates,conflictedDeeds:sales.filter(s=>s.conflicted).length,propertyPrices:sales.filter(s=>s.propertyReportedPriceUsd!==null).length,liveVerified:false,stored:false};
 if(!commit)return result;
 const previous=readJson(join(dir,SALES_AFFIDAVITS_REL),null);
 if(previous&&(!ymd(previous.asOf)||previous.asOf>m.asOf))fail('Sale receipt would replace newer or unreadable evidence.');
 const record={schema:1,countyFips:'04013',asOf:m.asOf,taxYear:m.taxYear,source:{kind:'maricopa_r102',url:SALES_LAYOUT.url,sha256:m.expectedSha256,layoutSha256:SALES_LAYOUT.sha256,receiptSha256:sha(receipt)},rightsValidThrough:m.rights.validThrough,assessorDigest:projection(assessor),liveVerified:false,sales};
 writeJson(join(dir,SALES_AFFIDAVITS_REL),record);return {...result,stored:true};
}
const priceOk=x=>x===null||typeof x==='number'&&Number.isFinite(x)&&x>0&&x<=1e12;
const countOk=x=>x===null||Number.isInteger(x)&&x>0&&x<=10000;
const hashOk=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function readMaricopaSales(dir,{assessor=readMaricopa(dir),config=loadRules().config,now=new Date().toISOString().slice(0,10)}={}){
 const blank={sourcePresent:false,liveVerified:false,sales:[]};
 if(!gate(config).allowed)return blank;
 const s=readJson(join(dir,SALES_AFFIDAVITS_REL),null);if(!s)return blank;
 if(s.schema!==1||s.countyFips!=='04013'||!ymd(s.asOf)||!ymd(s.rightsValidThrough)||s.source?.layoutSha256!==SALES_LAYOUT.sha256||!hashOk(s.source?.sha256)||!hashOk(s.source?.receiptSha256)||!hashOk(s.assessorDigest)||s.liveVerified!==false||!Array.isArray(s.sales)||s.sales.length>10000)fail('Stored R102 evidence unreadable.');
 if(!ymd(now)||now>s.rightsValidThrough||now<s.asOf||!assessor.sourcePresent||projection(assessor)!==s.assessorDigest)return {...blank,sourcePresent:true,stale:true};
 const eligible=new Set(assessor.rows.filter(r=>r.status==='research-lead').map(r=>r.id)),seen=new Set(),sales=[];
 for(const x of s.sales){
  if(!sourceRef(x?.deedReference)||x.id!=='sale:04013:'+sha(x.deedReference).slice(0,24)||seen.has(x.id)||!Array.isArray(x.propertyIds)||!x.propertyIds.length||unique(x.propertyIds).length!==x.propertyIds.length||x.propertyIds.some(id=>!eligible.has(id))||!countOk(x.observedParcelCount)||x.observedParcelCount===null||x.observedParcelCount<x.propertyIds.length||!countOk(x.reportedParcelCount)||!(x.saleMonth===null||typeof x.saleMonth==='string'&&ymd(x.saleMonth+'-01')&&x.saleMonth<=s.asOf.slice(0,7))||!(x.recordedOn===null||ymd(x.recordedOn)&&x.recordedOn<=s.asOf)||!flags.every(k=>[true,false,null].includes(x.flags?.[k]))||!priceOk(x.reportedConsiderationUsd)||!priceOk(x.propertyReportedPriceUsd)||x.armsLength!=='unverified'||typeof x.conflicted!=='boolean'||x.conflicted&&x.reportedConsiderationUsd!==null||
  x.propertyReportedPriceUsd!==null&&(x.conflicted||x.observedParcelCount!==1||x.reportedParcelCount!==1||!x.saleMonth||!x.recordedOn||flags.some(k=>x.flags[k]!==false)||x.propertyReportedPriceUsd!==x.reportedConsiderationUsd))fail('Stored R102 deed evidence unreadable.');
  seen.add(x.id);sales.push({id:x.id,deedReference:x.deedReference,propertyIds:x.propertyIds,observedParcelCount:x.observedParcelCount,reportedParcelCount:x.reportedParcelCount,saleMonth:x.saleMonth,recordedOn:x.recordedOn,flags:Object.fromEntries(flags.map(k=>[k,x.flags[k]])),assessorCode:typeof x.assessorCode==='string'&&/^[A-Z0-9]{1,3}$/i.test(x.assessorCode)?x.assessorCode:null,deedStatus:typeof x.deedStatus==='string'&&/^[A-Z0-9]{1,2}$/i.test(x.deedStatus)?x.deedStatus:null,deedType:typeof x.deedType==='string'&&/^[A-Z0-9]{1,2}$/i.test(x.deedType)?x.deedType:null,reportedConsiderationUsd:x.reportedConsiderationUsd,propertyReportedPriceUsd:x.propertyReportedPriceUsd,armsLength:'unverified',conflicted:x.conflicted});
 }
 return {sourcePresent:true,stale:false,asOf:s.asOf,source:{url:SALES_LAYOUT.url,sha256:s.source.sha256},liveVerified:false,sales};
}

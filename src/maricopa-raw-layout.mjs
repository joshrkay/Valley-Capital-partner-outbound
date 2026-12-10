// Official layout metadata only. No network, no source activation; authorized private pilot files.
import { createHash } from 'node:crypto';
import { lstatSync,readFileSync,writeFileSync } from 'node:fs';
import { insideRepo } from './paths.mjs';
import { placeDecision,validYmd } from './place.mjs';
import { maricopaApn } from './origination-assessor.mjs';
export const LAYOUTS=Object.freeze({
 R117:Object.freeze({columns:20,sha256:'94e92d9ae7d5a7d88b4931856e9c516187f4b75758d51df04fca8cb2542938bf',url:'https://www.mcassessor.maricopa.gov/file/data_sales/R117_CommercialMasterBase_Layout.pdf'}),
 R122:Object.freeze({columns:39,sha256:'31d1b1fa25812dea252779692f54de3dae27385e299d06aeed251c1a8e30e32b',url:'https://mcassessor.maricopa.gov/file/data_sales/R122_ApartmentMaster_Layout_ST42100.pdf'})
});
const sha=b=>createHash('sha256').update(b).digest('hex');
const shaOk=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const d=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&validYmd(v);
const txt=v=>typeof v==='string'&&v.length>0&&v.length<=300&&v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v);
const code=v=>typeof v==='string'&&/^(?=.*\d)[A-Z0-9.-]{1,12}$/.test(v);
const id=(v,max)=>typeof v==='string'&&v.length<=max&&/^[A-Z0-9][A-Z0-9 -]*$/i.test(v);
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=1000000;
const units=v=>/^\d{1,7}$/.test(v)&&count(Number(v))?Number(v):null;
const states=['active','split','retired','unknown'];
const error=m=>{throw new Error(m+' Nothing normalized.');};
export function readPrivateRawFile(path,max){
 try {const st=lstatSync(path);if(!st.isFile()||st.size>max)throw Error();const b=readFileSync(path);if(b.length>max)throw Error();return b;}
 catch {error('Private layout input is unreadable or too large.');}
}
export function validateLayoutReceipt(m,now,layouts=LAYOUTS){
 if(!object(m)||m.schema!==1||m.countyFips!=='04013'||m.scope!=='pilot-sample'||!Object.hasOwn(layouts,m.product)||!d(m.asOf)||m.asOf>now||
 !Number.isInteger(m.taxYear)||m.taxYear<1900||m.taxYear>Number(now.slice(0,4))+1||!Number.isSafeInteger(m.expectedRows)||m.expectedRows<1||m.expectedRows>10000||!shaOk(m.expectedSha256))error('Invalid source receipt, year or pilot row count.');
 const l=m.layout,r=m.rights,j=m.receipt;
 if(!object(l)||l.sha256!==layouts[m.product].sha256||!txt(l.reviewedBy)||!txt(l.reference)||!d(l.reviewedOn)||l.reviewedOn<m.asOf||l.reviewedOn>now||l.headerless!==true||l.encoding!=='utf-8'||m.product==='R117'&&!/^\d{2}$/.test(l.countyId??''))error('Separately reviewed exact official layout and delivered format required.');
 if(!object(r)||!txt(r.approvedBy)||!txt(r.reference)||!d(r.approvedOn)||!d(r.validThrough)||r.approvedOn>now||r.validThrough<now||r.commercialPurpose!==true||r.internalRetention!==true||r.normalize!==true||r.source!=='direct-custodian-file')error('Current direct custodian commercial-use and normalization rights required.');
 if(!object(j)||!txt(j.verifiedBy)||j.verifiedBy===r.approvedBy||!txt(j.reference)||j.reference===r.reference)error('Independently reviewed exact file receipt required.');
 return m;
}
function validate(m,now){
 validateLayoutReceipt(m,now);
 if(!object(m.classMap)||!Object.keys(m.classMap).length||Object.keys(m.classMap).length>500||Object.entries(m.classMap).some(([k,v])=>!code(k)||!['multifamily','retail','hospitality','out-of-scope'].includes(v))||!d(m.classMapReviewedOn)||m.classMapReviewedOn<m.asOf||m.classMapReviewedOn>now)error('Independent reviewed class mapping required.');
 if(!Array.isArray(m.apnEvidence)||m.apnEvidence.length>10000)error('Independent parcel evidence list required (may be empty).');
 const evidence=new Map();
 for(const a of m.apnEvidence){
  if(!object(a)||typeof a.apn!=='string'||maricopaApn(a.apn)!==a.apn||evidence.has(a.apn)||!code(a.classCode)||!states.includes(a.parcelState)||!txt(a.reference)||!txt(a.reviewedBy)||!d(a.reviewedOn)||a.reviewedOn<m.asOf||a.reviewedOn>now||
  m.product==='R122'&&(typeof a.singleParcelEconomicUnit!=='boolean'||!id(a.economicUnit,10)))error('Invalid or duplicate independent parcel evidence.');
  evidence.set(a.apn,a);
 }
 return evidence;
}
export function rawLayoutRows(b,m,layouts=LAYOUTS){
 let s;try{s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);}catch{error('Delivered file encoding does not match reviewed layout.');}
 if(s.startsWith('\ufeff')||/[^\t\r\n\x20-\x7e\u00a0-\uffff]/.test(s)||/\r(?!\n)/.test(s))error('Unexpected byte or line framing in reviewed layout.');
 const lines=s.split(/\r?\n/);if(lines.at(-1)==='')lines.pop();
 if(lines.length!==m.expectedRows||sha(b)!==m.expectedSha256)error('Exact raw file hash or row count differs from independent receipt.');
 return lines.map(line=>{
  const c=line.split('|').map(x=>x.trim());
  if(c.length!==layouts[m.product].columns)error('Delivered record has wrong layout column count.');
  return {c,fingerprint:sha(line)};
 });
}
function parse(b,m){
 return rawLayoutRows(b,m).map(({c,fingerprint})=>{
  const apn=maricopaApn(c[1]);if(!apn||c[1].length>9)error('Delivered record has invalid exact APN.');
  if(m.product==='R117'){
   if(c[0]!==m.layout.countyId||!id(c[2],6))error('County code or improvement identity does not match reviewed layout.');
   // OccupNum, OccupRank and structural data are not PUCs. Keep only a private in-memory signature for component conflict checks.
   return {apn,component:c[2],fingerprint};
  }
  if(!id(c[0],10))error('Economic unit identity does not match reviewed layout.');
  const breakdown=c.slice(8,13).map(units),total=units(c[38]),puc=code(c[3])&&c[3].length<=4?c[3]:null;
  const verifiedTotal=total!==null&&breakdown.every(n=>n!==null)&&breakdown.reduce((a,b)=>a+b,0)===total?total:null;
  return {apn,component:c[0],puc,units:verifiedTotal,fingerprint};
 });
}
// Output can be imported by the existing assessor adapter only after a separately approved normalized receipt.
export function normalizeMaricopaRaw({dir,file,manifest,out,config,now=new Date().toISOString().slice(0,10)}){
 const gate=placeDecision(config,'maricopaOrigination','A principal has not recorded a decision on Maricopa assessor access; no file was read.');
 if(!gate.allowed)throw new Error(gate.reason);
 if(!d(now)||typeof dir!=='string'||insideRepo(dir)||[file,manifest,out].some(p=>typeof p!=='string'||insideRepo(p)||insideRepo(p,dir)))error('All files and data must be private; raw receipt and output must be outside both repository and OUTBOUND_DATA_DIR.');
 let m,manifestBytes;try{manifestBytes=readPrivateRawFile(manifest,8*1024*1024);m=JSON.parse(manifestBytes.toString('utf8'));}catch{error('Private source receipt is unreadable.');}
 const evidence=validate(m,now),raw=readPrivateRawFile(file,20*1024*1024),rows=parse(raw,m),parcels=new Map(),economics=new Map();
 let exactDuplicates=0,conflictingComponents=0,distinctComponents=0,verifiedUnitParcels=0,multiComponentParcels=0,ambiguousEconomicUnits=0;
 for(const row of rows){
  if(!parcels.has(row.apn))parcels.set(row.apn,new Map());
  const components=parcels.get(row.apn);
  if(!components.has(row.component)){components.set(row.component,new Map());distinctComponents++;}
  const variants=components.get(row.component);if(variants.has(row.fingerprint))exactDuplicates++;else variants.set(row.fingerprint,row);
  if(m.product==='R122'){if(!economics.has(row.component))economics.set(row.component,new Set());economics.get(row.component).add(row.apn);}
 }
 const normalized=[];
 for(const [apn,components] of [...parcels].sort(([a],[b])=>a.localeCompare(b))){
  if(components.size>1)multiComponentParcels++;
  const a=evidence.get(apn),variants=[...components.values()],conflicts=variants.filter(v=>v.size>1).length;
  conflictingComponents+=conflicts;
  let classCode=a&&Object.hasOwn(m.classMap,a.classCode)&&!conflicts?a.classCode:null,parcelState=a?.parcelState??'unknown',total=null;
  if(m.product==='R122'){
   const all=variants.flatMap(v=>[...v.values()]);
   if(all.some(r=>r.puc!==classCode))classCode=null;
   const x=all[0];
   if(classCode&&m.classMap[classCode]==='multifamily'&&parcelState==='active'&&components.size===1&&!conflicts&&a.singleParcelEconomicUnit===true&&a.economicUnit===x.component&&economics.get(x.component).size===1&&x.units!==null){total=x.units;verifiedUnitParcels++;}
  }
  normalized.push({apn,classCode,parcelState,units:total});
 }
 ambiguousEconomicUnits=[...economics.values()].filter(x=>x.size>1).length;
 const document={schema:1,countyFips:'04013',provenance:{product:m.product,taxYear:m.taxYear,asOf:m.asOf,rawSha256:m.expectedSha256,layoutSha256:m.layout.sha256,rawReceiptSha256:sha(manifestBytes),rawRows:rows.length,normalizedRows:normalized.length,offlineVerified:true,liveVerified:false},rows:normalized};
 const output=JSON.stringify(document,null,2)+'\n';
 try{writeFileSync(out,output,{flag:'wx',mode:0o600});}catch{error('Private normalized output could not be created exclusively.');}
 return {product:m.product,taxYear:m.taxYear,rawRows:rows.length,rawSha256:m.expectedSha256,layoutSha256:m.layout.sha256,normalizedSha256:sha(output),distinctParcels:normalized.length,distinctComponents,exactDuplicates,conflictingComponents,multiComponentParcels,ambiguousEconomicUnits,verifiedUnitParcels,unmappedParcels:normalized.filter(r=>r.classCode===null).length,unknownStateParcels:normalized.filter(r=>r.parcelState==='unknown').length,offlineVerified:true,liveVerified:false,imported:false};
}

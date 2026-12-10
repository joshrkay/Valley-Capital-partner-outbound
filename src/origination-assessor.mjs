// Arizona property census tracer bullets (#48, #53). Hand-delivered, approved normalized pilot files only.
// No network, no person/owner/address data; source activation cannot be achieved by an import.
// Identity is exact county + APN, not address/name; suffix clusters stay unresolved until independently verified.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { insideRepo } from './paths.mjs';
import { readJson, writeJson } from './store.mjs';
import { validYmd, text, UNREADABLE, placeDecision } from './place.mjs';
import { MULTIFAMILY_MIN_UNITS } from './sources/parcels/colorado.mjs';

export const MARICOPA_SNAPSHOT_REL = 'place/maricopa-origination/snapshot.json';
export const MARICOPA_COUNTY = '04013';
export const PINAL_COUNTY = '04021';
export const PINAL_SNAPSHOT_REL = 'place/pinal-origination/snapshot.json';
// Closed descriptors only: no untrusted county value can assemble a storage path, host or config key.
const MARICOPA = Object.freeze({fips:MARICOPA_COUNTY, name:'Maricopa', rel:MARICOPA_SNAPSHOT_REL, gate:'maricopaOrigination',
  kind:'maricopa_assessor_file', url:'https://www.mcassessor.maricopa.gov/faq/data_sales/'});
const PINAL = Object.freeze({fips:PINAL_COUNTY,name:'Pinal',rel:PINAL_SNAPSHOT_REL,gate:'pinalOrigination',
  kind:'pinal_assessor_file',url:'https://www.pinal.gov/565/CAMA-Data-Requests'});
const MAX_ROWS = 10000; // pilot subset only, never a claim of a complete assessor census
const MAX_FILE = 20 * 1024 * 1024;
const SECTORS = ['hospitality','multifamily','retail'];
const STATES = ['active','split','retired','unknown'];
const STATUSES = ['research-lead','needs-review','out-of-scope'];
const REASONS = ['conflicting-duplicate','parcel-split-or-retired','related-apns-unresolved','parcel-state-unknown','class-unmapped','units-unknown','below-multifamily-minimum','sector-out-of-scope'];
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && validYmd(s);
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const hasOwn = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const isSha = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const classCode = (v) => {
  const s = text(v,/^(?=.*\d)[A-Z0-9.-]{1,12}$/,{upper:true});
  return s===UNREADABLE ? null : s;
};
// Both counties' FAQs document 3+2+3 digits and an optional split letter.
// Preserve that letter; normalize separators only, never a numeric check digit (real layout not verified).
export function maricopaApn(v) {
  if(typeof v !== 'string') return null;
  const s=v.trim().toUpperCase();
  if(!/^[0-9A-Z .-]{8,16}$/.test(s)) return null;
  const canonical = s.replace(/[ .-]/g,'');
  return /^\d{8}[A-Z]?$/.test(canonical) ? canonical : null;
}
const sourceGate = (config,county) => placeDecision(config,county.gate,`A principal has not recorded a decision on ${county.name} assessor file access; no file was read.`);

function readPrivateFile(path, limit) {
  if(typeof path !== 'string' || insideRepo(path)) throw new Error('Assessor input must be a private file outside the repository.');
  try {
    const st=lstatSync(path);
    if(!st.isFile() || st.isSymbolicLink() || st.size>limit) throw new Error();
    const bytes=readFileSync(path);
    if(bytes.length>limit) throw new Error();
    return {bytes,value:JSON.parse(bytes.toString('utf8'))};
  } catch {
    throw new Error('Private assessor input is unreadable or exceeds the pilot file limit.');
  }
}
function checkManifest(m,county) {
  if(!isObject(m) || m.schema!==1 || m.countyFips!==county.fips || m.scope!=='pilot-sample' ||
     !isDate(m.asOf) || !isDate(m.classMapReviewedOn) || m.classMapReviewedOn<m.asOf ||
     !Number.isInteger(m.expectedRows) || m.expectedRows<1 || m.expectedRows>MAX_ROWS || !isSha(m.expectedSha256) ||
     !isObject(m.classMap) || Object.keys(m.classMap).length===0 || Object.keys(m.classMap).length>500 ||
     Object.entries(m.classMap).some(([k,v])=>classCode(k)!==k || ![...SECTORS,'out-of-scope'].includes(v))) {
    throw new Error('Assessor receipt or reviewed class map is invalid.');
  }
}
function normalizeRow(r) {
  const apn=maricopaApn(r?.apn);
  if(!apn) throw new Error('Assessor file has a row with an invalid APN; correct the authorized file before retrying.');
  const units=Number.isSafeInteger(r?.units) && r.units>=0 && r.units<=1e6 ? r.units : null;
  return {apn,code:classCode(r.classCode),units,state:STATES.includes(r.parcelState)?r.parcelState:'unknown'};
}
function classify(apn, normalized, groupSize, classMap,county) {
  const rows=[...new Map(normalized.map((row)=>[JSON.stringify(row),row])).values()];
  const classCodes=[...new Set(rows.map((r)=>r.code).filter(Boolean))].sort();
  const reasons=[];
  const one=rows.length===1 ? rows[0] : null;
  if(!one) reasons.push('conflicting-duplicate');
  if(rows.some((r)=>['split','retired'].includes(r.state))) reasons.push('parcel-split-or-retired');
  if(groupSize>1) reasons.push('related-apns-unresolved');
  if(rows.some((r)=>r.state==='unknown')) reasons.push('parcel-state-unknown');
  const mapped=one && hasOwn(classMap,one.code) ? classMap[one.code] : null;
  if(!mapped) reasons.push('class-unmapped');
  if(mapped==='multifamily' && one.units===null) reasons.push('units-unknown');
  const sector=SECTORS.includes(mapped)?mapped:null;
  let status='research-lead';
  if(reasons.length) status='needs-review';
  else if(mapped==='out-of-scope') {status='out-of-scope';reasons.push('sector-out-of-scope');}
  else if(mapped==='multifamily' && one.units<MULTIFAMILY_MIN_UNITS) {status='out-of-scope';reasons.push('below-multifamily-minimum');}
  return {id:`parcel:${county.fips}:${apn}`,apn,classCodes,sector,status,reasons,units:one?.units??null,parcelState:one?.state??'unknown'};
}

// Receipt is independently supplied by the principal before running; it checks the exact allowed file and row count.
// Count/hash agreement is offline reconciliation only. A fresh/live source comparison is still missing.
function importCounty({dir,file,manifest,config},county) {
  const gate=sourceGate(config,county);
  if(!gate.allowed) throw new Error(gate.reason);
  if(insideRepo(dir) || insideRepo(join(dir,county.rel))) throw new Error('Assessor snapshot must be stored outside the repository.');
  if([file,manifest].some(p=>typeof p!=='string'||insideRepo(p)||insideRepo(p,dir))) throw new Error('Assessor raw input and receipt must be outside both the repository and OUTBOUND_DATA_DIR.');
  const m=readPrivateFile(manifest,128*1024).value;
  checkManifest(m,county);
  const {bytes,value}=readPrivateFile(file,MAX_FILE);
  const digest=sha(bytes);
  if(digest!==m.expectedSha256 || !isObject(value) || value.schema!==1 || value.countyFips!==county.fips ||
     !Array.isArray(value.rows) || value.rows.length!==m.expectedRows) throw new Error('Offline assessor reconciliation failed: hash, row count, or county did not match the approved receipt.');
  const groups=new Map(), bases=new Map();
  for(const raw of value.rows) {
    const r=normalizeRow(raw);
    const list=groups.get(r.apn)??[];
    list.push(r); groups.set(r.apn,list);
    const base=r.apn.slice(0,8), baseIds=bases.get(base)??new Set();
    baseIds.add(r.apn);bases.set(base,baseIds);
  }
  const rows=[...groups.entries()].map(([apn,items])=>classify(apn,items,bases.get(apn.slice(0,8)).size,m.classMap,county)).sort((a,b)=>a.id.localeCompare(b.id));
  const counts={read:value.rows.length,distinct:rows.length,duplicate:value.rows.length-rows.length,leads:rows.filter((r)=>r.status==='research-lead').length,
    review:rows.filter((r)=>r.status==='needs-review').length,outOfScope:rows.filter((r)=>r.status==='out-of-scope').length,liveVerified:false};
  const snapshot={schema:1,countyFips:county.fips,asOf:m.asOf,scope:m.scope,source:{kind:county.kind,url:county.url,sha256:digest},
    reconciliation:{expectedRows:m.expectedRows,classMapReviewedOn:m.classMapReviewedOn,offlineVerified:true,liveVerified:false},counts,rows};
  const previous=readJson(join(dir,county.rel),null);
  if(previous && (!isDate(previous.asOf) || previous.asOf>snapshot.asOf)) throw new Error('Assessor snapshot date would replace newer or unreadable evidence.');
  writeJson(join(dir,county.rel),snapshot);
  return counts;
}

export const importMaricopa=args=>importCounty(args,MARICOPA);
export const importPinal=args=>importCounty(args,PINAL);

function readRow(r,county) {
  if(!isObject(r)||!maricopaApn(r.apn)||maricopaApn(r.apn)!==r.apn||r.id!==`parcel:${county.fips}:${r.apn}`||
     !Array.isArray(r.classCodes)||r.classCodes.some((c)=>classCode(c)!==c)||!STATUSES.includes(r.status)||!STATES.includes(r.parcelState)||
     !Array.isArray(r.reasons)||r.reasons.some((c)=>!REASONS.includes(c))||!(r.sector===null||SECTORS.includes(r.sector))||
     !(r.units===null||(Number.isSafeInteger(r.units)&&r.units>=0&&r.units<=1e6))) throw new Error('Stored assessor record is unreadable.');
  if(r.status==='research-lead' && (!SECTORS.includes(r.sector)||r.classCodes.length!==1||r.parcelState!=='active'||r.reasons.length||
      (r.sector==='multifamily'&&(r.units===null||r.units<MULTIFAMILY_MIN_UNITS)))) throw new Error('Stored assessor record is unreadable.');
  if(r.status==='needs-review'&&!r.reasons.length) throw new Error('Stored assessor record is unreadable.');
  // Only the allowlisted fields are projected, even if the stored object has extra fields.
  return {id:r.id,apn:r.apn,classCodes:r.classCodes,sector:r.sector,status:r.status,reasons:r.reasons,units:r.units,parcelState:r.parcelState};
}
function readCounty(dir,county) {
  const s=readJson(join(dir,county.rel),null);
  if(!s) return {sourcePresent:false,rows:[]};
  if(s.schema!==1||s.countyFips!==county.fips||!isDate(s.asOf)||s.scope!=='pilot-sample'||!isSha(s.source?.sha256)||
     !isDate(s.reconciliation?.classMapReviewedOn)||!Number.isInteger(s.reconciliation?.expectedRows)||
     s.reconciliation.offlineVerified!==true||s.reconciliation.liveVerified!==false||!Array.isArray(s.rows)||s.rows.length>MAX_ROWS) {
    throw new Error('Stored assessor snapshot is unreadable.');
  }
  const rows=s.rows.map(r=>readRow(r,county));
  if(new Set(rows.map(r=>r.apn)).size!==rows.length||s.reconciliation.expectedRows<rows.length||s.reconciliation.expectedRows>MAX_ROWS) throw new Error('Stored assessor snapshot is unreadable.');
  const counts={read:s.reconciliation.expectedRows,distinct:rows.length,duplicate:s.reconciliation.expectedRows-rows.length,leads:rows.filter(r=>r.status==='research-lead').length,
    review:rows.filter(r=>r.status==='needs-review').length,outOfScope:rows.filter(r=>r.status==='out-of-scope').length,liveVerified:false};
  return {sourcePresent:true,countyFips:county.fips,asOf:s.asOf,scope:s.scope,source:{kind:county.kind,url:county.url,sha256:s.source.sha256},
    reconciliation:{expectedRows:s.reconciliation.expectedRows,classMapReviewedOn:s.reconciliation.classMapReviewedOn,offlineVerified:true,liveVerified:false},counts,rows};
}

export const readMaricopa=dir=>readCounty(dir,MARICOPA);
export const readPinal=dir=>readCounty(dir,PINAL);

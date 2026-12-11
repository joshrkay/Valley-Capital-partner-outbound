// Manual, licensed-or-permitted aggregate benchmark evidence. No fetching or
// automation of publisher sources; no interpolation of property financials.
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readJson,writeJson } from './store.mjs';
import { loadRules } from './rules.mjs';

export const MARKET_EVIDENCE_REL='market-evidence/benchmarks.json';
export const STALE_DAYS=365; // proposed display-only review window, not a grade or scoring threshold
export const MARKET_CAVEAT='These are published aggregate benchmarks, not measurements of this property. Different reports can use different universes and definitions; no submarket boundary or property economics is inferred.';
export const METRICS=Object.freeze({
 hospitality:{ sale_price_per_key:['usd-per-key',0],occupancy:['share',0,1],adr:['usd-per-occupied-room-night',0],revpar:['usd-per-available-room-night',0],new_supply:['rooms',0] },
 multifamily:{ sale_price_per_unit:['usd-per-unit',0],vacancy:['share',0,1],asking_rent:['usd-per-unit-month',0],effective_rent:['usd-per-unit-month',0],net_absorption:['units'],new_supply:['units',0],cap_rate:['share',0,1],closed_sales:['transactions',0] },
 retail:{ sale_price_per_sf:['usd-per-sf',0],vacancy:['share',0,1],asking_rent:['usd-per-sf-year',0],effective_rent:['usd-per-sf-year',0],net_absorption:['square-feet'],new_supply:['square-feet',0],cap_rate:['share',0,1],closed_sales:['transactions',0] },
});

const ymd=(x)=>{
 if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x))return false;
 const date=new Date(x);return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===x;
};
const plain=(x,max)=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=max&&!/[\u0000-\u001f\u007f]/.test(x);
const publicLink=(x)=>plain(x,300)&&/^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}(?:\/[A-Za-z0-9_./%~-]*)?$/.test(x);
const bad=()=>{throw new Error('Market benchmark is invalid, unsupported, or not approved for internal manual use. Nothing was stored.');};
const asId=(v)=>createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,24);

function normalize(r,{rules,now}) {
 if(!r||typeof r!=='object'||!Object.hasOwn(METRICS,r.sector))bad();
 const metric=METRICS[r.sector][r.metric];
 if(!Array.isArray(metric)||r.unit!==metric[0]||typeof r.value!=='number'||!Number.isFinite(r.value)||
    (metric[1]!==undefined&&r.value<metric[1])||(metric[2]!==undefined&&r.value>metric[2])||Math.abs(r.value)>1e12)bad();
 if(['units','rooms','transactions','square-feet'].includes(r.unit)&&!Number.isInteger(r.value))bad();
 if(!plain(r.definition,400))bad();
 const m=rules.metros.metros.find(m=>m.cbsa===r.metro&&rules.buybox.metros.includes(m.cbsa));
 if(!m||!rules.buybox.sectors.include.includes(r.sector))bad();
 const s=r.scope;
 let scope;
 if(s?.kind==='metro'&&s.code===m.cbsa)scope={kind:'metro',code:m.cbsa};
 else if(s?.kind==='county'&&Object.hasOwn(m.counties??{},s.code))scope={kind:'county',code:s.code};
 else if(s?.kind==='zip'&&/^[0-9]{5}$/.test(s.code??''))scope={kind:'zip',code:s.code};
 else if(s?.kind==='named-submarket'&&plain(s.name,120))scope={kind:'named-submarket',name:s.name};
 else bad();
 const p=r.period, src=r.source, a=src?.approval;
 if(!ymd(now)||!ymd(p?.start)||!ymd(p?.end)||p.start>p.end||p.end>now||!ymd(src?.retrievedOn)||src.retrievedOn<p.end||src.retrievedOn>now)bad();
 // Internal-use rights must have actually been checked by a named principal. The importer performs no source access and does not adjudicate rights.
 if(!plain(src.publisher,120)||!plain(src.title,240)||!publicLink(src.url)||!plain(a?.by,120)||!ymd(a?.on)||a.on<src.retrievedOn||a.on>now||a.internalUse!==true||a.method!=='manual')bad();
 const period={start:p.start,end:p.end};
 const source={publisher:src.publisher,title:src.title,url:src.url,retrievedOn:src.retrievedOn,
   approval:{by:a.by,on:a.on,internalUse:true,method:'manual'}};
 const identity={sector:r.sector,metro:r.metro,scope,metric:r.metric,unit:r.unit,definition:r.definition,period,
   publisher:source.publisher,url:source.url};
 return {id:asId(identity),sector:r.sector,metro:r.metro,scope,metric:r.metric,unit:r.unit,definition:r.definition,period,source,value:r.value};
}

export function importMarketEvidence({dir,records,by,now=new Date().toISOString().slice(0,10),rules=loadRules()}) {
 if(!plain(by,120)||!Array.isArray(records)||!records.length||records.length>1000||!ymd(now))bad();
 // Validate the entire proposed input before reading/writing the private evidence file.
 const normalized=records.map(r=>normalize(r,{rules,now}));
 const path=join(dir,MARKET_EVIDENCE_REL),existing=readJson(path,null);
 if(existing!==null&&(!Array.isArray(existing.records)||existing.schema!==1))bad();
 const map=new Map();
 for(const stored of existing?.records??[]) {
   const r=normalize(stored,{rules,now});
   if(r.id!==stored.id||map.has(r.id)||!plain(stored.importedBy,120)||!ymd(stored.importedOn)||stored.importedOn>now)bad();
   map.set(r.id,{...r,importedBy:stored.importedBy,importedOn:stored.importedOn});
 }
 let added=0;
 for(const r of normalized) {
   const prior=map.get(r.id);
   if(prior) {
     if(prior.value!==r.value||prior.source.title!==r.source.title)throw new Error('A benchmark with the same source, scope and period conflicts with stored evidence. Nothing was stored.');
     continue;
   }
   map.set(r.id,{...r,importedBy:by,importedOn:now});added++;
 }
 if(added)writeJson(path,{schema:1,records:[...map.values()].sort((a,b)=>a.id.localeCompare(b.id))});
 return {added,unchanged:normalized.length-added,total:map.size};
}

const matches=(scope,p)=>scope.kind==='metro'||
 (scope.kind==='county'&&scope.code===p.countyFips)||
 (scope.kind==='zip'&&scope.code===p.zip); // named submarkets are never guessed from a ZIP or city
const status=(end,now)=>(Date.parse(now)-Date.parse(end))/86400000>STALE_DAYS?'stale':'current';

export function marketEvidenceFor({row,stored,now=new Date().toISOString().slice(0,10),rules=loadRules()}) {
 if(!ymd(now))bad();
 const present=stored!==null&&stored!==undefined;
 if(present&&(!Array.isArray(stored.records)||stored.schema!==1))bad();
 const records=[];
 for(const r of stored?.records??[]) {
   const n=normalize(r,{rules,now});
   if(n.id!==r.id)bad();
   records.push(n);
 }
 return {sourcePresent:present,caveat:MARKET_CAVEAT,staleAfterDays:STALE_DAYS,properties:row.properties.map(p=>{
   const relevant=records.filter(r=>r.metro===p.metro&&r.sector===p.sector);
   const benchmarks=relevant.filter(r=>matches(r.scope,p)).map(r=>({
     ...r,source:{...r.source,approval:{internalUse:true,method:'manual',on:r.source.approval.on}},
     status:status(r.period.end,now),
   })).sort((a,b)=>b.period.end.localeCompare(a.period.end)||a.id.localeCompare(b.id));
   const current=new Set(benchmarks.filter(x=>x.status==='current').map(x=>x.metric));
   return {metro:p.metro,sector:p.sector,benchmarks,unmatchedScopeCount:relevant.length-benchmarks.length,
     missing:Object.keys(METRICS[p.sector]??{}).filter(m=>!current.has(m))};
 })};
}

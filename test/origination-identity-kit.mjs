import { mkdirSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { writeJson } from '../src/store.mjs';
import { MARICOPA_SNAPSHOT_REL,PINAL_SNAPSHOT_REL } from '../src/origination-assessor.mjs';
import { importRecordedDebt,importPinalRecordedDebt } from '../src/origination-recorded-debt.mjs';
export const identityToday='2026-12-10';
export const identityConfig={place:Object.fromEntries(['maricopaOrigination','maricopaRecordedDebt','pinalOrigination','pinalRecordedDebt'].map(k=>[k,{enabled:true,decided:"A principal's decision of 2026-12-10: invented offline fixture only."}]))};
export const identityLoan='cmbs:1111111:3';
export const identityGroups=[
 {countyFips:'04013',apns:['11111111'],sector:'hospitality',instrumentRefs:['recorder:04013:ROOT-1'],secPropertyIndex:0},
 {countyFips:'04021',apns:['11111111'],sector:'hospitality',instrumentRefs:['recorder:04021:ROOT-1'],secPropertyIndex:1},
];
export function evidenceFor(loanRef,groups){
 return [0,1].map(i=>({sourceId:i?'source-independent':'source-primary',reference:i?'INDEPENDENT-DOC':'PRIMARY-DOC',
  sha256:(i?'b':'a').repeat(64),kind:i?'independent-title-review':loanRef.startsWith('cmbs:')?'servicer-collateral-schedule':'recorded-instrument',
  asOf:'2026-12-09',retrievedOn:'2026-12-09',verifiedBy:i?'Invented Independent Reviewer':'Invented Primary Reviewer',rights:{approvedBy:'Invented Principal',approvedOn:'2026-12-09',internalUse:true,manual:true,reference:i?'RIGHTS-2':'RIGHTS-1'},loanRef,groups}));
}
export function setupIdentity(root,{loan=identityLoan,groups=identityGroups}={}){
 const dir=join(root,'data');mkdirSync(dir,{recursive:true});
 const bank='Invented Fixture Bank';
 writeJson(join(dir,'sources/fdic/institutions.json'),{'9001':{NAME:bank,CERT:9001,STALP:'AZ'}});
 for(const [county,rel,imp] of [['04013',MARICOPA_SNAPSHOT_REL,importRecordedDebt],['04021',PINAL_SNAPSHOT_REL,importPinalRecordedDebt]]){
  const assessorHash=(county==='04013'?'a':'b').repeat(64);
  writeJson(join(dir,rel),{schema:1,countyFips:county,asOf:'2026-12-01',scope:'pilot-sample',source:{sha256:assessorHash},
   reconciliation:{expectedRows:2,classMapReviewedOn:'2026-12-10',offlineVerified:true,liveVerified:false},rows:['11111111','22222222'].map(apn=>({id:`parcel:${county}:${apn}`,apn,classCodes:['TEST1'],sector:'hospitality',status:'research-lead',reasons:[],units:null,parcelState:'active'}))});
  const documents=[{documentNumber:'ROOT-1',documentType:'deed_of_trust',dates:{recorded:'2020-01-01'},property:{apn:'11111111'},parties:[{role:'lender',name:bank},{role:'beneficiary',name:bank}],amounts:{originalPrincipal:{value:3000000,basis:'document'}}},
   {documentNumber:'ROOT-2',documentType:'deed_of_trust',dates:{recorded:'2020-01-02'},property:{apn:'22222222'},parties:[{role:'beneficiary',name:bank}]}];
  const file=join(root,`recorder-${county}.json`),manifest=join(root,`receipt-${county}.json`),bytes=JSON.stringify({schema:1,countyFips:county,documents});
  writeFileSync(file,bytes);writeFileSync(manifest,JSON.stringify({schema:1,countyFips:county,asOf:'2026-12-10',scope:'pilot-sample',expectedRows:documents.length,expectedSha256:createHash('sha256').update(bytes).digest('hex'),assessorSha256:assessorHash}));
  imp({dir,file,manifest,config:identityConfig});
 }
 const [,cik,assetNumber]=loan.split(':');
 writeJson(join(dir,'sources/edgar/loans.json'),{[loan]:{key:loan,cik,assetNumber,assetLevel:true,period:'2026-12-01',balance:7150000,originalBalance:9000000,
 paymentStatus:{code:'3'},specialServicingSince:'2026-09-30',specialServicer:'Invented Servicer LLC',specialServicerMatched:true,
 properties:groups.map(g=>({name:'Invented Collateral',state:'AZ',sector:g.sector,metro:{cbsa:'38060'},county:g.countyFips==='04013'?'Maricopa':'Pinal'})),
 _source:{source:'edgar',endpoint:'ABS-EE 0001111111-26-000001 exh_102.xml',fetchedAt:'2026-12-09T00:00:00Z'}}});
 return {root,dir};
}

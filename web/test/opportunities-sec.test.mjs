import test from 'node:test';
import assert from 'node:assert/strict';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { opportunitiesData } from '../lib/opportunities-pages.mjs';

test('principal receives reported loan and financial evidence, but an unauthorized caller does not', async () => {
  const fake = fakePostgrest({principals:['reviewer@example.test']});
  const path = 'sources/edgar/loans.json', key = 'cmbs:1111111:9';
  fake.docs.set(path,{path,kind:'json',body:{[key]:{
    key,cik:'1111111',assetNumber:'9',assetLevel:true,period:'2026-10-31',
    balance:7145000,paymentStatus:{code:'2',label:'60 to 89 days delinquent'},
    properties:[{name:'Invented Collateral',metro:{cbsa:'38060'},sector:'hospitality',
      reportedFinancials:{noiUsd:512000,statementFrom:'2026-01-01',statementTo:'2026-09-30',physicalOccupancyFraction:.71,dscrNoi:.9},
      securitizationFinancials:{noiUsd:1230000,noiMethod:'UW'}}],
    _source:{source:'edgar',endpoint:'ABS-EE 0001111111-26-000001 exh_102.xml',fetchedAt:'2026-11-01T00:00:00Z'}
  }},text:null,version:1});
  const data = (email) => opportunitiesData({denied:false,client:platformClient({url:'https://example-project.supabase.test',key:'anon-key',accessToken:`user:${email}`,fetchImpl:fake.fetchImpl})});
  const result = await data('reviewer@example.test');
  assert.equal(result.kind,'ok');
  const [lead] = result.d.rows;
  assert.equal(lead.status,'research-lead');
  assert.equal(lead.reportedLoan.paymentStatus.code,'2');
  assert.equal(lead.reportedLoan.outstandingBalanceUsd,7145000);
  assert.equal(lead.properties[0].reportedFinancials.noiUsd,512000);
  assert.equal(lead.properties[0].securitizationFinancials.noiUsd,1230000);
  assert.ok(!fake.calls.some(c=>c.path.includes('flush_uow')));
  const denied = await data('unauthorized@example.test');
  assert.doesNotMatch(JSON.stringify(denied), /7145000|512000|1230000|Invented Collateral/);
});

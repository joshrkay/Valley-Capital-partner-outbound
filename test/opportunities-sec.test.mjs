// Synthetic filings only. Exercise the source run -> stored opportunity discovery interface.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir } from './kit.mjs';
import { join } from 'node:path';
import { readJson, writeJson, readJsonl } from '../src/store.mjs';
import { discoverOpportunities } from '../src/opportunities.mjs';
import { fakeSec, EX102 } from './edgar-fake.mjs';
import { loadRules } from '../src/rules.mjs';
import { runEdgar, edgarPaths } from '../src/sources/edgar.mjs';
import { readOpportunities } from '../src/opportunities.mjs';
import { verifyEdgar } from '../src/sources/verify.mjs';

const rules = loadRules();
const run = async (dir, ex102) => {
  const fake = fakeSec({ ex102 });
  const result = await runEdgar({dir, metros: rules.metros, buybox: rules.buybox,
    sec: { ...rules.config.sec, userAgent: 'Example Firm ops@example.test', minIntervalMs: 0,
      knownSpecialServicers: ['Example Special Servicing LLC'] },
    fetchImpl: fake.fetchImpl, now: new Date('2026-11-13T12:00:00Z'), sleep: async () => {}});
  assert.equal(result.outcome, 'ok');
  return readOpportunities(dir).rows;
};

const financials = `<mostRecentFinancialsStartDate>01-01-2026</mostRecentFinancialsStartDate>
<mostRecentFinancialsEndDate>06-30-2026</mostRecentFinancialsEndDate>
<mostRecentNetOperatingIncomeAmount>155000.00</mostRecentNetOperatingIncomeAmount>
<netOperatingIncomeNetCashFlowCode>CREFC</netOperatingIncomeNetCashFlowCode>
<mostRecentDebtServiceCoverageNetOperatingIncomePercentage>1.12</mostRecentDebtServiceCoverageNetOperatingIncomePercentage>
<netOperatingIncomeSecuritizationAmount>850000.00</netOperatingIncomeSecuritizationAmount>
<financialsSecuritizationDate>12-31-2020</financialsSecuritizationDate>
<netOperatingIncomeNetCashFlowSecuritizationCode>UW</netOperatingIncomeNetCashFlowSecuritizationCode>`;

test('principal sees reported operating-statement economics distinctly from underwriting at securitization', async () => {
  const [row] = await run(makeDir(), EX102.replace('<largestTenant>', financials + '<largestTenant>'));
  const p = row.properties[0];
  assert.equal(p.reportedFinancials.noiUsd, 155000);
  assert.equal(p.reportedFinancials.statementFrom, '2026-01-01');
  assert.equal(p.reportedFinancials.statementTo, '2026-06-30');
  assert.equal(p.reportedFinancials.noiMethod, 'CREFC');
  assert.equal(p.reportedFinancials.physicalOccupancyFraction, .81);
  assert.equal(p.reportedFinancials.occupancyAsOf, null, 'financial statement dates do not date occupancy');
  assert.equal(p.reportedFinancials.dscrNoi, 1.12);
  assert.equal(p.reportedFinancials.dscrNcf, .92);
  assert.deepEqual(p.securitizationFinancials, { noiUsd: 850000, statementAsOf: '2020-12-31', noiMethod: 'UW' });
  assert.equal(p.projectedFinancials, null);
});

test('principal sees one loan-level balance for portfolio collateral with reported distress, not a verified current status', async () => {
  const rows = await run(makeDir(), EX102.replace('<propertyCity>Boston</propertyCity><propertyState>MA</propertyState><propertyZip>2110</propertyZip><propertyCounty>Suffolk</propertyCounty><propertyTypeCode>RT',
    '<propertyCity>Phoenix</propertyCity><propertyState>AZ</propertyState><propertyZip>85001</propertyZip><propertyCounty>Maricopa</propertyCounty><propertyTypeCode>RT'));
  const first = rows.find((r) => r.id.endsWith(':1'));
  assert.deepEqual(first.reportedLoan, {
    reportedAsOf: '2026-10-13',
    originalPrincipalUsd: 25000000,
    outstandingBalanceUsd: 24100000,
    originalMaturity: '2027-11-06',
    modifiedMaturity: null,
    paymentStatus: {code:'3', label:'90 or more days delinquent'},
    workoutStrategies: [{code:'5', label:'Note sale'}],
    specialServicingSince: '2026-06-02',
    returnedToMasterOn: null,
    specialServicing: 'reported in special servicing',
  });
  assert.equal(first.status, 'research-lead');
  assert.ok(first.unknowns.includes('loan status'), 'reported status does not establish current status');
  const portfolio = rows.find((r) => r.id.endsWith(':4'));
  assert.equal(portfolio.properties.length, 2);
  assert.equal(portfolio.reportedLoan.outstandingBalanceUsd, 24100000);
  assert.ok(portfolio.properties.every((p) => !('balance' in p) && !('reportedLoan' in p)));
  assert.equal(portfolio.reportedLoan.specialServicing, 'reported returned to master');
  assert.deepEqual(portfolio.properties[0].reportedStatus, {code:'6', label:'Same as at securitization'});
  assert.equal(portfolio.properties[1].reportedStatus, null);
});

test('invalid or missing evidence remains unknown; changes do not leak collateral or financials into the change log', async () => {
  const dir = makeDir();
  const before = EX102.replace('<largestTenant>', financials + '<largestTenant>');
  await run(dir, before);
  const after = before.replace('155000.00', 'not-an-amount').replace('06-30-2026', '02-31-2026')
    .replace('<mostRecentPhysicalOccupancyPercentage>.81', '<mostRecentPhysicalOccupancyPercentage>1.25')
    .replace('<mostRecentDebtServiceCoverageNetOperatingIncomePercentage>1.12', '<mostRecentDebtServiceCoverageNetOperatingIncomePercentage>invalid')
    .replace('<reportPeriodEndActualBalanceAmount>24100000.00', '<reportPeriodEndActualBalanceAmount>unknown');
  const [row] = await run(dir, after);
  assert.equal(row.properties[0].reportedFinancials.noiUsd, null);
  assert.equal(row.properties[0].reportedFinancials.statementTo, null);
  assert.equal(row.properties[0].reportedFinancials.physicalOccupancyFraction, null);
  assert.equal(row.properties[0].reportedFinancials.dscrNoi, null);
  assert.equal(row.reportedLoan.outstandingBalanceUsd, null);
  const change = readJsonl(join(dir, 'sources', 'changes.jsonl')).find((c) => c.field === 'properties');
  assert.equal(change.old, '[context only: not logged]');
  assert.equal(change.new, '[context only: not logged]');
  assert.doesNotMatch(JSON.stringify(change), /155000|Example Apartments/);
});

test('previously stored CMBS records retain what they disclosed, without inventing dates or DSCR basis', () => {
  const key = 'cmbs:123456:1';
  const loan = {
    key, cik:'123456', assetNumber:'1', assetLevel:true, period: '2026-10-13',
    properties:[{metro:{cbsa:'38060'}, city:'Phoenix', state:'AZ', sector:'retail',
      noi:0, occupancy:0, dscr:0.55}],
    balance:1000000, originalBalance:2000000, paymentStatus:{code:'0',label:'Current'},
    _source:{source:'edgar',endpoint:'ABS-EE 0000123456-26-000001 exh_102.xml'}
  };
  const [row] = discoverOpportunities({loans:{[key]:loan}}).rows;
  const financial = row.properties[0].reportedFinancials;
  assert.equal(financial.noiUsd, 0);
  assert.equal(financial.physicalOccupancyFraction, 0);
  assert.equal(financial.statementFrom, null);
  assert.equal(financial.statementTo, null);
  assert.equal(financial.dscrNoi, null);
  assert.equal(financial.dscrNcf, null);
  assert.equal(financial.dscrUnspecifiedBasis, .55);
  assert.equal(row.reportedLoan.specialServicing, null);
  assert.equal(row.reportedLoan.paymentStatus.label, 'Current');
});

test('authorized verification seam independently compares stored single-property financial and loan facts to filing tags', async () => {
  const dir = makeDir();
  const xml = EX102.replace('<largestTenant>', financials + '<largestTenant>');
  await run(dir, xml);
  const verify = async () => (await verifyEdgar({dir, sec: {...rules.config.sec,
    userAgent:'Example Firm ops@example.test', minIntervalMs:0}, fetchImpl:fakeSec({ex102:xml}).fetchImpl, sleep:async () => {}}))
    .checks.find((c) => c.id === 'edgar.financials');
  assert.equal((await verify()).ok, true);
  const path = edgarPaths(dir).loans;
  const stored = readJson(path);
  stored['cmbs:1000001:1'].properties[0].reportedFinancials.noiUsd = 155001;
  stored['cmbs:1000001:1'].balance = 24100001;
  writeJson(path, stored);
  const result = await verify();
  assert.equal(result.ok, false);
  assert.equal(result.detail.fieldsDifferent, 2);
  assert.doesNotMatch(JSON.stringify(result), /155001|Example Apartments/);
});

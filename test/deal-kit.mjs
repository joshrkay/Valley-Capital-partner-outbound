// Shared invented deals for the deal tests. Every name, street and number is made up and distinctive, so a leak is easy to spot.
export const TODAY = '2026-12-10';
export const S = (value, o = {}) => ({ value, source: o.source ?? 'principal_estimate', asOf: o.asOf ?? '2026-12-01', rowId: o.rowId ?? null });
const ov = (value, by = 'Pat Example') => ({ value, source: 'principal_estimate', by, at: '2026-12-02T10:00:00.000Z' });
export const OV = ov;

const base = (id) => ({ id, schema: 1, createdAt: '2026-12-01T10:00:00.000Z', createdBy: 'Pat Example', updatedAt: '2026-12-01T10:00:00.000Z', updatedBy: 'Pat Example', startedFrom: null, runCount: 0, latest: null, overrides: {} });

// Worked example 1: a 100-key hotel in Austin, Texas. The bank's payoff figure is given, so a sale is not capped by the balance.
export const hotel = () => ({
  ...base('deal-0a1b2c3d4e'),
  property: { type: 'hospitality', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville', state: 'TX', metro: '12420', size: S(100), yearBuilt: S(1998) },
  loan: { balance: S(9000000), owed: S(9600000), rate: S(0.065), interestOnly: false },
  income: { noi: S(1200000), revpar: S(95) },
  overrides: { currentAmortYears: ov(25), refiAmortYears: ov(25) },
});
// Worked example 2: a 200-unit apartment building in Denver, Colorado. No payoff figure, so a sale is capped at the balance.
export const apartments = () => ({
  ...base('deal-1b2c3d4e5f'),
  property: { type: 'multifamily', name: 'Quillon Test Apartments', street: '200 Sample Avenue', city: 'Anytown', state: 'CO', metro: '19740', size: S(200) },
  loan: { balance: S(12000000), rate: S(0.045), interestOnly: false },
  income: { noi: S(900000) },
  overrides: { fcMarketingMonths: ov(6) },
});
// Worked example 3: a 200,000 square foot retail centre in Phoenix, Arizona. No payoff figure, so a sale is capped at the balance.
export const retail = () => ({
  ...base('deal-2c3d4e5f6a'),
  property: { type: 'retail', name: 'Marigold Test Plaza', street: '300 Invented Road', city: 'Sampleton', state: 'AZ', metro: '38060', size: S(200000) },
  loan: { balance: S(6000000), rate: S(0.06), interestOnly: false },
  income: { noi: S(600000) },
  overrides: { fcMarketingMonths: ov(9) },
});
export const LEAKS = ['Zephyr Test Hotel', 'Quillon Test Apartments', 'Marigold Test Plaza', '100 Example Street', '200 Sample Avenue', '300 Invented Road', 'Testville', 'Anytown', 'Sampleton'];

// ---- Grade fixtures (U2a). Invented; today is 2026-12-10 and every rule value is its placeholder. ----------------------------------------------------
// A hotel held by a bank: 100 keys, built 1998, Austin; owed $9,600,000 on a $9,000,000 balance at 6.5 percent; 90 days late, first lien, matures in 6 months.
export const gradeHotel = () => ({
  id: 'deal-0a1b2c3d4e', schema: 1, createdAt: '2026-12-01T10:00:00.000Z', createdBy: 'Pat Example', updatedAt: '2026-12-01T10:00:00.000Z', updatedBy: 'Pat Example', startedFrom: null, runCount: 0, latest: null, overrides: {},
  property: { type: 'hospitality', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville', state: 'TX', metro: '12420', size: S(100, { source: 'broker' }), yearBuilt: S(1998, { source: 'public_record' }) },
  loan: { balance: S(9000000, { source: 'bank_tape' }), owed: S(9600000, { source: 'bank_tape' }), rate: S(0.065, { source: 'bank_tape' }), maturity: S('2027-06-30', { source: 'bank_tape' }), paymentStatus: S('late_90_plus', { source: 'bank_tape' }),
    lien: S('first', { source: 'bank_tape' }), fdicCert: S('99999'), holderKind: 'bank', interestOnly: false },
  income: { noi: S(1200000, { source: 'broker' }), occupancy: S(0.68, { source: 'broker' }) },
});
export const gradeHotelComps = () => ({ properties: 12, occupancy: { n: 10, suppressed: false, median: 0.74, q1: 0.7, q3: 0.8 } });
export const gradeHotelBank = () => ({ key: 'fdic:99999', tier: 'B', score: 38.5, distress: 18, fit: 12, timing: 8.5, provisional: true, period: '20260930', filtered: false });
// An apartment building started from a CMBS row (so held by a trust): 120 units, built 2004, Denver; matured, not paying; no total owed figure.
export const gradeApartments = () => ({
  id: 'deal-1b2c3d4e5f', schema: 1, createdAt: '2026-12-01T10:00:00.000Z', createdBy: 'Pat Example', updatedAt: '2026-12-01T10:00:00.000Z', updatedBy: 'Pat Example', startedFrom: { kind: 'cmbs', rowId: 'cmbs:1234567:7' }, runCount: 0, latest: null, overrides: {},
  property: { type: 'multifamily', name: 'Quillon Test Apartments', street: '200 Sample Avenue', city: 'Anytown', state: 'CO', metro: '19740', size: S(120, { source: 'public_record', rowId: 'cmbs:1234567:7' }), yearBuilt: S(2004, { source: 'public_record' }) },
  loan: { balance: S(14000000, { source: 'cmbs_filing', rowId: 'cmbs:1234567:7' }), rate: S(0.0525, { source: 'cmbs_filing', rowId: 'cmbs:1234567:7' }), maturity: S('2026-03-31', { source: 'cmbs_filing', rowId: 'cmbs:1234567:7' }),
    paymentStatus: S('matured_nonperforming', { source: 'cmbs_filing', rowId: 'cmbs:1234567:7' }), lien: S('first'), holderKind: 'trust', interestOnly: false },
  income: { noi: S(1150000, { source: 'cmbs_filing', rowId: 'cmbs:1234567:7' }), occupancy: S(0.91, { source: 'cmbs_filing', rowId: 'cmbs:1234567:7' }) },
});
export const gradeApartmentsComps = () => ({ properties: 4, occupancy: { n: 4, suppressed: true, median: null, q1: null, q3: null } });

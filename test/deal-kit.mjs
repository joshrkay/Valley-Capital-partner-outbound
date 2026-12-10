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

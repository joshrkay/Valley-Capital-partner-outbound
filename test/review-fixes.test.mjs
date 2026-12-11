// Regression tests for defects a review found in the agent team (December 2026). Each one is a case where the code used to return
// a confident wrong answer. Invented data only; a throwaway folder outside the repository; no network and no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, existsSync } from 'node:fs';
import { makeDir } from './kit.mjs';
import { classifyT12Line } from '../src/dataroom-parse.mjs';
import { parseRentRoll } from '../src/dataroom-rentroll.mjs';
import { openDataRoom, registerDocument } from '../src/dataroom.mjs';
import { checkFigures } from '../src/uw-panel-table.mjs';
import { threadPath } from '../src/graph/checkpoint.mjs';
import { world, start, answer, CHASE } from './graph-kit.mjs';

const AS_OF = '2026-12-10';

test('a T-12 with no section headings: a cost whose label also reads as revenue is never booked as revenue', () => {
  const category = (label) => classifyT12Line(label).category;
  for (const label of ['Rooms Payroll', 'Room Supplies', 'Food & Beverage Expense', 'Rent Expense', 'Parking Expense', 'Food Cost']) assert.equal(category(label), 'opex', label);
  // Nothing in the label settles it: unclassified, which withholds NOI until a principal reads the line.
  for (const label of ['Rental Property Insurance', 'Sales Tax', 'Ground Rent']) assert.equal(category(label), 'unclassified', label);
  for (const label of ['Room Revenue', 'Rental Income', 'Utility Reimbursement', 'Tax Recoveries', 'Parking Income']) assert.equal(category(label), 'revenue', label);
  for (const label of ['Real Estate Taxes', 'Insurance', 'Management Fee']) assert.equal(category(label), 'opex', label);
  // With section headings, the section still decides.
  assert.equal(classifyT12Line('Rental Property Insurance', 'expense').category, 'opex');
});

test('a rent roll with no status column: a unit with no tenant and no rent is vacant, not occupied', () => {
  const roll = ['Unit,Monthly Rent', '101,1200', '102,', '103,1250', '104,'].join('\n');
  const rr = parseRentRoll(roll, 'csv', { sector: 'multifamily', asOfDate: AS_OF });
  assert.deepEqual(rr.units.map((u) => u.vacant), [false, true, false, true]);
  assert.ok(!rr.flags.some((f) => f.code === 'occupied_no_rent'));
});

test('the panel refuses a figure it cannot check: magnitudes and percentages written without $ or %', () => {
  const allowed = { dollars: [4200000], percents: [9] };
  assert.equal(checkFigures({ text: 'The claim is $4,200,000 and the yield is 9%.', allowed }).usable, true);
  for (const text of ['Worth about 4.2 million today.', 'Roughly 1,250,000 dollars of liens.', 'A 9 percent yield.', 'It trades at a 7.5 cap.', 'Eleven million of debt.', 'Spread of 250 bps.']) {
    const res = checkFigures({ text, allowed });
    assert.equal(res.usable, false, text);
    assert.equal(res.unverifiedNumbers.length, 1, text);
  }
});

test('a file named .pdf that is not a PDF is not registered, so it is never sent to a model', () => {
  const dir = makeDir();
  const files = makeDir();
  openDataRoom({ dir, dealId: 'deal-one', sector: 'multifamily', metro: 'Phoenix', by: 'Pat Example' });
  const fake = join(files, 'notes.pdf');
  writeFileSync(fake, 'plain text with an invented figure');
  assert.throws(() => registerDocument({ dir, dealId: 'deal-one', file: fake, kind: 'appraisal', by: 'Pat Example' }), /not a PDF file/);
});

test('one answer at a time per thread: a second answer while the first runs is refused, and the lock is released after', async () => {
  const w = world();
  await start(w);
  const results = await Promise.allSettled([answer(w, 'gate_chase', CHASE), answer(w, 'gate_chase', { ...CHASE, submarket: 'Tempe' })]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.match(results.find((r) => r.status === 'rejected').reason.message, /already running an answer/);
  assert.equal(existsSync(`${threadPath(w.dir, 'thread-one')}.lock`), false);
  const view = results.find((r) => r.status === 'fulfilled').value;
  assert.equal(view.activity.filter((a) => a.node === 'outreach').length, 1);
});

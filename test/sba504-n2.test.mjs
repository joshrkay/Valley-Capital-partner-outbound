// Third review of the SBA 504 source and the brand route: the person rule (N8) must keep banks as banks. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/sba504.mjs';

const P = S.lenderPolicy({ institutions: {}, aliases: {} });

test('N8: a bank whose name ends in a trust word is not a person (the remainder after stripping is never judged alone)', () => {
  for (const n of ['EXAMPLE BANKING AND TRUST', 'ELM VALLEY BK & TRUST', 'EXAMPLERS & TRADERS TRUST', 'ELM STREET TRUST', 'EXAMPLE BK, BRANCH 47',
    'Example Bank & Trust', 'Example Bank and Trust', 'Example Savings and Loan Trust', 'Example BKG Trust 2', 'Example S&L Trust', 'Example FCU 12', 'Example National Association, Trustee',
    'Example N.A. 3', 'Elm Valley BK', 'Elm Valley BNK', 'Elm Valley NATL', 'Elm Valley FCU', 'Example Bancorp Trust 1', 'Example Federal Credit Union 12', 'Example Bank, as Trustee', 'EXAMPLE BANKING AND TRUST', 'ELM VALLEY BK & TRUST', 'EXAMPLERS & TRADERS TRUST', 'EXAMPLE BK, BRANCH 47', 'Example Banks of Anytown', 'Bankers Example Trust Company', 'Examplers and Traders']) {
    assert.equal(P.personLike(n), false, n);
    assert.equal(P.isPerson(n), false, n);
    assert.equal(P.filterIsPerson(n), false, n);
  }
});

test('N8: a person with a trust, trustee or estate word, or a trailing number, is still withheld', () => {
  for (const n of ['Pat Example, Trustee', 'Pat Example Living Trust', 'Pat Example Family Trust', 'Pat Example, Estate', 'Pat Example 2', 'Pat Example TTEE', 'Pat Example, Successor Trustee',
    'Pat Example Family Trust dated 1/2/2003', 'The Pat Example Living Trust', 'Pat Example Trust #2']) {
    assert.equal(P.personLike(n), true, n);
    assert.equal(P.isPerson(n), true, n);
    assert.equal(S.lenderShown(n), '(a person named as lender: name withheld)', n);
  }
});

test('N8: the false negatives the review listed are withheld', () => {
  for (const n of ['Estate of Pat Example', 'The Estate of Pat Example', 'Trustee of the Pat Example Trust', 'Successor Trustee of the Pat Example Family Trust', 'Pat Example Revocable Trust',
    'Pat Example TTEE', 'Pat and Sam Example', 'Pat Example 1998 Trust', 'Pat Example Trust 1998', 'Pat Example Revocable Trust dated 2003']) {
    assert.equal(P.personLike(n), true, n);
  }
});

test('N8: a bare trailing number of four figures after a name that is not a person is not a person', () => {
  for (const n of ['Pat Example 1234', 'Example Holdings 1234', 'Example Trust Company', 'Example Holdings Trust', 'Example Trust']) assert.equal(P.personLike(n), false, n);
});

test('N8: a name cut at "&", "and" or a comma by a stripped tail is never a person', () => {
  for (const n of ['Elm Valley Partners & Trust', 'Elm Valley Services and Trust']) {
    const cut = S.withoutTail(n);
    assert.ok(cut.length, n);
    assert.equal(P.personLike(n), false, n);
  }
});

test('N8: a surname that is a bank word is still a person; a bank word counts only where it cannot be a surname', () => {
  for (const n of ['Pat Banks', 'Pat Bancroft', 'Pat Banker', 'Pat Thrift', 'Sam Traders', 'BK Example', 'Pat Banks Living Trust', 'Pat Bancroft, Trustee', 'Pat Banker, Trustee', 'Sam Traders Family Trust', 'Pat Thrift 2']) {
    assert.equal(P.isPerson(n), true, n);
    assert.equal(P.filterIsPerson(n), true, n);
  }
});

test('N8: "Example Banks" with no alias and no institution is held back as a person; with exactly one institution of that exact name it is recovered and named', () => {
  assert.equal(P.isPerson('Example Banks'), true);
  const one = S.lenderPolicy({ institutions: { 777: { NAME: 'Example Banks', CITY: 'Anytown', STALP: 'CO' } }, aliases: {} });
  assert.equal(one.isPerson('Example Banks', 'Anytown', 'CO'), false);
  assert.equal(S.lenderShown('Example Banks', { city: 'Anytown', state: 'CO', lenders: one }), 'Example Banks');
});

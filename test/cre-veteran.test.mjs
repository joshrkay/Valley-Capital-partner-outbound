// 10-Year CRE Veteran Knowledge, LinkedIn Outreach Drafter & Tourist-Detector Voice Linter tests.
// Pure, offline, invented data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VETERAN_SEATS,
  LINKEDIN_STAGES,
  LINKEDIN_CONNECT_MAX_CHARS,
  loadCreKnowledge,
  getSeatGuide,
  lintVeteranVoice,
  draftLinkedinOutreach,
  getObjectionPlaybook,
  getLinkedinProfileBlueprint,
  renderSeatGuide,
  renderVeteranLint,
  renderLinkedinDraft,
  renderObjections,
  renderProfileBlueprint,
} from '../src/cre-veteran.mjs';

const { knowledge, terminology, metros } = loadCreKnowledge();

test('every built-in LinkedIn template for every seat and stage passes the veteran voice linter cleanly', () => {
  for (const seat of VETERAN_SEATS) {
    const guide = getSeatGuide({ knowledge, seat });
    assert.ok(guide.vocabulary.use.length >= 5, seat);
    assert.match(renderSeatGuide(guide), /10-YEAR CRE VETERAN SEAT GUIDE/);

    for (const stage of LINKEDIN_STAGES) {
      const draft = draftLinkedinOutreach({
        knowledge,
        terminology,
        metros,
        seat,
        stage,
        metro: 'Phoenix',
        sector: 'hospitality',
        targetFirstName: 'Alex',
      });
      assert.equal(draft.deliveryMode, 'HUMAN_PRINCIPAL_MANUAL_SEND_ONLY');
      assert.equal(draft.lint.verdict, 'PASS', `${seat}/${stage} failed lint: ${JSON.stringify(draft.lint)}`);
      if (stage === 'connect') {
        assert.ok(draft.draftText.length <= LINKEDIN_CONNECT_MAX_CHARS, `${seat}/connect too long: ${draft.draftText.length}`);
      }
      assert.match(renderLinkedinDraft(draft), /HUMAN_PRINCIPAL_MANUAL_SEND_ONLY/);
    }
  }
});

test('tourist detector blocks wholesaler slang, wrong-seat terms, regulatory leaks, unapproved claims, and over-long connection notes', () => {
  // Saying "note sale" and "REO" to a bank special assets officer
  const wrongBankTerm = lintVeteranVoice({
    text: 'We buy distressed REO and do note sale deals with banks.',
    seat: 'special_assets',
    stage: 'dm',
    knowledge,
    terminology,
  });
  assert.equal(wrongBankTerm.verdict, 'BLOCK');
  assert.ok(wrongBankTerm.issues.some((i) => i.code === 'WRONG_SEAT_TERM' && /loan sale/.test(i.reason)));
  assert.ok(wrongBankTerm.issues.some((i) => i.code === 'WRONG_SEAT_TERM' && /OREO/.test(i.reason)));

  // Saying "loan sale" and "OREO" to a CMBS special servicer
  const wrongServicerTerm = lintVeteranVoice({
    text: 'We bid on bank loan sale offerings and OREO properties.',
    seat: 'servicer',
    stage: 'dm',
    knowledge,
    terminology,
  });
  assert.equal(wrongServicerTerm.verdict, 'BLOCK');
  assert.ok(wrongServicerTerm.issues.some((i) => i.code === 'WRONG_SEAT_TERM' && /note sale/.test(i.reason)));
  assert.ok(wrongServicerTerm.issues.some((i) => i.code === 'WRONG_SEAT_TERM' && /REO/.test(i.reason)));

  // Wholesaler / unapproved claim / regulatory leak / exclamation hype
  const amateur = lintVeteranVoice({
    text: 'I represent a group of private investors buying distressed opportunity loans for cents on the dollar ahead of quarter-end after your consent order!',
    seat: 'loan_officer',
    stage: 'dm',
    knowledge,
    terminology,
  });
  assert.equal(amateur.verdict, 'BLOCK');
  assert.ok(amateur.issues.some((i) => i.code === 'BANNED_PHRASE'));
  assert.ok(amateur.issues.some((i) => i.code === 'DAISY_CHAIN_PHRASE'));
  assert.ok(amateur.issues.some((i) => i.code === 'BLUNT_ASK'));
  assert.ok(amateur.issues.some((i) => i.code === 'UNAPPROVED_CLAIM'));
  assert.ok(amateur.warnings.some((w) => w.code === 'HYPE_EXCLAMATION'));
  assert.match(renderVeteranLint(amateur), /BLOCK/);

  // Connection note > 300 chars blocked
  const tooLong = lintVeteranVoice({
    text: 'A'.repeat(305),
    seat: 'broker',
    stage: 'connect',
    knowledge,
    terminology,
  });
  assert.equal(tooLong.verdict, 'BLOCK');
  assert.ok(tooLong.issues.some((i) => i.code === 'LINKEDIN_CONNECT_TOO_LONG'));
});

test('objection playbook and LinkedIn profile blueprint cover real broker/banker questions without prospect data', () => {
  const all = getObjectionPlaybook({ knowledge });
  assert.ok(all.length >= 6);
  const upb = getObjectionPlaybook({ knowledge, topic: 'upb' });
  assert.equal(upb.length, 1);
  assert.equal(upb[0].id, 'pct-of-upb');
  assert.match(renderObjections(upb), /basis/);

  const bp = getLinkedinProfileBlueprint({ knowledge, principalName: 'Pat Example' });
  assert.match(bp.headline, /\$1M–\$25M/);
  assert.match(renderProfileBlueprint(bp), /NEVER automate connections/);
});

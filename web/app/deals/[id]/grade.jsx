// The grade of the deal: three parts side by side (place, position, holder), each strong, fair or weak with its points, its coverage and its components,
// and an overall figure only ever beside them. Words only. A part with too little data says so and shows no points; a part that cannot apply says why.
// "on N% of inputs" always stands beside a band when a part had data on less than all of its inputs. Grade under these assumptions. Not advice.
import { gradeStanding, BAND_WORD, BAND_CHIP, PART_TITLE, PART_ABOUT, BASIS_WORDS, GRADE_WORDS, NOT_ENOUGH, NOT_APPLICABLE, TIER_WORDS, coverageWords, componentValue, sourceWords, dateWords } from '../../../lib/deals-view.mjs';
import { SAVED_RUN_LINE } from '../../../lib/deals-area.mjs';
import { Chip, Note, Disclosure } from '../../ui.jsx';

const SOURCE_WORDS = { public_record: 'Public record', bank_tape: 'Bank\'s tape', broker: 'Broker', cmbs_filing: 'CMBS filing', sba_504: 'SBA 504 file', principal_estimate: 'Principal\'s estimate' };
const BASES = ['sourced', 'estimate', 'imprecise', 'rule'];
const shares = (c) => (c ? BASES.map((b) => `${BASIS_WORDS[b]} ${c[b]}%`).join(' · ') : null);

function Components({ part, d }) {
  const labelsFor = { liens: d.liens, statuses: d.statuses, sizeUnit: { hospitality: 'keys', multifamily: 'units', retail: 'square feet' }[d.deal.property?.type] };
  return (
    <div className="scroll"><table className="plain">
      <thead><tr><th>Component</th><th className="num">Value</th><th className="num">Weight</th><th className="num">Points</th><th>Rests on</th><th>Inputs</th></tr></thead>
      <tbody>{part.components.map((c) => (
        <tr key={c.id}>
          <th scope="row">{c.label}</th>
          {c.status === 'scored' ? (
            <>
              <td className="num">{componentValue(c, labelsFor)}</td><td className="num">{c.weight}</td><td className="num">{c.points.toFixed(2)}</td>
              <td className="small">{BASIS_WORDS[c.basis]}</td>
              <td className="small muted">{c.inputs.map((i, k) => <span key={k}>{i.note ? i.note : `${i.path}: ${sourceWords(i, SOURCE_WORDS)}${i.rowId ? ` (row ${i.rowId})` : ''}`}{k < c.inputs.length - 1 ? ' · ' : ''}</span>)}</td>
            </>
          ) : c.status === 'missing' ? (
            <td colSpan={5} className="muted">Missing, not counted: {c.missing} <span className="small">(weight {c.weight}, out of the available weight)</span></td>
          ) : <td colSpan={5} className="muted">{NOT_APPLICABLE}: {c.reason}</td>}
        </tr>
      ))}</tbody>
    </table></div>
  );
}

function Part({ name, part, d }) {
  const live = name === 'holder';
  return (
    <div className="panel">
      <h3>{PART_TITLE[name]} <span className="muted small">{PART_ABOUT[name]}</span></h3>
      {part.status === 'ok' ? (
        <p><Chip kind={BAND_CHIP[part.band]}>{BAND_WORD[part.band]}</Chip> <b>{part.points.toFixed(1)}</b> points{coverageWords(part) ? <> <b>{coverageWords(part)}</b></> : null}</p>
      ) : part.status === 'not_enough_data' ? <p><Chip kind="new">{NOT_ENOUGH}</Chip> <span className="muted">{part.reason}</span></p>
        : <p><Chip>{NOT_APPLICABLE}</Chip> <span className="muted">{part.reason}</span></p>}
      {part.confidence ? <p className="small muted">{shares(part.confidence)}</p> : null}
      {name === 'holder' && part.bank ? (
        <p className="small">{part.bank.name ? <>{part.bank.name}. </> : null}Bank priority: {TIER_WORDS[part.bank.filtered || !part.bank.tier ? 'none' : part.bank.tier]}; score {part.bank.score ?? '–'}{part.bank.period ? `, period ${part.bank.period}` : ''}. Fit {part.notScored?.fit ?? '–'} is shown, not scored.{part.flag ? ` ${part.flag}` : ''}{part.bank.provisional ? ' The bank score itself is provisional.' : ''}</p>
      ) : null}
      {part.note ? <p className="small muted">{part.note}</p> : null}
      {live && part.status === 'ok' ? <p className="small muted">Live: read from the bank score as it is now{d.grade.fromRun ? ', not frozen with the run' : ''}{d.grade.rulesChanged ? ', under today\'s grade rules' : ''}.</p> : null}
      {!live && d.grade.rulesChanged ? <p className="small muted">As frozen with the saved run, with the bands it had then.</p> : null}
      {part.components?.length ? <Disclosure title="Components" desc="Each with the inputs it read and the points it earned"><Components part={part} d={d} /></Disclosure> : null}
      {part.pending?.length ? <p className="small muted">Not available yet: {part.pending.join('; ')}.</p> : null}
    </div>
  );
}

export default function Grade({ d }) {
  const g = d.grade;
  if (!g || g.unavailable) return <section className="sec"><h2>Grade</h2><p className="muted">{g?.text ?? 'This saved run has no grade stored with it'}.</p></section>;
  const o = g.overall;
  const standing = gradeStanding(g);
  return (
    <section className="sec" aria-labelledby="h-grade">
      <h2 id="h-grade">Grade {g.provisional ? <Chip kind="new">Provisional</Chip> : null}</h2>
      <p className="muted small">{GRADE_WORDS} Three parts, side by side, each with its own weight on data. The overall figure is never shown without them.</p>
      {d.chosen ? <Note tone="info" role="note"><span>Place and position are frozen with saved run {d.chosen.n}, made under grade rules <code>{g.rulesHash ?? 'unknown'}</code>. The holder part is live.</span></Note> : null}
      {d.chosen ? <p className="small muted">{SAVED_RUN_LINE}</p> : null}
      {g.rulesChanged ? <Note tone="warn" role="note"><span><b>The grade rules have changed since this run was saved.</b> The place and position below are as they were then, with the bands they had then; the holder is read today under today&apos;s rules. There is no overall for this saved run: <a href={`/deals/${d.deal.id}`}>see the current grade on the deal&apos;s page</a>.</span></Note> : null}
      <div className="grid2">
        {['place', 'position', 'holder'].map((p) => <Part key={p} name={p} part={g.parts[p]} d={d} />)}
      </div>
      <div className="panel">
        <h3>Overall, beside the three parts</h3>
        {!o ? <p className="muted">No overall for this saved run, because the grade rules have changed since it was saved.</p>
          : o.status === 'ok'
            ? <p><Chip kind={BAND_CHIP[o.band]}>{BAND_WORD[o.band]}</Chip> <b>{o.points.toFixed(1)}</b> points{coverageWords(o) ? <> <b>{coverageWords(o)}</b></> : null} from {o.basis.map((p) => PART_TITLE[p].toLowerCase()).join(', ')}.</p>
            : <p><Chip kind="new">{NOT_ENOUGH}</Chip> <span className="muted">{o.reason}</span></p>}
        {o?.excluded?.length ? <p className="small muted">Left out of the overall: {o.excluded.map((x) => `${PART_TITLE[x.part].toLowerCase()} (${x.status === 'not_applicable' ? NOT_APPLICABLE.toLowerCase() : NOT_ENOUGH.toLowerCase()}${x.reason ? `: ${x.reason}` : ''})`).join('; ')}</p> : null}
        {o?.confidence ? <p className="small muted">{shares(o.confidence)}. Shares of the weight that had data, by weakest basis; they add up to exactly 100 percent.</p> : null}
        {standing.kind === 'none' ? <p className="small">{standing.text}</p> : null}
        {standing.showReasons ? (
          <Disclosure title={standing.title} desc="The placeholder values it used">
            <ul className="small">{g.provisionalBecause.map((x, i) => <li key={i}><code>{x}</code></li>)}</ul>
          </Disclosure>
        ) : null}
        {standing.kind === 'confirmed' ? <p className="small">{standing.text}</p> : null}
        <p className="small muted">Grade rules {g.rulesHash ?? d.rulesHash} · as of {dateWords(g.asOf)}. The grade is worked out each time this page is read and stored nowhere on the deal.</p>
      </div>
    </section>
  );
}

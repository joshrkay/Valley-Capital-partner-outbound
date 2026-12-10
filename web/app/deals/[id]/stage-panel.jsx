// Where the deal is on the board: its stage, the moves it has made (who, when, from, to, the reason code's words and any warnings that were ticked), and the
// move forms. A move changes only the stage and this history. No free text anywhere.
import { timeWords } from '../../../lib/deals-view.mjs';
import { Chip } from '../../ui.jsx';
import MoveForms from '../move-forms.jsx';

export default function StagePanel({ d, id }) {
  return (
    <section className="sec" aria-labelledby="h-stage">
      <h2 id="h-stage">Stage{d.stageLabel ? <>: <Chip kind="new">{d.stageLabel}</Chip></> : null}</h2>
      {d.historyUnreadable ? <p className="muted">{d.historyUnreadable} The rest of the deal is shown below, and it cannot be moved until the record is put right.</p> : null}
      {d.boardDefaults ? <p className="muted small">The stage rules could not be read, so the built-in defaults are in use.</p> : null}
      <MoveForms id={id} expectFrom={d.stage} seen={d.deal.updatedAt} options={d.moveOptions} back="deal" />
      {d.moves.length ? (
        <ul className="small">{[...d.moves].reverse().map((m, i) => (
          <li key={`${m.at}-${i}`}>{timeWords(m.at)}: {m.by} moved it from {d.stageLabels[m.from]} to {d.stageLabels[m.to]}{m.reason ? `, reason: ${d.reasonLabels[m.reason] ?? m.reason}` : ''}{m.run ? `, with run ${m.run} the latest saved` : ''}{m.flags?.length ? `. Warnings seen: ${m.flags.map((f) => d.flagWords[f] ?? f).join(' ')}` : ''}</li>
        ))}</ul>
      ) : d.historyUnreadable ? null : <p className="muted small">Not moved yet.</p>}
    </section>
  );
}

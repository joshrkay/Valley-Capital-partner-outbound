// The area around the property (docs/area.md): survey estimates for the ZIP area and the county from the Census tables pulled once for everyone. Each figure shows its
// value, its margin of error, the survey period and the table it came from, with a "Wide margin" chip when the margin is large; a figure the Census did not publish says
// why, never 0. The Census notice and the caveat show every time. Nothing here is a recommendation, and nothing is guessed from a city or a street.
import { AREA_NOTICE, AREA_CAVEAT, NOT_LOADED, UNREADABLE, RULES_UNREADABLE, FIGURES_UNREADABLE, MIXED_PERIODS, WIDE, MARGIN_WORDS, MEASURE_TITLE, shown, measureShown, cbpRows, vintageWords, dateOf, locationWords } from '../../../lib/deals-area.mjs';
import { Chip, Note } from '../../ui.jsx';

function Facts({ facts, vintage }) {
  return (
    <div className="scroll"><table className="plain">
      <thead><tr><th>Figure</th><th className="num">Estimate</th><th>Margin of error</th><th>Period and table</th></tr></thead>
      <tbody>{facts.map((f) => {
        const x = shown(f);
        return (
          <tr key={f.id}>
            <th scope="row">{f.label}</th>
            {x.why ? <td colSpan={2} className="muted">{x.why}</td> : <><td className="num">{x.value}</td><td>{x.margin} {x.wide ? <Chip kind="new">{WIDE}</Chip> : null}</td></>}
            <td className="small muted">{vintageWords(vintage)}, table {f.table}</td>
          </tr>
        );
      })}</tbody>
    </table></div>
  );
}

function Measures({ area }) {
  return (
    <div className="scroll"><table className="plain">
      <thead><tr><th>What the grade reads</th><th className="num">Figure</th><th>{MARGIN_WORDS}</th></tr></thead>
      <tbody>{Object.keys(MEASURE_TITLE).map((k) => {
        const x = measureShown(k, area.measures[k]);
        return (
          <tr key={k}>
            <th scope="row">{MEASURE_TITLE[k]}</th>
            {x.why && !x.value ? <td colSpan={2} className="muted">{x.why}</td> : x.why ? <><td className="num">{x.value}</td><td>{x.margin}. <span className="muted">{x.why}</span></td></> : <><td className="num">{x.value}</td><td>{x.margin} ({x.rel}) {x.wide ? <Chip kind="new">{WIDE}</Chip> : null}</td></>}
          </tr>
        );
      })}</tbody>
    </table></div>
  );
}

function Business({ cbp, vintage }) {
  const rows = cbpRows(cbp);
  return (
    <div className="scroll"><table className="plain">
      <thead><tr><th>County Business Patterns {vintage?.vintage ?? ''}</th><th className="num">Establishments</th><th className="num">Jobs</th><th className="num">Annual payroll, as published</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.code}>
          <th scope="row">{r.label}</th>
          {r.listed ? <><td className="num">{r.estab.text}</td><td className="num">{r.jobs.text}{r.noise ? <span className="muted small"> (noise range {r.noise})</span> : null}</td><td className="num">{r.pay.text}</td></> : <td colSpan={3} className="muted">Not listed in the table. That is not read as zero.</td>}
        </tr>
      ))}</tbody>
    </table></div>
  );
}

export default function AreaPanel({ d }) {
  const area = d.area;
  return (
    <section className="sec" aria-labelledby="h-area">
      <h2 id="h-area">The area</h2>
      <Note tone="info" role="note"><span>{AREA_NOTICE}</span></Note>
      <p className="muted small">{AREA_CAVEAT}</p>
      {d.areaRulesFailed ? <p className="muted">{RULES_UNREADABLE}</p> : d.areaFiguresFailed ? <p className="muted">{FIGURES_UNREADABLE}</p> : d.areaFailed ? <p className="muted">{UNREADABLE}</p> : !area ? <p className="muted">{NOT_LOADED}</p> : (
        <>
          {area.stale ? <Note tone="warn" role="note"><span>These tables are three years old or more. A newer vintage may be out.</span></Note> : null}
          {area.refreshing ? <p className="muted small">Some of these figures are being refreshed: a stored document is from another vintage than the state record.</p> : null}
          {area.warnings?.length ? <Note tone="warn" role="note"><span>{area.warnings[0]}</span></Note> : null}
          <Measures area={area} />
          <p className="small muted">{MIXED_PERIODS} Margins are shown as the Census publishes them or worked out from them with the Census's formulas. Last pulled {dateOf(area.vintages.acs5?.pulledOn)}.</p>
          <h3>ZIP area{area.zip.zip ? ` ${area.zip.zip}` : ''}</h3>
          {area.facts.zip ? <Facts facts={area.facts.zip} vintage={area.vintages.acs5} /> : <p className="muted">{locationWords(area.zip)}</p>}
          <h3>County{area.county.name ? `: ${area.county.name}` : ''}</h3>
          {area.facts.county ? <><Facts facts={area.facts.county} vintage={area.vintages.acs5} /><Business cbp={area.county.cbp} vintage={area.vintages.cbp} /></> : <p className="muted">{locationWords(area.county)}</p>}
          {area.zip.cbp ? <details><summary>Business patterns for the ZIP</summary><Business cbp={area.zip.cbp} vintage={area.vintages.cbp} /></details> : null}
        </>
      )}
    </section>
  );
}

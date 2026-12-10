// What the stored CMBS loans say about this kind of property in this metro, shown beside the assumptions so a principal can see them against the
// market data. The filings' figures are the servicer's last report (valuations are often old, income may not be a full year), so each measure says
// how many properties it rests on, and the panel says how many were left out and why. No property is named.
import { dollars, dollarsWhole, percent, ratio, dateWords, shownAssumption } from '../../../lib/deals-view.mjs';

const EXCLUDED = {
  noIncome: 'income missing, zero or negative', noValuation: 'no valuation', portfolioValuation: 'one valuation repeated across a loan\'s properties',
  staleValuation: 'valuation too old or undated', capOutOfBand: 'cap rate outside the allowed band', noSize: 'no size', badOccupancy: 'occupancy not usable', badCoverage: 'coverage not usable',
};

const range = (m, fmt) => (m.suppressed ? <span className="muted">{m.n} usable, too few to show</span> : <>{fmt(m.median)} <span className="muted small">(middle half {fmt(m.q1)} to {fmt(m.q3)}; {m.n} properties)</span></>);

export default function CompsPanel({ d }) {
  const g = d.comps;
  const a = Object.fromEntries(d.assumptions.map((x) => [x.key, x]));
  const unit = d.deal.property?.type === 'hospitality' ? 'key' : d.deal.property?.type === 'multifamily' ? 'unit' : 'square foot';
  return (
    <section className="sec" aria-labelledby="h-comps">
      <h2 id="h-comps">What the market data says {d.compsMeta.placeholder ? <span className="chip new">Placeholder filter, awaiting confirmation</span> : null}</h2>
      {!d.deal.property?.metro || !d.deal.property?.type ? <p className="muted">Choose a kind of property and one of the six metros to see comparable CMBS properties.</p>
        : !g ? <p className="muted">{d.compsMeta.hasData ? 'No usable CMBS properties of this kind in this metro are stored.' : 'No CMBS loans are stored yet, so there is nothing to compare with.'}</p>
          : (
            <div className="card tablebox">
              <div className="scroll"><table className="plain">
                <thead><tr><th>Measure</th><th>CMBS properties of this kind in this metro</th><th className="num">This deal&apos;s assumption</th></tr></thead>
                <tbody>
                  <tr><th scope="row">Cap rate (income over valuation)</th><td>{range(g.cap, (v) => percent(v))}</td><td className="num">{a.capRate?.ruleValue === null && !a.capRate?.override ? '–' : shownAssumption('percent', a.capRate?.override?.value ?? a.capRate?.ruleValue)}</td></tr>
                  <tr><th scope="row">Value per {unit}</th><td>{range(g.valuePerSize, (v) => dollarsWhole(v))}</td><td className="num">{shownAssumption('dollarsPerSize', a.perUnitBase?.override?.value ?? a.perUnitBase?.ruleValue)}</td></tr>
                  <tr><th scope="row">Occupancy</th><td>{range(g.occupancy, (v) => percent(v, 1))}</td><td className="num">–</td></tr>
                  <tr><th scope="row">Debt service coverage</th><td>{range(g.coverage, (v) => ratio(v))}</td><td className="num">–</td></tr>
                </tbody>
              </table></div>
              <p className="small muted">{g.properties} propert{g.properties === 1 ? 'y' : 'ies'} in all. Valuations dated {g.valuationDates ? `${dateWords(g.valuationDates.earliest)} to ${dateWords(g.valuationDates.latest)}` : 'none usable'}. A measure with fewer than {d.compsMeta.minCount} usable properties shows only its count.</p>
              <p className="small muted">Left out of a measure: {Object.entries(g.excluded).filter(([, n]) => n > 0).map(([k, n]) => `${n} (${EXCLUDED[k]})`).join('; ') || 'none'}.</p>
            </div>
          )}
      <p className="small muted">From CMBS trusts&apos; monthly filings, as the servicer last reported them. Valuations are often years old and income may not be a full year. {d.compsMeta.placeholder ? 'The filter values (oldest valuation, cap rate band, fewest properties) are placeholders until a principal confirms them in underwriting.json; they change this panel only, never a number above. ' : ''}Only valuations up to {d.compsMeta.maxValuationAgeYears} years old and cap rates between {percent(d.compsMeta.capBand[0], 0)} and {percent(d.compsMeta.capBand[1], 0)} are used.</p>
    </section>
  );
}

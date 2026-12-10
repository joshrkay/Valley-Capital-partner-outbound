// What the calculator worked out: the three values, the position, the three ways out with the highest bid for each, the sensitivity grid, and every
// input and assumption it used. It states assumptions; it does not recommend a bid. The same component shows today's calculation and a saved run.
import { dollars, percent, ratio, monthsWords, dateWords, shownAssumption, sourceWords, NA, NOT_WORKED_OUT } from '../../../lib/deals-view.mjs';
import { Chip, Note, Disclosure } from '../../ui.jsx';

const Cannot = ({ x }) => <p className="muted">{x.reason}</p>;
const SOURCE_WORDS = { public_record: 'Public record', bank_tape: 'Bank\'s tape', broker: 'Broker', cmbs_filing: 'CMBS filing', sba_504: 'SBA 504 file', principal_estimate: 'Principal\'s estimate' };
const METHOD = { income: 'the income value', 'per-unit': 'the per-unit value' };

function Values({ v, sizeUnit }) {
  const row = (name, x, extra) => (x.ok
    ? <tr key={name}><th scope="row">{name}</th><td className="num">{dollars(x.low)}</td><td className="num">{dollars(x.base)}</td><td className="num">{dollars(x.high)}</td><td className="small muted">{extra}</td></tr>
    : <tr key={name}><th scope="row">{name}</th><td colSpan={4} className="muted">{x.reason}</td></tr>);
  return (
    <section className="sec" aria-labelledby="h-values">
      <h2 id="h-values">What it may be worth</h2>
      <div className="card tablebox"><div className="scroll"><table className="plain">
        <thead><tr><th>Way of valuing</th><th className="num">Low</th><th className="num">Base</th><th className="num">High</th><th>How</th></tr></thead>
        <tbody>
          {row('Income', v.income, v.income.ok ? `Net cash flow ${dollars(v.income.netCashFlow)} (income less ${dollars(v.income.reserves)} of reserves), over a cap rate of ${percent(v.income.capRate)} (low value ${percent(v.income.capRate + v.income.capSpread)}, high ${percent(v.income.capRate - v.income.capSpread)}).` : '')}
          {row(`Per ${sizeUnit === 'square feet' ? 'square foot' : sizeUnit === 'keys' ? 'key' : 'unit'}`, v.perUnit, v.perUnit.ok ? `${v.perUnit.size.toLocaleString('en-US')} ${v.perUnit.sizeUnit} at the low, base and high value for each.` : '')}
          {row('Cross-check', v.crossCheck, v.crossCheck.ok ? `${v.crossCheck.referenceIs[0].toUpperCase()}${v.crossCheck.referenceIs.slice(1)}, ${dollars(v.crossCheck.reference)}, as of ${dateWords(v.crossCheck.asOf)}, ${percent(v.crossCheck.band, 0)} either side. It checks the other two and never sets the base value.` : '')}
        </tbody>
      </table></div></div>
      {v.baseValue.ok ? <p><b>Base value used below: {dollars(v.baseValue.base)}</b> (from {METHOD[v.baseValue.method]}).</p> : <Cannot x={v.baseValue} />}
    </section>
  );
}

function Position({ p }) {
  return (
    <section className="sec" aria-labelledby="h-position">
      <h2 id="h-position">Where the loan stands</h2>
      <div className="grid2">
        <div className="panel">
          <h3>Loan to value</h3>
          {p.ltv.ok ? <p><b>{percent(p.ltv.ltv, 1)}</b> of the base value. At the low value {percent(p.ltv.atLowValue, 1)}; at the high value {percent(p.ltv.atHighValue, 1)}. (On the unpaid balance.)</p> : <Cannot x={p.ltv} />}
        </div>
        <div className="panel">
          <h3>Does the income carry the loan today?</h3>
          {p.dscr.ok ? <p>Net cash flow {dollars(p.dscr.netCashFlow)} against debt service of {dollars(p.dscr.debtService)} a year at {percent(p.dscr.rate)}{p.dscr.interestOnly ? ' (interest only)' : ''}: coverage <b>{ratio(p.dscr.dscr)}</b>.</p> : <Cannot x={p.dscr} />}
        </div>
        <div className="panel">
          <h3>Could the income carry a new loan this size?</h3>
          {p.refinance.ok ? (
            <>
              <p>At the market rate, the most a new lender would lend is <b>{dollars(p.refinance.maxNewLoan)}</b> (limited by {p.refinance.limitedBy === 'coverage' ? 'coverage' : 'loan to value'}; coverage alone allows {dollars(p.refinance.byCoverage)}, loan to value alone {dollars(p.refinance.byLoanToValue)}).</p>
              <p>A refinance has to clear the whole claim. <b>Tested against {p.refinance.testedAgainst}: {dollars(p.refinance.testedAmount)}</b>{p.refinance.testedAgainst === 'the unpaid balance' ? ' (the deal has no total owed figure, so accrued and default interest, advances and fees are not counted)' : ` (the unpaid balance is ${dollars(p.refinance.unpaidBalance)})`}.</p>
              <p>{p.refinance.passes ? <Chip kind="done">Could refinance</Chip> : <Chip kind="stop">Short by {dollars(p.refinance.shortfall)}</Chip>} At the market rate, coverage on that amount would be {ratio(p.refinance.coverageAtMarketRate)}.</p>
            </>
          ) : <Cannot x={p.refinance} />}
        </div>
        {p.maturity ? <div className="panel"><h3>Maturity</h3><p>{dateWords(p.maturity.date)}: {p.maturity.monthsToMaturity >= 0 ? `${monthsWords(p.maturity.monthsToMaturity)} from this run` : `${monthsWords(-p.maturity.monthsToMaturity)} before this run`}.</p></div> : null}
      </div>
    </section>
  );
}

function Exit({ e, title }) {
  if (!e.ok) return <div className="panel"><h3>{title}</h3><Cannot x={e} /></div>;
  const capWords = e.cappedAtOwed ? `The result is capped at what is owed (${e.owedIs}): the property would bring in more than that.` : null;
  return (
    <div className="panel">
      <h3>{e.name}</h3>
      {e.noBidMeetsTarget
        ? <p><b>No bid meets the target.</b> At the target return these cash flows are worth less than nothing.</p>
        : <p>Highest bid that still meets the target return under these assumptions: <b>{dollars(e.highestBid)}</b></p>}
      <p className="small">{e.noBidMeetsTarget ? '' : `${percent(e.highestBidPctOfBalance, 1)} of the unpaid balance · ${percent(e.highestBidPctOfBaseValue, 1)} of base value · `}net proceeds {dollars(e.netProceeds)} over {monthsWords(e.months)}, before discounting</p>
      {capWords ? <p className="small"><Chip kind="new">Capped</Chip> {capWords}</p> : null}
      {e.payoff !== undefined ? <p className="small">Payoff assumed: {dollars(e.payoff)}.</p> : null}
      {e.salePrice !== undefined ? <p className="small">Sale price {dollars(e.salePrice)}, selling cost {dollars(e.sellingCost)}; {monthsWords(e.stateMonths)} to take title plus {monthsWords(e.marketingMonths)} to sell.</p> : null}
      {e.monthlyInterest !== undefined ? <p className="small">Interest collected {dollars(e.monthlyInterest)} a month; at the end the loan brings in {dollars(e.exitPayoff)}.</p> : null}
      <Disclosure title="The cash flows" desc="Each money flow and the month it falls">
        <div className="scroll"><table className="plain"><thead><tr><th className="num">Month</th><th className="num">Amount</th><th>What</th></tr></thead>
          <tbody>{e.flows.map((f, i) => <tr key={i}><td className="num">{f.month}</td><td className="num">{dollars(f.amount)}</td><td>{f.what}</td></tr>)}</tbody></table></div>
      </Disclosure>
    </div>
  );
}

function Grid({ g }) {
  if (!g.ok) return <section className="sec"><h2>Sensitivity</h2><Cannot x={g} /></section>;
  return (
    <section className="sec" aria-labelledby="h-grid">
      <h2 id="h-grid">Sensitivity: cap rate against months to exit</h2>
      <p className="muted small">{g.what}, with the cap rate changing the value and the months changing how long costs run. A cell marked capped is limited by what is owed, so a higher value there only adds holding cost.</p>
      <div className="card tablebox"><div className="scroll"><table className="plain">
        <thead><tr><th>Cap rate</th>{g.months.map((m) => <th key={m} className="num">{m} months</th>)}</tr></thead>
        <tbody>{g.capRates.map((c, i) => (
          <tr key={c}><th scope="row">{percent(c)}</th>{g.cells[i].map((cell, j) => <td key={j} className="num">{cell ? <>{dollars(cell.bid)}{cell.capped ? <span className="muted small"> (capped)</span> : null}</> : NA}</td>)}</tr>
        ))}</tbody>
      </table></div></div>
    </section>
  );
}

export default function Outputs({ result, sizeUnit }) {
  if (result.ok === false) return <Note tone="warn" role="note"><span>{result.reason}.</span></Note>;
  return (
    <>
      {result.exitsWorked === 0
        ? <Note tone="warn" role="note"><span><b>{NOT_WORKED_OUT}.</b> None of the three ways out could be worked out, so nothing here is a finished calculation. The parts below say what is missing.</span></Note>
        : result.provisional
        ? <Note tone="warn" role="note"><span><b>Provisional.</b> This calculation uses {result.provisionalBecause.length} rule-file value{result.provisionalBecause.length === 1 ? '' : 's'} that no principal has confirmed. Confirm them in <code>underwriting.json</code>, or give your own for this deal.</span></Note>
        : <Note tone="info" role="note"><span>Every assumption used is either confirmed in the rule file or your own for this deal.</span></Note>}
      {result.warnings.length ? <div className="banner warn" role="note"><ul>{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div> : null}
      <Values v={result.values} sizeUnit={sizeUnit} />
      <Position p={result.position} />
      <section className="sec" aria-labelledby="h-exits">
        <h2 id="h-exits">Three ways out, and the highest bid for each</h2>
        <p className="muted small">Each is the price at which the cash flows below earn the target return ({percent(result.assumptions.find((a) => a.key === 'targetReturn')?.value)} a year, compounded, before any borrowing). It is arithmetic on the stated assumptions, not a recommendation.</p>
        <div className="grid2">
          <Exit e={result.exits.dpo} title="Borrower pays off at a discount" />
          <Exit e={result.exits.modify} title="Modify the loan and hold it" />
          <Exit e={result.exits.foreclose} title="Foreclose, take title and sell" />
        </div>
      </section>
      <Grid g={result.grid} />
      <section className="sec" aria-labelledby="h-used">
        <h2 id="h-used">What this calculation used</h2>
        <ul className="small">{result.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        <Disclosure title="Inputs used" desc="Each with where it came from">
          <div className="scroll"><table className="plain"><thead><tr><th>Input</th><th className="num">Value</th><th>Source</th></tr></thead>
            <tbody>{result.inputs.map((i) => <tr key={i.path}><th scope="row">{i.label}</th><td className="num">{typeof i.value === 'number' ? (i.value > 0 && i.value < 1 ? percent(i.value) : i.value.toLocaleString('en-US')) : String(i.value)}</td><td className="small muted">{sourceWords(i, SOURCE_WORDS)}{i.rowId ? <> · row <code>{i.rowId}</code></> : null}</td></tr>)}</tbody></table></div>
        </Disclosure>
        {result.fixedRules?.length ? <p className="small muted">Rule-file values that shape the sensitivity grid (they cannot be changed for one deal): {result.fixedRules.map((f) => `${f.label}, ${f.confirmed ? 'confirmed' : 'awaiting confirmation'}`).join('; ')}.</p> : null}
        <Disclosure title="Assumptions used" desc="The rule file's value, and your own for this deal if you gave one">
          <div className="scroll"><table className="plain"><thead><tr><th>Assumption</th><th className="num">Used</th><th className="num">Rule file</th><th>Status</th></tr></thead>
            <tbody>{result.assumptions.map((a) => (
              <tr key={a.key}><th scope="row">{a.label}</th><td className="num">{shownAssumption(a.unit, a.value)}</td><td className="num">{shownAssumption(a.unit, a.ruleValue)}</td>
                <td className="small">{a.override ? `Your estimate, ${a.override.by}, ${dateWords(a.override.at)}` : a.confirmed ? 'Confirmed in the rule file' : 'Awaiting confirmation'}</td></tr>
            ))}</tbody></table></div>
        </Disclosure>
      </section>
    </>
  );
}

// The deal's inputs and assumptions, as one form (saveInputsAction). Numbers are typed as people write them: 6.5 for 6.5 percent, 9,000,000 for
// dollars. The "Stored as" column shows back what was understood, every rate as a percentage with its unit. A blank number is cleared; a blank
// assumption goes back to the rule file's value. A number copied from a row keeps the row's id until it is changed.
import { typed, typedAssumption, shownAssumption, UNIT_HINT, sourceWords, dollars, percent, count, dateWords, NA } from '../../../lib/deals-view.mjs';
import { saveInputsAction } from '../actions.js';

const stored = (f, s, d) => {
  if (!s) return NA;
  if (f.kind === 'money') return dollars(s.value);
  if (f.kind === 'percent') return percent(s.value, 2);
  if (f.kind === 'count') return `${count(s.value)}`;
  if (f.kind === 'date') return dateWords(s.value);
  if (f.kind === 'status') return d.statuses[s.value] ?? s.value;
  if (f.kind === 'lien') return d.liens[s.value] ?? s.value;
  if (f.kind === 'county') { const c = d.counties.find((x) => x.fips === s.value); return c ? `${c.name}, ${c.state}` : s.value; }
  return String(s.value);
};
const at = (deal, path) => path.split('.').reduce((x, k) => (x === undefined || x === null ? undefined : x[k]), deal);

function NumberRows({ d, group, labelFor = {} }) {
  return d.fields.filter((f) => f.group === group).map((f) => {
    const s = at(d.deal, f.path);
    const label = labelFor[f.path] ?? f.label;
    return (
      <tr key={f.path}>
        <th scope="row">{label}</th>
        <td>
          {f.kind === 'county' ? (
            <select name={`v:${f.path}`} defaultValue={s?.value ?? ''} aria-label={f.label}>
              <option value="">Not known</option>
              {d.counties.map((c) => <option key={c.fips} value={c.fips}>{c.name}, {c.state}</option>)}
            </select>
          ) : f.kind === 'status' || f.kind === 'lien' ? (
            <select name={`v:${f.path}`} defaultValue={s?.value ?? ''} aria-label={f.short ?? f.label}>
              <option value="">Not known</option>
              {Object.entries(f.kind === 'status' ? d.statuses : d.liens).map(([k, w]) => <option key={k} value={k}>{w}</option>)}
            </select>
          ) : (
            <input name={`v:${f.path}`} defaultValue={typed(f.kind, s?.value)} aria-label={f.short ?? f.label} size={f.kind === 'date' ? 11 : 14}
              placeholder={f.kind === 'percent' ? 'for example 6.5' : f.kind === 'money' ? 'for example 9,000,000' : f.kind === 'date' ? 'YYYY-MM-DD' : ''} />
          )}
        </td>
        <td className="num">{stored(f, s, d)}</td>
        <td>
          <select name={`s:${f.path}`} defaultValue={s?.source ?? 'principal_estimate'} aria-label={`Where ${f.short ?? f.label} came from`}>
            {Object.entries(d.sources).map(([k, w]) => <option key={k} value={k}>{w}</option>)}
          </select>
        </td>
        <td><input name={`d:${f.path}`} defaultValue={s?.asOf ?? ''} size={11} placeholder="YYYY-MM-DD" aria-label={`${f.short ?? f.label}, as of`} /></td>
        <td className="small muted">{s ? sourceWords(s, d.sources) : ''}{s?.rowId ? <> · copied from row <code>{s.rowId}</code></> : null}{s?.rowId && f.path === 'loan.fdicCert' ? <> · the lender on the record, not confirmed as today&apos;s holder</> : null}{s?.copiedFrom ? <> · changed from row <code>{s.copiedFrom}</code></> : null}</td>
      </tr>
    );
  });
}

function Table({ title, children }) {
  return (
    <div className="card tablebox">
      <h3>{title}</h3>
      <div className="scroll"><table className="plain">
        <thead><tr><th>Number</th><th>Type it here</th><th className="num">Stored as</th><th>Where it came from</th><th>As of</th><th>So far</th></tr></thead>
        <tbody>{children}</tbody>
      </table></div>
    </div>
  );
}

export default function InputsForm({ d }) {
  const p = d.deal.property ?? {};
  const type = d.types.find((t) => t.key === p.type);
  return (
    <form action={saveInputsAction} className="panel">
      <input type="hidden" name="id" value={d.deal.id} />
      <input type="hidden" name="form" value="deal" />
      <input type="hidden" name="seen" value={d.deal.updatedAt} />
      <h2>Inputs</h2>
      <p className="muted small">Type percentages as people write them (6.5 means 6.5 percent) and dollars with or without commas. Every number needs where it came from and the date it is as of. Leave a number blank if it is not known: a part that needs it will say what is missing.</p>
      <div className="row">
        <label>Kind of property
          <select name="type" defaultValue={p.type ?? ''}><option value="">Choose</option>{d.types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select>
        </label>
        <label>Metro
          <select name="metro" defaultValue={p.metro ?? ''}><option value="">Elsewhere (give the state)</option>{d.metros.map((m) => <option key={m.cbsa} value={m.cbsa}>{m.label}, {m.state}</option>)}</select>
        </label>
        <label>State, if elsewhere (two letters; with a metro it follows the metro)<input name="state" maxLength={2} size={3} defaultValue={p.metro ? '' : p.state ?? ''} /></label>
        <label>Property name (the property&apos;s name, never a person&apos;s or an owner&apos;s)<input name="name" maxLength={80} defaultValue={p.name ?? ''} /></label>
        <label>Street (a number range or unit is fine)<input name="street" maxLength={120} size={34} defaultValue={p.street ?? ''} /></label>
        <label>City<input name="city" maxLength={60} defaultValue={p.city ?? ''} /></label>
      </div>
      <p className="small muted">State used for foreclosure: <b>{p.state ?? 'not set'}</b>.</p>
      <Table title="The property"><NumberRows d={d} group="property" labelFor={{ 'property.size': type?.sizeLabel ?? 'Size (keys, units or square feet)' }} /></Table>
      <Table title="The loan"><NumberRows d={d} group="loan" /></Table>
      <label className="inline"><input type="checkbox" name="interestOnly" defaultChecked={!!d.deal.loan?.interestOnly} /> The loan is interest only (debt service is the interest alone)</label>
      <label>Who holds the loan now (a bank's stored score is read only for a bank; a CMBS start is a trust)
        <select name="holderKind" defaultValue={d.deal.loan?.holderKind ?? ''}><option value="">Not stated (taken from where the deal was started)</option>{Object.entries(d.holderKinds).map(([k, w]) => <option key={k} value={k}>{w}</option>)}</select>
      </label>
      <Table title="Income and values"><NumberRows d={d} group="income" /></Table>

      <h2>Assumptions for this deal</h2>
      <p className="muted small">Each value below comes from <code>underwriting.json</code>, where every number is a placeholder until a principal confirms it. Type a value to use your own for this deal only; it is recorded as your estimate, with your name and the date, and a run that uses it is not provisional on its account. Leave a box blank to use the rule file&apos;s value.</p>
      <div className="card tablebox">
        <div className="scroll"><table className="plain">
          <thead><tr><th>Assumption</th><th className="num">Rule file</th><th>Your value for this deal</th><th>Unit</th><th>Recorded</th></tr></thead>
          <tbody>{d.assumptions.map((a) => (
            <tr key={a.key}>
              <th scope="row">{a.label}</th>
              <td className="num">{a.ruleValue === null ? <span className="muted">none for this deal</span> : <>{shownAssumption(a.unit, a.ruleValue)} {a.confirmed ? <span className="chip done">Confirmed</span> : <span className="chip new">Awaiting confirmation</span>}</>}</td>
              <td><input name={`o:${a.key}`} defaultValue={a.override ? typedAssumption(a.unit, a.override.value) : ''} size={12} aria-label={a.label} /></td>
              <td className="small muted">{UNIT_HINT[a.unit]}</td>
              <td className="small muted">{a.override ? `${shownAssumption(a.unit, a.override.value)}, your estimate, ${a.override.by}, ${dateWords(a.override.at)}` : ''}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>
      <p><button type="submit">Save inputs</button></p>
    </form>
  );
}

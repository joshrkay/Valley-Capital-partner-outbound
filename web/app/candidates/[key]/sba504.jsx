// "SBA 504 first mortgages" on a bank's page (docs/sba-504.md): that bank's file (sba504/banks/fdic-<CERT>.json), counts and dollars only. Nothing
// at all when the bank has none. A server component with no data of its own; the file holds no borrower and no address.
import { bankBlock } from '../../../lib/sba504-view.mjs';
import { Tile } from '../../icons.jsx';
import { Term } from '../../ui.jsx';

export function Sba504Card({ file, bankKey }) {
  const b = bankBlock(file, bankKey);
  if (!b) return null;
  return (
    <section className="card side-card" aria-labelledby="h-sba504">
      <div className="card-head"><Tile icon="dollar" tone="t-sale" size="sm" /><h2 id="h-sba504"><Term id="sba-504">SBA 504 first mortgages</Term> ({b.projects})</h2></div>
      <ul className="rel-list">
        <li><span>{b.projects} project{b.projects === 1 ? '' : 's'}, {b.dollars} of first mortgages</span><span className="rel-m">As approved, not balances. Largest {b.largest}.</span></li>
        <li><span>Metros</span><span className="rel-m">{b.metros}</span></li>
        <li><span>Approved in</span><span className="rel-m">{b.years}{b.yearsDetail ? ` (${b.yearsDetail})` : ''}</span></li>
      </ul>
      <ul className="card-body xs muted">{b.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      <p className="card-body xs muted">SBA file as of {b.asOf}. {b.context}</p>
      <div className="card-foot"><a href={b.href}>See these loans</a></div>
    </section>
  );
}

// The SBA 504 search form: a plain GET form, so the search lives in the URL and can be bookmarked and shared. Every control has a real label
// and works with the keyboard; an empty box means "not given". Server component, no script.
import { statusChoices, sectorLabel } from '../../lib/sba504-view.mjs';
import { Term } from '../ui.jsx';

export default function SearchForm({ values, metros, sectors, statusGroups = undefined, error = null }) {
  return (
    <form className="panel sba-form" method="get" action="/sba504" aria-labelledby="h-sba-form">
      <h2 id="h-sba-form">Change the search</h2>
      <p className="sub">With nothing filled in you see our standing list: hotels in our six metros, first mortgages of $1M to $25M, active loans. Fill in only what you want to change.</p>
      {error ? <div className="banner error" role="alert">{error}</div> : null}
      <div className="sba-grid">
        <label htmlFor="f-sector">Type of business
          <select id="f-sector" name="sector" className="ctl" defaultValue={values.sector}>
            <option value="">Our standing choice (hotels)</option>
            {sectors.map((s) => <option key={s} value={s}>{sectorLabel(s)}</option>)}
          </select>
        </label>
        <label htmlFor="f-naics">Or industry codes
          <input id="f-naics" name="naics" className="ctl" type="text" defaultValue={values.naics} placeholder="7211, 7225" />
          <span className="xs muted">The government&apos;s <Term id="naics">industry codes</Term>, separated by commas. Not together with a type of business.</span>
        </label>
        <fieldset className="sba-metros">
          <legend>Metros</legend>
          <div className="checks">
            {metros.map((m) => <label key={m.cbsa} className="check" htmlFor={`f-metro-${m.cbsa}`}><input type="checkbox" id={`f-metro-${m.cbsa}`} name="metro" value={m.cbsa} defaultChecked={values.metros.includes(m.cbsa) || values.metros.includes(m.label)} /> {m.label}</label>)}
          </div>
          <span className="xs muted">None ticked means all six.</span>
        </fieldset>
        <label htmlFor="f-state">State
          <input id="f-state" name="state" className="ctl" type="text" defaultValue={values.state} placeholder="CO" maxLength={20} />
        </label>
        <label htmlFor="f-county">County
          <input id="f-county" name="county" className="ctl" type="text" defaultValue={values.county} placeholder="Clear Creek" />
          <span className="xs muted">A county needs one state. A state or county outside our six metros needs the SBA&apos;s full file, which takes a queued search.</span>
        </label>
        <label htmlFor="f-min">Smallest first mortgage
          <input id="f-min" name="min" className="ctl" type="text" inputMode="numeric" defaultValue={values.min} placeholder="1,000,000" />
        </label>
        <label htmlFor="f-max">Largest first mortgage
          <input id="f-max" name="max" className="ctl" type="text" inputMode="numeric" defaultValue={values.max} placeholder="25,000,000" />
          <span className="xs muted">Dollars; 2.5M and 750k work. A range above $25M needs both.</span>
        </label>
        <label htmlFor="f-status">Status
          <select id="f-status" name="status" className="ctl" multiple size={5} defaultValue={String(values.status).split(',')}>
            {statusChoices(statusGroups).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <span className="xs muted">Hold Ctrl or Cmd to choose several.</span>
        </label>
        <label htmlFor="f-from">Approved from (year)
          <input id="f-from" name="approvedFrom" className="ctl" type="text" inputMode="numeric" defaultValue={values.approvedFrom} placeholder="2015" maxLength={10} />
        </label>
        <label htmlFor="f-to">Approved up to (year)
          <input id="f-to" name="approvedTo" className="ctl" type="text" inputMode="numeric" defaultValue={values.approvedTo} placeholder="2019" maxLength={10} />
        </label>
        <label htmlFor="f-cfrom">Charged off from (year)
          <input id="f-cfrom" name="chargedOffFrom" className="ctl" type="text" inputMode="numeric" defaultValue={values.chargedOffFrom} placeholder="2020" maxLength={10} />
        </label>
        <label htmlFor="f-cto">Charged off up to (year)
          <input id="f-cto" name="chargedOffTo" className="ctl" type="text" inputMode="numeric" defaultValue={values.chargedOffTo} placeholder="2022" maxLength={10} />
          <span className="xs muted">Only with the status Charged off or Any status.</span>
        </label>
        <label htmlFor="f-lender">Lender
          <input id="f-lender" name="lender" className="ctl" type="text" defaultValue={values.lender} placeholder="fdic:12345 or the name as the SBA gives it" />
        </label>
        <label htmlFor="f-brand">Hotel brand
          <input id="f-brand" name="brand" className="ctl" type="text" defaultValue={values.brand} placeholder="The brand's name, exactly" />
        </label>
      </div>
      <div className="row sba-actions">
        <button type="submit" className="btn primary">Search</button>
        <a className="btn" href="/sba504">Start again</a>
      </div>
    </form>
  );
}

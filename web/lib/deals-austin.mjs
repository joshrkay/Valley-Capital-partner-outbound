// How the City of Austin's permit facts are shown (web/app/deals/[id]/austin-panel.jsx). Pure: no data of its own and no imports. Every table says where it came from and when it was
// pulled; a value the City did not record says so in a cell, never 0 (zero is shown only as a count of permits or an amount of supply, where zero is a real value); valuation is shown
// per permit and never added up; the City's own words and the credit show every time.
export const CITY_WORDS = 'The City says: "The data provided are for informational use only and may differ from official department data."';
export const NOT_GRADED = 'These facts are shown for checking only. They are not part of the grade.';
export const NOT_LOADED = 'Austin permit facts are not loaded: the City\'s tables have not been pulled into this tool yet, so nothing is shown.';
export const NOT_APPLICABLE = (countyName) => `These facts exist only for properties in Travis, Williamson or Hays county, where the City of Austin lies. This deal's county is ${countyName}.`;
export const NO_COUNTY_LINE = 'Add the county under Inputs. Nothing is guessed from the city or street.';
export const NO_STREET = 'This deal has no street address. Type one under Inputs.';
export const NO_NUMBER = 'The street has no number, so no permit was searched.';
export const UNREADABLE_STREET = 'The street could not be read as a street number and a name, so no permit was searched.';
export const noMatchWords = (fromYear, hasZip) => `No stored permit matches this street and number${hasZip ? ' in this ZIP' : ''}. Only building permits in the City's commercial classes (which include buildings of three or more housing units), for new construction, additions, shells and remodels since ${fromYear}, are stored. A typo, a different spelling of the street or a property outside the City of Austin reads the same. The City writes highway addresses its own way (for example with IH and SVRD); a different spelling will not match.`;
export const OTHER_ZIP = (n) => `${n} stored permit${n === 1 ? '' : 's'} at the same street and number sit${n === 1 ? 's' : ''} in another ZIP and ${n === 1 ? 'is' : 'are'} not shown.`;
export const PERMITS_NOT_LOADED = 'The stored Austin tables hold no permit part (the last pull or import did not include permits), so no permit is shown.';
export const SUPPLY_NOT_LOADED = 'The stored Austin tables hold no supply part (the last pull or import did not include it), so no supply figure is shown.';
export const REFRESHING = 'Some of these figures are being refreshed: a stored document is from another pull than the state record. Try again in a few minutes. If this is still here later, the Austin tables need pulling again.';
export const SUPPLY_MISSING = 'The stored supply figures for this ZIP could not be found, so none are shown.';
export const staleWords = (days) => `The Austin tables were pulled ${days} days ago or more. A newer pull may exist.`;
export const FAILED = 'The Austin facts could not be read just now, so nothing about Austin is shown. The rest of the page is unaffected.';
export const RULES_UNREADABLE = 'The Austin rules (austin.json) could not be read, so nothing about Austin is shown. The rest of the page is unaffected.';
export const FIGURES_UNREADABLE = 'The stored Austin figures could not be read, so nothing about Austin is shown. The rest of the page is unaffected.';
export const NOTES = Object.freeze({
  no_deal_zip: 'The deal has no ZIP, so permits are matched on street and number alone, in any ZIP.',
  unit_listed: 'The street names a unit or suite. It is not used to filter: every permit at the address is listed, with its unit in the last column.',
});
export const severalWords = (n, tier) => (tier === 'exact' ? `${n} addresses match. Nothing is picked for you.` : n === 1 ? '1 address may match (a direction, street type or ZIP is missing on one side). Nothing is picked for you.' : `${n} addresses may match (a direction, street type or ZIP is missing on one side). Nothing is picked for you.`);
export const moreSites = (n) => `and ${n} more address${n === 1 ? '' : 'es'}: type a more exact street under Inputs.`;
export const PERMITS_NOTE = 'Building permits only (not electrical, plumbing, mechanical or driveway permits). Issued means the date the City issued the permit; a permit is not proof the work was done. A permit with no recorded figure shows "not recorded", and valuation is the City\'s figure per permit, blank on most remodels, and is never added up.';
export const HOTEL_NOTE = 'Housing units on a hotel permit are not shown as rooms.';
export const moreWords = (n) => `and ${n} older permit${n === 1 ? '' : 's'} not listed.`;
export const NOT_ON_LIST = 'not on the list';
export const NOT_ON_LIST_LINE = 'Not on the list: the city\'s record held a value that is not on this app\'s list for that field, so the value is not stored or shown. The lists are placeholders until a principal confirms them.';
export const sourceLine = (pulledOn, edited, through = null) => `Source: City of Austin, Texas, Issued Construction Permits (data.austintexas.gov, dataset 3syk-w9eu), licence Public Domain U.S. Government, pulled ${dateOf(pulledOn)}, rows last updated by the City ${dateOf(edited)}${through ? `, permits issued through ${dateOf(through)}` : ''}. City of Austin, Texas - data.austintexas.gov.`;

// ---- Supply ------------------------------------------------------------------------------------------------------------------------------------------------------------------
export const supplyHeading = (zip) => `New building permits issued by the City of Austin in ZIP ${zip}, by year issued. New construction only; additions and remodels are left out.`;
export const SUPPLY_NOTE = 'A permit is not a finished building. Voided, withdrawn, aborted and cancelled permits are left out; expired ones are counted, and so is a permit with no status recorded.';
export const SUPPLY_UNITS_NOTE = 'Housing units are the permit\'s own count. Square feet are the permit\'s new additional square feet and may include parking, balconies and common areas. Hotel rooms are not shown.';
export const COVERAGE = 'This is the City of Austin\'s own permit file. It does not hold permits issued by other cities or counties, such as Round Rock, Cedar Park, Pflugerville, Leander, Lakeway and Bee Cave, or the unincorporated parts of Travis, Williamson and Hays counties. A ZIP code often reaches past the City limits, so a ZIP\'s figure is the City\'s share and can be well below all new building there.';
export const LEFT_OUT = (text) => `Left out: ${text}.`;
export const zipAbsent = (zip, fromYear) => `The City's permit file has no building permits for ZIP ${zip} since ${fromYear}. It may lie wholly outside the City.`;
export const NO_ZIP = 'This deal has no five-digit ZIP, so no supply figure is shown. Type one under Inputs.';
export const mixWarning = (pct, fromYear) => `Only ${pct} percent of the City's building permits in this ZIP since ${fromYear} were in its full-purpose or limited-purpose area; the rest were in its extraterritorial area or another area.`;
export const implausible = (n, units, sqft) => `${n} new permit${n === 1 ? '' : 's'} in the years shown with an implausible figure (over ${num(units)} units or ${num(sqft)} square feet) ${n === 1 ? 'was' : 'were'} left out of these sums.`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateOf = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s ?? '')) ? `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}, ${s.slice(0, 4)}` : 'not known');
const num = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 0 });
const NOT_RECORDED = 'not recorded';
// One value as text: a number as a number of its kind, a date as words, a stored "unreadable" as that word, anything missing as "not recorded" (never 0).
export function cell(v, kind = 'text') {
  if (v === null || v === undefined || v === '') return NOT_RECORDED;
  if (v === 'unreadable') return 'unreadable';
  if (v === 0 && kind !== 'text' && kind !== 'date') return NOT_RECORDED;   // in a permit row the City's 0 means none recorded
  if (kind === 'money') return typeof v === 'number' ? `$${num(v)}` : 'unreadable';
  if (kind === 'count') return typeof v === 'number' ? num(v) : 'unreadable';
  if (kind === 'area') return typeof v === 'number' ? `${num(v)} sq ft` : 'unreadable';
  if (kind === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? dateOf(v) : 'unreadable';
  return String(v);
}
// The address as stored: the number, direction, the street's words and type (normalised), and the ZIP.
export function addressOf(s) {
  const parts = [`${s.n ?? ''}${s.ns ?? ''}`, s.pre, s.name, s.type, s.post].filter((x) => x !== null && x !== undefined && x !== '' && x !== 'unreadable');
  return `${parts.length ? parts.join(' ') : NOT_RECORDED}, ZIP ${s.zip ? s.zip : NOT_RECORDED}`;
}
export const PERMIT_COLUMNS = Object.freeze(['Permit', 'Issued', 'Class', 'Work', 'Status', 'Units', 'New sq ft', 'Remodel sq ft', 'Valuation', 'Certificate of occupancy required', 'Unit']);
const classCell = (c, labels) => (c === null || c === undefined || c === '' ? NOT_RECORDED : c === 'unreadable' || c === NOT_ON_LIST ? c : Object.hasOwn(labels ?? {}, c) ? `${c}, ${labels[c]}` : c);
const statusCell = (s, labels) => (s === null || s === undefined || s === '' ? NOT_RECORDED : s === 'unreadable' || s === NOT_ON_LIST ? s : Object.hasOwn(labels ?? {}, s) ? labels[s] : 'unreadable');
export function permitRows(list, { classLabels = {}, statusLabels = {} } = {}) {
  return list.map((q) => ({ key: `${q.no}`, cells: [cell(q.no), cell(q.issued, 'date'), classCell(q.class, classLabels), cell(q.work), statusCell(q.status, statusLabels), cell(q.units, 'count'), cell(q.newSqft, 'area'), cell(q.remSqft, 'area'), cell(q.valuation, 'money'), cell(q.co), cell(q.unit)] }));
}
export const byWorkLine = (total, byWork) => `${total} permit${total === 1 ? '' : 's'}: ${Object.entries(byWork).map(([w, n]) => `${n} ${w}`).join(', ')}.`;
// Does anything the panel is about to show for these sites hold the marker?
export const marksNotOnList = (sites, rulesView = {}) => (sites ?? []).some((s) => permitRows(s.permits ?? [], rulesView).flatMap((r) => r.cells).some((x) => String(x).includes(NOT_ON_LIST)));

// The supply table: [heading cells], and one row per year with a count of permits and an amount per bucket. A permit count of zero is zero; so is an amount.
export const amountText = (kind, v) => `${num(v)} ${kind === 'units' ? (v === 1 ? 'unit' : 'units') : 'sq ft'}`;
export const supplyColumns = (buckets) => ['Year', ...buckets.map((b) => b.label)];
const cellText = (c, kind) => {
  const p = `${num(c.permits)} permit${c.permits === 1 ? '' : 's'}`;
  if (c.permits > 0 && (c.noFigure ?? 0) >= c.permits) return `${p}, figure not recorded`;
  return `${p}, ${amountText(kind, c.amount)}${c.noFigure ? `, ${num(c.noFigure)} with no figure` : ''}`;
};
export function supplyRows(sup, buckets, { fromYear }) {
  const rows = sup.years.map((y) => ({ key: String(y.year), cells: [`${y.year}${y.partYear ? ' (part year)' : ''}`, ...buckets.map((b) => cellText(y.cells[b.key], b.amount))] }));
  rows.push({ key: 'since', cells: [`Since ${fromYear}`, ...buckets.map((b) => cellText(sup.totals[b.key], b.amount))] });
  return rows;
}
export const commercialLine = (sqft, noFigure = 0) => `Commercial floor area since the first year kept (retail, office, hotel and other commercial added together): ${amountText('sqft', sqft)}.${noFigure ? ` ${num(noFigure)} permit${noFigure === 1 ? ' had' : 's had'} no floor-area figure and add${noFigure === 1 ? 's' : ''} nothing.` : ''}`;
export const partYearNote = (latest) => `The newest year is part of a year: permits issued through ${dateOf(latest)}.`;

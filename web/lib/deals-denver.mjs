// How Denver's parcel and permit facts are shown (web/app/deals/[id]/denver-panel.jsx). Pure: no data of its own and no imports. Every row says where it came from and
// when it was pulled; a value the City did not record says so in a cell, never 0 and never a dash alone; the City's own words and the credit show every time.
export const CREDIT_PARCELS = 'City and County of Denver, Department of Finance / Assessment Division / GIS Section';
export const CREDIT_PERMITS = 'Community Planning Division and Technology Services / Business Applications Support';
export const CITY_WORDS = 'The City says: "PROVIDED AS IS WITHOUT WARRANTY OF ANY KIND" and "NOT FOR ENGINEERING PURPOSES." The text read for this layer requires no notice; the credit is shown as a courtesy.';
export const VALUE_CAVEAT = 'An assessor\'s value is a tax figure, not a market value. Appraised and assessed totals are shown as the City names them; the difference between the two is not documented in the layer, so no market meaning is claimed.';
export const PERMITS_NOTE = 'Issued means the date the permit was paid, per Denver. Only commercial construction permits (type COMMCON) are listed, and some permits have no usable address.';
export const ONE_PARCEL_NOTE = 'The layer holds one year and one area per parcel. These are the parcel\'s figures; they may describe one building or all of them.';
export const NOT_LOADED = 'Denver parcel and permit facts are not loaded: the City\'s tables have not been pulled into this tool yet, so nothing is shown.';
export const NO_COUNTY_LINE = 'Denver parcel and permit facts are shown only when the deal\'s county is Denver. Add the county under Inputs.';
export const NO_INPUT = 'This deal has no street address and no parcel number. Type either under Inputs.';
export const NO_NUMBER = 'The street has no number, so no parcel was searched.';
export const NO_MATCH = 'No stored parcel matches this street and number. Parcels are stored only for apartment and commercial classes; a house, a duplex, a residential condominium and vacant land are not stored. Type the parcel number if you have it. Type the street only, without the city or ZIP.';
export const PARCEL_NOT_FOUND = 'Parcels are stored only for apartment and commercial classes, so a house, a duplex, a residential condominium and vacant land are not stored, and a mistyped number reads the same.';
export const NO_PERMITS = 'No stored commercial construction permits at this parcel. Only permits of type COMMCON are listed, and permits without a usable address are not linked.';
export const REFRESHING = 'Some of these figures are from a refresh that has not finished, or did not finish: a stored document is from another pull than the state record. If this is still here later, the Denver tables need pulling again.';
export const UNREADABLE = 'The Denver facts could not be read just now, so nothing about Denver is shown. The rest of the page is unaffected.';
export const RULES_UNREADABLE = 'The Denver rules (denver.json) could not be read, so nothing about Denver is shown. The rest of the page is unaffected.';
export const FIGURES_UNREADABLE = 'The stored Denver figures could not be read, so nothing about Denver is shown. The rest of the page is unaffected.';
export const NOT_GRADED = 'These facts are shown for checking only. They are not part of the grade.';
export const MATCHED_ON = 'matched on street number, name, direction and type';
export const LOOSE_ALSO = 'also loosely matched';
export const PICK_NOTE = 'Choose one; nothing is picked for you.';
export const NOTES = Object.freeze({
  parcel_not_13_digits: 'The parcel number on this deal is not 13 digits, so the street was used.',
  address_differs: 'The parcel\'s address differs from the deal\'s street.',
  unit_not_found: 'The unit or suite on the deal was not found among these parcels, so all of them are kept.',
  condominium: 'These look like condominium units, each its own parcel. Each figure is that unit\'s, not the building\'s, and the units are not added up.',
});
export const ONE_MAY_MATCH = 'parcel may match. Choose it if it is the right one; nothing is picked for you.';
export const severalWords = (n) => (n === 1 ? `1 ${ONE_MAY_MATCH}` : `${n} parcels match. ${PICK_NOTE}`);
export const moreWords = (n) => `and ${n} more: type a parcel number under Inputs.`;
export const staleWords = (days) => `The Denver tables were pulled ${days} days ago or more. A newer pull may exist.`;
export const sourceLine = (pulledOn, edited, layer = 'parcel') => `Source: Denver ${layer} layer, pulled ${dateOf(pulledOn)}, layer last edited ${dateOf(edited)}`;
export const PICKED_WORDS = 'A principal picked this parcel. It is stored on the deal as a public-record value.';
export const NO_PICK_WHEN_NOT_FOUND = 'That parcel is not in the stored Denver tables, so it was not saved.';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateOf = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s ?? '')) ? `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}, ${s.slice(0, 4)}` : 'not known');
const num = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 0 });
const NOT_RECORDED = 'not recorded';
// One value as text: a number as a number of its kind, a date as words, a stored "unreadable" as that word, anything missing as "not recorded" (never 0).
export function cell(v, kind = 'text') {
  if (v === null || v === undefined || v === '') return NOT_RECORDED;
  if (v === 'unreadable') return 'unreadable';
  if (v === 0 && kind !== 'text' && kind !== 'date') return NOT_RECORDED;   // zero is not a value here: the layer's 0 means none recorded
  if (kind === 'money') return typeof v === 'number' ? `$${num(v)}` : 'unreadable';
  if (kind === 'count') return typeof v === 'number' ? num(v) : 'unreadable';
  if (kind === 'area') return typeof v === 'number' ? `${num(v)} sq ft` : 'unreadable';
  if (kind === 'year') return typeof v === 'number' ? String(v) : 'unreadable';
  if (kind === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? dateOf(v) : 'unreadable';
  return String(v);
}
// The address as the City writes it.
export function addressOf(p) {
  const parts = [`${p.n ?? ''}${p.ns ?? ''}`, p.pre, p.name, p.type, p.post].filter((x) => x !== null && x !== undefined && x !== '' && x !== 'unreadable');
  const unit = p.unit && p.unit !== 'unreadable' ? ` ${p.utype && p.utype !== 'unreadable' ? `${p.utype} ` : ''}${p.unit}` : '';
  return parts.length ? `${parts.join(' ')}${unit}` : NOT_RECORDED;
}
export const yearOf = (p) => (typeof p.comYear === 'number' ? p.comYear : typeof p.resYear === 'number' ? p.resYear : null);
// The rows of one parcel's table: [label, text].
export const NOT_ON_LIST = 'not on the list';
export function parcelRows(p, labels = {}) {
  const label = p.class && p.class !== 'unreadable' ? (Object.hasOwn(labels ?? {}, p.class) ? labels[p.class] : NOT_ON_LIST) : null;
  const cls = [p.class, label].filter((x) => x !== null && x !== undefined && x !== '').join(', ');
  return [
    ['Parcel number', cell(p.s)], ['Address', addressOf(p)], ['Class and use', cls || NOT_RECORDED], ['Class code', cell(p.dclass)], ['Zoning', cell(p.zone)],
    ['Year built', cell(yearOf(p), 'year')], ['Building area, gross', cell(p.comGross, 'area')], ['Building area, net', cell(p.comNet, 'area')], ['Residential area', cell(p.resArea, 'area')],
    ['Land area', cell(p.landArea, 'area')], ['Units', cell(p.units, 'count')],
    ['Appraised land', cell(p.land, 'money')], ['Appraised improvements', cell(p.imp, 'money')], ['Appraised total', cell(p.total, 'money')],
    ['Assessed total, local', cell(p.asLocal, 'money')], ['Assessed total, school', cell(p.asSch, 'money')],
    ['Last sale', `${cell(p.saleDate, 'date')}${cell(p.salePrice, 'money') !== NOT_RECORDED ? `, ${cell(p.salePrice, 'money')}` : ''}`],
  ];
}
// The columns of the side-by-side table when several parcels match.
export const SEVERAL_COLUMNS = Object.freeze(['Parcel number', 'Class', 'Number', 'Unit', 'Building area', 'Units', 'Year built', 'Appraised total']);
export function severalRow(p) {
  return [cell(p.s), cell(p.class), `${cell(p.n)}${p.ns ?? ''}`, cell(p.unit), cell(p.comGross ?? p.comNet ?? p.resArea, 'area'), cell(p.units, 'count'), cell(yearOf(p), 'year'), cell(p.total, 'money')];
}
export function permitRows(list) {
  return list.map((q) => ({ key: `${q.no}`, cells: [cell(q.no), cell(q.issued, 'date'), cell(q.class), cell(q.valuation, 'money'), cell(q.units, 'count'), cell(q.co, 'date'), cell(q.final, 'date'), cell(q.cancel)] }));
}
export const NOT_ON_LIST_LINE = 'Not on the list: the city\'s record held a value that is not on this app\'s list for that field, so the value is not stored or shown. The lists are placeholders until a principal confirms them.';
// Does anything the panel is about to show for these candidates (their facts, their one-line rows, their permits) hold the marker?
// `list`: the side-by-side table of several candidates shows only its own cells; the one-parcel view shows the facts and the permits.
export function marksNotOnList(candidates, labels = {}, { list = false } = {}) {
  return (candidates ?? []).some((c) => (list ? severalRow(c.parcel) : [...parcelRows(c.parcel, labels).map((r) => r[1]), ...permitRows(c.permits ?? []).flatMap((r) => r.cells)]).some((x) => String(x).includes(NOT_ON_LIST)));
}
export const PERMIT_COLUMNS = Object.freeze(['Permit', 'Issued', 'Class', 'Valuation', 'Units', 'Certificate of occupancy', 'Final', 'Cancelled']);

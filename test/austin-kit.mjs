// Invented City of Austin records for the tests: no permit number, street, name or figure here is real. Permit numbers start with 9; the streets are the invented ones the Denver
// tests use (QUILLON, SAMPLE, EXAMPLE, ZEPHYR, MARIGOLD, TESTVILLE, ANYTOWN, BORROWDALE). A row has the shape the metadata and the aggregate answers showed (Socrata sends every
// number as a string and a timestamp without a zone), which is UNCONFIRMED for real rows. Nothing here was read from the service.
export const NOW = new Date('2026-12-12T10:00:00Z');
export const MULTI = 'C- 105 Five or More Family Bldgs';

export const rowAttrs = (o = {}) => ({ project_id: '9000001', permit_number: '9026-000001 BP', issue_date: '2026-06-01T00:00:00.000', calendar_year_issued: '2026', permittype: 'BP', permit_class_mapped: 'Commercial', permit_class: MULTI,
  work_class: 'New', status_current: 'Final', housing_units: '118', total_new_add_sqft: '90000', remodel_repair_sqft: undefined, total_job_valuation: '7000000', certificate_of_occupancy: 'Yes', original_address1: '4417 E QUILLON WAY', original_zip: '78701',
  jurisdiction: 'AUSTIN FULL PURPOSE', ...o });

const NAMES = ['QUILLON', 'SAMPLE', 'EXAMPLE', 'ZEPHYR', 'MARIGOLD', 'TESTVILLE', 'ANYTOWN', 'BORROWDALE'];
const CLASSES = [MULTI, 'C-1000 Commercial Remodel', 'C-1001 Commercial Finish Out', 'C- 327 Stores & Customer Services', 'C- 324 Office, Bank & Professional Bldgs', 'C- 213 Hotels, Motels, & Tourist Cabins'];
const WORKS = ['New', 'Remodel', 'Remodel', 'Addition', 'Shell', 'Addition and Remodel'];
// n permit rows over invented streets, years 2016 to 2026, ids 9000001 up; every few rows a different class and work class.
export function manyRows(n) {
  return Array.from({ length: n }, (_, i) => {
    const year = 2016 + (i % 11);
    const work = WORKS[i % WORKS.length];
    return rowAttrs({ project_id: String(9000001 + i), permit_number: `9${String(i % 1000).padStart(3, '0')}-${String(i + 1).padStart(6, '0')} BP`, issue_date: `${year}-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 11)).padStart(2, "0")}T00:00:00.000`, calendar_year_issued: String(year),
      permit_class: CLASSES[i % CLASSES.length], work_class: work, housing_units: i % 6 === 0 ? String(20 + (i % 90)) : undefined, total_new_add_sqft: work === 'New' ? String(5000 + i) : undefined, remodel_repair_sqft: work === 'Remodel' ? String(2000 + i) : undefined,
      total_job_valuation: work === 'New' ? String(1000000 + i) : undefined, original_address1: `${100 + (i % 900)} ${i % 2 ? 'E ' : ''}${NAMES[i % NAMES.length]}${Math.floor(i / NAMES.length) % 5 || ''} ${['ST', 'AVE', 'WAY'][i % 3]}`.replace(/\s+/g, ' '),
      original_zip: ['78701', '78702', '78703', '78704'][i % 4], jurisdiction: i % 17 === 0 ? 'AUSTIN LTD' : 'AUSTIN FULL PURPOSE' });
  });
}
// A grouped supply row as the service sends it (every number a string).
// uc and sc (permits with a figure) default to every permit of the group when its sum is given and to none when it is null; pass them to say otherwise, or `null` to leave the key out.
export const groupRow = (zip, year, cls, n, u, s, uc = u === null ? 0 : n, sc = s === null ? 0 : n) => ({ original_zip: zip, calendar_year_issued: String(year), permit_class: cls, n: String(n), ...(u === null ? {} : { u: String(u) }), ...(uc === null ? {} : { uc: String(uc) }), ...(s === null ? {} : { s: String(s) }), ...(sc === null ? {} : { sc: String(sc) }) });

// The description text the City's metadata carried on 2026-12-10 (a public disclaimer and a link; no name in it). The rule file holds its length and SHA-256.
export const LICENCE_DESCRIPTION = "<a href=\"https://data.austintexas.gov/stories/s/ranj-cccq\" target=\"_blank\">View the City of Austin Open Data Terms of Use</a>\n\nBuilding, Electrical, Mechanical, and Plumbing Permits and Driveway/Sidewalk Permits issued by the City of Austin.  Includes relevant details such as issue date, location, council district, expiration date, description of work, square footage, valuation, and units.\n\nThis dataset is compliant with the Building & Land Development Specification (BLDS) data standard.\n\nAustin Development Services Data Disclaimer:\n----------------------------------------------------------------------------------------------\n1. The data provided are for informational use only and may differ from official department data.\n2. Austin Development Services\u2019 database is continuously updated, so reports run at different times may produce different results. Care should be taken when comparing against other reports as different data collection methods and different data sources may have been used.\n3. Austin Development Services does not assume any liability for any decision made or action taken or not taken by the recipient in reliance upon any information or data provided.";

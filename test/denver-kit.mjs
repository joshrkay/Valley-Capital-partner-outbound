// Invented Denver records for the tests: no schedule number, street or permit here is real. Schedule numbers start with 9 and are made up; the streets are not Denver's.
export const parcelAttrs = (o = {}) => ({ OBJECTID: 1, SCHEDNUM: '9000000000001', SITUS_ADDR_NBR: '4417', SITUS_ADDR_NBR_SUFFIX: null, SITUS_STR_NAME_PRE_DIR: 'E', SITUS_STR_NAME: 'QUILLON', SITUS_STR_NAME_POST_TYPE: 'WAY', SITUS_STR_NAME_POST_DIR: null,
  SITUS_UNIT_TYPE: null, SITUS_UNIT_IDENT: null, SITUS_ZIP: '80299', PROP_CLASS: '1225', D_CLASS: 'MULTI-UNIT 5+', D_CLASS_CN: 'Apartments', ZONE_10: 'G-MU-5', APPRAISED_LAND_VALUE: 1000000, APPRAISED_IMP_VALUE: 6650000,
  APPRAISED_TOTAL_VALUE: 7650000, ASSESSED_TOTAL_VALUE_LOCAL: 500000, ASSESSED_TOTAL_VALUE_SCH: 480000, LAND_AREA: 20000, RES_ORIG_YEAR_BUILT: 0, RES_ABOVE_GRADE_AREA: 0, COM_ORIG_YEAR_BUILT: 1998, COM_GROSS_AREA: 90000, COM_NET_AREA: 80000,
  COM_STRUCTURE_TYPE: 'Apartment', TOT_UNITS: 118, SALE_DATE: 1500000000000, SALE_PRICE: 5000000, ...o });
export const permitAttrs = (o = {}) => ({ OBJECTID: 1, PERMIT_NUM: '2026-COMMCON-0001', DATE_ISSUED: Date.UTC(2026, 5, 1), CLASS: 'Alteration/Tenant Finish', UNITS: 0, VALUATION: 250000, FINAL_DATE: null, CANCEL: 'No', DATE_CO_ISSUED: null, SCHEDNUM: '9000000000001',
  ADDRESS_NUMBER: '4417', ADDRESS_STREETDIR: 'E', ADDRESS_STREETNAME: 'QUILLON', ADDRESS_STREETTYPE: 'WAY', ADDRESS_UNITTYPE: null, ADDRESS_UNIT: null, ...o });
export const NOW = new Date('2026-12-12T10:00:00Z');
// n parcels spread over invented streets, each with a number; OBJECTIDs 1..n. Classes cycle through kept and dropped ones when `mixed`.
export function manyParcels(n, { mixed = false } = {}) {
  const names = ['QUILLON', 'SAMPLE', 'EXAMPLE', 'ZEPHYR', 'MARIGOLD', 'TESTVILLE', 'ANYTOWN', 'BORROWDALE'];
  return Array.from({ length: n }, (_, i) => parcelAttrs({ OBJECTID: i + 1, SCHEDNUM: String(9000000000000 + i + 1), SITUS_ADDR_NBR: String(100 + (i % 900)), SITUS_STR_NAME: `${names[i % names.length]}${Math.floor(i / names.length) % 5 || ''}`.trim(), SITUS_STR_NAME_PRE_DIR: i % 2 ? 'E' : null,
    PROP_CLASS: mixed ? ['1225', '2212', '1215', '0200', '1230', '2215', '9100', '1250'][i % 8] : '1225' }));
}
export function manyPermits(n, parcels) {
  return Array.from({ length: n }, (_, i) => { const p = parcels[i % parcels.length]; return permitAttrs({ OBJECTID: i + 1, PERMIT_NUM: `2026-COMMCON-${String(i + 1).padStart(5, '0')}`, SCHEDNUM: p.SCHEDNUM, DATE_ISSUED: Date.UTC(2020 + (i % 6), (i % 12), 1 + (i % 27)), ADDRESS_NUMBER: p.SITUS_ADDR_NBR, ADDRESS_STREETNAME: p.SITUS_STR_NAME }); });
}

// The licence text both layers' items carry, as the plan quoted it (itemInfo.licenseInfo, read 2026-12-10). It is a disclaimer and indemnity only.
export const LICENCE = `USE CONSTRAINTS — The City and County of Denver is not responsible and shall not be liable to any user or recipient for damages of any kind arising out of the use of data or information provided by the City and County of Denver, including the installation of the data or information, its use, or the results obtained from its use. ANY DATA OR INFORMATION PROVIDED BY THE City and County of Denver IS PROVIDED AS IS WITHOUT WARRANTY OF ANY KIND, EITHER EXPRESSED OR IMPLIED, AND THE RECIPIENT HEREBY WAIVES ANY AND ALL SUCH WARRANTIES, INCLUDING, BUT NOT LIMITED TO, ANY WARANTY AS TO THE ACCURACY OR COMPLETENESS OF THE INFORMATION AND THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE. Data or information provided by the City and County of Denver shall be used and relied upon only at the user's sole risk, and the user agrees to indemnify and hold harmless the City and County of Denver, its officials, officers and employees from any liability arising out of the use, reproduction or dissemination of the data/information provided. NOT FOR ENGINEERING PURPOSES.`;

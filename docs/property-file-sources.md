# Free public data for a commercial property file: six metros

Desk research of December 10, 2026, for the place-research side of the deal file (one loan plus its property). The question: which free public sources can fill a property file for a hotel, an apartment building or a retail centre in the six buy-box metros (Austin, Denver, Los Angeles, Phoenix, Las Vegas, San Diego), by location or parcel, on terms that allow software to use them.

Every entry has one of two marks:

- **READ**: read on the source's own page on 2026-12-10.
- **SEARCH**: seen only in search results; the page itself was not read, because the host was blocked, refused the client or showed a robot check.

How it was read: plain `curl` with the default user agent, one or two requests per page, no bulk downloads, no sample records. Nothing was fetched where a site returned "Access Denied" or a robot challenge, and nothing was done to get round those. Quoted sentences are word for word from the page. Three of them were fetched a second time, separately, the same day and matched: FEMA's robots rule, the Census API terms and the Texas Comptroller's hotel page.

No source here is built yet. Before any adapter is built, a short spike moves its facts from SEARCH to READ, and a recommendation of "needs a decision" waits for a principal's recorded decision. No prospect data is in this file: no owner names, applicant names or street addresses are copied here.

## Summary (five lines)
1. Usable by software now on the page's own words: Census ACS and County Business Patterns (API with a key, notice required), Austin permits (dataset licence "Public Domain U.S. Government"), Denver parcels and commercial permits ("ACCESS CONSTRAINTS: None"), Douglas CO open data ("without any registration requirement, license requirement or restrictions on their use"), and HUD's insured-mortgage, inspection and Section 8 files.
2. Changed for the worse: FEMA's flood-map service sits under a path that FEMA's robots.txt disallows for all robots, so it needs a decision; Maricopa's free files carry a commercial-use condition under Arizona law; Clark NV's parcel data is sold under a no-resale licence.
3. Texas hotel receipts by property are not published: the Comptroller's page says Senate Bill 1086 "prohibits state agencies from posting hotel receipts information from a business on a public website". Nothing property-level was found for CO, CA, AZ or NV.
4. Property facts by parcel are open for Denver (appraised and assessed values, year built, areas, units, sale price) and LA County (use code, year built, square feet, units, land and improvement value, no owner field); Phoenix has no address-level permit data on its portal; BPS permits cover residential units only.
5. Still unread because the host is blocked or challenged: FEMA (NFHL terms, OpenFEMA, NRI), BLS, HUD USER (FMR API, LIHTC), the Forest Service, Zillow, Apartment List, OSM, state cleanup lists, TxDOT, Travis, Williamson, Hays, Orange, San Diego, Los Angeles and San Diego city permits.

## Verdict key
The verdict words are this note's own: **software may use**, **needs a decision**, **by hand only**. "Firm" means a quoted sentence on the page decides it.

## 1. Flood
| Source | Gives | Level | Reached by | Terms and robots | Limits | Recommendation |
|---|---|---|---|---|---|---|
| FEMA NFHL public MapServer (hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer) | Flood zone, elevation | Point | ArcGIS REST | **READ robots, hazards.fema.gov/robots.txt:** `User-agent: *` ... `Disallow: /arcgis` and `Disallow: /*?*`. The service path starts `/arcgis`, and REST queries use `?`. No terms page read (www.fema.gov returns "Access Denied" to the client). **The service metadata was not requested**, because robots disallows the path | A query sends coordinates to FEMA | **Changed to: needs a decision.** Under the repo's robots rule this path is not allowed. Ask FEMA in writing, or use FEMA's bulk NFHL download instead (not read) |
| OpenFEMA (www.fema.gov/api/open/v1) | Claims, policies by area | ZIP, tract, county | REST | **SEARCH only.** www.fema.gov answered every request, robots.txt included, with HTTP 403 "Access Denied". Search summary: no key; 1,000 records default, 10,000 max | | Provisional: software may use. Page unread |

## 2. Risk by area
| Source | Gives | Level | Reached by | Terms | Limits | Recommendation |
|---|---|---|---|---|---|---|
| FEMA National Risk Index (hazards.fema.gov/nri) | Hazard risk scores | Tract, county | Bulk files | robots (READ): `/nri/report/viewer` disallowed; the data-resources page itself returned 403 (redirect to www.fema.gov). **SEARCH:** a data.gov record shows "usa.gov/government-works" | Modeled | Provisional: software may use bulk files. Terms unread |
| USFS Wildfire Risk to Communities | Wildfire risk | Tract, community, pixel | Bulk download | **SEARCH only** (fs.usda.gov, wildfirerisk.org not allowed here) | Modeled | Provisional |

## 3. People and rents by tract
| Source | Gives | Level | Reached by | Terms and robots | Limits | Recommendation |
|---|---|---|---|---|---|---|
| Census Data API: ACS 5-year (api.census.gov/data/2024/acs/acs5) | Median gross rent (B25064_001E, "Estimate!!Median gross rent"), income, vacancy, tenure | Tract, block group, county | REST, free key | **READ** terms, www.census.gov/data/developers/about/terms-of-service.html: "You may use the Census Bureau API to develop a service or service to search, display, analyze, retrieve, view and otherwise "get" information from Census Bureau data." And: "All services, which utilize or access the API, should display the following notice prominently within the application: "This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau."" And: "If the Census Bureau reasonably believes that you have attempted to exceed or circumvent these limits, your ability to use the API may be temporarily or permanently blocked." Also bars identifying "any individual person, household, business or other entity". **READ** query-limits page: "You can include up to 50 variables in a single API query. An API key must be used with all data queries"; keys are free. robots www.census.gov: `User-agent: *` disallows only `/search-results.html`; api.census.gov/robots.txt returned "Request Rejected" (no rule). Latest ACS 5-year vintage found: 2024 (2025 returns 404) | Tract figures lag 1 to 2 years; margins of error; not a building's rent. No numeric rate limit is stated | **Software may use (firm).** Show the notice; do not claim Census endorsement |
| Census geocoder (geocoding.geo.census.gov) | Address to coordinates, tract, county | Address | REST; batch | **READ** API document "Last updated 02/2026": "There is currently an upper limit of 10,000 records per batch file." Benchmarks are listed at /geocoder/benchmarks. No terms sentence on that document | **Sends the street address to the Bureau** | Needs a decision on sending addresses out; the Census API terms above probably govern, unconfirmed |

## 4. Fair market rents
| Source | Gives | Level | Reached by | Terms | Limits | Recommendation |
|---|---|---|---|---|---|---|
| HUD USER FMR and Small Area FMR | Rent standards | Metro, county, ZIP | API with token | **SEARCH only.** www.huduser.gov answered with a "verify you're not a robot" JavaScript challenge (HTTP 202), on robots.txt and the terms page. Not bypassed | Benchmark, not market rent | Provisional: software may use. Needs a human to read the terms page |

## 5. HUD property-level files (www.hud.gov, READ)
| Source | Gives (real columns) | Level | Reached by | Terms | Limits | Recommendation |
|---|---|---|---|---|---|---|
| Insured multifamily mortgages, active and terminated (hud.gov/hud-partners/multifamily-fhasl-active) | "FHA Project Number, Project Name, Project City/State/Zip, Number of total Units (or total beds for health and hospital care), Initial/Final Endorsement Dates, **Original Mortgage Amount**, First Payment Date, **Maturity Date**, Term of loan in months, **Interest Rate**, Monthly Principal and Interest Payment, Amortized Unpaid Principal Balance, **Holding Lender Name/City/State, Servicing Lender Name/City/State**, Section of the Act Code, TE code, TC code". "Current as of November 30, 2026"; updated monthly | Property (no street address in the list; city, state, ZIP only) | Excel files | No terms or licence sentence on the page. hud.gov robots.txt read in part only | UPB is a schedule figure: "Actual UBP may differ". Join to others by name and city, since there is no street | **Software may use.** No restriction found on the page; robots rule for the file path not confirmed |
| Multifamily physical inspection scores (hud.gov/stat/mfh/inspection-scores) | Score and release date per project. "Data, as of December 1, 2026" | Property | Excel, PDF | none on page | Only HUD-related projects | Software may use (same caveat) |
| Multifamily Assistance and Section 8 database (hud.gov/hud-partners/multifamily-assist-section8-database) | Two tables, contract and property, linked by property id; fields `assisted_units_count`, `property_total_unit_count`. "Current as of 12/01/2026"; refreshed monthly | Property, contract | Excel, Access | Page disclaimer: furnished "for the convenience of interested parties" with no warranty. No use restriction | Several contracts can share one property | Software may use (same caveat) |
| LIHTC database, Multifamily Properties Assisted (HUD ArcGIS) | | Property | | **SEARCH only** (huduser.gov challenged; HUD's ArcGIS host not allowed) | | Provisional |

## 6. New supply
| Source | Gives | Level | Reached by | Terms | Limits | Recommendation |
|---|---|---|---|---|---|---|
| Census BPS (census.gov/construction/bps/sample.html, READ) | Files: current month, year to date, annual, cumulative, at state, MSA, county and place level | Place, county, metro | TXT files | Same Census site policies; no separate terms read | Page says: "The collection of nonresidential Building Permit data was discontinued in 1995." So **no hotel or retail permits**, only housing units | Software may use for apartment supply; useless for hotels and retail |
| Austin Issued Construction Permits (data.austintexas.gov, id 3syk-w9eu) **READ** | Columns include `permit_location`, `tcad_id`, `legal_description`, `issue_date`, `total_existing_bldg_sqft`, `total_new_add_sqft`, `total_job_valuation`, `number_of_floors`, `housing_units`, `original_address1`, `latitude`, `longitude`, `certificate_of_occupancy`, `total_lot_sq_ft`; also contractor and applicant names and phones (leave these out). Updated within days (rowsUpdatedAt Dec 2026) | Address, appraisal-district id | Socrata API | Metadata: `licenseId` "USGOV_WORKS", licence name "Public Domain U.S. Government", terms link usa.gov/government-works. Description: "The data provided are for informational use only and may differ from official department data." The city's Terms of Use page is script-rendered; its text was not readable. robots (data.austintexas.gov): `Crawl-delay: 1`; only /browse query pages disallowed | `tcad_id` joins to the Travis appraisal record | **Software may use (firm on the dataset licence).** Read the city's terms text by hand once **Built, switched off (docs/austin.md):** a pull of the allow-listed columns only (never the contractor and applicant columns, `description`, `legal_description`, `permit_location`, `tcad_id`, the coordinates or `link`), refused before any request until `config.json` `place.austin` records a principal's decision; the City's Terms of Use page is still unread. |
| Denver commercial and residential construction permit points (Denver ArcGIS, services1.arcgis.com/zdB7qR0BtYrg0Xpl, layers `ODC_DEV_COMMERCIALCONSTPERMIT_P` and `ODC_DEV_RESIDENTIALCONSTPERMIT_P`) **READ** | Commercial layer columns: `DATE_ISSUED`, `PERMIT_NUM`, `ADDRESS`, `CLASS`, `UNITS`, `VALUATION`, `DATE_CO_ISSUED`, `SCHEDNUM`, `NEIGHBORHOOD`; also `CONTRACTOR_NAME` (leave out) | Address, parcel schedule number | ArcGIS REST, 2,000 records a call | Item licence text: "USE CONSTRAINTS": the City "is not responsible and shall not be liable"; data "PROVIDED "AS IS""; user "agrees to indemnify and hold harmless" the City; "NOT FOR ENGINEERING PURPOSES." No bar on commercial or automated use | "there may still be permits whose location is unknown" | **Software may use.** Disclaimer and indemnity only |
| Las Vegas OpenData Building Permits (services1.arcgis.com/F1v0ufATbBQScMtY, `OpenData_Building_Permits_`) **READ** | `APNO`, `APTYPE`, `WORKTYPE`, `BLDGAPPLSTATUS`, `ISSDTTM`, `DECLVLTN`, `CALCVLTN`, address parts, `PRCLID` (parcel id), `COMM`, `RES`; also `LEGALOWNER`, `APPLICANT`, `NAME`, `CONTACTINFO` (personal; never request). 2,211,037 records; "Last Updated on: Sun Dec 6 2026" | Address, parcel | ArcGIS REST, 1,000 a call | Licence text is a disclaimer only: the City "makes no warranty, representation or guarantee"; no grant and no bar | | Needs a decision (light): no licence stated either way |
| Phoenix **READ** (phoenixopendata.com, CKAN API) | The only permit dataset is `phoenix-az-building-permit-data`: "exported from the State of the Cities Data Systems (SOCDS) Building Permits Database", licence "Open Data Commons Attribution License", modified 2023-03-24. Portal default licence "Creative Commons Attribution". robots disallows only /contact and activity pages | City totals, not address | CKAN API | | **No address-level permit dataset on the portal.** A map service exists on Phoenix's map portal (not read) | Gap; open question |
| Denver (permits above), Los Angeles (data.lacity.org), San Diego (data.sandiego.gov) | | | | LA and San Diego city hosts are not allowed here: **SEARCH only** | | LA and San Diego: provisional, needs a decision |

## 7. Assessor and parcel layers
| County | READ on its own page (2026-12-10) | Real fields | Owner names | Terms quote | Recommendation |
|---|---|---|---|---|---|
| Jefferson CO | Not re-read; repo records CC BY 4.0, read 2026-11-23 | per repo code | Excluded by code | repo | Software may use (already decided) |
| Denver CO | Parcel layers on Denver's ArcGIS (services1.arcgis.com/zdB7qR0BtYrg0Xpl); canonical `ODC_PROP_PARCELS_A` (layer 245) and the hosted `CCD_Parcels_12_2024` (Dec 2024 copy; metadata says "Updates are published daily") | `SCHEDNUM`, `PROP_CLASS`, `D_CLASS`, `ZONE_10`, `APPRAISED_LAND_VALUE`, `APPRAISED_IMP_VALUE`, `APPRAISED_TOTAL_VALUE`, `ASSESSED_*` values, `LAND_AREA`, `RES_ORIG_YEAR_BUILT`, `RES_ABOVE_GRADE_AREA`, `COM_ORIG_YEAR_BUILT`, `COM_GROSS_AREA`, `COM_NET_AREA`, `COM_STRUCTURE_TYPE`, `TOT_UNITS`, `SALE_DATE`, `SALE_PRICE` | **Present** (`OWNER_NAME`, `OWNER_ADDRESS_*`): never request | Item licence on the hosted layer: "ACCESS CONSTRAINTS: None. USE CONSTRAINTS: The City and County of Denver is not responsible and shall not be liable..." (disclaimer and indemnity). Layer text: "not of survey quality". Max 2,000 records a call. robots for services1.arcgis.com: none (the URL is invalid) | **Software may use (firm on the item licence).** Appraised and assessed are not market. The Denver open-data hub page is not allowed here |
| Adams CO | Assessor Maps and Data page (adamscountyco.gov): "These downloadable text files are complete records within the Assessor's database and are designed to be used for reporting needs by the public. Updated bi-annually." Last updated 05/04/2026, next "after 01/01/2027". Admin and Appraisal dumps with file layouts; GIS data link | not listed on page | Likely in the Admin dump (unconfirmed) | "Adams County makes no representations or warranty as to the completeness, accuracy, timeliness, or content of any data". No licence. robots: `Crawl-delay: 10` | Needs a decision (no licence either way) |
| Douglas CO | Open Data Guidelines (douglasco.gov/documents/open-data-guidelines.pdf): "Open Data sets are available on the Open Data Portal without any registration requirement, license requirement or restrictions on their use provided that the County may require a third party ... to explicitly identify the source and version of the Open Data set". Assessor page: Real Estate Data Center has "Assessor Data Downloads"; "DougCo Hub" is "our primary catalog of publicly available tabular data" | not read (hub blocked) | unknown | robots (www.douglasco.gov): **`Crawl-delay: 60`** | Software may use for hub data, with credit; one request a minute. Parcel layer itself unread |
| Arapahoe CO | Assessor GIS pages: "GIS Data Download" embeds "Arapahoe County Open GIS Data"; DataFTP page gives a web extract site at gis.arapahoegov.com and says "Our FTP site has been replaced" | not read | unknown | No terms on the pages read. Host gis.arapahoegov.com is not allowed here | Needs a decision; unread |
| Maricopa AZ | Data Downloads page and FAQ (mcassessor.maricopa.gov): "Files available on the Assessor's Data Downloads page are free to download." and "No form is needed simply to download a publicly available file. However, if you plan to use the information for a commercial purpose, you are responsible for complying with all applicable Arizona laws that govern the commercial use of public records." The Office offers a "Commercial Purpose Public Record Request Form". Files: Secured Master, Residential Master, Commercial Master ("Square Footage, construction year, type of building"), Apartment Master ("number of units, complex name"), Sales Affidavits ("parcel number, grantor, grantee, sales date, and sales price"). robots: `/mcs/` and `/?` disallowed | Column names not on the page | **Present** in Secured Master and notices | Disclaimer: "does not guarantee the accuracy of the data". The hosted parcel layer's "commercial intent" bar is **SEARCH only** (services.arcgis.com blocked) | **Needs a decision** (commercial-purpose law). Files only; by hand for the layer |
| Clark NV | **READ** (clarkcountynv.gov): "Assessor's Parcel Data ... ownership and mailing address, property location, land use and valuation ... $2,500 for the entire county". Subscription: "the data may not be resold, and is attained solely for the use of that Company/Agency", $7,500 a year. Assessor tax roll files are "available for purchase" (secured roll, residential and commercial extractions, sales) | Layouts exist, not read | Yes | Free GIS list: "this data is for reference only" and has no parcel roll | **Paid licence only.** Not free; a purchase decision |
| Los Angeles CA | LA County Assessor Parcel Data Roll 2026 (catalog record on data.lacounty.gov, READ) | Data dictionary: `AIN`, `Property Use Code`, `Year Built`, `Effective Year`, `Square Footage Main`, `Number of Units`, `Number of Buildings`, `Land Value`, `Improvement Value`, `Total Value`, exemptions, `Taxable Value`, situs address parts, latitude, longitude, roll year | No owner field in the dictionary | licenseInfo: "All users of the maps and data ... agree to the "Terms of Use" outlined on the County of LA Enterprise GIS (eGIS) Hub". The terms page is on a blocked host. robots (data.lacounty.gov): `Crawl-delay: 60` | Needs a decision until the eGIS terms are read |
| Travis, Williamson, Hays TX; TxGIO | **SEARCH only** (hosts not allowed) | | | | Needs a decision |
| Orange CA, San Diego CA (SanGIS) | **SEARCH only.** www.sangis.org is allowed but its pages are script-rendered; the legal text did not load; robots: `Crawl-delay: 60` | | | | Needs a decision |

## 8. Hotel revenue by property
| Source | Gives | Level | Reached by | Terms | Limits | Recommendation |
|---|---|---|---|---|---|---|
| Texas Comptroller, Hotel Data Search (comptroller.texas.gov/transparency/open-data/hotel-receipts/) **READ** | Page: "Historically, the Texas Comptroller's Hotel Data Search tool provided hotel tax information as reported by hotels. Senate Bill 1086 passed during the 85th legislative session now prohibits state agencies from posting hotel receipts information from a business on a public website. However, users may access Hotel Occupancy Tax data using our Secure Information and File Transfer (SIFT) site. A user login is required to comply with Tax Code Section 156.155." FAQ (taxes/hotel/faq.php): the search page "was removed ... in accordance with Senate Bill 1086"; "Users are still permitted to request the data by submitting an open records request." | Was property; now nothing public | SIFT login; open-records request | robots: /transparency/ and /taxes/ allowed | Not published by property | **By hand only.** A person may use SIFT or an open-records request |
| Texas local HOT reporting (Local Hotel Occupancy Tax Reporting, 2022 to 2025) **READ** (catalog record via data.austintexas.gov; dataset from data.texas.gov) | One row per city or county: `name`, `type`, `fiscalyear`, `total_revenue_351`, `tax_rate_351`, allocation amounts. Comptroller page: reported by the local government under Tax Code 351.009 and 352.009 | City, county | Open-data API | Catalog licence "Public Domain" | Not per hotel; the Comptroller page does not say it is verified | Software may use for city totals |
| Colorado, California, Arizona, Nevada | **SEARCH only.** Nothing property-level found; Colorado state reports are county totals, California TOT are city and county totals | | | | | City totals only; open question |

## 9. Environmental
| Source | Gives | Level | Reached by | Terms and robots | Limits | Recommendation |
|---|---|---|---|---|---|---|
| EPA ECHO (echo.epa.gov) **READ** | Web services page: public REST services (XML, JSON, JSONP) for facility search, detailed facility reports, enforcement cases. "To download a large volume of data, please use the ECHO Data Downloads." Data in ECHO "are updated weekly" (data downloads page). robots: `User-agent: *` `Crawl-delay: 10`; disallows `/facilities/facility-search/results/`, `/detailed-facility-report/`, `/enforcement-case-report/` (the web pages, not the REST host) | Facility | REST; bulk | No terms sentence found on echo.epa.gov. EPA's site policy (www.epa.gov) and the REST host (echodata.epa.gov) are not allowed here | Reporting lags by state | Software may use bulk downloads; the REST terms need the EPA policy read. Provisional |
| FRS, GeoTracker, TCEQ LPST, Colorado OPS, ADEQ, NDEP | | | | **SEARCH only** | | Provisional |

## 10. Jobs and economy by county
| Source | Gives | Level | Reached by | Terms | Limits | Recommendation |
|---|---|---|---|---|---|---|
| Census County Business Patterns (api.census.gov/data/2023/cbp) | Establishments, jobs, payroll by industry | County, ZIP | API with key | **READ:** the 2023 vintage answers; 2024 returns 404. Same Census API terms as ACS (quoted above) | About a 3-year lag | **Software may use (firm)** |
| BLS Public Data API | | County, metro | API | **SEARCH only.** www.bls.gov returned "Access Denied" (HTTP 403) to the client, robots.txt included | | Provisional |

## 11. Rent indexes
| Source | Terms | Recommendation |
|---|---|---|
| Zillow ZORI, Apartment List | **SEARCH only** (hosts not allowed). Search: Zillow's data page asks for attribution; commercial use not addressed. Apartment List: no terms found | Needs a decision; ask in writing |

## 12. Places and roads
| Source | Terms | Recommendation |
|---|---|---|
| OpenStreetMap, EPA Walkability Index, TxDOT counts | **SEARCH only** (hosts not allowed) | Provisional; read ODbL and the walkability licence by hand |

## By metro
| Metro | Assessor layer | Permits by address | Hotel receipts by property |
|---|---|---|---|
| Austin | Travis, Williamson, Hays: unread | Austin dataset, public-domain licence, joins to appraisal id | None (state law) |
| Denver | Denver open (values, year built, area, units); Douglas open data; Adams dumps (no licence); Arapahoe unread; Jefferson used | Denver permit points with parcel number | None found |
| Los Angeles | County roll 2026 (terms unread); Orange unread | LA city unread | None found |
| Phoenix | Maricopa free files, commercial-purpose condition | None on the city portal | None found |
| Las Vegas | Clark: sold, no resale | City dataset, 2.2 million records, no licence stated | None found |
| San Diego | SanGIS unread | City unread | None found |

## What the evidence does not establish
- Terms for FEMA (NFHL, OpenFEMA, NRI), BLS and HUD USER: their sites refused or challenged the client, so only FEMA's robots rule was read.
- Whether FEMA grants an exception to its `/arcgis` robots rule, or the bulk NFHL download is free to reuse.
- Real column names for Maricopa, Adams, Douglas and Clark files (only their descriptions and, for Clark, layouts that were not opened).
- Any licence for Travis, Williamson, Hays, Orange, San Diego, the two other city permit portals, Zillow, Apartment List, OSM and the state cleanup lists.
- Whether a Denver "ACCESS CONSTRAINTS: None" line also sits on the canonical layer; it was read on the hosted copy and the canonical item shows disclaimer text only (resolved on December 10, 2026: it does not; the canonical items carry the disclaimer and indemnity only). Denver's open-data hub terms and Esri's terms for the hosted service are still unread, so the Denver pull ships off until a principal records a decision (docs/denver.md).
- Whether hotel revenue exists anywhere by property outside Texas, and whether Texas open-records data may be reused.
- Whether a street address sent to the Census geocoder is acceptable.
- The Douglas and LA parcel field lists, and ownership fields for Adams.

## Open questions
1. Will FEMA allow service queries despite `Disallow: /arcgis`, or should the flood zone come from the bulk file?
2. Does Arizona's commercial-purpose public-records rule apply to a firm's automated, internal use of Maricopa files? (Counsel.)
3. Does Clark County's licence let a firm store derived facts, not the file, given "may not be resold"?
4. LA County eGIS terms, SanGIS legal notice and Austin's terms text need a person to read them. (The Austin pull is built and switched off until a principal records that decision: docs/austin.md.)
5. Is there an address-level Phoenix permit source (its map portal or ShapePHX)?
6. Retest FEMA, BLS and HUD USER from a session those hosts allow, or by hand.

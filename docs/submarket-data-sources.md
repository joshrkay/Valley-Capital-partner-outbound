# Sub-market data for distressed CRE loans: how a small firm can get it

Research note, 2026-12-10. Properties: hotels, apartments (multifamily), retail centres. Metros: Austin, Denver, Los Angeles, Phoenix, Las Vegas, San Diego. The research pass changed nothing in any repository, used no login or key and downloaded no data file. Filed here afterwards as written, with one cross-reference corrected.

## How to read the marks

- **READ** = I read the claim on the source's own page today (2026-12-10), or the earlier repo note says it was read on 2026-12-10 (marked "READ in repo note").
- **SEARCH** = seen only in a search result or a third-party page. Treat every term, price and coverage claim marked SEARCH as **unverified**.
- **Why so much is SEARCH:** this session's network blocked almost every vendor, broker and tourism host (list in section 6). Only a few hosts answered. So the vendor and broker terms below are leads to confirm, not facts. I did not work round any block.
- Observed fact = said by a page. Inference = my reading. Recommendation = my advice, labelled.
- Search queries were generic (no firm, bank, person or property names).

Cross-reference: `docs/property-file-sources.md` (free data for one property), `docs/area.md` (Census ZIP and county figures already built), `docs/denver.md` (Denver parcels and commercial permits, built but off). The Austin permit slice is being built.

---

## 1. One-page answer

### What exists already, and what it covers (observed from the repo notes)

| Need | Already met by | Still missing |
|---|---|---|
| Apartments: renter share, rental vacancy, median rent, income at ZIP area and county | `docs/area.md` (ACS 2024 5-year, ZIP areas, margins shown) | Asking and effective rent, rent growth, absorption, sales, cap rates. ACS is survey-based, lags 1 to 2 years, and is not market rent |
| Apartments: new supply | Denver permit points (off, needs a decision); Austin permits by ZIP and year (being built); Census permits by city (below) | Units under construction and delivered as vendors define them; Phoenix address-level permits; LA, San Diego, Las Vegas unread or no licence |
| Retail and hotels: jobs, establishments, payroll by sector (ZIP, county) | `docs/area.md` (County Business Patterns 2023) | No rents, vacancy, sales, cap rates, occupancy, ADR, RevPAR, pipeline |
| Hotel revenue by property | Nothing. Texas law bars it (READ in repo note and re-read today) | Any hotel performance figure at all |
| Loan-level CMBS records with metro and property type | The app | No ZIP, and no sub-market link (SEC loan-level files may carry property location; fields unverified, section 4) |

### The realistic ways to get sub-market data

| Property | Cheapest workable | Better | What you cannot get without paying |
|---|---|---|---|
| **Apartments** | Free brokerage report tables read by a person (rent, vacancy, sometimes by named submarket), plus built figures: ACS tract rent and vacancy, Census permits by city, HUD small-area rents by ZIP, Zillow rent index by ZIP | A vendor seat (Yardi Matrix is described as the lower-cost multifamily vendor with about 3,300 submarkets; RealPage, CoStar) | Effective rent, concessions, absorption, sale cap rates by submarket on a consistent definition |
| **Retail** | Brokerage report tables (vacancy, asking rent, absorption, by submarket) read by a person; sales-tax receipts by city (Texas, California); ZIP jobs and establishments | A CoStar seat; foot traffic from a vendor (Placer.ai, quote only) | Sales and cap rates by submarket; foot traffic; consistent retail submarkets |
| **Hotels** | Tourism-authority figures: Las Vegas (Strip, downtown), San Diego (about ten submarkets, weekly), Denver (city, downtown), Los Angeles (submarkets, older reports found). City-level hotel-tax totals in Texas | A one-off hotel report from STR/CoStar bought for a submarket (price not published) | Any hotel's own occupancy, ADR, RevPAR. Hotel supply and pipeline by tract |
| **Any** | The seller's loan file: appraisal, STR report, rent roll (zero cost, route 4) | | |

### Recommended order for a small firm (recommendation)

1. **Ask for it in the loan file first (zero cost).** Appraisals normally carry a market and submarket section; hotel loans normally have an STR report; apartments a rent roll. Make "latest appraisal, STR/benchmark report, rent roll, T-12" a standard data-room request. Evidence for what a seller's file holds is thin (section 2D).
2. **Read the free brokerage and tourism reports by hand, and type in each figure with its source, date and the report's own submarket name.** This covers all three property types in most metros at no cost. Do not automate downloads until each publisher's terms are read.
3. **Build a ZIP/tract layer from free federal data** (ACS tracts, Census permits, HUD small-area rents, Zillow ZIP rent index, FHFA ZIP price index). It supplies a consistent, machine-readable "area context", but it is not market rent, vacancy by submarket or cap rates.
4. **Buy a narrow licence only when a deal needs it:** one hotel submarket report, or a single-metro apartment seat. Ask each vendor in writing about internal storage, API use and sharing before signing (the terms I could see are unverified).
5. **Only if volume justifies it**, price a full vendor feed (API or bulk) for apartments and retail. No vendor price was read for any of them.

### Three things that matter most
1. No free source gives asking rent, effective rent, absorption, cap rates or hotel RevPAR for a named submarket in all six metros in machine-readable form. Free submarket figures exist, but as PDF tables from brokers and tourism bodies.
2. Hotel sub-market data is the hardest. Property-level receipts are not public (Texas, READ); the free route is tourism-authority tables in Las Vegas and San Diego (SEARCH) and, for the rest, a purchased STR/CoStar report or the seller's file.
3. Vendor terms could not be read here. The CoStar terms seen in search results bar scraping and bots and limit redistribution, so automated use of a seat is likely not allowed without a separate contract (unverified, SEARCH).

---

## 2. Route tables

### 2A. Route 1: license it (all SEARCH unless marked READ)

No vendor price was read on a vendor page. "Price not published" means none was visible to me; quotes of third-party prices are unverified.

| Source | Types | Smallest area | Figures given | How reached | Terms: internal storage / automation / sharing | Price | Mark, URL |
|---|---|---|---|---|---|---|---|
| CoStar (with STR Benchmark for hotels) | All three | Submarket (CoStar's own map); hotel "markets and submarkets" with KPIs and forecasts | Rent, vacancy, absorption, supply, sales, cap rates; hotel occupancy, ADR, RevPAR | Screen and export; an API "requires special access" (search summary) | Seen in search: licence bars data-mining tools, robots and spiders and scraping; bars sublicensing or selling the database; FAQ allows copying some material into the customer's own documents for internal research and citing limited market statistics with credit; building-specific data must not go into reports that are sold or distributed. **Unverified; the actual licence page was not read.** | Not published | SEARCH. costar.com/about/termsofuse ; costar.com/node/241 ; costar.com/products/str-benchmark/resources/faqs |
| STR Benchmark (CoStar) | Hotels | Per property comp set; market and submarket in CoStar | Occupancy, ADR, RevPAR, supply | Via CoStar licence | Search: access is by licence tied to contributing hotels or a relationship to a covered property; lenders and asset managers can hold access; an individual hotel's data is restricted to its authorised representative. Product terms page exists (costar.com/CoStarTerms-and-Conditions/HotelBenchmarking), not read. | Not published. A third-party blog says a one-off trend report was $600 (unverified, may be out of date) | SEARCH. costar.com/products/str-benchmark/resources/faqs |
| Yardi Matrix | Apartments (also retail, others) | About 3,300 multifamily submarkets (search summary) | Rent, occupancy, supply, sales, forecasts by submarket | Screen; export to Excel per its pages; no public API documentation found | Not found | "Competitive subscription pricing based on markets and users"; no figure | SEARCH. yardimatrix.com/multifamily |
| RealPage Market Analytics | Apartments | Market, submarket, neighbourhood, property | Rent, effective rent, concessions, occupancy, supply, 5-year forecast | Subscription platform | Not found | Not published | SEARCH. realpage.com/market-analytics/ |
| CompStak | Retail and others (lease comps); apartments via RealPage data | Own submarkets or custom polygons | Average rents and concessions by submarket | Platform; Market Insights API (one endpoint seen) | Not found; API docs at compstak-api.readme.io not read | Not published | SEARCH. compstak.com/data-api |
| Moody's (Reis, economy.com CRE databases) | Apartment, retail, hotel, others | Metro and submarket | Rents, vacancy, cap rates, forecasts | Data Buffet: API, scheduled baskets, Excel add-in | Not found | Not published | SEARCH. economy.com/products/data/cre-space-market-databases |
| Reonomy | Property-level | Property | Ownership, sales, parcel | API and bulk feeds | Not found | Pricing page lists tiers without dollar figures | SEARCH. reonomy.com/pricing |
| Cotality (ex-CoreLogic) | Property-level | Property | Public records, valuation, permits, bulk data. No submarket cap rates found | API, marketplace, bulk | Not found | Not published | SEARCH. cotality.com/audiences/commercial-real-estate |
| **ATTOM** | Property-level; neighbourhood demographics and boundaries | Property; "Neighborhood Boundaries" | Assessor, sales price, permits, foreclosure, demographics, points of interest. **Not rents, vacancy or cap rates.** | API (30-day free trial offered), bulk, MCP server | **READ:** the website terms say materials may not be "copied, reproduced, transmitted ... stored for subsequent use" without ATTOM's written consent, "does not include the right ... to modify, resell, or make derivative works", and data downloaded "is subject to the terms of a separate license agreement". Bulk page: licence "allows you to host our nationwide real estate datasets directly on your servers". The website terms do not mention bots; the data licence itself was not read | "View API Pricing" page exists; **price not published** on pages read | READ. attomdata.com ; /terms-of-use/ ; /solutions/delivery/property-data-api/ ; /solutions/delivery/bulk-data-licensing/ |
| Placer.ai | Retail (and others) | Place or point of interest; 35M+ places | Visits, dwell time, trade areas | Platform, API, Snowflake/AWS feeds | Search: aggregated, location-level data shown only for locations with over 50 devices; licensing "at the team or company level" (old domain page) | Quote only. Third-party sites claim $350 a month or $1,000 to $2,000 (unverified) | SEARCH. placer.ai/placer-api |

Inference: of the vendors, only ATTOM's terms were readable here, and ATTOM does not sell the figures this question needs. For CoStar, RealPage, Yardi and Moody's the storage, automation and sharing terms remain **unverified**. A firm should expect restrictions on sharing and on automated access and ask for the written licence before paying.

### 2B. Route 2: read it (free published material; read by a person)

Terms for each publisher's site were not read (hosts blocked). Typing a figure with its source is, in my reading, a different act from a program downloading a file. Where a site's terms or robots rule is unread, no automated download should be built until read.

| Source | Types | Smallest area | Figures | Frequency | Mark, URL | Notes |
|---|---|---|---|---|---|---|
| Northmarq quarterly market reports (Austin, Phoenix and others) | Apartments | Metro with named submarkets in the PDFs | Vacancy (stabilised properties), asking rent, supply | Quarterly | SEARCH. northmarq.com/sites/default/files/docs/NMMarketInsights-Q32026-Phoenix.pdf | Full submarket tables are in the PDFs; I could not open them |
| Matthews quarterly multifamily pages | Apartments | Submarket (names seen: Chandler/Gilbert, Deer Valley, Lake Travis, Hill Country, Buda-Kyle) | Vacancy, rent growth, absorption, units under construction | Quarterly | SEARCH. matthews.com/insights/austin-multifamily-q3-2026 | Different vacancy definition from other brokers |
| Kidder Mathews (Phoenix) | Apartments | Metro | Vacancy, rent by unit size | Quarterly | SEARCH. kidder.com/market-reports/phoenix-multifamily-market-report/ | |
| Cushman & Wakefield MarketBeat | Apartments, retail | Submarket tables in the PDFs | Vacancy, asking rent, net absorption, under construction | Quarterly | SEARCH. cushmanwakefield.com/en/united-states/insights/us-marketbeats/austin-marketbeats/multifamily ; .../las-vegas-marketbeats/retail | |
| CBRE Figures (retail, Denver) | Retail | Metro with submarket pages (unconfirmed) | Availability, net asking rent | Quarterly | SEARCH. cbre.com/insights/figures/denver-retail-figures-q3-2026 | |
| Lee & Associates, Marcus & Millichap, Transwestern | Retail, apartments | Metro, some submarkets | Vacancy, rent | Quarterly | SEARCH. lee-associates.com/wp-content/uploads/2026/10/2026-Q3-Denver-CO-Retail.pdf | |
| Freddie Mac and Fannie Mae multifamily outlooks | Apartments | Metro, with text on submarkets | Vacancy, supply, rent outlook | Semi-annual | SEARCH. mf.freddiemac.com/docs/2025_multifamily_outlook.pdf | Hosts blocked here. Latest found in search were 2024 to early 2025 (inference: newer ones may exist) |
| Las Vegas Convention and Visitors Authority (LVCVA) "Stats at a Glance" and monthly reports | Hotels | Strip, downtown, citywide | Occupancy, ADR, RevPAR (survey sample above 75% of inventory, per its own PDF as seen in search) | Monthly | SEARCH. assets.simpleviewcms.com/simpleview/image/upload/v1/clients/lasvegas/ES_Feb2025_2b188d1c-72cd-47cc-9a59-973ca7724e58.pdf (an example monthly PDF) | July 2026 seen via a news report: Strip 80.2% occupancy, downtown 58.5% |
| San Diego Tourism Authority weekly hotel performance PDFs | Hotels | About ten submarkets (Downtown, Mission Valley, Point Loma-Airport, Mission Bay, La Jolla Coastal, UTC, I-15 Corridor, Del Mar/Oceanside and others) | Occupancy, ADR, RevPAR, sourced to STR | Weekly | SEARCH. connect.sandiego.org/wp-content/uploads/2025/10/oct-25.pdf | Only 2025 editions found; some marked "members" |
| Visit Denver lodging statistics | Hotels | Denver city and county, downtown, metro | Annual occupancy (2023: 70.4% city, 68.6% downtown) | Annual and monthly city reports | SEARCH. denver.org/about-visit-denver/convention-stats/lodging-statistics/ | Latest annual seen is 2023 |
| Los Angeles Tourism board monthly "Submarkets" reports | Hotels | Named LA County submarkets | Occupancy, ADR, RevPAR | Monthly (latest found 2021) | SEARCH. discoverlosangeles.com/sites/default/files/2021-11/Submarkets-Oct2021.pdf | Newer editions not found; check the site |
| Colorado Department of Revenue lodging tax reports | Hotels | County and local marketing districts | Tax collected | Monthly | SEARCH. cdor.colorado.gov/data-and-reports/sales-data/lodging-tax-reports | Excludes locally collected taxes such as Denver's |
| Apartment List research and data | Apartments | Metro, county, city (ZIP not shown) | Rent estimates, vacancy index | Monthly | SEARCH. apartmentlist.com/rentonomics/rental-data | No licence text found |

Conflict to note (SEARCH): Phoenix apartment vacancy for Q3 2026 appears as 5.4% (Matthews), 6.5% (Northmarq, stabilised only) and 10.7% (Kidder Mathews). The gap is mostly definitions. Never mix brokers in one series without recording each one's basis.

### 2C. Agency and tourism material that can also serve as a source for hotel performance
See the tourism rows above. Nevada Gaming Control Board figures (SEARCH) give gaming win by area (Strip, downtown, Boulder Strip) monthly. That is casino revenue, not room revenue; at most it signals area strength. URL: gaming.nv.gov/siteassets/content/about/gaming-revenue/monthly-revenue-report---july-2026.pdf.

### 2D. Route 4: the seller's loan file (zero cost)

What the evidence shows: search results (none read in full) say a buyer-side data room commonly holds the appraisal or broker opinion, the rent roll and leases, trailing operating statements and environmental reports; and an SEC securitisation exhibit lists per-loan fields drawn from the appraisal, rent rolls and an STR report. These are vendor blogs and a disclosure schedule, not a rule. Sources (SEARCH): peony.ink/blog/note-sale-data-room ; peony.ink/blog/hotel-data-room ; sec.gov/Archives/edgar/data/1527590/000153949723000042/n3413_x1exh99-1.htm.

Inference: an appraisal usually carries submarket figures at the date it was written, which may be stale for a distressed loan. A hotel's STR report gives that hotel's occupancy, ADR and RevPAR against its comp set. A rent roll gives in-place rents but no market figures. Whether the seller may pass on a third-party STR report is governed by STR's confidentiality terms (unverified). Recommendation: ask in the bid instructions.

---

## 3. Route 3: build it from free public data

Terms marked "repo" are from `docs/property-file-sources.md` (READ 2026-12-10 there).

| Source | Types | Smallest area | Figures | Access | Terms (automated, commercial) | Cost | Currency | Mark, URL |
|---|---|---|---|---|---|---|---|---|
| Census ACS 5-year, 2024 vintage | Apartments (retail, hotels: context) | Tract, block group, ZCTA (ZIP area), place | Median gross rent, vacancy by status, tenure, income; with margins of error | API with free key | API terms permit building services on it; show the Census notice; may block users who exceed limits (repo, READ). Geography list confirmed today | Free | 2020-2024 period; lags 1 to 2 years | READ. api.census.gov/data/2024/acs/acs5/geography.json ; repo note |
| Census County Business Patterns 2023 | Retail, hotels (jobs context) | ZIP, county | Establishments, jobs, payroll by industry | API | Same Census terms | Free | About 3-year lag; ZIP figures often suppressed | READ in repo note |
| Census Building Permits Survey | Apartments (new supply) | Place (city), county, metro | Units authorised, with structure sizes (the 5+ unit split is described by a search result, not confirmed on the page I read) | Text files | Page: authorised under Title 13; "Annual data for 2025 was released on May 14, 2026"; place files being republished in a combined format from 2027-02-24. Nonresidential permit collection "was discontinued in 1995", so no hotel or retail supply | Free | Monthly and annual | READ. census.gov/construction/bps/index.html ; /sample.html |
| Austin issued construction permits | Apartments; commercial | Address, appraisal id | Units, valuation, floor area | Socrata API | Dataset licence "Public Domain U.S. Government" (repo) | Free | Updated within days | READ in repo note |
| Denver permits and parcels | All | Address, parcel | Units, class, year built, values | ArcGIS REST | Disclaimer and indemnity only; pull is off pending a principal's decision (`docs/denver.md`) | Free | Daily to monthly | READ in repo note |
| Maricopa Apartment Master file; Clark NV; LA County roll | Apartments | Parcel | Units, year built, sale price (Maricopa) | Files | Maricopa: commercial-purpose law applies; Clark: paid, no resale; LA: terms unread (repo) | Free / $2,500+ | Varies | READ in repo note |
| HUD multifamily insured mortgages, inspection scores, Section 8 | Apartments | Property (city, state, ZIP) | Loan facts, scores, assisted units | Excel | No restriction found on the page (repo) | Free | Monthly | READ in repo note |
| HUD Small Area Fair Market Rents | Apartments (rent benchmark) | ZIP (ZCTA) | Rent standards by bedroom count | Spreadsheet; API with token (a search result says the API may return metro-level rows for small-area areas) | huduser.gov answers with a robot challenge here; terms unread | Free | Annual | SEARCH. huduser.gov/portal/datasets/fmr.html |
| Zillow Observed Rent Index (ZORI) | Apartments (all-renter market, not new buildings) | ZIP, city, county, metro | Rent index | CSV download | Search: page says data is "free for public use by consumers, media, analysts, academics and policymakers" and requires attribution; commercial use not addressed. **Ask in writing** | Free | Monthly | SEARCH. zillow.com/research/data/ |
| FHFA House Price Index (five-digit ZIP, experimental) | Context | ZIP, annual | Home price index | XLSX | Search: asks to cite the working paper; trademark noted; reuse terms not found | Free | Annual | SEARCH. fhfa.gov/data/hpi/datasets |
| LEHD LODES workplace files (WAC) | Retail, hotels (job context) | Census block | Jobs by industry sector where people work | CSV | Not read; Census terms likely apply (inference) | Free | Through 2023 (search) | SEARCH. lehd.ces.census.gov/data |
| Texas Comptroller sales-tax allocations | Retail | City | Monthly local sales and use tax payments to each city, county, transit and special district | Reports (formats not stated on page) | **READ:** page has no terms of use | Free | Monthly | READ. comptroller.texas.gov/transparency/local/allocations/sales-tax/ |
| California CDTFA taxable sales by city and county | Retail | City, county; by business type | Taxable sales, quarterly | Open data files | Not read | Free | Quarterly | SEARCH. cdtfa.ca.gov/DataPortal/ |
| Texas local Hotel Occupancy Tax data | Hotels | City, county | Hotel tax revenue totals | Open-data API | **READ:** catalog lists "Local Hotel Occupancy Tax (HOT) Data", id vmy5-jctb, "self-reported and not independently verified". Licence "Public Domain" (repo) | Free | Yearly | READ. data.austintexas.gov/api/catalog/v1?q=hotel%20occupancy%20tax |
| Texas hotel receipts by property | Hotels | Property | n/a | SIFT login or open-records request | **READ:** statute (SB 1086) "prohibits state agencies from posting hotel receipts information from a business on a public website"; "users are still permitted to request the data by submitting an open records request" | Free (a request) | n/a | READ. comptroller.texas.gov/taxes/hotel/faq.php |
| Arizona bed tax collections (NAU hospitality centre) | Hotels | City | Monthly city bed-tax collections; state Code 144 file | PDF | Not read; Phoenix inclusion unconfirmed | Free | Monthly 2023-2026 | SEARCH. in.nau.edu/wp-content/uploads/sites/212/Bed-Tax-2026.pdf |
| SEC EDGAR loan-level CMBS filings (Form ABS-EE, exhibit EX-102 "Asset Data File") | All CMBS loans | Property (location fields unverified) | Per search: a parser reports about 46 property-level fields (location, type, valuation, occupancy, financials) | EDGAR | www.sec.gov returns 403 to this client; terms and schema unread | Free | Per filing | SEARCH. sec.gov/divisions/corpfin/guidance/form-abs-ee-interps ; edgartools.readthedocs.io/en/stable/guides/tend-data-object-guide/ |

What route 3 cannot give: asking and effective rent for new buildings by submarket, absorption on a vendor basis, cap rates, hotel performance, retail rents or vacancy. Inference: it yields context and supply signals, not underwriting-grade market stats.

---

## 4. Defining a "submarket" without a vendor map

Observed: vendors and brokers each use their own boundaries. CompStak says it offers its own submarket definitions or custom polygons (SEARCH). Yardi counts about 3,300 multifamily submarkets (SEARCH). San Diego's tourism authority uses named hotel zones (SEARCH). Census tracts and ZIP areas are fixed geographies (ACS geography list, READ).

| Option | Pros | Cons |
|---|---|---|
| Use the report's own submarket name, record its source and date | Matches the published numbers exactly | Names and borders differ by publisher and change; cannot compare across publishers |
| Group of ZIP areas (ZCTAs) | Joins to ACS, CBP, HUD small-area rents, Zillow, FHFA ZIP; easy to explain | ZCTA only approximates a postal ZIP; HUD allows either ZCTA or ZIP; a ZIP can straddle submarkets |
| Group of census tracts | Finer and stable for ten years; ACS and permits geocode into them | Needs geocoding (the Census geocoder takes the address out of the firm, per repo note) and gives wider margins of error |
| City or place | Matches permit and sales-tax files | Too coarse in big cities |
| Radius around the property | Simple, comp-style | Not comparable to published stats |
| Hotel zones (tourism authority's) | Matches published hotel KPIs | Only where one is published |

Recommendation: store each figure with a "geography label + publisher + date + basis". Build your own ZIP group only for the build-route figures, and keep it separate from vendor or broker submarkets until a match is confirmed by hand.

Which public sources line up with ZIPs or tracts: ACS (tract, ZCTA), CBP (ZIP), HUD small-area rents (ZIP), Zillow (ZIP), FHFA (ZIP), LODES (block, rolls up to tract). They line up with places or cities only: Census permits, sales-tax allocations, hotel taxes. Austin and Denver permits are address-level and can be assigned to either.

---

## 5. Per metro

| Metro | Apartments | Retail | Hotels |
|---|---|---|---|
| **Austin** | Brokers: Northmarq, Matthews, Transwestern, Cushman & Wakefield (SEARCH). Matthews Q3 2026: vacancy 11.8%, with Lake Travis tightest (SEARCH, single source, not verified). Austin permits with units by ZIP (READ in repo) | Cushman & Wakefield MarketBeat (none found in search); Texas sales-tax allocations by city (READ) | No property receipts (READ, state law). City and county totals only |
| **Denver** | Denver permits and parcels (repo, off); brokers (Matthews, others, SEARCH) | CBRE Denver retail Q3 2026: availability 5.1%, net asking rent $20.28; Lee & Associates: vacancy 4.5% (SEARCH, different definitions) | Visit Denver lodging statistics, 2023 annual: 70.4% city, 68.6% downtown (SEARCH). State lodging-tax reports exclude Denver's own collections (SEARCH) |
| **Los Angeles** | LA County roll with units and year built (repo; terms unread). Brokers not searched | CDTFA taxable sales by city (SEARCH). Brokers not searched | LA Tourism monthly submarket reports; newest found 2021 (SEARCH). Orange County/Anaheim: only a CoStar-based broker summary seen |
| **Phoenix** | Maricopa Apartment Master file ("number of units, complex name"; commercial-use law applies; repo, READ). Q3 2026 broker figures conflict (see 2B). No address-level city permit dataset (repo) | Brokers not searched | Arizona bed-tax city collections (SEARCH). No Phoenix tourism-bureau monthly found |
| **Las Vegas** | City permit dataset (no licence stated, repo). Clark parcel roll is sold, no resale (repo) | Cushman & Wakefield Q2 2026 vacancy 5.3% (SEARCH); Lee and Marcus & Millichap Q3 2026 reports listed | LVCVA monthly: Strip, downtown (SEARCH). Nevada gaming win by Strip, downtown, Boulder Strip (SEARCH; casino revenue, not rooms) |
| **San Diego** | SanGIS unread (repo). Brokers not searched | CDTFA (SEARCH) | San Diego Tourism Authority weekly submarket PDFs (SEARCH). Best free hotel submarket source found in six metros |

---

## 6. What could not be established

### Hosts not reachable from here (not circumvented)
Could not be resolved or refused by the session network: costar.com, str.com, realpage.com, yardi.com, yardimatrix.com, cbre.com, cushmanwakefield.com, colliers.com, marcusmillichap.com, jll.com, newmark.com, berkadia.com, kidder.com, cotality.com, reonomy.com, regrid.com, apartmentlist.com, zillow.com, freddiemac.com (and mf.), fanniemae.com (mf.), fred.stlouisfed.org, lvcva.com and visitlasvegas.com, austintexas.gov (the city site), visitdenver.com, sandiego.org, visitphoenix.com, discoverlosangeles.com, fhfa.gov, crexi.com, loopnet.com, realtor.com, redfin.com, rentcast.com, nmhc.org, ahla.com, cdtfa.ca.gov, tax and revenue sites for NV, CO and AZ, data.lacity.org, data.sandiego.gov, trepp.com, moodys and reis hosts, data.texas.gov. Blocked with 403 or a challenge: sec.gov, bls.gov, huduser.gov (robot challenge). For transparency: I tested root-page reachability for roughly 70 hosts in one batch near the start. The proxy then warned me not to test which hosts work, so I stopped probing and did not try again.
Reachable and read: attomdata.com, census.gov, api.census.gov, data.austintexas.gov, comptroller.texas.gov. A re-fetch of the Census API terms page returned no text, so those terms rest on the repo note.

### What the evidence cannot establish
- Any vendor's actual licence terms (except ATTOM's website terms) and any price.
- Whether a seat licence allows storing figures in an internal system, API use, or sharing with investors or co-lenders.
- Whether free brokerage and tourism PDFs have terms that bar copying figures or automated download.
- Which fields the SEC loan-level CMBS files hold for location and occupancy, and whether the firm's CMBS records can be tied to ZIPs without them.
- Whether Zillow's and Apartment List's downloads may be used commercially.
- Current (2026) LA tourism submarket reports and Phoenix, Austin monthly hotel reports (none found).
- Retail broker figures for Austin, LA, Phoenix and San Diego (not searched or not found).
- Sales and cap rate figures by submarket from any free source (none found).

### Open questions that would change the recommendation
1. Does the firm already buy a seat or can a partner share one? That ends most of the need for routes 2 and 3 for apartments and retail.
2. Will vendors give a written internal-storage and API licence at a price a small firm will pay? If yes, route 1 beats hand-typing. If not, stay on routes 4, 2 and 3.
3. Can a seller's STR report be shared with a loan buyer (STR terms)? Hotels depend on it.
4. Do the publishers of the free broker and tourism reports allow automated download? A "yes" would make route 2 scalable.
5. Does EDGAR's loan-level file carry ZIP and occupancy? If yes, CMBS loans could be placed in tracts and ZIPs for free.

## Findings that came from memory
None. The memory index (feedback, project and reference notes about this repo) did not bear on this research task, so none was used.

# The data-room reader

Turns a seller's documents into a cited underwriting packet: the Sourcing Handoff Packet `evaluatePacket` accepts
(`src/analysis.mjs`), in which every number points at the document, row or page it came from.

Code: `src/dataroom.mjs` (packet, renderers, and the public surface), `src/dataroom-register.mjs` (register),
`src/dataroom-parse.mjs` (rows, cells, T-12), `src/dataroom-rentroll.mjs` (rent rolls, hotel statistics),
`src/dataroom-extract.mjs` (PDFs through a model). Tests: `test/dataroom.test.mjs` (invented documents, a fake client, no network).

## The rules it keeps

1. **Code does the arithmetic.** EGI, operating expenses, NOI, occupancy, average rent, lease term, rollover, RevPAR: all added up
   here. A seller's subtotal is only ever compared against. A model is never asked to total, annualise or convert anything.
2. **Every number has a citation**: `{ docId, kind, locator, quote, confirmed, basis }`. `locator` is a row (or a span of rows) for a
   file code read, and a page for a PDF. `basis` is `code_read` or `model_extracted`.
3. **Fail closed.** A missing month, a line that cannot be classed, a rent column that does not say monthly or annual: the figure is
   withheld and the reason is in the packet. Nothing is guessed to fill a gap.
4. **Two documents that disagree are a conflict, not a choice.** The packet carries neither value until a named principal picks one and
   says why (`resolveConflict`). The disagreement stays visible afterwards.
5. **A model's figure is not usable until a principal confirms it** against the cited page (`confirmFigure`).
6. **No sign-off is implied.** The packet never sets `sourcingSignoff`; analysis treats it as provisional until a principal signs it.

## Where a document lives: referenced, not copied

A seller's file is under NDA. It is **not copied**: not into the repository (refused: `insideRepo`), and not into the private data
folder either. The register stores its SHA-256, size, original name, the path it was read from, who registered it and when. Every
later read checks the hash first.

Why reference rather than copy: one copy of an NDA document exists (the principal's own), deleting it there deletes it; and a figure
is tied to exact bytes, so a re-saved or edited file cannot quietly change an answer.

What that costs, and what happens:

| Situation | Result |
|---|---|
| The file was moved or renamed | `doc-… is no longer at <path>. Put it back, or register it again from where it is now.` Registering the same bytes from the new place keeps the same document id and its figures. |
| The file was edited | `doc-… has changed since it was registered … Register the new version as a new document.` |
| Any registered file is unavailable | `buildPacket` stops with that error. A packet built from part of the room would look complete. |

Files under `dir` (the private data folder, `OUTBOUND_DATA_DIR`):

- `dataroom/<dealId>/register.json`: the room's profile (sector, metro, state, holder kind, asset id), the documents, and any
  conflict resolutions.
- `dataroom/<dealId>/figures.json`: model-extracted figures and one record per extraction run (who, model, token usage, cost).
- `audit.jsonl`: `dataroom_open`, `dataroom_register`, `dataroom_relocate`, `dataroom_extract`, `dataroom_confirm`, `dataroom_resolve`.

Document kinds: `loan_tape`, `t12`, `rent_roll`, `appraisal`, `str_report` (hotel), `pca`, `note`, `other`.
Formats, by extension: `.csv`, `.tsv` / `.tab`, `.txt`, `.pdf`. A spreadsheet is exported to CSV first (no dependency reads `.xlsx`).
Size limit 20 MB (what fits in one Messages API request once a PDF is base64-encoded).

`asOf` is the date a document speaks to. If it is not given, a T-12 or hotel export with years in its month headings dates itself
(last month's end); a PDF uses the date the model read from it (shown at confirmation); anything else is dated the day it was
registered and flagged `document_date_unknown`, because its age cannot be judged.

## What code reads

### T-12 operating statement (CSV, TSV, text)

The header row is the first row with three or more month headings: `Jan`, `January`, `Jan-26`, `Jan 2026`, `2026-01`, `01/2026`,
`1/31/2026`, `M1` / `Month 1` / `Period 1`, in any order. A `Total` / `TTM` / `T-12` / `Annual` column is the stated total. Money is
read with `$`, commas, `(1,234)`, `1,234-`, `-1,234`; a lone dash or a blank month is zero. Plain text is split on tabs, pipes or runs
of two or more spaces.

**The mapping table.** Each line is classed by the first rule that fits (`T12_LINE_MAP` in `src/dataroom-parse.mjs` is the whole
table; `renderT12Mapping` prints what every line of a statement was classed as and how):

| Class | What it is | Treatment |
|---|---|---|
| `statistic` | occupancy, ADR, RevPAR, rooms sold / available, unit counts | never added in |
| `subtotal_noi`, `subtotal_revenue`, `subtotal_opex`, `subtotal_other` | the seller's own totals | never added in; compared |
| `below_line` | debt service, mortgage interest and principal, depreciation, amortization, capital spending, replacement and FF&E reserves, tenant improvements, leasing commissions, owner and partner items, asset management fees, income tax, renovation / PIP, non-recurring items | left out of NOI |
| `revenue_deduction` | vacancy, concessions, bad debt, loss to lease, write-offs, model / employee / down units | taken off revenue, whichever sign the export uses |
| `revenue`, `opex` | everything else | by the **section** the line sits in (a heading row, or its position after the seller's revenue total or NOI line); by the words in the label only when the statement has no sections |
| `unclassified` | no rule fits and no section | **blocks** NOI |

Reserves are below the line on purpose: the analysis engine takes its own per-unit reserve off NOI, so a reserve left inside NOI would
be counted twice.

Computed: revenue, deductions, EGI = revenue − deductions, operating expenses (sign convention read from the statement: positive or
negative), NOI = EGI − operating expenses, below-the-line total; each by month and for the twelve months.

Flags:

| Code | Severity | Meaning |
|---|---|---|
| `missing_month` | block | fewer than twelve months, a gap in the run of months, or a month column empty on every line |
| `extra_months`, `duplicate_month` | block | more than twelve month columns, or the same month twice |
| `unclassified_line`, `unreadable_cell`, `no_revenue_lines` | block | NOI cannot honestly be stated |
| `total_mismatch` | warn | a line's months do not sum to its stated total (tolerance `SUM_TOLERANCE_USD`); the sum of the months is used |
| `below_line_inside_noi` | warn | below-the-line items sit above the seller's NOI line; they are left out of the NOI used |
| `seller_noi_differs` | warn | the seller's NOI is not what the lines add to, and whether the below-the-line items explain it |

### Rent roll (CSV, TSV, text)

Columns are found by heading (unit / suite, tenant / resident, square feet, monthly / annual / per-square-foot rent, market rent,
lease start, lease end, options, status). Totals, subtotal and blank rows are skipped.

- **Multifamily**: units, occupied, vacant, physical occupancy, total and average in-place monthly rent. A resident's name is never
  kept, in memory or in a quote.
- **Retail**: total and occupied square feet, occupancy by area, annual base rent, WALT (rent-weighted and area-weighted, from the
  as-of date; an expired lease counts as no term left), rollover by expiry year (leases, square feet, rent, share of rent, with separate
  lines for expired / month-to-month and for no expiry stated), the largest tenant's share of rent and of area, and each lease's
  option text as written.

Flags: `duplicate_unit`, `vacant_with_rent` (its rent is not counted), `expired_lease_occupied`, `occupied_no_rent`,
`unreadable_date`, `no_lease_expiry` (warn); `rent_period_unknown` (a bare "Rent" column on a retail roll: rent figures withheld),
`missing_sqft`, `no_units` (block).

### Hotel statistics (a STR-style export, or the statistics rows of a hotel T-12)

Either layout: months across the top with one metric per row, or one month per row. Reads occupancy, ADR, RevPAR, rooms available,
rooms sold, room revenue and the room count. The 12-month figures are weighted from room nights when those are present
(occupancy = sold / available, ADR = revenue / sold, RevPAR = revenue / available), else the stated total, else a plain average of
the months (flagged `unweighted_average`).

Flags: `revpar_mismatch` when RevPAR differs from occupancy × ADR by more than both `REVPAR_TOLERANCE_USD` and
`REVPAR_TOLERANCE_PCT` (per month and for the twelve months); `occupancy_mismatch`; `missing_month` and `incomplete_hotel_stats`
(block). `hotel_str_occupancy_adr_revpar` is set only from a document registered as `str_report`.

### Loan tape (CSV)

Read by the existing `ingestLoanTapeCsv` (`src/sourcing-sync.mjs`); its facts are re-cited to the document and row. With more than
one loan on the tape, the row whose loan id equals the room's asset id is used.

## What a model reads: PDFs

`extractDocument` sends one registered PDF through an injected Anthropic client: a base64 `document` content block
(`{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }`) ahead of the instruction text, with the
reply held to a JSON schema (`output_config.format`, through `callJson` in `src/model.mjs`). Citations are not requested as an API
feature because they cannot be combined with a JSON-schema reply; the schema itself demands a page and a verbatim quote per figure.

The model transcribes; it is told never to calculate. A scanned statement comes back as rows, and the same T-12 reader adds them up.

Code cannot re-read a PDF without a dependency, so:

- every figure is stored `source: 'model_extracted', confirmed: false` and is **excluded from the packet's facts** until
  `confirmFigure({ dir, dealId, figureId, by })`;
- a figure with no page, no quote, the wrong unit, or an impossible value is rejected and recorded with the reason;
- the quote must show the number (`quoteCheck`); a figure whose quote does not show it cannot be confirmed at all;
- unit conversion (6.5% → 0.065) is done by code;
- the same cross-checks run: NOI against EGI − expenses, RevPAR against occupancy × ADR, cap rate against NOI / as-is value, and all
  the T-12 flags above on a transcribed statement.

Confirming a total computed from a transcribed statement (`quoteCheck: 'computed'`) means the principal has checked the transcribed
lines against the pages.

**Sending a seller's document to the model provider is a principal's decision.** It needs a name (`by`), is recorded in
`figures.json` and `audit.jsonl`, and happens only when `extractDocument` is called for that document. Check the NDA first.
The document is untrusted input: the model has no tools, its output is schema-bound, and nothing it returns is used unconfirmed.

The job is configured in `models.json` under `dataroomExtract` (model, effort, maxTokens); usage and `costUsd` are recorded per run.

## The packet

`buildPacket({ dir, dealId, asOfDate })` returns the handoff packet (`schemaVersion`, `track`, `assetId`, `sector`, `metro`, `state`,
`holderKind`, `facts`, `ownership` when the tape gives it) plus:

- `documents`: each registered document, its status (`read`, `extracted`, `awaiting_extraction`, `not_read`, `unreadable`) and a
  one-line summary; a T-12 carries its line mapping.
- `flags`: everything the readers raised, with the document id.
- `conflicts`: a field with different values in two documents (agreement tolerances `MONEY_AGREEMENT_PCT`, `RATIO_AGREEMENT`;
  counts must match exactly). Status `unresolved` (two usable values: the fact is withheld), `resolved` (a principal chose), or
  `awaiting_confirmation` (the disagreement involves an unconfirmed model figure: the confirmed value stands for now).
- `excluded`: figures not usable yet, and why.
- `gaps`: documents and tracked fields still missing for the sector (`P0` to price, `P1` before a final bid), each with a `state`:
  `missing`, `withheld`, `awaiting_confirmation` or `conflict_unresolved`.
- `nextSteps`: what a principal does next here (extract, confirm, settle).
- `method`: `{ element: 'dataroom', version }` when `methods.json` has that element, else `null`.

Each fact: `{ value, source: 'dataroom:<kind>', asOf, evidenceRef, quote, citation, corroboratedBy }`.

`renderDataRoomSummary(packet)` is the plain-text summary. `renderRequestList(packet)` is the list a principal can send the seller:
only what is not in the room at all, plus unresolved conflicts to clarify. A principal reviews and sends it; nothing is sent
automatically.

## Placeholders a principal confirms

`SUM_TOLERANCE_USD` (12), `REVPAR_TOLERANCE_USD` (0.50) and `REVPAR_TOLERANCE_PCT` (1%), `OCCUPANCY_TOLERANCE` (0.5 points),
`MONEY_AGREEMENT_PCT` (0.5%), `RATIO_AGREEMENT` (0.5 points), `COMPONENT_TOLERANCE_PCT` (0.5%), `CAP_RATE_TOLERANCE` (25 bps), and
the choice of model for `dataroomExtract`. All are `[CONFIRM]`.

## Not built

- `.xlsx` and other binary spreadsheets (export to CSV); annual-only statements with no month columns; multi-property files.
- Deterministic readers for appraisals, PCAs and notes in text form (they are registered for the record; as PDFs they go through
  the model path).
- STR competitive-set indices (MPI / ARI / RGI): the reader takes the subject hotel's occupancy, ADR and RevPAR only.
- Hand entry or correction of a figure. A wrong extraction is re-run, or the figure is recorded through the existing deal fields.
- PDFs over 20 MB or over the API's page limit: split the file.

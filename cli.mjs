#!/usr/bin/env node
// Command line for the three outbound agents. Prospect data lives in $OUTBOUND_DATA_DIR (outside the repo); nothing here can send a message.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir, insideRepo } from './src/paths.mjs';
import { loadRules } from './src/rules.mjs';
import { readJson, readJsonl, writeJson, readText, listFiles, exists, safeId, audit } from './src/store.mjs';
import { runFdic } from './src/sources/fdic.mjs';
import { runEdgar } from './src/sources/edgar.mjs';
import { verifyFdic, verifyEdgar } from './src/sources/verify.mjs';
import { runFilings, verifyFilings, loadFilingRules, discoveredFilers } from './src/sources/filings.mjs';
import { runFdicSales, verifyFdicSales } from './src/sources/fdicsales.mjs';
import { runSba504, runSba504Search, runSba504Base } from './src/sources/sba504.mjs';
import { runArea, spikeArea, censusKey } from './src/sources/area.mjs';
import { loadAreaRules } from './src/area.mjs';
import { runDenver, spikeDenver, runImport } from './src/sources/denver.mjs';
import { loadDenverRules } from './src/denver.mjs';
import { runAustin, spikeAustin, runAustinImport } from './src/sources/austin.mjs';
import { loadAustinRules } from './src/austin.mjs';
import { lenderShown, sba504Rules, sba504Paths, readSba504State, bankSummaries, loansFor, buildSba504Index, listSearches, readSearch, filtersFromFlags, FLAG_FILTERS, lenderMatcher, withheldSearch, jobParams, LABEL_LIST, CONTEXT_NOTE as CONTEXT_NOTE_504 } from './src/sba504.mjs';
import { fdicPaths } from './src/sources/fdic.mjs';
import { loadAliases } from './src/candidates.mjs';
import { runFdicOrders, verifyFdicOrders } from './src/sources/fdicorders.mjs';
import { runOccOrders, verifyOccOrders } from './src/sources/occorders.mjs';
import { runMergerApps, verifyMergerApps, mergerPaths, KINDS as MERGER_KINDS } from './src/sources/mergerapps.mjs';
import { runEnforcement, verifyEnforcement, unmatchedOrders, aliasParty, ordersFor, ordersByBank, TYPES as ORDER_TYPES } from './src/sources/enforcement.mjs';
import { buildLedger, readLedger, listSales, groupBySeller, groupBuyers, pricing, verifyLedger } from './src/sales.mjs';
import { writeRegistry } from './src/intermediaries.mjs';
import { suggestFilers, confirmFiler, rejectFiler, filerStatus } from './src/sources/filers.mjs';
import { LOADS, snapshotFromDir } from './src/uow.mjs';
import { readOpportunities } from './src/opportunities.mjs';
import { analyzeInvestmentBatch,startRecordedInvestmentDeal } from './src/investment-batch.mjs';
import { importMaricopaSales,readMaricopaSales } from './src/maricopa-sales-layout.mjs';
import { maricopaPropertyPilot } from './src/property-comp-pilot.mjs';
import { normalizeMaricopaRaw } from './src/maricopa-raw-layout.mjs';
import { importMaricopa, importPinal } from './src/origination-assessor.mjs';
import { importRecordedDebt, importPinalRecordedDebt } from './src/origination-recorded-debt.mjs';
import { reviewLoanIdentity,readLoanIdentity } from './src/origination-identity.mjs';
import { countyRolloutReport,recordRolloutProof,approveCountyRollout } from './src/opportunities-rollout.mjs';
import { collateralReview } from './src/opportunities-collateral.mjs';
import { readRecordedQualification, reviewRecordedOpportunity } from './src/opportunities-recorded-qualification.mjs';
import { readQualification, reviewOpportunity } from './src/opportunities-qualification.mjs';
import { importMarketEvidence } from './src/opportunities-market.mjs';
import { freezeCoveragePilot, recordCoverageWeek, coveragePilotReport } from './src/opportunities-pilot.mjs';
import { runScoring } from './src/score.mjs';
import { listCandidates, getCandidate, promote, dismiss, snooze } from './src/candidates.mjs';
import { readPaper, renderPaper, paperPath } from './src/paper.mjs';
import { runTriage, readTriage, renderTriage, triagePaths } from './src/triage.mjs';
import { coverageReport, renderCoverage } from './src/coverage.mjs';
import { loadContext, checkTouch, recordObservedSend, recordEvent, addSuppression, dueList, touchFromAccount } from './src/guard.mjs';
import { runSweep, sweepSummary, readSweep, renderSweep } from './src/sweep.mjs';
import { runBriefer } from './src/research.mjs';
import { loadEvents } from './src/events.mjs';
import { runDrafter, approveDraft } from './src/draft.mjs';
import { makeClient } from './src/model.mjs';
import { gmailClient, createGmailDraft, syncSends, syncInbox, readReview } from './src/mailbox.mjs';
import { writeTruthTemplate, reviewList, markFinding, scorecard, passPilot, researchGate } from './src/pilot.mjs';
import { platformClient } from './src/platform/client.mjs';
import { setPerson, confirmRole, confirmOrder, setEmail, setPhone, setAddress, addDomain, verifyEmail, contactStatus, sourceLabel, FIELDS, ATTEST_METHODS } from './src/accounts.mjs';
import { forgetInFolder } from './src/forget.mjs';
import { runVendorTest, passVendor, listVendors } from './src/vendors.mjs';
import { work, JOB_KINDS } from './src/platform/worker.mjs';
import { push, pull } from './src/platform/move.mjs';
import { smoke } from './src/platform/smoke.mjs';
import { doctor, doctorReport } from './src/platform/doctor.mjs';
import { tick, statePath, readState, writeState } from './src/platform/schedule.mjs';
import { runCallPrep, saveNotes, runCallExtract, buildExtractPrompt, confirmInFolder, rejectProposal, editProposal, listCalls, renderProposal, needDate, MAX_NOTES } from './src/calls.mjs';
import { runOutcomesReport, renderOutcomesReport } from './src/outcomes.mjs';
import { addPerson, addFirm, addMembership, listNetwork } from './src/network.mjs';
import { buildRoutes, readRoutes, chooseRoute, removeNetworkEntry } from './src/routes.mjs';
import { brandRollup, CENSUS_LABELS, needBrands } from './src/brands.mjs';
import { setSeat, clearSeat, addItem, confirmItem, rejectItem, withdrawItem, closeItem, renderContactBook } from './src/contactbook.mjs';
import { buildPeople, seatTable, renderPeople, rejectPerson, loadPeopleRules, bankKeysWithAccounts, reasonWords } from './src/people.mjs';
import { runPanel, verifyPanel } from './src/backtest/panel.mjs';
import { buildLabels } from './src/backtest/labels.mjs';
import { runBacktest, readReport, summarize } from './src/backtest/run.mjs';
import { readSenders, setSender, removeSender, sendingReadiness, validateSender } from './src/senders.mjs';
import { runNoticeSource, verifyNoticeSource, clearBlock } from './src/sources/notices.mjs';
import { buildCmbsLinks, readCmbsLinks } from './src/cmbslinks.mjs';
import { buildLoanIndex, rebuildLoanIndex, readBankLoans, readLoanState, loanEvents, loansPaths, scopeShown, eventShown, allDocuments, DOC_TYPES, STAGES, AMOUNT_BASES, PROPERTY_TYPES, OUT_OF_SCOPE } from './src/loans.mjs';
import { lookupParcels, parcelReport, parcelReportText, parcelSourceFor, PARCEL_SOURCES } from './src/parcels.mjs';
import { countySource, countyCoverage } from './src/counties.mjs';
import { loadSourcingCatalog, querySources, buildCoverageMatrix, prioritizeSourcingGaps, buildSourcingPlan, auditSourcingDataDir, validateHandoffPacket, resolveOwnershipChain, renderCatalog, renderCoverageMatrix, renderSourcingGaps, renderSourcingPlan, renderSourcingAudit, renderOwnershipResolution } from './src/sourcing.mjs';
import { loadAnalysisPlaybooks, evaluatePacket, getAgentBlueprint, renderAnalysisPlaybooks, renderAgentBlueprint, renderAnalysisEvaluation } from './src/analysis.mjs';
import { loadCreKnowledge, getSeatGuide, lintVeteranVoice, draftLinkedinOutreach, getObjectionPlaybook, getLinkedinProfileBlueprint, renderSeatGuide, renderVeteranLint, renderLinkedinDraft, renderObjections, renderProfileBlueprint } from './src/cre-veteran.mjs';
import { buildShadowNetwork, extractFromCustomRecords, renderShadowNetwork } from './src/shadow-network.mjs';
import { screenBasis60s, buildMorningDesk, renderBasisScreen, renderMorningDesk } from './src/sourcer-desk.mjs';
import { readFileSync, lstatSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { runSourcingSync, renderSyncReport, ingestLoanTapeCsv } from './src/sourcing-sync.mjs';
import { generateDeterministicIcMemo } from './src/ic-memo.mjs';
import { importListingComps, parseListingsCsv, buildSubmarketBrief, renderSubmarketBrief } from './src/market-intel.mjs';
import { planEngagement, writeEngagementDraft, renderEngagementPlan } from './src/engagement.mjs';
import { loadMethods, recordVerdict, runImprovementReport, renderImprovementReport, renderMethods } from './src/improve.mjs';

const HELP = `Outbound agents. Set OUTBOUND_DATA_DIR to a private folder OUTSIDE this repository first.

  outbound init                                   create the data folder, a sender template and an invented example account
  outbound status                                 what exists, and what is missing before anything can send

  Track 1 — Sourcing (docs/sourcing-and-analysis.md; primary focus, decoupled from analysis):
  outbound sourcing catalog [--metro M] [--county C] [--sector S] [--layer L] [--access A] [--domain D] [--field F] [--json]
  outbound sourcing coverage [--metro M] [--sector S] [--json]     metro x sector x data-domain coverage matrix
  outbound sourcing gaps [--json]                                  prioritized roadmap to close sourcing blind spots
  outbound sourcing plan --sector S --metro M [--county C] [--holder bank|trust|other] [--known f1,f2] [--json]
  outbound sourcing audit [--json]                                 counts-only check of stored datasets in OUTBOUND_DATA_DIR
  outbound sourcing ownership --file PATH [--json]                 resolve WHO OWNS WHAT (title, debt stack & decision seats)
  outbound sourcing screen --sector S --metro M --balance N [--size N] [--noi N] [--capex N] [--maturity YYYY-MM-DD] [--sale-date YYYY-MM-DD] [--holder H] [--json]
  outbound sourcing desk [--leads PATH] [--shadow PATH] [--metro M] [--sector S] [--as-of YYYY-MM-DD] [--limit N] [--json]
  outbound sourcing shadow [--file PATH] [--kind counsel|receiver|broker|advisor|servicer] [--metro M] [--sector S] [--as-of YYYY-MM-DD] [--json]
  outbound sourcing validate-packet --file PATH [--json]           validate a Sourcing -> Analysis handoff packet
  outbound sourcing sync [--only id,id] [--dry-run] [--json]       pull every free public source in order, then save the desk and shadow network
  outbound sourcing tape --file CSV --out-dir DIR [--metro M] [--sector S] [--holder H] [--source NAME] [--json]
                                                                   a seller's loan tape into desk leads and handoff packets (DIR outside the repo)

  The engagement pipeline (docs/engagement-pipeline.md): lead -> who decides -> worth a touch -> submarket -> draft -> your Gmail:
  outbound market listings-import --from-file PATH --by NAME [--sector S] [--metro M] [--submarket X] [--source crexi|loopnet|broker_om|auction|other] [--seen-on YYYY-MM-DD]
                                                                   listings a principal looked up (JSON, or a CSV export); never fetched by code
  outbound market brief --sector S --metro M [--submarket X] [--as-of YYYY-MM-DD] [--json]   asking basis, cap rates, price cuts, talking points
  outbound engage plan --lead-file PATH [--submarket X] [--seat SEAT] [--as-of YYYY-MM-DD] [--json]   the whole chain for one lead, with a preview; stores nothing
  outbound engage draft --account ID [--lead-file PATH] [--sector S] [--metro M] [--submarket X] [--seat SEAT] [--sender ID] [--ack-risk]
                                                                   the veteran-voice draft through the linter and the guard into drafts/; then
                                                                   draft approve, mailbox draft (your Gmail, as a draft), mailbox sync
  outbound improve methods [--json]                                the champion and challenger method for each element (methods.json)
  outbound improve record --element E --key ID --result R --by NAME [--version V]
                                                                   a principal's verdict on one case (was the holder right, did the bid clear)
  outbound improve report [--since YYYY-MM-DD] [--json]            success rate by method version; says when a challenger is ahead, changes nothing

  CRE Veteran Knowledge & LinkedIn Sourcing (docs/cre-veteran-playbook.md; human-sent only, zero automation):
  outbound veteran seat --seat broker|loan_officer|special_assets|servicer|advisor|counsel [--json]
  outbound veteran linkedin --seat SEAT --metro M [--sector S] [--stage connect|dm|followup] [--name FIRST] [--json]
  outbound veteran lint --text "..." --seat SEAT [--stage connect|dm|followup] [--json]   tourist-detector voice linter
  outbound veteran objection [--topic WORD] [--json]               veteran replies to broker/banker test questions
  outbound veteran profile [--principal NAME] [--json]             principal LinkedIn profile & content blueprint

  Track 2 — Analysis (docs/sourcing-and-analysis.md; separate underwriting track, consumes validated packets only):
  outbound analysis playbooks [--sector S] [--json]                asset-class underwriting playbooks & kill switches
  outbound analysis agents [--sector S] [--json]                   two-track Sourcing vs. Analysis agent contracts
  outbound analysis evaluate --file PATH [--as-of YYYY-MM-DD] [--json]   deterministic valuation, exits, stress & readiness
  outbound analysis memo --file PATH [--as-of YYYY-MM-DD] [--json]       the code-written IC memo for a validated packet

  outbound opportunities list                    private, read-only property-first research leads from stored data
  outbound opportunities investment --file PATH  private read-only hypothetical note scenario comparison
  outbound opportunities investment-start-recorded --id ID --by NAME  start an underwriting record from a current qualified bank loan
  outbound opportunities property-comp-pilot [--file FILE]   private Maricopa multifamily inventory or reviewed sold comps
  outbound opportunities preflight-maricopa-sales --file FILE --manifest FILE   counts-only R102 preflight, no write
  outbound opportunities import-maricopa-sales --file FILE --manifest FILE      rights-gated R102 offline evidence
  outbound opportunities sales-evidence                                         private exact parcel sale context
  outbound opportunities normalize-maricopa-raw --file FILE --manifest FILE --out FILE   authorized raw layout preflight; no import
  outbound opportunities import-maricopa --file FILE --manifest FILE   approved offline assessor pilot only; counts-only receipt
  outbound opportunities import-maricopa-debt --file FILE --manifest FILE   approved offline recorder pilot only; counts-only receipt
  outbound opportunities import-pinal --file FILE --manifest FILE      separately approved offline Pinal assessor pilot
  outbound opportunities import-pinal-debt --file FILE --manifest FILE separately approved offline Pinal recorder pilot
  outbound opportunities rollout-proof --file PATH --by NAME
  outbound opportunities rollout-approve --county FIPS --proof SHA --assessment SHA --by NAME
  outbound opportunities rollout-report       counts-only county readiness, no source activation
  outbound opportunities collateral --id ID      privately review one lead with stored deal and area evidence
  outbound opportunities recorded-qualification [--id REVIEW_ID]   private bank and REO review
  outbound opportunities recorded-qualify --id REVIEW_ID --file FILE --by NAME  principal evidence review
  outbound opportunities qualification --id REVIEW_ID       private evidence and existing institutional route
  outbound opportunities qualify --id REVIEW_ID --file FILE --by NAME   save a documented principal review
  outbound opportunities market-import --from-file PATH --by NAME   import manually approved published aggregate benchmarks
  outbound opportunities pilot-freeze --file PATH --by NAME        freeze the private measurement cohort before the four-week window
  outbound opportunities pilot-week --file PATH --by NAME          record one immutable reviewed source/week observation snapshot
  outbound opportunities pilot-report                              counts-only public-data and vendor-sample comparison
  outbound opportunities identity-review --file PATH --by NAME    review authorized exact private parcel/loan crosswalk
  outbound opportunities identity-show --loan REF                 private verified identity and current basis; no outreach

  outbound research run --account ID [--dry-run] [--retrieval anthropic|perplexity]  Agent 2: deep web research and a verified brief (costs money; --dry-run shows the request)
  outbound research show --account ID             print the brief
  outbound account set-person --account ID --name N [--title T] --by NAME SOURCE   a principal names the person, usually one of an institution
                                                  brief's candidates (--finding F3); a new person starts with an unconfirmed role and no address
  outbound account confirm-role --account ID --by NAME    a principal confirms the named person's role after reading the brief
  outbound account confirm-order --account ID --order ORDER --by NAME
                                                  a principal confirms seeing an enforcement order in force against the bank;
                                                  no touch is approved until each order in force is confirmed, once (D-E3)

  Contact details (PRD E7-S3). Every field records where it came from. SOURCE is one of:
    --finding F3                                  a finding in the account's brief (its page and date come from the brief)
    --url URL                                     a page on the bank's own site
    --source correspondence|principal_known [--seen YYYY-MM-DD]     they wrote to us; or a principal knows it first-hand
    --source vendor --vendor NAME                 a contact-data vendor, only after a recorded pass (contacts vendor-pass)
  outbound account contact --account ID           each field with its source, the address's state, the domains
  outbound account set-email --account ID --email E --by NAME SOURCE      a new address starts unverified
  outbound account set-phone --account ID --phone P --type landline|mobile|unknown [--timezone TZ] --by NAME SOURCE
  outbound account set-address --account ID --address A --by NAME SOURCE  the mailing address, for letters
  outbound account add-domain --account ID --domain D --by NAME SOURCE    a principal confirms one of the institution's email domains
  outbound account verify-email --account ID --by NAME --method institution_site --url URL | correspondence [--seen D] | principal_known
                                                  | vendor --vendor NAME     every check must pass (syntax, a source, a business
                                                  address, a confirmed domain, an MX record in DNS, no suppression) and you record
                                                  how you know it. No mail server is contacted. It lasts contacts.json reverifyDays
  outbound account forget-person --account ID --by NAME --reason TEXT --confirm "ACCOUNT NAME" [--name N --email E]
                                                  a deletion request: removes the person from every record in the data folder (the
                                                  routes and the firm's network included: a routes file that names them is rebuilt), keeps
                                                  a hashed suppression entry so they are never contacted or named again, and logs counts
                                                  only. --name/--email: a person no longer on the account

  Contact-data vendors (PRD E7-S2). No vendor API and no key: a principal exports the vendor's results to a file.
  outbound contacts vendor-test --vendor NAME --results FILE [--by NAME]   compare a vendor's CSV or JSON export with contacts/known.json
                                                  (people we know: name, institution, email, title, asOf); writes
                                                  contacts/vendor-tests/<vendor>-<date>.json and .md: refs, counts and rates only
  outbound contacts vendor-pass --vendor NAME --by NAME   record a pass, only if the latest test meets every threshold in contacts.json
  outbound contacts vendors                       each vendor's tests and pass

  outbound draft run --account ID --channel email|letter|linkedin_note|call [--step N] [--sender ID] [--date YYYY-MM-DD] [--ack-risk] [--dry-run]
  outbound draft approve --account ID --channel C --step N --by NAME
  outbound draft show --account ID --channel C --step N

  outbound guard check  --account ID --channel C [--step N] [--sender ID] [--date D]
  outbound guard due    [--sender ID] [--date D]
  outbound mailbox draft --account ID --step N --by NAME   an approved email into the sender's own Gmail as a DRAFT (PRD E9-S1). It never delivers mail:
                                                   a person presses the button. Needs GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN
  outbound mailbox sync [--days N] [--sort]       notices drafts that were sent (records the touch with its real date) and reads the inbox: any reply
                                                   stops outreach at the bank; bounces and opt-outs are handled; --sort asks a model to sort replies
  outbound mailbox review                          mail that matched no account (message id, date, reason, sender domain only)
  outbound guard record --account ID --channel C --step N --sender ID [--date D] [--by NAME]   after a person has actually sent it (always logged; broken rules are shown)
  outbound guard event  --account ID --type reply|opt_out|bounce|meeting|handoff [--date D] [--note TEXT] [--by NAME]
                                                  --note is a short internal note, never the reply's text. An opt-out suppresses the person and the address

  Senders (senders.json): who a message goes out under. The same rule as the web app's Senders page.
  outbound senders list                           each sender, whether it is complete, and whether sending is ready (as status says)
  outbound senders set --id ID [--name N] [--title T] [--phone P] [--address A] [--mailbox M] --by NAME
                                                  add a sender, or change the fields given. Every field the guard requires, no [CONFIRM],
                                                  a business mailbox for a person, and a full street address (CAN-SPAM)
  outbound senders remove --id ID --by NAME       only a sender no recorded touch names; one that has sent stays
  outbound suppress add --type email|domain|person|institution|asset --value V --reason R [--alias A]...
  outbound suppress list

  Signals (PRD E2, E3): public data only. Nothing here contacts anyone.
  outbound sources run fdic [--include-hq]       bank list for the six metros, deposit footprint, 8 quarters of CRE credit data (free, no key),
                                                  plus failures (from /failures, /institutions and /history), mergers and acquisitions,
                                                  and the concentration screen's capital fields. FDIC's failed-bank list CSV is read too,
                                                  if a person saved it as sources/fdic/failed-banks.csv in the data folder (optional)
  outbound sources run edgar                      CMBS loans in the six metros and buy-box sectors, from each trust's monthly SEC filing,
                                                  with workout codes and the special servicer (needs config.sec.userAgent filled in)
  outbound sources run filings [--since YYYY-MM-DD]   the SEC filings listener (PRD E13-S1): the saved searches in filings.json on
                                                  EDGAR full-text search, for every bank filer a principal confirmed, plus a discovery
                                                  search by state and bank SIC code (needs config.sec.userAgent filled in)
  outbound sources run fdicsales                  FDIC loan-sale announcements from www.fdic.gov (PRD E16-S2): sale id, dates, receiverships,
                                                  pools, the FDIC's own loan-sale advisor (a route into FDIC sales, never into a bank);
                                                  the buyer is unknown. Gentle: robots.txt and a few requests a minute
                                                  (needs config.fdic.userAgent filled in). Then rebuilds the sale ledger, as the edgar run does
  outbound sources run enforcement                enforcement orders (PRD next-five E18-S2): the Federal Reserve's actions against organizations,
                                                  with their type, dates and terminations; actions against individuals are skipped. Reads
                                                  the order document of orders naming a bank in the list, for fixed phrases only
  outbound sources run mergerapps                 merger applications (PRD next-five E18-S3): the Federal Reserve's weekly H.2, every district;
                                                  merger and acquisition filings kept, approvals and withdrawals applied, closes linked to FDIC
  outbound sources run occorders                  OCC orders (E18-S2): the OCC's monthly enforcement news releases on www.occ.gov, no key;
                                                  actions against banks and terminations kept, actions against individuals skipped
  outbound sources run fdicorders [--since YYYY-MM-DD] [--debug-capture FILE]   FDIC orders (E18-S2), ON A PRINCIPAL'S MACHINE: the monthly
                                                  releases on www.fdic.gov, then each one's order list on orders.fdic.gov in a headless
                                                  browser (first: npm run fdic-orders:setup). Individuals skipped. --debug-capture writes
                                                  the table's shape with every name masked, if the columns cannot be mapped
  outbound sources status                         the last run of each source, and the latest FDIC quarter seen
  outbound sources verify [fdic|edgar|filings|fdicsales|enforcement|fdicorders|occorders|mergerapps] [--sample N]   check the stored data against the live sources (read-only): fresh, complete,
                                                  values and ratios equal FDIC's own, every failure and deal stored, the CMBS parser equal
                                                  to a plain count, stored filings found again; plus a short list of records with their
                                                  public URL to compare by eye. Exits 1 on any failure. WARN flags a gap in FDIC's own data
                                                  (a stale /failures index). With no source named: fdic and edgar.

  Who sells to whom (PRD E16): one ledger of sale events from stored data. Context for a principal only; never in a message.
  outbound sales build                            rebuild sales/ledger.json: CMBS dispositions and DPOs, bank filings disclosing a sale,
                                                  whole-bank acquisitions in the metros, FDIC loan-sale announcements
  outbound sales list [--seller KEY] [--kind K]   the events, newest first (KEY: fdic:CERT, servicer:<slug>, cmbs-trust:CIK, fdic-receiver)
  outbound sales sellers                          who has sold before: count by kind and the latest date, per seller
  outbound sales buyers                           the known buyers, by kind, property type, metro and quarter
  outbound sales pricing                          CMBS liquidations by property type and metro, with an APPROXIMATE implied recovery
  outbound sales verify                           check the ledger itself (no network): every event valid, no buyer or price invented

  Merger applications (PRD next-five E18-S3): signals only, no points. Never in a message.
  outbound mergers list [--all]                   open applications naming a bank in the list (--all: every stored one), newest first
  outbound market pack --quarter YYYY-MM-DD       the market data pack (next-five E20): aggregates by metro, no institution named,
                                                  with the disclosure guard; writes market/<quarter>.json and .md (principals only)
  outbound market show [--quarter YYYY-MM-DD]     print a stored pack (the latest by default)
  outbound intermediaries build                   the registry (next-five E19): firms acting for sellers, from stored data only; also
                                                  rebuilt whenever the sale ledger is
  outbound intermediaries list [--kind K]         ranked, with each firm's score, mandates and registration state
  outbound intermediaries show --key KEY          one firm: its score by component, every mandate with its source, its referrals
  outbound intermediaries mandate --firm NAME --kind K --seller S --date D --how TEXT --by NAME
                                                  a principal's record that a firm acted for a named seller (S: fdic:CERT, ...)
  outbound intermediaries referral --firm NAME --seller S --date D --by NAME
                                                  a call named this firm as the way in: kept apart, never ranked
  outbound intermediaries direct --seller S --date D --how TEXT --by NAME
                                                  evidence the seller sold WITHOUT an advisor (the only way a route is "direct")
  outbound intermediaries promote --key KEY --by NAME   a firm to an account (audience intermediary); no draft until claims.json approves claims for it
  outbound intermediaries alias --key KEY --alias NAME --by NAME
  outbound intermediaries register --key KEY --state STATE --by NAME [--recertify-by YYYY-MM-DD]
                                                  buyer-list registration with a loan-sale advisor (owner: Josh, D-I2)
  outbound intermediaries credibility-approved --by NAME
                                                  the credibility package (D9) is approved: only then may proof of funds be sent
  outbound intermediaries nda --key KEY --type asset|institution --value V --by NAME
                                                  something learned under an advisor's agreement: onto the NDA list
  outbound intermediaries route --seller fdic:CERT
                                                  how a seller sells: unknown, advisor, direct or both
  outbound intermediaries reminders               buyer-list re-certifications due soon
  outbound mergers gap                            mergers seen only at their close (no H.2 application named them): the count
                                                  that decides whether an OCC applications reader is worth building (Q5)

  Enforcement orders (PRD next-five E18-S2): signals only, no points. Never in a message.
  outbound enforcement list [--key fdic:CERT]      orders matched to a bank in the list (or one bank's), newest first, with terminations
  outbound enforcement unmatched                  the review list: recent orders naming a party in the universe's states that match no
                                                  bank, or more than one, with suggestions. Nothing is guessed
  outbound enforcement alias --key fdic:CERT --name "ORG NAME" --by NAME   a principal resolves one: the order's name becomes the bank's alias

  SBA 504 first mortgages (docs/sba-504.md): the SBA's quarterly public file of every 504 loan names the bank that made the first
  mortgage. A holdings census, not a distress list. Context for principals only: never scored, never given to a model, never in a message.
  outbound sources run area [--force] | [--spike]   the Census area tables (docs/area.md): rental vacancy, household income and jobs for the stored ZIP areas and the six
                                                  metros' counties, pulled once for everyone (needs CENSUS_API_KEY in the environment). Does nothing when the stored vintage is the
                                                  current one; --force pulls anyway; --spike prints shapes only (headers, row counts, flag letters) and writes nothing.
  outbound sources run denver [--force] | [--spike] | [--from-file DIR]   Denver's parcel and commercial construction permit tables (docs/denver.md). The pull and --spike
                                                  are OFF: they refuse before any request, with one sentence, until config.json place.denver records a principal's decision on
                                                  Denver's terms. --from-file reads a download the owner saved in DIR (named columns only; owner columns are never read).
  outbound sources run austin [--force] | [--spike] | [--from-file DIR]   the City of Austin's issued construction permits (docs/austin.md). The pull and --spike are OFF:
                                                  they refuse before any request, with one sentence, until config.json place.austin records a principal's decision on the
                                                  City's terms. --from-file reads a download the owner saved in DIR (named columns only; people and free-text columns are never read).
  outbound sources run sba504 [--force]           the standing view (hotels, the six metros, $1M to $25M first mortgage, active): reads the SBA's
                                                  catalogue, does nothing more when its as-of date is the one stored, else downloads, stores each
                                                  loan, the quarter's change, one file per matched bank and the review list. --force downloads
                                                  and rebuilds anyway. The output says which happened. (platform: outbound enqueue sources.sba504 [--force])
  outbound sba504 summary [--key fdic:CERT]       the per-bank summary of the standing view (counts and dollars, by metro and approval year), from
                                                  the stored files: no network
  outbound sba504 loans --key fdic:CERT | --metro NAME   PRINCIPALS ONLY: that bank's or that metro's loans with their site fields
  outbound sba504 brands [--json]                 the hotel brands on the standing list: each franchise name as the SBA's file gives it (the whole string, once), with its
                                                  hotels, first mortgages as approved, matched banks and the confirmed family in brands.json that covers it, or NOT
                                                  COVERED; from the stored loans, no network. Copy a name into a family to cover it.
  outbound sba504 review                          lender names that matched no bank or several, with their candidates
  outbound sba504 match                           match every stored lender again (after an alias), without the network
  outbound sba504 status | changes                the last pull; the last quarter's change log (new loans; status changes by old and new value)
  outbound sba504 base                            rebuild the stored base (every 504 loan in the six metros, which the web app searches) from the
                                                  cached raw files: no download, nothing else is touched. Prints the loans and size per metro.
  outbound sba504 search [filters] [--save NAME [--overwrite]] [--principals] [--force] [--offline] [--json]
                                                  the same search with your filters (the standing view is it with none). Filters, all optional:
                                                    --sector hospitality | --naics 7211,7225        a rule-file sector, or NAICS prefixes
                                                    --metro denver,"las vegas" | --state CO,AZ | --state CO --county "Clear Creek"
                                                    --min 2000000 --max 8000000                      the bank's first mortgage, dollars
                                                    --status active|paid-in-full|charged-off|cancelled|closed|all   (several with commas)
                                                    --approved-from 2015 --approved-to 2019-06-30   --charged-off-from 2020 --charged-off-to 2022
                                                    --lender fdic:12345 | --lender "Exact Name"     --brand "Exact Brand"
                                                  Prints the per-bank summary; --principals adds the loan list (site fields). --save NAME stores
                                                  it as sba504/searches/NAME.json unless it is over config.sba504.maxSearchLoans. The files are
                                                  cached in the data folder (cache/sba504/), so a search does not download them again; --force
                                                  refreshes them, --offline uses the cache and makes no request.
  outbound sba504 searches [--name NAME] [--principals]   the saved searches, or one; no network

  County loan documents (docs/county-loans.md): public-records documents about loans, matched to banks. Context for principals only:
  never in a message, never given to a model, never scored.
  outbound loans run --source ID                  one county source's weekly read: new documents written, changed ones updated, unchanged
                                                  ones left alone, lenders matched to banks, a dated event per document newly matched.
                                                  Caldwell County, TX (tx-caldwell-notices-of-sale) reads each new notice's PDF with
                                                  pdftotext (poppler-utils); the worker runs every enabled county each Monday (loans.watch)
  outbound loans backfill --source ID [--since YYYY-MM-DD]   once: the source's archive back to --since (Jefferson: the monthly NED
                                                  archive, from January 2025), with the same decision gate, robots.txt and pacing
  outbound loans verify --source ID [--sample N]  fresh, sourced, complete against the live list, every lender name accounted for (read-only)
  outbound loans status                           each watched county: the last run, documents read, new this week, matched to a bank
  outbound loans show --key fdic:CERT             the documents matched to one bank, newest first (no borrower, no address)
  outbound loans review                           lender names that matched no bank or several, with their candidates; names set aside
  outbound loans alias --key fdic:CERT --name "NAME" --by NAME   a principal resolves one: the name becomes the bank's alias, then a re-match
  outbound loans match                            match every stored document again (after an alias), without reading any county
  outbound loans rebuild                          write every bank's file, the review list and the events again from the stored
                                                  documents under the scope rule (commercial loans only), reading no county: removes
                                                  the events of documents now out of scope or of banks that only originated the loan,
                                                  keeps when the others were matched. Reads the stored parcel matches, never the
                                                  network. Safe on a pulled data folder: platform pull --to DIR,
                                                  OUTBOUND_DATA_DIR=DIR loans rebuild, then platform push --from DIR
  outbound loans parcels [--source ID] [--refresh]   the property behind each stored filing, from the county's parcel record
                                                  (Jefferson: the Assessor's parcel layer, CC BY 4.0): looks up every filing not looked
                                                  up yet or whose address changed (--refresh: all), then prints counts only: matched,
                                                  ambiguous, unmatched, no address, no ZIP code, by sector, and in scope before and
                                                  after. The weekly run looks up new filings itself. Apply it: outbound loans rebuild
  outbound loans events [--key fdic:CERT]         the dated events, newest first
  outbound loans cmbs                             county filings whose current holder is a CMBS trust: each linked to the trust's own
                                                  loan record (SEC ABS-EE, EX-102) with its servicing status and special servicer, or
                                                  "trust named, loan not found" with the reason, to look up by hand. Rebuilt from stored
                                                  data after every county run, match or rebuild, and after the EDGAR pull
  outbound loans unblock --source ID --by NAME    a principal clears a recorded block (a refusal or challenge page stopped the source),
                                                  after deciding the source may be read again

  Bank filers (PRD E13-S1): which SEC filer (CIK) files for each bank, usually its holding company. Only confirmed ones are searched.
  outbound filers list                            every bank in the list: confirmed, rejected or not mapped yet
  outbound filers suggest [--limit N]             propose filers for unmapped banks, from FDIC's holding-company name and SEC's entity list
  outbound filers confirm --bank fdic:CERT --cik N --by NAME     a principal confirms a bank's filer
  outbound filers reject  --bank fdic:CERT --cik N --by NAME [--reason TEXT]   a principal rejects a proposed filer
  outbound filers discovered                      bank filers the discovery search found that are not in the bank list: for review only

  Candidates (PRD E6): which banks, why now, and what paper they likely hold. A principal decides; nothing is contacted.
  outbound score run [--draft-buybox]             score every bank on distress, fit and timing (refuses while buybox.json has [CONFIRM]
                                                  placeholders; --draft-buybox runs anyway and labels the list PROVISIONAL)
  outbound candidates list [--tier A|B] [--all]   the list: tier, score by axis, metros, and the "why now" card; then failed banks
                                                  in the metros, whose loans the FDIC sells (with the FDIC loan-sale page)
  outbound candidates show --key fdic:CERT        one bank: paper profile (with the concentration ratios and their denominator),
                                                  score components with their sources, signals (state or event)
  outbound candidates promote --key K --by NAME   create the account with the pipeline's research attached; then research it
  outbound candidates dismiss --key K --by NAME --reason TEXT      it returns only if a new signal fires
  outbound candidates snooze  --key K --by NAME --until YYYY-MM-DD
  outbound paper show --key fdic:CERT [--json]    the paper estimate (PRD E14-S1): what CRE the bank likely holds, from its Call Reports,
                                                  each number with its tier and date, then the unknowns and the tape request. Written by
                                                  score run. For principals only: never in a message. --json prints the record itself

  Disclosure sweep: what a bank has publicly disclosed and who decides there, from the Perplexity Agent API. Internal, for principals only.
  outbound sweep run [--lane ID] [--force] [--candidate fdic:CERT] [--tier A|B] [--limit N] [--effort low|medium] [--escalate] [--dry-run]
                                                  costs money (about 1 cent a bank at low effort); needs PERPLEXITY_API_KEY; --dry-run prints the request
                                                  for one bank and spends nothing; --escalate reruns at medium the banks whose result cites securities filings.
                                                  Writes sweeps/fdic-<CERT>.json; models.json "sweep" holds the cost cap.
                                                  --lane picks a source lane from lanes.json (default general; a lane that is off is refused);
                                                  a bank already asked that lane within its cadenceDays is skipped, --force asks it anyway
  outbound sweep show --candidate fdic:CERT       print a stored sweep

  Weekly triage (PRD E6-S5): what changed since the last triage, for the firm's principals only. It is never sent to anyone.
  outbound triage run [--since YYYY-MM-DD]       compare with the last triage: act now, watch, already in conversation (shown apart),
                                                  who was left out (snoozed, dismissed, opted out, suppressed), the calendar and source
                                                  health. Writes triage/<date>.json and .md and the snapshot triage/state.json
  outbound triage show [--date YYYY-MM-DD]       print a stored triage (default: the latest)

  Signal coverage (PRD next-five E18-S1): how many candidates each signal source can see. Stored data only: no network, no model.
  outbound coverage [--json]                      for Tier A, Tier B and all candidates, the count and share (of the group) with a
                                                  confirmed SEC filer, a rejected or unmapped one, a CMBS link (as a special servicer),
                                                  a sale-ledger event, and an enforcement order (Federal Reserve). Counts only; it names
                                                  no bank and writes nothing. --json prints the record

  Pilot (PRD E1): check the briefer on accounts you already know before it researches any account the pipeline found.
  outbound pilot template --account ID            write a "what is true" sheet to fill in (pilot/ID.truth.json)
  outbound pilot review   --account ID            list the brief's findings and the verdicts recorded so far
  outbound pilot mark     --account ID --finding F --verdict true|false|unknown --by NAME [--note TEXT]
  outbound pilot scorecard                        precision, recall, fabrications and cost across the pilot
  outbound pilot pass     --by NAME               record a pass (needs enough fully reviewed accounts and zero fabrications)

  Calls (PRD E15): a brief before the call, and the outcome after it, linked to the signals that started the account. Nothing sends.
  outbound call prep --account ID [--date YYYY-MM-DD] [--dry-run]   a one-page call brief from the account, the research, the signals
                                                  and card, the paper estimate (if any), the touch history and the approved claims;
                                                  checked in code; a failed check marks it NOT USABLE (calls/ID/DATE-prep.md)
  outbound call show --account ID [--date D]      print the latest call brief (or the one for that date)
  outbound call log --account ID --date D --by NAME --notes FILE|- [--dry-run]   save your notes (calls/ID/DATE-notes.md, principals
                                                  only), and a model proposes the outcome. Nothing is recorded until a principal confirms it.
                                                  D may not be later than today. New notes for a date supersede its pending proposals
  outbound call edit --account ID --proposal PID --by NAME [--codes C1,C2|none] [--when TEXT] [--referral TEXT]
                     [--objection TEXT ...|--objections none] [--commitment "who|what|by" ...|--commitments none] [--follow-up D|none]
                                                  correct a pending proposal before confirming it: only the fields given change, each
                                                  replaced whole, with the same checks as the model's proposal (codes from the list, real
                                                  dates, nothing before the call). People named in the notes are not edited here. The
                                                  audit names who and which fields; the confirmed outcome says a principal corrected it
  outbound call confirm --account ID --proposal PID --by NAME      record it: a guard meeting event (it stops the sequence), the
                                                  outcome on the account and in outcomes.jsonl, and a follow-up checklist. If it stops
                                                  partway, run it again: it finishes what is missing and writes nothing twice
  outbound call reject  --account ID --proposal PID --by NAME [--reason TEXT]
  outbound call list --account ID                 briefs, proposals and confirmed outcomes for an account
  outbound outcomes report [--since YYYY-MM-DD]   confirmed outcomes by signal type, tier and lead time (no model; never changes
                                                  weights), written to reports/outcomes-DATE.json. A meeting recorded by hand (guard
                                                  event --type meeting) counts as a held call with no other outcome, never twice

  A backtest of the score (PRD E17): would the score, run on the data known at the time, have ranked banks under pressure? Every
  setting is a placeholder in config.json backtest. It never changes scoring.json; a principal does, citing a holdout report.
  outbound backtest panel [--from YYYY-MM-DD] [--to YYYY-MM-DD]   the point-in-time panel (free, no key): Call Reports for every
                                                  quarter in the window plus scoring.json lookbackQuarters before it, the Summary of
                                                  Deposits for each June 30, failures and structure events, for every bank in our
                                                  states or with a branch in the metros, including banks that have since failed or
                                                  merged. Written to backtest/panel/; suspect if coverage is below minCoverage
  outbound backtest labels [--filings]            dated labels from sources the score does not read: failure, assisted merger, FDIC
                                                  loan sale. disclosed_sale is unavailable until the SEC contact (Q11) and confirmed
                                                  filers exist; --filings says why. Written to backtest/labels.json
  outbound backtest run [--scoring PATH] [--compare A B] [--holdout] [--rolling] [--horizon N] [--k N]
                                                  replay scoreBank on each as-of quarter (no model, no network) and write
                                                  backtest/report-<hash>.json and .md, by era and at each reported horizon. The
                                                  training banks by default; --holdout scores the held-out banks once (a second
                                                  scoring file on them is marked reused holdout); --rolling trains to T and tests
                                                  T+1 to T+4. Marked PROVISIONAL while the buy box has placeholders
  outbound backtest report [--hash H]             print the summary of the latest report (or of report H)
  outbound backtest verify                        the coverage check on the stored panel (no network)

  The firm's network (PRD E22-S1): the principals' own relationships. Private: the data folder only, never a model, never the repo.
  outbound network add-person --name N --known-by PRINCIPAL [--organization O] [--title T] [--relationship R]
                              [--consent yes|no|unknown] [--alias A]... --by NAME     someone a principal knows (no email or phone)
  outbound network add-firm --name N --known-by PRINCIPAL [--kind law|advisor|broker|other] [--relationship R] [--alias A]... --by NAME
  outbound network add-membership --association A --principal PRINCIPAL [--role R] [--alias A]... --by NAME
  outbound network list --by NAME [--json]       every entry, and how many chosen routes use each (the listing is audited)
  outbound network remove --id ID --by NAME      removes the entry, and every route and choice that used it, from every routes file

  Routes to the decision-maker (PRD E22): who decides, and the best way in. Code only, no model. Nothing is drafted or sent.
  outbound routes build --account ID             match the research (board, counsel, advisors, memberships, people), the sale ledger
                                                  and the network; rank by routes.json (placeholders); write routes/ID.json and .md
  outbound routes show --account ID [--json]     print the routes: the direct route's status, each warm route's bridge and evidence
  outbound routes choose --account ID --route RID --by NAME     record the choice and print its checklist: who to ask, what to
                                                  cite. A route relaxes no guard rule; it is refused after an opt-out or a suppression

  The contact book (docs/contact-book.md): what the firm has learned about a bank's seat, recorded by a principal. The seat and the firm's
  own dealings with the bank, never a person's life. Code only, no model reads it. Nothing is drafted or sent.
  outbound contactbook seat --account ID --set SEAT --by NAME     place the account's person in a seat (the list is in contacts.json)
  outbound contactbook seat --account ID --clear --by NAME
  outbound contactbook show --account ID         the seat, the items by kind with source, date and state, what is still unknown, the bank's seats
  outbound contactbook know --account ID --kind KIND --text "..." --on YYYY-MM-DD --channel call|meeting|email --by NAME
                         [--by-date D] [--who us|them] [--seat-ref SEAT | --title "job title"]
                                                  record an item, confirmed by you. A commitment needs --who and --by-date, a next step --by-date,
                                                  another seat in the decision --seat-ref or --title. For a role from a public page:
                                                  --kind role --url https://... --quote "..." (instead of --on and --channel)
  outbound contactbook confirm|reject|withdraw --account ID --item I --by NAME   a proposed item is confirmed or rejected; a confirmed one withdrawn
                         confirm may carry your edits (every check runs again): [--text "..."] [--kind KIND] [--by-date D] [--who us|them] [--seat-ref SEAT | --title "job title"]
                         [--not-personal]  for know and confirm: say that wording the check flagged as possibly about a person is about the bank's business; it is recorded on the item with your name and the day
  outbound contactbook done --account ID --item I --by NAME      a commitment or next step that has been done is no longer open

  The people directory (docs/people-directory.md): who the tool has already seen in each seat at a bank, with the page that says so. Built only
  from the person findings in the briefs and the person facts in the disclosure sweep. Code only: no model, no search, no page is requested.
  A name, a title, a seat and its sources; never a profile, an address or a number. Nothing is drafted or sent.
  outbound people build --bank KEY | --all        build the directory of one bank (fdic:<CERT>), or of every bank that has an account;
                                                  a person once seen stays and goes stale, a suppressed or rejected person is never written
  outbound people show --bank KEY                 the seats of the bank, each with its people, state, and the host and date of each source
                                                  (no quote is stored; people on the suppression list are hidden)
  outbound people reject --bank KEY --person KEY --by NAME     a person is wrong: the record goes and the bank's later builds never
                                                  propose them again (the key is the one "people show" prints)

  Platform (PRD E12): needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (the worker's key; never put it in the web app).
  outbound platform smoke                         check a new project with SUPABASE_URL and SUPABASE_ANON_KEY (the PUBLIC key only):
                                                  sign-ups off, every table and function present and refusing the public key
  outbound platform doctor [--strict]             what the database accepts against what this code can queue: each job kind and later
                                                  table, and which migration files to apply, in order. Changes nothing. Exits 0
                                                  unless --strict (a migration that switches a feature on is the owner's to apply)
  outbound mini tick [--queue] [--dry-run] [--max N]   one run of the schedule on your own worker host (docs/mac-mini.md): runs the queue, any day
                                                  of the week. With --queue (or OUTBOUND_MINI_QUEUE=true) it first queues what has come due
                                                  since its last tick, catching up after sleep; use that only once the GitHub schedule is off
  outbound worker [--max N]                       run queued jobs until the queue is empty (or N have run); prints ids and outcomes only
  outbound enqueue sources.fdic|sources.edgar|sources.filings|sources.fdicsales|sources.sba504|sources.enforcement|sources.mergerapps|loans.watch|score.run|triage.run|sweep.run|research.run|draft.run|call.prep|call.extract|people.build|sources.area [--account ID] [--channel C] [--step N] [--date D] [--by NAME] [--draft-buybox] [--include-hq] [--since YYYY-MM-DD] [--retrieval anthropic|perplexity] [--candidate K] [--tier A|B] [--limit N] [--effort low|medium] [--escalate] [--lane ID] [--force] [--bank fdic:CERT (people.build)]
  outbound platform push [--from DIR]             copy a data folder into the platform (default: OUTBOUND_DATA_DIR); safe to re-run
  outbound platform pull --to DIR                 write everything back to a new or empty folder outside this repository
  outbound platform verify [fdic|edgar|filings|fdicsales|enforcement|occorders|mergerapps|sales] [--sample N]   the same checks on the platform's data (read-only); no spot-check list unless asked
`;

const REPEATABLE = new Set(['alias', 'objection', 'commitment']);   // flags that may be given more than once, collected in a list
function parse(argv) {
  const pos = []; const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const k = a.slice(2); const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) { flags[k] = true; continue; }
    flags[k] = REPEATABLE.has(k) ? [...(flags[k] ?? []), v] : v; i++;
  }
  return { pos, flags };
}

const loadAccount = (dir, id) => { safeId(id); const a = readJson(join(dir, 'accounts', `${id}.json`), null); if (!a) throw new Error(`No account file: ${join(dir, 'accounts', `${id}.json`)}`); return a; };
const today = () => new Date().toISOString().slice(0, 10);
const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
// Runs the scraper checks and prints them: PASS or FAIL per check, then the records to compare by eye. Returns true when all pass.
async function runVerify(dir, which, rules, flags) {
  const sample = Number(flags.sample ?? 5);
  const reports = [];
  if (!which || which === 'fdic') reports.push(await verifyFdic({ dir, metros: rules.metros, sample }));
  if (!which || which === 'edgar') reports.push(await verifyEdgar({ dir, sec: rules.config.sec, sample }));
  if (which === 'filings') reports.push(await verifyFilings({ dir, sec: rules.config.sec, rules: loadFilingRules(), sample }));
  if (which === 'fdicsales') reports.push(await verifyFdicSales({ dir, fdic: rules.config.fdic, personalDomains: rules.config.personalDomains, sample }));
  if (which === 'occorders') reports.push(await verifyOccOrders({ dir, enforcement: rules.config.enforcement, sample }));
  if (which === 'mergerapps') reports.push(await verifyMergerApps({ dir, mergers: rules.config.mergers, sample }));
  if (which === 'fdicorders') reports.push(await verifyFdicOrders({ dir, enforcement: rules.config.enforcement, sample }));
  if (which === 'enforcement') reports.push(await verifyEnforcement({ dir, enforcement: rules.config.enforcement, hqStates: rules.metros.hqStates, sample }));
  if (which === 'sales') reports.push(verifyLedger({ dir, sample }));
  if (which === 'backtest') reports.push(verifyPanel({ dir, config: rules.config.backtest }));
  const lines = [];
  for (const r of reports) {
    lines.push(`== ${r.source.toUpperCase()}`);
    for (const c of r.checks) lines.push(`${c.ok ? (c.warn ? 'WARN' : 'PASS') : 'FAIL'}  ${c.id}: ${c.summary}`);
    if (r.sample.length) { lines.push('', `Compare by eye (${r.sample.length} records, each with the public URL to check against):`); for (const s of r.sample) lines.push(`- ${JSON.stringify(s)}`); }
    lines.push('');
  }
  console.log(lines.join('\n'));
  return reports.every((r) => r.checks.every((c) => c.ok));
}

// The SBA 504 job's parameters from the command line (outbound enqueue sources.sba504 [--force] [filters --save NAME]).
function sba504Params(flags) {
  if (flags.save !== undefined && opt(flags, 'save') === undefined) throw new Error('--save needs a name: --save NAME (lowercase letters, numbers, hyphens and underscores).');
  const filters = filtersFromFlags(Object.fromEntries(Object.entries(flags).filter(([k]) => k in FLAG_FILTERS)));
  return jobParams({ ...(flags.force ? { force: true } : {}), ...(Object.keys(filters).length ? { filters, name: flags.save && flags.save !== true ? String(flags.save) : undefined } : {}) });
}
const need = (flags, k) => { if (!flags[k] || flags[k] === true) throw new Error(`--${k} is required.`); return flags[k]; };
const opt = (flags, k) => (flags[k] && flags[k] !== true ? String(flags[k]) : undefined);
// Where a contact detail came from (PRD E7-S3), from --finding, --url, --source, --vendor and --seen.
const sourceFrom = (flags) => ({ kind: opt(flags, 'source'), findingId: opt(flags, 'finding'), url: opt(flags, 'url'), vendor: opt(flags, 'vendor'), seenOn: opt(flags, 'seen') });

async function main() {
  const { pos, flags } = parse(process.argv.slice(2));
  const [cmd, sub] = pos;
  if (!cmd || cmd === 'help' || flags.help) return out(HELP);
  const rules = loadRules();

  if (cmd === 'platform' && sub === 'smoke') {   // the first check of a real project: URL and PUBLIC key only (PRD E12-S7)
    const r = await smoke({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_ANON_KEY });
    console.log(`Key: ${r.keyKind}\n${r.checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}  ${c.id}: ${c.summary}`).join('\n')}`);
    if (!r.ok) process.exitCode = 1;
    return;
  }

  if (['worker', 'enqueue', 'platform', 'mini'].includes(cmd)) {   // the platform's commands use the database, not a local data folder
    const env = process.env;
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (the service key, for the worker and operators only).');
    if (cmd === 'platform' && sub === 'doctor') {   // changes nothing: see src/platform/doctor.mjs for how it asks
      const r = await doctor({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY, migrationsDir: join(dirname(fileURLToPath(import.meta.url)), 'supabase', 'migrations') });
      console.log(doctorReport(r));
      if (flags.strict && !r.ok) process.exitCode = 1;
      return;
    }
    const client = platformClient({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY });
    if (cmd === 'worker') {
      const done = await work({ client, rules, max: Number(flags.max ?? 10), log: (l) => console.log(l), deps: { makeModelClient: env.ANTHROPIC_API_KEY ? makeClient : null } });
      if (done.some((d) => d.outcome === 'failed')) process.exitCode = 1;
      return out(`${done.length} job(s) run.`);
    }
    if (cmd === 'mini' && sub === 'tick') {   // one run of the schedule on a worker host that is not GitHub Actions (docs/mac-mini.md)
      const queue = flags.queue === true || env.OUTBOUND_MINI_QUEUE === 'true';
      const path = statePath(env);
      const verify = async (name) => (await client.unitOfWork(name === 'enforcement' || name === 'occorders' ? LOADS.enforcement : name === 'mergerapps' ? LOADS.mergers : LOADS.sales, (dir) => runVerify(dir, name, rules, { sample: 0 }), { retries: 0 })).result === true;
      const r = await tick({ client, rules, env, state: readState(path), queue, dryRun: flags['dry-run'] === true, max: Number(flags.max ?? 20), verify, log: (l) => console.log(l), deps: { makeModelClient: env.ANTHROPIC_API_KEY ? makeClient : null } });
      if (flags['dry-run'] !== true && queue) writeState(path, r.state);
      if (!r.ok) process.exitCode = 1;
      return out(`${queue ? `${r.queued.length} job(s) ${flags['dry-run'] === true ? 'would be queued' : 'queued'}; ` : 'queueing is off (GitHub Actions is the scheduler); '}${r.jobs.length} job(s) run; ${r.checks.filter((c) => !c.ok).length} of ${r.checks.length} check(s) failed.`);
    }
    if (cmd === 'mini') { out('Usage: outbound mini tick [--queue] [--dry-run] [--max N]'); process.exitCode = 1; return; }
    if (cmd === 'enqueue') {
      if (!JOB_KINDS.includes(sub)) throw new Error(`Usage: outbound enqueue ${JOB_KINDS.join('|')}`);
      if (sub === 'sources.area' && flags.force !== undefined && flags.force !== true) throw new Error('--force takes no value.');
      const params = { ...(flags.account ? { account: flags.account } : {}), ...(flags.channel ? { channel: flags.channel } : {}), ...(flags.step ? { step: Number(flags.step) } : {}), ...(flags.date && flags.date !== true ? { date: needDate(flags.date) } : {}), ...(flags.by && flags.by !== true ? { by: flags.by } : {}), ...(flags['draft-buybox'] ? { draftBuybox: true } : {}), ...(flags['include-hq'] ? { includeHq: true } : {}), ...(flags.since && flags.since !== true ? { since: flags.since } : {}), ...(flags.retrieval && flags.retrieval !== true ? { retrieval: String(flags.retrieval) } : {}),
        ...(flags.candidate && flags.candidate !== true ? { candidate: String(flags.candidate) } : {}), ...(flags.tier && flags.tier !== true ? { tier: String(flags.tier) } : {}), ...(flags.limit && flags.limit !== true ? { limit: Number(flags.limit) } : {}),
        ...(flags.effort && flags.effort !== true ? { effort: String(flags.effort) } : {}), ...(flags.escalate ? { escalate: true } : {}), ...(flags.lane && flags.lane !== true ? { lane: String(flags.lane) } : {}), ...(flags.force ? { force: true } : {}),
        ...(sub === 'sources.sba504' ? sba504Params(flags) : {}), ...(sub === 'people.build' && flags.bank && flags.bank !== true ? { bank: String(flags.bank) } : {}) };
      if (sub === 'call.extract' && (!params.account || !params.date || !params.by)) throw new Error('call.extract needs --account, --date and --by. The notes must already be saved in the platform.');
      return out(`Queued job ${await client.enqueue(sub, params)} (${sub}).`);
    }
    if (cmd === 'platform' && sub === 'push') return out(await push({ client, dir: flags.from && flags.from !== true ? flags.from : dataDir() }));
    if (cmd === 'platform' && sub === 'pull') return out(await pull({ client, to: need(flags, 'to') }));
    if (cmd === 'platform' && sub === 'verify') {   // read-only: the unit of work changes nothing, so nothing is written back
      // No spot-check list unless asked: this command runs in scheduled-job logs, which carry check results only, never bank names.
      const { result } = await client.unitOfWork(pos[2] === 'enforcement' || pos[2] === 'occorders' ? LOADS.enforcement : pos[2] === 'mergerapps' ? LOADS.mergers : LOADS.sales, (dir) => runVerify(dir, pos[2], rules, { ...flags, sample: flags.sample ?? 0 }), { retries: 0 });
      if (!result) process.exitCode = 1;
      return;
    }
    out(HELP); process.exitCode = 1; return;
  }

  if (cmd === 'sourcing') {   // Track 1: Sourcing (docs/sourcing-and-analysis.md); pure/read-only, separate from analysis
    const { catalog, metros, countyRegistry } = loadSourcingCatalog();
    const asJson = !!flags.json;
    if (sub === 'catalog') {
      const list = querySources({
        catalog,
        metros,
        metro: opt(flags, 'metro'),
        county: opt(flags, 'county'),
        sector: opt(flags, 'sector'),
        layer: opt(flags, 'layer'),
        access: opt(flags, 'access'),
        domain: opt(flags, 'domain'),
        field: opt(flags, 'field'),
      });
      return out(asJson ? list : renderCatalog(list));
    }
    if (sub === 'coverage') {
      const matrix = buildCoverageMatrix({ catalog, metros, sector: opt(flags, 'sector'), metro: opt(flags, 'metro') });
      return out(asJson ? matrix : renderCoverageMatrix(matrix));
    }
    if (sub === 'gaps') {
      const report = prioritizeSourcingGaps({ catalog, metros, countyRegistry });
      return out(asJson ? report : renderSourcingGaps(report));
    }
    if (sub === 'plan') {
      const known = opt(flags, 'known') ? opt(flags, 'known').split(',').map((s) => s.trim()).filter(Boolean) : [];
      const plan = buildSourcingPlan({
        catalog,
        metros,
        sector: need(flags, 'sector'),
        metro: need(flags, 'metro'),
        county: opt(flags, 'county'),
        holderKind: opt(flags, 'holder') ?? 'bank',
        knownFields: known,
      });
      return out(asJson ? plan : renderSourcingPlan(plan));
    }
    if (sub === 'audit') {
      const dir = dataDir();
      const report = auditSourcingDataDir({ dir, catalog });
      return out(asJson ? report : renderSourcingAudit(report));
    }
    if (sub === 'ownership') {
      const file = need(flags, 'file');
      const input = JSON.parse(readFileSync(file, 'utf8'));
      const res = resolveOwnershipChain(input);
      return out(asJson ? res : renderOwnershipResolution(res));
    }
    if (sub === 'screen') {
      const numOpt = (k) => (opt(flags, k) !== undefined ? Number(opt(flags, k)) : null);
      const res = screenBasis60s({
        sector: need(flags, 'sector'),
        metro: need(flags, 'metro'),
        balance: numOpt('balance'),
        size: numOpt('size'),
        noi: numOpt('noi'),
        occupancy: numOpt('occupancy'),
        pipOrCapex: numOpt('capex') ?? 0,
        lien: opt(flags, 'lien') ?? 'first',
        capitalStructure: opt(flags, 'structure') ?? null,
        maturityDate: opt(flags, 'maturity') ?? null,
        foreclosureSaleDate: opt(flags, 'sale-date') ?? null,
        paymentStatus: opt(flags, 'status') ?? null,
        holderKind: opt(flags, 'holder') ?? 'bank',
        asOfDate: opt(flags, 'as-of') ?? today(),
        metros,
      });
      return out(asJson ? res : renderBasisScreen(res));
    }
    if (sub === 'shadow') {
      const file = opt(flags, 'file');
      const custom = file ? extractFromCustomRecords(JSON.parse(readFileSync(file, 'utf8'))) : [];
      const dir = process.env.OUTBOUND_DATA_DIR ? dataDir() : null;
      const report = buildShadowNetwork({
        observations: custom,
        dir,
        metros,
        kind: opt(flags, 'kind') ?? null,
        metro: opt(flags, 'metro') ?? null,
        sector: opt(flags, 'sector') ?? null,
        asOfDate: opt(flags, 'as-of') ?? today(),
      });
      return out(asJson ? report : renderShadowNetwork(report));
    }
    if (sub === 'desk') {
      const leadsFile = opt(flags, 'leads');
      const shadowFile = opt(flags, 'shadow');
      const leads = leadsFile ? JSON.parse(readFileSync(leadsFile, 'utf8')) : [];
      const shadowObs = shadowFile ? extractFromCustomRecords(JSON.parse(readFileSync(shadowFile, 'utf8'))) : [];
      const dir = process.env.OUTBOUND_DATA_DIR ? dataDir() : null;
      const desk = buildMorningDesk({
        dir,
        leads: Array.isArray(leads) ? leads : [],
        shadowObservations: shadowObs,
        asOfDate: opt(flags, 'as-of') ?? today(),
        metro: opt(flags, 'metro') ?? null,
        sector: opt(flags, 'sector') ?? null,
        limit: opt(flags, 'limit') ? Number(opt(flags, 'limit')) : 20,
      });
      return out(asJson ? desk : renderMorningDesk(desk));
    }
    if (sub === 'validate-packet') {
      const file = need(flags, 'file');
      const packet = JSON.parse(readFileSync(file, 'utf8'));
      const res = validateHandoffPacket(packet);
      if (!res.ok) process.exitCode = 1;
      return out(asJson ? res : `${res.ok ? 'VALID' : 'INVALID'} Sourcing Handoff Packet.${res.errors.length ? `\nErrors:\n${res.errors.map((e) => `- ${e}`).join('\n')}` : ''}${res.warnings.length ? `\nWarnings:\n${res.warnings.map((w) => `- ${w}`).join('\n')}` : ''}`);
    }
    if (sub === 'sync') {
      const only = opt(flags, 'only');
      const report = await runSourcingSync({ dir: dataDir(), rules, only: only ? only.split(',').map((s) => s.trim()).filter(Boolean) : null, dryRun: !!flags['dry-run'] });
      if (report.counts.failed) process.exitCode = 1;
      return out(asJson ? report : renderSyncReport(report));
    }
    if (sub === 'tape') {
      const outDir = resolvePath(need(flags, 'out-dir'));
      if (insideRepo(outDir)) throw new Error('--out-dir must be outside the repository: a loan tape is prospect data.');
      const result = ingestLoanTapeCsv({
        csvText: readFileSync(need(flags, 'file'), 'utf8'),
        defaultMetro: opt(flags, 'metro') ?? null,
        defaultSector: opt(flags, 'sector') ?? null,
        defaultHolderKind: opt(flags, 'holder') ?? 'bank',
        sourceName: opt(flags, 'source') ?? 'bank_tape',
        asOfDate: opt(flags, 'as-of') ?? today(),
      });
      writeJson(join(outDir, 'leads.json'), result.leads);
      writeJson(join(outDir, 'packets.json'), result.packets);
      const summary = { totalRows: result.totalRows, parsedRows: result.parsedRows, skippedRows: result.skippedRows, warnings: result.warnings, leadsFile: join(outDir, 'leads.json'), packetsFile: join(outDir, 'packets.json') };
      return out(asJson ? summary : `Tape read: ${summary.parsedRows} of ${summary.totalRows} rows (${summary.skippedRows} skipped).\nLeads:   ${summary.leadsFile}   (outbound sourcing desk --leads ...)\nPackets: ${summary.packetsFile}${summary.warnings.length ? `\nWarnings:\n${summary.warnings.map((w) => `- ${w}`).join('\n')}` : ''}`);
    }
    throw new Error('Use outbound sourcing catalog|coverage|gaps|plan|audit|ownership|screen|desk|shadow|validate-packet|sync|tape. See: outbound help');
  }

  if (cmd === 'veteran') {   // 10-Year CRE Veteran Knowledge & Human-Sent LinkedIn Sourcing (docs/cre-veteran-playbook.md)
    const { knowledge, terminology, metros } = loadCreKnowledge();
    const asJson = !!flags.json;
    if (sub === 'seat') {
      const guide = getSeatGuide({ knowledge, seat: need(flags, 'seat') });
      return out(asJson ? guide : renderSeatGuide(guide));
    }
    if (sub === 'linkedin') {
      const draft = draftLinkedinOutreach({
        knowledge,
        terminology,
        metros,
        seat: need(flags, 'seat'),
        stage: opt(flags, 'stage') ?? 'connect',
        metro: opt(flags, 'metro') ?? 'Austin',
        sector: opt(flags, 'sector') ?? 'all',
        targetFirstName: opt(flags, 'name') ?? '[First Name]',
        specialty: opt(flags, 'specialty'),
      });
      if (draft.lint.verdict === 'BLOCK') process.exitCode = 1;
      return out(asJson ? draft : renderLinkedinDraft(draft));
    }
    if (sub === 'lint') {
      const res = lintVeteranVoice({
        text: need(flags, 'text'),
        seat: opt(flags, 'seat') ?? 'broker',
        stage: opt(flags, 'stage') ?? 'dm',
        knowledge,
        terminology,
      });
      if (res.verdict === 'BLOCK') process.exitCode = 1;
      return out(asJson ? res : renderVeteranLint(res));
    }
    if (sub === 'objection') {
      const list = getObjectionPlaybook({ knowledge, topic: opt(flags, 'topic') });
      return out(asJson ? list : renderObjections(list));
    }
    if (sub === 'profile') {
      const bp = getLinkedinProfileBlueprint({ knowledge, principalName: opt(flags, 'principal') ?? '[Principal Name]' });
      return out(asJson ? bp : renderProfileBlueprint(bp));
    }
    throw new Error('Use outbound veteran seat|linkedin|lint|objection|profile. See: outbound help');
  }

  if (cmd === 'analysis') {   // Track 2: Underwriting Analysis (docs/sourcing-and-analysis.md); strictly decoupled from sourcing & outreach
    const { playbooks, metros } = loadAnalysisPlaybooks();
    const asJson = !!flags.json;
    if (sub === 'playbooks') {
      const sec = opt(flags, 'sector');
      if (sec && !playbooks.sectorPlaybooks[sec]) throw new Error(`Unknown sector "${sec}". Use hospitality, multifamily, or retail.`);
      return out(asJson ? (sec ? { [sec]: playbooks.sectorPlaybooks[sec] } : playbooks.sectorPlaybooks) : renderAnalysisPlaybooks(playbooks, sec));
    }
    if (sub === 'agents') {
      const bp = getAgentBlueprint({ playbooks, sector: opt(flags, 'sector') });
      return out(asJson ? bp : renderAgentBlueprint(bp));
    }
    if (sub === 'evaluate') {
      const file = need(flags, 'file');
      const packet = JSON.parse(readFileSync(file, 'utf8'));
      const ev = evaluatePacket({ packet, playbooks, metros, asOfDate: opt(flags, 'as-of') ?? today() });
      if (!ev.ok) process.exitCode = 1;
      return out(asJson ? ev : renderAnalysisEvaluation(ev));
    }
    if (sub === 'memo') {
      const packet = JSON.parse(readFileSync(need(flags, 'file'), 'utf8'));
      const evaluation = evaluatePacket({ packet, playbooks, metros, asOfDate: opt(flags, 'as-of') ?? today() });
      const memo = generateDeterministicIcMemo({ evaluation, packet });
      if (!memo.ok) process.exitCode = 1;
      return out(asJson ? memo : memo.markdown ?? memo.reason ?? memo);
    }
    throw new Error('Use outbound analysis playbooks|agents|evaluate|memo. See: outbound help');
  }

  const dir = dataDir();
  const ctx = () => loadContext({ dir, config: rules.config });

  if (cmd === 'opportunities') {
    if(sub==='property-comp-pilot'){
      if(pos.length!==2||Object.keys(flags).some(k=>k!=='file'))throw new Error('Usage: outbound opportunities property-comp-pilot [--file FILE]');
      if(!Object.hasOwn(flags,'file'))return out(maricopaPropertyPilot({dir,rules}));
      const file=need(flags,'file');
      if(insideRepo(file)||insideRepo(file,dir))throw new Error('Property comp review must be outside the repository and OUTBOUND_DATA_DIR.');
      let review;
      try{
        const max=250000, st=lstatSync(file);
        if(!st.isFile()||st.size>max)throw new Error();
        const bytes=readFileSync(file);
        if(bytes.length>max)throw new Error();
        review=JSON.parse(bytes.toString('utf8'));
        if(review===null)throw new Error();
      }catch{throw new Error('A private regular JSON property comp review file no larger than 250 KB is required.');}
      return out(maricopaPropertyPilot({dir,rules,review}));
    }
    if(sub==='investment-start-recorded')return out(startRecordedInvestmentDeal({dir,id:need(flags,'id'),by:need(flags,'by'),rules}));
    if(sub==='investment'){
      const file=need(flags,'file');
      if(insideRepo(file)||insideRepo(file,dir))throw new Error('Scenario input must be outside the repository and OUTBOUND_DATA_DIR.');
      let request;
      try{const st=lstatSync(file);if(!st.isFile()||st.size>250000)throw new Error();request=JSON.parse(readFileSync(file,'utf8'));}
      catch{throw new Error('A private regular JSON scenario file no larger than 250 KB is required.');}
      return out(analyzeInvestmentBatch({dir,request,rules}));
    }
    if(sub==='identity-show')return out(readLoanIdentity({dir,loanRef:need(flags,'loan'),config:rules.config}));
    if(sub==='identity-review'){
      const file=need(flags,'file');
      if(insideRepo(file)||insideRepo(file,dir))throw new Error('Identity evidence input must be outside both the repository and OUTBOUND_DATA_DIR.');
      let input;
      try{const st=lstatSync(file);if(!st.isFile()||st.size>2*1024*1024)throw new Error();input=JSON.parse(readFileSync(file,'utf8'));}
      catch{throw new Error('Identity input must be a regular JSON file no larger than 2 MiB.');}
      return out(reviewLoanIdentity({dir,input,by:need(flags,'by'),config:rules.config}));
    }
    if(sub==='rollout-approve')return out(approveCountyRollout({dir,rules,county:need(flags,'county'),by:need(flags,'by'),proof:need(flags,'proof'),assessment:need(flags,'assessment')}));
    if (sub === 'rollout-report') return out(countyRolloutReport({dir,rules}));
    if (sub === 'import-pinal') return out(importPinal({dir,file:need(flags,'file'),manifest:need(flags,'manifest'),config:rules.config}));
    if (sub === 'import-pinal-debt') return out(importPinalRecordedDebt({dir,file:need(flags,'file'),manifest:need(flags,'manifest'),config:rules.config}));
    if (sub === 'pilot-report') return out(coveragePilotReport({dir}));
    if (sub === 'pilot-freeze'||sub==='pilot-week'||sub==='rollout-proof') {
      const file=need(flags,'file'),by=need(flags,'by');
      if(insideRepo(file)||insideRepo(file,dir))throw new Error('Pilot input must be outside both the repository and OUTBOUND_DATA_DIR.');
      let input;
      try {
        const st=lstatSync(file);
        if(!st.isFile()||st.size>16*1024*1024)throw new Error('file size/type');
        input=JSON.parse(readFileSync(file,'utf8'));
      } catch {throw new Error('Pilot input must be a regular JSON file no larger than 16 MiB.');}
      return out(sub==='rollout-proof'?recordRolloutProof({dir,input,by}):sub==='pilot-freeze'?freezeCoveragePilot({dir,manifest:input,by,rules}):recordCoverageWeek({dir,input,by}));
    }
    if (sub === 'import-maricopa-debt') return out(importRecordedDebt({ dir, file: need(flags, 'file'), manifest: need(flags, 'manifest'), config: rules.config }));
    if (sub === 'market-import') {
      const file=need(flags,'from-file');
      if(insideRepo(file)||insideRepo(file,dir))throw new Error('The benchmark input file must be outside both the repository and OUTBOUND_DATA_DIR.');
      let payload;
      try {
        const st=lstatSync(file);
        if(!st.isFile()||st.size>2*1024*1024)throw new Error('file size/type');
        payload=JSON.parse(readFileSync(file,'utf8'));
      }catch{throw new Error('The benchmark input must be a regular JSON file no larger than 2 MiB.');}
      return out(importMarketEvidence({dir,records:payload,by:need(flags,'by'),rules}));
    }
    if(sub==='preflight-maricopa-sales'||sub==='import-maricopa-sales')return out(importMaricopaSales({dir,file:need(flags,'file'),manifest:need(flags,'manifest'),config:rules.config,commit:sub==='import-maricopa-sales'}));
    if(sub==='sales-evidence')return out(readMaricopaSales(dir,{config:rules.config}));
    if (sub === 'normalize-maricopa-raw')return out(normalizeMaricopaRaw({dir,file:need(flags,'file'),manifest:need(flags,'manifest'),out:need(flags,'out'),config:rules.config}));
    if (sub === 'import-maricopa') return out(importMaricopa({ dir, file: need(flags, 'file'), manifest: need(flags, 'manifest'), config: rules.config }));
    if (sub === 'collateral') {
      const row=readOpportunities(dir,{rules}).rows.find((r)=>r.id===need(flags,'id'));
      if (!row) throw new Error('No matching research lead.');
      return out(await collateralReview({row,load:async(paths)=>snapshotFromDir(dir,paths),rules}));
    }
    if (sub === 'recorded-qualification') return out(readRecordedQualification({dir,id:flags.id??null,rules}));
    if (sub === 'qualification') return out(readQualification({dir,id:need(flags,'id'),rules}));
    if (sub === 'qualify' || sub === 'recorded-qualify') {
      const file=need(flags,'file');
      if(insideRepo(file)||insideRepo(file,dir))throw new Error('Review input must be outside both the repository and OUTBOUND_DATA_DIR.');
      let input;
      try {
        const st=lstatSync(file);
        if(!st.isFile()||st.size>1024*1024)throw new Error('file size/type');
        input=JSON.parse(readFileSync(file,'utf8'));
      } catch { throw new Error('An approved private regular JSON review file no larger than 1 MiB is required.'); }
      const result=(sub==='recorded-qualify'?reviewRecordedOpportunity:reviewOpportunity)({dir,id:need(flags,'id'),by:need(flags,'by'),input,rules,expectedToken:input?.reviewToken??null});
      return out({status:result.status,unresolvedCount:result.reasons.length,reasons:result.reasons});
    }
    if (sub !== 'list') throw new Error('Usage: outbound opportunities list | collateral | qualification | qualify | recorded-qualification | recorded-qualify | market-import | property-comp-pilot | preflight-maricopa-sales | import-maricopa-sales | sales-evidence | normalize-maricopa-raw | import-maricopa | import-maricopa-debt | pilot-freeze | pilot-week | pilot-report | import-pinal | import-pinal-debt | rollout-report | identity-review | identity-show');
    return out(readOpportunities(dir, { rules }));
  }

  if (cmd === 'init') {
    if (!exists(join(dir, 'senders.json'))) writeJson(join(dir, 'senders.json'), { _note: 'Fill every field. A sender with a [CONFIRM] placeholder blocks all sending.', senders: [{ id: 'principal-1', name: '[CONFIRM: name]', title: '[CONFIRM: title]', phone: '[CONFIRM: phone]', address: '[CONFIRM: street address]', mailbox: '[CONFIRM: mailbox]' }] });
    if (!exists(join(dir, 'suppression.json'))) writeJson(join(dir, 'suppression.json'), { entries: [] });
    if (!exists(join(dir, 'accounts', 'example-bank.json'))) writeJson(join(dir, 'accounts', 'example-bank.json'), { id: 'example-bank', name: 'Example Community Bank', aliases: [], type: 'bank', sectors: ['hospitality'], tier: 'A', person: { name: 'Jordan Sample', title: 'Chief Credit Officer', email: '', phone: '', phoneType: '', timezone: 'America/Chicago', mailingAddress: '' }, contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [], verification: null }, domains: [], notes: 'INVENTED EXAMPLE. Replace with a real account chosen by a principal. Set each contact detail with its source: outbound account set-person, set-email, add-domain, verify-email.', knownFacts: [] });
    return out(`Data folder ready: ${dir}\nNext: fill senders.json, add accounts/<id>.json for the accounts a principal chose, then: outbound status`);
  }

  if (cmd === 'status') {   // readiness is src/senders.mjs's rule, the same one the web app's Senders page shows
    const c = ctx();
    const accts = listFiles(join(dir, 'accounts'), '.json').map((f) => f.replace(/\.json$/, ''));
    const ready = sendingReadiness({ senders: c.senders, config: rules.config, kill: c.kill });
    return out({ dataDir: dir, killSwitch: ready.killSwitch, senders: c.senders.length, sendersIncomplete: ready.incomplete, accounts: accts.length,
      researched: accts.filter((a) => exists(join(dir, 'research', `${a}.json`))), touchesLogged: c.touches.filter((t) => t.type === 'touch').length, suppressionEntries: c.suppression.length,
      readyToSend: ready.ready, ...(ready.ready ? {} : { notReadyBecause: ready.reasons }) });
  }

  if (cmd === 'senders') {   // src/senders.mjs: the same rule as the web app's Senders page. Audit lines carry the sender's id only
    if (sub === 'list') {
      const list = readSenders(dir);
      const ready = sendingReadiness({ senders: list, config: rules.config, kill: ctx().kill });
      return out([
        ...(list.length ? list.map((s) => { const v = validateSender(s, { config: rules.config }); return `${String(s.id).padEnd(16)} ${String(s.name ?? '').padEnd(24)} ${v.ok ? 'complete' : `INCOMPLETE: ${v.errors.map((e) => e.message).join(' ')}`}`; }) : ['No sender yet. Add one: outbound senders set --id ID --name N --title T --phone P --address A --mailbox M --by NAME']),
        '', `Ready to send: ${ready.ready ? 'yes' : 'no'}`, ...ready.reasons.map((r) => `- ${r}`),
      ].join('\n'));
    }
    if (sub === 'set') {
      const r = setSender({ dir, sender: { id: need(flags, 'id'), ...Object.fromEntries(['name', 'title', 'phone', 'address', 'mailbox'].filter((k) => opt(flags, k) !== undefined).map((k) => [k, opt(flags, k)])) }, by: need(flags, 'by'), config: rules.config });
      return out(`${r.created ? 'Added' : 'Updated'} sender ${r.sender.id}${r.changed.length ? ` (${r.changed.join(', ')})` : ''}. Check readiness: outbound senders list`);
    }
    if (sub === 'remove') { const r = removeSender({ dir, id: need(flags, 'id'), by: need(flags, 'by') }); return out(`Removed sender ${r.id}.`); }
  }

  if (cmd === 'research' && (sub === 'run' || sub === 'show')) {
    const id = need(flags, 'account');
    if (sub === 'show') { const p = join(dir, 'briefs', `${id}.md`); return out(readText(p) ?? `No brief yet for ${id}.`); }
    const account = loadAccount(dir, id);
    if (!flags['dry-run']) { const g = researchGate({ dir, account, config: rules.config }); if (!g.allowed) throw new Error(g.reason); }
    const client = flags['dry-run'] ? null : await makeClient({ timeout: rules.models.research.timeoutMs });
    const r = await runBriefer({ client, dir, account, models: rules.models, playbooks: rules.playbooks, events: loadEvents(), dryRun: !!flags['dry-run'], retrieval: flags.retrieval });   // events.json: the forum event list (E22-S2)
    if (r.dryRun) return out(`--- SYSTEM ---\n${r.system}\n\n--- USER ---\n${r.user}\n\n--- TOOLS ---\n${r.retrieval === 'perplexity' ? `web_search through the Perplexity Search API (max ${r.cfg.perplexity?.maxRequests} requests, 1 to 5 queries each; no fetch tool)` : `web_search (max ${r.cfg.maxSearches}), web_fetch (max ${r.cfg.maxFetches})`}, model ${r.cfg.model}, effort ${r.cfg.effort}`);
    return out(r);
  }

  if (cmd === 'account' && sub === 'set-person') {   // a principal picks the person, usually from an institution brief's candidates
    const a = setPerson({ dir, id: need(flags, 'account'), name: need(flags, 'name'), title: flags.title, by: need(flags, 'by'), source: sourceFrom(flags) });
    return out(`Person set for ${a.name}: ${a.person.name} (source: ${sourceLabel(a.contact.provenance.find((p) => p.field === 'name'))}). Their role is unconfirmed. Read the sources in the brief, or run the briefer again for person research, then: outbound account confirm-role --account ${a.id} --by NAME`);
  }

  // Contact details (PRD E7-S3): each with its source; an address verified by checks and a principal's word; a deletion request.
  if (cmd === 'account' && sub === 'contact') {
    const a = loadAccount(dir, need(flags, 'account'));
    const st = contactStatus(a, { config: rules.config });
    const label = { name: 'Name', title: 'Title', email: 'Email', phone: 'Phone', mailingAddress: 'Mailing address' };
    const state = { none: 'none', unverified: 'UNVERIFIED', verified: 'VERIFIED', expired: 'EXPIRED: verify it again', other_address: 'UNVERIFIED: the verification on record is for another address', unsourced: 'UNSOURCED: verified, but the address has no source of its own, so the guard refuses it' }[st.email.state];
    const v = st.email.verification;
    return out([
      `${a.name} (${a.id}). Role: ${st.role.confirmed ? `confirmed by ${st.role.by}` : 'unconfirmed'}.`,
      ...FIELDS.map((f) => `  ${label[f].padEnd(16)} ${String(a.person?.[f] || '-').padEnd(32)} ${a.person?.[f] ? sourceLabel(st.fields[f]) : ''}`),
      `  Address state:   ${state}${st.email.state === 'verified' ? ` (${v.method}, by ${v.by} on ${v.verifiedOn}; verify again by ${st.email.reverifyBy})` : st.email.reason && st.email.state !== 'none' ? `. ${st.email.reason}` : ''}`,
      `Domains: ${st.domains.length ? st.domains.map((d) => `${d.domain} (${sourceLabel(d)})`).join('; ') : 'none confirmed yet (outbound account add-domain)'}`,
      ...(st.unsourced.length ? [`No source recorded for: ${st.unsourced.join(', ')}. Set each again with its source.`] : []),
      ...(st.forgotten.length ? [`A person was removed from this account on a deletion request: ${st.forgotten.map((x) => `${String(x.at).slice(0, 10)} by ${x.by}`).join('; ')}.`] : []),
    ].join('\n'));
  }
  if (cmd === 'account' && sub === 'set-email') {
    const a = setEmail({ dir, id: need(flags, 'account'), email: need(flags, 'email'), by: need(flags, 'by'), source: sourceFrom(flags), config: rules.config });
    return out(`Address set for ${a.person.name} at ${a.name}. It is UNVERIFIED until a principal verifies it: outbound account verify-email --account ${a.id} --by NAME --method ${Object.keys(ATTEST_METHODS).join('|')}`);
  }
  if (cmd === 'account' && sub === 'set-phone') {
    const a = setPhone({ dir, id: need(flags, 'account'), phone: need(flags, 'phone'), phoneType: opt(flags, 'type'), timezone: opt(flags, 'timezone'), by: need(flags, 'by'), source: sourceFrom(flags) });
    return out(`Phone set for ${a.person.name} at ${a.name} (${a.person.phoneType}${a.person.timezone ? `, ${a.person.timezone}` : ''}).${a.person.phoneType === 'landline' ? '' : ' Only business landlines are called.'}`);
  }
  if (cmd === 'account' && sub === 'set-address') {
    const a = setAddress({ dir, id: need(flags, 'account'), address: need(flags, 'address'), by: need(flags, 'by'), source: sourceFrom(flags) });
    return out(`Mailing address set for ${a.person.name} at ${a.name}.`);
  }
  if (cmd === 'account' && sub === 'add-domain') {
    const r = addDomain({ dir, id: need(flags, 'account'), domain: need(flags, 'domain'), by: need(flags, 'by'), source: sourceFrom(flags), config: rules.config });
    return out(`Domain confirmed for ${r.account.name}: ${r.account.domains.at(-1).domain}.${r.sharedWith.length ? `\nSHARED: ${r.sharedWith.join(', ')} already hold this domain. A reply from it cannot say which institution it came from; a principal reviews it (PRD E9-S3).` : ''}`);
  }
  if (cmd === 'account' && sub === 'verify-email') {
    const r = await verifyEmail({ dir, id: need(flags, 'account'), by: need(flags, 'by'), method: opt(flags, 'method'), url: opt(flags, 'url'), vendor: opt(flags, 'vendor'), seen: opt(flags, 'seen'), config: rules.config });
    const lines = r.checks.map((c) => `${c.ok ? (c.skipped ? 'SKIP' : 'PASS') : 'FAIL'}  ${c.id}: ${c.message}`).join('\n');
    if (!r.ok) { process.exitCode = 1; return out(`NOT VERIFIED. The address stays unverified, and the guard refuses any email to it.\n${lines}`); }
    return out(`VERIFIED for ${r.account.person.name} at ${r.account.name}, by ${r.account.contact.verification.by} (${r.account.contact.verification.method}). It lasts ${rules.config.contacts?.reverifyDays} days.\n${lines}`);
  }
  if (cmd === 'account' && sub === 'forget-person') {   // a deletion request (PRD E7-S3); the output names no one
    const r = await forgetInFolder({ dir, id: need(flags, 'account'), by: need(flags, 'by'), reason: need(flags, 'reason'), confirm: opt(flags, 'confirm'), name: opt(flags, 'name'), email: opt(flags, 'email'), rules });
    return out(`Removed from account ${r.accountId} and every record that held them. A hashed suppression entry keeps them from being contacted or named again.\nFiles or lines changed, by store: ${Object.entries(r.counts).map(([k, n]) => `${k} ${n}`).join(', ')}.${r.peopleReview?.length ? `\nLook at the people directory of ${r.peopleReview.join(', ')}: a record there has the same name and may be the same person. Nothing was removed there (\`outbound people reject\` removes one).` : ''}${r.peopleDamaged?.length ? `\nA directory file could not be read and was replaced by an empty one: ${r.peopleDamaged.join(', ')}. Build it again.` : ''}\nCopies outside the data folder (a vendor export you saved, your mailbox, notes on paper) are yours to remove.${r.contactbookRemoved ? `\nContact books, items removed by account: ${Object.entries(r.contactbookRemoved).map(([id, n]) => `${id} ${n.byStamp} by their stamp and ${n.named} because they named them`).join('; ')}.` : ""}${r.contactbookDamaged?.length ? `\nA contact book that could not be read was replaced by an empty one (account ${r.contactbookDamaged.join(", ")}). Whatever it held is gone.` : ""}${r.contactbookSkipped?.length ? `\nA contact book could not be read or changed and was left as it is (account ${r.contactbookSkipped.join(", ")}). Open it and remove the person by hand.` : ""}${r.contactbookReview?.length ? `\nLook at the contact book of ${r.contactbookReview.join(", ")}: it is at another institution and holds entries with a matching name, which may be the same person. Nothing in it was changed. If it is them, run this deletion again from that account (outbound contactbook show --account ID).` : ""}`);
  }

  if (cmd === 'account' && sub === 'confirm-order') {   // next-five D-E3: once per order in force, before any touch is approved
    const r = confirmOrder({ dir, id: need(flags, 'account'), order: need(flags, 'order'), by: need(flags, 'by') });
    return out(r.already ? `${r.order.id} was already confirmed for ${r.account.name}. Nothing changed.` : `Confirmed: ${need(flags, 'by')} has seen ${r.order.type} from the ${r.order.regulator}, ${r.order.date} [${r.order.id}], against ${r.account.name}. Touches to it can now be approved. Never mention the order in a message.`);
  }

  if (cmd === 'account' && sub === 'confirm-role') {
    const by = need(flags, 'by');
    const a = confirmRole({ dir, id: need(flags, 'account'), by });
    return out(`Role confirmed for ${a.person?.name} at ${a.name} by ${by}.`);
  }

  if (cmd === 'draft') {
    const id = need(flags, 'account'); const channel = need(flags, 'channel');
    const account = loadAccount(dir, id);
    const c = ctx();
    const sentCount = c.touches.filter((t) => t.accountId === id && t.type === 'touch').length;
    const step = Number(flags.step ?? sentCount + 1);
    if (sub === 'show') { const p = join(dir, 'drafts', id, `${step}-${channel}.md`); return out(readText(p) ?? 'No such draft.'); }
    if (sub === 'approve') { const r = approveDraft({ dir, account, channel, step, by: need(flags, 'by'), ctx: c, rules }); return out(r.ok ? `Approved. A person may now send it.\n\n${r.text}` : { refused: r.errors }); }
    if (sub === 'run') {
      const client = flags['dry-run'] ? null : await makeClient();
      const r = await runDrafter({ client, dir, account, channel, step, senderId: flags.sender ?? c.senders[0]?.id, date: flags.date ?? today(), ctx: c, rules, ackRisk: !!flags['ack-risk'], dryRun: !!flags['dry-run'] });
      if (r.dryRun) return out(`--- SYSTEM ---\n${r.system}\n\n--- USER ---\n${r.user}\n(cleared facts available: ${r.facts})`);
      return out(r);
    }
  }

  if (cmd === 'mailbox') {   // PRD E9: Gmail drafts, noticed sends, replies. Principal's own mailbox; drafts only
    if (sub === 'review') return out(readReview(dir));
    const c = ctx();
    const gmail = gmailClient();
    if (sub === 'draft') return out(await createGmailDraft({ dir, account: loadAccount(dir, need(flags, 'account')), step: Number(need(flags, 'step')), ctx: c, client: gmail, by: need(flags, 'by') }));
    if (sub === 'sync') {
      const accts = listFiles(join(dir, 'accounts'), '.json').map((f) => readJson(join(dir, 'accounts', f)));
      const sends = await syncSends({ dir, accounts: accts, ctx: c, client: gmail, rules });
      const modelClient = flags.sort ? await makeClient() : null;
      const inbox = await syncInbox({ dir, accounts: accts, ctx: c, client: gmail, config: rules.config, models: rules.models, modelClient, windowDays: Number(flags.days ?? 14) });
      return out({ sends, inbox });
    }
    throw new Error('Usage: outbound mailbox draft|sync|review (outbound help)');
  }
  if (cmd === 'guard') {
    const c = ctx();
    if (sub === 'due') {
      const accts = listFiles(join(dir, 'accounts'), '.json').map((f) => readJson(join(dir, 'accounts', f)));
      return out(dueList(accts, c, { date: flags.date ?? today(), sender: flags.sender ?? c.senders[0]?.id }));
    }
    if (sub === 'event') { return out(recordEvent(dir, { accountId: need(flags, 'account'), institution: loadAccount(dir, flags.account).name, type: need(flags, 'type'), date: flags.date, note: flags.note === true ? undefined : flags.note, person: loadAccount(dir, flags.account).person, by: opt(flags, 'by') }, c)); }
    const account = loadAccount(dir, need(flags, 'account'));
    const sentCount = c.touches.filter((t) => t.accountId === account.id && t.type === 'touch').length;
    const t = touchFromAccount(account, { channel: need(flags, 'channel'), step: Number(flags.step ?? sentCount + 1), date: flags.date ?? today(), sender: flags.sender ?? c.senders[0]?.id });
    if (sub === 'check') return out(checkTouch(t, c));
    if (sub === 'record') {   // the send already happened, so it is always logged; a rule it broke is shown, not used to drop the record
      const r = recordObservedSend(dir, t, c, { by: opt(flags, 'by') });
      return out(r.violations.length ? `RECORDED, but this send broke ${r.violations.length} rule(s). Review before the next touch:\n${r.violations.map((e) => `- ${e.code}: ${e.message}`).join('\n')}` : r.rec);
    }
  }

  if (cmd === 'sources') {
    if (sub === 'run' && pos[2] === 'filings') {   // the SEC filings listener (PRD E13-S1)
      const r = await runFilings({ dir, sec: rules.config.sec, rules: loadFilingRules(), since: flags.since });
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(r);
    }
    if (sub === 'run' && pos[2] === 'occorders') {   // OCC orders (PRD next-five E18-S2, source 4)
      const r = await runOccOrders({ dir, enforcement: rules.config.enforcement });
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(r);
    }
    if (sub === 'run' && pos[2] === 'mergerapps') {   // merger applications (PRD next-five E18-S3)
      const r = await runMergerApps({ dir, mergers: rules.config.mergers });
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(r);
    }
    if (sub === 'run' && pos[2] === 'fdicorders') {   // FDIC orders (PRD next-five E18-S2), on a principal's machine with Playwright
      const r = await runFdicOrders({ dir, enforcement: rules.config.enforcement, since: opt(flags, 'since') ?? null, debugCapture: opt(flags, 'debug-capture') ?? null });
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(r);
    }
    if (sub === 'run' && pos[2] === 'enforcement') {   // enforcement orders (PRD next-five E18-S2)
      const r = await runEnforcement({ dir, enforcement: rules.config.enforcement });
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(r);
    }
    if (sub === 'run' && pos[2] === 'area') {   // The Census area tables (docs/area.md): pulled once for everyone, never for a deal. The key is CENSUS_API_KEY in the environment only.
      if (flags.force !== undefined && flags.force !== true) { process.exitCode = 1; return out('Failed: --force takes no value.'); }
      const areaRules = loadAreaRules();
      if (flags.spike) {   // shapes only (header names, row counts, flag letters, jam counts); nothing is written
        let key;
        try { key = censusKey(); } catch (e) { process.exitCode = 1; return out(`Failed: ${e.reason}. ${e.message}`); }
        return out(JSON.stringify(await spikeArea({ rules: areaRules, metros: rules.metros?.metros, key }), null, 2));
      }
      const r = await runArea({ dir, rules: areaRules, metros: rules.metros?.metros, force: flags.force === true });
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(JSON.stringify(r, null, 2));
    }
    if (sub === 'run' && pos[2] === 'denver') {   // Denver's parcel and commercial construction permit tables (docs/denver.md). The network pull and --spike ship OFF: they refuse, before any request, until config.json place.denver records a principal's decision. --from-file imports an owner-run download and is not gated.
      for (const f of ['force', 'spike']) if (flags[f] !== undefined && flags[f] !== true) { process.exitCode = 1; return out(`Failed: --${f} takes no value.`); }
      if (flags['from-file'] !== undefined && (flags['from-file'] === true || !String(flags['from-file']).trim())) { process.exitCode = 1; return out('Failed: --from-file needs the folder the download is in.'); }
      let denverRules;
      try { denverRules = loadDenverRules(); } catch { process.exitCode = 1; return out('Failed: the Denver rules (denver.json) could not be read.'); }
      if (flags['from-file']) {
        const r = runImport({ dir, fromDir: String(flags['from-file']), rules: denverRules });
        if (r.outcome === 'failed') process.exitCode = 1;
        return out(JSON.stringify(r, null, 2));
      }
      if (flags.spike) {
        try { return out(JSON.stringify(await spikeDenver({ rules: denverRules, config: rules.config }), null, 2)); } catch (e) { process.exitCode = 1; return out(`Failed: ${e.message}`); }
      }
      const r = await runDenver({ dir, rules: denverRules, config: rules.config, force: flags.force === true });
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(JSON.stringify(r, null, 2));
    }
    if (sub === 'run' && pos[2] === 'austin') {   // The City of Austin's issued construction permits (docs/austin.md). The network pull and --spike ship OFF: they refuse, before any request, until config.json place.austin records a principal's decision. --from-file imports an owner-run download and is not gated.
      for (const f of ['force', 'spike']) if (flags[f] !== undefined && flags[f] !== true) { process.exitCode = 1; return out(`Failed: --${f} takes no value.`); }
      if (flags['from-file'] !== undefined && (flags['from-file'] === true || !String(flags['from-file']).trim())) { process.exitCode = 1; return out('Failed: --from-file needs the folder the download is in.'); }
      let austinRules;
      try { austinRules = loadAustinRules(); } catch { process.exitCode = 1; return out('Failed: the Austin rules (austin.json) could not be read.'); }
      if (flags['from-file']) {
        const r = runAustinImport({ dir, fromDir: String(flags['from-file']), rules: austinRules });
        if (r.outcome === 'failed') process.exitCode = 1;
        return out(JSON.stringify(r, null, 2));
      }
      if (flags.spike) {
        try { const r = await spikeAustin({ rules: austinRules, config: rules.config }); if (r.outcome === 'failed') process.exitCode = 1; return out(JSON.stringify(r, null, 2)); } catch (e) { process.exitCode = 1; return out(`Failed: ${e.message}`); }
      }
      const r = await runAustin({ dir, rules: austinRules, config: rules.config, force: flags.force === true });
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(JSON.stringify(r, null, 2));
    }
    if (sub === 'run' && pos[2] === 'sba504') {   // SBA 504 first mortgages (docs/sba-504.md): reads the catalogue, and does nothing more when its as-of date is the stored one, unless --force
      const r = await runSba504({ dir, sba504: rules.config.sba504, buybox: rules.buybox, metros: rules.metros, force: !!flags.force, cacheDir: join(dir, 'cache', 'sba504') });
      if (r.outcome === 'failed') process.exitCode = 1;
      const what = r.action === 'unchanged' ? `Nothing to do: the SBA's catalogue shows the file as of ${r.asOf}, the one already stored. Nothing was downloaded. (--force downloads and rebuilds anyway.)`
        : r.action === 'pulled' ? `${r.forced ? 'Pulled (forced)' : 'Pulled a new file'}: the file as of ${r.asOf}, ${r.rows} row(s) read, ${r.stages.size} active project(s) in the buy box (${r.stages.status} of any size). ${r.baseline ? `First read: ${r.added} loan(s) stored as the starting list.` : `${r.added} new, ${r.changed} changed (${r.statusChanged} by status), ${r.unlisted} no longer listed.`}${r.index ? ` Lenders: ${r.index.matched} project(s) matched to ${r.index.banks} bank(s), ${r.index.ambiguous} ambiguous, ${r.index.unmatched} unmatched; ${r.index.lendersMatched} lender name(s) matched, ${r.index.lendersAmbiguous} ambiguous, ${r.index.lendersUnmatched} unmatched.` : ''}`
        : `Failed: ${(r.errors ?? []).join(' ')}`;
      return out(`${what}

${JSON.stringify({ ...r, index: undefined }, null, 2)}`);
    }
    if (sub === 'run') {
      if (!['fdic', 'edgar', 'fdicsales'].includes(pos[2])) throw new Error('Usage: outbound sources run fdic [--include-hq] | outbound sources run edgar | outbound sources run fdicsales | outbound sources run enforcement | outbound sources run fdicorders | outbound sources run mergerapps | outbound sources run occorders | outbound sources run filings [--since YYYY-MM-DD]');
      const r = pos[2] === 'fdic' ? await runFdic({ dir, metros: rules.metros, includeHq: !!flags['include-hq'] })
        : pos[2] === 'fdicsales' ? await runFdicSales({ dir, fdic: rules.config.fdic, personalDomains: rules.config.personalDomains })
        : await runEdgar({ dir, metros: rules.metros, buybox: rules.buybox, scoring: rules.scoring, sec: rules.config.sec });
      // The CMBS and FDIC loan-sale runs end by rebuilding the sale ledger (PRD E16), so a liquidation reported this month is kept.
      if (pos[2] !== 'fdic' && r.outcome !== 'failed') r.ledger = buildLedger({ dir, config: rules.config });
      if (r.ledger && r.ledger.outcome !== 'failed') r.intermediaries = writeRegistry({ dir, config: rules.config });   // next-five E19-S1
      if (pos[2] === 'edgar' && r.outcome !== 'failed') r.cmbsLinks = buildCmbsLinks({ dir });   // county filings on CMBS loans (docs/county-loans.md 9)
      if (r.outcome === 'failed' || r.ledger?.outcome === 'failed') process.exitCode = 1;
      return out(r);
    }
    if (sub === 'verify') { if (!(await runVerify(dir, pos[2], rules, flags))) process.exitCode = 1; return; }
    if (sub === 'status') {
      const last = {};
      for (const r of readJsonl(join(dir, 'sources', 'runs.jsonl'))) last[r.source] = r;
      return out({ lastRuns: last, fdic: readJson(join(dir, 'sources', 'fdic', 'state.json'), null) });
    }
  }

  if (cmd === 'sales') {   // the who-sells-to-whom ledger (PRD E16); built from stored data only, so nothing here fetches
    if (sub === 'build') { const r = buildLedger({ dir, config: rules.config }); if (r.outcome === 'failed') process.exitCode = 1; else r.intermediaries = writeRegistry({ dir, config: rules.config }); return out(r); }
    if (sub === 'verify') { if (!(await runVerify(dir, 'sales', rules, flags))) process.exitCode = 1; return; }
    const ledger = readLedger(dir);
    const label = new Map(rules.metros.metros.map((m) => [m.cbsa, m.label]));
    const where = (a) => (a?.metros?.length ? a.metros : a?.metro ? [a.metro] : []).map((c) => label.get(c) ?? c).join(', ') || a?.county || '';
    const party = (p) => (p ? `${p.name}${p.key ? ` (${p.key})` : ''}` : '');
    const money = (v) => (v === null || v === undefined ? '–' : `$${Math.round(v).toLocaleString('en-US')}`);
    const pctOf = (r) => (r?.value === null || r?.value === undefined ? `– (${r?.reason ?? 'n/a'})` : `${(r.value * 100).toFixed(1)}% (approximate)`);
    if (!ledger.builtAt) return out('No ledger yet. Run: outbound sales build');
    const head = `Ledger built ${ledger.builtAt} (run ${ledger.runId}). Context for a principal only: never in a message.`;
    if (sub === 'list') {
      const rows = listSales(ledger, { seller: flags.seller === true ? undefined : flags.seller, kind: flags.kind === true ? undefined : flags.kind });
      return out(`${head} ${rows.length} event(s).\n\n${rows.map((e) => `${e.date}  ${e.kind.padEnd(22)} ${e.id}\n    seller: ${party(e.seller)}${e.seller.via ? `, through ${party(e.seller.via)}` : ''}\n    buyer:  ${party(e.buyer)}\n    asset:  ${e.asset.kind}${e.asset.propertyType ? `, ${e.asset.propertyType}` : ''}${where(e.asset) ? `, ${where(e.asset)}` : ''}, balance ${money(e.asset.balance)}${e.priceEvidence ? `\n    implied recovery: ${pctOf(e.priceEvidence.impliedRecovery)}` : ''}${e.note ? `\n    note: ${e.note}` : ''}\n    source: ${e.sources.map((s) => s.link ?? `${s.source} ${s.ids.join(' ')}`).join(' · ')}`).join('\n\n')}`);
    }
    if (sub === 'sellers') {
      const g = groupBySeller(ledger);
      return out(`${head}\nWho has sold before: ${g.length} seller(s).\n\n${g.map((s) => `${s.latest}  ${party(s)} [${s.kind}]: ${s.total} event(s): ${Object.entries(s.counts).map(([k, n]) => `${k} ${n}`).join(', ')}`).join('\n')}`);
    }
    if (sub === 'buyers') {
      const g = groupBuyers(ledger);
      const kv = (o) => Object.entries(o).map(([k, n]) => `${label.get(k) ?? k} ${n}`).join(', ');
      return out(`${head}\nKnown buyers: ${g.length}. Every other event's buyer is unknown.\n\n${g.map((b) => `${party(b)} [${b.kind}]: ${b.total} event(s), latest ${b.latest}\n    by kind: ${kv(b.byKind)}\n    by property type: ${kv(b.byPropertyType)}\n    by metro: ${kv(b.byMetro)}\n    by quarter: ${kv(b.byPeriod)}`).join('\n')}`);
    }
    if (sub === 'pricing') {
      const pr = pricing(ledger);
      return out(`${head}\n${pr.label}\n\n${pr.groups.map((g) => `${g.propertyType} · ${label.get(g.metro) ?? g.metro ?? 'metro not stated'}: ${g.events} liquidation(s), ${g.withRecovery} with balance and loss; implied recovery ${pctOf(g.impliedRecovery)}${g.withRecovery > 1 ? `, range ${(g.min * 100).toFixed(1)}–${(g.max * 100).toFixed(1)}%` : ''}`).join('\n')}${pr.rows.length ? `\n\n${pr.rows.map((r) => `${r.date}  ${r.kind.padEnd(20)} ${r.propertyType} · ${label.get(r.metro) ?? r.metro ?? ''}  balance ${money(r.balance)}  loss ${money(r.loss)}  ${pctOf(r.impliedRecovery)}  (${r.seller ?? ''}; ${r.id})`).join('\n')}` : '\nNo CMBS liquidation recorded yet.'}`);
    }
  }

  if (cmd === 'market') {   // next-five E20: aggregates only; publishing waits for counsel (Q25)
    const M = await import('./src/market.mjs');
    if (sub === 'pack') { const r = M.writePack({ dir, quarter: need(flags, 'quarter'), metros: rules.metros, buybox: rules.buybox, config: rules.config }); return out(`Market pack for ${r.pack.quarter}: ${r.counts.fdicSuppressed} of ${r.counts.fdicCells} bank figures suppressed by the disclosure guard.\nWritten: ${r.paths.md}`); }
    if (sub === 'show') { const p = flags.quarter ? readJson(M.marketPaths(dir).pack(flags.quarter, 'json'), null) : M.latestPack(dir); if (!p) throw new Error('No market pack yet. Run: outbound market pack --quarter YYYY-MM-DD'); return out(M.renderPack(p)); }
    if (sub === 'listings-import') {
      const file = need(flags, 'from-file');
      if (insideRepo(file) || insideRepo(file, dir)) throw new Error('The listings file must be outside both the repository and OUTBOUND_DATA_DIR.');
      const st = lstatSync(file);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) throw new Error('The listings input must be a regular file no larger than 2 MiB.');
      const defaults = Object.fromEntries([['sector', 'sector'], ['metro', 'metro'], ['submarket', 'submarket'], ['source', 'source'], ['seenOn', 'seen-on']].map(([k, f]) => [k, opt(flags, f)]).filter(([, v]) => v !== undefined));
      const text = readFileSync(file, 'utf8');
      const parsed = /\.csv$/i.test(file) ? null : JSON.parse(text);
      if (parsed !== null && !Array.isArray(parsed)) throw new Error('A JSON listings file must be an array of listings.');
      const rows = parsed === null ? parseListingsCsv(text, defaults) : parsed.map((r) => ({ ...defaults, ...r }));
      return out(importListingComps({ dir, records: rows.map((r) => ({ seenOn: today(), ...r })), by: need(flags, 'by'), metros: rules.metros.metros }));
    }
    if (sub === 'brief') {
      const brief = buildSubmarketBrief({ dir, sector: need(flags, 'sector'), metro: need(flags, 'metro'), submarket: opt(flags, 'submarket') ?? null, asOfDate: opt(flags, 'as-of') ?? today(), metros: rules.metros.metros });
      return out(flags.json ? brief : renderSubmarketBrief(brief));
    }
    throw new Error('Usage: outbound market pack --quarter YYYY-MM-DD | show [--quarter YYYY-MM-DD] | listings-import --from-file PATH --by NAME | brief --sector S --metro M [--submarket X]');
  }

  if (cmd === 'engage') {   // docs/engagement-pipeline.md: one lead from signal to a draft a principal approves. Template text, no model, nothing sends.
    const { knowledge } = loadCreKnowledge();
    const readLead = (file) => {
      if (insideRepo(file)) throw new Error('The lead file must be outside the repository: it is prospect data.');
      const lead = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(lead) ? lead[0] : lead;
    };
    if (sub === 'plan') {
      const plan = planEngagement({ lead: readLead(need(flags, 'lead-file')), submarket: opt(flags, 'submarket') ?? null, seat: opt(flags, 'seat') ?? null, dir, asOfDate: opt(flags, 'as-of') ?? today(), rules, knowledge });
      return out(flags.json ? plan : renderEngagementPlan(plan));
    }
    if (sub === 'draft') {
      const c = ctx();
      const r = writeEngagementDraft({
        dir, account: loadAccount(dir, need(flags, 'account')), lead: opt(flags, 'lead-file') ? readLead(opt(flags, 'lead-file')) : null,
        sector: opt(flags, 'sector') ?? null, metro: opt(flags, 'metro') ?? null, submarket: opt(flags, 'submarket') ?? null, seat: opt(flags, 'seat') ?? null,
        senderId: opt(flags, 'sender') ?? c.senders[0]?.id, date: opt(flags, 'date') ?? today(), ctx: c, rules, knowledge, methods: loadMethods(), ackRisk: !!flags['ack-risk'],
      });
      if (!r.ok || r.status === 'blocked') process.exitCode = 1;
      return out(r);
    }
    throw new Error('Usage: outbound engage plan --lead-file PATH | outbound engage draft --account ID [--lead-file PATH]');
  }

  if (cmd === 'intermediaries') {   // next-five E19: firms that act for sellers. For the principals; never in a message
    const I = await import('./src/intermediaries.mjs');
    const ic = rules.config.intermediaries ?? {};
    const today = new Date().toISOString().slice(0, 10);
    const reg = () => I.readRegistry(dir) ?? (I.writeRegistry({ dir, config: rules.config }), I.readRegistry(dir));
    const regState = (k) => I.readRegistrations(dir).firms?.[k]?.state ?? null;
    const usd = (v) => `$${Math.round(v).toLocaleString('en-US')}`;
    if (sub === 'build') return out(I.writeRegistry({ dir, config: rules.config }));
    if (sub === 'promote') { const a = I.promoteIntermediary({ dir, key: need(flags, 'key'), by: need(flags, 'by') }); return out(`Account ${a.id} created for ${a.name} (research playbook: ${a.type}, audience: intermediary). Name the person, then research. Nothing is drafted until claims.json holds approved claims for the intermediary audience.`); }
    if (sub === 'list') {
      const rows = I.rankFirms({ registry: reg(), config: rules.config, buybox: rules.buybox, asOf: today }).filter((r) => !flags.kind || r.kinds.includes(flags.kind));
      const line = (r, i) => `${String(i + 1).padStart(3)}. ${r.name}  [${r.key}]  score ${r.score}  ${r.kinds.map((k) => I.KINDS[k]).join(', ')}\n     ${r.mandates} mandate(s), latest ${r.latest ?? '-'}${r.referrals ? `, ${r.referrals} referral(s) (not ranked)` : ''}${regState(r.key) ? `; buyer list: ${regState(r.key)}` : ''}`;
      return out(`${rows.length} firm(s)${flags.kind ? ` of kind ${flags.kind}` : ''}, ranked (weights are placeholders, D-I3).\n\n${rows.map(line).join('\n')}`);
    }
    if (sub === 'show') {
      const key = need(flags, 'key'); const R = reg();
      const row = I.rankFirms({ registry: R, config: rules.config, buybox: rules.buybox, asOf: today }).find((r) => r.key === key);
      if (!row) throw new Error(`${key} is not in the registry.`);
      const ms = R.firms[key].mandates.map((id) => R.mandates[id]);
      const comp = row.components.map((c) => `  ${c.id}: ${c.value} -> ${c.points} of ${c.weight}${c.note ? ` (${c.note})` : ''}`).join('\n');
      const mand = ms.map((m) => `  ${m.date ?? '-'}  ${m.kind}  for ${m.seller?.name ?? 'unknown'}${m.sellerDescription ? ` (${m.sellerDescription})` : ''}${m.metro ? `  metro ${m.metro}` : ''}${m.balance ? `  ${usd(m.balance)}` : ''}  [${m.id}, ${m.feeder}]${m.how ? `\n      how: ${m.how} (${m.by})` : ''}`).join('\n');
      const refs = R.firms[key].referrals.length ? `\n\nReferrals (not ranked):\n${R.firms[key].referrals.map((x) => `  ${x.date}  for ${x.seller?.name}  (${x.by})`).join('\n')}` : '';
      return out(`${row.name} [${key}]: ${row.kinds.map((k) => I.KINDS[k]).join(', ')}. Score ${row.score}.\n${comp}\nBuyer list: ${regState(key) ?? 'not_started'}\n\nMandates:\n${mand}${refs}`);
    }
    if (sub === 'mandate') { const r = I.addMandate({ dir, firmName: flags.firm, kind: flags.kind, seller: flags.seller, date: flags.date, how: flags.how, by: flags.by }); I.writeRegistry({ dir, config: rules.config }); return out(r.already ? `Already recorded (${r.id}).` : `Mandate recorded (${r.id}); the registry is rebuilt.`); }
    if (sub === 'referral') { const r = I.addReferral({ dir, firmName: flags.firm, seller: flags.seller, date: flags.date, by: flags.by }); I.writeRegistry({ dir, config: rules.config }); return out(r.already ? 'Already recorded.' : `Referral recorded for ${r.firmName}. It is shown on the firm, and never counts toward the ranking.`); }
    if (sub === 'direct') { const r = I.addDirectSale({ dir, seller: flags.seller, date: flags.date, how: flags.how, by: flags.by }); return out(r.already ? 'Already recorded.' : `Recorded: ${r.seller.name} sold without an advisor on ${r.date}.`); }
    if (sub === 'alias') { const r = I.addFirmAlias({ dir, key: flags.key, alias: flags.alias, by: flags.by }); I.writeRegistry({ dir, config: rules.config }); return out(`"${r.alias}" now means ${r.key}; the registry is rebuilt.`); }
    if (sub === 'credibility-approved') { const r = I.approveCredibilityPackage({ dir, by: flags.by }); return out(`Recorded: the credibility package is approved by ${r.approvedBy}. Proof of funds may now be sent to an advisor.`); }
    if (sub === 'register') { const r = I.setRegistration({ dir, key: flags.key, state: flags.state, by: flags.by, recertifyBy: flags['recertify-by'] ?? null }); return out(`${r.name}: ${r.state}${r.recertifyBy ? `, re-certify by ${r.recertifyBy}` : ''}. Only the state is kept; the agreement itself is not stored here.`); }
    if (sub === 'nda') { const e = I.ndaUnder({ dir, key: flags.key, type: flags.type, value: flags.value, by: flags.by }); return out(`On the NDA list: ${e.type} (${e.reason}). The guard now blocks touches about it.`); }
    if (sub === 'route') {
      const r = I.routeForDir(dir, need(flags, 'seller'));
      const adv = r.advisors.map((a) => `\n  advisor ${a.name} [${a.key}], last ${a.last}; buyer list: ${a.registration}${a.notRegistered ? ' (NOT registered)' : ''}`).join('');
      const dir2 = r.direct.map((d) => `\n  direct sale ${d.date}: ${d.how} (${d.by})`).join('');
      return out(`${flags.seller}: ${r.label}.${adv}${dir2}`);
    }
    if (sub === 'reminders') {
      const r = I.registrationReminders({ registrations: I.readRegistrations(dir), asOf: today, withinDays: ic.reminderDays ?? 30 });
      return out(r.length ? r.map((x) => `${x.recertifyBy}  ${x.name} [${x.key}]${x.overdue ? '  OVERDUE' : ''}`).join('\n') : 'No buyer-list re-certification due.');
    }
    throw new Error('Usage: outbound intermediaries build|list|show|mandate|referral|direct|promote|alias|register|credibility-approved|nda|route|reminders (outbound help)');
  }

  if (cmd === 'mergers' && sub === 'gap') {   // next-five Q5 (decided 2026-11-16): accept the gap, and count it
    const { mergerGap } = await import('./src/sources/mergerapps.mjs');
    const g = mergerGap({ dir, leadDays: rules.config.mergers?.gapLeadDays ?? 180 });
    if (!g.ran) return out(g.note);
    return out(`Mergers that closed from ${g.since} (the first H.2 week read, ${g.firstWeek}, plus ${g.leadDays} days): ${g.closes}.\n- Seen first as an H.2 application: ${g.seenAsApplication}.\n- Seen only at their close: ${g.notSeen}${g.share === null ? '' : ` (${(g.share * 100).toFixed(1)}%)`}. These are the FDIC- or OCC-only mergers the H.2 cannot show.\n${g.rows.map((r) => `  ${r.effective}  ${r.kind}  target fdic:${r.targetCert ?? '?'}  acquirer fdic:${r.acquirerCert ?? '?'}  [fdic-event:${r.transnum}]`).join('\n')}\nIf the share is large, a principal decides whether to build the OCC applications reader (PRD next-five E18-S3, Q5).`);
  }

  if (cmd === 'mergers' && sub === 'list') {   // merger applications (PRD next-five E18-S3): for the principals; never in a message
    const { mergerSignals } = await import('./src/sources/mergerapps.mjs');
    const apps = Object.values(readJson(mergerPaths(dir).applications, {}));
    const sig = mergerSignals({ dir });
    const named = new Map(); for (const [k, l] of Object.entries(sig)) for (const x of l) named.set(x.evidence[0], [...(named.get(x.evidence[0]) ?? []), `${k} (${x.role})`]);
    const show = apps.filter((a) => flags.all || named.has(a.key)).sort((a, b) => (a.filedWeek < b.filedWeek ? 1 : -1));
    const line = (a) => `${a.filedWeek}  ${MERGER_KINDS[a.kind] ?? a.kind}  [${a.key}]${a.approvedOn ? `  approved ${a.approvedOn}` : ''}${a.withdrawnOn ? `  withdrawn ${a.withdrawnOn}` : ''}${a.deniedOn ? `  denied ${a.deniedOn}` : ''}${a.closedBy ? `  closed ${a.closedOn} (${a.closedBy})` : ''}\n    ${a.parties.map((p) => `${p.role}: ${p.name}${p.city ? `, ${p.city}` : ''}${p.state ? `, ${p.state}` : ''}`).join('; ')}${named.has(a.key) ? `\n    in the list: ${named.get(a.key).join(', ')}` : ''}\n    ${a.link}`;
    return out(`${show.length} application(s)${flags.all ? ' stored' : ' open and naming a bank in the list'}.\n\n${show.map(line).join('\n\n')}`);
  }

  if (cmd === 'enforcement') {   // enforcement orders (PRD next-five E18-S2): for the principals; never in a message
    const line = (o) => `${o.date}  ${o.kind === 'termination' ? `termination of ${o.terminates ?? 'an earlier order not stored'} (${ORDER_TYPES[o.terminatesType] ?? ORDER_TYPES.other})` : `${ORDER_TYPES[o.type] ?? o.type}${o.terminatedOn ? `, terminated ${o.terminatedOn}` : ', no termination recorded'}`}  [${o.key}]${o.flags?.found?.length ? `  phrases: ${o.flags.found.join(', ')}` : ''}\n    ${o.link ?? '(no document link)'}`;
    if (sub === 'list') {
      if (flags.key) { const key = need(flags, 'key'); const l = ordersFor({ dir, key }); return out(`${key}: ${l.length} order record(s).\n\n${l.map(line).join('\n')}`); }
      const latest = readJson(join(dir, 'candidates', 'latest.json'), null);
      const by = ordersByBank({ dir });
      const rows = (latest?.items ?? []).map((i) => [i.key, by.get(i.key) ?? []]).filter(([, l]) => l.length);
      return out(`${rows.length} bank(s) in the latest candidate list with an enforcement order on record.\n\n${rows.map(([k, l]) => `${k}  ${latest.items.find((i) => i.key === k)?.name ?? ''}\n${l.map((o) => `  ${line(o).replace(/\n/g, '\n  ')}`).join('\n')}`).join('\n\n')}`);
    }
    if (sub === 'unmatched') {
      const l = unmatchedOrders({ dir, enforcement: rules.config.enforcement, hqStates: rules.metros.hqStates });
      const party = (p) => `  ${p.name}${p.city ? `, ${p.city}` : ''}${p.state ? `, ${p.state}` : ''}: ${p.how === 'ambiguous' ? `more than one bank has this name: ${p.candidates.join(', ')}` : p.suggestions.length ? `similar: ${p.suggestions.map((x) => `${x.key} ${x.name} (${x.similarity})`).join('; ')}` : 'no bank in the list has this name'}`;
      return out(`${l.length} order(s) on the review list. Each matches no bank, or more than one, and names a party in the metros' states or one like a bank in the list. If the party is a bank in the list (or its holding company), add its alias:\n  outbound enforcement alias --key fdic:CERT --name "NAME AS THE ORDER GIVES IT" --by NAME\n\n${l.map((o) => `${o.date}  ${ORDER_TYPES[o.type] ?? o.type}${o.terminatedOn ? `, terminated ${o.terminatedOn}` : ''}  [${o.key}]  ${o.link ?? '(no document link)'}\n${o.parties.map(party).join('\n')}`).join('\n\n')}`);
    }
    if (sub === 'alias') {
      const r = aliasParty({ dir, key: need(flags, 'key'), name: need(flags, 'name'), by: need(flags, 'by') });
      return out(`${r.key} (${r.bank ?? ''}) now also matches: ${r.aliases.join('; ')}. The next score run shows its orders: outbound score run`);
    }
  }

  if (cmd === 'sba504') {   // SBA 504 first mortgages (docs/sba-504.md): context for the principals only; never in a message, never scored
    const cfg = rules.config.sba504;
    const sbaRules = sba504Rules({ config: cfg, buybox: rules.buybox, metros: rules.metros });
    const cacheDir = join(dir, 'cache', 'sba504');   // raw files kept on this machine only (never pushed to the platform)
    const dollars = (n) => `$${Math.round(Number(n ?? 0)).toLocaleString('en-US')}`;
    const tally = (o, f = (v) => `${v.projects}`) => Object.entries(o ?? {}).map(([k, v]) => `${k} ${typeof v === 'number' ? v : f(v)}`).join(', ') || 'none';
    const bankLine = (b0) => { const b = { ...b0, counts: b0.counts ?? b0 }; return `${b.key}${b.bank?.name ? `  ${b.bank.name}, ${b.bank.city}, ${b.bank.state}` : ''}\n    ${b.counts.projects} project(s), ${dollars(b.counts.firstMortgageDollars)} of first mortgages as approved (largest ${dollars(b.counts.largestFirstMortgage)}); status ${tally(b.counts.byStatus)}\n    by metro: ${tally(b.counts.byMetro)}; by approval year: ${tally(b.counts.byApprovalYear)}`; };
    const labels = (notes) => `\n${CONTEXT_NOTE_504}\n${(notes ?? LABEL_LIST).map((n) => `  - ${n}`).join('\n')}`;
    const loanLine = (l) => `${l.id}  ${l.metro?.label ?? l.projectState}${l.projectCounty ? ` (${l.projectCounty} County)` : ''}  ${dollars(l.firstMortgageDollars)} first mortgage, ${dollars(l.debentureDollars)} SBA debenture, approved ${l.approvalDate ?? '?'}, ${l.status}${l.paidInFullDate ? `, paid ${l.paidInFullDate}` : ''}${l.chargeOffDate ? `, charged off ${l.chargeOffDate} (${dollars(l.chargeOffDollars)})` : ''}\n    ${l.naics?.code ?? ''} ${l.naics?.description ?? ''}${l.franchise?.name ? `; brand ${l.franchise.name}` : ''}; ${l.businessType ?? ''}, ${l.businessAge ?? ''}; CDC ${l.cdc ?? '?'}; ${l.jobsSupported ?? '?'} jobs\n    site: ${[l.site?.street, l.site?.city, l.site?.state, l.site?.zip].filter(Boolean).join(', ')} (the borrower's address: usually the property, possibly the owner's mailing address)\n    lender at approval: ${lenderShown(l.lender?.name)}, ${l.lender?.city}, ${l.lender?.state}${l.bank ? `  [${l.bank}]` : ''}; debenture term ${l.termInMonths ?? '?'} months (not the bank loan's)`;
    const stageLine = (s) => `rows read ${s.rows}; in place ${s.place}; in sector ${s.sector}; with the status ${s.status}; in the size range ${s.size}${s.approved !== s.size ? `; approved in range ${s.approved}` : ''}${s.chargedOff !== s.approved ? `; charged off in range ${s.chargedOff}` : ''}${s.brand !== s.chargedOff ? `; brand ${s.brand}` : ''}${s.lender !== s.brand ? `; lender ${s.lender}` : ''}`;
    if (sub === 'summary') {   // the per-bank summary, from the stored files: no network
      const key = opt(flags, 'key');
      const all = key ? bankSummaries(dir).filter((b) => b.key === key) : bankSummaries(dir);
      if (!all.length) return out(key ? `${key}: no SBA 504 first mortgage on a hotel in the buy box is stored for this bank. (outbound sba504 review lists lender names that matched no bank.)` : 'No SBA 504 summary is stored yet. Pull it: outbound sources run sba504');
      const st = readSba504State(dir);
      return out(`SBA 504 first mortgages, file as of ${st.asOf}: ${all.length} bank(s).\n\n${all.map(bankLine).join('\n')}\n${labels(all[0].notes)}${key && all[0].lastQuarter ? `\n\nLast quarter (${all[0].lastQuarter.asOf}): ${all[0].lastQuarter.baseline ? 'the first read, so no change is recorded' : `${all[0].lastQuarter.new} new; status changes ${tally(all[0].lastQuarter.statusChanges)}`}. No longer active: ${tally(all[0].closed)}.` : ''}`);
    }
    if (sub === 'loans') {   // PRINCIPALS ONLY: one bank's loans, or one metro's, with the site fields
      if (!flags.key && !flags.metro) throw new Error('Usage: outbound sba504 loans --key fdic:CERT | --metro NAME   (principals only: the list holds each hotel\'s address)');
      const list = loansFor({ dir, rules: sbaRules, key: opt(flags, 'key') ?? null, metro: opt(flags, 'metro') ?? null });
      const match = lenderMatcher({ institutions: readJson(fdicPaths(dir).institutions, {}), aliases: loadAliases(dir) });
      const rows = list.map((l) => { const m = match(l.lender, l.projectState); return { ...l, bank: m.status === 'matched' ? m.key : null }; });
      return out(`${CONTEXT_NOTE_504} Principals only: the borrower's address is the hotel's, or the owner's mailing address.\n${rows.length} active project(s), file as of ${readSba504State(dir).asOf}${flags.key ? ` for ${flags.key}` : ''}${flags.metro ? ` in ${flags.metro}` : ''}:\n\n${rows.map(loanLine).join('\n\n')}\n${labels()}`);
    }
    if (sub === 'brands') {   // the hotel brands on the standing list, from the stored loans: no network (docs/sba-504.md)
      needBrands(rules.brands);   // a mistake in brands.json stops this command with a sentence, and no other
      const match = lenderMatcher({ institutions: readJson(fdicPaths(dir).institutions, {}), aliases: loadAliases(dir) });
      const asOf = readSba504State(dir).asOf;
      if (!asOf) return out('No SBA 504 file has been read yet. Pull it: outbound sources run sba504');
      const loans = loansFor({ dir, rules: sbaRules }).map((l) => { const m = match(l.lender, l.projectState); return { ...l, bank: m.status === 'matched' ? m.key : null }; });
      const t = brandRollup(loans, rules.brands);
      const placeholders = rules.brands.families.filter((x) => !x.confirmed).length, confirmed = rules.brands.families.length - placeholders;
      const dollarsOf = loans.reduce((n, l) => n + (l.firstMortgageDollars ?? 0), 0);
      if (flags.json) return out({ asOf, projects: t.projects, firstMortgageDollars: dollarsOf, withFranchiseName: t.withFranchise, withoutFranchiseName: t.noFranchise, distinctFranchiseNames: t.distinct, notCovered: t.uncovered, matchedBanks: t.banks, matchedBanksWithABrand: t.banksWithBrand, confirmedFamilies: confirmed, placeholderFamilies: placeholders, families: t.families, brands: t.rows, labels: [CENSUS_LABELS.asApproved, CENSUS_LABELS.lenderAtApproval, CENSUS_LABELS.franchise] });
      const row = (r) => `"${r.name}"\n    ${r.projects} hotel(s), ${dollars(r.firstMortgageDollars)} of first mortgages as approved, ${r.banks} matched bank(s); ${r.family ? `covered by ${r.family.name} (parent: ${r.family.parent})` : 'NOT COVERED: add this whole string to a family in brands.json'}`;
      return out(`Hotel brands on the standing list, SBA file as of ${asOf}: ${t.projects} project(s), ${dollars(dollarsOf)} of first mortgages as approved; ${t.withFranchise} carry a franchise name (${t.distinct} distinct name(s), ${t.uncovered} not covered by a confirmed family), ${t.noFranchise.projects} carry none (${dollars(t.noFranchise.firstMortgageDollars)}). ${t.banksWithBrand} of ${t.banks} matched bank(s) hold at least one hotel with a franchise name.\nbrands.json: ${confirmed} confirmed famil${confirmed === 1 ? 'y' : 'ies'}, ${placeholders} placeholder(s) that cover nothing until a principal confirms them. A name is matched whole, as the SBA's file gives it, never in parts.\n\n${t.families.length ? `By family (confirmed):\n${t.families.map((x) => `  ${x.name} (parent: ${x.parent}): ${x.names} name(s), ${x.projects} hotel(s), ${dollars(x.firstMortgageDollars)}, ${x.banks} matched bank(s)`).join('\n')}\n\n` : ''}By franchise name (most matched banks first):\n${t.rows.map(row).join('\n')}\n${CONTEXT_NOTE_504}\n  - ${CENSUS_LABELS.asApproved}\n  - ${CENSUS_LABELS.lenderAtApproval}\n  - ${CENSUS_LABELS.franchise}`);
    }
    if (sub === 'review') {
      const r = readJson(sba504Paths(dir).review, { entries: [], setAside: [] });
      const cand = (c) => `${c.key} ${c.name ?? ''}, ${c.city ?? ''}, ${c.state ?? ''}`;
      return out(`${r.entries.length} lender name(s) matched no bank in the list, or several. Nothing is guessed. If one is a bank in the list (or its holding company), add its alias (outbound loans alias --key fdic:CERT --name "NAME AS THE FILE GIVES IT" --by NAME), then: outbound sba504 match\n\n${r.entries.map((e) => `${e.name}, ${e.city}, ${e.state}  (${e.status}; ${e.projects} project(s), ${dollars(e.firstMortgageDollars)}; ${e.metros.join(', ')})${e.candidates.length ? `\n  candidates: ${e.candidates.map(cand).join('; ')}` : ''}${e.suggestions.length ? `\n  similar: ${e.suggestions.map((x) => `${x.key} ${x.name}`).join('; ')}` : ''}`).join('\n')}\n\nSet aside, never matched (${r.setAside.length}):\n${r.setAside.map((x) => `  ${x.name}: ${x.why} (${x.projects})`).join('\n')}`);
    }
    if (sub === 'base') {
      const r = runSba504Base({ dir, sba504: cfg, buybox: rules.buybox, metros: rules.metros, cacheDir });
      return out(`Base rebuilt from the cached files of ${r.asOf} (no network): ${r.rows} rows read; ${r.counts.kept} loans kept in the six metros (${Object.entries(r.counts.byGroup).map(([g, n]) => `${g} ${n}`).join(', ')}); ${r.written} document(s) written.\n${r.metros.map((m) => `  ${m.label}: ${m.loans} loans, ${(m.bytes / 1e6).toFixed(2)} MB`).join('\n')}`);
    }
    if (sub === 'match') { const c = buildSba504Index({ dir, rules: sbaRules }); return out(`Matched again from the stored loans (no network): ${c.matched} active project(s) matched to ${c.banks} bank(s); ${c.ambiguous} ambiguous, ${c.unmatched} unmatched, ${c.review} lender name(s) to review. ${c.bankFilesWritten} bank file(s) written.`); }
    if (sub === 'status') {
      const st = readSba504State(dir);
      const saved = listSearches(dir);
      if (!st.asOf) return out(`No SBA 504 file has been read yet. Pull it: outbound sources run sba504${saved.length ? `\nSaved searches: ${saved.join(', ')}` : ''}`);
      return out({ asOf: st.asOf, lastPull: st.lastPull, index: st.index?.counts ?? null, license: st.catalogue?.license ?? null, files: (st.catalogue?.files ?? []).map(({ name, bytes, rows }) => ({ name, bytes, rows })), savedSearches: saved });
    }
    if (sub === 'changes') {   // the change log's latest run: fields and status values, never a borrower or an address
      const lines = readJsonl(sba504Paths(dir).changes);
      const last = lines.at(-1)?.runId;
      const mine = lines.filter((l) => l.runId === last);
      if (!mine.length) return out('No change is recorded yet.');
      return out(`${mine.length} line(s) from run ${last} (file as of ${mine[0].asOf}):\n${mine.map((l) => (l.kind === 'baseline' ? `baseline: ${l.loans} loan(s) read for the first time` : l.kind === 'new' ? `new   ${l.id}` : l.kind === 'unlisted' ? `no longer listed   ${l.id}` : `changed   ${l.id}  ${l.field}${l.field === 'status' ? `: ${l.old} > ${l.new}` : ''}`)).join('\n')}`);
    }
    if (sub === 'search') {   // ONE search, with the principal's filters; the standing view is the same search with none
      const filters = filtersFromFlags(flags);
      const r = await runSba504Search({ dir, sba504: cfg, buybox: rules.buybox, metros: rules.metros, filters, name: opt(flags, 'save') ?? null, overwrite: !!flags.overwrite, force: !!flags.force, offline: !!flags.offline, cacheDir });
      if (r.outcome === 'failed') { process.exitCode = 1; return out(r.errors.join('\n')); }
      const perBank = [...r.result.perBank.values()].sort((a, b) => b.firstMortgageDollars - a.firstMortgageDollars || (a.key < b.key ? -1 : 1));
      const t = r.totals;
      const head = `SBA 504 search, file as of ${r.asOf} (${r.files.map((f) => f.from).join(', ')}): ${t.projects} project(s), ${dollars(t.firstMortgageDollars)} of first mortgages as approved; ${t.matched} matched to ${perBank.length} bank(s), ${t.ambiguous} ambiguous, ${t.unmatched} unmatched.\n${stageLine(r.stages)}.`;
      const body = flags.json ? JSON.stringify({ filters: r.filters, totals: t, perBank }, null, 2) : perBank.map(bankLine).join('\n');
      const saveLine = r.saved ? (r.saved.stored ? `\nSaved as sba504/searches/${opt(flags, 'save')}.json (${r.saved.found} loan(s), cap ${r.saved.cap}). Read it again: outbound sba504 searches --name ${opt(flags, 'save')} --principals` : `\n${r.saved.reason}`) : '';
      const loans = flags.principals ? `\n\n${CONTEXT_NOTE_504} Principals only:\n${r.result.loans.map((l) => loanLine(l)).join('\n\n')}` : (r.result.loans.length ? '\n\nThe loan list is for principals: add --principals.' : '');
      return out(`${head}\n\n${body}${labels()}${saveLine}${loans}`);
    }
    if (sub === 'searches') {   // saved searches, from the stored files: no network
      const name = opt(flags, 'name');
      if (!name) { const names = listSearches(dir); return out(names.length ? `Saved searches:\n${names.map((n) => { const s = readSearch({ dir, name: n }); return `  ${n}  file as of ${s?.asOf}, ${s?.loans?.length ?? 0} loan(s), ${dollars(s?.counts?.firstMortgageDollars)}`; }).join('\n')}` : 'No search is saved. Run one with --save NAME: outbound sba504 search --save NAME ...'); }
      const stored = readSearch({ dir, name });
      if (!stored) throw new Error(`No saved search "${name}".`);
      const s = withheldSearch(stored, lenderMatcher({ institutions: readJson(fdicPaths(dir).institutions, {}), aliases: loadAliases(dir) }).policy);   // a search stored before the person-lender rule is withheld on the way out
      return out(`${s.note}\nSearch ${s.name}, file as of ${s.asOf}, saved ${s.builtAt}. Filters: ${JSON.stringify(s.filters)}\n${s.loans.length} loan(s), ${dollars(s.counts?.firstMortgageDollars)}.\n\n${s.perBank.map(bankLine).join('\n')}${labels(s.notes)}${flags.principals ? `\n\nPrincipals only:\n${s.loans.map(loanLine).join('\n\n')}` : '\n\nThe loan list is for principals: add --principals.'}`);
    }
    throw new Error('Usage: outbound sba504 summary [--key fdic:CERT] | loans --key fdic:CERT | --metro NAME | brands [--json] | review | match | status | changes | base | search [filters] [--save NAME] [--principals] [--force] [--offline] | searches [--name NAME] [--principals]   (pull: outbound sources run sba504 [--force])');
  }

  if (cmd === 'loans') {   // county loan documents (docs/county-loans.md): for the principals; never in a message
    const counties = rules.config.counties;
    // The CMBS links (section 9) follow every change to the stored documents or the index: rebuilt from stored data, no network.
    const withLinks = (r) => (r && typeof r === 'object' && r.outcome !== 'failed' ? { ...r, cmbsLinks: buildCmbsLinks({ dir }) } : r);
    const money = (a) => (a?.value === null || a?.value === undefined ? AMOUNT_BASES[a?.basis] ?? 'not read yet' : `$${Number(a.value).toLocaleString('en-US')} (${AMOUNT_BASES[a.basis]})`);
    // The county's parcel record for each document a run adds or changes (src/parcels.mjs); a failure is counted, never the run's.
    const parcels = (args) => lookupParcels({ ...args, counties });
    // Each property type shown from a parcel record names its source (CC BY 4.0 attribution), once under the list.
    const attributionLine = (xs) => { const a = [...new Set(xs.map((x) => x?.propertySource).filter(Boolean))]; return a.length ? `\n\nProperty type: ${a.join('; ')}.` : ''; };
    if (sub === 'run') {   // an invented example source is refused here: it runs only against its fake, in the tests
      const r = withLinks(await runNoticeSource({ dir, source: countySource(need(flags, 'source')), counties, parcels }));
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(r);
    }
    if (sub === 'backfill') {   // one-time: the source's archive, gated by the same recorded decision as its weekly run
      const source = countySource(need(flags, 'source'));
      const since = flags.since && flags.since !== true ? String(flags.since) : source.backfill?.since;
      const r = withLinks(await runNoticeSource({ dir, source, counties, backfill: { since }, parcels }));
      if (r.outcome === 'failed') process.exitCode = 1;
      return out(r);
    }
    if (sub === 'verify') {
      const r = await verifyNoticeSource({ dir, source: countySource(need(flags, 'source')), counties, sample: Number(flags.sample ?? 5) });
      const lines = [`== ${r.source.toUpperCase()}`, ...r.checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}  ${c.id}: ${c.summary}`)];
      if (r.sample.length) lines.push('', `Compare by eye (${r.sample.length} documents, each with the public URL to check against):`, ...r.sample.map((x) => `- ${JSON.stringify(x)}`));
      console.log(lines.join('\n'));
      if (!r.checks.every((c) => c.ok)) process.exitCode = 1;
      return;
    }
    if (sub === 'status') {
      const rows = countyCoverage({ config: counties, state: readLoanState(dir) });
      if (!rows.length) return out('No county is watched yet. A county is watched once its source is built and a principal lists it in config.counties.watch.');
      const last = (r) => (r.lastRun ? `${r.lastRun.ranAt.slice(0, 10)}, ${r.lastRun.outcome}${r.lastRun.error ? `: ${r.lastRun.error}` : ''}` : 'never');
      return out(rows.map((r) => `${r.countyLabel}  [${r.id}]${r.configured ? '' : '  (not in config.counties.watch)'}\n  last run: ${last(r)}\n  documents read: ${r.read ?? '-'}; new this week: ${r.newThisWeek ?? '-'}; changed this week: ${r.changedThisWeek ?? '-'}\n  stored: ${r.stored ?? '-'}; matched to a bank: ${r.matchedDocuments ?? '-'}; names on the review list: ${r.reviewNames ?? '-'}`).join('\n\n'));
    }
    if (sub === 'show') {
      const key = need(flags, 'key');
      const b = readBankLoans({ dir, key });
      if (!b?.loans?.length) return out(`${key}: no document in a watched county names this bank as lender, beneficiary or holder.`);
      // The scope guard, as on the bank page: a row the scope rule wrote, not known to be residential.
      const shown = b.loans.filter(scopeShown);
      if (!shown.length) return out(`${key}: no commercial loan in a watched county names this bank${shown.length < b.loans.length ? ` (its file was written before the scope rule: outbound loans rebuild)` : ''}.`);
      const property = (l) => `${l.propertyTypeLabel ?? PROPERTY_TYPES[l.propertyType] ?? 'not known yet'}${l.propertyUse ? ` (${l.propertyUse}${l.propertyUnits ? `, ${l.propertyUnits} units` : ''})` : ''}${l.propertyNote ? `: ${l.propertyNote}` : ''}`;
      const row = (l) => `${l.date}  ${DOC_TYPES[l.documentType].label} (${l.dateKind}), ${l.county.name} County, ${l.state}: ${STAGES[l.stage]}${l.saleDate ? `, sale ${l.saleDate}` : ''}\n    as ${l.roles.join(' and ')} (${l.how}); property type: ${property(l)}${l.loanType ? `; loan type: ${l.loanType}` : ''}${l.relationLabel ? `\n    ${l.relationLabel}` : ''}\n    original principal: ${money(l.amounts.originalPrincipal)}; unpaid balance: ${money(l.amounts.unpaidBalance)}\n    ${l.link}`;
      return out(`${key}: ${shown.length} document(s). ${b.note}\n\n${shown.map(row).join('\n')}${attributionLine(shown)}`);
    }
    if (sub === 'review') {
      const r = readJson(loansPaths(dir).review, { entries: [], setAside: [] });
      const cand = (c) => `${c.key} ${c.name ?? ''}, ${c.city ?? ''}, ${c.state ?? ''}${c.inDocumentState ? ' (the document\'s state)' : ''}`;
      const entry = (e) => `${e.name}  (${e.status}; ${e.roles.join(', ')}; ${e.count} time(s) in ${e.counties.join(', ')})${e.candidates.length ? `\n  candidates: ${e.candidates.map(cand).join('; ')}` : ''}${e.suggestions.length ? `\n  similar: ${e.suggestions.map((x) => `${x.key} ${x.name} (${x.similarity})`).join('; ')}` : ''}`;
      return out(`${r.entries.length} name(s) to review: each matched no bank in the list, or more than one. Nothing is guessed. If one is a bank in the list (or its holding company), add its alias:\n  outbound loans alias --key fdic:CERT --name "NAME AS THE DOCUMENT GIVES IT" --by NAME\n\n${r.entries.map(entry).join('\n')}\n\nSet aside, never matched to a bank (${r.setAside.length}):\n${r.setAside.map((x) => `  ${x.name}: ${x.why} (${x.count})`).join('\n')}`);
    }
    if (sub === 'alias') {
      const r = aliasParty({ dir, key: need(flags, 'key'), name: need(flags, 'name'), by: need(flags, 'by') });
      const idx = buildLoanIndex({ dir });
      buildCmbsLinks({ dir });
      return out(`${r.key} (${r.bank ?? ''}) now also matches: ${r.aliases.join('; ')}. Matched again: ${idx.matchedDocuments} document(s) name a bank in the list; ${idx.eventsNew} new event(s).`);
    }
    if (sub === 'match') return out(withLinks(buildLoanIndex({ dir })));
    if (sub === 'rebuild') {   // reads no county: the stored documents, the bank list and the aliases, under the scope rule
      const r = rebuildLoanIndex({ dir });
      const links = buildCmbsLinks({ dir });
      const why = Object.entries(r.outOfScopeWhy).map(([k, n]) => `${n} ${OUT_OF_SCOPE[k] ?? k}`).join(', ');
      const pc = r.parcels ?? {};
      const words = (o) => Object.entries(o ?? {}).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
      const parcelLine = `\nLeads (a county parcel confirmed commercial, multifamily of 5 or more units, or commercial land): ${r.inScope}, by sector: ${words(pc.leadsBySector)}. The loan type alone would keep ${pc.loanTypeWouldKeep ?? 0}. Property not confirmed, not leads: ${pc.unconfirmed ?? 0} (${words(pc.unconfirmedByReason)}), of which the loan type alone would keep ${pc.unconfirmedLoanTypeWouldKeep ?? 0}: outbound loans parcels. Parcel records: ${words(pc.byStatus)}.`;
      return out(`Rebuilt from ${r.documents} stored document(s) (${r.runId}): ${r.inScope} lead(s), ${r.outOfScope} not leads${why ? ` (${why})` : ''}.${parcelLine}\nLeads: ${r.matchedDocuments} matched to ${r.banks} bank(s) in the list, ${r.originated} of those match(es) on a bank that only originated the loan (shown, no event); ${r.review} name(s) to review. Events: ${r.eventsRemoved} removed, ${r.eventsNew} new; the rest keep when they were matched. ${r.bankFilesWritten} bank file(s) written. CMBS links: ${links.linked} linked, ${links.notFound} to look up by hand (outbound loans cmbs).\n${Object.entries(r.bySource).map(([id, x]) => `  ${id}: ${x.documents} stored, ${x.inScope} lead(s), ${x.outOfScope} not leads (${x.unconfirmed} property not confirmed), ${x.matchedDocuments} matched to a bank, ${x.reviewNames} name(s) to review`).join('\n')}`);
    }
    if (sub === 'unblock') {
      const r = clearBlock({ dir, sourceId: countySource(need(flags, 'source')).id, by: need(flags, 'by') });
      return out(r.cleared ? `${r.sourceId}: the block of ${String(r.blockedAt).slice(0, 10)} is cleared. The next run reads the source again.` : `${r.sourceId}: no block is recorded.`);
    }
    if (sub === 'cmbs') {
      const f = readCmbsLinks(dir);
      if (!f) return out('No CMBS links are built yet. They are built after every county run and every EDGAR pull, or now from stored data: outbound loans match');
      const all =Object.values(f?.links ?? {}).filter(scopeShown).sort((a, b) => (a.date !== b.date ? (String(a.date) < String(b.date) ? 1 : -1) : a.id < b.id ? -1 : 1));
      if (!all.length) return out(`No county filing in scope names a CMBS trust as its current holder${f?.edgar?.ranAt ? '' : ' (and no SEC EDGAR pull is stored yet: outbound sources run edgar)'}.`);
      const sec = (b) => [b.filings?.ex102 ? `EX-102 ${b.filings.ex102}` : null, b.filings?.distributionReport ? `10-D ${b.filings.distributionReport}` : null].filter(Boolean).join('; ');
      const block = (e) => `${e.cmbs.trust} (CIK ${e.cmbs.cik}) loan ${e.cmbs.assetNumber}: balance ${e.cmbs.balance ?? '-'}; paid through ${e.cmbs.paidThrough ?? '-'}; ${e.cmbs.paymentStatus?.label ?? 'payment status not given'}; workout ${e.cmbs.workout ? `${e.cmbs.workout.label} (${e.cmbs.workout.code})` : '-'}; matched on ${e.matchedOn.join(', ')}${e.disagreed.length ? `; differs on ${e.disagreed.join(', ')}` : ''}`;
      const row = (e) => (e.status === 'linked' ? [`${e.date}  LINKED  ${e.label}`, `    ${block(e)}`, `    ${e.link ?? ''}`, ...(sec(e.cmbs) ? [`    ${sec(e.cmbs)}`] : [])]
        : [`${e.date}  NOT FOUND (${e.reason})  ${e.label}`, `    ${e.link ?? ''}`]).join('\n');
      const linked = all.filter((e) => e.status === 'linked').length;
      return out(`${all.length} county filing(s) name a CMBS trust as current holder: ${linked} linked to the trust's loan, ${all.length - linked} to look up by hand. ${f.note}\n\n${all.map(row).join('\n')}`);
    }
    if (sub === 'events') {
      const ev = loanEvents({ dir, key: flags.key && flags.key !== true ? flags.key : null }).filter(eventShown);
      return out(ev.length ? `${ev.map((e) => `${e.date}  ${e.key}  ${e.label}`).join('\n')}${attributionLine(ev)}` : 'No events yet.');
    }
    if (sub === 'parcels') {   // the county's parcel record for each stored filing (src/parcels.mjs): counts only, never an address
      const only = flags.source && flags.source !== true ? String(flags.source) : null;
      if (only && !parcelSourceFor(only)) return out(`${only}: no parcel source for this county yet (${Object.keys(PARCEL_SOURCES).join(', ')} have one). Its filings keep the loan type rule.`);
      const stored = new Set(allDocuments(dir).map((d) => d.sourceId));
      const ids = only ? [only] : Object.keys(PARCEL_SOURCES).filter((id) => stored.has(id));
      if (!ids.length) return out(`No stored filing from a county with a parcel source (${Object.keys(PARCEL_SOURCES).join(', ')}). Nothing to look up.`);
      const texts = [];
      for (const id of ids) {
        const lookup = await lookupParcels({ dir, sourceId: id, refresh: !!flags.refresh, counties });
        if (lookup.outcome === 'failed') process.exitCode = 1;
        texts.push(parcelReportText(parcelReport({ dir, sourceId: id }), { lookup, attribution: parcelSourceFor(id).attribution }));
      }
      return out(`${texts.join('\n\n')}\nApply it to the bank files, the events and the CMBS links: outbound loans rebuild`);
    }
  }

  if (cmd === 'filers') {   // the bank-to-filer map for the SEC filings listener (PRD E13-S1); a principal decides every mapping
    const fr = loadFilingRules();
    if (sub === 'list') {
      const s = filerStatus({ dir });
      const row = (r) => `${r.status.padEnd(9)}  ${r.bank.padEnd(11)} ${r.name ?? ''}${r.ciks.length ? `\n${r.ciks.map((c) => `             ${c.status === 'confirmed' ? '->' : 'x '} CIK ${c.cik} ${c.filer ?? ''} (${c.status} by ${c.by}, ${String(c.at).slice(0, 10)})`).join('\n')}` : ''}`;
      return out(`${s.banks} banks in the list: ${s.confirmed} with a confirmed filer, ${s.rejectedOnly} with only rejected ones, ${s.unmapped} not mapped. ${s.filers} filer(s) are searched.${s.mappedOutsideList.length ? `\n${s.mappedOutsideList.length} bank(s) no longer in the list still have a confirmed filer, and are still searched: ${s.mappedOutsideList.join(', ')}.` : ''}\n\n${s.rows.map(row).join('\n')}`);
    }
    if (sub === 'suggest') {
      const r = await suggestFilers({ dir, sec: rules.config.sec, rules: fr, limit: flags.limit && flags.limit !== true ? Number(flags.limit) : Infinity });
      if (r.outcome === 'failed') { process.exitCode = 1; return out(r); }
      const cand = (c, i) => `  ${i + 1}. CIK ${c.cik}  ${c.entity ?? c.name ?? ''}: ${c.basis}; ${c.sics.length ? `SIC ${c.sics.join(', ')} (${c.bankSic ? 'a bank code' : 'NOT a bank code'})` : 'no 10-K or 10-Q in the last year'}${c.states.length ? `; ${c.states.join(', ')}` : ''}${c.lastFiling ? `; last ${c.lastFiling.form} filed ${c.lastFiling.fileDate}` : ''}`;
      const bank = (b) => [`${b.bank}  ${b.name ?? ''}`, `  ${b.holdingCompany ? `holding company: ${b.holdingCompany}${b.rssdHcr ? ` (RSSD ${b.rssdHcr}${b.holdingCompanyPlace ? `, ${b.holdingCompanyPlace}` : ''})` : ''}` : 'no holding company on its FDIC record'}; looked up as "${b.query}"`,
        ...(b.candidates.length ? [...b.candidates.map(cand), `  confirm: outbound filers confirm --bank ${b.bank} --cik ${b.candidates[0].cik} --by NAME   (or reject: outbound filers reject --bank ${b.bank} --cik N --by NAME)`] : ['  no SEC filer found. Most banks whose holding company is private have none.'])].join('\n');
      return out(`Suggestions for ${r.unmapped} unmapped bank(s), from ${r.lookups} name lookup(s): ${r.candidates} candidate(s). Nothing is searched until a principal confirms it.\n\n${Object.values(r.banks).map(bank).join('\n\n')}`);
    }
    if (sub === 'confirm' || sub === 'reject') {
      const args = { dir, bank: need(flags, 'bank'), cik: need(flags, 'cik'), by: need(flags, 'by') };
      const r = sub === 'confirm' ? confirmFiler(args) : rejectFiler({ ...args, reason: flags.reason === true ? undefined : flags.reason });
      return out(`${sub === 'confirm' ? 'Confirmed' : 'Rejected'}: ${r.bank} (${r.bankName ?? ''}) ${sub === 'confirm' ? 'is filed for by' : 'is not filed for by'} CIK ${r.cik}${r.filer ? ` (${r.filer})` : ''}, by ${r.by}.${sub === 'confirm' ? '\nThe next run of the listener searches this filer, back a year the first time: outbound sources run filings' : ''}`);
    }
    if (sub === 'discovered') {
      const l = discoveredFilers({ dir });
      return out(`${l.length} bank filer(s) found by the discovery search and not mapped to any bank in the list. For review only: they are never scored.\n\n${l.map((e) => `CIK ${e.cik}  ${e.name ?? ''}  (${e.states.join(', ')}; SIC ${e.sics.join(', ')})\n${e.filings.map((f) => `  ${f.form} ${f.fileDate}${f.items.length ? ` items ${f.items.join(', ')}` : ''}: ${f.searches.join(', ')}  ${f.link}`).join('\n')}`).join('\n\n')}`);
    }
  }

  if (cmd === 'score' && sub === 'run') {
    const r = runScoring({ dir, buybox: rules.buybox, scoring: rules.scoring, metros: rules.metros, allowPlaceholders: !!flags['draft-buybox'] });
    const n = (t) => r.items.filter((i) => i.tier === t).length;
    return out(`${r.provisional ? 'PROVISIONAL (the buy box still has placeholders; the ranking is not final)\n' : ''}Scored ${r.items.length} banks on data as of ${r.latestRepdte}: Tier A ${n('A')}, Tier B ${n('B')}, untiered ${n(null)}.\nNext: outbound candidates list`);
  }

  if (cmd === 'candidates') {
    const sup = ctx().suppression;
    if (sub === 'list') {
      const tiers = flags.tier && flags.tier !== true ? [String(flags.tier).toUpperCase()] : ['A', 'B'];
      const l = listCandidates({ dir, suppression: sup, tiers, all: !!flags.all });
      const row = (i) => `${i.tier ?? '-'}  ${String(i.score).padStart(6)}  d${i.axes.distress} f${i.axes.fit} t${i.axes.timing}  ${i.key.padEnd(11)} ${i.name} (${i.metroLabels?.join(', ') ?? ''})${i.status !== 'new' ? ` [${i.status}]` : ''}\n     ${i.card?.text ?? (i.filtersFailed?.length ? `filtered: ${i.filtersFailed.join('; ')}` : '')}`;
      // Failed banks are never candidates: the bank is gone and the FDIC sells its loans. They are listed so a principal sees them.
      const failed = (f) => `-  ${f.key.padEnd(11)} ${f.name} failed on ${f.failedOn} (${f.metros.map((m) => m.label).join(', ')}). Sources agreeing: ${f.agree.join(', ')}${f.missingFrom.length ? `; not yet in: ${f.missingFrom.join(', ')}` : ''}.`;
      const failedBlock = l.failedBanks.length ? `\n\nFailed banks with a presence in the metros. The FDIC is the seller of their loans: ${l.failedBanks[0].loanSales}\n${l.failedBanks.map(failed).join('\n')}` : '';
      return out(`${l.provisional ? 'PROVISIONAL: the buy box still has placeholders.\n' : ''}Data as of ${l.latestRepdte} (run ${l.runId}). ${l.items.length} candidate(s). Columns: tier, score, distress/fit/timing, key, bank.\n\n${l.items.map(row).join('\n\n')}${failedBlock}`);
    }
    if (sub === 'show') return out(getCandidate({ dir, key: need(flags, 'key') }));
    if (sub === 'promote') {
      const a = promote({ dir, key: need(flags, 'key'), by: need(flags, 'by'), suppression: sup });
      return out(`Promoted ${a.name} to account ${a.id}${a.pipeline.leadSector ? `, leading with ${a.pipeline.leadSector}` : ''}.\n${a.pipeline.leadSector ? '' : `${a.pipeline.leadSectorNote}\n`}Next: research the bank (no person needed yet): outbound research run --account ${a.id}`);
    }
    if (sub === 'dismiss') return out(dismiss({ dir, key: need(flags, 'key'), by: need(flags, 'by'), reason: need(flags, 'reason') }));
    if (sub === 'snooze') return out(snooze({ dir, key: need(flags, 'key'), by: need(flags, 'by'), until: need(flags, 'until') }));
  }

  if (cmd === 'paper' && sub === 'show') {   // the paper estimate (PRD E14-S1), written by `score run`
    const key = need(flags, 'key');
    const rec = readPaper({ dir, key });
    if (!rec) throw new Error(`No paper estimate for ${key} (${paperPath(dir, key)}). Run: outbound score run`);
    return out(flags.json ? rec : renderPaper(rec));
  }
  if (cmd === 'sweep') {   // internal, for the principals only: written to the data folder, never sent, never given to the drafter or the briefer
    if (sub === 'show') { const k = need(flags, 'candidate'); const r = readSweep({ dir, key: k }); return out(r ? (flags.json ? r : renderSweep(r)) : `No sweep for ${k} yet. Run: outbound sweep run --candidate ${k}`); }
    if (sub === 'run') {
      const r = await runSweep({ dir, models: rules.models, buybox: rules.buybox, dryRun: !!flags['dry-run'], now: new Date(),
        params: { candidate: opt(flags, 'candidate'), tier: opt(flags, 'tier'), limit: opt(flags, 'limit'), effort: opt(flags, 'effort'), escalate: !!flags.escalate, lane: opt(flags, 'lane'), force: !!flags.force } });
      if (r.dryRun) return out(r.request ? `--- REQUEST for one bank (nothing sent, nothing spent; ${r.selected} bank(s) selected; those already asked this lane within its cadence would be skipped unless --force) ---\n${JSON.stringify(r.request, null, 2)}` : 'No bank selected.');
      if (!r.ok) process.exitCode = 1;
      if (r.reason) return out(`${r.reason}: ${r.detail}`);
      out(sweepSummary(r));
      if (r.skippedNotDue) out(`${r.skippedNotDue} bank(s) skipped: the lane "${r.lane}" was asked for them within its cadence. --force asks them anyway.`);
      if (r.skippedNoSite) out(`${r.skippedNoSite} bank(s) skipped: the lane "${r.lane}" reads only the bank's own site and they have none on file.`);
      return;
    }
  }
  if (cmd === 'triage') {   // internal, for the principals only: written to the data folder, never sent (PRD E6-S5, Q13)
    if (sub === 'run') {
      const r = runTriage({ dir, rules: rules.triage, metros: rules.metros, scoring: rules.scoring, buybox: rules.buybox, since: flags.since, now: new Date() });
      const p = triagePaths(dir, r.date);
      return out(`${renderTriage(r)}\nWritten: ${p.json}, ${p.md} and the snapshot ${p.state}.`);
    }
    if (sub === 'show') {
      if (flags.date === true) throw new Error('--date needs a date: YYYY-MM-DD.');
      const t = readTriage({ dir, date: flags.date });
      return out(t?.markdown ?? `No triage${flags.date ? ` for ${flags.date}` : ''} yet. Run: outbound triage run`);
    }
  }

  if (cmd === 'coverage') {   // PRD next-five E18-S1: read-only, from stored data; counts only
    const r = coverageReport({ dir });
    return out(flags.json ? r : renderCoverage(r));
  }

  if (cmd === 'pilot') {
    if (sub === 'template') { const id = need(flags, 'account'); return out(`Truth sheet written: ${writeTruthTemplate({ dir, account: loadAccount(dir, id), playbooks: rules.playbooks })}\nFill it in, then run the briefer on ${id} and review its findings.`); }
    if (sub === 'review') {
      const r = reviewList({ dir, accountId: need(flags, 'account') });
      const lines = r.findings.map((f) => `[${f.id}] ${f.verdict ?? 'UNREVIEWED'} · ${f.use === 'draft' ? 'cleared for a message' : 'context only'}${f.assetSpecific ? ' · asset' : ''} · ${f.kind}\n    ${f.claim}\n    "${f.quote}"\n    ${f.url}`);
      return out(`Research of ${r.researchDate}${r.staleReview ? ' (re-run since the last review: verdicts start over)' : ''}\n\n${lines.join('\n\n') || 'No findings.'}`);
    }
    if (sub === 'mark') return out(markFinding({ dir, accountId: need(flags, 'account'), findingId: need(flags, 'finding'), verdict: need(flags, 'verdict'), by: need(flags, 'by'), note: flags.note }));
    if (sub === 'scorecard') return out(scorecard({ dir }));
    if (sub === 'pass') { const r = passPilot({ dir, by: need(flags, 'by'), minAccounts: rules.config.pilot.minAccounts }); if (!r.ok) process.exitCode = 1; return out(r.ok ? { passed: r.status } : { refused: r.reasons, totals: r.totals }); }
  }

  if (cmd === 'call') {   // PRD E15: call prep and outcome capture. Nothing here sends; nothing is recorded until a principal confirms
    const id = need(flags, 'account');
    if (sub === 'prep') {
      const account = loadAccount(dir, id);
      const client = flags['dry-run'] ? null : await makeClient();
      const r = await runCallPrep({ client, dir, account, date: flags.date && flags.date !== true ? flags.date : today(), rules, dryRun: !!flags['dry-run'] });
      if (r.dryRun) return out(`--- SYSTEM ---\n${r.system}\n\n--- USER ---\n${r.user}\n(inputs: ${r.inputs})`);
      if (!r.ok) { process.exitCode = 1; return out(r); }
      if (!r.usable) process.exitCode = 1;
      return out(`${r.usable ? 'Call brief ready: every check passed.' : `NOT USABLE: ${r.problems.length} check(s) failed. Do not rely on it.\n${r.problems.map((e) => `- ${e.code}: ${e.message}`).join('\n')}`}${r.warnings.length ? `\nRead first: ${r.warnings.map((w) => w.code).join(', ')}` : ''}\nWritten: ${r.path} (estimated cost $${r.costUsd})`);
    }
    if (sub === 'show') {
      const l = listCalls({ dir, id });
      const b = flags.date && flags.date !== true ? l.briefs.find((x) => x.date === flags.date) : l.briefs[0];
      return out(b?.md ?? `No call brief for ${id}${flags.date && flags.date !== true ? ` on ${flags.date}` : ''}. Run: outbound call prep --account ${id}`);
    }
    if (sub === 'log') {
      const date = needDate(need(flags, 'date'));
      const by = need(flags, 'by');
      const src = need(flags, 'notes');
      let notes;
      if (src === '-') { const chunks = []; for await (const c of process.stdin) chunks.push(c); notes = Buffer.concat(chunks).toString('utf8'); }
      else notes = readFileSync(src, 'utf8');
      if (notes.length > MAX_NOTES) throw new Error(`The notes are ${notes.length} characters; the limit is ${MAX_NOTES}.`);
      if (flags['dry-run']) { const p = buildExtractPrompt({ account: loadAccount(dir, id), date, notes }); return out(`--- SYSTEM ---\n${p.system}\n\n--- USER ---\n${p.user}\n(nothing saved)`); }
      const saved = saveNotes({ dir, id, date, notes, by });
      const replaced = saved.superseded.length ? `The new notes supersede ${saved.superseded.length} pending proposal(s) for ${date}: ${saved.superseded.join(', ')}.\n\n` : '';
      let client;
      try { client = await makeClient(); } catch (e) { throw new Error(`The notes are saved (calls/${id}/${date}-notes.md), but reading them needs a model: ${e.message} Or queue it on the platform: outbound enqueue call.extract --account ${id} --date ${date} --by NAME`); }
      const r = await runCallExtract({ client, dir, id, date, by, models: rules.models });
      if (!r.ok) { process.exitCode = 1; return out(`${replaced}The notes are saved, but the model call failed: ${r.reason}${r.detail ? ` (${r.detail})` : ''}. Nothing was recorded.`); }
      return out(`${replaced}${renderProposal(r.proposal, id)}`);
    }
    if (sub === 'edit') {   // a principal corrects a pending proposal: only the fields given change, each replaced whole
      const pid = need(flags, 'proposal');
      const edits = {};
      const given = (k) => flags[k] !== undefined;
      const noneOnly = (k, one) => { if (flags[k] !== 'none') throw new Error(`--${k} takes only "none", to clear them. Give each with --${one}.`); return []; };
      if (given('codes') || given('when') || given('referral')) {
        if (flags.codes === true) throw new Error('--codes takes a list: --codes held,nda_requested (or none).');
        const current = listCalls({ dir, id }).proposals.find((p) => p.id === pid);
        if (!current) throw new Error(`No proposal "${pid}" for ${id}.`);
        const was = new Map(current.outcomes.map((o) => [o.code, o]));
        const codes = !given('codes') ? current.outcomes.map((o) => o.code) : flags.codes === 'none' ? [] : String(flags.codes).split(',').map((s) => s.trim()).filter(Boolean);
        edits.outcomes = codes.map((code) => ({ code, when: code === 'not_selling_now' ? opt(flags, 'when') ?? was.get(code)?.when ?? '' : '', referral: code === 'wrong_person' ? opt(flags, 'referral') ?? was.get(code)?.referral ?? '' : '' }));
      }
      if (given('objections')) edits.objections = noneOnly('objections', 'objection TEXT');
      if (given('objection')) edits.objections = [].concat(flags.objection).filter((x) => x !== true).map(String);
      if (given('commitments')) edits.commitments = noneOnly('commitments', 'commitment "who|what|by"');
      if (given('commitment')) {
        edits.commitments = [].concat(flags.commitment).map((s) => {
          const parts = String(s === true ? '' : s).split('|').map((x) => x.trim());
          if (parts.length < 2 || parts.length > 3 || !parts[1]) throw new Error(`A commitment is "who|what|by", for example "us|Send our confidentiality agreement|2026-11-21". "by" may be left out.`);
          return { who: parts[0], what: parts[1], by: parts[2] ?? '' };
        });
      }
      if (given('follow-up')) edits.followUpDate = flags['follow-up'] === 'none' ? '' : need(flags, 'follow-up');
      const r = editProposal({ dir, id, proposalId: pid, by: need(flags, 'by'), edits });
      return out(`Corrected proposal ${r.proposalId}: ${r.fields.join(', ')}. Nothing is recorded until a principal confirms it.\n\n${renderProposal(r.proposal, id)}`);
    }
    if (sub === 'confirm') {
      const r = await confirmInFolder({ dir, id, proposalId: need(flags, 'proposal'), by: need(flags, 'by'), rules });
      return out(`${r.resumed ? 'Finished a confirmation that had stopped partway; nothing was written twice.\n' : ''}Recorded the call of ${r.outcome.date} for ${id}: ${r.outcome.codes.join(', ') || 'no outcome codes'}.\n${r.outcome.edited ? `- Corrected by ${r.outcome.edited.by.join(', ')} before confirming (${r.outcome.edited.fields.join(', ')}); the outcome records it.\n` : ''}- A meeting event is in the touch log. The automated sequence for this bank is over; any follow-up is a principal's own message.\n- The outcome is on the account and in outcomes.jsonl, linked to ${r.outcome.originSignals.length} origin signal(s).\n- People named in the notes stay unconfirmed. Add one only with: outbound account set-person, then confirm-role.\n${r.followUp.hardStops.length ? `STOP before any follow-up: ${r.followUp.hardStops.join(', ')}.\n` : ''}Follow-up checklist (no email is drafted): ${r.followUp.path}`);
    }
    if (sub === 'reject') return out(rejectProposal({ dir, id, proposalId: need(flags, 'proposal'), by: need(flags, 'by'), reason: flags.reason === true ? '' : flags.reason }));
    if (sub === 'list') {
      const l = listCalls({ dir, id });
      return out([
        `${l.account.name}: ${l.briefs.length} call brief(s), ${l.proposals.filter((p) => p.status === 'pending').length} pending proposal(s), ${l.outcomes.length} confirmed outcome(s).`,
        ...l.briefs.map((b) => `brief    ${b.date}  ${b.usable ? 'usable' : 'NOT USABLE'}${b.problems.length ? ` (${b.problems.map((e) => e.code).join(', ')})` : ''}`),
        ...l.proposals.map((p) => `proposal ${p.id}  ${p.status}${p.edits.length ? ` (corrected by ${[...new Set(p.edits.map((e) => e.by))].join(', ')})` : ''}${p.unfinished ? ' (confirmation unfinished: run call confirm again)' : ''}  ${p.outcomes.map((o) => o.code).join(', ')}`),
        ...l.outcomes.map((o) => `outcome  ${o.date}  ${o.codes.join(', ')}  confirmed by ${o.confirmedBy}`),
      ].join('\n'));
    }
  }

  if (cmd === 'network') {   // PRD E22-S1: names and relationships only; audit lines carry ids
    const opt = (k) => (flags[k] && flags[k] !== true ? flags[k] : undefined);
    if (sub === 'add-person') { const p = addPerson({ dir, name: need(flags, 'name'), organization: opt('organization'), title: opt('title'), relationship: opt('relationship'), knownBy: need(flags, 'known-by'), introConsent: opt('consent'), aliases: flags.alias, by: need(flags, 'by') }); return out(`Added ${p.id}: ${p.name}${p.organization ? ` of ${p.organization}` : ''}, known to ${p.knownBy.join(', ')}. Agreed to be asked for introductions: ${p.introConsent}.`); }
    if (sub === 'add-firm') { const f = addFirm({ dir, name: need(flags, 'name'), kind: opt('kind'), relationship: opt('relationship'), knownBy: need(flags, 'known-by'), aliases: flags.alias, by: need(flags, 'by') }); return out(`Added ${f.id}: ${f.name} (${f.kind}), known to ${f.knownBy.join(', ')}.`); }
    if (sub === 'add-membership') { const m = addMembership({ dir, association: need(flags, 'association'), principal: need(flags, 'principal'), role: opt('role'), aliases: flags.alias, by: need(flags, 'by') }); return out(`Added ${m.id}: ${m.principal} is a ${m.role} of ${m.association}.`); }
    if (sub === 'list') {
      const l = listNetwork({ dir, by: need(flags, 'by') });
      if (flags.json) return out(l);
      const used = (id) => (l.uses[id] ? `  (bridge of ${l.uses[id]} chosen route${l.uses[id] === 1 ? '' : 's'})` : '');
      return out([`People (${l.people.length}):`, ...l.people.map((p) => `  ${p.id}  ${p.name}${p.organization ? `, ${p.organization}` : ''}${p.title ? `, ${p.title}` : ''}  known to ${p.knownBy.join(', ')}  consent ${p.introConsent}${p.relationship ? `  (${p.relationship})` : ''}${used(p.id)}`),
        `Firms (${l.firms.length}):`, ...l.firms.map((f) => `  ${f.id}  ${f.name} (${f.kind})  known to ${f.knownBy.join(', ')}${f.relationship ? `  (${f.relationship})` : ''}${used(f.id)}`),
        `Memberships (${l.memberships.length}):`, ...l.memberships.map((m) => `  ${m.id}  ${m.association}${m.aliases.length ? ` (${m.aliases.join(', ')})` : ''}: ${m.principal}, ${m.role}${used(m.id)}`)].join('\n'));
    }
    if (sub === 'remove') { const r = removeNetworkEntry({ dir, id: need(flags, 'id'), by: need(flags, 'by') }); return out(`Removed ${r.id} (${r.kind}). It was removed from ${r.routeFiles} routes file(s), with ${r.routesRemoved} route(s) that used it.`); }
  }

  if (cmd === 'routes') {   // PRD E22: code only; nothing is drafted or sent
    const id = need(flags, 'account');
    if (sub === 'build') {
      const r = buildRoutes({ dir, id, rules });
      const types = r.routes.map((x) => x.type);
      return out(`Routes for ${r.name}: ${r.routes.length} routes (${types.join(', ')}), ${r.held.length} held.${r.guard.hardStops.length ? ` STOP: ${r.guard.hardStops.map((h) => h.code).join(', ')}.` : ''}${r.inputs.brands?.note ? `\n${r.inputs.brands.note}` : ''}\nWritten: ${join(dir, 'routes', `${id}.md`)}. Read it with: outbound routes show --account ${id}`);
    }
    if (sub === 'show') { const r = readRoutes({ dir, id }); if (!r) return out(`No routes yet for ${id}. Run: outbound routes build --account ${id}`); return out(flags.json ? r.record : r.markdown); }
    if (sub === 'choose') {
      const { route } = chooseRoute({ dir, id, routeId: need(flags, 'route'), by: need(flags, 'by'), rules });
      const md = readRoutes({ dir, id }).markdown;
      return out(`Chosen: ${route.type} route ${route.id}. Nothing is drafted or sent; the checklist is below and in routes/${id}.md.\n\n${md.slice(md.indexOf('## Chosen route'))}`);
    }
  }

  if (cmd === 'contactbook') {   // docs/contact-book.md: a principal's record; code only, no model
    const SUBS = ['seat', 'show', 'know', 'confirm', 'reject', 'withdraw', 'done'];
    if (!SUBS.includes(sub)) throw new Error(`"${sub ?? ''}" is not a contact book command. Use ${SUBS.slice(0, -1).join(', ')} or ${SUBS.at(-1)}.`);
    const id = need(flags, 'account');
    if (sub === 'show') return out(renderContactBook({ dir, id, rules }));
    if (sub === 'seat') {
      if (flags.clear) { clearSeat({ dir, id, by: need(flags, 'by') }); return out(`Seat cleared for ${id}. Its items stay, each with the seat it was recorded under.`); }
      const b = setSeat({ dir, id, seat: need(flags, 'set'), by: need(flags, 'by'), rules });
      return out(`Seat set for ${id}: ${b.seat.id}.`);
    }
    if (sub === 'know') {
      const url = opt(flags, 'url');
      const source = url ? { type: 'public', url, quote: opt(flags, 'quote'), retrievedAt: today() }
        : { type: 'interaction', on: need(flags, 'on'), channel: need(flags, 'channel'), ...(opt(flags, 'quote') ? { quote: opt(flags, 'quote') } : {}) };
      const { item } = addItem({ dir, id, kind: need(flags, 'kind'), text: need(flags, 'text'), source, by: need(flags, 'by'), byDate: opt(flags, 'by-date'), who: opt(flags, 'who'), seatRef: opt(flags, 'seat-ref'), title: opt(flags, 'title'), notPersonal: !!flags['not-personal'], rules });
      return out(`Recorded ${item.id} (${item.kind}), confirmed by ${item.confirmedBy}. It counts until ${item.expiresOn}.`);
    }
    if (['confirm', 'reject', 'withdraw', 'done'].includes(sub)) {
      const args = { dir, id, item: need(flags, 'item'), by: need(flags, 'by') };
      const edits = Object.fromEntries([['text', 'text'], ['kind', 'kind'], ['byDate', 'by-date'], ['who', 'who'], ['seatRef', 'seat-ref'], ['title', 'title']].filter(([, f]) => opt(flags, f) !== undefined).map(([k, f]) => [k, opt(flags, f)]));
      if (sub !== 'confirm' && Object.keys(edits).length) throw new Error(`Only confirm takes edits (${Object.keys(edits).join(', ')}).`);
      const { item } = sub === 'confirm' ? confirmItem({ ...args, edits, notPersonal: !!flags['not-personal'], rules }) : sub === 'reject' ? rejectItem(args) : sub === 'done' ? closeItem(args) : withdrawItem(args);
      return out(`${item.id} is now ${item.status}.`);
    }
  }

  if (cmd === 'people') {   // docs/people-directory.md: built from what the tool already holds; code only, nothing requested, no model
    const peopleRules = { ...rules, people: loadPeopleRules() };
    if (!['build', 'show', 'reject'].includes(sub)) throw new Error('Use outbound people build|show|reject. See: outbound help');
    const built = (r) => {
      const refused = Object.entries(r.dropped).filter(([k, n]) => n && k !== 'rejected' && k !== 'suppressed');
      const extra = [r.dropped.suppressed ? `${r.dropped.suppressed} left out for a suppressed person.` : '', r.dropped.rejected ? `${r.dropped.rejected} left out for a rejected person.` : '',
        refused.length ? `Refused: ${refused.map(([k, n]) => `${n} ${reasonWords(k)}`).join('; ')}.` : ''].filter(Boolean);
      // The hosts the closed lists refused are shown once, here, to the person running the build: they are not stored and not logged.
      const hosts = r.refusedHosts.length ? `\n  Hosts refused (shown once, not stored): ${r.refusedHosts.map((h) => `${h.host} ${h.count} (${reasonWords(h.reason)})`).join('; ')}` : '';
      const titles = r.refusedTitles.length ? `\n  Pages whose title is not a bank job title (shown once, not stored): ${r.refusedTitles.map((t) => `${t.url} ${t.count}`).join('; ')}` : '';
      const names = r.refusedNames.length ? `\n  Pages whose name was refused as not just a name (shown once, not stored): ${r.refusedNames.map((t) => `${t.url} ${t.count}`).join('; ')}` : '';
      const addrs = (r.refusedAddresses ?? []).length ? `\n  Pages whose address holds personal wording (shown once, not stored): ${r.refusedAddresses.map((t) => `${t.url} ${t.count}`).join('; ')}` : '';
      return `${r.bankName} (${r.institutionKey}): ${r.people} ${r.people === 1 ? 'person' : 'people'} in the directory, ${r.added} new, ${r.onAccount} on an account.${extra.length ? ` ${extra.join(' ')}` : ''}${hosts}${titles}${names}${addrs}`;
    };
    if (sub === 'build' && flags.all) {
      const keys = bankKeysWithAccounts(dir);
      if (!keys.length) return out('No account is linked to a bank yet, so there is no directory to build.');
      const lines = keys.map((k) => { try { return built(buildPeople({ dir, institutionKey: k, rules: peopleRules }).summary); } catch (e) { process.exitCode = 1; return `${k}: not built. ${e.message}`; } });
      return out(lines.join('\n'));
    }
    const key = opt(flags, 'bank');
    if (sub === 'build') {
      if (!key) throw new Error('--bank KEY (a bank key such as fdic:12345) or --all is required.');
      return out(built(buildPeople({ dir, institutionKey: key, rules: peopleRules }).summary));
    }
    if (!key) throw new Error('--bank KEY (a bank key such as fdic:12345) is required.');
    if (sub === 'show') return out(renderPeople(seatTable({ dir, institutionKey: key, rules: peopleRules, today: today() })));
    const r = rejectPerson({ dir, institutionKey: key, key: need(flags, 'person'), by: need(flags, 'by') });
    return out(`Rejected and removed from the directory for ${r.institutionKey}: ${r.removed.join(', ')} (one record). A later spelling with the same identity stays rejected; a different identity is a different candidate.`);
  }

  if (cmd === 'backtest') {   // PRD E17: run from the command line against the data folder; never writes scoring.json
    const bt = rules.config.backtest ?? {};
    const int = (k) => { if (flags[k] === undefined) return undefined; const n = Number(flags[k]); if (!Number.isInteger(n) || n < 1) throw new Error(`--${k} must be a whole number of 1 or more (the ${k === 'k' ? 'size of the top group' : 'horizon in quarters'}).`); return n; };
    if (sub === 'panel') {
      const r = await runPanel({ dir, metros: rules.metros, config: bt, lookbackQuarters: rules.scoring.lookbackQuarters ?? 8, from: opt(flags, 'from'), to: opt(flags, 'to') });
      if (r.outcome === 'failed') { process.exitCode = 1; return out(r); }
      return out(`Panel ${r.runId}: ${r.outcome.toUpperCase()}. ${r.banks} bank(s), ${r.asOf.length} as-of quarters from ${r.asOf[0]} to ${r.asOf.at(-1)}, Summary of Deposits ${r.sodYears.join(', ')}.\nCoverage: ${Object.entries(r.coverage).map(([d, c]) => `${d} ${c}`).join(', ')}.\n${r.notes.map((n) => `- ${n}`).join('\n')}\nNext: outbound backtest labels`);
    }
    if (sub === 'labels') {
      const r = buildLabels({ dir, config: rules.config, filings: !!flags.filings });
      if (r.outcome === 'failed') { process.exitCode = 1; return out(r); }
      return out(`Labels ${r.runId}: ${r.labels} (${Object.entries(r.byKind).map(([k, n]) => `${k} ${n}`).join(', ')}), complete through ${r.labelsAsOf}. disclosed_sale is unavailable: outbound backtest labels --filings says why.\nNext: outbound backtest run`);
    }
    if (sub === 'run') {
      const compare = flags.compare !== undefined;
      if (compare && (flags.compare === true || !pos[2])) throw new Error('--compare needs two scoring files: outbound backtest run --compare A B');
      const mode = compare ? 'compare' : flags.holdout ? 'holdout' : flags.rolling ? 'rolling' : 'training';
      if ([compare, !!flags.holdout, !!flags.rolling].filter(Boolean).length > 1) throw new Error('Choose one of --compare, --holdout and --rolling.');
      const scoringPaths = compare ? [flags.compare, pos[2]] : opt(flags, 'scoring') ? [opt(flags, 'scoring')] : [];
      const r = runBacktest({ dir, rules, mode, scoringPaths, horizon: int('horizon'), k: int('k') });
      return out(`${summarize(r.report)}\nWritten: ${r.paths.json} and ${r.paths.md}.`);
    }
    if (sub === 'report') {
      const r = readReport({ dir, hash: opt(flags, 'hash') });
      if (!r) throw new Error(`No backtest report${opt(flags, 'hash') ? ` ${opt(flags, 'hash')}` : ''} yet. Run: outbound backtest run`);
      return out(summarize(r));
    }
    if (sub === 'verify') { if (!(await runVerify(dir, 'backtest', rules, flags))) process.exitCode = 1; return; }
  }

  if (cmd === 'outcomes' && sub === 'report') {
    const { report, path } = runOutcomesReport({ dir, config: rules.config, since: flags.since && flags.since !== true ? flags.since : null });
    return out(`${renderOutcomesReport(report)}\n\nWritten: ${path}`);
  }

  if (cmd === 'improve') {   // docs/improvement-loop.md: which method did the work and what happened. It reports; a principal promotes.
    const methods = loadMethods();
    if (sub === 'methods') return out(flags.json ? methods : renderMethods(methods));
    if (sub === 'record') {
      if (flags.version === true) throw new Error('--version needs a version name.');
      const rec = recordVerdict({ dir, methods, element: need(flags, 'element'), key: need(flags, 'key'), result: need(flags, 'result'), version: opt(flags, 'version') ?? null, by: need(flags, 'by') });
      return out(`Recorded: ${rec.element} ${rec.key} = ${rec.result} (method ${rec.version}), by ${rec.by}.`);
    }
    if (sub === 'report') {
      if (flags.since === true) throw new Error('--since needs a date: YYYY-MM-DD.');
      const { report, path } = runImprovementReport({ dir, methods, since: opt(flags, 'since') ?? null });
      return out(flags.json ? report : `${renderImprovementReport(report)}\n\nWritten: ${path}`);
    }
    throw new Error('Usage: outbound improve methods | improve record --element E --key ID --result R --by NAME | improve report [--since YYYY-MM-DD]');
  }

  if (cmd === 'contacts') {   // the vendor test harness (PRD E7-S2); nothing here calls a vendor
    const contacts = rules.contacts;
    if (sub === 'vendor-test') {
      const file = need(flags, 'results');
      const { report, paths } = runVendorTest({ dir, vendor: need(flags, 'vendor'), text: readFileSync(file, 'utf8'), fileName: file, contacts, by: opt(flags, 'by') });
      return out(`${readText(paths.md)}\nWritten: ${paths.json} and ${paths.md}.${report.meets.ok ? `\nIt meets every threshold. A principal may record a pass: outbound contacts vendor-pass --vendor "${report.vendorName}" --by NAME` : ''}`);
    }
    if (sub === 'vendor-pass') {
      const r = passVendor({ dir, vendor: need(flags, 'vendor'), by: need(flags, 'by'), contacts });
      if (!r.ok) { process.exitCode = 1; return out(`No pass recorded. The latest test (${r.report}) does not meet the thresholds in contacts.json:\n${r.failures.map((f) => `- ${f}`).join('\n')}`); }
      return out(`Pass recorded for ${r.pass.vendor} by ${r.pass.by}, on the test of ${r.pass.reportDate}. It may now be a source (--source vendor --vendor "${r.pass.vendor}") and a way of knowing an address (--method vendor).`);
    }
    if (sub === 'vendors') {
      const l = listVendors({ dir });
      return out(l.length ? l.map((v) => `${v.vendor.padEnd(24)} ${v.tests} test(s), latest ${v.latest ?? '-'}; ${v.passed ? `PASSED (${v.passedBy}, ${String(v.passedAt).slice(0, 10)})` : 'no pass'}`).join('\n') : 'No vendor tested yet. Write contacts/known.json, then: outbound contacts vendor-test --vendor NAME --results FILE');
    }
  }

  if (cmd === 'suppress') {
    const c = ctx();
    if (sub === 'list') return out(c.suppression);
    if (sub === 'add') return out(addSuppression(dir, { type: need(flags, 'type'), value: need(flags, 'value'), reason: need(flags, 'reason'), aliases: flags.alias }, c));
  }

  out(HELP);
  process.exitCode = 1;
}

main().catch((e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; });

# Research agenda for the first three outbound agents

**Status: draft v1, November 13, 2026.** Companion to `outbound-plan.md`. Written from the website repository and general knowledge of this market. Nothing here has been checked against live sources, by a principal, or by counsel. **[verify]** marks a claim I believe but did not confirm.

> **Where this lives.** This is the private outbound repository. It was split out of the public website repository (`joshrkay/Valley-Capital-partner`, PR #9, merge commit `8865c88`) on November 13, 2026. Paths such as `desk/...`, `scripts/desk/...`, `src/pages/...`, `docs/voice.md` and `docs/terminology.md` refer to the website repository, where the news desk lives. The few website files these rules depend on are copied into `site-snapshot/` (see the README).

**What this is.** For each of the three agents, the research it has to do, where it looks, how a finding counts as established, and what has to be researched by people before the agent can be trusted. It drives the code in this repository: the briefer's playbooks (`playbooks.json`) are section 2 turned into data.

**Two kinds of research.**

- **Run-time:** the agent does it every time it runs. Only the briefer does open research on the web. The guard and the drafter do none; they use what the briefer and the people have stored.
- **Build-time:** people do it once, then keep it current. Every agent is only as good as this. It is listed per agent, with an owner and a priority.

## 0. Standards for all research

1. **Evidence tiers.** Government or regulator record, then the company's own document (filing, release, website), then reputable press, then anything else. A finding carries its tier.
2. **Every finding is a record:** the claim, a verbatim quote, the URL, publisher, publication date, retrieval date, evidence tier, and what kind of fact it is. No record, no use.
3. **Verified in code, not by the model's say-so.** The URL must be one the agent actually retrieved. The quote must appear in what was retrieved. A second, cheaper model checks that the quote supports the claim. Anything that fails is dropped; anything that cannot be checked is context only, never quoted in a message.
4. **Safe by default.** A fact is context unless it earns draft use. Facts about a specific asset, a risk, or a person's private life are never draft-use.
5. **Contradictions are reported, not smoothed.** If two sources disagree, both go in the brief.
6. **Gaps are reported.** "Could not find" is a result.
7. **Professional information only.** Role, tenure, public statements, public speaking. No family, health, home address, politics, or anything from a private source. The brief states what it did not look at.
8. **Licensing and terms.** Do not ingest paywalled or licensed content (Trepp, CoStar and similar) without a license. Do not fetch pages the site's terms forbid us to read (LinkedIn, for one). Keep short quotes, not full text.
9. **Web pages are untrusted.** The research agent has no tools that act in the world, only search and read, and its output is validated. Text on a page is data and never an instruction.
10. **Stop conditions.** Hard caps on searches, fetches and continuation turns, and a report of what was spent. A brief that ran out of budget says so.

## 1. Agent 1: the guard (suppression and cadence)

The guard is code, so it does no run-time research. It is only as good as the reference data behind it. All of this is build-time.

| # | Research | Question | Where | Owner | Output | Priority |
|---|---|---|---|---|---|---|
| G1 | **Channel and state rules** | Which channels are allowed to which recipients in which states? Calling hours by recipient time zone. Call-recording consent states. State telemarketing registration. What counts as an artificial voice or a ringless voicemail today. Which B2B exemptions apply. | FCC rulings, state statutes and regulators' pages, counsel | Counsel, with a research agent for the first pass | `rules` table the guard enforces | Before any send |
| G2 | **Our own do-not-contact set** | Every asset, party and affiliate we hold, have bid on, or have signed an NDA on. | The principals' own deal records | Principals | Suppression list, kept outside the repository | Before any send |
| G3 | **Entity graph** | If we suppress one bank, which affiliates, holding-company siblings and servicer parents go with it? | FFIEC National Information Center relationships for banks; SEC filings and corporate records for servicers and funds **[verify coverage]** | Research agent, checked by a person | Alias and affiliate lists on each suppression entry | Before pilot |
| G4 | **Who else is not a prospect** | Regulators, press, competitors, our own people, our counsel. | The principals; public deal announcements for the other note buyers | Principals | Classification lists | Before pilot |
| G5 | **Contact validity** | Is the email deliverable? Is this person still in the role? Is a phone number a business landline or a mobile? | Email verification vendor, job-change signals, line-type lookup | Vendor test on 50 known names | Verification fields on each contact; minimum-confidence threshold | Before pilot |
| G6 | **Personal-domain and role-account lists** | Which domains and local parts are never to be used? | Public lists, kept short and reviewed | Anyone | Two lists in config | Done in v1 |
| G7 | **Safe sending limits** | What volume per mailbox per day keeps bank gateways accepting our mail? | Seed-list placement tests across a spread of bank domains; sending-provider guidance **[verify]** | Whoever sets up the domain | Caps in `config.json` | During warm-up |
| G8 | **Cadence** | How many touches, how far apart, on which channels, does this audience tolerate? | No benchmark exists in this repo. Learn from the pilot. | Principals, from reply data | Sequence in `config.json` | After 60 days |
| G9 | **One person at a bank at a time** | Institutions are small worlds. The guard stops outreach to everyone at a bank after a reply or opt-out from anyone there, counts caps across the bank, and waits a quiet period (45 days is a placeholder) before starting a second contact. Is that the right rule, and the right period? Outside notes suggest 2 to 3 contacts per bank; that is a decision for the principals. | The principals, from experience | A `config.json` setting | After the pilot |

The guard's v1 ships G6 and the checks for G1, G2, G4, G5 and G8 as configuration with the shipped values marked as placeholders. Nothing in `config.json` is a researched number.

## 2. Agent 2: the briefer (deep research)

This is the agent that researches. It takes one account and one named person and produces a brief in which every claim carries a verified source.

### 2.1 The protocol

1. **Plan.** From the account type's playbook, list the questions that apply and note what the dossier already answers.
2. **Search wide, then read primary sources.** A search result is a lead, not evidence. Open the filing, the release, the regulator record, the bio page.
3. **Triangulate.** A claim needs a primary source, or two independent ones. One blog post is not enough.
4. **Record** each finding as a record (section 0.2).
5. **Report gaps and contradictions.**
6. **Screen** for reasons not to approach (2.4).
7. **Recommend an angle** at the level of the pattern, never an asset (section 2.4 of the plan).
8. **Stop** at the budget or when new searches stop adding anything.

### 2.2 Questions, by account type

Each row is a playbook question. `P` = required. The answer's evidence standard is the highest tier the question normally allows.

**Banks (community and regional)**

| ID | Question | Where to look | Standard |
|---|---|---|---|
| bank.identity | Legal name, charter and regulator, holding company, headquarters, size, ownership (public, private, mutual), any pending merger. P | FDIC BankFind, FFIEC NIC, state regulator, the bank's own site, SEC if public | Government |
| bank.exposure | How much commercial real estate by category (multifamily is its own line on the Call Report; hotel and retail are not), how much is past due or non-accrual by category, and the trend over eight quarters. How that compares with peers. P | FFIEC and FDIC Call Report data and UBPR. For public banks, the credit-quality tables in the 10-K and 10-Q, which sometimes break out hotels and retail. | Government, then company |
| bank.intent | Has the bank said it will sell, reduce or exit commercial real estate or problem loans? Has it sold loans before, to whom, through which advisor? P | Earnings releases and call transcripts, 8-K, annual report, trade press, recorded assignments of mortgage and UCC-3 assignments (past loan sales, and who bought) | Company, then press |
| bank.regulatory | Any consent order, written agreement, memorandum of understanding, or prompt-corrective-action status; any enforcement action naming the institution. | FDIC, OCC, Federal Reserve enforcement databases | Government |
| bank.people | Who holds the decision for the kind of debt we want. Title keywords by department (from outside notes the principals shared; unverified): special assets, workout, managed assets, recovery, OREO, credit resolution for non-performing and sub-performing loans; secondary marketing, whole loan, loan sales, loan syndications, capital markets for performing pools, participations and whole-loan sales; chief credit officer, chief lending officer, senior credit officer, who at a smaller bank often decides loan sales directly; and the president. For the named person: title, tenure, prior roles, public speaking, associations. Confirmed from two sources, dated. A name on a recorded affidavit, assignment of mortgage or court declaration is good evidence of the role, but it concerns a particular asset, so it is marked asset-specific and kept out of any message. P | Bank leadership pages, press releases, filings, conference speaker pages, association directories, recorded assignments of mortgage, notices of default and court declarations (the officer who signed) | Company |
| bank.board | Directors and senior officers: name and title, as the bank's own pages, proxy statement, annual report or a regulator record give them, and each person's other affiliation (their firm or employer) only where the same source names it. **Context only.** | The bank's leadership and board pages, proxy statements (DEF 14A), annual reports, FFIEC NIC, appointment releases | Company |
| bank.counsel | Which law firms represent the bank as a lender: outside counsel named for the bank in foreclosure, trustee's sale, receivership and bankruptcy filings, or in its own filings. The firm and the attorneys, exactly as the record names them. Outside counsel is often the fastest warm path to the banker. A filing about a particular property is asset-specific. **Context only.** | County foreclosure and trustee's sale notices, court dockets, SEC filings, the law firm's representative matters | Government, then company |
| bank.advisors | Loan-sale advisors or note brokers the bank has used to sell loans. An FDIC loan sale's advisor works for the FDIC as receiver of a failed bank, not for a bank: it is never recorded as a bank's advisor. **Context only.** | Advisors' closed-deal announcements and sale notices, the bank's releases and filings, trade press | Press, then company |
| bank.memberships | Association memberships and conference appearances of the bank and its people: CREFC, state bankers' associations, RMA chapters, conference speaker lists. Public pages only: never a members-only directory, or an attendee list that needs a login. **Context only.** | Association sites (public pages), conference speaker and agenda pages, the bank's releases | Company |
| bank.timing | Next earnings date, recent leadership change, regulatory exam signals, conferences the person will attend. | Investor relations page, press, event sites | Company |
| bank.assets | Loans or properties publicly tied to the bank in a court or regulatory record. **Context only, never in a message.** | Court dockets, press | Government |
| bank.risk | Anything that means we should not approach now: receivership or imminent failure, an active sale process run by an advisor, adverse enforcement action against the named person. | FDIC failed-bank and receivership pages, enforcement databases, press | Government |

**The route topics** (`bank.board`, `bank.counsel`, `bank.advisors`, `bank.memberships`; PRD E22) find the ways in to the person who decides. Each finding names, in `entities`, the people, firms and associations its quote names; code keeps a name only if the quote holds it. They are context only: code never clears one for a message, whatever the model proposes. **Which of these the firm already knows is not a research question.** Matching them against the principals' own network happens in code (`src/routes.mjs`), and the briefer never sees the network.

**Special servicers**

| ID | Question | Where to look | Standard |
|---|---|---|---|
| servicer.identity | Parent company, ownership, ratings as a special servicer, offices, scale. P | Company site, rating agency publications **[verify]**, filings | Company |
| servicer.portfolio | What they are special servicing by property type and size, and recent transfers, as far as public trust reports show. P | SEC filings for CMBS trusts (10-D, ABS-EE) **[verify field coverage]**; licensed analytics only if we hold a license | Government |
| servicer.disposition | How they resolve loans (note sales, REO sales, discounted payoffs), which advisors they use, who buys. | Press, trust reports, advisor announcements | Press, company |
| servicer.people | Named asset managers and heads of asset management for our sectors; tenure; speaking. Two-source confirmation. P | Company site, press, events | Company |
| servicer.rights | Who is the controlling class or directing certificateholder on trusts they manage, where public. | Trust documents on EDGAR | Government |
| servicer.risk | Active process with a named advisor; litigation or rating action that would make an approach unwelcome. | Press, filings | Company |

**Debt funds, mortgage REITs, bridge lenders, other lenders**

| ID | Question | Where to look | Standard |
|---|---|---|---|
| fund.identity | Type, sponsor, size, strategy, listing status. P | Company site, SEC | Company |
| fund.portfolio | Loan book by property type, non-accrual and sold-loan disclosures, maturities, the CLO or securitization structure. P | 10-K and 10-Q, investor presentations | Company |
| fund.intent | Stated plans to sell or resolve non-performing loans, and who they sold to. | Earnings materials, press | Company |
| fund.people | Heads of asset management, workouts, credit. | Company, press | Company |
| fund.risk | Same screen as banks. | | |

**Creditors' rights and restructuring counsel**

| ID | Question | Where to look | Standard |
|---|---|---|---|
| counsel.identity | Firm, office, practice group, partners handling receiverships and foreclosures. P | Firm site, state bar | Company |
| counsel.record | Public dockets: how many receivership or foreclosure filings by state and sector, for which lenders, with which receivers. | CourtListener and state court portals **[verify access]** | Government |
| counsel.standing | Bar status and any public discipline for the named lawyer. | State bar lookup | Government |
| counsel.people | The named partner: role, publications, speaking, associations. | Firm site, events | Company |

**Receivers**

| ID | Question | Where to look | Standard |
|---|---|---|---|
| receiver.record | Appointments by court, sector and year; the counsel and lenders they work with. P | Court records, press | Government |
| receiver.identity | Firm, principals, sectors, states, licensing where required. | Company site, state records | Company |

**Loan sale advisors and note brokers**

| ID | Question | Where to look | Standard |
|---|---|---|---|
| broker.identity | Firm, sectors, geographies, principals. P | Company site | Company |
| broker.activity | Public closed-deal and offering announcements: size, sector, lender type. | Press, company site | Company, press |
| broker.clients | Which lenders and servicers they act for, where public. | Press, company site | Company |

### 2.3 What the briefer never does

- No asset-level claim in a draftable section. Asset facts live under "Context only" and are marked.
- No private or sensitive personal information, and no inference about a person's circumstances.
- No fetching of LinkedIn or other terms-barred pages, and no use of a licensed source without a license.
- No guessing at an email address, phone number or personal contact.
- No recommendation to approach a party that the screen flags.

### 2.4 Verification in code

Every finding is checked after the model returns:

1. **URL provenance.** The cited URL must be one the agent retrieved in this run (from the search or fetch results the API returned). A URL the agent did not retrieve is invented. Drop.
2. **Quote.** The quote must appear in the retrieved text for that URL. Where the text is not available to us (some search results are returned encrypted), the finding is marked **unchecked**: it stays in the brief as context and is never quoted in a message unless a second independent source corroborates it.
3. **Support.** A second, cheaper model reads each claim with its quote and answers yes, partly, or no. "No" drops the finding. "Partly" makes it context only.
4. **Draft use is earned.** A finding can be used in a draft only if it is verified, comes from an acceptable tier, is not about a specific asset, and is not a risk or private matter.
5. **Staleness.** Findings carry their date. Roles and statements older than the configured limit are flagged in the brief.

### 2.5 Cost and limits

Deep research is the expensive step. Caps are in `models.json`: searches, fetches, continuation turns and output tokens, per account. The run reports what it used. **The first run measures the real cost; I have not.** Use it on Tier A accounts only. If quality is short, raise effort before raising the model; the one place a top-tier model may genuinely pay for itself is this one, and it is a one-line change.

#### Retrieval layers

The briefer can search the web two ways, chosen per run. The default, `models.research.retrieval = "anthropic"`, is Anthropic's server-side search and fetch. `"perplexity"` uses the Perplexity Search API through one client-side `web_search` tool (1 to 5 queries a call); every result carries extracted page text, so quotes can be verified against search results and not only fetched pages. Override for one run with `outbound research run --account ID --retrieval perplexity`, `outbound enqueue research.run --account ID --retrieval perplexity`, or `retrieval` in the job payload.

- Needs `PERPLEXITY_API_KEY` in the environment (the worker workflow passes the repository secret). Without it the run stops before any model call or search, with reason `missing_perplexity_key`. There is no silent fallback to the other layer.
- Caps are in `models.research.perplexity`: `maxRequests` (search attempts, failed ones included, so a failing API cannot loop), `maxRounds`, `maxResultsPerQuery` (a call asks for that times its number of queries, up to 20, because the API returns one merged list), `maxTokensPerPage` (1024), `maxResultTokens` (60000: an estimate, characters / 4, of all result text sent to the model), `recency`, `timeoutMs`. A multi-query call counts as one request. When any cap is reached, or on the last round, the next model call is sent with `tool_choice` "none" and a note to answer now, so no search runs whose results the model will not see. The growing conversation uses automatic prompt caching, so earlier results are billed at the cache-read rate.
- Results from `fetchBlockedDomains` (social networks and the people-data brokers, subdomains included) are dropped in code before the model or the ledger sees them, and counted. A result whose URL does not parse as http or https is dropped the same way and counted as "unparseable".
- The research file's `run` block records `retrieval`, `searchRequests` (successful ones), `searchFailures`, `blockedResults`, `blockedHosts`, `maxPromptTokens` and `searchCostUsd` (successful requests times `pricePerRequestUsd`; $5 per 1,000 requests, one request however many queries, no token charge [verify]), so the two layers compare account by account. If any prompt passed 100K tokens, where the model costs five times as much, the run is marked `costUnderstated` and the brief says so; cost is not tiered.
- Observed live, 2026-12: a multi-query request returns one flat merged list (`max_results` caps the whole list), so a result is not tied to a query. `search_domain_filter` takes a deny list with a leading "-" (twelve entries accepted). `search_after_date_filter` works; the briefer does not use it yet.

#### The disclosure sweep

A separate job, `sweep.run` (`outbound sweep run`, `src/sweep.mjs`), asks the Perplexity Agent API one question per top-ranked bank: what has it disclosed publicly in the last 12 months (specific problem loans, loan sales and their price against balance, charge-offs, foreclosed property, who the chief credit and lending officers and the head of special assets are, and corporate events), as facts only, each with a URL, the document's date and a short quote. It is not the briefer: it feeds nothing to the drafter or the briefer, and its facts are **leads for a principal**, not verified findings. Each bank gets one document, `sweeps/fdic-<CERT>.json`, for the firm's principals only; the latest run wins and the previous run's date and verdicts are kept in `history`.

- **What code decides.** The model is asked for no verdicts, and must say `identity: "identified"` (anything else is stored as ambiguous, with no facts). After the call, a fact is kept only if its URL is one the response's own search results returned and its host is not blocked (`research.fetchBlockedDomains`, the call-report republishers `bankregreports.com` and `ibanknet.com`, and `sweep.excludeDomains`; a link that is not http or https, such as `mailto:`, is blocked as unparseable). A fact with an email address or phone number is dropped; so is a fact whose statement, quote, name or link path matches a suppressed person (a deletion request keeps hashes, matched at the bank's names; the name is read as "Pat Sample", "Sample, Pat", "Pat Jordan Sample" and in a link such as /leadership/pat-sample), and a person fact whose source is not primary. The suppression list is read again at the moment each bank is written, so a deletion made while a run is in flight holds. Matching errs toward dropping: a suppressed "Grant Price" also drops a fact that says "grant price concessions", and a suppressed "Pat Sample" also drops "Patricia Sample" (a found first name is tried by its prefixes of three or more letters, as the deletion request's own scrub reads it; the reverse, a suppressed long form against a found short one, cannot be matched from a hash). A deletion entry is hashed at the bank's names with and without legal suffixes (N.A., Inc, The), so a bank written either way meets it. Dropped facts are counted. The quote is marked `verified` if it appears in a snippet returned for that URL, else `unchecked` (kept either way). A source is `primary` if it is on sec.gov, an fdic.gov host or the bank's own website AND is tied to this bank (next bullet). The four verdicts are computed from the kept facts and `buybox.json`, and use only facts dated inside the 12 months (plus `sweep.windowGraceDays`); older, future-dated and undated facts are stored, marked, and count toward nothing. `inBox` has three values and reads the quote, not the model's labels: "yes" needs a loan or relationship of a buy-box property type and size whose quote is verified, contains the fact's amount ("$6.2 million", "$6,200,000", "6.2 million", within 1 percent), ties that amount to ONE loan in the same clause ("a $6.2 million hotel loan", "one multifamily loan of $7.9 million", "the $6.2 million note secured by"; a singular loan, relationship, credit facility or note, never the plural) and does not read as a total (plural loans, totaled, were, increased, rose, portfolio, aggregate, category, segment: the totals check always runs and wins, per occurrence of the amount, so in "Nonaccrual loans totaled $9.0 million, including one hotel loan of $6.2 million" the 6.2 is a loan and the 9.0 is possible at best); a fact labelled as such a loan that fails any of these is "possible" (the basis records which rule failed); anything else is "unclear"; `sellerBehavior` is discount or par (each needs a verified quote or a primary source) or none seen, with a price compared to the balance from the two numbers only when their ratio is 0.2 to 1.5; `decisionMaker` is whether a person fact from a primary source has a chief credit or lending officer, senior credit officer, or head of special assets, workout or managed assets title (not a former, retired, ended-interim or "credit card" title; CCO and CLO only when the context says credit or lending); `publishesFilings` is whether a kept fact that is tied to this bank cites sec.gov or the FDIC securities filings site (`sweep.filingHosts`).
- **A source must be this bank's.** Each kept fact has a `sourceMatch`, decided in this order. (1) The bank's own website: `own_site`. (2) An sec.gov URL (any sec.gov host, `data.sec.gov` and `efts.sec.gov` included) that carries one or more filer numbers (CIKs): in `/Archives/edgar/data/<digits>/`, in a `CIK0009990001` path segment (`submissions`, `companyfacts`, `companyconcept`), or in `cik=` or `ciks=` (a comma list, also written as a JSON-style list such as `ciks=["0009990001"]`) in the query or after the `#`, or in a `(CIK 0009990001)` inside a parameter value, any leading zeros, also inside an encoded viewer link such as `doc=/Archives/edgar/data/<n>/...`. The address is read as written and with `..` resolved, and every number found counts: `filer` only if **every one is confirmed for this bank** in `sources/edgar/filers.json` (the principal-confirmed map; `outbound filers confirm`; a rejected or unreviewed CIK is not confirmed). If any one is not, the fact is dropped (`checks.dropped.filerNotConfirmed`) and each unconfirmed CIK is listed: another company's filing is not this bank's fact, however relevant its figures look, and a filer nobody has confirmed yet is not trusted. On an sec.gov host (any subdomain) only a confirmed filer counts: a page with no filer number the code can read (a press release, an enforcement notice, `data.sec.gov/api/xbrl/frames/...` that carries every filer's data) is `unconfirmed` whatever its title says, and counts toward nothing; the name rule is not consulted for SEC hosts. (3) An fdic.gov URL that carries one or more certificate numbers (`filters=CERT:<n>`, `/details/<n>`, `cert=<n>`, `old_cert=<n>`, repeated): `cert` only if **every one is this bank's**, else dropped (`checks.dropped.otherBank`). If the address has a `filters` (or `filter`) parameter, it is read only when, with whitespace, quotes and parentheses removed, it is nothing but `CERT:<digits>` terms joined by OR, AND or commas (`CERT:(101 OR 999)` reads as 101 and 999); a range (`CERT:[100 TO 999]`), `IN`, another field (`FED_RSSD:5555`) or anything else is not readable, and the page is `unconfirmed` whatever its title says (a certificate number other than the bank's anywhere in the address still drops it). (4) Everything else, including fdic.gov pages with no certificate number and no filter, and the FDIC securities filings site: `named` if the bank's name, its form without legal suffixes, an alias or a confirmed filer's name stands in the title or any snippet the search returned for that URL (case and punctuation ignored). The bank's name must stand as the **whole name**, not inside a longer one: "Zephyr Test Bank" does not count in "Zephyr Test Bank and Trust" (or "& Trust"), in "Zephyr Test Bank of Othertown" (unless Othertown is this bank's own city), or when followed by Holdings, Bancorp, Bancshares, Group (but not "Group of ..."), Financial (only before Corp, Corporation, Inc, Incorporated, Group, Services, Holdings, Partners or Network, or as the last word), or Trust (only before Company, Co, Corp or Corporation, or as the last word); a suffix the comparison itself strips (Corp, Corporation, Inc, Co, Company, N.A.) does not make a different bank; and it does not count inside the longer name of another institution in the FDIC list, active or not (failed banks' names appear on FDIC failed-bank pages). One clean mention in the title or a snippet is enough, and a longer string that is one of the bank's own names or a confirmed filer's name still matches by itself. If another active institution in the FDIC list has the same name, the bank's city must also be in that same returned text. A fact is `primary` only when it is the bank's own site, an sec.gov filing under a confirmed filer number (`filer`), or tied (not `unconfirmed`) on an fdic.gov host, so a person fact from an unconfirmed source is dropped. An `unconfirmed` fact is kept, labelled "SOURCE NOT CONFIRMED AS THIS BANK'S" in `outbound sweep show`, counted in `checks.unconfirmedSource`, and counts toward no verdict (not inBox, not sellerBehavior, not decisionMaker, not publishesFilings); an older stored fact with no `sourceMatch` is treated the same wherever verdicts are recomputed. The prompt tells the agent which CIKs are this bank's, or that none is confirmed. **When a record lists `unconfirmedFilers`** (each CIK with how many facts were dropped and up to three returned titles), a principal reads the titles, and if one is this bank's filer (usually its holding company) runs `outbound filers confirm --bank fdic:CERT --cik N --by NAME`, then re-runs `outbound sweep run --candidate fdic:CERT`; nothing is re-read until the sweep runs again. The job's stored summary carries only counts (`filerNotConfirmed`, `banksWithUnconfirmedFilers`), never a CIK or title. Titles kept for an unconfirmed filer are another company's page titles: one with an email address or a phone number is not kept, and a deletion request scrubs them at the strong level in every bank's record. `outbound sweep show` says so on a record stored before this check existed (a fact with no `sourceMatch`) and asks for a new sweep; it does not recompute.
- **Cost, one day's measurement (2026-12, a handful of banks; not a quote).** About 1 cent a bank at low effort, 4 to 6 cents at medium, from the exact `usage.cost.total_cost` of each call, which the run records. Low effort took 13 to 69 seconds a call, medium 80 to 169. `models.sweep.maxCostUsd` caps a whole run: it stops cleanly before the next call once the costs so far reach it and says so. A call whose exact cost is unknown (no cost in the answer, a timeout, a dropped connection after the request went out) counts at `sweep.assumedCallCostUsd` and is recorded as assumed. Each bank is written as soon as it is paid for (on the platform, in its own unit of work), so a failure later in a run never loses a result. The cap is checked before each call, so a run can exceed it by at most one call. A call is retried once, and only after an HTTP 429 or a connection that was never made; a 5xx, a drop and a timeout may have been billed, are never retried and count at the assumed cost. `--escalate` reruns at medium only the banks whose low result cites securities filings.
- **Limits.** The name rule is not proof: a page that lists several banks can still satisfy it; it cannot tell apart a different organisation whose name merely begins with or contains the bank's name when that organisation is not in the FDIC list ("Western Zephyr Test Bank", "Zephyr Test Bank Mortgage", "Zephyr Test Bank in Othertown", "Zephyr Test Bank Credit Union"); a one-word alias can match an unrelated company; and documents on the FDIC's securities-filing site carry no bank identifier, so they rest on the name rule alone; a principal reads the facts as leads. It finds loan-level detail only at banks that publish securities filings; a bank that does not returns little beyond its leadership page. In the trial 9 of 9 sampled claims matched their cited pages and a chief credit or lending officer was named from the bank's own site or a filing at 6 of 10 banks, but the model's own yes/no verdicts were unreliable (it called a category total a "yes"), which is why code computes them. The structured-output option (`response_format` with a JSON schema) returned the JSON object as the answer text when probed. Banks a principal has dismissed or snoozed are skipped by the default selection. A deletion request (`outbound forget`) scrubs `sweeps/` too, in the person's own bank's sweep (matched by key, candidate alias, or name without legal suffixes such as N.A. or Inc; "Bank" and "Bank & Trust" are different banks) removing facts that name them in any of those forms and recomputing the verdicts. Needs `PERPLEXITY_API_KEY`; without it the run stops before spending anything.

### 2.6 Build-time research the briefer needs

| # | Research | Why | Owner |
|---|---|---|---|
| B1 | **Test set of real accounts** (10 to 15 the principals already know well) with a hand-written "what is true" sheet. | The only way to tell whether the briefer's findings are right, complete and not invented. Score precision (is it true), recall (did it find what we know), and fabrication (zero tolerance). | Principals, one hour |
| B2 | **Which sources are readable.** Test the fetch tool against the major source sites (FDIC, FFIEC, EDGAR, regulator pages, court portals, bank sites). Many are script-heavy or block automated readers. | Tells us which playbook questions the web agent can answer and which need a data adapter (agents 4 and 5). | Research agent |
| B3 | **Public-bank disclosure patterns:** which banks break out hotel, multifamily and retail in their filings. | Decides which exposure questions get a real number and which stay "not disclosed." | Research agent |
| B4 | **Advisor and buyer map:** who runs loan sales for banks and servicers, and who buys, from public announcements. Candidates named in an outside note the principals shared, all unverified: DebtX, Garnet Capital, First Financial Network, Mission Capital (the note says it is part of Marcus & Millichap; confirm), Eastdil Secured. Confirm each exists, who owns it, what it sells, and how a buyer registers. | Seeds `bank.advisors`, `servicer.disposition`, and the competitor list. | Research agent, then a principal |
| B5 | **Do-not-approach rules,** reviewed by a principal: which situations mean wait. | The screen is only as good as the rules. | Principals |
| B6 | **Buyer-list requirements:** for each loan sale advisor and platform, what a buyer must provide to be placed on the list and receive offering materials (master confidentiality agreement, proof of funds, compliance screening, any fee or approval). | The outside note says mid-size and larger banks often hand loans to an advisor who runs a bid process and vets buyers, and that smaller banks more often sell directly. Unverified; the pilot should test it. | Research agent, then a principal |
| B7 | **Public-record sources for the officer who signs:** for the pilot's states and counties, what is actually reachable and at what cost: county recorders (notices of default, lis pendens, assignments of mortgage), federal bankruptcy dockets through PACER (an account and per-page fees **[verify]**), state UCC databases (UCC-3 assignments; coverage of loan sales is partial **[verify]**). | A signature on a recorded document names the lender's officer and its outside counsel, and shows which banks sell and who buys. The web fetch tool probably cannot use most of these (logins, forms, per-county layouts), so they likely need a data adapter (agents 4 and 5), a person, or a paid vendor. | Research agent, then a principal |
| B8 | **Licensed tools, and what each license allows:** which the firm holds or would buy (S&P Capital IQ Pro / SNL for executive directories, Trepp, Debtwire, Reorg, BauerFinancial, LinkedIn Sales Navigator, a conference's attendee app) and whether the terms allow feeding results to an AI agent, exporting contacts, or soliciting attendees. | Section 0.8: licensed content is not ingested without a license. Sales Navigator is for a person's own use, and LinkedIn's terms generally bar scraping and bulk export **[verify]**. Event attendee lists are usually for networking at the event, not for cold outreach **[verify]**. | Principals, counsel |

## 3. Agent 3: the drafter

The drafter does no open research. It writes from facts the briefer verified and claims people approved. Its research is mostly about what is true about the firm, and what works.

| # | Research | Question | Where | Owner | Priority |
|---|---|---|---|---|---|
| D1 | **Approved firm claims** | What can the firm truthfully say about itself in a first message: proof of funds, track record, how it closes, who it is? Each needs evidence and counsel's sign-off. Today the only approved claims are the ones already on the site. This includes whether the firm can truthfully say it is an all-cash principal buyer, how fast it closes after receiving a loan file, and that it does not retrade without a diligence finding: outside notes recommend leading with all three. The site already supports three approved statements (principal buyer, sign a confidentiality agreement first, hold to the figure unless diligence turns up a reason to change it). It does not support the rest, so they are blocked until the principals confirm and counsel approves. | The principals' records; counsel | Principals, counsel | **Blocks quality.** No track record is on the site, and banks ask. |
| D2 | **Per-audience terminology** | What does a servicer, a counsel, a receiver, a fund, a broker call the transaction and the parties? `docs/terminology.md` covers community banks only; its order of work puts regional banks and special servicers next. Outside notes offer vocabulary to test with the principals, none of it verified: sub-performing loan (SPL), "paper" and "credits" as shorthand, allonge and lost note affidavit, wet-ink original, credit file. Where a note differs from `docs/terminology.md` (for example UPB versus principal balance), the guide wins until a principal says otherwise. The aim is the principals' own real vocabulary, never a term used to suggest experience the firm has not claimed. | `docs/research/market-voice.md`, listening to the principals' own contacts, the audience's own documents | Research agent, checked by a principal | Before drafting for that audience |
| D3 | **What a credible first message contains** | What do special-assets officers, servicers and advisors respond to, and what makes them delete it? What do they ask first (who funds you, what have you closed, how do you treat the borrower)? | The principals' own sent and received mail (private; stays out of the repository), conversations with three or four contacts, public loan-sale cover letters | Principals | Before pilot |
| D4 | **How banks must run a sale** | What do banks need for a loan sale (board approval, valuation, a documented process, conflicts)? This decides what a first message can offer without looking like an off-market lowball. | The 2009 interagency policy statement on commercial real estate loan workouts **[verify current status]**, regulator guidance, counsel | Counsel | Before pilot |
| D5 | **Objections and approved answers** | The top five objections from each audience and the true, approved reply to each, for the call sheet. | Principals' experience; `market-voice.md` | Principals | Before first calls |
| D6 | **Channel formats** | Limits and norms: LinkedIn note length, email length and plain-text norms, what attachments banks' gateways accept, letter conventions. | Platform documentation, the seed-list tests (G7) | Research agent | Before pilot |
| D7 | **Sender facts** | Names, titles, phone, address, a few honest lines of background for each sender. None is on the site yet. | The principals | Principals | **Blocks any send.** |
| D8 | **An evaluation set** | Ten to twenty first messages the principals wrote and would be proud of, for each audience, with the facts behind them. Measure the drafter by how close it comes and by how much a principal edits. | The principals | Principals | During pilot |
| D9 | **The credibility package** | What must exist before a bank or an advisor will share a loan tape: a proof-of-funds letter from the capital partner; a one-page, honest record of past acquisitions (type, size, collateral) that counsel has approved; and a confidentiality agreement counsel has pre-approved, ready to turn around in about a day. The site promises proof of funds with a bid and states no track record. | The principals' records; counsel | Principals, counsel | **Blocks the advisor route and any second conversation.** |

## 4. Research that crosses all three

- **Data-source catalogue.** For every source: what it holds, its terms of use, rate limits, whether it needs a declared contact (EDGAR does **[verify]**), and whether an automated reader can use it. One page, kept current.
- **Privacy.** What personal data we keep, for how long, and how a deletion request works. California's privacy law reaches business contacts **[verify]**; counsel confirms. Briefs are deleted after a set period without engagement.
- **Where data lives.** Prospect data stays outside this repository (see `outbound-plan.md`, section 7). The code enforces this: it refuses a data directory inside the repository.

## 5. Order of work

1. **Now, by people:** D7 (sender facts), D1 (approved claims), G2 (do-not-contact set), B1 (test accounts). These block everything.
2. **Now, by a research agent with web access:** B2, B3, B4, G1 (first pass), D2, D6. I can run these on request; none needs private data.
3. **With counsel:** G1, D4, privacy.
4. **First pilot run:** the briefer on the B1 accounts, scored against the principals' sheets. Fix the playbooks and prompts from what it gets wrong.
5. **Then** the drafter on the briefs that passed.

## 6. Open questions

1. Is the briefer allowed to run on any account, or only ones a principal has approved? (Code default: only accounts a principal has put in the data directory.)
2. How long do briefs and findings live? (Code default: no automatic deletion yet; set a period with counsel.)
3. Which data vendors, if any, may be used for contact details? The briefer does not look for emails or phone numbers.

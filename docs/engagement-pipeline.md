# The engagement pipeline: from a distress signal to a draft in your Gmail

One lead, end to end. Each step is a command; each one can stop the chain. Nothing sends on its own: the last step puts a draft in the
sender's own Gmail and a principal presses Send.

| Step | Question | Command | Code |
|---|---|---|---|
| 1 | What is distressed? | `outbound sourcing sync`, then `outbound sourcing desk` | `src/sourcing-sync.mjs`, `src/sourcer-desk.mjs` |
| 2 | Who holds the debt, and which seat decides? | `outbound engage plan --lead-file PATH` | `src/sourcing.mjs` (`resolveOwnershipChain`) |
| 3 | Is it worth a touch? | same | `src/sourcer-desk.mjs` (`screenBasis60s`, timing) |
| 4 | What is on the market in that submarket? | `outbound market listings-import`, `outbound market brief` | `src/market-intel.mjs` |
| 5 | The first touch, in a ten-year principal's voice | `outbound engage draft --account ID --lead-file PATH` | `src/engagement.mjs`, `cre-knowledge.json` |
| 6 | A principal approves | `outbound draft approve --account ID --channel email --step N --by NAME` | `src/draft.mjs` |
| 7 | Into Gmail, as a draft | `outbound mailbox draft --account ID --step N --by NAME` | `src/mailbox.mjs` |
| 8 | Replies stop the sequence | `outbound mailbox sync` | `src/mailbox.mjs` |
| 9 | If it becomes a deal | `outbound sourcing tape`, `outbound analysis evaluate`, `outbound analysis memo` | `src/analysis.mjs`, `src/ic-memo.mjs` |

`npm run workbench` opens the local sourcing desk in a browser (127.0.0.1 only).

## Step 4: market intel from Crexi, LoopNet and broker OMs

The code never visits a listing site. Crexi's service agreement lists "scraping, robot or other automated data gathering" as prohibited,
and CoStar (LoopNet's owner) is in court with Crexi over copied listings. So a person signed in to their own account looks the listings
up, and the system does the arithmetic:

1. Search the submarket and property type on Crexi or LoopNet. Export the results if your plan allows it, or type the rows into a sheet.
2. Import: `outbound market listings-import --from-file listings.csv --by "Your Name" --metro Phoenix --submarket "North Phoenix" --source crexi`
   - CSV columns read: listing URL, property type, asking price, keys / units / square feet, cap rate, days on market, price reduced, status.
   - JSON works too: an array of `{ sector, metro, submarket, source, url, status, seenOn, askingPrice, size, capRate, daysOnMarket, priceReduced }`.
   - Stored in `market-evidence/listings.json` in the private data folder: the link and the numbers, no property name.
3. `outbound market brief --sector hospitality --metro Phoenix --submarket "North Phoenix"` gives the asking basis per key / unit / square
   foot, asking cap rate, days on market, the share with price cuts, any published benchmarks already imported
   (`outbound opportunities market-import`), and talking points.

Rules the brief keeps:

- Fewer than 3 priced listings: it says nothing and tells you what to look up.
- The same property counts once: link variants are one record, and the same price and size on two sites is one comp.
- A price per key / unit / square foot outside a plausible range is refused at import (usually the wrong size column).
- A sighting older than 60 days is left out (`LISTING_FRESH_DAYS`, a `[CONFIRM]` number).
- One talking point, the rounded median asking basis, is marked **OK in a message**. Cap rates, days on market and publisher benchmarks
  are **call prep only**: asking cap rates are soft, and a publisher's licence may not allow quoting it outside the firm.
- No talking point names a listing.

## Step 5: the draft

`outbound engage draft` builds the message from templates, not a model:

- **Seat** decides the words (`cre-knowledge.json` `seats.*.emailPlaybook`): a bank reads "loan sale" and "OREO"; a special servicer reads
  "note sale" and "REO"; a loan officer is asked only for a route to special assets.
- **Sector** decides the read on the market (`sectorFluency`): hotels and the brand renovation bill, multifamily and floating-rate debt,
  retail and rollover. With no comps, a sector line with no figure is used instead.
- **The firm speaks only through approved claims** (`claims.json`), inserted word for word.
- **Nothing of the lead goes in.** The property, borrower, lender and balance are never inputs to the text, and a check refuses the draft
  if one appears.

It then goes through the same gates as the model's drafter: the research risk screen, the guard (kill switch, suppression, caps, verified
address, the sequence), the house linter (banned words, wrong term for the audience, figures and names not in a fact, 40 to 120 words for
an email), the fixed opt-out sentence and the sender's street address. A blocked draft says why and cannot be approved.

The two facts a template message stands on are written by code and saved with the draft (`houseFacts`): the buy box, and the one market
aggregate. Approval re-checks the saved text against them, so a figure edited by hand is refused.

## What blocks a draft today

- **The sequence starts with a letter** (`config.json` `sequence`). The engagement drafter writes whichever of letter or email is next;
  the first email is step 2.
- **Bank drafts for multifamily and retail are blocked**: the required bank confidentiality claim is approved for hospitality only
  (`claims.json`, `confidential-no-property-contact` is `approved: false`). Approving it is the owner's decision.
- **An account needs research and a verified contact** before any touch, as before.
- **Gmail drafts need the mailbox credentials** (`GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` in the environment) for
  the sender's own mailbox. See `docs/gmail-setup.md` for the web app's separate Send button, which ships off.
- **Approving an engagement draft in the web app is untested**: the command line reads `houseFacts` from the draft record; the web app's
  approval page has not been run with one.

## Not built

- Reading listing sites by code, for the reason above. A licensed feed (Crexi, CoStar, Yardi Matrix) would replace the hand import; see
  `docs/submarket-data-sources.md` for what each sells and what could not be verified.
- A model-written version of the message. The templates are fixed until the briefer and drafter have run live.

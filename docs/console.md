# Deal Desk: the principals' console

A local console laid out like the CRM the principals already know: objects with list views and record pages, a stage Path,
related lists, an activity timeline and an agent panel. It is where a principal sees what the agents have done and answers the
questions the agents stop for.

It is original code. It uses no vendor's name, logo, icons, fonts or stylesheet, and it loads nothing from the network.

## Start it

```
OUTBOUND_DATA_DIR=/path/outside/the/repo node scripts/console.mjs [--port 3848] [--as-of YYYY-MM-DD]
```

- It answers only on `http://127.0.0.1:<port>/`. Default port 3848 (the Sourcer Workbench keeps 3847). `PORT` is read from the
  environment; `--port` wins.
- `OUTBOUND_DATA_DIR` is read, never created. A folder inside the repository is refused. With no folder, every page still loads and
  says what to do.
- The pipeline (`src/graph/pipeline.mjs`) and the roster (`src/agent-team.mjs`) are loaded when the console starts. If either is
  missing or fails to load, the console starts anyway and those areas say "not available yet"; the reason is printed in the terminal.
- Proposed `package.json` script (not added by this work): `"console": "node scripts/console.mjs"`.

## What is on each page

Every page opens with one line that answers the page's question and one "What next".

| Tab | List page | Record page |
|---|---|---|
| Home `/` | Leads waiting on your sign-off, with each question; what to act on today (the morning desk); replies awaiting your response; deals in the data room; recent agent activity | |
| Leads `/leads` | Every lead the agents hold plus every lead in the data folder they have not started. Filter and sort from the address (`?q=&sector=&status=&sort=&dir=`). "New lead" starts the agents | `/leads/<thread>`: highlights (balance as a band), the Path, Details / Related / Activity tabs, and the Agent panel with the sign-off form |
| Accounts `/accounts` | One row per institution: seat, where the sequence stands, whether a contact is confirmed | `/accounts/<id>`: read-only. Drafts and their status, the touch timeline, and the exact commands for approving, creating a mailbox draft and recording a send |
| Conversations `/conversations` | Accounts that replied, and where each conversation stands | `/conversations/<id>`: stage Path, saved coaching cards, a preview of the next card, "Save this card", and the stage form |
| Deals `/dealrooms` | Each data room: documents, figures to confirm, conflicts, panel runs | `/dealrooms/<id>`: documents, figures to confirm, conflicts to settle, the seller request list, the panel memo and its disagreements |
| Market `/market` | The national brief, a composed view for one sector and metro, and the Market Intel tools from the workbench | |
| Agents `/agents` | The pipeline drawn left to right (with a text key and the same steps as a table), and one card per agent: role, topics, instructions, actions, guardrails, what it may read, who signs off | |
| Reports `/reports` | Whose panel objections proved right, how conversations ended, and the improvement scoreboard with its verdict form | |

The search box in the header looks across leads, accounts and deals by name or id (`/search?q=`). The counter beside it is the
number of leads waiting on a principal.

The exact loan balance appears only in the body of a lead record. Lists, Home and the record's header show a band.

## What each action writes

Loading a page writes nothing (a test compares the data folder byte for byte before and after). These are the only routes that
store anything; the table in `src/console/server.mjs` (`CONSOLE_ROUTES`) is the source of truth and a test pins it.

| Form | Route | What it stores | Goes through |
|---|---|---|---|
| New lead | `/api/lead-start` | A new pipeline thread for the lead, in the pipeline's own store | `pipeline.startThread` |
| Sign-off (Agent panel) | `/api/thread-resume` | Your answer to the pending question, then whatever the agents store next | `pipeline.resumeThread` |
| Save this card | `/api/conversation-card-save` | `conversations/<account>/<date>-<n>.json` and `.md`, one audit line | `writeResponseDraft` |
| Record the stage | `/api/conversation-stage` | One line in `conversations/<account>/stages.jsonl`, one audit line | `recordStage` |
| Confirm this figure | `/api/figure-confirm` | `dataroom/<id>/figures.json` (the figure marked confirmed), one audit line | `confirmFigure` |
| Use this document's figure | `/api/conflict-resolve` | `dataroom/<id>/register.json`, one audit line | `resolveConflict` |
| Record what settled it | `/api/panel-resolution` | One line in `panel/resolutions.jsonl`, one audit line | `recordResolution` |
| Import listings (Market) | `/api/market-import` | `market-evidence/listings.json` | the workbench's own handler |
| Record a verdict (Reports) | `/api/improve-verdict` | `improve/ledger.jsonl` | the workbench's own handler |

Three routes only read: `/api/conversation-preview` (the coaching card, not saved), `/api/market-view`, `/api/market-brief`.

Every storing action needs the principal's name, typed in the form. The sign-off form is built from the fields the waiting step
declares; the answer is checked against that same list on the server, and a field the step did not ask for is refused rather than
dropped. After an action succeeds the page reloads so what you see is what is stored.

## What the console deliberately cannot do

- Approve a draft.
- Create a mailbox draft.
- Send an email, a letter or a LinkedIn message.
- Record a touch, a send or a reply.
- Create or edit an account or a contact.
- Open a data room, register a document, run an extraction or run the underwriting panel.

For the first four it shows the exact command to run in the terminal. A test reads every module under `src/console/` and fails if
one imports the draft, mailbox-send or send-gate modules, or names a function that approves, sends or records a touch.

A saved coaching card is a suggestion for the principal's own reply. It is written under `conversations/`, never under `drafts/`,
so approval and sending cannot pick it up.

## Security footing

The same as the Sourcer Workbench:

- Bound to `127.0.0.1` whatever port is asked for. Any other `Host` header gets 421.
- Every page carries a Content-Security-Policy with a fresh nonce: one inline script, one inline style block, nothing else. No
  inline `style` attributes, no external resource.
- Actions are `POST` with `Content-Type: application/json` only (a plain HTML form cannot reach one), with a body cap per route.
- Every route that stores something requires an `Origin` header naming this console. A foreign `Origin` is refused on every route.
- Everything taken from the data folder, the pipeline or the roster is escaped on the way to the page. The browser script builds
  results with text nodes only.
- An error shows a plain sentence; the detail goes to the terminal.

One deliberate difference from the workbench: the policy has `form-action 'self'` where the workbench has `'none'`, because the
search box and the list filters are ordinary `GET` forms back to the console. They carry no data and change nothing.

Unknown top-level fields in a request body are ignored (as in the workbench); unknown fields inside a sign-off answer are refused.

## How it maps to the CRM patterns the principals know

| Familiar pattern | Here |
|---|---|
| Global header with search and notifications | Header: app name, search across objects, "waiting on you" counter |
| Object tab bar | Home, Leads, Accounts, Conversations, Deals, Market, Agents, Reports; the current one is marked (`aria-current`) |
| List view with sortable columns and filters | Leads, Accounts, Conversations, Deals lists; sorting and filtering happen on the server from the address |
| Record page with a highlights panel | The band at the top of each record: object, name, key fields, status chips |
| Path (chevron stages) | Lead Path from the thread's `path`; conversation and deal Paths from stored stages. Each step also says its state in words |
| Tabs on a record | Details, Related, Activity on a lead; arrow keys, Home and End move between them |
| Related lists | Account, drafts, conversation, deal and packet linked from the lead; drafts and cards on the account |
| Activity timeline | Agent activity on a lead (newest first, with agent, time and cost); touches on an account |
| Agent panel beside the record | The right-hand column: what the agents found, the question, the generated form, cost so far |
| Agent builder: topics, instructions, actions, guardrails | One card per agent on the Agents page, read from the roster |
| Flow canvas | The pipeline drawing on the Agents page, with how many leads sit at each step |
| Dashboards and reports | Reports: reviewer scores, conversation outcomes, improvement scoreboard |

## Code map

| File | Holds |
|---|---|
| `scripts/console.mjs` | Entrypoint: arguments, optional loading of the pipeline and roster |
| `src/console/server.mjs` | HTTP server, `CONSOLE_ROUTES`, `CONSOLE_PAGES`, `renderConsolePage` |
| `src/console/actions.mjs` | Every action handler and its validation |
| `src/console/data.mjs` | The context, safe readers over the pipeline, roster and data folder, search |
| `src/console/layout.mjs`, `parts.mjs`, `styles.mjs`, `client.mjs` | Page frame, shared pieces (Path, tabs, timeline, forms), CSS, the one browser script |
| `src/console/home.mjs`, `leads.mjs`, `lead-record.mjs`, `accounts.mjs`, `conversations.mjs`, `dealrooms.mjs`, `market.mjs`, `agents.mjs`, `reports.mjs` | One module per page or object |
| `src/console/graph-svg.mjs` | Layered left-to-right layout and the SVG drawing |
| `test/console-kit.mjs`, `test/console-pages.test.mjs`, `test/console-server.test.mjs` | Fake pipeline and roster, seeded folder, the tests |

Run the tests with `node --test test/console-pages.test.mjs test/console-server.test.mjs`.

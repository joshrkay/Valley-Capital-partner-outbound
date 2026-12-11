# The pipeline graph

One LangGraph thread per lead. The nodes are the agents of the team; the graph stops wherever a principal decides.

Code: `src/graph/`. Roster: `agents.json` ([agent-team.md](agent-team.md)). Tests: `test/graph-*.test.mjs`. Command: `outbound pipeline`.

Nothing in the graph sends a message, approves a draft or touches a mailbox. It researches, reads and drafts into the private data
folder, then waits for a named principal.

**Status: built, not run live.** Every test uses fake model clients and invented data. No thread has been run against a real model,
a real lead or a real data room.

## The graph

```mermaid
flowchart TD
  scout(["Scout"])
  detective(["Detective"])
  market_analyst(["Market analyst"])
  screen["Screen"]
  gate_chase{{"Approve the chase"}}
  outreach["Outreach draft"]
  gate_outreach{{"Send it yourself, then record what happened"}}
  log_reply["Log the reply"]
  conversations(["Conversations"])
  gate_documents{{"Record the stage"}}
  log_stage["Log the stage"]
  data_room(["Data-room reader"])
  gate_packet{{"Fix the packet"}}
  uw_brief["Panel brief"]
  uw_sponsor(["Underwriting sponsor"])
  uw_skeptic(["Credit skeptic"])
  ic_chair(["IC chair"])
  gate_decision{{"Bid or pass"}}
  record_outcomes["Record outcomes"]
  gate_retry{{"A step failed: retry or stop"}}
  start_((start)) --> scout
  scout --> detective
  scout --> market_analyst
  detective --> screen
  market_analyst --> screen
  screen -- "worth a touch" --> gate_chase
  screen -- "held" --> end_((end))
  gate_chase -- "chase" --> outreach
  gate_chase -- "pass" --> record_outcomes
  outreach --> gate_outreach
  gate_outreach -- "they replied" --> log_reply
  gate_outreach -- "draft again" --> outreach
  gate_outreach -- "no reply, or not sent" --> record_outcomes
  log_reply -- "a reply to answer" --> conversations
  log_reply -- "opt-out or bounce" --> record_outcomes
  conversations --> gate_documents
  gate_documents --> log_stage
  log_stage -- "documents available" --> data_room
  log_stage -- "agreement in progress" --> gate_documents
  log_stage -- "stalled or declined" --> record_outcomes
  data_room -- "packet usable" --> uw_brief
  data_room -- "packet not usable" --> gate_packet
  gate_packet -- "build it again" --> data_room
  gate_packet -- "proceed with what is usable" --> uw_brief
  gate_packet -- "stop" --> record_outcomes
  uw_brief --> uw_sponsor
  uw_brief --> uw_skeptic
  uw_sponsor --> ic_chair
  uw_skeptic --> ic_chair
  ic_chair --> gate_decision
  gate_decision -- "bid or pass" --> record_outcomes
  gate_decision -- "run the panel again" --> uw_brief
  record_outcomes --> end_((end))
  any_step["any step that throws"] -. "failed" .-> gate_retry
  gate_retry -. "retry" .-> any_step
  gate_retry -. "stop" .-> end_((end))
```

`outbound pipeline graph --mermaid` prints this from the same table the graph is built from (`FLOW` in `src/graph/build.mjs`), and a
test holds `describeGraph()` to the compiled graph.

## The nodes

Each node wraps an existing module with its real signature. A node stores a summary and the path of what it wrote, never the document.

| Node | Kind | What it runs | What it writes under the data folder |
|---|---|---|---|
| `scout` | agent, code | `readSignals`, `applyStacksToLeads`: the lead with the current distress signals stacked on it | nothing |
| `detective` | agent, model | `runDetective`: who holds the debt today, every finding quote-checked. Its proposed change to the lead is shown and **not applied** | `detective/<leadId>.json`, `.md` |
| `market_analyst` | agent, code | `buildMacroBrief`, `buildSubmarketBrief`, `composeMarketView`. Runs beside the Detective | `graph/work/<threadId>/market-view.json` |
| `screen` | code | `evaluateLead`: worth a touch, or held with the reason. A held lead ends the thread | nothing |
| `outreach` | code | `writeEngagementDraft`: the first touch, through the linter and the guard. A blocked draft is reported as blocked | `drafts/<accountId>/<step>-<channel>.*` |
| `log_reply` | code | `recordEvent`: the reply, opt-out or bounce the principal reported. Not logged twice | `touches.jsonl` (and suppression, on an opt-out) |
| `conversations` | agent, code here | `writeResponseDraft`: a coaching card and a suggested reply. Never sent, never put in a mailbox | `conversations/<accountId>/...` |
| `log_stage` | code | `recordStage`, and `openDataRoom` when the principal gives a deal id | `conversations/<accountId>/stages.jsonl`, `dataroom/<dealId>/` |
| `data_room` | agent, code here | `buildPacket`, `evaluatePacket`: the cited packet, and whether underwriting may stand on it | `graph/work/<threadId>/packet.json` |
| `uw_brief` | code | The panel's preparation: one hashed data block and both prompts, fixed before any model call. Refuses a packet the engine refuses | nothing (an audit line on a refusal) |
| `uw_sponsor`, `uw_skeptic` | agent, model | `runReviewer`, in parallel. Each is handed the brief and nothing else of the thread | `graph/work/<threadId>/read-<role>.json` (hashes and the validated read; no prompt, no raw reply) |
| `ic_chair` | agent, code (+ optional prose) | `checkIndependence`, `chairSynthesis`, the memo. Never an average; no recommendation | `panel/<dealId>/<run>.json`, `.md`, and the audit line, exactly as `outbound panel run` writes them |
| `record_outcomes` | code | `recordVerdict` for what the principal's answers decided; everything else is proposed with its command | `improve/ledger.jsonl` |

Three of these are not in the first sketch of the graph and were added so that a gate never has a side effect: `log_reply` and
`log_stage` do what the answer to the gate before them decided, and `uw_brief` fixes the reviewers' input before either is called.

The model inside Conversations (sorting a reply into a known objection) and inside the data-room reader (reading a PDF) is **not**
called by the graph. In the graph the principal names the reply's category and, if known, the objection; PDFs are extracted and
confirmed with the `dataroom` commands while the thread waits at the packet gate.

## The gates

A gate interrupts the graph and waits. It shows a question, the context, and the fields of the answer. `resumeThread` refuses an answer
for a different gate, an answer with an undeclared field or a value of the wrong type, and an answer with no named principal (`by`).
A refused answer writes nothing.

| Gate | Fields (`*` required) | Also checked | What the answer causes |
|---|---|---|---|
| `gate_chase` Approve the chase | `decision*` chase or pass; `accountId` (id); `seat` (choice); `senderId` (id); `submarket` (text); `ackRisk` (boolean); `passReason` (choice) | Chasing needs an account file that exists. The graph never invents a contact | chase: the draft is written. pass: the thread closes |
| `gate_outreach` Send it yourself, then record what happened | `outcome*` replied, no_reply, not_sent, redraft; `category` (choice); `replyDate` (date); `objection` (choice); `returnDate` (date) | `replied` and `no_reply` need the send on the touch log and a draft that was not blocked. A reply needs its category and date | replied: the reply is logged, then a coaching card. redraft: the draft is written again. Otherwise the thread closes |
| `gate_documents` Record the stage | `stage*` (choice); `date` (date); `dealId` (id); `assetId` (text) | The stage must be one that may follow the last. A deal id is required once documents are available | The stage is logged. With documents available the data room is opened and the packet is built |
| `gate_packet` Fix the packet | `action*` rebuild, proceed, stop | `proceed` is refused when required figures are missing, a flag blocks, or the engine refuses the packet | rebuild: the packet is built again |
| `gate_decision` Bid or pass | `decision*` bid, pass, rerun_panel; `ownershipVerdict` (choice); `dataroomVerdict` (choice) | A verdict goes with a decision, not with a re-run | The decision is recorded with who made it; the verdicts given are recorded for the improvement loop |
| `gate_retry` A step failed | `action*` retry, stop | | retry: the failed step runs again. stop: the thread ends, failed |

Answers hold choices, dates and ids. A lender's words are never put in an answer, so they are never in a thread file.

## Rules every node is held to

Each is enforced in code and by a test (`test/graph-rules.test.mjs`).

- **A gate has no side effect before its interrupt.** `src/graph/gates.mjs` imports only functions that read. What an answer causes is
  done by the node after the gate.
- **A model-backed node reports its usage and cost**, or it is a failed step. Cost is summed on the thread, including what a step
  spent before it failed.
- **A failure is never silent.** A node that throws becomes a failed step with one plain sentence in the activity log. Steps after it
  do not run. The thread waits at `gate_retry`; a retry runs only what failed (a panel step is retried from the brief, so both reads
  are always of one run).
- **Nothing sends.** No file under `src/graph/` imports the mailbox, the Gmail sender, the send gate, the drafter's approval, or a
  function that records a send. A test reads the imports.
- **Model clients are injected.** No graph file builds a client or reads the environment.
- **Reviewers never see each other.** The reviewer nodes are handed a cut of the state that holds only the brief. The chair checks
  what was really sent to each against what the other really wrote; if the check fails, or cannot be made, neither read is used.

## State

`src/graph/state.mjs`. One channel per agent output: `lead`, `signalStack`, `ownership`, `market`, `screening`, `accountId`, `draft`,
`reply`, `conversation`, `dealId`, `packet`, `uw`, `sponsorRead`, `skepticRead`, `panel`, `decision`, `outcomes`. Plus `answers`
(by gate), `activity` (append-only sentences), `costUsd` and `usage` (summed), `stage` (the furthest reached), `status`, `failures`
and `meta`.

The screen's output is the channel `screening` because LangGraph does not allow a channel and a node with the same name. The view
gives it back as `record.screen`.

The state is small and serialisable. A model client, a rule file or a key is never a channel value: they reach a node through the
closure the graph is built with.

## Persistence

`src/graph/checkpoint.mjs`. `FileSaver` extends LangGraph's `MemorySaver` and writes each thread to
`graph/threads/<threadId>.json` under the data folder (atomically, through `src/store.mjs`). A new process reads it back and resumes.
`graph/index.json` holds one row per thread for the list view. A data folder inside the repository is refused.

A thread file keeps every checkpoint of the thread, so it grows with each step (a full thread is a few hundred kilobytes).

## What the console and the command line call

`src/graph/pipeline.mjs`:

- `describeGraph()`: the nodes and edges.
- `startThread({ dir, lead, by, deps })`: a new thread, run to the first gate or the end.
- `listThreads({ dir })`: one row per thread, newest first.
- `getThread({ dir, threadId })`: the thread view, or `null`.
- `resumeThread({ dir, threadId, gate, answer, by, deps })`: a principal's answer to the pending gate.

A thread's `status` is `running`, `waiting` (a gate is open), `held` (the screen held the lead), `done` or `failed` (a step failed
and has not been retried; the open gate is `gate_retry`). Its `stage` is a step of the Path: Sourced, Ownership, Market, Screen,
Outreach, Conversation, Data room, Underwriting, Decision.

## Running a thread from the command line

```
outbound pipeline start --lead-file ~/leads/saguaro.json --by "Pat Example" --dry-run
outbound pipeline start --lead-file ~/leads/saguaro.json --by "Pat Example"
outbound pipeline list
outbound pipeline show --thread lead-001-20261210-a1b2c3
outbound pipeline resume --thread lead-001-20261210-a1b2c3 --gate gate_chase --by "Pat Example" \
    --answer '{"decision":"chase","accountId":"acme-bank","submarket":"North Phoenix"}'
```

`--dry-run` runs the code steps, calls no model, asks no principal and saves nothing. The lead file and an `--answer-file` must be
outside the repository. `show` prints the open gate, its fields and the command that answers it.

Between gates the principal uses the commands that already exist: `outbound draft approve`, `outbound mailbox draft` and
`outbound mailbox sync` to send; `outbound dataroom add|extract|confirm|resolve` to fill the data room; `outbound panel show|resolve`
to read the memo and settle disagreements.

With no `ANTHROPIC_API_KEY` there is no model client. The first model step then fails with that reason and the thread waits at
`gate_retry`; set the key and answer `{"action":"retry"}`.

## What is not built

- **No live run.** Fake clients only. Prompts, costs and timings against a real model are unmeasured.
- **The graph does not apply the Detective's finding.** If the Detective names a different holder, the screen still reads the lead
  as given. A principal edits the lead file and starts a new thread.
- **The graph does not create accounts or confirm contacts.** `gate_chase` needs an account a principal already made.
- **The graph does not read a mailbox.** A principal reports the reply. The lender's text is not passed in, so the objection is the
  one the principal names, or the category's default card.
- **The graph does not extract PDFs.** That stays a command a principal runs at the packet gate.
- **One thread per lead is not enforced.** Two threads for one lead or one account can be started.
- **No lock between processes.** Two resumes of one thread at the same moment are not guarded against.
- **Checkpoints are not pruned**, and a thread cannot be deleted through the graph. `src/uow.mjs` does not yet know the `graph/`
  folder, so `outbound forget` does not clear thread files.
- **The panel's steps are copied, not shared.** `src/graph/panel-steps.mjs` repeats the body of `runPanel` in three functions. A test
  holds the two to the same record, memo and audit line. The clean fix is for `src/uw-panel.mjs` to export those three functions and
  call them from `runPanel`.
- **Verdicts not decided at a gate are only proposed.** The underwriting result, and the data-room result unless the principal gives
  it, are printed with the command that records them.

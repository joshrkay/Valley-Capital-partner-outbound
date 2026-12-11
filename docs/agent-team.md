# The agent team

Ten agents, each with one job. Each researches, reads or drafts. A principal decides and sends.

Roster: `agents.json`. Code: `src/agent-team.mjs`. Tests: `test/agent-team.test.mjs`. Commands: `outbound agents list | spec --agent ID | check`.

**Status: built, not run live.** Every agent's status in the roster says so. None has been run against a real model or a real lead.

## The roster

In hiring order, which is also the order a lead meets them.

| # | Agent | Runs as | Job | Graph node | Model job | Method element | Signed off by a principal at |
|---|---|---|---|---|---|---|---|
| 1 | Scout | code | Takes a lead in and stacks the distress signals on record onto it | `scout` | none | `lead` | Approve the chase |
| 2 | Detective | code + model | Who holds the debt today and which seat decides, from public records, every finding quote-checked | `detective` | `detective` | `ownership` | Approve the chase; the ownership verdict at Bid or pass |
| 3 | Market analyst | code | Macro, metro and submarket in one view; which lines are safe in a message | `market_analyst` | none | `market_brief` | Approve the chase |
| 4 | Screen | code | Worth a first touch, or held and why | `screen` | none | `screen` | Approve the chase |
| 5 | Outreach | code | The first-touch draft, through the linter and the guard | `outreach` | none | `first_touch` | Send it yourself, then record what happened |
| 6 | Conversations | code + model | A coaching card and a suggested reply after a lender answers; the stage of the thread | `conversations` | `objectionSort` | `conversation` | Record the stage |
| 7 | Data-room reader | code + model | The seller's documents as one cited packet, with conflicts and gaps | `data_room` | `dataroomExtract` | `dataroom` | Fix the packet |
| 8 | Underwriting sponsor | model | The case for the deal | `uw_sponsor` | `uwSponsor` | `underwriting` | Bid or pass |
| 9 | Credit skeptic | model | The case against it | `uw_skeptic` | `uwSkeptic` | `underwriting` | Bid or pass |
| 10 | IC chair | code + model | Independence check, agreements and disagreements, the bid range from code re-runs. No recommendation | `ic_chair` | `uwChair` | `underwriting` | Bid or pass |

Screen and Outreach are code only. They are on the roster because they own a step of the graph and an element of the improvement loop.

## What an entry holds

`loadAgentTeam(root?)` returns `{ agents: [...] }`, sorted by `order`. Each agent has:

- `id`, `name`, `role`, `order`, `status`
- `node`: its step in the pipeline graph ([agent-graph.md](agent-graph.md))
- `kind`: `code`, `model` or `code+model`
- `topics`, `instructions`: what it works on and how
- `actions`: `{ name, module, export, command }`, the code it runs and the command that runs it by hand
- `guardrails`: the checks it cannot skip
- `mayRead`, `mustNotRead`: its information boundary
- `modelJobs`: its jobs in `models.json` (none for a code agent)
- `methodElement`: its element in `methods.json`
- `humanSignOff`: who signs off its work, and where

The roster is not a prompt. An agent's prompt lives in its module.

## Boundaries worth knowing

- **Conversations** must not read the data room, the underwriting panel or the private relationship network.
- **The two reviewers** never read each other. The graph hands each one the brief and nothing else; the chair checks what was really
  sent.
- **The Detective** never invents a name, an email or a phone number. A published contact is unconfirmed until a principal confirms it.
- **Outreach** never sends, never approves a draft, never touches a mailbox.
- **No agent** does arithmetic that reaches a decision. A reviewer proposes a value; code re-runs the model.

`mayRead` and `mustNotRead` are written rules. In the graph they are enforced where it matters most: the reviewers' cut of the
state, and the import check that keeps the mailbox and the sender out of `src/graph/`. Elsewhere they describe what the module
reads today; nothing sandboxes a module at run time.

## The check

`outbound agents check` (`checkAgentTeam({ team })`) compares the roster with the repository and lists every problem in a sentence:

- every action's module file exists and really exports the function named
- every model job is in `models.json`
- every method element is in `methods.json`
- every `node` is in the pipeline graph and belongs to that agent, and every agent node of the graph is on the roster
- every command is in the help text

An empty list means the roster describes the code as it is. The command exits non-zero otherwise. To let an action name a module the
check has not seen, add the module to `MODULES` in `src/agent-team.mjs` (the repository allows no import with a computed path).

## Hiring order

The order is the order the work was built in, and each agent stands on the one before it:

1. **Scout, Detective, Market analyst.** A lead is worth nothing until it is known who holds the debt and what the market is doing.
2. **Screen, Outreach.** Code that already existed; they turn the first three into one decision and one draft.
3. **Conversations.** Only useful once a lender answers.
4. **Data-room reader.** Only useful once there are documents.
5. **Underwriting sponsor, Credit skeptic, IC chair.** Only useful once there is a cited packet.

## The team and the improvement loop

Each agent's `methodElement` is an element of the improvement loop ([improvement-loop.md](improvement-loop.md)). Its output is tagged
with the method version that produced it. Later the case is joined to what actually happened, and a report shows which version does
better. A principal promotes a version; no agent edits `methods.json`.

The pipeline graph feeds the loop at its last node, `record_outcomes`:

- It **records** a verdict only where a principal's own answer at a gate decided it: the chase or the pass reason (`lead`), a reply
  or no reply (`screen`), the stages recorded (`conversation`), and the ownership or data-room verdict if the principal gave one at
  Bid or pass.
- It **proposes** the rest with the command that records it, because the truth is not known yet: the underwriting result is known
  only when the loan trades.

`first_touch` is derived from the touch log, so the graph records nothing for it.

## What is not built

- No agent has run live.
- The roster does not configure an agent. Changing an instruction in `agents.json` changes what is displayed, not what the module does.
- `mayRead` and `mustNotRead` are not enforced at run time beyond the two cases above.
- There is no per-agent cost budget. The thread sums cost; nothing stops a thread at a limit.

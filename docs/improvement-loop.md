# The improvement loop

How the system finds the best way to do each job, without rewriting its own rules.

Code: `src/improve.mjs`. Rules: `methods.json`. Tests: `test/improve.test.mjs`. No model and no network are involved.

## The idea

1. Every element of the pipeline has a named **method version**. The current one is the champion.
2. Every output is **tagged** with the version that produced it.
3. Every case is later joined to **what actually happened**.
4. A **report** shows the success rate per version and says when a challenger is ahead on enough cases.
5. **A principal promotes.** The code never edits `methods.json`, a template or a weight.

## The elements and where their truth comes from

| Element | Good result | Truth comes from |
|---|---|---|
| `lead` (finding properties) | `in_box_real` | a principal's pass or chase decision |
| `ownership` (who holds the debt, which seat) | `right` | the reply itself, or the seller's documents |
| `screen` (worth a touch) | `chased_conversation`, `passed_correctly` | the touch log; the loan-sales ledger for passes |
| `market_brief` (submarket brief) | `within_10pct` | the quoted basis against a later sale or appraisal |
| `first_touch` | `replied`, `meeting` | **derived** from draft tags and the touch log |
| `conversation` (after a reply) | `nda_or_data_room` | whether the thread reached an NDA or data room |
| `underwriting` | `bid_won`, `bid_lost_close`, `passed_correctly` | the bid result, or what a passed loan traded for |

`outbound improve methods` prints the live list.

## Commands

```
outbound improve methods
outbound improve record --element ownership --key ACCOUNT_OR_LEAD_ID --result wrong_seat --by NAME [--version V]
outbound improve report [--since YYYY-MM-DD] [--json]
```

- While a challenger is running for an element, `record` requires `--version` and accepts only the champion or the challenger: a verdict credited to the wrong version would corrupt the comparison.
- `record` appends one line to `improve/ledger.jsonl` in the private data folder: element, case key, version, result, date, who. It takes no free text, so no name or address can land there. Recording the same case again replaces the earlier verdict in the report.
- `first_touch` takes no verdict by hand. Each engagement draft stores `method: { element, version, seat, sector }`. The report joins it to the touch log: a sent touch is credited with the best thing that followed it before the next touch went out (meeting, then reply, then opt-out, then bounce). Every touch is judged on the same `replyWindowDays`: a response counts only inside the window, and the touch is "still waiting" (left out of the rate) until the window has closed or the next touch has gone out. This stops quick replies to recent sends from flattering whatever version is newest.
- `report` writes `reports/improvement-DATE.json` and prints the scoreboard: by version for every element, and by seat, sector and step for first touches. Follow-up steps only go to accounts that stayed silent, so read the by-step lines before comparing versions with a different step mix. The file name carries the `--since` date when one is given. Drafts written before tagging show as `untagged`; model-written drafts show as `model`.

## Running a challenger

1. Write the new method. For a first touch, add a variant template beside the champion in `cre-knowledge.json`:
   `seats.<seat>.emailPlaybookVersions.v2 = { subject, opener, ask, claimIds }`. It goes through the same linter, guard and approval as every draft.
2. In `methods.json`, set `"challenger": "v2"` and a `challengerShare` (0.5 at most) for that element. Review the change like any other.
3. Cases are split by a hash of the case key, so an account stays on one version across redrafts.
4. A seat with no `v2` template is written by the champion and tagged as the champion, so a version is never credited with words it did not write.

## Reading the comparison

| Status | Meaning |
|---|---|
| `NO_CHALLENGER` | nothing is being tested for this element |
| `TOO_FEW` | one version has fewer than `review.minCases` decided cases; no conclusion is offered |
| `CHALLENGER_AHEAD` | the challenger leads by at least `review.minLift` and the gap clears `review.minZ`; listed under "for a principal to decide" |
| `CHAMPION_HOLDS` | the champion leads by that margin; retire the challenger or try another |
| `NO_CLEAR_DIFFERENCE` | the two are inside the margin, or the gap could be chance on this many cases |

To promote: set `champion` to the winning version and `challenger` to `null` in `methods.json`, in a reviewed change.

`review.minCases` (30), `review.minLift` (0.05), `review.minZ` (1.64, a two-proportion z-score, about 95% one-sided) and `review.replyWindowDays` (21) are marked `[CONFIRM]`: they are starting values for the owner to set. First touches are compared only on the seats both versions wrote for, so a challenger template that exists for one seat is not judged against the champion's results in all of them.

## Suggested rhythm

- Record verdicts as they arrive: a wrong-person reply, a pass decision, a bid result.
- Run `outbound improve report --since <first of last month>` monthly. Anything under "for a principal to decide" gets a promote-or-retire decision.
- `unmeasured` in the JSON names elements with no cases yet: the places where the system is still guessing.

## Not built

- Only the engagement drafter tags its output automatically. Lead, ownership, screen, brief, conversation and underwriting verdicts record the champion version unless `--version` is given.
- Challenger variants exist only for first-touch templates. Other elements need their own variant switch before a challenger can run.
- No scheduled run. The comparison does not correct for looking at the report many times, or for a different mix of steps or sectors between versions.
- The verdict ledger is not yet part of the `forget` flow; it holds case keys, not names.

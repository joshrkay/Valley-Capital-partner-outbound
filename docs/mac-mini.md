# The worker on a Mac mini

How to run the platform's worker on a principal's own Mac, beside or instead of GitHub Actions.

Code: `src/platform/schedule.mjs`, `scripts/mini/`. Tests: `test/schedule.test.mjs`. Command: `outbound mini tick`.

## Status

- Built and tested on Linux with stand-ins for the database and the worker. **It has not run on a Mac.** The first tick on the mini is the test: run it by hand with `--dry-run` before loading the launchd job.
- The script's file-permission check has two branches (GNU `stat`, then macOS `stat`). Only the GNU branch has run.

## What a tick does

One tick is one run of `.github/workflows/platform-worker.yml`:

1. If queueing is on, queue every scheduled job that has come due since the last tick.
2. Run the queue (`--max`, 20 by default).
3. Run the checks that follow what came due (`platform verify ...`).

It prints job ids, kinds and outcomes only, as the workflow does. It exits non-zero when a job or a check fails.

The schedule is data (`SCHEDULE` in `src/platform/schedule.mjs`), copied from the workflow's cron lines, and a test fails if the two differ. Change both together.

## What it adds over GitHub Actions

| | GitHub Actions | Mac mini |
|---|---|---|
| Runs the queue | hourly, weekdays, 12:17 to 23:17 UTC | hourly, every day |
| A job queued from the web app on a weekend | waits until Monday | runs within the hour |
| A missed scheduled time | not retried | caught up at the next tick, once, up to eight days back |
| Start delay | often hours (the 23:37 UTC listener has started near 03:30) | launchd starts on the minute |

## Two ways to use it

**A. Extra runner (start here).** GitHub Actions keeps the schedule. The mini only runs the queue, seven days a week. Leave `OUTBOUND_MINI_QUEUE` unset. Both workers can run at once: each job is claimed by one of them.

**B. The mini is the scheduler.** Set `OUTBOUND_MINI_QUEUE=true` on the mini and set the repository variable `PLATFORM_ENABLED` to anything but `true`. Do both in the same sitting. With both schedulers on, every scheduled job is queued twice.

In B the gates move too. The workflow reads repository variables; the mini reads the same names from its environment file: `COUNTIES_ENABLED`, `FDICSALES_ENABLED`, `SBA504_ENABLED`, `PEOPLE_BUILD_ENABLED`, `FILINGS_ENABLED`, `AREA_ENABLED`, `SCORING_STRICT`. Only the word `true` switches one on.

## Setup

1. Install Node 22 or newer and poppler (`brew install node poppler`). The county read needs `pdftotext`.
2. Clone the repository and run `npm ci`.
3. Create the environment file, outside the repository, readable by you only:

   ```bash
   mkdir -p ~/.valley-outbound && touch ~/.valley-outbound/env && chmod 600 ~/.valley-outbound/env
   ```

   Put in it, one `NAME=value` per line: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and whichever of `ANTHROPIC_API_KEY`, `PERPLEXITY_API_KEY`, `CENSUS_API_KEY` the jobs you run need. Add the gates for mode B. The script refuses a file anyone else can read, and a file inside the repository.
4. Check the database first: `set -a; source ~/.valley-outbound/env; set +a; npm run outbound -- platform doctor`.
5. Try a tick by hand: `scripts/mini/run-tick.sh --dry-run` (add `--queue` to see what mode B would queue).
6. Copy `scripts/mini/com.valleycapital.outbound-worker.plist` to `~/Library/LaunchAgents/`, replace `REPLACE_WITH_REPO_PATH` and `REPLACE_WITH_HOME`, then:

   ```bash
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.valleycapital.outbound-worker.plist
   ```

   The log is `~/.valley-outbound/worker.log`. To stop: `launchctl bootout gui/$(id -u)/com.valleycapital.outbound-worker`.

## Things to know

- **Sleep.** launchd runs a missed time once when the Mac wakes. In mode B the tick then queues each schedule it slept through once, oldest first, and nothing older than eight days. A first tick on a new machine looks back one hour only, so it does not replay the week.
- **The clock file.** `~/.valley-outbound/mini-state.json` (or `OUTBOUND_MINI_STATE`) holds the time of the last tick that queued. It is written only after queueing succeeded: a tick that could not reach the database queues the same entries next time. Delete it to make the next tick look back one hour.
- **A failed job stops nothing.** The queue is run to the end and the checks still run; the tick then exits non-zero. Nothing notifies you: read the log, or the Status page in the web app.
- **The service key is on this machine.** It can read and write everything in the platform. Keep the Mac's disk encrypted (FileVault) and the file at mode 600.
- **FDIC orders are not part of the tick.** `outbound sources run fdicorders` reads and writes a local data folder, not the platform, and needs a browser (`npm run fdic-orders:setup`). It stays a command a principal runs by hand on this machine.

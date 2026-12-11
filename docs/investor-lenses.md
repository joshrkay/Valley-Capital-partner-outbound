# Investor lenses

A lens reads one deal through the published discipline of a well-known investor. It answers a short list of questions from the
deal's file, each as **holds**, **fails** or **cannot tell**, and names the document that would settle what is open.

## What a lens is, and is not

- **A discipline, not a person.** A lens applies principles the investor put in print. It does not speak as them, quote them or say
  what they would do. A read that names the investor is refused in code.
- **Not a bid.** A lens sees the same code-computed file the underwriting panel sees and does no arithmetic. Every dollar figure
  and percentage in its text is checked against the same allowed set; one figure outside it blocks the read.
- **Not a decision.** The model answers questions. Code turns the answers into a lean: any "fails" is *Fails this lens*; otherwise
  any "cannot tell" is *Cannot tell yet*; otherwise *Passes this lens*. A principal decides.
- **Each lens reads alone.** Every prompt is built from one data block before any model is called, and no lens sees another.

## The three lenses

They are defined in `investor-lenses.json`. The principles are paraphrases written for this firm, and the file is marked for a
principal to read and strike or reword anything the firm does not hold.

| Lens | Drawn from | What it tests | Read the original |
|---|---|---|---|
| Downside first | Sam Zell | What is owned if the first plan fails, basis against replacement cost, new supply, who buys it in a bad market, how many things must go right | *Am I Being Too Subtle?* (2017); "The Grave Dancer", Real Estate Review (1976) |
| Price against value, and where we are in the cycle | Howard Marks | Why the seller is selling, what is already in the price, where the common view could be wrong, margin for error, the cycle | *The Most Important Thing* (2011); *Mastering the Market Cycle* (2018); Oaktree memos |
| Earning power you can understand | Warren Buffett | What the property earns today, whether five-year earnings can be estimated, whether it is inside the firm's competence, what could force a sale, whether the case works with no market improvement | Berkshire Hathaway shareholder letter for 2013 (the farm and the New York building) |

Why these three: each has a long public record on buying when others must sell, and they test different things, so they disagree
usefully. To add a lens, add an entry to `investor-lenses.json` with at least one published source, three to eight principles and
three to eight questions. The file is validated when it is loaded.

## Running it

```
outbound panel lenses --list                          # the lenses, their principles and sources
outbound panel lenses --deal ID --dry-run             # the exact prompts; no model is called
outbound panel lenses --deal ID                       # reads the data room's packet through all three
outbound panel lenses --deal ID --only downside_first,earning_power
outbound panel lenses --show --deal ID                # the latest stored run
```

A run is written to `panel/<deal>/lenses/<date>.json` and `.md` in the private data folder and noted in the audit log. The output
ends with one list of the documents that would settle what the lenses could not tell. Expect many "cannot tell" answers on a thin
file: replacement cost, new supply and the seller's motive are rarely in a first packet, and the lens says so rather than guessing.

The model job is `investorLens` in `models.json` (Haiku, in line with the recorded cost decision). A packet the analysis engine
refuses reaches no model.

## What is not built

- The lenses are not a step in the pipeline graph and are not on the console. They run from the command line only.
- They are not on the agent roster (`agents.json`), so the agent builder cannot yet give a lens a brief.
- They are not scored in the improvement loop, so nothing yet records whether a lens's "fails" proved right.
- No lens has been run against a live model.

## Open-source underwriting agents: what is out there (December 2026)

A search of GitHub and the web found no mature open-source commercial real estate underwriting agent to adopt. What exists is
small and unproven:

| Project | What it is | Licence | Worth |
|---|---|---|---|
| `UWMD-OSP/UW-Markdown` | A proposed open file format for underwriting documents | MIT | Worth watching as an interchange format; young, two stars |
| `deverseli800/rent-roll-parser` | PDF and Excel rent rolls to JSON with a model | MIT | A reference for hard rent-roll layouts; our reader is code-first and flags instead of guessing |
| `linuxphile/rei-agent` | A Claude Code plugin for real estate investment analysis | none stated | No licence, so not reusable |
| `karlpolen/real_estate_underwriting` | Notes and R models on property-level underwriting | none stated | Reading on method only; no licence, last updated 2019 |

None has meaningful adoption, and none handles note purchases, which is this firm's business. The better source of knowledge
turned out to be the investors' own published writing, which is what the lenses use. Vendor products (rent-roll and T-12
extraction, offering-memorandum readers) exist but are closed.

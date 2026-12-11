# How we build an agent

An agent here has two parts.

1. **What it is.** Its job, the actions it may take, what it may read, its guardrails and who signs off its work. This is fixed in
   `agents.json` and in code, and is described in [agent-team.md](agent-team.md). Changing it is a development change.
2. **How it should work with you.** How it sounds, what it leads with, what it asks, what it never does, and when it stops and hands
   the work to a person. This is the **brief**, and a principal writes it in their own words, by typing or by speaking.

This page is about the second part.

## Explaining it

Open the console (`npm run console`), go to **Agents**, and choose **Explain how it should work** on an agent's card. Or use the
command line:

```
outbound agents brief --agent detective --text "Keep it short and plain. Lead with who holds the note today. If you are not sure, stop and say what record I should pull."
```

Say it the way you would brief a new analyst. One instruction a sentence, at most 24 sentences and 4,000 characters.

**Speaking.** On the console page, press **Speak** and talk; each pause ends a sentence. The button appears only in a browser that
can turn speech into text. The browser does that, not the console, and some browsers send the audio to their maker to do it. So say
how the agent should behave and leave names and deal details out. On a Mac, the system's own dictation works in the box as well.
From the command line, dictate into a text file and pass `--file PATH --spoken`.

## What happens to your words

Nothing is rewritten and no model is involved. Each sentence is filed, by the words in it, under one of five headings:

| Heading | A sentence lands here when it says |
|---|---|
| When it stops and hands to a person | "stop and", "hand it over", "if you are not sure", "check with me" |
| What it never does | "never", "do not", "avoid" |
| How it sounds | "short", "plain", "tone", "formal", "jargon" |
| What it asks and reports | "ask", "lead with", "show me", "summarize" |
| What it always does | anything else |

You are shown the result before anything is stored.

## What a brief cannot do

A sentence that asks for one of these is named back to you with the reason, and the brief is not activated until it is reworded or
removed:

- sending, replying or contacting anyone on its own, or approving its own work
- inventing or guessing a person, a contact detail or a figure
- reading a listing site
- switching off a rule, a check, a limit or a sign-off, or setting the fixed instructions aside
- writing to anyone after an opt-out or a bounce
- holding an email address, a phone number or a web address

Restating a rule is fine: "Never guess a name" is accepted. The check reads words, so it is a first line, not the last one. The
last line is unchanged: every check in code (the guard, the linter, the quote and figure checks, the sign-off gates) runs exactly as
before, whatever a brief says.

## Activating it

```
outbound agents brief --agent detective --file ~/briefs/detective.txt --by "Your Name" --activate
outbound agents briefs                      # every agent's active brief
outbound agents retire --agent detective --by "Your Name"
```

A brief is activated under a principal's name. It becomes the next numbered version; the one before it is kept and marked replaced.
Retiring switches the active brief off, and the agent goes back to its fixed instructions alone. Each activation and retirement is
written to the audit log. Briefs live in `agent-briefs/` in the private data folder, never in the repository.

## What activating changes

- **An agent that runs on a model** (Detective, Conversations, Data-room reader, Underwriting sponsor, Credit skeptic, IC chair):
  the active brief is added beneath the agent's fixed instructions on every run. The block says, in the prompt itself, that it is
  about manner only and that anything above it wins.
- **An agent that is code only** (Scout, Market analyst, Screen, Outreach): the brief changes nothing when the agent runs. It is the
  team's record of how the agent should behave. The builder says this before you activate. Changing what the code does is a
  development request, and the brief is the place to write down what you want.

## Limits to know about

- The two underwriting reviewers must stay independent. Give each its own brief; do not paste one into both.
- The investor lenses ([investor-lenses.md](investor-lenses.md)) are not on the roster, so they cannot be given a brief yet.
- A brief is not yet a version in the improvement loop (`methods.json`), so the loop cannot compare one brief against another.
- A brief is free text. Do not put a person's name in it; the forget flow does not read `agent-briefs/`.
- The Speak button has not been tried in a real browser by the tests, which exercise the page and its actions over HTTP only.

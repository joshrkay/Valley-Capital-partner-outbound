// The agent team's command names and help text (docs/agent-team.md). Constants only: the handlers live in cli-team.mjs at the repository
// root, beside cli.mjs, because they load each agent's module on demand and src/ allows no dynamic import (test/deals-handoff.test.mjs).
export const TEAM_COMMANDS = Object.freeze(['agents', 'pipeline', 'detective', 'conversation', 'dataroom', 'panel', 'macro', 'signals']);

export const TEAM_HELP = `
  The agent team (docs/agent-team.md). Each agent researches, reads or drafts; a principal decides and sends.
  outbound agents list | spec --agent ID | check        the roster: each agent's job, what it may read, its checks and who signs off
  outbound agents brief --agent ID (--text "..." | --file PATH) [--spoken] [--by NAME --activate]
                                                        the agent builder (docs/agent-builder.md): say in your own words how an agent should
                                                        work; it is sorted, checked against the fixed rules, and shown back. --activate stores it
  outbound agents briefs [--agent ID] | retire --agent ID --by NAME     each agent's active brief; switch one off
  outbound pipeline start --lead-file PATH --by NAME [--dry-run] [--thread ID] [--chair]
                                                        one LangGraph thread per lead (docs/agent-graph.md): the agents run in order and the
                                                        thread stops at every point a principal decides; --dry-run stops before any model call
  outbound pipeline list | show --thread ID [--json]    every thread and what it is waiting on; one thread's path, activity and open question
  outbound pipeline resume --thread ID --gate G --by NAME --answer '{"json":...}' | --answer-file PATH
                                                        a named principal answers the open gate; a wrong gate or a bad answer is refused
  outbound pipeline graph [--mermaid]                   the nodes and edges of the graph
  outbound detective questions --lead-file PATH         what is still unproven about who holds the debt (no model)
  outbound detective run --lead-file PATH [--dry-run] [--institution-domains a.com,b.com] [--primary-domains x.gov]
                                                        researches the open questions from public records; every finding is quote-checked
  outbound detective show --lead ID | reply --category C [--text T]   the stored verdict; a reply turned into a proposed ownership verdict
  outbound conversation plan|draft --account ID --category C [--reply-date D] [--subject T] [--snippet T | --snippet-file PATH]
                         [--entry ID] [--sort] [--seat SEAT] [--sector S] [--sender ID]
                                                        a coaching card and a suggested reply after a lender answers; never sent, never put in Gmail
  outbound conversation stage --account ID --stage S --by NAME | status --account ID | classify --category C --snippet T | playbook
  outbound dataroom open --deal ID --sector S --metro M --by NAME | add --deal ID --file PATH --kind K --by NAME | list --deal ID
  outbound dataroom extract --deal ID --doc DOC --by NAME [--dry-run]   reads a PDF with a model; figures stay unconfirmed
  outbound dataroom figures --deal ID | confirm --deal ID --figure F --by NAME | resolve --deal ID --field F --doc DOC --reason T --by NAME
  outbound dataroom packet --deal ID [--evaluate] [--out PATH] [--json] | requests --deal ID
                                                        the cited underwriting packet, its conflicts and gaps; the document request list
  outbound panel run --deal ID [--file PACKET.json] [--dry-run] [--chair]   two independent underwriting reads and the chair's memo
  outbound panel show --deal ID | resolve --deal ID --disagreement d-KEY --settled-by DOC --favored sponsor|skeptic|neither --by NAME | scores
  outbound panel lenses --deal ID [--file PACKET.json] [--only id,id] [--dry-run] | --list | --show --deal ID
                                                        the same file read through three investors' published disciplines (docs/investor-lenses.md):
                                                        each question answered holds, fails or cannot tell; never a bid, never a decision
  outbound macro series | import --file PATH --by NAME | sync [--only id,id] | brief [--sector S]
  outbound macro view --sector S --metro M [--submarket X] [--outreach-only]   macro, metro and submarket in one view
  outbound signals sources [--county C] | import --type T --county C --from-file PATH --source TEXT --by NAME [--commercial-only]
  outbound signals list | stack --leads PATH | leads [--min-score N] [--out PATH] | fetch [--only ID]
                                                        tax delinquency, liens, receiverships and sale notices, stacked onto leads
`;

// Command handlers for the agent team (docs/agent-team.md): the pipeline graph, the Detective, Conversations, the data-room reader, the underwriting
// panel, the macro layer and the distress signals. Kept out of cli.mjs, which only dispatches here. Every handler prints and returns;
// none sends a message, approves a draft or touches a mailbox.
import { readFileSync, writeFileSync, lstatSync, existsSync } from 'node:fs';
import { insideRepo } from './src/paths.mjs';
import { safeId } from './src/store.mjs';
import { makeClient } from './src/model.mjs';
import { loadMethods } from './src/improve.mjs';
import { TEAM_COMMANDS, TEAM_HELP } from './src/team-help.mjs';

export { TEAM_COMMANDS, TEAM_HELP };

const MAX_INPUT_BYTES = 2 * 1024 * 1024;

const need = (flags, k) => { if (!flags[k] || flags[k] === true) throw new Error(`--${k} is required.`); return String(flags[k]); };
const opt = (flags, k) => (flags[k] && flags[k] !== true ? String(flags[k]) : undefined);
const list = (flags, k) => (opt(flags, k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const today = () => new Date().toISOString().slice(0, 10);

// A file a principal hands in (a lead, a packet, a sheet): prospect data, so never from inside the repository.
function readOutside(file, what) {
  if (insideRepo(file)) throw new Error(`The ${what} must be outside the repository: it is prospect data.`);
  const st = lstatSync(file);
  if (!st.isFile() || st.size > MAX_INPUT_BYTES) throw new Error(`The ${what} must be a regular file no larger than 2 MiB.`);
  return readFileSync(file, 'utf8');
}
const readJsonOutside = (file, what) => JSON.parse(readOutside(file, what));
const oneLead = (file) => { const v = readJsonOutside(file, 'lead file'); return Array.isArray(v) ? v[0] : v; };
const manyLeads = (file) => { const v = readJsonOutside(file, 'leads file'); return Array.isArray(v) ? v : v.leads ?? [v]; };
function writeOutside(file, value) {
  if (insideRepo(file)) throw new Error('--out must be outside the repository: it is prospect data.');
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('--out must not be a symbolic link.');
  writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}

// The agent builder (docs/agent-builder.md): a principal's own words on how one agent should work, typed here or in a text file.
const BRIEF_USAGE = 'Usage: outbound agents brief --agent ID (--text "..." | --file PATH) [--spoken] [--by NAME --activate] | briefs [--agent ID] | retire --agent ID --by NAME';
async function agentBriefs({ sub, flags, dir, out, team }) {
  const B = await import('./src/agent-brief.mjs');
  const T = await import('./src/agent-team.mjs');
  if (sub === 'briefs') {
    const ids = opt(flags, 'agent') ? [safeId(need(flags, 'agent'))] : team.agents.map((a) => a.id);
    const rows = ids.map((id) => ({ agent: T.agentSpec(team, id), active: B.activeBrief({ dir, agentId: id }), versions: B.loadBriefs({ dir, agentId: id }).versions }));
    if (flags.json) return out(rows.map((r) => ({ agentId: r.agent.id, active: r.active, versions: r.versions })));
    return out(rows.map((r) => (r.active ? B.renderBrief({ ...r.active, agentId: r.agent.id, agentName: r.agent.name, effect: B.briefEffect(r.agent) }) : `${r.agent.name}: no active brief. It works from its fixed instructions alone.`)).join('\n\n'));
  }
  if (sub === 'retire') { const r = B.retireBrief({ dir, agentId: safeId(need(flags, 'agent')), by: need(flags, 'by') }); return out(flags.json ? r : `Brief version ${r.version} for ${r.agentId} is retired. The agent works from its fixed instructions alone.`); }
  const agent = T.agentSpec(team, safeId(need(flags, 'agent')));
  const said = opt(flags, 'file') ? readOutside(need(flags, 'file'), 'brief file') : need(flags, 'text');
  const source = flags.spoken ? 'spoken' : 'typed';
  if (!flags.activate) { const preview = B.composeBrief({ agent, said, source }); if (preview.conflicts.length) process.exitCode = 1; return out(flags.json ? preview : B.renderBrief(preview)); }
  const saved = B.activateBrief({ dir, agent, said, source, by: need(flags, 'by') });
  return out(flags.json ? saved : `${B.renderBrief({ ...saved, agentName: agent.name })}\n\nActivated.`);
}

async function agents({ sub, flags, dir, out }) {
  const T = await import('./src/agent-team.mjs');
  const team = T.loadAgentTeam();
  if (sub === 'list' || !sub) return out(flags.json ? team : T.renderAgentTeam(team));
  if (sub === 'spec') { const spec = T.agentSpec(team, need(flags, 'agent')); return out(flags.json ? spec : T.renderAgentSpec(spec)); }
  if (sub === 'check') {
    const problems = T.checkAgentTeam({ team });
    if (problems.length) process.exitCode = 1;
    return out(problems.length ? problems.map((p) => `- ${p}`).join('\n') : `All ${team.agents.length} agents check out: every module, model job, method element and command exists.`);
  }
  if (['brief', 'briefs', 'retire'].includes(sub)) return agentBriefs({ sub, flags, dir, out, team });
  throw new Error(`Usage: outbound agents list | spec --agent ID | check\n${BRIEF_USAGE}`);
}

async function detective({ sub, flags, dir, rules, out }) {
  const D = await import('./src/detective.mjs');
  if (sub === 'questions') {
    const r = D.deriveOpenQuestions({ lead: oneLead(need(flags, 'lead-file')) });
    return out(flags.json ? r : r.questions.map((q) => `${q.researchable ? '?' : 'x'} ${q.id}: ${q.ask}${q.researchable ? '' : `  (blocked: ${q.blockedBy})`}\n    pull: ${q.pull}`).join('\n'));
  }
  if (sub === 'run') {
    const dryRun = !!flags['dry-run'];
    const cfg = D.detectiveConfig(rules.models);
    const r = await D.runDetective({
      client: dryRun ? null : await makeClient({ timeout: cfg.timeoutMs }), dir, lead: oneLead(need(flags, 'lead-file')), models: rules.models, methods: loadMethods(), dryRun,
      institutionDomains: list(flags, 'institution-domains'), primaryDomains: list(flags, 'primary-domains'),
    });
    if (dryRun) return out(flags.json ? r : `${r.system}\n\n---\n\n${r.user}`);
    if (!r.ok) process.exitCode = 1;
    if (flags.json) return out(r);
    return out(r.ok ? `${D.renderDetective(D.readDetective({ dir, leadId: r.leadId }))}\n\nWritten: ${r.path}  (cost $${(r.costUsd ?? 0).toFixed(4)})` : `The Detective did not finish: ${r.reason}`);
  }
  if (sub === 'show') {
    const rec = D.readDetective({ dir, leadId: need(flags, 'lead') });
    if (!rec) throw new Error('No Detective record for that lead. Run: outbound detective run --lead-file PATH');
    return out(flags.json ? rec : D.renderDetective(rec));
  }
  if (sub === 'reply') return out(D.replyToOwnershipVerdict({ category: need(flags, 'category'), text: opt(flags, 'text') ?? '', leadId: opt(flags, 'lead') ?? null, methods: loadMethods() }));
  throw new Error('Usage: outbound detective questions|run --lead-file PATH [--dry-run] | show --lead ID | reply --category C [--text T] [--lead ID]');
}

async function replyFromFlags({ C, flags, rules, playbook }) {
  const snippet = opt(flags, 'snippet-file') ? readOutside(opt(flags, 'snippet-file'), 'snippet file') : opt(flags, 'snippet') ?? '';
  const base = { category: need(flags, 'category'), date: opt(flags, 'reply-date') ?? today(), subject: opt(flags, 'subject') ?? '', snippet, ...(opt(flags, 'return-date') ? { returnDate: opt(flags, 'return-date') } : {}) };
  if (opt(flags, 'entry')) return { ...base, objection: opt(flags, 'entry'), objectionSource: 'principal' };
  if (!flags.sort) return base;
  if (!rules.models.objectionSort) throw new Error('models.json has no objectionSort job.');
  const sorted = await C.classifyObjectionWithModel({ client: await makeClient(), cfg: rules.models.objectionSort, prices: rules.models.prices, category: base.category, subject: base.subject, snippet, playbook });
  return sorted.id !== C.UNKNOWN && sorted.source === 'model' ? { ...base, objection: sorted.id, objectionSource: 'model' } : base;
}

async function conversation({ sub, flags, dir, rules, ctx, loadAccount, out }) {
  const C = await import('./src/conversations.mjs');
  const playbook = C.loadConversationPlaybook();
  if (sub === 'playbook') return out(playbook);
  if (sub === 'classify') {
    const args = { category: need(flags, 'category'), subject: opt(flags, 'subject') ?? '', snippet: opt(flags, 'snippet') ?? '', playbook };
    return out(flags.sort ? await C.classifyObjectionWithModel({ ...args, client: await makeClient(), cfg: rules.models.objectionSort, prices: rules.models.prices }) : C.classifyObjection(args));
  }
  if (sub === 'plan' || sub === 'draft') {
    const { loadCreKnowledge } = await import('./src/cre-veteran.mjs');
    const c = ctx();
    const args = {
      dir, account: loadAccount(dir, need(flags, 'account')), reply: await replyFromFlags({ C, flags, rules, playbook }), seat: opt(flags, 'seat') ?? null, sector: opt(flags, 'sector') ?? null,
      senderId: opt(flags, 'sender') ?? c.senders[0]?.id ?? null, playbook, rules, knowledge: loadCreKnowledge().knowledge, ctx: c, methods: loadMethods(),
    };
    if (sub === 'plan') { const card = C.planResponse(args); return out(flags.json ? card : C.renderConversationCard(card)); }
    const r = C.writeResponseDraft(args);
    if (!r.ok) process.exitCode = 1;
    return out(flags.json ? r : `${C.renderConversationCard(r.card)}\n\nWritten: ${r.path}`);
  }
  if (sub === 'stage') {
    const accountId = safeId(need(flags, 'account'));
    const r = C.recordStage({ dir, accountId, stage: need(flags, 'stage'), by: need(flags, 'by'), date: opt(flags, 'date') ?? null });
    return out(`Recorded: ${accountId} is at ${r.stage}.`);
  }
  if (sub === 'status') {
    const accountId = safeId(need(flags, 'account'));
    const status = C.threadStatus({ dir, accountId, asOfDate: opt(flags, 'as-of') ?? today(), stalledAfterDays: playbook.timing?.stalledAfterDays ?? null });
    const result = C.conversationResult({ history: status.history, methods: loadMethods(), accountId });
    return out(flags.json ? { status, result } : `${C.renderThreadStatus(status)}${result.decided && result.command ? `\n\nFor the improvement loop: ${result.command}` : ''}`);
  }
  throw new Error('Usage: outbound conversation plan|draft --account ID --category C [--reply-date D] [--snippet T] [--entry ID] [--sort] | classify | stage --account ID --stage S --by NAME | status --account ID | playbook');
}

async function dataroom({ sub, flags, dir, rules, out }) {
  const R = await import('./src/dataroom.mjs');
  const dealId = () => safeId(need(flags, 'deal'));
  if (sub === 'open') return out(R.openDataRoom({ dir, dealId: dealId(), sector: need(flags, 'sector'), metro: need(flags, 'metro'), holderKind: opt(flags, 'holder') ?? 'bank', assetId: opt(flags, 'asset-id') ?? null, by: need(flags, 'by') }));
  if (sub === 'add') return out(R.registerDocument({ dir, dealId: dealId(), file: need(flags, 'file'), kind: need(flags, 'kind'), by: need(flags, 'by'), asOf: opt(flags, 'as-of') ?? null }));
  if (sub === 'list') return out(R.listDocuments({ dir, dealId: dealId() }));
  if (sub === 'figures') return out(R.loadFigures({ dir, dealId: dealId() }));
  if (sub === 'confirm') return out(R.confirmFigure({ dir, dealId: dealId(), figureId: need(flags, 'figure'), by: need(flags, 'by') }));
  if (sub === 'resolve') return out(R.resolveConflict({ dir, dealId: dealId(), field: need(flags, 'field'), docId: need(flags, 'doc'), by: need(flags, 'by'), reason: need(flags, 'reason') }));
  if (sub === 'extract') {
    if (flags['dry-run']) {
      const { doc, bytes } = R.loadDocument({ dir, dealId: dealId(), docId: need(flags, 'doc') });
      return out(JSON.stringify(R.buildExtractionMessages({ doc, bytes }), (k, v) => (k === 'data' && typeof v === 'string' ? `<${v.length} base64 characters>` : v), 2));
    }
    const r = await R.extractDocument({ dir, dealId: dealId(), docId: need(flags, 'doc'), client: await makeClient(), models: rules.models, by: need(flags, 'by') });
    if (!r.ok) process.exitCode = 1;
    return out(r);
  }
  if (sub === 'packet' || sub === 'requests') {
    const { loadAnalysisPlaybooks, evaluatePacket, renderAnalysisEvaluation } = await import('./src/analysis.mjs');
    const { playbooks, metros } = loadAnalysisPlaybooks();
    const asOfDate = opt(flags, 'as-of') ?? today();
    const packet = R.buildPacket({ dir, dealId: dealId(), asOfDate, playbooks, methods: loadMethods() });
    if (sub === 'requests') return out(R.renderRequestList(packet));
    if (opt(flags, 'out')) writeOutside(opt(flags, 'out'), packet);
    if (flags.json) return out(packet);
    return out(`${R.renderDataRoomSummary(packet)}${flags.evaluate ? `\n\n${renderAnalysisEvaluation(evaluatePacket({ packet, playbooks, metros, asOfDate }))}` : ''}`);
  }
  throw new Error('Usage: outbound dataroom open --deal ID --sector S --metro M --by NAME | add --deal ID --file PATH --kind K --by NAME | list|figures|packet|requests --deal ID | extract --deal ID --doc DOC --by NAME [--dry-run] | confirm --deal ID --figure F --by NAME | resolve --deal ID --field F --doc DOC --reason T --by NAME');
}

async function panel({ sub, flags, dir, rules, out }) {
  const P = await import('./src/uw-panel.mjs');
  const dealId = () => safeId(need(flags, 'deal'));
  // Investor lenses (docs/investor-lenses.md): the same file, read through the published discipline of a few well-known investors.
  if (sub === 'lenses') {
    const L = await import('./src/investor-lenses.mjs');
    if (flags.list) return out(flags.json ? L.loadLenses() : L.renderLensList(L.loadLenses()));
    if (flags.show) { const stored = L.loadLensRun({ dir, dealId: dealId(), run: opt(flags, 'run') ?? null }); return out(flags.json ? stored : L.renderLenses(stored)); }
    const { loadAnalysisPlaybooks } = await import('./src/analysis.mjs');
    const { playbooks, metros } = loadAnalysisPlaybooks();
    const packet = opt(flags, 'file')
      ? readJsonOutside(opt(flags, 'file'), 'packet file')
      : (await import('./src/dataroom.mjs')).buildPacket({ dir, dealId: dealId(), asOfDate: opt(flags, 'as-of') ?? today(), playbooks, methods: loadMethods() });
    const dryRun = !!flags['dry-run'];
    const r = await L.runLenses({ dir, dealId: dealId(), packet, client: dryRun ? null : await makeClient(), models: rules.models, playbooks, metros, only: list(flags, 'only'), dryRun });
    if (!r.ok) { process.exitCode = 1; return out(flags.json ? r : `The lenses did not run: the packet was refused (${r.reason}).`); }
    if (dryRun) return out(flags.json ? r : r.prompts.map((p) => `== ${p.lensId} (${p.model})\n${p.system}\n\n---\n\n${p.user}`).join('\n\n'));
    // No lens gave a usable read: a script calling this should see a failure, not a clean exit.
    if (!r.lenses.some((l) => l.status === L.LENS_STATUS.USABLE)) process.exitCode = 1;
    return out(flags.json ? r : `${L.renderLenses(r)}\n\nWritten: ${r.path}`);
  }
  if (sub === 'run') {
    const { loadAnalysisPlaybooks } = await import('./src/analysis.mjs');
    const { playbooks, metros } = loadAnalysisPlaybooks();
    const methods = loadMethods();
    // With no packet file, the packet comes straight from the data room: the reader hands the panel its cited numbers.
    const packet = opt(flags, 'file')
      ? readJsonOutside(opt(flags, 'file'), 'packet file')
      : (await import('./src/dataroom.mjs')).buildPacket({ dir, dealId: dealId(), asOfDate: opt(flags, 'as-of') ?? today(), playbooks, methods });
    const dryRun = !!flags['dry-run'];
    const client = dryRun ? null : await makeClient();
    const clients = dryRun ? {} : { sponsor: client, skeptic: client, ...(flags.chair ? { chair: client } : {}) };
    const r = await P.runPanel({ dir, dealId: dealId(), packet, clients, models: rules.models, playbooks, metros, methods, dryRun });
    if (!r.ok) process.exitCode = 1;
    if (flags.json || dryRun) return out(r);
    return out(r.ok ? `${r.memo}\n\nWritten: ${r.memoPath}` : `The panel refused the packet: ${r.reason}\n${(r.errors ?? []).map((e) => `- ${typeof e === 'string' ? e : e.message ?? JSON.stringify(e)}`).join('\n')}`);
  }
  if (sub === 'show') {
    const rec = P.loadPanel({ dir, dealId: dealId(), run: opt(flags, 'run') ?? null });
    if (!rec) throw new Error('No panel run stored for that id.');
    return out(flags.json ? rec : P.renderPanelMemo(rec));
  }
  if (sub === 'resolve') return out(P.recordResolution({ dir, dealId: dealId(), disagreementId: need(flags, 'disagreement'), settledBy: need(flags, 'settled-by'), favored: need(flags, 'favored'), by: need(flags, 'by'), run: opt(flags, 'run') ?? null }));
  if (sub === 'scores') { const t = P.tallyResolutions({ dir, since: opt(flags, 'since') ?? null }); return out(flags.json ? t : P.renderResolutionTally(t)); }
  throw new Error('Usage: outbound panel run --deal ID [--file PACKET.json] [--dry-run] [--chair] | show --deal ID [--run R] | resolve --deal ID --disagreement d-KEY --settled-by DOC --favored sponsor|skeptic|neither --by NAME | scores [--since D]');
}

async function macro({ sub, flags, dir, rules, out }) {
  const M = await import('./src/macro.mjs');
  const series = M.loadMacroSeries();
  if (sub === 'series') return out(flags.json ? series : series.series.map((s) => `${String(s.id).padEnd(34)} ${String(s.cadence ?? '').padEnd(10)} ${String(s.use ?? '').padEnd(14)} ${M.fetchAdapterOf(series, s) ? 'fetched' : 'hand import'}  ${s.label}`).join('\n'));
  if (sub === 'import') {
    const file = need(flags, 'file');
    const text = readOutside(file, 'macro file');
    return out(M.importMacroObservations({ dir, records: /\.csv$/i.test(file) ? M.parseMacroCsv(text) : JSON.parse(text), by: need(flags, 'by'), series }));
  }
  if (sub === 'sync') {
    const r = await M.syncMacro({ dir, series, only: opt(flags, 'only') ? list(flags, 'only') : null, userAgent: rules.config.sba504?.userAgent ?? null });
    if (r.outcome === 'failed') process.exitCode = 1;
    return out(flags.json ? r : [`Macro sync: ${r.outcome} (${r.requests} request(s))`, ...Object.entries(r.series).map(([id, s]) => `  ${id.padEnd(34)} ${s.outcome}${s.latest ? `  latest ${s.latest.date}` : ''}${s.error ? `  ${s.error}` : ''}`)].join('\n'));
  }
  const asOfDate = opt(flags, 'as-of') ?? today();
  if (sub === 'brief') { const b = M.buildMacroBrief({ dir, asOfDate, sector: opt(flags, 'sector') ?? null, series, methods: loadMethods() }); return out(flags.json ? b : M.renderMacroBrief(b)); }
  if (sub === 'view') {   // macro, then metro, then submarket: what the engagement plan and the underwriting packet both read
    const { buildSubmarketBrief } = await import('./src/market-intel.mjs');
    const { latestPack } = await import('./src/market.mjs');
    const sector = need(flags, 'sector');
    const methods = loadMethods();
    const view = M.composeMarketView({
      macroBrief: M.buildMacroBrief({ dir, asOfDate, sector, series, methods }),
      submarketBrief: buildSubmarketBrief({ dir, sector, metro: need(flags, 'metro'), submarket: opt(flags, 'submarket') ?? null, asOfDate, metros: rules.metros.metros }),
      marketPack: latestPack(dir), methods,
    });
    return out(flags.json ? view : M.renderMarketView(view, { use: flags['outreach-only'] ? 'outreach_safe' : null }));
  }
  throw new Error('Usage: outbound macro series | import --file PATH --by NAME | sync [--only id,id] | brief [--sector S] | view --sector S --metro M [--submarket X] [--outreach-only]');
}

async function signals({ sub, flags, dir, rules, out }) {
  const S = await import('./src/distress-signals.mjs');
  const X = await import('./src/distress-signals-match.mjs');
  const signalRules = S.loadSignalRules();
  const asOfDate = opt(flags, 'as-of') ?? today();
  if (sub === 'sources') return out(S.renderSignalAccess({ rules: signalRules, county: opt(flags, 'county') ?? null }));
  if (sub === 'import') {
    const r = S.importDistressSignalsFile({ dir, file: need(flags, 'from-file'), signalType: need(flags, 'type'), county: need(flags, 'county'), source: need(flags, 'source'), by: need(flags, 'by'), rollDate: opt(flags, 'roll-date') ?? null, requireCommercialClass: !!flags['commercial-only'], rules: signalRules });
    return out(flags.json ? r : S.renderImportReport(r));
  }
  if (sub === 'fetch') {
    const F = await import('./src/sources/distress.mjs');
    const r = await F.runDistressFetch({ dir, decisions: rules.config.distressSignals ?? {}, only: opt(flags, 'only') ? list(flags, 'only') : null, rules: signalRules });
    return out(flags.json ? r : F.renderFetchReport(r));
  }
  const stored = () => S.readSignals({ dir, county: opt(flags, 'county') ?? null, asOfDate, includeExpired: !!flags.all, rules: signalRules });
  if (sub === 'list') return out(stored());
  if (sub === 'stack') {
    const r = X.applyStacksToLeads({ leads: manyLeads(need(flags, 'leads')), signals: stored(), asOfDate, rules: signalRules, methods: loadMethods() });
    return out(flags.json ? r : X.renderStackedLeads(r));
  }
  if (sub === 'leads') {
    const r = X.signalsToLeads({ signals: stored(), leads: opt(flags, 'leads') ? manyLeads(opt(flags, 'leads')) : [], asOfDate, rules: signalRules, methods: loadMethods(), minScore: opt(flags, 'min-score') ? Number(opt(flags, 'min-score')) : null });
    if (opt(flags, 'out')) writeOutside(opt(flags, 'out'), r.leads);
    return out(flags.json ? r : X.renderSignalLeads(r));
  }
  throw new Error('Usage: outbound signals sources [--county C] | import --type T --county C --from-file PATH --source TEXT --by NAME | fetch [--only ID] | list [--county C] [--all] | stack --leads PATH | leads [--leads PATH] [--min-score N] [--out PATH]');
}

// ---- The pipeline graph (docs/agent-graph.md): one thread per lead, every agent a node, a principal at every gate --------------------
// What the graph's nodes are given: the rule files, the guard's context (read fresh at each step) and the model clients. With no key
// there are no clients: a step that needs a model then fails with that reason, and is retried once the key is set.
async function pipelineDeps({ rules, ctx, flags, dryRun = false }) {
  const { loadCreKnowledge } = await import('./src/cre-veteran.mjs');
  const { loadAnalysisPlaybooks } = await import('./src/analysis.mjs');
  const base = { rules, ctx, knowledge: loadCreKnowledge().knowledge, playbooks: loadAnalysisPlaybooks().playbooks, methods: loadMethods(), dryRun };
  if (dryRun || !process.env.ANTHROPIC_API_KEY) return { ...base, clients: {} };
  const { detectiveConfig } = await import('./src/detective.mjs');
  const client = await makeClient();
  return {
    ...base, institutionDomains: list(flags, 'institution-domains'), primaryDomains: list(flags, 'primary-domains'),
    clients: { detective: await makeClient({ timeout: detectiveConfig(rules.models).timeoutMs }), sponsor: client, skeptic: client, ...(flags.chair ? { chair: client } : {}) },
  };
}

function answerFromFlags(flags) {
  const file = opt(flags, 'answer-file');
  if (file) return readJsonOutside(file, 'answer file');
  try { return JSON.parse(need(flags, 'answer')); }
  catch (error) { throw new Error(`--answer must be one JSON object, for example --answer '{"decision":"pass"}' (${error.message}). Or use --answer-file PATH.`); }
}

const PIPELINE_USAGE = 'Usage: outbound pipeline start --lead-file PATH --by NAME [--dry-run] [--thread ID] | list | show --thread ID [--json] | resume --thread ID --gate G --by NAME --answer \'{"json":...}\' | --answer-file PATH | graph [--mermaid]';

async function pipeline({ sub, flags, dir, rules, ctx, out }) {
  const P = await import('./src/graph/pipeline.mjs');
  if (sub === 'graph') return out(flags.mermaid ? P.renderMermaid() : P.describeGraph());
  if (sub === 'list') { const rows = await P.listThreads({ dir }); return out(flags.json ? rows : P.renderThreadList(rows)); }
  const show = (view) => { if (view.status === 'failed') process.exitCode = 1; return out(flags.json ? view : P.renderThread(view)); };
  if (sub === 'show') {
    const view = await P.getThread({ dir, threadId: safeId(need(flags, 'thread')) });
    if (!view) throw new Error('No pipeline thread with that id. See: outbound pipeline list');
    return out(flags.json ? view : P.renderThread(view));
  }
  if (sub === 'start') {
    const dryRun = !!flags['dry-run'];
    return show(await P.startThread({ dir, lead: oneLead(need(flags, 'lead-file')), by: need(flags, 'by'), threadId: opt(flags, 'thread') ?? null, dryRun, deps: await pipelineDeps({ rules, ctx, flags, dryRun }) }));
  }
  if (sub === 'resume') {
    return show(await P.resumeThread({ dir, threadId: safeId(need(flags, 'thread')), gate: need(flags, 'gate'), answer: answerFromFlags(flags), by: need(flags, 'by'), deps: await pipelineDeps({ rules, ctx, flags }) }));
  }
  throw new Error(PIPELINE_USAGE);
}

const HANDLERS = Object.freeze({ agents, pipeline, detective, conversation, dataroom, panel, macro, signals });

// cli.mjs calls this for the commands in TEAM_COMMANDS.
export async function runTeamCommand({ cmd, sub, flags, dir, rules, ctx, loadAccount, out }) {
  const handler = HANDLERS[cmd];
  if (!handler) throw new Error(`Not an agent-team command: ${cmd}`);
  // Each active brief a principal gave an agent rides on that agent's model jobs (src/agent-brief.mjs).
  const { withGuidance } = await import('./src/agent-brief.mjs');
  const briefed = rules?.models ? { ...rules, models: withGuidance(rules.models, { dir }) } : rules;
  return handler({ sub, flags, dir, rules: briefed, ctx, loadAccount, out });
}


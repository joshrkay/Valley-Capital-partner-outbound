// What the pipeline's nodes are given from outside (docs/agent-graph.md): model clients, rule files, the guard's context and the clock.
// They are held in the closure the graph is built with and never written to the thread's state. Each accessor fails with a sentence
// that says what is missing, at the node that needs it, so a thread can be inspected (getThread) with no dependencies at all.
import { loadContext } from '../guard.mjs';
import { loadSignalRules } from '../distress-signals.mjs';
import { loadMacroSeries } from '../macro.mjs';
import { loadConversationPlaybook } from '../conversations.mjs';
import { withGuidance } from '../agent-brief.mjs';

const once = (make) => { let made = false; let value; return () => { if (!made) { value = make(); made = true; } return value; }; };

export function resolveDeps(deps, dir) {
  const d = deps ?? {};
  const need = (name, what) => { if (d[name] === undefined || d[name] === null) throw new Error(`The pipeline was started without ${what} (deps.${name}), which this step needs.`); return d[name]; };
  // Each active brief a principal gave an agent rides on that agent's model jobs (src/agent-brief.mjs).
  const rules = () => { const r = need('rules', 'the house rules'); return { ...r, models: withGuidance(r.models, { dir }) }; };
  return {
    dryRun: d.dryRun === true,
    clients: d.clients ?? {},
    methods: d.methods ?? null,   // null leaves every output untagged, as writeEngagementDraft does
    institutionDomains: d.institutionDomains ?? [],
    primaryDomains: d.primaryDomains ?? [],
    now: () => (typeof d.now === 'function' ? d.now() : d.now instanceof Date ? d.now : new Date()),
    rules,
    knowledge: () => need('knowledge', 'the veteran knowledge base'),
    playbooks: () => need('playbooks', 'the analysis playbooks'),
    metros: () => d.metros ?? rules().metros?.metros ?? [],
    // The guard's context, read fresh each time: a node that logs an event must not leave the next node a stale touch log.
    // A fixed object (a test's) is copied, so logging an event never changes the caller's arrays.
    ctx: () => {
      if (typeof d.ctx === 'function') return d.ctx();
      if (d.ctx) return { ...d.ctx, touches: [...(d.ctx.touches ?? [])], suppression: [...(d.ctx.suppression ?? [])] };
      return loadContext({ dir, config: rules().config });
    },
    signalRules: once(() => d.signalRules ?? loadSignalRules()),
    macroSeries: once(() => d.macroSeries ?? loadMacroSeries()),
    conversationPlaybook: once(() => d.conversationPlaybook ?? loadConversationPlaybook()),
  };
}

// The model client for one job. A missing one is a failed step with a plain reason, never a skipped step.
export function clientFor(deps, name, who) {
  const client = deps.clients?.[name];
  if (!client) throw new Error(`No model client was given for ${who} (deps.clients.${name}). Set ANTHROPIC_API_KEY and retry, or run with --dry-run to stop before any model call.`);
  return client;
}

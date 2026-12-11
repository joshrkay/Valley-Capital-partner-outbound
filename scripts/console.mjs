#!/usr/bin/env node
// Deal Desk console — runnable entrypoint (docs/console.md).
//   node scripts/console.mjs [--port 3848] [--as-of YYYY-MM-DD]
// Binds to 127.0.0.1 only. Reads OUTBOUND_DATA_DIR (never created here; it must sit outside the repository). Loading a page only
// reads. The forms that store something are listed in CONSOLE_ROUTES (src/console/server.mjs), each under the name a principal
// types. Nothing in the console approves a draft, creates a mailbox draft, sends anything or records a touch.
import { randomBytes } from 'node:crypto';
import { createConsoleServer, CONSOLE_DEFAULT_PORT, CONSOLE_HOST } from '../src/console/server.mjs';

const USAGE = 'Usage: node scripts/console.mjs [--port N] [--as-of YYYY-MM-DD]   (PORT and OUTBOUND_DATA_DIR are read from the environment)';
const MAX_PORT = 65535;
const KEY_BYTES = 24;
const PIPELINE_NEEDS = Object.freeze(['describeGraph', 'startThread', 'listThreads', 'getThread', 'resumeThread']);
const TEAM_NEEDS = Object.freeze(['loadAgentTeam']);

function parseArgs(argv, env) {
  const out = { port: env.PORT ?? String(CONSOLE_DEFAULT_PORT), asOf: new Date().toISOString().slice(0, 10) };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { help: true };
    if (a === '--port') out.port = argv[++i];
    else if (a.startsWith('--port=')) out.port = a.slice('--port='.length);
    else if (a === '--as-of') out.asOf = argv[++i];
    else if (a.startsWith('--as-of=')) out.asOf = a.slice('--as-of='.length);
    else throw new Error(`Unknown argument "${a}".\n${USAGE}`);
  }
  const port = Number(out.port);
  if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) throw new Error(`Port must be an integer from 0 to ${MAX_PORT}, got "${out.port}".`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(out.asOf))) throw new Error(`--as-of must be YYYY-MM-DD, got "${out.asOf}".`);
  return { port, asOf: out.asOf };
}

// The pipeline and the roster are other modules' work. If one is missing, fails to load, or lacks a function the console calls, the
// console starts without it and that part of each page says "not available yet". The reason goes to the terminal, never to a page.
async function optional(load, needs, what) {
  try {
    const mod = await load();
    const missing = needs.filter((name) => typeof mod[name] !== 'function');
    if (missing.length) throw new Error(`it does not export ${missing.join(', ')}`);
    return Object.freeze(Object.fromEntries(needs.map((name) => [name, mod[name]])));
  } catch (err) {
    process.stderr.write(`[warn] ${what} is not available (${err?.code === 'ERR_MODULE_NOT_FOUND' ? 'not built yet' : err?.message ?? err}).\n`);
    return null;
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2), process.env);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(2);
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const pipeline = await optional(() => import('../src/graph/pipeline.mjs'), PIPELINE_NEEDS, 'The agent pipeline');
  const team = await optional(() => import('../src/agent-team.mjs'), TEAM_NEEDS, 'The agent team');
  // A new key each start: only the browser that opens the printed link can read or change anything (src/console/server.mjs).
  const key = randomBytes(KEY_BYTES).toString('hex');
  let server;
  try {
    server = createConsoleServer({ dir: process.env.OUTBOUND_DATA_DIR || null, asOfDate: args.asOf, pipeline, team, key });
  } catch (err) {
    process.stderr.write(`The console refused to start: ${err.message}\n`);
    process.exit(1);
  }
  server.on('error', (err) => {
    process.stderr.write(`Console server error: ${err.message}\n`);
    process.exit(1);
  });
  server.listen(args.port, () => {
    const { port } = server.address();
    const status = server.consoleContext.dataStatus;
    process.stdout.write(`Deal Desk is running. Open this link (it carries this run's key, so keep it to yourself):\n  http://${CONSOLE_HOST}:${port}/?k=${key}\n(data dir: ${status}; Ctrl+C to stop)\n`);
    if (status !== 'readable') process.stdout.write('No data folder attached: every page will say so. Set OUTBOUND_DATA_DIR and restart.\n');
    if (!pipeline) process.stdout.write('The agent pipeline is not available yet: Leads, sign-offs and the graph will say so.\n');
    if (!team) process.stdout.write('The agent team is not available yet: the Agents page will say so.\n');
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();

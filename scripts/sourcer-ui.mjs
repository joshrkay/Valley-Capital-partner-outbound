#!/usr/bin/env node
// Local Interactive Sourcer & Veteran Outreach Workbench — runnable entrypoint.
//   node scripts/sourcer-ui.mjs [--port 3847] [--as-of YYYY-MM-DD]
// Binds to 127.0.0.1 only. Reads OUTBOUND_DATA_DIR (never created here; it must sit outside the repository). Two forms store
// something in it, each under the name a principal types: the Market Intel listings paste and the Improvement verdict form.
// Nothing in the workbench sends email or LinkedIn messages, writes a draft, approves one or touches Gmail.
import { createWorkbenchServer, WORKBENCH_DEFAULT_PORT, WORKBENCH_HOST } from '../src/sourcer-workbench.mjs';

const USAGE = 'Usage: node scripts/sourcer-ui.mjs [--port N] [--as-of YYYY-MM-DD]   (PORT and OUTBOUND_DATA_DIR are read from the environment)';
const MAX_PORT = 65535;

function parseArgs(argv, env) {
  const out = { port: env.PORT ?? String(WORKBENCH_DEFAULT_PORT), asOf: new Date().toISOString().slice(0, 10) };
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

function main() {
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
  let server;
  try {
    server = createWorkbenchServer({ dir: process.env.OUTBOUND_DATA_DIR || null, asOfDate: args.asOf });
  } catch (err) {
    process.stderr.write(`Workbench refused to start: ${err.message}\n`);
    process.exit(1);
  }
  for (const e of server.workbenchState.errors) process.stderr.write(`[warn] ${e}\n`);
  server.on('error', (err) => {
    process.stderr.write(`Workbench server error: ${err.message}\n`);
    process.exit(1);
  });
  server.listen(args.port, () => {
    const { port } = server.address();
    const status = server.workbenchState.dataDir.status;
    process.stdout.write(`Sourcer Workbench running at http://${WORKBENCH_HOST}:${port}/  (data dir: ${status}; Ctrl+C to stop)\n`);
    if (status !== 'readable') process.stdout.write('No data folder attached: the Market Intel, Engagement Plan and Improvement tabs will say so. Set OUTBOUND_DATA_DIR and restart.\n');
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();

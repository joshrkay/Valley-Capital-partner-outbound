// Preloaded into the real command line by test/austin-cli.test.mjs for the spike. Two things, and nothing reaches the network:
//  1. The command line reads config.json from the repository root and has no way to take another; here only that one read is answered with the shipped file plus a recorded decision
//     for Austin (a test fixture, not a real decision). The file on disk is never changed.
//  2. fetch is the fake City service of test/austin-fake.mjs, and every request path is written to the file FAKE_LOG. FAKE_MODE: desc (the description changed), meta404 (the metadata
//     request fails), anything else (good metadata).
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { fakeAustin, DECIDED } = await import('./austin-fake.mjs');
const { LICENCE_DESCRIPTION } = await import('./austin-kit.mjs');

const realRead = fs.readFileSync;
const CONFIG = join(ROOT, 'config.json');
fs.readFileSync = (p, ...rest) => {
  if (String(p) !== CONFIG) return realRead(p, ...rest);
  const c = JSON.parse(realRead(p, 'utf8'));
  c.place = { ...c.place, austin: { ...c.place.austin, ...DECIDED.place.austin } };
  return JSON.stringify(c);
};
syncBuiltinESMExports();

const mode = process.env.FAKE_MODE;
const fake = fakeAustin(mode === 'desc' ? { description: LICENCE_DESCRIPTION.replace('informational', 'official') } : mode === 'meta404' ? { failMeta: 404 } : {});
globalThis.fetch = async (u, init) => { appendFileSync(process.env.FAKE_LOG, `fetch ${new URL(String(u)).pathname}\n`); return fake.fetchImpl(u, init); };

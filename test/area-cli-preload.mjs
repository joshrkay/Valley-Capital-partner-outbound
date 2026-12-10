// Loaded with `node --import` by the command-line tests in test/area-fix.test.mjs: it replaces the global fetch with the fake Census (test/area-fake.mjs) so the real
// command line can run end to end with no network, and makes every wait one millisecond. A request to any host but api.census.gov throws. FAKE_CENSUS holds the fake's
// options as JSON; FAKE_LOG, a file outside the data folder, gets one line per request (path and whether it carried a key).
import { appendFileSync } from 'node:fs';
import { fakeCensus } from './area-fake.mjs';

const fake = fakeCensus(JSON.parse(process.env.FAKE_CENSUS ?? '{}'));
globalThis.fetch = async (input, init) => {
  const u = new URL(String(input));
  if (u.host !== 'api.census.gov') throw new Error('blocked host');
  if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${u.pathname} key=${u.searchParams.has('key')}\n`);
  return fake.fetchImpl(input, init);
};
const wait = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => wait(fn, Math.min(ms ?? 0, 1), ...rest);

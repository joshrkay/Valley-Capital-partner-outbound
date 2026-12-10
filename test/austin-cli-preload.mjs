// Preloaded into the command line in test/austin-cli.test.mjs: any use of fetch is written to the file FAKE_LOG and then fails, so a test can show the command line
// made no request. Nothing here reaches the network.
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url) => { appendFileSync(process.env.FAKE_LOG, `fetch ${typeof url === 'string' ? url.split('?')[0] : 'request'}\n`); throw new Error('no network in this test'); };

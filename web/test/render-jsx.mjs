// Test helper: render one of the app's .jsx components to static HTML, so a test can assert on what a principal would read. No new dependency: the JSX is transpiled with the SWC that
// Next already bundles, and rendered with react-dom/server, both from web/node_modules. A component rendered this way may import only React, relative .mjs files and other relative .jsx files
// (the panels under test do not import app/ui.jsx, which reaches the session and next/headers).
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(WEB, 'package.json'));
const swc = req('next/dist/build/swc/index.js');
const { renderToStaticMarkup } = req('react-dom/server');
const React = req('react');
let bindings = null;

const out = mkdtempSync(join(tmpdir(), 'jsx-'));
process.on('exit', () => { try { rmSync(out, { recursive: true, force: true }); } catch { /* best effort */ } });
const done = new Map();

async function compile(file) {
  if (done.has(file)) return done.get(file);
  const target = join(out, `${relative(WEB, file).replace(/[^A-Za-z0-9]/g, '_')}.mjs`);
  const url = pathToFileURL(target).href;
  done.set(file, url);
  bindings ??= swc.loadBindings();
  await bindings;
  const r = await swc.transform(readFileSync(file, 'utf8'), { filename: file, jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } }, target: 'es2022' }, module: { type: 'es6' } });
  let code = r.code;
  const subs = [...code.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
  for (const spec of subs) {
    const abs = resolve(dirname(file), spec);
    const to = abs.endsWith('.jsx') ? await compile(abs) : pathToFileURL(abs).href;
    code = code.split(`'${spec}'`).join(`'${to}'`).split(`"${spec}"`).join(`"${to}"`);
  }
  code = code.replace(/from\s+['"]react\/jsx-runtime['"]/g, `from '${pathToFileURL(req.resolve('react/jsx-runtime')).href}'`).replace(/from\s+['"]react['"]/g, `from '${pathToFileURL(req.resolve('react')).href}'`);
  writeFileSync(target, code);
  return url;
}

// `file` is relative to web/ (for example 'app/deals/[id]/market-panel.jsx'); `props` are the component's props.
export async function renderHtml(file, props) {
  const mod = await import(await compile(join(WEB, file)));
  return renderToStaticMarkup(React.createElement(mod.default, props));
}

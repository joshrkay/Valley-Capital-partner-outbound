// Sourcer Workbench — the page's inline stylesheet and browser script (served with a per-response nonce by src/sourcer-workbench.mjs).
// No external request of any kind. The script builds every result with createElement and textContent: a string that came from
// a lead, a listing or a module's message is never parsed as HTML.

export const CSS = `
:root{--bg:#f7f7f5;--panel:#fff;--ink:#1c1d1f;--muted:#62666d;--line:#e2e2de;--accent:#1d5fd0;--hot:#b4261d;--good:#1d7a46;--chip:#eef0f3;
--live:#d9f2e3;--ready:#e3ecfb;--pilot:#efe7fb;--manual:#fbf3dc;--seller:#fde9dc;--paid:#f6e0e0;--gap:#f3d6d6}
@media (prefers-color-scheme:dark){:root{--bg:#121417;--panel:#1a1d21;--ink:#e8e9eb;--muted:#9aa0a8;--line:#2c3037;--accent:#7aa7ff;--hot:#ff7b72;--good:#56d38a;--chip:#252a31;
--live:#173a27;--ready:#1b2b45;--pilot:#2b2140;--manual:#3a3218;--seller:#3d2618;--paid:#3a1d1d;--gap:#4a1e1e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
header{padding:16px 20px;border-bottom:1px solid var(--line);background:var(--panel);display:flex;flex-wrap:wrap;gap:8px 16px;align-items:baseline}
header h1{font-size:17px;margin:0}header .muted{font-size:12px}
nav{display:flex;gap:4px;overflow-x:auto;padding:8px 16px;border-bottom:1px solid var(--line);background:var(--panel)}
nav button{border:0;background:none;color:var(--muted);padding:8px 12px;border-radius:6px;font:inherit;cursor:pointer;white-space:nowrap}
nav button[aria-selected=true]{background:var(--chip);color:var(--ink);font-weight:600}
main{padding:16px 20px;max-width:1400px;margin:0 auto}section[role=tabpanel][hidden]{display:none}
h3{font-size:14px;margin:20px 0 8px}h4{font-size:13px;margin:16px 0 6px}.muted{color:var(--muted);font-size:12px}.empty{color:var(--muted);padding:12px;border:1px dashed var(--line);border-radius:8px}
.notice{padding:10px 12px;border-left:3px solid var(--accent);background:var(--panel);border-radius:4px}.errors{color:var(--hot)}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;background:var(--chip);font-size:11px;font-weight:600;letter-spacing:.02em}
.badge.hot{color:var(--hot)}.badge.good{color:var(--good)}.badge.bad{color:var(--muted);text-decoration:line-through}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.stat{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 12px;min-width:110px}
.stat .n{display:block;font-size:20px;font-weight:700}.row{margin:4px 0}.card{margin:12px 0}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:8px;background:var(--panel)}
table{border-collapse:collapse;width:100%}th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
thead th{font-size:12px;color:var(--muted);font-weight:600;position:sticky;top:0;background:var(--panel)}
caption{text-align:left;padding:8px 10px;font-size:12px;color:var(--muted)}
td.st{font-size:11px;white-space:nowrap}.st.automated_live{background:var(--live)}.st.ready_to_enable{background:var(--ready)}.st.offline_pilot{background:var(--pilot)}
.st.manual_free{background:var(--manual)}.st.seller_only{background:var(--seller)}.st.paid_only{background:var(--paid)}.st.gap{background:var(--gap)}.st.na{color:var(--muted)}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:20px}
label span{display:block;font-size:12px;color:var(--muted);margin-bottom:3px}label.check{display:flex;gap:6px;align-items:center;font-size:13px}label.wide{grid-column:1/-1}
fieldset.checks{grid-column:1/-1;border:1px solid var(--line);border-radius:8px;display:flex;flex-wrap:wrap;gap:8px 18px}
input,select,textarea{width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--ink);font:inherit}
input[type=checkbox]{width:auto}textarea{resize:vertical;margin-top:8px}select:disabled{opacity:.55}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.actions{grid-column:1/-1;margin-top:6px}button[type=submit],button.secondary{padding:8px 14px;border-radius:6px;border:1px solid var(--accent);background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
button.secondary{background:none;color:var(--accent)}button.small{padding:3px 8px;font-size:12px;margin-left:8px}.result{margin-top:12px}
pre{white-space:pre-wrap;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px;font:12px/1.5 ui-monospace,Menlo,monospace;margin:6px 0}
details{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin:6px 0}summary{cursor:pointer;font-weight:600}
ol.gaps li{margin:8px 0}code{font:12px ui-monospace,Menlo,monospace;background:var(--chip);padding:2px 6px;border-radius:4px;display:inline-block;margin-top:4px}
ul.items{list-style:none;padding:0;margin:6px 0}ul.items li{margin:6px 0}ul.items code{white-space:pre-wrap;word-break:break-word}
@media (max-width:640px){main,header{padding:12px 16px}nav{padding:8px}}`;

export const CLIENT_JS = `(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const tabs = $$('nav [role=tab]');
  const show = (id) => {
    for (const t of tabs) { const on = t.dataset.tab === id; t.setAttribute('aria-selected', String(on)); $('#panel-' + t.dataset.tab).hidden = !on; }
    try { history.replaceState(null, '', '#' + id); } catch (e) { /* history unavailable; the tab still switches */ }
  };
  for (const t of tabs) t.addEventListener('click', () => show(t.dataset.tab));
  $('nav').addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const i = tabs.indexOf(document.activeElement);
    if (!step || i < 0) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    next.focus(); show(next.dataset.tab);
  });
  const start = location.hash.slice(1);
  show(tabs.some((t) => t.dataset.tab === start) ? start : 'desk');

  const filterShadow = () => {
    const q = ($('#shadow-q')?.value || '').toLowerCase(); const k = $('#shadow-kind')?.value || ''; const p = $('#shadow-priority')?.value || '';
    for (const r of $$('#panel-shadow tbody tr')) r.hidden = !((!q || r.dataset.text.includes(q)) && (!k || r.dataset.kind === k) && (!p || r.dataset.priority === p));
  };
  for (const id of ['#shadow-q', '#shadow-kind', '#shadow-priority']) $(id)?.addEventListener('input', filterShadow);
  $('#obj-q')?.addEventListener('input', (e) => { const q = e.target.value.toLowerCase(); for (const d of $$('#obj-list details')) d.hidden = q && !d.dataset.text.includes(q); });

  const TONES = ['hot', 'good', 'neutral', 'bad'];
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; };
  const tone = (t, fallback) => (TONES.includes(t) ? t : fallback);
  const copyTo = async (text, btn, done) => {
    try { await navigator.clipboard.writeText(text); btn.textContent = done; }
    catch (e) { btn.textContent = 'Select the text and press Cmd/Ctrl+C'; }
  };
  const pick = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
  const collect = (form) => {
    const body = {};
    for (const input of form.elements) {
      if (!input.name) continue;
      if (input.dataset.type === 'boolean') { body[input.name] = input.checked; continue; }
      if (input.value === '') continue;
      body[input.name] = input.dataset.type === 'number' ? Number(input.value) : input.value;
    }
    return body;
  };
  const renderTable = (box, t, caption) => {
    const wrap = el('div', 'scroll'); const table = el('table'); table.setAttribute('aria-label', caption);
    const head = el('tr'); for (const h of t.headers) { const th = el('th', '', h); th.scope = 'col'; head.appendChild(th); }
    const thead = el('thead'); thead.appendChild(head); table.appendChild(thead);
    const tbody = el('tbody');
    for (const row of t.rows) { const tr = el('tr'); for (const cell of row) tr.appendChild(el('td', '', cell)); tbody.appendChild(tr); }
    table.appendChild(tbody); wrap.appendChild(table); box.appendChild(wrap);
  };
  const renderItem = (it) => {
    const li = el('li');
    if (it.badge) li.appendChild(el('span', 'badge ' + tone(it.tone, 'neutral'), it.badge));
    if (it.pre != null) { li.appendChild(el('pre', '', it.pre)); return li; }
    if (it.copy != null) {
      li.appendChild(el('code', '', it.copy));
      const btn = el('button', 'secondary small', 'Copy command'); btn.type = 'button';
      btn.addEventListener('click', () => copyTo(it.copy, btn, 'Copied — run it yourself'));
      li.appendChild(btn); return li;
    }
    li.appendChild(el('span', '', (it.badge ? ' ' : '') + it.text)); return li;
  };
  const renderBlocks = (box, blocks) => {
    for (const b of blocks) {
      box.appendChild(el('h4', '', b.heading));
      if (b.note) box.appendChild(el('p', 'muted', b.note));
      if (b.table) renderTable(box, b.table, b.heading);
      if (b.items && b.items.length) { const ul = el('ul', 'items'); for (const it of b.items) ul.appendChild(renderItem(it)); box.appendChild(ul); }
    }
  };
  const render = (box, verdict, text, badgeTone, blocks) => {
    box.textContent = '';
    if (verdict) box.appendChild(el('span', 'badge ' + badgeTone, verdict));
    if (text && (badgeTone === 'hot' || !blocks)) box.appendChild(el('pre', '', text));
    if (blocks) renderBlocks(box, blocks);
  };
  for (const form of $$('form[data-api]')) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const box = document.getElementById(form.dataset.out);
      render(box, '', 'Working…', 'good', null);
      try {
        const res = await fetch(form.dataset.api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collect(form)) });
        const env = await res.json();
        if (!env.ok) { render(box, 'ERROR', env.error || 'Request failed.', 'hot', env.data && env.data.blocks); return; }
        const verdict = env.data.headline ?? (form.dataset.verdict ? pick(env.data.result, form.dataset.verdict) : '');
        const blocks = env.data.blocks || null;
        render(box, String(verdict ?? ''), blocks ? '' : env.data.text, tone(env.data.tone, 'good'), blocks);
        if (form.dataset.draft) document.getElementById(form.dataset.draft).value = env.data.result.draftText;
      } catch (err) { render(box, 'ERROR', 'Could not reach the local workbench, or the request was too large for it: ' + err.message, 'hot', null); }
    });
  }
  for (const btn of $$('[data-copy]')) {
    btn.addEventListener('click', async () => {
      const ta = document.getElementById(btn.dataset.copy);
      try { await navigator.clipboard.writeText(ta.value); btn.textContent = 'Copied — now send it yourself'; }
      catch (e) { ta.select(); btn.textContent = 'Press Cmd/Ctrl+C to copy'; }
    });
  }

  // The verdict form: the results and versions on offer follow the chosen element.
  const vf = $('#verdict-form');
  if (vf) {
    const list = (json) => { try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
    const fill = (select, values, blank) => {
      select.textContent = '';
      const first = el('option', '', blank); first.value = ''; select.appendChild(first);
      for (const v of values) { const o = el('option', '', v); o.value = v; select.appendChild(o); }
    };
    const sync = () => {
      const chosen = vf.elements.element.selectedOptions[0];
      const versions = list(chosen && chosen.dataset.versions);
      fill(vf.elements.result, list(chosen && chosen.dataset.results), '(choose a result)');
      fill(vf.elements.version, versions, versions.length ? '(choose the version that did this case)' : 'no challenger running');
      vf.elements.version.disabled = versions.length === 0; vf.elements.version.required = versions.length > 0;
    };
    vf.elements.element.addEventListener('change', sync); sync();
  }
})();`;

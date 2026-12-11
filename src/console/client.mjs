// Deal Desk console — the one browser script (served inline with a per-response nonce by src/console/server.mjs).
// No external request of any kind. Every result is built with createElement and textContent: a string that came from a lead, an
// agent or a module's message is never parsed as HTML. The script only posts JSON to this console's own /api routes.

export const CLIENT_JS = `(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; };
  const TONES = ['hot', 'good', 'neutral', 'bad'];
  const tone = (t, fallback) => (TONES.includes(t) ? t : fallback);
  const store = { get: (k) => { try { return sessionStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) { /* private mode: the message is simply not carried over */ } }, drop: (k) => { try { sessionStorage.removeItem(k); } catch (e) { /* nothing to drop */ } } };

  // A message carried across the reload that follows a recorded action.
  const flash = $('#flash'); const carried = store.get('flash');
  if (flash && carried) { flash.textContent = carried; store.drop('flash'); }

  // Record tabs: arrow keys move between tabs, Home and End jump, and only the selected tab is in the tab order.
  for (const set of $$('[data-tabset]')) {
    const tabs = $$('[role=tab]', set); if (!tabs.length) continue;
    const key = 'tab:' + location.pathname;
    const show = (tab, focus) => {
      for (const t of tabs) { const on = t === tab; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; document.getElementById(t.getAttribute('aria-controls')).hidden = !on; }
      store.set(key, tab.id); if (focus) tab.focus();
    };
    set.classList.add('live');
    for (const t of tabs) t.addEventListener('click', () => show(t, false));
    set.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(document.activeElement); if (i < 0) return;
      const to = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
      if (to < 0) return; e.preventDefault(); show(tabs[to], true);
    });
    show(tabs.find((t) => t.id === store.get(key)) || tabs[0], false);
  }

  const copyTo = async (text, btn, done) => {
    try { await navigator.clipboard.writeText(text); btn.textContent = done; }
    catch (e) { btn.textContent = 'Select the text and press Cmd/Ctrl+C'; }
  };
  for (const btn of $$('[data-copy-text]')) btn.addEventListener('click', () => copyTo(btn.dataset.copyText, btn, 'Copied: run it yourself'));

  // A form's fields as one JSON object. An input with data-group="answer" lands in body.answer.
  const collect = (form) => {
    const body = {};
    for (const input of form.elements) {
      if (!input.name || input.disabled) continue;
      const into = input.dataset.group ? (body[input.dataset.group] = body[input.dataset.group] || {}) : body;
      if (input.type === 'radio') { if (input.checked) into[input.name] = input.value; continue; }
      if (input.dataset.type === 'boolean') { into[input.name] = input.checked; continue; }
      if (input.value === '') continue;
      into[input.name] = input.dataset.type === 'number' ? Number(input.value) : input.value;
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
      btn.addEventListener('click', () => copyTo(it.copy, btn, 'Copied: run it yourself'));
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
  const render = (box, headline, text, badgeTone, blocks) => {
    box.textContent = '';
    if (headline) box.appendChild(el('span', 'badge ' + badgeTone, headline));
    if (text) box.appendChild(el('pre', '', text));
    if (blocks) renderBlocks(box, blocks);
  };
  const samePage = (path) => typeof path === 'string' && path.charAt(0) === '/' && path.charAt(1) !== '/' && path.indexOf(String.fromCharCode(92)) < 0;

  for (const form of $$('form[data-api]')) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const by = e.submitter && e.submitter.dataset.api ? e.submitter : null;
      const api = by ? by.dataset.api : form.dataset.api;
      const reload = by ? by.hasAttribute('data-reload') : form.hasAttribute('data-reload');
      const box = document.getElementById(form.dataset.out);
      const buttons = $$('button[type=submit]', form);
      render(box, '', 'Working…', 'good', null);
      for (const b of buttons) b.disabled = true;
      try {
        const res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collect(form)) });
        const env = await res.json();
        if (!env.ok) { render(box, 'Not done', env.error || 'The request failed.', 'hot', env.data && env.data.blocks); return; }
        const d = env.data || {};
        if (samePage(d.redirect)) { store.set('flash', d.text || d.headline || 'Done.'); location.assign(d.redirect); return; }
        if (reload) { store.set('flash', d.text || d.headline || 'Done.'); location.reload(); return; }
        render(box, String(d.headline == null ? '' : d.headline), d.blocks ? '' : d.text, tone(d.tone, 'good'), d.blocks || null);
      } catch (err) { render(box, 'Not done', 'The console on this computer could not be reached, or the request was too large for it: ' + err.message, 'hot', null); }
      finally { for (const b of buttons) b.disabled = false; }
    });
  }

  // The verdict form on Reports: the results and versions on offer follow the chosen element.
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

  // The agent builder: Speak fills the box through the browser's own speech-to-text, where the browser has one. A pause ends a sentence.
  const said = $('#brief-said'); const speak = $('#speak'); const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (said && speak && Rec) {
    const status = $('#speak-status'); const form = $('#brief-form');
    $('#speak-row').hidden = false;
    let rec = null;
    const stop = (text) => { if (rec) { const r = rec; rec = null; r.stop(); } speak.setAttribute('aria-pressed', 'false'); speak.textContent = 'Speak'; status.textContent = text; };
    speak.addEventListener('click', () => {
      if (rec) { stop('Stopped. Read it over, fix anything misheard, then press "Show me how you read that".'); return; }
      rec = new Rec(); rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = false;
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (!e.results[i].isFinal) continue;
          const heard = String(e.results[i][0].transcript || '').trim(); if (!heard) continue;
          const sentence = heard.charAt(0).toUpperCase() + heard.slice(1) + ('.!?'.indexOf(heard.slice(-1)) < 0 ? '.' : '');
          said.value = (said.value.trim() ? said.value.trim() + ' ' : '') + sentence;
          form.elements.source.value = 'spoken';
        }
      };
      rec.onerror = (e) => stop(e.error === 'not-allowed' ? 'The browser was not allowed to use the microphone. Allow it for this page, or type instead.' : 'Speech stopped (' + e.error + '). Type instead, or press Speak again.');
      rec.onend = () => { if (rec) stop('Speech stopped. Press Speak to carry on.'); };
      speak.setAttribute('aria-pressed', 'true'); speak.textContent = 'Stop'; status.textContent = 'Listening…';
      rec.start();
    });
  }
})();`;

// Deal Desk console — the stylesheet (served inline with a per-response nonce; no external request, no web font, no icon set).
// Our own CSS in the layout patterns principals know from CRM tools: a global header, an object tab bar, list views, a record page
// with a highlights panel, a chevron stage Path, tabs and a side panel. Light and dark; every text pair is at least 4.5:1.
// The reused workbench panels (Market, Improvement) rely on the same class names as src/workbench-client.mjs.

export const CSS = `
:root{--bg:#f3f2f2;--panel:#fff;--ink:#181818;--muted:#5c5c5c;--line:#c9c9c9;--accent:#0b5cab;--on-accent:#fff;--hot:#a8231a;--good:#1d6b3a;--chip:#eceff4;--band:#e5eefb;
--p-done:#1d6b3a;--p-now:#0b5cab;--p-held:#8c4b02;--gate:#fff1d1;--shadow:0 1px 2px rgba(0,0,0,.12)}
@media (prefers-color-scheme:dark){:root{--bg:#15171a;--panel:#1f2227;--ink:#ecedee;--muted:#a8adb5;--line:#3d424b;--accent:#8ab8ff;--on-accent:#0b1220;--hot:#ff8f85;--good:#74dc9c;--chip:#2a2f37;--band:#1b2a41;
--gate:#3b2f12;--shadow:0 1px 2px rgba(0,0,0,.5)}}
*{box-sizing:border-box}html{scroll-padding-top:8px}
body{margin:0;background:var(--bg);color:var(--ink);font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
a{color:var(--accent)}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.skip{position:absolute;left:-999px;top:0;background:var(--panel);padding:8px 12px;z-index:5}.skip:focus{left:8px;top:8px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
header.global{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:8px 16px;background:var(--panel);border-bottom:1px solid var(--line)}
.brand{font-weight:700;font-size:16px;color:var(--ink);text-decoration:none;padding:4px 8px;border-radius:4px;background:var(--band)}
.search{display:flex;gap:6px;flex:1 1 280px;max-width:560px}.search input{flex:1}
.waiting{margin-left:auto;padding:5px 10px;border-radius:4px;border:1px solid var(--line);text-decoration:none;font-weight:600;color:var(--ink)}
.waiting.some{border-color:var(--hot);color:var(--hot)}.waiting.none{color:var(--muted);font-weight:400}
nav.objects{background:var(--panel);border-bottom:3px solid var(--accent);padding:0 16px;overflow-x:auto;box-shadow:var(--shadow)}
nav.objects ul{display:flex;gap:2px;list-style:none;margin:0;padding:0}
nav.objects a{display:block;padding:9px 14px;color:var(--ink);text-decoration:none;white-space:nowrap;border-top:3px solid transparent}
nav.objects a:hover{background:var(--chip)}nav.objects a[aria-current=page]{border-top-color:var(--accent);background:var(--band);font-weight:700}
main{padding:14px 16px 28px;max-width:1440px;margin:0 auto}main:focus{outline:none}
.crumbs ol{display:flex;flex-wrap:wrap;gap:4px;list-style:none;margin:0 0 8px;padding:0;color:var(--muted)}.crumbs li+li::before{content:"/";margin-right:4px}
h1{font-size:20px;margin:0 0 6px}h2{font-size:15px;margin:0 0 8px}h3{font-size:14px;margin:16px 0 6px}h4{font-size:13px;margin:14px 0 4px}
.muted{color:var(--muted)}.count{color:var(--muted);font-weight:400}
.lead-in{background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:4px;padding:10px 14px;margin:8px 0 14px;box-shadow:var(--shadow)}
.answer{font-size:15px;margin:0}.next{margin:4px 0 0}
.card{background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:12px 14px;margin:0 0 12px;box-shadow:var(--shadow)}
.card .card{box-shadow:none;margin:10px 0 0}
.empty{color:var(--muted);padding:10px 12px;border:1px dashed var(--line);border-radius:4px;margin:6px 0}
.notice{padding:8px 12px;border-left:3px solid var(--accent);background:var(--panel);border-radius:4px;margin:8px 0}.errors{color:var(--hot);border-left-color:var(--hot)}
.flash:empty{display:none}.flash{padding:8px 12px;margin:0 0 10px;border:1px solid var(--good);border-left-width:4px;border-radius:4px;background:var(--panel)}
.badge{display:inline-block;padding:1px 8px;border-radius:999px;background:var(--chip);border:1px solid var(--line);font-size:12px;font-weight:600}
.badge.hot{color:var(--hot);border-color:var(--hot)}.badge.good{color:var(--good);border-color:var(--good)}.badge.bad{color:var(--muted);text-decoration:line-through}
.highlights{background:var(--band);border:1px solid var(--line);border-radius:4px;padding:12px 14px;margin:0 0 10px}
.highlights .object{margin:0;color:var(--muted);font-size:12px;text-transform:none}.highlights .chips{margin:0 0 6px}
dl{margin:0}.fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px 18px}
.fields dt,.kv dt{color:var(--muted);font-size:12px}.fields dd,.kv dd{margin:0;font-weight:600;overflow-wrap:anywhere}
.kv>div{display:grid;grid-template-columns:minmax(110px,180px) 1fr;gap:4px 12px;padding:4px 0;border-bottom:1px solid var(--line)}.kv>div:last-child{border-bottom:0}.kv dd{font-weight:400}
ul.plain{margin:0;padding-left:18px}
.path-wrap{margin:0 0 12px;overflow-x:auto}.path{display:flex;list-style:none;margin:0;padding:0;min-width:min-content}
.path li{flex:1 0 auto;min-width:118px;padding:6px 22px 6px 26px;margin-right:-8px;background:var(--chip);color:var(--ink);text-align:center;
clip-path:polygon(0 0,calc(100% - 14px) 0,100% 50%,calc(100% - 14px) 100%,0 100%,14px 50%)}
.path li:first-child{clip-path:polygon(0 0,calc(100% - 14px) 0,100% 50%,calc(100% - 14px) 100%,0 100%);padding-left:14px}
.path-label{display:block;font-weight:600;white-space:nowrap}.path-state{display:block;font-size:11px}
.path li.done{background:var(--p-done);color:#fff}.path li.current{background:var(--p-now);color:#fff}.path li.current .path-label{text-decoration:underline}
.path li.held{background:var(--p-held);color:#fff}.path li.skipped{color:var(--muted)}.path li.skipped .path-label{text-decoration:line-through}
.record{display:grid;grid-template-columns:minmax(0,2fr) minmax(300px,1fr);gap:12px;align-items:start}
@media (max-width:900px){.record{grid-template-columns:1fr}}
[role=tablist]{display:flex;gap:2px;border-bottom:1px solid var(--line);margin:0 0 10px;overflow-x:auto}
[role=tab]{border:0;border-bottom:3px solid transparent;background:none;color:var(--ink);padding:8px 14px;font:inherit;cursor:pointer;white-space:nowrap}
[role=tab][aria-selected=true]{border-bottom-color:var(--accent);font-weight:700}[role=tabpanel][hidden]{display:none}
.tabset.live .panel-title{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.agent-panel{border-top:4px solid var(--accent)}.agent-panel .who{font-weight:700;font-size:14px;margin:0 0 4px}.question{font-size:14px;font-weight:600;margin:10px 0 6px}
.timeline{list-style:none;margin:0;padding:0 0 0 14px;border-left:2px solid var(--line)}.timeline li{position:relative;padding:0 0 12px 10px}
.timeline li::before{content:"";position:absolute;left:-20px;top:5px;width:10px;height:10px;border-radius:50%;background:var(--accent)}
.t-head time{color:var(--muted);font-size:12px;margin-left:6px}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px}.stat{background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:8px 12px;min-width:120px;box-shadow:var(--shadow)}
.stat .n{display:block;font-size:20px;font-weight:700}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;align-items:start}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:4px;background:var(--panel)}
table{border-collapse:collapse;width:100%}th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
thead th{font-size:12px;color:var(--muted);font-weight:700;background:var(--chip);white-space:nowrap}thead th a{color:inherit}tbody tr:hover{background:var(--chip)}
caption{text-align:left;padding:6px 10px;font-size:12px;color:var(--muted)}
.filters{display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin:0 0 10px}.filters label{flex:0 1 170px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}.stack{display:grid;gap:10px}
label span,legend{display:block;font-size:12px;color:var(--muted);margin-bottom:3px}label.check,label.radio{display:flex;gap:6px;align-items:center}label.check span,label.radio span{display:inline;margin:0;color:var(--ink);font-size:13px}
label.wide,.wide{grid-column:1/-1}fieldset{border:1px solid var(--line);border-radius:4px;margin:0;padding:6px 10px}fieldset.checks{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px 18px}
input,select,textarea{width:100%;padding:6px 8px;border:1px solid var(--muted);border-radius:4px;background:var(--panel);color:var(--ink);font:inherit}
input[type=checkbox],input[type=radio]{width:auto}textarea{resize:vertical}select:disabled{opacity:.6}
.actions{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;margin-top:4px}
button[type=submit],button.secondary{padding:6px 14px;border-radius:4px;border:1px solid var(--accent);background:var(--accent);color:var(--on-accent);font:inherit;font-weight:600;cursor:pointer}
button.secondary{background:var(--panel);color:var(--accent)}button.small{padding:2px 8px;font-size:12px}button[disabled]{opacity:.6;cursor:progress}
.result{margin-top:10px}.result:empty{display:none}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--chip);border:1px solid var(--line);border-radius:4px;padding:10px;font:12px/1.5 ui-monospace,Menlo,monospace;margin:6px 0}
code{font:12px ui-monospace,Menlo,monospace;background:var(--chip);padding:2px 6px;border-radius:4px;overflow-wrap:anywhere}
details{background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:8px 12px;margin:6px 0}summary{cursor:pointer;font-weight:600}
ul.items,ul.cmds{list-style:none;padding:0;margin:6px 0}ul.items li,ul.cmds li{margin:6px 0}ul.cmds li{display:grid;gap:4px}ul.cmds button{justify-self:start}
.agents{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}.agents .card{margin:0}
.graph{overflow-x:auto;border:1px solid var(--line);border-radius:4px;background:var(--panel);padding:8px}
.graph svg{display:block}.g-edge{fill:none;stroke:var(--muted);stroke-width:1.5}.g-edge.back{stroke-dasharray:4 4}.g-arrow{fill:var(--muted)}
.g-node text{fill:var(--ink);font:12px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}.g-node .g-kind{fill:var(--muted);font-size:10px}
.g-node.agent .g-shape{fill:var(--band);stroke:var(--accent);stroke-width:1.5}.g-node.code .g-shape{fill:var(--chip);stroke:var(--muted);stroke-width:1.5}
.g-node.gate .g-shape{fill:var(--gate);stroke:var(--p-held);stroke-width:2.5;stroke-dasharray:6 3}.g-node.end .g-shape{fill:var(--panel);stroke:var(--muted);stroke-width:1.5}
.g-count circle{fill:var(--p-now)}.g-count text{fill:#fff;font-weight:700;font-size:11px}.g-edge-label{fill:var(--ink);font-size:10px;paint-order:stroke;stroke:var(--panel);stroke-width:4px;stroke-linejoin:round}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;list-style:none;margin:8px 0 0;padding:0}.legend .key{display:inline-block;width:22px;height:12px;vertical-align:middle;margin-right:6px;border:1.5px solid var(--muted)}
.legend .key.agent{background:var(--band);border-color:var(--accent)}.legend .key.code{background:var(--chip);border-radius:6px}.legend .key.gate{background:var(--gate);border:2.5px dashed var(--p-held)}
footer.foot{display:flex;flex-wrap:wrap;gap:4px 18px;padding:10px 16px;color:var(--muted);font-size:12px;border-top:1px solid var(--line)}
@media (max-width:640px){main{padding:10px}header.global{padding:8px 10px}.waiting{margin-left:0}.kv>div{grid-template-columns:1fr}}`;

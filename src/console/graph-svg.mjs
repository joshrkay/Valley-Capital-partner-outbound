// Deal Desk console — the pipeline drawn as an inline SVG (docs/console.md). The layout is worked out here, in code: each step sits
// one column to the right of the latest step that leads into it (a layered, left-to-right drawing), and an edge that loops back to an
// earlier step is drawn dashed underneath. Geometry is in SVG attributes and colour in the page stylesheet, so the page needs no
// inline style. A step's kind is told three ways: its shape, its outline, and the word under its name (never by colour alone).
import { esc } from '../workbench-html.mjs';
import { humanize } from './data.mjs';

const NODE_W = 150;
const NODE_H = 48;
const GAP_X = 104;            // room for an edge's label between two columns
const GAP_Y = 22;
const PAD = 18;
const LOOP_DROP = 44;          // how far below the drawing a loop-back edge dips
const GATE_POINT = 14;         // the pointed ends of a sign-off step
const MAX_LABEL_CHARS = 22;
const BADGE_R = 11;
export const KIND_WORDS = Object.freeze({ agent: 'Agent', gate: 'Your sign-off', code: 'Code step', end: '' });
const PSEUDO = Object.freeze({ __start__: 'Start', __end__: 'End' });

const clip = (text) => (text.length > MAX_LABEL_CHARS ? `${text.slice(0, MAX_LABEL_CHARS - 1)}…` : text);

// Every node the edges mention is drawn, so the start and end markers LangGraph names appear even though they are not steps.
function allNodes({ nodes, edges }) {
  const known = new Map(nodes.map((n) => [n.id, { id: n.id, label: String(n.label ?? '') || humanize(n.id), kind: Object.hasOwn(KIND_WORDS, n.kind) ? n.kind : 'code' }]));
  for (const id of edges.flatMap((e) => [e.from, e.to])) if (!known.has(id)) known.set(id, { id, label: PSEUDO[id] ?? humanize(id), kind: 'end' });
  return [...known.values()];
}

// An edge that points at a step already on the path being walked is a loop back; it is left out of the layering.
function backEdges(nodes, edges) {
  const out = new Map(nodes.map((n) => [n.id, []]));
  edges.forEach((e, i) => out.get(e.from).push(i));
  const state = new Map();   // id -> 'open' | 'closed'
  const back = new Set();
  const walk = (id) => {
    state.set(id, 'open');
    for (const i of out.get(id)) {
      const to = edges[i].to;
      if (state.get(to) === 'open') back.add(i);
      else if (!state.has(to)) walk(to);
    }
    state.set(id, 'closed');
  };
  const incoming = new Set(edges.map((e) => e.to));
  for (const n of [...nodes.filter((x) => !incoming.has(x.id)), ...nodes]) if (!state.has(n.id)) walk(n.id);
  return back;
}

export function layoutGraph(graph) {
  const nodes = allNodes(graph);
  const edges = graph.edges.filter((e) => e.from !== e.to);
  const back = backEdges(nodes, edges);
  const layer = new Map(nodes.map((n) => [n.id, 0]));
  // Longest path from a source: repeat until nothing moves (at most one pass per node, as the forward edges have no cycle).
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let moved = false;
    edges.forEach((e, i) => { if (!back.has(i) && layer.get(e.to) < layer.get(e.from) + 1) { layer.set(e.to, layer.get(e.from) + 1); moved = true; } });
    if (!moved) break;
  }
  const columns = [];
  for (const n of nodes) (columns[layer.get(n.id)] ??= []).push(n);
  const tallest = Math.max(1, ...columns.map((c) => c?.length ?? 0));
  const innerH = tallest * NODE_H + (tallest - 1) * GAP_Y;
  const placed = new Map();
  columns.forEach((col, x) => (col ?? []).forEach((n, y) => {
    const colH = col.length * NODE_H + (col.length - 1) * GAP_Y;
    placed.set(n.id, { ...n, x: PAD + x * (NODE_W + GAP_X), y: PAD + (innerH - colH) / 2 + y * (NODE_H + GAP_Y), w: NODE_W, h: NODE_H });
  }));
  const bottom = PAD + innerH;
  const lines = edges.map((e, i) => {
    const a = placed.get(e.from);
    const b = placed.get(e.to);
    if (back.has(i)) {
      const [sx, tx, dip] = [a.x + a.w / 2, b.x + b.w / 2, bottom + LOOP_DROP];
      return { from: e.from, to: e.to, label: e.label ?? null, back: true, d: `M${sx} ${a.y + a.h} C${sx} ${dip} ${tx} ${dip} ${tx} ${b.y + b.h + 6}`, lx: (sx + tx) / 2, ly: bottom + LOOP_DROP * 0.72 };
    }
    const [x1, y1, x2, y2] = [a.x + a.w, a.y + a.h / 2, b.x - 6, b.y + b.h / 2];
    const bend = Math.max(18, (x2 - x1) / 2);
    return { from: e.from, to: e.to, label: e.label ?? null, back: false, d: `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`, lx: (x1 + x2) / 2, ly: (y1 + y2) / 2 - 5 };
  });
  return {
    width: PAD * 2 + Math.max(1, columns.length) * NODE_W + Math.max(0, columns.length - 1) * GAP_X,
    height: bottom + PAD + (back.size ? LOOP_DROP : 0),
    nodes: [...placed.values()], edges: lines,
  };
}

function shape(n) {
  if (n.kind === 'gate') {
    const [l, r, t, b, m] = [n.x, n.x + n.w, n.y, n.y + n.h, n.y + n.h / 2];
    return `<polygon class="g-shape" points="${l + GATE_POINT},${t} ${r - GATE_POINT},${t} ${r},${m} ${r - GATE_POINT},${b} ${l + GATE_POINT},${b} ${l},${m}"/>`;
  }
  const rx = n.kind === 'agent' ? 4 : n.h / 2;   // an agent is a box; a code step and the start/end markers are pills
  return `<rect class="g-shape" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${rx}"/>`;
}

// counts: Map of node id -> how many leads are at that step now.
export function renderGraphSvg(graph, counts = new Map()) {
  if (!graph.nodes.length) return '';
  const g = layoutGraph(graph);
  const edges = g.edges.map((e) => `<path class="g-edge${e.back ? ' back' : ''}" d="${e.d}" marker-end="url(#g-arrow)"><title>${esc(`${e.from} to ${e.to}${e.label ? `: ${e.label}` : ''}`)}</title></path>`).join('');
  // Drawn last, over the lines and the steps, so a label is never hidden behind either.
  const labels = g.edges.filter((e) => e.label).map((e) => `<text class="g-edge-label" x="${e.lx}" y="${e.ly}" text-anchor="middle">${esc(clip(String(e.label)))}</text>`).join('');
  const nodes = g.nodes.map((n) => {
    const here = counts.get(n.id) ?? 0;
    const kind = KIND_WORDS[n.kind];
    const cx = n.x + n.w / 2;
    const badge = here ? `<g class="g-count"><circle cx="${n.x + n.w - 4}" cy="${n.y + 4}" r="${BADGE_R}"/><text x="${n.x + n.w - 4}" y="${n.y + 8}" text-anchor="middle">${esc(here)}</text></g>` : '';
    return `<g class="g-node ${n.kind}" data-node="${esc(n.id)}"><title>${esc(`${n.label}${kind ? ` (${kind})` : ''}${here ? `: ${here} lead(s) here now` : ''}`)}</title>${shape(n)}
      <text x="${cx}" y="${n.y + (kind ? 20 : 28)}" text-anchor="middle">${esc(clip(n.label))}</text>${kind ? `<text class="g-kind" x="${cx}" y="${n.y + 36}" text-anchor="middle">${esc(kind)}</text>` : ''}${badge}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="The pipeline, left to right: ${g.nodes.length} steps. The table below lists the same steps in words." width="${g.width}" height="${g.height}" viewBox="0 0 ${g.width} ${g.height}">
    <defs><marker id="g-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path class="g-arrow" d="M0 0L8 4L0 8z"/></marker></defs>${edges}${nodes}${labels}</svg>`;
}

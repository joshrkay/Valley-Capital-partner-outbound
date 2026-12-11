// Sourcer Workbench — server-side HTML helpers shared by every tab. Every value that reaches the page goes through esc().
import { MAX_NAME_CHARS } from './workbench-input.mjs';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const usd = (n) => (typeof n === 'number' && Number.isFinite(n) ? `$${Math.round(n).toLocaleString('en-US')}` : '—');
export const opts = (values, selected = null, blank = null) => [
  ...(blank !== null ? [`<option value="">${esc(blank)}</option>`] : []),
  ...values.map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`),
].join('');
// `rows` are already-escaped <tr> strings. With a caption the table names itself to a screen reader.
export const table = (headers, rows, empty, caption = null) => (rows.length
  ? `<div class="scroll"><table>${caption ? `<caption>${esc(caption)}</caption>` : ''}<thead><tr>${headers.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : `<p class="empty">${esc(empty)}</p>`);
export const badge = (text, tone = 'neutral') => `<span class="badge ${esc(tone)}">${esc(text)}</span>`;

export const field = (label, control) => `<label><span>${esc(label)}</span>${control}</label>`;
export const num = (name, ph = '') => `<input name="${name}" type="number" step="any" min="0" data-type="number" placeholder="${esc(ph)}">`;
export const txt = (name, ph = '', { required = false, max = MAX_NAME_CHARS } = {}) => `<input name="${name}" type="text" maxlength="${max}" placeholder="${esc(ph)}"${required ? ' required' : ''}>`;
export const date = (name) => `<input name="${name}" type="date">`;
export const sel = (name, values, selected = null, blank = null) => `<select name="${name}">${opts(values, selected, blank)}</select>`;
export const check = (name, label) => `<label class="check"><input name="${name}" type="checkbox" data-type="boolean"> ${esc(label)}</label>`;
export const resultBox = (id) => `<div class="result" id="${id}" aria-live="polite"></div>`;
export const notice = (text) => `<p class="notice">${esc(text)}</p>`;

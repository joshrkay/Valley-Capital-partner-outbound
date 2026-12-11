// RFC 4180-style CSV reading shared by the seller tape ingestor (src/sourcing-sync.mjs) and the listing importer (src/market-intel.mjs).
// CSV logical records: retain empty fields, embedded newlines, and quoted whitespace;
// strip only an initial BOM. Do not produce a phantom record at a terminal newline.
export function parseCsvRows(csvText) {
  if (typeof csvText !== 'string') throw new Error('CSV text must be a string.');
  const text = csvText.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false, closed = false, started = false;
  const finishField = () => { row.push(field); field = ''; closed = false; started = false; };
  const finishRow = () => { finishField(); rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closed = true; }
      } else field += c;
    } else if (c === ',') {
      finishField();
    } else if (c === '\r' || c === '\n') {
      finishRow();
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else if (c === '"') {
      if (started || closed) throw new Error(`Malformed CSV quote at row ${rows.length + 1}.`);
      started = true;
      quoted = true;
    } else {
      if (closed) throw new Error(`Unexpected text after closing CSV quote at row ${rows.length + 1}.`);
      started = true;
      field += c;
    }
  }
  if (quoted) throw new Error(`Unclosed CSV quote at row ${rows.length + 1}.`);
  if (row.length || started || closed) finishRow();
  return rows;
}

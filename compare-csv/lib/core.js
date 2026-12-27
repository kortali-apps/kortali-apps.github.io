// Jira CSV export -> rows, baseline file with SHA-256, comparison, downloads. No DOM.
import { compareSnapshots } from './compare.js';
import { diffText } from './diff.js';
import { compareKeys } from './snapshot.js';
import { toCsv } from './csv.js';

export const FORMAT = 'jira-export-baseline';
export const LIMITS = [1000, 10000];

// Columns that change without anyone editing the issue: off unless the user ticks them.
// Rank: Jira rewrites it for many issues at once. Development: follows linked code. Parent summary and the
// project columns: one rename elsewhere would mark every child or every issue as changed.
export const changesByItself = (name) => /^(updated|last viewed|votes|watchers|watchers id|parent summary|project (name|type|lead|lead id|description|url))$|^Σ|^custom field \((time to |rank\)$|development\)$)/i.test(name);
export const defaultColumns = (names) => names.filter((n) => !changesByItself(n));

// The separator is the most frequent of , ; tab outside quotes in the header line.
function separator(text) {
  const n = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) break;
    else if (!quoted && c in n) n[c]++;
  }
  return Object.keys(n).reduce((a, b) => (n[b] > n[a] ? b : a));
}

export function parseCsv(input) {
  const text = String(input).replace(/^\uFEFF/, '');
  const sep = separator(text);
  const records = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let started = false; // the cell has begun, so a later quote is literal
  const endCell = () => {
    row.push(cell.replace(/\r\n?/g, '\n'));
    cell = '';
    started = false;
  };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== '') records.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !started) { quoted = true; started = true; }
    else if (c === sep) endCell();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else { cell += c; started = true; }
  }
  if (quoted) throw new Error('A quoted cell is never closed: the file is cut off or is not a CSV export.');
  if (started || row.length) endRow();
  return { records, separator: sep };
}

// -> { names, columns, rows: [{ key, id, v: [cell per column] }], warnings }
export function readExport(text) {
  const { records } = parseCsv(text);
  if (!records.length) throw new Error('The file is empty.');
  const header = records[0].map((h) => h.trim());
  const at = (...names) => header.findIndex((h) => names.includes(h.toLowerCase()));
  let keyAt = at('issue key', 'work item key');
  const idAt = at('issue id', 'work item id');
  let guessed = false;
  if (keyAt < 0 && idAt < 0) { // another Jira language: the first column that holds one different key in every row
    const body = records.slice(1).filter((r) => r.some((c) => c.trim()));
    keyAt = !body.length ? -1 : header.findIndex((_, i) => body.every((r) => /^[A-Z][A-Z0-9_]*-\d+$/.test((r[i] || '').trim())) && new Set(body.map((r) => r[i].trim())).size === body.length);
    guessed = keyAt >= 0;
  }
  if (keyAt < 0 && idAt < 0) throw new Error('No "Issue key", "Issue id" or "Work item key" column was found: this does not look like a Jira CSV export.');

  const places = new Map();
  header.forEach((name, i) => {
    if (i === keyAt || i === idAt) return;
    if (!places.has(name)) places.set(name, []);
    places.get(name).push(i);
  });
  const columns = [...places.keys()];
  const warnings = [];
  if (guessed) warnings.push(`The column "${header[keyAt]}" was taken as the issue key. Column names are not in English, so columns that change by themselves, such as the date of the last update, are not switched off: untick them.`);
  const rows = [];
  let uneven = 0;
  let nameless = 0;
  for (const r of records.slice(1)) {
    if (r.length !== header.length) uneven++;
    const key = keyAt < 0 ? '' : (r[keyAt] || '').trim();
    const id = idAt < 0 ? '' : (r[idAt] || '').trim();
    if (!key && !id) { nameless++; continue; }
    const v = columns.map((name) => {
      const ix = places.get(name);
      if (ix.length === 1) return r[ix[0]] || '';
      return ix.map((i) => r[i] || '').filter((x) => x !== '').sort();
    });
    rows.push({ key: key || 'id ' + id, id, v });
  }
  if (uneven) warnings.push(`${uneven} row(s) have more or fewer cells than the header. Missing cells count as empty, extra cells are ignored.`);
  if (nameless) warnings.push(`${nameless} row(s) without issue key and id were left out.`);
  if (String(text).includes('\uFFFD')) warnings.push('Some characters could not be read. Save the file as UTF-8 (as Jira exports it).');
  return { names: columns, columns, rows, warnings };
}

// Stable JSON: object keys sorted at every level.
function canonical(x) {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (x && typeof x === 'object') return '{' + Object.keys(x).sort().map((k) => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}';
  return JSON.stringify(x);
}

export async function sha256(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function makeBaseline(data, chosen, created = new Date().toISOString()) {
  const want = new Set(chosen);
  const ix = data.columns.map((n, i) => (want.has(n) ? i : -1)).filter((i) => i >= 0);
  const columns = ix.map((i) => data.columns[i]);
  const content = {
    format: FORMAT,
    version: 1,
    created,
    columns,
    notChosen: data.names.filter((n) => !columns.includes(n)),
    warnings: data.warnings,
    rows: data.rows.map((r) => ({ key: r.key, id: r.id, v: ix.map((i) => r.v[i]) })),
  };
  return JSON.stringify({ ...content, sha256: await sha256(canonical(content)) });
}

export async function openBaseline(text) {
  let doc;
  try { doc = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { throw new Error('This JSON file cannot be read: it is damaged or cut off.'); }
  const strings = (a) => Array.isArray(a) && a.every((s) => typeof s === 'string');
  const cellOk = (c) => typeof c === 'string' || strings(c);
  const ok = doc && doc.format === FORMAT && doc.version === 1 && strings(doc.columns) && strings(doc.notChosen) && strings(doc.warnings) && typeof doc.created === 'string' &&
    Array.isArray(doc.rows) && doc.rows.every((r) => r && typeof r.key === 'string' && typeof r.id === 'string' && Array.isArray(r.v) && r.v.length === doc.columns.length && r.v.every(cellOk));
  if (!ok) throw new Error('This is not a baseline file made by this page.');
  const { sha256: stored, ...content } = doc;
  const actual = await sha256(canonical(content));
  return { names: [...doc.columns, ...doc.notChosen], columns: doc.columns, rows: doc.rows, warnings: doc.warnings, baseline: { created: doc.created, sha256: String(stored || ''), actual, hashOk: stored === actual } };
}

export const readFile = async (text) => (/^\uFEFF?\s*\{/.test(text) ? openBaseline(text) : readExport(text));

const cellText = (c) => (Array.isArray(c) ? c.join(c.some((x) => x.includes('\n')) ? '\n---\n' : '\n') : c || '');

// Records for compare.js. A repeated key or id gets " #2", " #3" in file order.
function toRecords(data, use, dup) {
  const ix = use.map((n) => data.columns.indexOf(n));
  const summary = data.columns.findIndex((n) => n.toLowerCase() === 'summary');
  const seenKey = new Map();
  const seenId = new Map();
  const nth = (map, value) => {
    const n = (map.get(value) || 0) + 1;
    map.set(value, n);
    return n > 1 ? `${value} #${n}` : value;
  };
  return data.rows.map((r) => {
    const key = nth(seenKey, r.key);
    if (key !== r.key) dup.add(r.key);
    const fields = {};
    use.forEach((n, i) => { fields['c:' + n] = cellText(r.v[ix[i]]); });
    return { key, id: r.id ? nth(seenId, r.id) : '', summary: summary < 0 ? '' : cellText(r.v[summary]), fields };
  });
}

export const sharedColumns = (a, b) => a.columns.filter((n) => b.columns.includes(n));

export const REMOVED_MEANS = '"Removed" means not in the newer export: deleted, moved, no longer matched by the filter, or not visible to the person who exported.';
export const LEGEND = 'In summaries and longer texts, the "After" column marks single words: added words are green and underlined; removed words are red and struck through.';
export const notComparedLine = (result) => 'Not compared: ' + (result.notCompared.join(', ') || 'no column') + '.';
export const when = (iso) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(iso) ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : iso);
export const sinceLine = (n, earlier, baseline) => `Since ${baseline ? 'the baseline of ' + when(baseline) : earlier}: ${n.added} added, ${n.removed} removed, ${n.changed} changed.`;

// Exports made under different date settings show every date as changed; Created never really changes.
function dateWarning(a, b) {
  const ia = a.columns.indexOf('Created');
  const ib = b.columns.indexOf('Created');
  if (ia < 0 || ib < 0) return null;
  const byId = new Map(b.rows.filter((r) => r.id).map((r) => [r.id, r]));
  const byKey = new Map(b.rows.map((r) => [r.key, r]));
  let matched = 0;
  let differ = 0;
  for (const r of a.rows) {
    const p = (r.id && byId.get(r.id)) || byKey.get(r.key);
    if (!p) continue;
    matched++;
    if (cellText(r.v[ia]) !== cellText(p.v[ib])) differ++;
  }
  return differ * 2 > matched ? `"Created" differs on ${differ} of ${matched} matched issues. The two exports probably use different date or time zone settings, so changed dates may not be real. Export both with the same settings.` : null;
}

export function compare(a, b, chosen, { budget = 2000 } = {}) {
  const has = (d, f) => d.rows.some(f);
  const realKey = (r) => r.key !== 'id ' + r.id;
  const hasId = (r) => !!r.id;
  if (a.rows.length && b.rows.length && !(has(a, realKey) && has(b, realKey)) && !(has(a, hasId) && has(b, hasId))) {
    throw new Error('The two files have no identifier in common: one has only "Issue id", the other only "Issue key". Export both with the same columns.');
  }
  const want = new Set(chosen || defaultColumns(sharedColumns(a, b)));
  const use = sharedColumns(a, b).filter((n) => want.has(n));
  const warnings = [];
  const dupA = new Set();
  const dupB = new Set();
  const before = toRecords(a, use, dupA);
  const after = toRecords(b, use, dupB);
  const names = Object.fromEntries(use.map((n) => ['c:' + n, n]));
  const result = compareSnapshots(before, after, names);

  for (const [dup, which] of [[dupA, 'earlier'], [dupB, 'newer']]) {
    if (dup.size) warnings.push(`Duplicate issue keys in the ${which} file (${dup.size}): ${[...dup].slice(0, 5).join(', ')}. Repeats are numbered #2, #3 and matched in file order.`);
  }
  if ([a, b].some((d) => LIMITS.includes(d.rows.length))) warnings.push('A file has exactly 1,000 or 10,000 rows. The export may be cut at a row limit, so "removed" (or "added") issues may only be outside the limit.');
  const onlyBefore = a.names.filter((n) => !b.names.includes(n));
  const onlyAfter = b.names.filter((n) => !a.names.includes(n));
  if (onlyBefore.length) warnings.push('Columns only in the earlier file (not compared): ' + onlyBefore.join(', '));
  if (onlyAfter.length) warnings.push('Columns only in the newer file (not compared): ' + onlyAfter.join(', '));
  const notStored = [...a.names, ...b.names].filter((n, i, all) => all.indexOf(n) === i && a.names.includes(n) && b.names.includes(n) && !(a.columns.includes(n) && b.columns.includes(n)));
  if (notStored.length) warnings.push('Columns not saved in the baseline file (not compared): ' + notStored.join(', '));

  const summaries = new Map([...before, ...after].map((r) => [r.key, r.summary]));
  const plain = (kind) => (r) => ({ kind, key: r.key, summary: r.summary, changes: [] });
  const changed = new Map(result.changed.map((c) => [c.key, { kind: 'changed', key: c.key, summary: c.summary, changes: c.changes }]));
  let unchanged = result.unchanged;
  for (const r of result.rekeyed) {
    if (r.before.startsWith('id ') || r.after.startsWith('id ')) continue; // a key made from the id is no change
    if (!changed.has(r.after)) {
      changed.set(r.after, { kind: 'changed', key: r.after, summary: summaries.get(r.after), changes: [] });
      unchanged--;
    }
    changed.get(r.after).changes.unshift({ field: 'key', label: 'Issue key', before: r.before, after: r.after });
  }
  const order = (c) => use.indexOf(c.label);
  for (const item of changed.values()) {
    item.changes.sort((x, y) => order(x) - order(y));
  }
  const start = performance.now();
  let unmarked = 0;
  for (const item of changed.values()) {
    for (const c of item.changes) {
      if (!c.big && c.label.toLowerCase() !== 'summary') continue;
      if (performance.now() - start >= budget) unmarked++;
      else c.diff = diffText(c.before, c.after);
    }
  }
  if (unmarked) warnings.push(`Marking changed words stopped after ${budget / 1000} seconds: ${unmarked} long field(s) are shown without marks. Their text before and after is complete.`);
  const dates = dateWarning(a, b);
  if (dates) warnings.push(dates);
  const items = [...result.added.map(plain('added')), ...result.removed.map(plain('removed')), ...[...changed.values()].sort((x, y) => compareKeys(x.key, y.key))];
  return {
    items,
    counts: { added: result.added.length, removed: result.removed.length, changed: changed.size, unchanged },
    compared: use,
    notCompared: [...new Set([...a.names, ...b.names])].filter((n) => !use.includes(n)),
    warnings: [...a.warnings.map((w) => 'Earlier file: ' + w), ...b.warnings.map((w) => 'Newer file: ' + w), ...warnings],
  };
}

export function filterItems(items, { q = '', kind = '', field = '' } = {}) {
  const needle = q.trim().toLowerCase();
  const out = [];
  for (const item of items) {
    if (kind && item.kind !== kind) continue;
    const changes = field ? item.changes.filter((c) => c.label === field) : item.changes;
    if (field && !changes.length) continue;
    if (needle && ![item.key, item.summary, ...changes.flatMap((c) => [c.label, c.before, c.after])].some((s) => String(s).toLowerCase().includes(needle))) continue;
    out.push({ ...item, changes });
  }
  return out;
}

export function itemsToCsv(items) {
  const rows = items.flatMap((i) => (i.changes.length ? i.changes : [{}]).map((c) => ({ kind: i.kind, key: i.key, summary: i.summary, field: c.label, before: c.before, after: c.after })));
  return toCsv(rows, [['kind', 'Change'], ['key', 'Issue key'], ['summary', 'Summary'], ['field', 'Field'], ['before', 'Before'], ['after', 'After']].map(([key, label]) => ({ key, label })));
}

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function reportHtml(result, items, { earlier = '', newer = '', filtered = false, created = new Date().toISOString(), notes = [], baseline = '' } = {}) {
  const e = escapeHtml;
  const marked = (c) => `<td dir="auto">${e(c.before)}</td><td dir="auto">${c.diff ? c.diff.map((o) => (o.op === 'add' ? `<ins>${e(o.text)}</ins>` : o.op === 'del' ? `<del>${e(o.text)}</del>` : e(o.text))).join('') : e(c.after)}</td>`;
  const body = items.map((i) => `<h2 dir="auto">${e(i.kind)}: ${e(i.key)} ${e(i.summary)}</h2>` + (i.changes.length ? `<table><tr><th>Field</th><th>Before</th><th>After</th></tr>${i.changes.map((c) => `<tr><th>${e(c.label)}</th>${marked(c)}</tr>`).join('')}</table>` : '')).join('\n');
  const n = result.counts;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Jira export comparison</title>
<style>body{font:14px/1.5 sans-serif;margin:24px;color:#172b4d}h1{font-size:22px}h2{font-size:15px;margin:18px 0 6px}table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid #bbb;padding:4px 8px;text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}tr>th:first-child{width:18%}ins{background:#cdf2d4;text-decoration:underline}del{background:#ffd5d2}@media print{body{margin:0}h2{break-after:avoid}}</style></head><body>
<h1>Jira export comparison</h1>
<p><strong>${e(sinceLine(n, earlier, baseline))}</strong></p>
<p>Earlier: <span dir="auto">${e(earlier)}</span><br>Newer: <span dir="auto">${e(newer)}</span><br>Report made: ${e(created)}</p>
<p>${n.unchanged} unchanged.${filtered ? ` A filter was on: this report shows ${items.length} of ${result.items.length} issues.` : ''}</p>
<p>Columns compared: ${e(result.compared.join(', '))}</p>
<p>${e(notComparedLine(result))}</p>
<p>${e(REMOVED_MEANS)}<br>${e(LEGEND)}</p>
${[...notes, ...result.warnings].map((w) => `<p><strong>Note:</strong> ${e(w)}</p>`).join('\n')}
${body}
</body></html>`;
}

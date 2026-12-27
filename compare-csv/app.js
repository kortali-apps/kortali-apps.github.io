import { readFile, compare, filterItems, itemsToCsv, reportHtml, makeBaseline, sharedColumns, defaultColumns, sinceLine, notComparedLine, when, REMOVED_MEANS, LEGEND } from './lib/core.js';
import { EARLIER, NEWER } from './lib/sample.js';

const $ = (id) => document.getElementById(id);
const SHOWN = 300;
const files = { a: null, b: null }; // { name, data } or { name, error }
const turn = { a: 0, b: 0 }; // only the latest pick of a field counts
let result = null;
let example = false; // the invented data is on screen
let mail = '';

function el(tag, text, attrs = {}) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

async function decode(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(utf16).decode(bytes);
}

async function load(side, name, getText, sample = false) {
  if (example && !sample) { // the first own file replaces the example
    turn.a++;
    turn.b++;
    files.a = files.b = null;
    $('q').value = ''; // a filter tried on the example must not hide own changes
    $('kind').selectedIndex = $('field').selectedIndex = 0;
  }
  example = sample;
  const mine = ++turn[side];
  let entry;
  try { entry = { name, data: await readFile(await getText()) }; } catch (err) { entry = { name, error: err.message }; }
  if (mine !== turn[side]) return;
  files[side] = entry;
  refresh();
}

function checks(box, names, chosen, onchange) {
  box.replaceChildren(...names.map((n) => {
    const label = el('label');
    const input = el('input', undefined, { type: 'checkbox', value: n });
    input.checked = chosen.includes(n);
    if (onchange) input.addEventListener('change', onchange);
    label.append(input, ' ' + (n || '(no name)'));
    return label;
  }));
}
const ticked = (box) => [...box.querySelectorAll('input:checked')].map((i) => i.value);

function message(text, bad) {
  $('messages').append(el('div', text, { class: bad ? 'msg bad' : 'msg', dir: 'auto' }));
}

// Notes about the hash of each opened baseline file.
function hashNotes() {
  return [['a', 'Earlier'], ['b', 'Newer']].flatMap(([side, label]) => {
    const base = files[side]?.data?.baseline;
    if (!base) return [];
    return [base.hashOk
      ? { bad: false, text: `${label} file: baseline of ${base.created}. Its hash matches its content. Fingerprint: ${base.actual}. Compare it with the fingerprint in your approval mail; only that shows it is the same file.` }
      : { bad: true, text: `${label} file: THE HASH DOES NOT MATCH. The baseline file was changed or damaged after it was made. Stored ${base.sha256 || '(none)'}, computed ${base.actual}.` }];
  });
}

// Forget the fingerprint and mail text: they belong to the file saved before.
function unsaved() {
  mail = '';
  $('saved-hash').textContent = $('copied').textContent = $('mail-text').textContent = '';
  $('mail').hidden = $('mail-text').hidden = true;
}

function notSaved() {
  unsaved();
  const chosen = ticked($('save-columns'));
  $('not-saved').textContent = 'Not saved: ' + (files.a.data.names.filter((n) => !chosen.includes(n)).join(', ') || 'no column') + '.';
}

function refresh() {
  $('messages').replaceChildren();
  for (const side of ['a', 'b']) {
    const f = files[side];
    $('name-' + side).textContent = f ? f.name + (f.data ? ` (${f.data.rows.length} issues)` : '') : '';
    if (f?.error) message(`${f.name}: ${f.error}`, true);
  }
  for (const n of hashNotes()) message(n.text, n.bad);
  const a = files.a?.data;
  const b = files.b?.data;
  const single = a && !files.b && !a.baseline;
  $('baseline').hidden = !single;
  unsaved();
  $('counts').textContent = $('not-compared').textContent = '';
  $('example').hidden = !example;
  if (a && !b && a.baseline) message('Now drop a newer export into "Newer".');
  if (b && !files.a) message(b.baseline ? 'Now drop the newer export into "Newer" and this baseline file into "Earlier".' : 'Now drop the earlier export or baseline file into "Earlier". To save this export as your baseline file, drop it into "Earlier" instead.');
  if (single) {
    for (const w of a.warnings) message(w);
    if ([1000, 10000].includes(a.rows.length)) message('This file has exactly 1,000 or 10,000 rows. The export may be cut at a row limit.');
    checks($('save-columns'), a.columns, defaultColumns(a.columns), notSaved);
    notSaved();
  }
  $('result').hidden = !(a && b);
  result = null;
  $('items').replaceChildren();
  if (a && b) {
    const shared = sharedColumns(a, b);
    checks($('compare-columns'), shared, defaultColumns(shared), run);
    run();
  }
}

function render() {
  result = compare(files.a.data, files.b.data, ticked($('compare-columns')));
  const n = result.counts;
  $('counts').textContent = sinceLine(n, files.a.name, files.a.data.baseline?.created) + (n.added + n.removed + n.changed || !result.compared.length ? '' : ' Nothing changed.') + ` ${n.unchanged} unchanged. ${result.compared.length} column(s) compared.`;
  $('not-compared').textContent = notComparedLine(result);
  $('explain').textContent = REMOVED_MEANS + ' ' + LEGEND;
  for (const w of result.warnings) {
    message(w);
    $('messages').lastChild.classList.add('note');
  }
  const fields = [...new Set(result.items.flatMap((i) => i.changes.map((c) => c.label)))];
  const was = $('field').value;
  $('field').replaceChildren(el('option', 'All fields', { value: '' }), ...fields.map((f) => el('option', f, { value: f })));
  $('field').value = fields.includes(was) ? was : '';
  show();
}

function run() {
  $('messages').querySelectorAll('.note').forEach((e) => e.remove());
  try {
    render();
    $('result').hidden = false;
  } catch (err) { // never leave an earlier result under new file names
    result = null;
    $('result').hidden = true;
    $('counts').textContent = '';
    $('items').replaceChildren();
    message('No comparison: ' + err.message, true);
    $('messages').lastChild.classList.add('note');
  }
}

const filter = () => ({ q: $('q').value, kind: $('kind').value, field: $('field').value });

function marked(change) {
  const cell = el('td', undefined, { dir: 'auto' });
  if (!change.diff) cell.textContent = change.after;
  else cell.append(...change.diff.map((o) => (o.op === 'eq' ? document.createTextNode(o.text) : el(o.op === 'add' ? 'ins' : 'del', o.text))));
  return cell;
}

function show() {
  if (!result) return;
  const items = filterItems(result.items, filter());
  const holds = ` (${items.length} ${items.length === 1 ? 'change' : 'changes'})`;
  $('csv').textContent = 'Download CSV' + holds;
  $('report').textContent = 'Download report' + holds;
  const nodes = items.slice(0, SHOWN).map((i) => {
    const box = el('div', undefined, { class: 'item' });
    box.append(el('h3', `${i.kind[0].toUpperCase() + i.kind.slice(1)}: ${i.key} ${i.summary || ''}`, { dir: 'auto' }));
    if (i.changes.length) {
      const table = el('table');
      const head = el('tr');
      head.append(el('th', 'Field'), el('th', 'Before'), el('th', 'After'));
      table.append(head, ...i.changes.map((c) => {
        const tr = el('tr');
        tr.append(el('th', c.label), el('td', c.before, { dir: 'auto' }), marked(c));
        return tr;
      }));
      box.append(table);
    }
    return box;
  });
  if (items.length > SHOWN) nodes.push(el('p', `${SHOWN} of ${items.length} issues are shown here. Narrow the filter, or download to get all of them.`, { class: 'muted' }));
  if (!items.length && result.items.length) nodes.push(el('p', 'No issue matches the filter.'));
  $('items').replaceChildren(...nodes);
}

function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', undefined, { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

for (const side of ['a', 'b']) {
  const input = $('file-' + side);
  input.addEventListener('change', () => {
    const f = input.files[0];
    if (f) load(side, f.name, () => decode(f));
    input.value = '';
  });
}
// A file dropped beside a field must not make the browser open it.
for (const type of ['dragover', 'drop']) document.addEventListener(type, (e) => e.preventDefault());
for (const side of ['a', 'b']) {
  const zone = $('drop-' + side);
  zone.addEventListener('dragover', () => zone.classList.add('over'));
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    zone.classList.remove('over');
    const [first, second] = e.dataTransfer.files;
    if (second) message('Drop one file in each field: nothing was loaded.', true);
    else if (first) load(side, first.name, () => decode(first));
  });
}
function showExample() {
  load('a', 'sample-earlier.csv', async () => EARLIER, true);
  load('b', 'sample-newer.csv', async () => NEWER, true);
}
$('sample').addEventListener('click', showExample);
$('clear').addEventListener('click', () => {
  turn.a++;
  turn.b++;
  files.a = files.b = null;
  example = false;
  $('q').value = $('kind').value = $('field').value = '';
  refresh();
});
$('save').addEventListener('click', async () => {
  const text = await makeBaseline(files.a.data, ticked($('save-columns')));
  const doc = JSON.parse(text);
  download(`jira-baseline-${doc.created.slice(0, 10)}.json`, 'application/json', text);
  const name = `jira-baseline-${doc.created.slice(0, 10)}.json`;
  $('saved-hash').textContent = `Fingerprint (SHA-256): ${doc.sha256}. This is not the checksum of the file. To check, open the file here and compare this value with the one in your mail.`;
  mail = `Baseline file: ${name}\nTime: ${when(doc.created)}\nNumber of issues: ${doc.rows.length}\nFingerprint: ${doc.sha256}\nTo check later: open the baseline file on ${location.origin + location.pathname} and compare the fingerprint with this mail.`;
  $('mail').hidden = false;
});
$('mail').addEventListener('click', async () => {
  $('mail-text').textContent = mail;
  $('mail-text').hidden = false;
  try {
    await navigator.clipboard.writeText(mail);
    $('copied').textContent = 'Copied.';
  } catch {
    $('copied').textContent = 'Could not copy: select the text below.';
  }
});
for (const id of ['q', 'kind', 'field']) $(id).addEventListener('input', show);
$('csv').addEventListener('click', () => download('jira-changes.csv', 'text/csv;charset=utf-8', itemsToCsv(filterItems(result.items, filter()))));
$('report').addEventListener('click', () => {
  const f = filter();
  download('jira-changes-report.html', 'text/html;charset=utf-8', reportHtml(result, filterItems(result.items, f), {
    earlier: files.a.name, newer: files.b.name, baseline: files.a.data.baseline?.created, filtered: !!(f.q || f.kind || f.field),
    notes: [...(example ? ['Example with invented data.'] : []), ...hashNotes().map((n) => n.text)],
  }));
});
showExample();

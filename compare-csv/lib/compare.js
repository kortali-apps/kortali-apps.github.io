// Compare two sets of snapshot records (baseline vs baseline, or baseline vs live).
import { compareKeys, TRUNCATED } from './snapshot.js';

// ids: the Jira id field used when both records have it (languages may translate names).
// Copy for CSV exports: no fixed core fields, every column is in record.fields.
const CORE = [];

export const BEYOND_LIMIT_TEXT = 'text after 20,000 characters differs';
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const ref = (r) => ({ id: r.id || '', key: r.key });

// Which fields a baseline and a current set do not share (the filter or the fields differ).
export function definitionDifferences(before, after) {
  const b = before || {};
  const a = after || {};
  const bf = new Set(b.fieldIds || []);
  const af = new Set(a.fieldIds || []);
  return {
    jql: String(b.jql || '').trim() !== String(a.jql || '').trim(),
    onlyBefore: [...bf].filter((x) => !af.has(x)).sort(),
    onlyAfter: [...af].filter((x) => !bf.has(x)).sort(),
  };
}

function coreDiffers(a, b, f) {
  const ia = a.ids && a.ids[f.ids];
  const ib = b.ids && b.ids[f.ids];
  if (f.ids && ia && ib) return ia !== ib;
  return (a[f.id] || '') !== (b[f.id] || '');
}

// Same requirement: same id when both have one, else same key. Returns the partner or undefined.
function partnerOf(a, byId, byKey, used) {
  let b = a.id ? byId.get(a.id) : undefined;
  if (b && used.has(b)) b = undefined;
  if (!b) {
    const k = byKey.get(a.key);
    if (k && !used.has(k) && (!a.id || !k.id)) b = k;
  }
  return b;
}

function pairRecords(before, after) {
  const byId = new Map();
  const byKey = new Map();
  for (const b of after) {
    if (b.id) byId.set(b.id, b);
    byKey.set(b.key, b);
  }
  const used = new Set();
  const pairs = before.map((a) => {
    const b = partnerOf(a, byId, byKey, used);
    if (b) used.add(b);
    return [a, b];
  });
  return { pairs, unpaired: after.filter((b) => !used.has(b)) };
}

// Text that was cut at 20,000 characters: 'beyond' when the cut parts differ, 'unchecked'
// when the cut parts cannot be compared (a hash is missing), else null.
function cutCheck(id, a, b, va, vb) {
  if (va !== vb) return null;
  const ha = a.cut && a.cut[id];
  const hb = b.cut && b.cut[id];
  if (ha && hb) return ha !== hb ? 'beyond' : null;
  if (va.endsWith(TRUNCATED) && (!ha || !hb)) return 'unchecked';
  return null;
}

function sameLink(la, lb, keyMap) {
  if (la.rel !== lb.rel) return false;
  if (la.id && lb.id) return la.id === lb.id;
  return (keyMap.get(la.key) || la.key) === lb.key;
}

function matchLinks(la, lb, keyMap) {
  const usedB = new Set();
  const removed = [];
  for (const x of la) {
    const i = lb.findIndex((y, j) => !usedB.has(j) && sameLink(x, y, keyMap));
    if (i >= 0) usedB.add(i);
    else removed.push(x);
  }
  const added = lb.filter((_, j) => !usedB.has(j));
  return { added, removed };
}

const linkSig = (l) => l.rel + ' ' + l.key;

function fieldChanges(a, b, fieldNames, state) {
  const changes = [];
  const textChange = (id, label, va, vb, big) => {
    const cut = cutCheck(id, a, b, va, vb);
    if (cut === 'unchecked') state.uncheckedText++;
    if (cut === 'beyond') {
      changes.push({ field: id, label, before: BEYOND_LIMIT_TEXT, after: BEYOND_LIMIT_TEXT, beyondLimit: true });
      return;
    }
    if (va === vb) return;
    const change = { field: id, label, before: va, after: vb };
    if (big) change.big = true; // words are marked in core.js, within a time budget
    changes.push(change);
  };
  for (const f of CORE) {
    if (f.text) textChange(f.id, f.label, a[f.id] || '', b[f.id] || '', true);
    else if (coreDiffers(a, b, f)) changes.push({ field: f.id, label: f.label, before: a[f.id] || '', after: b[f.id] || '' });
  }
  // Extra fields are compared only when both records carry them.
  for (const id of Object.keys(a.fields || {}).sort()) {
    if (!hasOwn(b.fields, id)) continue;
    // The name of a resolution is translated, its id is not.
    if (id === 'resolution' && a.ids && b.ids && a.ids.resolution && a.ids.resolution === b.ids.resolution) continue;
    const va = a.fields[id] || '';
    const vb = b.fields[id] || '';
    textChange(id, fieldNames[id] || id, va, vb, va.length > 80 || vb.length > 80 || va.includes('\n') || vb.includes('\n'));
  }
  return changes;
}

export function compareSnapshots(before, after, fieldNames = {}) {
  const { pairs, unpaired } = pairRecords(before, after);
  const hidden = [];
  const added = [];
  const removed = [];
  const changed = [];
  const rekeyed = [];
  const state = { uncheckedText: 0 };
  let unchanged = 0;
  const hiddenLinks = [...before, ...after].reduce((s, r) => s + (r.hiddenLinks || 0), 0);

  for (const b of unpaired) {
    if (b.hidden) hidden.push(ref(b));
    else added.push(b);
  }
  const keyMap = new Map();
  for (const [a, b] of pairs) if (b && a.key !== b.key) keyMap.set(a.key, b.key);

  for (const [a, b] of pairs) {
    if (!b) {
      if (a.hidden) hidden.push(ref(a));
      else removed.push(a);
      continue;
    }
    if (a.hidden || b.hidden) {
      hidden.push(ref(b.hidden ? b : a));
      continue;
    }
    if (a.key !== b.key) rekeyed.push({ id: b.id || a.id, before: a.key, after: b.key });
    const changes = fieldChanges(a, b, fieldNames, state);
    const links = matchLinks(a.links || [], b.links || [], keyMap);
    if (links.added.length || links.removed.length) {
      changes.push({
        field: 'links',
        label: 'Links',
        before: links.removed.map(linkSig).join('; '),
        after: links.added.map(linkSig).join('; '),
        linksAdded: links.added,
        linksRemoved: links.removed,
      });
    }
    if (changes.length) changed.push({ key: b.key, summary: b.summary || a.summary, changes });
    else unchanged++;
  }

  added.sort((x, y) => compareKeys(x.key, y.key));
  removed.sort((x, y) => compareKeys(x.key, y.key));
  changed.sort((x, y) => compareKeys(x.key, y.key));
  rekeyed.sort((x, y) => compareKeys(x.after, y.after));
  hidden.sort((x, y) => compareKeys(x.key, y.key));
  return {
    added,
    removed,
    changed,
    unchanged,
    hidden,
    rekeyed,
    totals: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      unchanged,
      hidden: hidden.length,
      hiddenLinks,
      rekeyed: rekeyed.length,
      uncheckedText: state.uncheckedText,
    },
  };
}

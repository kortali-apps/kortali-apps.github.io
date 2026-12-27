// Word-level text diff (Myers O(ND) algorithm) with a line-level fallback for very
// different or very long texts. Output: [{ op: 'eq' | 'add' | 'del', text }].

const MAX_D = 1500;

// Tokens: runs of whitespace, runs of letters/digits (any script), or single punctuation marks,
// so "conditions." vs "conditions including …" shows only the inserted words.
export function tokenize(text) {
  return String(text === null || text === undefined ? '' : text).match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) || [];
}

export function diffText(before, after) {
  const a = String(before === null || before === undefined ? '' : before);
  const b = String(after === null || after === undefined ? '' : after);
  if (a === b) return a ? [{ op: 'eq', text: a }] : [];
  const words = diffTokens(tokenize(a), tokenize(b));
  if (words) return words;
  const lines = diffTokens(splitLines(a), splitLines(b));
  if (lines) return lines;
  return merge([
    ['del', a],
    ['add', b],
  ]);
}

export function diffStats(ops) {
  let added = 0;
  let removed = 0;
  for (const o of ops) {
    const words = (o.text.match(/[\p{L}\p{N}_]+/gu) || []).length;
    if (o.op === 'add') added += words;
    else if (o.op === 'del') removed += words;
  }
  return { added, removed };
}

function splitLines(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

function diffTokens(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const middle = myers(a.slice(start, endA), b.slice(start, endB));
  if (middle === null) return null;
  const ops = [];
  for (const t of a.slice(0, start)) ops.push(['eq', t]);
  for (const t of middle) ops.push(t); // push(...middle) overflows the stack on a huge cell
  for (const t of a.slice(endA)) ops.push(['eq', t]);
  return merge(ops);
}

function merge(ops) {
  const out = [];
  for (const [op, text] of ops) {
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text;
    else out.push({ op, text });
  }
  return out;
}

function myers(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return b.map((t) => ['add', t]);
  if (m === 0) return a.map((t) => ['del', t]);
  const max = n + m;
  const off = max + 1;
  const V = new Int32Array(2 * max + 3);
  V[off + 1] = 0;
  const trace = [];
  let found = -1;
  outer: for (let d = 0; d <= max; d++) {
    if (d > MAX_D) return null;
    const snap = new Int32Array(2 * d + 3);
    for (let k = -d - 1; k <= d + 1; k++) snap[k + d + 1] = V[off + k];
    trace.push(snap);
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && V[off + k - 1] < V[off + k + 1])) x = V[off + k + 1];
      else x = V[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      V[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break outer;
      }
    }
  }
  const ops = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const snap = trace[d];
    const get = (k) => snap[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && get(k - 1) < get(k + 1)) ? k + 1 : k - 1;
    const prevX = get(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push(['eq', a[x - 1]]);
      x--;
      y--;
    }
    if (x === prevX) {
      ops.push(['add', b[y - 1]]);
      y--;
    } else {
      ops.push(['del', a[x - 1]]);
      x--;
    }
  }
  while (x > 0 && y > 0) {
    ops.push(['eq', a[x - 1]]);
    x--;
    y--;
  }
  ops.reverse();
  return ops;
}

// The difference between the original and the result (feature 11), word by
// word: a word, a run of spaces and a line break are each a token, so a
// joined line shows as a removed break and a collapsed run as a removed
// space. The comparison is of tokens in logical order; how each line reads,
// right to left or left to right, is the view's (`unicode-bidi: plaintext`).

/** Words, runs of spaces (a `\r` with them) and line breaks, in order. */
export function tokenize(text) {
  return String(text ?? '').match(/\n|[^\S\n]+|\S+/gu) ?? [];
}

/** How far a diff searches before it settles for a coarser answer. */
const MAX_EDITS = 4000;

/**
 * The shortest edit script from `a` to `b` (Myers), as ops
 * `{ type: 'equal' | 'del' | 'ins', tokens }`. Past `MAX_EDITS` edits it
 * answers with the common start and end and one change between them.
 */
function myers(a, b) {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d += 1) {
    if (d > MAX_EDITS) return null;
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, d);
    }
  }
  return null;
}

function backtrack(trace, a, b, depth) {
  const steps = [];
  let x = a.length;
  let y = b.length;
  for (let d = depth; d > 0; d -= 1) {
    const saved = trace[d];
    // `saved` holds v[-d-1 .. d+1] from before step d.
    const at = (k) => saved[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      steps.push(['equal', a[x - 1]]);
      x -= 1;
      y -= 1;
    }
    if (x === prevX) steps.push(['ins', b[y - 1]]);
    else steps.push(['del', a[x - 1]]);
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    steps.push(['equal', a[x - 1]]);
    x -= 1;
    y -= 1;
  }
  return steps.reverse();
}

function coarse(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const steps = [];
  for (const token of a.slice(0, start)) steps.push(['equal', token]);
  for (const token of a.slice(start, a.length - end)) steps.push(['del', token]);
  for (const token of b.slice(start, b.length - end)) steps.push(['ins', token]);
  for (const token of a.slice(a.length - end)) steps.push(['equal', token]);
  return steps;
}

/**
 * The ops from `before` to `after`, runs of one type merged, and in each
 * change its removals before its additions.
 */
export function diffWords(before, after) {
  const a = tokenize(before);
  const b = tokenize(after);
  const steps = myers(a, b) ?? coarse(a, b);
  const ops = [];
  let pending = { del: [], ins: [] };
  const flush = () => {
    if (pending.del.length) ops.push({ type: 'del', tokens: pending.del });
    if (pending.ins.length) ops.push({ type: 'ins', tokens: pending.ins });
    pending = { del: [], ins: [] };
  };
  for (const [type, token] of steps) {
    if (type === 'equal') {
      flush();
      const last = ops[ops.length - 1];
      if (last?.type === 'equal') last.tokens.push(token);
      else ops.push({ type: 'equal', tokens: [token] });
    } else {
      pending[type].push(token);
    }
  }
  flush();
  return ops;
}

/** The changes, each a run of removals and additions between two equal
 *  stretches: `{ del, ins }` as text, in order. */
export function changesOf(ops) {
  const changes = [];
  let current = null;
  for (const op of ops) {
    if (op.type === 'equal') {
      current = null;
      continue;
    }
    if (!current) {
      current = { del: '', ins: '' };
      changes.push(current);
    }
    current[op.type] += op.tokens.join('');
  }
  return changes;
}

/** What the ops spell on either side: `before` without the additions,
 *  `after` without the removals. Each must give back its text. */
export function sidesOf(ops) {
  let before = '';
  let after = '';
  for (const op of ops) {
    const text = op.tokens.join('');
    if (op.type !== 'ins') before += text;
    if (op.type !== 'del') after += text;
  }
  return { before, after };
}

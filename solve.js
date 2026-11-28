// A fast line diff producing make.fun's makefun-diff/1 patch format: the same edit script as
// makefun-diff 1.0.0 (common prefix and suffix kept; between them Myers's greedy furthest-point
// search, the deletion winning when a deletion and an insertion reach the same point), computed
// over integer line ids with typed arrays and no per-step allocation.
//
// Lines are cut after every "\n"; a last line with no "\n" is a line too. The patch header is
// "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I"; each hunk starts "@ os ol ns nl"
// and lists its lines with "=", "-" or "+"; a line without a trailing newline is written with
// one and followed by a line "%". Change runs at most 6 kept lines apart share a hunk, with up
// to 3 kept lines of context shown around each run.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const OPCHAR = ['=', '-', '+'];

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const lines = [];
  let start = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    lines.push(text.slice(start, idx + 1));
    start = idx + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** Integer ids for two line lists: equal lines share an id. */
function lineIds(a, b) {
  const map = new Map();
  const ia = new Int32Array(a.length);
  const ib = new Int32Array(b.length);
  for (let i = 0; i < a.length; i++) {
    let id = map.get(a[i]);
    if (id === undefined) { id = map.size; map.set(a[i], id); }
    ia[i] = id;
  }
  for (let i = 0; i < b.length; i++) {
    let id = map.get(b[i]);
    if (id === undefined) { id = map.size; map.set(b[i], id); }
    ib[i] = id;
  }
  return [ia, ib];
}

/**
 * The edit script between id arrays A (old) and B (new) as runs [{kind, count}], by Myers's
 * greedy search: for d edits and each diagonal k = x - y, keep the furthest x a path of d edits
 * reaches (a deletion from k-1 or an insertion from k+1, the larger x winning, the deletion on
 * a tie), then follow every equal line. The first path to consume both arrays is the script;
 * it is retraced from the stored furthest points with the same choice rule.
 */
function editRuns(A, B) {
  const n = A.length;
  const m = B.length;
  const maxD = n + m;
  const targetK = n - m;
  // hist[d] holds the furthest x per diagonal k = -d..d (index k + d); -1 = unreachable.
  const hist = [];
  let finalD = -1;
  for (let d = 0; d <= maxD; d++) {
    const V = new Int32Array(2 * d + 1).fill(-1);
    const prev = d > 0 ? hist[d - 1] : null;
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (d === 0) {
        x = 0;
      } else {
        const delX = k - 1 >= -(d - 1) ? prev[k - 1 + (d - 1)] : -1;
        const insX = k + 1 <= d - 1 ? prev[k + 1 + (d - 1)] : -1;
        const canDel = delX >= 0 && delX < n;
        const canIns = insX >= 0 && insX - (k + 1) < m;
        if (!canDel && !canIns) continue;
        x = canDel && (!canIns || delX + 1 >= insX) ? delX + 1 : insX;
      }
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) { x++; y++; }
      V[k + d] = x;
      if (k === targetK && x === n) { finalD = d; break; }
    }
    hist.push(V);
    if (finalD >= 0) break;
  }
  if (finalD < 0) throw new Error('diff: the search ended without reaching both ends');

  // Retrace: at (d, k) with furthest x, undo the snake, then the edit that led here.
  const ops = []; // [kind, count] in reverse order
  let x = hist[finalD][targetK + finalD];
  let k = targetK;
  for (let d = finalD; d >= 1; d--) {
    const prev = hist[d - 1];
    const delX = k - 1 >= -(d - 1) ? prev[k - 1 + (d - 1)] : -1;
    const insX = k + 1 <= d - 1 ? prev[k + 1 + (d - 1)] : -1;
    const canDel = delX >= 0 && delX < n;
    const canIns = insX >= 0 && insX - (k + 1) < m;
    if (canDel && (!canIns || delX + 1 >= insX)) {
      const snake = x - (delX + 1);
      if (snake > 0) ops.push([KEEP, snake]);
      ops.push([DELETE, 1]);
      x = delX;
      k = k - 1;
    } else {
      const snake = x - insX;
      if (snake > 0) ops.push([KEEP, snake]);
      ops.push([INSERT, 1]);
      x = insX;
      k = k + 1;
    }
  }
  if (x > 0) ops.push([KEEP, x]);
  ops.reverse();
  // Merge neighbouring runs of one kind.
  const runs = [];
  for (const [kind, count] of ops) {
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on its own line when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  const [ia, ib] = lineIds(a, b);
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ia[prefix] === ib[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ia[n - 1 - suffix] === ib[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of editRuns(ia.subarray(prefix, n - suffix), ib.subarray(prefix, m - suffix))) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h && h[h.length - 1];
    if (prev !== undefined && prev !== false && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at]));
  }
  return out.join('');
}

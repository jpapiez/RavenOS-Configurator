// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Three-way merge for "Make RavenOS.cfg editable" (DESIGN decision 38): Keep mine · Merge · Take theirs.
 * base = the file the configurator last wrote (last-<file>), mine = the file on the Pi (your edits),
 * theirs = what the configurator writes now. Line based, like `git merge-file`: changes on one side only are
 * taken over by themselves; where both sides changed the same lines differently it's a clash you pick.
 */

export type MergeHunk =
  | { kind: 'same'; lines: string[] }
  | { kind: 'clash'; base: string[]; mine: string[]; theirs: string[] };

export interface MergeResult {
  hunks: MergeHunk[];
  clashes: number;
  /** Changes taken over without asking: yours, the configurator's. */
  fromMine: number;
  fromTheirs: number;
}

/** Longest common subsequence as a map: index in a → index in b (undefined = not matched). */
function lcsMap(a: string[], b: string[]): (number | undefined)[] {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]!;
    const next = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j--) row[j] = a[i] === b[j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!);
  }
  const map: (number | undefined)[] = new Array(n).fill(undefined);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      map[i] = j;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return map;
}

const eq = (x: string[], y: string[]) => x.length === y.length && x.every((l, i) => l === y[i]);
const splitLines = (s: string) => s.replace(/\r\n/g, '\n').split('\n');

/** Files longer than this aren't merged line by line (the screen offers Keep mine / Take theirs only). */
export const MERGE_MAX_LINES = 5000;

export function merge3(base: string, mine: string, theirs: string): MergeResult {
  const B = splitLines(base);
  const A = splitLines(mine);
  const T = splitLines(theirs);
  if (Math.max(B.length, A.length, T.length) > MERGE_MAX_LINES) throw new Error('File too long to merge line by line.');
  const mA = lcsMap(B, A);
  const mT = lcsMap(B, T);
  const hunks: MergeHunk[] = [];
  let fromMine = 0;
  let fromTheirs = 0;
  let clashes = 0;
  const pushSame = (lines: string[]) => {
    if (!lines.length) return;
    const last = hunks[hunks.length - 1];
    if (last?.kind === 'same') last.lines.push(...lines);
    else hunks.push({ kind: 'same', lines: [...lines] });
  };
  const chunk = (b: string[], a: string[], t: string[]) => {
    if (!b.length && !a.length && !t.length) return;
    if (eq(a, b)) {
      if (!eq(t, b)) fromTheirs++;
      pushSame(t);
    } else if (eq(t, b)) {
      fromMine++;
      pushSame(a);
    } else if (eq(a, t)) {
      fromMine++;
      pushSame(a);
    } else {
      clashes++;
      hunks.push({ kind: 'clash', base: b, mine: a, theirs: t });
    }
  };
  let i = 0;
  let a = 0;
  let t = 0;
  for (let k = 0; k < B.length; k++) {
    const ka = mA[k];
    const kt = mT[k];
    if (ka === undefined || kt === undefined || ka < a || kt < t) continue;
    chunk(B.slice(i, k), A.slice(a, ka), T.slice(t, kt));
    pushSame([B[k]!]);
    i = k + 1;
    a = ka + 1;
    t = kt + 1;
  }
  chunk(B.slice(i), A.slice(a), T.slice(t));
  return { hunks, clashes, fromMine, fromTheirs };
}

/** The merged text, with each clash resolved by `picks[n]` (n = clash number from 0; missing = theirs). */
export function mergedText(r: MergeResult, picks: Record<number, 'mine' | 'theirs'>): string {
  const out: string[] = [];
  let n = 0;
  for (const h of r.hunks) {
    if (h.kind === 'same') out.push(...h.lines);
    else out.push(...(picks[n++] === 'mine' ? h.mine : h.theirs));
  }
  return out.join('\n');
}

/** A unified diff (git style, `context` lines around each change) from a to b; '' when equal. For the review's "View diff". */
export function unifiedDiff(a: string, b: string, context = 3): string {
  if (a === b) return '';
  const A = splitLines(a);
  const B = splitLines(b);
  if (Math.max(A.length, B.length) > MERGE_MAX_LINES) return `@@ the file is too long to show line by line @@\n`;
  const map = lcsMap(A, B);
  // one op list: ' ' kept, '-' only in a, '+' only in b (with each side's line number)
  const ops: { t: ' ' | '-' | '+'; s: string; ai: number; bi: number }[] = [];
  let j = 0;
  A.forEach((line, i) => {
    const to = map[i];
    if (to === undefined) return void ops.push({ t: '-', s: line, ai: i, bi: j });
    while (j < to) ops.push({ t: '+', s: B[j]!, ai: i, bi: j++ });
    ops.push({ t: ' ', s: line, ai: i, bi: j++ });
  });
  while (j < B.length) ops.push({ t: '+', s: B[j]!, ai: A.length, bi: j++ });
  const out: string[] = [];
  for (let k = 0; k < ops.length; ) {
    if (ops[k]!.t === ' ') {
      k++;
      continue;
    }
    let start = Math.max(0, k - context);
    let end = k;
    // extend while the next change is within 2×context kept lines
    for (;;) {
      while (end < ops.length && ops[end]!.t !== ' ') end++;
      let n = end;
      while (n < ops.length && ops[n]!.t === ' ' && n - end < 2 * context) n++;
      if (n < ops.length && ops[n]!.t !== ' ' && n - end <= 2 * context) end = n;
      else break;
    }
    const stop = Math.min(ops.length, end + context);
    const h = ops.slice(start, stop);
    const aN = h.filter((o) => o.t !== '+').length;
    const bN = h.filter((o) => o.t !== '-').length;
    out.push(`@@ -${h[0]!.ai + 1},${aN} +${h[0]!.bi + 1},${bN} @@`);
    for (const o of h) out.push(`${o.t}${o.s}`);
    k = stop;
    start = stop;
  }
  return out.join('\n') + '\n';
}

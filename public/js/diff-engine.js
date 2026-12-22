/**
 * Lightweight Word-Level Diff Engine (inspired by google/diff-match-patch)
 * Highlights human edits against the original AI translation using inline red/green revision markers.
 */

function escapeDiffHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function tokenizeWords(text) {
  return String(text || '').match(/\S+|\s+/g) || [];
}

/**
 * Compute word-level diff ops [{ type: 'eq'|'del'|'ins', text }] between `oldText` (original AI) and `newText` (edited).
 */
export function computeWordDiff(oldText, newText) {
  const a = tokenizeWords(oldText);
  const b = tokenizeWords(newText);

  // Fast guard for huge blocks (> 700 tokens -> trim common prefix/suffix first)
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const prefix = a.slice(0, start);
  const suffix = a.slice(endA + 1);
  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  const ops = [];
  if (prefix.length) ops.push({ type: 'eq', text: prefix.join('') });

  if (midA.length * midB.length > 250000) {
    // Safety fallback for extremely long diffs
    if (midA.length) ops.push({ type: 'del', text: midA.join('') });
    if (midB.length) ops.push({ type: 'ins', text: midB.join('') });
  } else {
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: 'eq', text: midA[i++] });
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', text: midA[i++] });
      } else {
        ops.push({ type: 'ins', text: midB[j++] });
      }
    }
    while (i < m) ops.push({ type: 'del', text: midA[i++] });
    while (j < n) ops.push({ type: 'ins', text: midB[j++] });
  }

  if (suffix.length) ops.push({ type: 'eq', text: suffix.join('') });

  // Coalesce adjacent ops of the same type
  const merged = [];
  for (const op of ops) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === op.type) prev.text += op.text;
    else merged.push({ ...op });
  }

  let addedWords = 0;
  let removedWords = 0;
  const html = merged
    .map((op) => {
      if (op.type === 'del') {
        removedWords += (op.text.trim().match(/\S+/g) || []).length;
        return `<del class="diff-del">${escapeDiffHtml(op.text)}</del>`;
      }
      if (op.type === 'ins') {
        addedWords += (op.text.trim().match(/\S+/g) || []).length;
        return `<ins class="diff-ins">${escapeDiffHtml(op.text)}</ins>`;
      }
      return escapeDiffHtml(op.text);
    })
    .join('');

  return { ops: merged, addedWords, removedWords, html };
}

// Preserve token boundaries and line positions while ignoring markup comments in source analysis.
// This is not an HTML sanitizer; callers never render the result as markup.
export function maskMarkupComments(text) {
  return text.replace(/<!--[\s\S]*?(?:--!?>|$)/g, (comment) => comment.replace(/[^\r\n]/g, ' '));
}

export function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Deterministic char/4 token estimator shared by `check` and `doctor` to keep startup budgets consistent.
export function estimateTokens(text) {
  return Math.ceil((text ?? '').length / 4);
}

// Supplemental CJK-aware heuristic token estimator (ASCII ~4 chars/token, non-ASCII/CJK ~1.6 chars/token).
export function estimateCjkWeightedTokens(text) {
  const input = text ?? '';
  if (!input) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < input.length; i += 1) {
    if (input.charCodeAt(i) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil((ascii + nonAscii * 2.5) / 4);
}

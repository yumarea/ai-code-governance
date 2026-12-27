import { usageError } from '../../kernel/index.mjs';

const metrics = ['elapsedMs', 'tokens', 'manualLines', 'manualMs'];
const label = (s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 200;

function samples(doc) {
  if (doc?.schemaVersion !== 1 || !label(doc.build) || !label(doc.suite) || !label(doc.tokenSource)
    || !Array.isArray(doc.tasks) || !doc.tasks.length || doc.tasks.length > 10000) {
    throw usageError('Expected schemaVersion 1, build, suite, tokenSource and 1–10000 task samples.');
  }
  const rows = new Map();
  for (const row of doc.tasks) {
    if (!label(row?.id) || rows.has(row.id)) throw usageError('Every paired sample requires a unique id.');
    if (!['pass', 'fail'].includes(row.expected) || !['pass', 'fail', 'not-run'].includes(row.actual)
      || typeof row.fallback !== 'boolean') throw usageError('Invalid expected, actual or fallback for ' + row.id);
    for (const key of metrics) {
      const n = row[key];
      if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER / 10000
        || (!key.endsWith('Ms') && !Number.isInteger(n))) throw usageError('Invalid ' + key + ' for ' + row.id);
    }
    rows.set(row.id, row);
  }
  return rows;
}

function totals(rows) {
  const total = { correct: 0, misses: 0, falseBlocks: 0, notRun: 0, fallbacks: 0, elapsedMs: 0, tokens: 0, manualLines: 0, manualMs: 0 };
  for (const row of rows.values()) {
    if (row.actual === 'not-run') total.notRun++;
    else if (row.actual === row.expected) total.correct++;
    else if (row.expected === 'fail') total.misses++;
    else total.falseBlocks++;
    if (row.fallback) total.fallbacks++;
    for (const key of metrics) total[key] += row[key];
  }
  return total;
}

// Compare the same observations, never infer a cost from file size or an unrun task.
export function compareRuns(base, candidate, options = {}) {
  const mode = options.mode ?? 'regression';
  if (!['regression', 'causal-ab'].includes(mode)) {
    throw usageError(`Unsupported comparison mode: ${mode}`);
  }
  const before = samples(base);
  const after = samples(candidate);
  if (before.size !== after.size || base.suite !== candidate.suite || base.tokenSource !== candidate.tokenSource) {
    throw usageError('Comparison requires the same suite, sample count and token source.');
  }
  const pairs = [];
  let negativeProbes = 0;
  for (const [id, a] of before) {
    const b = after.get(id);
    if (!b || a.expected !== b.expected) throw usageError('Missing paired sample or changed expectation for ' + id);
    if (a.expected === 'fail') negativeProbes += 1;
    pairs.push({
      id, expected: a.expected, baseline: a.actual, candidate: b.actual,
      regression: a.actual === a.expected && b.actual !== b.expected,
      fallback: b.fallback, newFallback: b.fallback && !a.fallback,
      increased: metrics.filter((key) => b[key] > a[key]),
      delta: Object.fromEntries(metrics.map((key) => [key, b[key] - a[key]])),
    });
  }
  const baseline = totals(before);
  const current = totals(after);
  const comparable = baseline.notRun === 0 && current.notRun === 0;
  const maintained = comparable && !pairs.some((p) => p.regression || p.newFallback);
  const lowerCost = current.elapsedMs < baseline.elapsedMs && current.tokens < baseline.tokens;
  const review = pairs.filter((p) => p.increased.length || p.fallback || p.candidate !== p.expected).map((p) => p.id);
  const summaryBase = {
    schemaVersion: 1,
    comparable,
    maintained,
    lowerCost,
    suite: base.suite,
    tokenSource: base.tokenSource,
    baseline: { build: base.build, ...baseline },
    candidate: { build: candidate.build, ...current },
    review,
    pairs,
    boundary: 'Operator-supplied paired measurements only. Relative improvement does not approve delivery.',
  };
  if (mode === 'causal-ab') {
    const hasNegativeProbes = negativeProbes > 0;
    const boundedOverhead = (baseline.tokens === 0 || current.tokens <= baseline.tokens * 3) && (baseline.elapsedMs === 0 || current.elapsedMs <= baseline.elapsedMs * 3);
    const regressionSafe = maintained && current.falseBlocks <= baseline.falseBlocks && boundedOverhead;
    const causalGainVerified = hasNegativeProbes && current.misses < baseline.misses;
    const zeroMissesMaintained = hasNegativeProbes && baseline.misses === 0 && current.misses === 0 && current.correct >= baseline.correct;
    const ok = regressionSafe && (causalGainVerified || zeroMissesMaintained);
    return {
      ...summaryBase,
      mode: 'causal-ab',
      ok,
      negativeProbes,
      hasNegativeProbes,
      regressionSafe,
      causalGainVerified,
      netMissReduction: baseline.misses - current.misses,
    };
  }
  const ok = maintained && current.correct === after.size && lowerCost && current.manualLines <= baseline.manualLines && current.manualMs <= baseline.manualMs;
  return {
    ...summaryBase,
    ok,
  };
}

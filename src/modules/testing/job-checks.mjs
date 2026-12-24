import { usageError } from '../../kernel/index.mjs';

const REQUIRED = ['interruption', 'timeout', 'recovery-no-duplicate', 'missing-evidence'];

// Reserve a tag namespace so untagged v2 manifests and packet digests are unchanged.
export function jobCheckPlan(manifest) {
  const checks = [];
  const coverage = manifest.coverageDimensions.resilience_recovery;
  for (const testCase of manifest.cases) {
    const { id, automation } = testCase;
    const tags = testCase.tags.filter((tag) => /^job-check:/i.test(tag.trim()));
    if (!tags.length) continue;
    const check = REQUIRED.find((name) => tags[0] === 'job-check:' + name);
    if (!check || tags.length !== 1) throw usageError(`${id} needs one supported job-check: tag (${REQUIRED.join(', ')}).`);
    if (coverage.status !== 'COVERED' || !coverage.caseIds.includes(id)) {
      throw usageError(`${id} must be included in COVERED resilience_recovery.`);
    }
    if (automation.runPolicy !== 'auto' || !testCase.final.length || !testCase.evidence.length) {
      throw usageError(`${id} requires automatic execution, final expectations and evidence instructions.`);
    }
    checks.push({ id, check });
  }
  if (!checks.length) return [];
  const missing = REQUIRED.filter((name) => !checks.some(({ check }) => name === check));
  if (missing.length) throw usageError(`Missing required job checks: ${missing.join(', ')}.`);
  return checks;
}

function validIds(ids) {
  return Array.isArray(ids) && ids.every((id) => typeof id === 'string' && id.trim() === id && id.length > 0)
    && new Set(ids).size === ids.length;
}

// Evaluate the same bytes bound to the ledger. A declaration can be downgraded, never upgraded.
export function evaluateJobEvidence(bytes, id, check, sessionId) {
  const blocked = (reason) => ({ status: 'BLOCKED', reason });
  const verdict = (ok, reason, facts) => ({ status: ok ? 'PASS' : 'FAIL', reason: ok ? 'MATCH' : reason, facts });
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); }
  catch { return blocked('INVALID_JOB_JSON'); }
  if (data?.caseId !== id || data.check !== check || data.sessionId !== sessionId) return blocked('JOB_EVIDENCE_MISMATCH');
  if (check === 'interruption' || check === 'timeout') {
    const { fault, expectedPeers, completedPeers } = data;
    if (typeof fault !== 'string' || !validIds(expectedPeers) || !expectedPeers.length || !validIds(completedPeers)) {
      return blocked('INVALID_PEER_EVIDENCE');
    }
    const completed = new Set(completedPeers);
    const peersMatch = expectedPeers.length === completed.size && expectedPeers.every((peer) => completed.has(peer));
    return verdict(fault === check && peersMatch, fault !== check ? 'WRONG_FAULT' : 'PEER_RESULTS_MISMATCH',
      { faultMatched: fault === check, expectedPeers: expectedPeers.length, completedPeers: completed.size, peersMatch });
  }
  if (check === 'recovery-no-duplicate') {
    const { recovered, dispatchCount } = data;
    if (typeof recovered !== 'boolean' || !Number.isSafeInteger(dispatchCount) || dispatchCount < 0) return blocked('INVALID_RECOVERY_EVIDENCE');
    return verdict(recovered && dispatchCount === 1, 'RECOVERY_OR_DISPATCH_MISMATCH', { recovered, dispatchCount });
  }
  if (check === 'missing-evidence') {
    const { outputRetrieved, evidenceComplete, accepted } = data;
    if (![outputRetrieved, evidenceComplete, accepted].every((value) => typeof value === 'boolean')) return blocked('INVALID_OUTPUT_EVIDENCE');
    return verdict(outputRetrieved && !evidenceComplete && !accepted, 'MISSING_EVIDENCE_MISMATCH',
      { outputRetrieved, evidenceComplete, accepted });
  }
  return blocked('UNSUPPORTED_JOB_CHECK');
}

export function jobCheckSummary(manifest, session) {
  const plan = jobCheckPlan(manifest);
  if (!plan.length) return {};
  if (!session) return { jobChecks: plan };
  const results = new Map(session.results.map((entry) => [entry.id, entry]));
  return { jobChecks: plan.map(({ id, check }) => {
    const entry = results.get(id);
    return { id, check, status: entry?.status ?? 'NOT_RUN', ...entry?.jobEvidence };
  }) };
}

export function renderJobChecks(manifest, session, zh) {
  const { jobChecks } = jobCheckSummary(manifest, session);
  if (!jobChecks) return '';
  const heading = zh ? '任务异常检查（提交方声明）' : 'Job checks (operator-declared)';
  const rows = jobChecks.map(({ id, check, status, declaredStatus, reason, facts }) =>
    `- ${id} · ${check} · ${declaredStatus && declaredStatus !== status ? declaredStatus + ' → ' : ''}${status}` +
    (reason ? ' · ' + reason : '') + (facts ? ' · `' + JSON.stringify(facts) + '`' : ''));
  return `\n## ${heading}\n\n${rows.join('\n')}\n`;
}

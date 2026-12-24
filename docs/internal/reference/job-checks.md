# Distributed job checks

Use this optional schema-v2 profile when a job fans out to several workers, recovers after interruptions, and needs evidence before acceptance. Untagged manifests keep their existing behavior. The first `job-check:` tag enables all four requirements for the manifest. Give each scenario its own case, with one supported tag, automatic execution policy, nonempty final expectations and evidence instructions. List every tagged case under `coverageDimensions.resilience_recovery` with status `COVERED`.

For each declared `PASS`, the **first evidence file** must be a JSON object with the exact `caseId`, `sessionId` and `check` (tag without the prefix), plus the fields below. Attach other logs after it.

| Tag | Required observations |
| --- | --- |
| `job-check:interruption` | `fault` equals `interruption`. The unaffected worker IDs in `expectedPeers` and `completedPeers` match as nonempty sets of distinct strings. |
| `job-check:timeout` | `fault` equals `timeout`. Apply the same worker ID check. |
| `job-check:recovery-no-duplicate` | `recovered` is true and `dispatchCount` is 1 across the original attempt and recovery for the same job. |
| `job-check:missing-evidence` | `outputRetrieved` is true, `evidenceComplete` is false, and `accepted` is false. This negative test passes if the application withholds acceptance. |

## Reproducible offline example

Run in an empty disposable directory with the local CLI available. This example exercises validation and reporting with simulated records. On a real job, supply the expected workers from the approved plan and the completed workers, dispatch count and acceptance state from the application's actual records. Keep each session's files for review.

```sh
aicg delivery test-case init . --scope JOB --format aicg-json-v2 --output qa --yes
node --input-type=module <<'JS'
import fs from 'node:fs';
const file = 'qa/JOB-test-cases.json';
const plan = JSON.parse(fs.readFileSync(file));
plan.shared.actors.runner = {
  role: 'tester', goal: 'verify job outcomes', authority: 'local', familiarity: 'regular',
  platform: 'CLI', accessibility: 'keyboard'
};
plan.shared.environments.local = { platform: 'CLI', entry: 'job', requirements: [] };
const scenarios = [
  ['interruption', 'Other workers return their results after one stops.'],
  ['timeout', 'Other workers return their results after one times out.'],
  ['recovery-no-duplicate', 'Resuming the job does not dispatch it twice.'],
  ['missing-evidence', 'Output without required records cannot be accepted.']
];
plan.cases = scenarios.map(([check, expected], index) => ({
  id: 'JOB-TC-00' + (index + 1), title: check, priority: 'P0', layer: 'integration',
  tags: ['job-check:' + check], sourceIds: ['REQ-1'],
  ctx: { actor: 'runner', environment: 'local', data: [] }, pre: [], cleanup: [],
  steps: [{ do: 'observe', target: check, see: [expected] }],
  final: [expected], evidence: ['Attach the scenario JSON and raw logs.'],
  automation: { kind: 'agent', driver: 'terminal', runPolicy: 'auto' }
}));
plan.coverageDimensions.resilience_recovery = {
  status: 'COVERED', caseIds: plan.cases.map(c => c.id), rationale: 'Check distributed job recovery.'
};
fs.writeFileSync(file, JSON.stringify(plan));
JS
aicg delivery test-case validate . --manifest qa/JOB-test-cases.json --enforce
aicg delivery test-case select . --manifest qa/JOB-test-cases.json --output packet.json
node --input-type=module <<'JS'
import fs from 'node:fs';
const { cases, scope, baselineVersion, manifestSha256, packetDigest } = JSON.parse(fs.readFileSync('packet.json'));
const sessionId = 'example-1';
const observations = [
  { fault: 'interruption', expectedPeers: ['B', 'C'], completedPeers: ['C', 'B'] },
  { fault: 'timeout', expectedPeers: ['B', 'C'], completedPeers: ['B', 'C'] },
  { recovered: true, dispatchCount: 1 },
  { outputRetrieved: true, evidenceComplete: false, accepted: false }
];
const results = cases.map(({ id, title }, i) => {
  const file = sessionId + '-' + id + '.json';
  const evidence = { caseId: id, sessionId, check: title, ...observations[i] };
  fs.writeFileSync(file, JSON.stringify(evidence));
  return { id, status: 'PASS', actual: 'Simulated ' + title, durationSeconds: 0,
    evidence: [file], classification: 'automated' };
});
const now = new Date().toISOString();
fs.writeFileSync('results.json', JSON.stringify({ sessionId, scope, baselineVersion, manifestSha256,
  packetDigest, operator: 'example', method: 'offline simulation', startedAt: now, finishedAt: now, results }));
JS
aicg delivery test-case record . --manifest qa/JOB-test-cases.json --packet packet.json --results results.json --report report.md --enforce
```

The final command intentionally exits 1. The four `jobChecks` should show `PASS` with top-level `BLOCKED` and `OBSERVED_EVIDENCE_REQUIRED`. Recording checks the submitted data and hashes the files. It does not run the job, establish evidence authenticity or grant approval. Observed verification has its own configuration and acceptance criteria.

For a negative control, use a fresh session ID and change `dispatchCount` to 2. Recreate the results and record again. Expect `FAIL` and `RECOVERY_OR_DISPATCH_MISMATCH`. Invalid or stale JSON blocks a reported success. Missing files and empty evidence for a declared pass are rejected. Cases absent from a partial packet remain `NOT_RUN`. Fix the cause and repeat with a new session ID and new evidence files.

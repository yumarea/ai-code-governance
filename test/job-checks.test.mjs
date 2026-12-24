import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  defaultTestCaseManifest, selectTestCasePacket, validateTestCaseManifest,
  recordTestCaseResults, assessDeclarations, jobCheckSummary,
} from '../src/testing.mjs';

const scenarios = {
  interruption: { fault: 'interruption', expectedPeers: ['A', 'B'], completedPeers: ['B', 'A'] },
  timeout: { fault: 'timeout', expectedPeers: ['A'], completedPeers: ['A'] },
  'recovery-no-duplicate': { recovered: true, dispatchCount: 1 },
  'missing-evidence': { outputRetrieved: true, evidenceComplete: false, accepted: false },
};

function manifest() {
  const input = defaultTestCaseManifest({ scope: 'JOB' });
  input.shared.actors.runner = { role: 'tester', goal: 'check results', authority: 'local', familiarity: 'regular', platform: 'CLI', accessibility: 'keyboard' };
  input.shared.environments.local = { platform: 'CLI', entry: 'job', requirements: [] };
  input.cases = Object.keys(scenarios).map((check, index) => ({
    id: 'JOB-TC-00' + (index + 1), title: check, priority: 'P0', layer: 'integration',
    tags: ['job-check:' + check], sourceIds: ['REQ-1'], pre: [], cleanup: [],
    ctx: { actor: 'runner', environment: 'local', data: [] },
    steps: [{ do: 'observe', target: 'queue', see: [check] }],
    final: ['Check ' + check], evidence: ['Capture JSON.'],
    automation: { kind: 'agent', runPolicy: 'auto', driver: 'terminal' },
  }));
  input.coverageDimensions.resilience_recovery = {
    status: 'COVERED', caseIds: input.cases.map(({ id }) => id), rationale: 'Distributed jobs.',
  };
  return input;
}

function fixture(t, filters) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-cases-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = manifest();
  const packet = selectTestCasePacket(input, filters);
  const save = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  const data = input.cases.map(({ id, title }) => ({ caseId: id, check: title, ...scenarios[title] }));
  function run(sessionId, overrides = {}) {
    const external = {
      sessionId, scope: input.scope, baselineVersion: input.baselineVersion, manifestSha256: packet.manifestSha256,
      packetDigest: packet.packetDigest, operator: 'runner', method: 'offline', startedAt: 'start', finishedAt: 'finish',
      results: packet.cases.map(({ id }) => ({
        id, status: 'PASS', actual: 'reported success', durationSeconds: 1, classification: 'automated', evidence: [sessionId + '-' + id + '.json'],
      })),
    };
    for (const [index, entry] of data.entries()) save(sessionId + '-' + entry.caseId + '.json', { ...entry, sessionId, ...overrides[index] });
    save('results.json', external);
    return { manifest: input, packet, external, ledgerPath: 'ledger.json' };
  }
  save('cases.json', input);
  save('packet.json', packet);
  function cli(action, ...args) {
    const result = spawnSync(process.execPath, [path.resolve('bin/aicg.js'), 'delivery', 'test-case', action, root,
      '--manifest', 'cases.json', '--enforce', ...args], { encoding: 'utf8' });
    assert.ok(result.stdout, result.stderr);
    return { code: result.status, ...JSON.parse(result.stdout) };
  }
  return { root, save, run, cli };
}

test('job checks are opt-in and require separate supported automatic cases', () => {
  const plain = manifest();
  for (const entry of plain.cases) entry.tags = ['jobs'];
  assert.deepEqual(jobCheckSummary(validateTestCaseManifest(plain)), {});
  for (const change of [
    (entry) => entry.tags.push('job-check:timeout'), (entry) => entry.tags = ['job-check:unknown'],
    (entry) => entry.final = [], (entry) => entry.evidence = [], (entry) => entry.automation.runPolicy = 'manual-confirmation',
  ]) {
    const input = manifest();
    change(input.cases[0]);
    assert.throws(() => validateTestCaseManifest(input), /JOB-TC-001/);
  }
  const partial = manifest();
  partial.coverageDimensions.resilience_recovery.status = 'GAP';
  assert.throws(() => validateTestCaseManifest(partial), /COVERED resilience_recovery/);
});

test('validate --enforce names each missing job check and permits the corrected plan', (t) => {
  const { cli, save } = fixture(t);
  const valid = cli('validate');
  assert.equal(valid.code, 0);
  assert.deepEqual(valid.jobChecks.map(({ check }) => check), Object.keys(scenarios));
  for (const [index, check] of Object.keys(scenarios).entries()) {
    const input = manifest();
    input.cases[index].tags = ['normal'];
    save('cases.json', input);
    const invalid = cli('validate');
    assert.equal(invalid.code, 1);
    assert.match(invalid.errors[0], new RegExp(check));
  }
});

test('record checks peer identities, timeout, duplicate dispatch and improper acceptance; a fresh run can recover', (t) => {
  const { root, cli, run } = fixture(t);
  const record = () => cli('record', '--packet', 'packet.json', '--results', 'results.json', '--ledger', 'ledger.json', '--report', 'report.md');
  run('bad', { 0: { completedPeers: ['B','C'] }, 1: { fault: 'interruption' }, 2: { dispatchCount: 2 }, 3: { accepted: true } });
  const bad = record();
  assert.equal(bad.code, 1);
  assert.equal(bad.effectiveStatus, 'FAIL');
  assert.deepEqual(bad.jobChecks.map(({ reason }) => reason), [
    'PEER_RESULTS_MISMATCH', 'WRONG_FAULT', 'RECOVERY_OR_DISPATCH_MISMATCH', 'MISSING_EVIDENCE_MISMATCH',
  ]);
  assert.match(fs.readFileSync(path.join(root, 'report.md'), 'utf8'), /PASS → FAIL.*"outputRetrieved":true,"evidenceComplete":false,"accepted":true/);
  run('repaired');
  const fixed = record();
  assert.equal(fixed.code, 1);
  assert.ok(fixed.jobChecks.every(({ status }) => status === 'PASS'));
  assert.equal(fixed.reason, 'OBSERVED_EVIDENCE_REQUIRED');
  assert.equal(record().status, 'already-recorded');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'ledger.json'))).sessions.length, 2);
});

test('foreign or incomplete evidence blocks reported success; partial selection remains NOT_RUN', (t) => {
  const { root, run } = fixture(t);
  const options = run('blocked', { 0: { sessionId: 'stale' }, 1: { expectedPeers: [] }, 2: { dispatchCount: '1' }, 3: { accepted: null } });
  const { session } = recordTestCaseResults(root, options);
  assert.equal(assessDeclarations(options.manifest, session).status, 'BLOCKED');
  assert.ok(session.results.every(({ status }) => status === 'BLOCKED'));
  const unreadable = run('invalid-json');
  const file = path.join(root, unreadable.external.results[0].evidence[0]);
  fs.writeFileSync(file, 'ordinary unrelated log');
  const blocked = recordTestCaseResults(root, unreadable).session;
  assert.equal(blocked.results[0].jobEvidence.reason, 'INVALID_JOB_JSON');
  assert.equal(assessDeclarations(unreadable.manifest, blocked).status, 'BLOCKED');
  fs.unlinkSync(file);
  assert.throws(() => recordTestCaseResults(root, unreadable), { code: 'ENOENT' });
  const partial = fixture(t, { cases: 'JOB-TC-001' });
  const one = partial.run('one');
  const reported = recordTestCaseResults(partial.root, one).session;
  assert.equal(assessDeclarations(one.manifest, reported).status, 'NOT_RUN');
  assert.deepEqual(jobCheckSummary(one.manifest, reported).jobChecks.map(({ status }) => status), ['PASS', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN']);
});

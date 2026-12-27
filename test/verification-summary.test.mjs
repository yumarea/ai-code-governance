import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { printVerification, verificationSummary } from '../src/cli/verification-summary.mjs';
import { compareRuns } from '../src/modules/evaluation/index.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'governance-options-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const file = (name) => path.join(root, name);
  function run(args, code = 0) {
    const result = spawnSync(process.execPath, [path.resolve('bin/aicg.js'), ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, code, result.stdout + result.stderr);
    return result.stdout;
  }
  return { file, run };
}

test('on-demand keeps the required core, binds activation and never replaces user progress', (t) => {
  const { file, run } = fixture(t);
  run(['init', '.', '--clients', 'codex', '--yes', '--memory', 'off', '--on-demand', 'on']);
  const ledger = file('.ai-governance/state/delivery-loop.json');
  assert.equal(fs.existsSync(file('docs/memory')), false);
  assert.equal(fs.existsSync(ledger), false);
  assert.equal(fs.existsSync(file('docs/ai/policies/anti-patterns.md')), false);
  assert.equal(fs.existsSync(file('docs/ai/skills/generic-unknown/SKILL.md')), false);
  assert.ok(fs.existsSync(file('.ai-governance/state/flow-state.json')));
  const check = () => JSON.parse(run(['check', '.', '--json', '--summary', '--enforce']));
  const initial = check();
  assert.equal(initial.summary.project, 'not-run');
  assert.equal(initial.summary.memory, 'disabled');
  assert.equal(initial.summary.completion, 'not-run');
  assert.deepEqual(JSON.parse(fs.readFileSync(file(initial.reportPath))).result.summary, initial.summary);
  const request = ['sync', '.', '--activate', 'delivery-loop'];
  const preview = JSON.parse(run([...request, '--dry-run']));
  assert.ok(preview.approvalRequired);
  assert.equal(fs.existsSync(ledger), false);
  run(['sync', '.', '--activate', 'anti-patterns', '--approve', preview.planHash], 2);
  run([...request, '--approve', preview.planHash]);
  const state = JSON.parse(fs.readFileSync(ledger));
  state.phase = 'assignment';
  fs.writeFileSync(ledger, JSON.stringify(state));
  for (const name of ['anti-patterns', 'stack']) {
    const flags = ['sync', '.', '--activate', name];
    const { planHash } = JSON.parse(run([...flags, '--dry-run']));
    run([...flags, '--approve', planHash]);
  }
  run(['sync', '.']);
  assert.equal(JSON.parse(fs.readFileSync(ledger)).phase, 'assignment');
  assert.ok(fs.existsSync(file('docs/ai/policies/anti-patterns.md')));
  assert.ok(fs.existsSync(file('docs/ai/skills/generic-unknown/SKILL.md')));
  assert.ok(check().ok);
  run(['sync', '.', '--memory', 'typo'], 2);
  run(['sync', '.', '--memory', 'off', '--prune'], 2);
});

test('switching off memory and back preserves existing records and separates the two preferences', (t) => {
  const { file, run } = fixture(t);
  run(['init', '.', '--clients', 'codex', '--yes']);
  const original = fs.readFileSync(file('docs/memory/INDEX.json'));
  fs.writeFileSync(file('docs/memory/notes.md'), 'local record');
  for (const value of ['off', 'on']) {
    const flags = ['sync', '.', '--memory', value];
    const plan = JSON.parse(run(flags));
    assert.ok(plan.dryRun);
    run([...flags, '--approve', plan.planHash]);
    const result = JSON.parse(run(['check', '.', '--enforce', '--json']));
    assert.equal(result.summary.memory, value === 'on' ? 'enabled' : 'disabled');
    assert.equal(fs.readFileSync(file('docs/ai/context-map.yaml'), 'utf8').includes('docs/memory/README.md'), value === 'on');
    assert.equal(fs.readFileSync(file('docs/ai/context-map.yaml'), 'utf8').includes('docs/memory/INDEX.json'), false);
    if (value === 'off') assert.equal(JSON.parse(run(['enrich', '.', '--regenerate', '--json'])).status, 'disabled');
    assert.deepEqual(fs.readFileSync(file('docs/memory/INDEX.json')), original);
    assert.equal(fs.readFileSync(file('docs/memory/notes.md'), 'utf8'), 'local record');
  }
});

test('scope distinguishes project failure, missing approval, preflight and recorded evidence', () => {
  const report = { governance: { ok: true }, projectVerification: { status: 'failed' }, taskApproval: { status: 'missing-evidence' }, ok: false };
  const summary = verificationSummary(report, 'complete');
  assert.equal(summary.project, 'failed');
  assert.equal(summary.governance, 'passed');
  assert.equal(summary.realEnvironment, 'not-verified');
  assert.equal(summary.approval, 'missing-evidence');
  assert.equal(summary.completion, 'failed');
  assert.equal(verificationSummary({ preflight: { status: 'blocked' } }, 'complete').completion, 'blocked');
  assert.equal(verificationSummary({ ...report, projectVerification: { status: 'passed', replayed: true } }, 'complete').project, 'recorded-only');
});

test('paired cost analysis rejects mixed tasks, hidden regressions, skipped checks and incomplete costs', (t) => {
  const { file, run } = fixture(t);
  const row = { id: 'a', expected: 'pass', actual: 'pass', elapsedMs: 30, tokens: 100, manualLines: 1, manualMs: 20, fallback: false };
  const base = { schemaVersion: 1, suite: 'v1', build: 'A', tokenSource: 'cli', tasks: [row, { ...row, id: 'b', expected: 'fail', actual: 'fail' }] };
  const after = { ...base, build: 'B', tasks: [{ ...row, elapsedMs: 20, tokens: 70 }, { ...base.tasks[1], tokens: 101 }] };
  assert.deepEqual(compareRuns(base, after).review, ['b']);
  for (const patch of [{ elapsedMs: 32 }, { manualMs: 22 }, { fallback: true }, { actual: 'fail' }, { actual: 'not-run' }]) {
    assert.equal(compareRuns(base, { ...after, tasks: [{ ...after.tasks[0], ...patch }, after.tasks[1]] }).ok, false);
  }
  assert.throws(() => compareRuns(base, { ...after, tasks: [row, row] }), /unique/);
  assert.throws(() => compareRuns(base, { ...after, tasks: [{ ...row, tokens: null }, after.tasks[1]] }), /tokens/);
  assert.throws(() => compareRuns(base, { ...after, tokenSource: 'another' }), /source/);
  fs.writeFileSync(file('base.json'), JSON.stringify(base));
  fs.writeFileSync(file('candidate.json'), JSON.stringify(after));
  const args = ['evaluation', 'compare', '.', '--base', 'base.json', '--candidate', 'candidate.json', '--enforce', '--json'];
  assert.equal(JSON.parse(run(args)).ok, true);
  fs.writeFileSync(file('candidate.json'), JSON.stringify(base));
  assert.equal(JSON.parse(run(args, 1)).ok, false);
});

test('blocked routes and invalid replay evidence explain why verification could not pass', (t) => {
  const output = t.mock.method(console, 'log', () => {});
  for (const [status, detail] of [['skipped-after-task-route-failure', 'Expected L3'], ['recorded-evidence-invalid', 'Missing receipt']]) {
    const result = { ok: false, governance: { ok: true }, projectVerification: { status } };
    if (status.startsWith('skipped')) result.taskRoute = { status: 'upgrade-required', minimumLevel: 'L3', reasons: [detail] };
    else result.projectVerification.qaError = detail;
    result.summary = verificationSummary(result, 'complete');
    printVerification(result, { summary: true, json: true });
    const record = JSON.parse(output.mock.calls.at(-1).arguments[0]);
    assert.ok(record.errors.join(' ').includes(detail));
    assert.ok(record.errors.join(' ').includes(status));
  }
});

test('paired enforcement rejects shared mistakes and invalid JSON inputs', (t) => {
  const { file, run } = fixture(t);
  const sample = { id: 'a', expected: 'fail', actual: 'pass', elapsedMs: 10, tokens: 20, manualLines: 0, manualMs: 0, fallback: false };
  const input = { schemaVersion: 1, build: 'A', suite: 'v1', tokenSource: 'cli', tasks: [sample] };
  assert.equal(compareRuns(input, { ...input, build: 'B', tasks: [{ ...sample, elapsedMs: 9, tokens: 15 }] }).ok, false);
  fs.writeFileSync(file('bad.json'), '{');
  const result = run(['evaluation', 'compare', '.', '--base', 'bad.json', '--candidate', 'bad.json', '--json'], 2);
  assert.match(result, /valid UTF-8 JSON/);
});

test('causal-ab comparison accepts net miss reduction under bounded governance overhead and rejects excess cost', (t) => {
  const { file, run } = fixture(t);
  const base = {
    schemaVersion: 1,
    suite: 'aicg-ab-v1',
    build: 'no-governance',
    tokenSource: 'cli',
    tasks: [
      { id: 't1', expected: 'pass', actual: 'pass', elapsedMs: 100, tokens: 1000, manualLines: 0, manualMs: 0, fallback: false },
      { id: 't2', expected: 'fail', actual: 'pass', elapsedMs: 100, tokens: 1000, manualLines: 0, manualMs: 0, fallback: false },
    ],
  };
  const improved = {
    ...base,
    build: 'with-aicg',
    tasks: [
      { id: 't1', expected: 'pass', actual: 'pass', elapsedMs: 180, tokens: 1800, manualLines: 0, manualMs: 0, fallback: false },
      { id: 't2', expected: 'fail', actual: 'fail', elapsedMs: 150, tokens: 1500, manualLines: 0, manualMs: 0, fallback: false },
    ],
  };
  // Default regression mode rejects higher tokens/elapsedMs; causal-ab accepts bounded overhead when misses drop
  assert.equal(compareRuns(base, improved).ok, false);
  const abResult = compareRuns(base, improved, { mode: 'causal-ab' });
  assert.equal(abResult.ok, true);
  assert.equal(abResult.mode, 'causal-ab');
  assert.equal(abResult.netMissReduction, 1);

  // Exceeding 3x token ceiling fails causal-ab
  const bloated = {
    ...improved,
    tasks: [
      { ...improved.tasks[0], tokens: 5000 },
      { ...improved.tasks[1], tokens: 5000 },
    ],
  };
  assert.equal(compareRuns(base, bloated, { mode: 'causal-ab' }).ok, false);

  fs.writeFileSync(file('base.json'), JSON.stringify(base));
  fs.writeFileSync(file('improved.json'), JSON.stringify(improved));
  const cliResult = JSON.parse(run(['evaluation', 'compare', '.', '--base', 'base.json', '--candidate', 'improved.json', '--mode', 'causal-ab', '--enforce', '--json']));
  assert.equal(cliResult.ok, true);
  assert.equal(cliResult.netMissReduction, 1);

  // All-pass samples with zero negative probes must fail causal-ab
  const allPass = {
    ...base,
    tasks: [
      { id: 'p1', expected: 'pass', actual: 'pass', elapsedMs: 100, tokens: 1000, manualLines: 0, manualMs: 0, fallback: false },
    ],
  };
  const noNegResult = compareRuns(allPass, { ...allPass, build: 'with-aicg' }, { mode: 'causal-ab' });
  assert.equal(noNegResult.hasNegativeProbes, false);
  assert.equal(noNegResult.ok, false);
});

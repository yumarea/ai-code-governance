import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openDeliverySessionStore } from '../src/adapters/filesystem/index.mjs';
import { runGit } from '../src/adapters/process/commands.mjs';

const cli = fileURLToPath(new URL('../bin/aicg.js', import.meta.url));
const sessionId = 'session.report';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-review-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, value) => fs.writeFileSync(path.join(root, relative), value);
  const git = (...args) => {
    const result = runGit(root, args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  write('.gitignore', 'reports/\n.ai-governance/\nreceipt.json\n');
  write('search.js', 'export const result = null;\n');
  git('add', '.');
  git('commit', '-qm', 'Baseline');
  const base = git('rev-parse', 'HEAD');
  const store = openDeliverySessionStore(root);
  const started = spawnSync(process.execPath, [cli, 'delivery', 'session', 'start', root, '--session', sessionId, '--text', 'Fix empty search', '--json'], { encoding: 'utf8' });
  assert.equal(started.status, 0, started.stderr);
  write('search.js', 'export const result = []; // <script>\n');
  write('sample.txt', 'Additional change\n');
  git('add', '.');
  git('commit', '-qm', 'Search update');
  const candidate = git('rev-parse', 'HEAD');

  function review(action, ...args) {
    return spawnSync(process.execPath, [cli, 'review', action, root, '--session', sessionId, '--json', ...args], { encoding: 'utf8' });
  }
  const captured = review('snapshot', '--base', base, '--candidate', candidate);
  assert.equal(captured.status, 0, captured.stderr);
  const snapshot = JSON.parse(captured.stdout);
  const receipt = {
    sessions: [
      { role: 'implementer', identity: 'coder', sessionId: 'coder-1', identityClass: 'ai' },
      { role: 'reviewer', identity: 'reviewer', sessionId: 'reviewer-1', identityClass: 'ai' },
    ],
    findings: [],
    report: {
      schemaVersion: 1, base, candidate, snapshotDigest: snapshot.digest, reviewerSessionId: 'reviewer-1',
      verdict: 'passed', verification: 'passed', reviewedPaths: snapshot.paths,
      hostVerification: { command: 'npm test', result: 'Search case passed', exitCode: 0 },
      scenarios: [{ title: 'Empty search', outcome: '<ScRiPt>Safe results', before: null, after: '200 []', evidence: 'Search verification passed', paths: ['search.js'] }],
    },
  };
  const record = (input = receipt) => {
    write('receipt.json', JSON.stringify(input));
    return review('evidence', '--evidence', 'receipt.json');
  };
  return { root, write, git, store, review, receipt, record };
}

test('CLI records eligible review evidence, emits escaped Git comparisons, and replays the same report', (t) => {
  const { root, review, record, git, store } = fixture(t);
  const output = record();
  assert.equal(output.status, 0, output.stderr);
  const first = JSON.parse(output.stdout).report;
  assert.equal(first.status, 'generated');
  const html = fs.readFileSync(path.join(root, first.path), 'utf8');
  assert.match(html, /Empty search/);
  assert.ok(html.includes('<p class="outcome">&lt;ScRiPt&gt;Safe results</p>'));
  assert.match(html, /diff --git a\/search.js b\/search.js/);
  assert.ok(html.includes('<span class="added">+export const result = []; // &lt;script&gt;</span>'));
  assert.match(html, /sample.txt/);
  assert.match(html, /No output recorded/);
  const sequence = store.read(sessionId).sequence;
  assert.deepEqual(JSON.parse(record().stdout).report, first);
  assert.equal(store.read(sessionId).sequence, sequence);
  git('commit', '--allow-empty', '-qm', 'Later');
  assert.deepEqual(JSON.parse(review('report').stdout), first);
  assert.equal(git('status', '--short'), '');
});

test('CLI refuses unbound, incomplete, dirty or non-clean reviews and preserves older evidence callers', (t) => {
  const { root, review, receipt, record, write, store } = fixture(t);
  assert.notEqual(review('report').status, 0);
  const wrongBase = review('snapshot', '--base', receipt.report.candidate, '--candidate', receipt.report.candidate);
  assert.match(wrongBase.stderr, /baseline does not match/);
  for (const mutate of [
    (input) => { input.report.verdict = 'failed'; },
    (input) => { input.report.verification = 'failed'; },
    (input) => { delete input.findings; },
    (input) => { delete input.report.hostVerification; },
    (input) => { input.report.hostVerification.exitCode = 1; },
    (input) => { input.report.reviewedPaths = ['search.js']; },
    (input) => { input.report.snapshotDigest = 'stale'; },
    (input) => { input.sessions[1].identity = input.sessions[0].identity; },
    (input) => {
      input.findings = [{ id: 'finding', role: 'reviewer', severity: 'minor', statement: 'Open', evidence: 'Review', proposedResolution: 'Fix', disposition: 'open', owner: 'reviewer' }];
    },
  ]) {
    const input = structuredClone(receipt);
    mutate(input);
    assert.notEqual(record(input).status, 0);
    assert.equal(store.read(sessionId).sequence, 0);
  }
  write('search.js', 'dirty\n');
  assert.notEqual(record().status, 0);
  const legacy = record({ sessions: receipt.sessions, findings: [] });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).report, undefined);
  assert.equal(fs.existsSync(path.join(root, 'reports')), false);
});

test('a report write failure leaves a durable receipt for later regeneration', (t) => {
  const { root, review, record, write, store } = fixture(t);
  write('reports', 'An output path conflict');
  const failure = record();
  assert.equal(failure.status, 1, failure.stderr);
  assert.equal(JSON.parse(failure.stdout).report.status, 'failed');
  assert.ok(store.read(sessionId).runtime.reviewReport);
  fs.unlinkSync(path.join(root, 'reports'));
  const retried = review('report');
  assert.equal(retried.status, 0, retried.stderr);
  assert.equal(JSON.parse(retried.stdout).status, 'generated');
});

test('a complete new review replaces the previous findings for this session', (t) => {
  const { receipt, record, store } = fixture(t);
  const previous = record({
    sessions: receipt.sessions,
    findings: [{ id: 'finding', role: 'reviewer', severity: 'minor', statement: 'Open', evidence: 'Review', proposedResolution: 'Fix', disposition: 'open', owner: 'reviewer' }],
  });
  assert.equal(previous.status, 0, previous.stderr);
  const next = record();
  assert.equal(next.status, 0, next.stderr);
  assert.deepEqual(store.read(sessionId).runtime.reviewFindings, []);
});

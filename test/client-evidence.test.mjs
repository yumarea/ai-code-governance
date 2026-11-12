import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { checkProject } from '../src/checker.mjs';
import { sha256 } from '../src/shared/index.mjs';
import { MANAGED_END } from '../src/constants.mjs';
import { clientCommand } from '../src/cli/commands/client.mjs';

const STORE = '.ai-governance/state/client-runtime-verifications.json';
function fixture(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-client-evidence-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['github-copilot'], stacks: ['generic-unknown'] };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const projections = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/manifest.json'))).projections;
  return { root, projections };
}
function evidenceFor(root, projection, overrides = {}, suffix = '') {
  const evidence = `evidence/probe${suffix}.json`;
  fs.mkdirSync(path.join(root, 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(root, evidence), JSON.stringify({
    schemaVersion: 1, clientId: projection.clientId, surface: projection.surfaceId,
    canonicalPath: projection.canonicalPath, projectionPath: projection.path,
    probe: { command: 'nothing-was-executed' },
    observations: [{ check: 'loads', result: 'pass', detail: 'A manually supplied assertion.' }],
    ...overrides,
  }));
  return { client: projection.clientId, projection: projection.path, evidence, yes: true, json: true };
}
function run(root, options) {
  const original = console.log;
  const output = [];
  console.log = (value) => output.push(value);
  try { clientCommand(root, 'verify', options); } finally { console.log = original; }
  return output.map((value) => JSON.parse(value));
}
function coverage(root) {
  const result = checkProject(scanProject(root));
  assert.equal(result.evidence.realClientVerified, 'unverified');
  const value = result.clientCoverage.find((entry) => entry.clientId === 'github-copilot');
  assert.equal(value.runtimeVerified, false);
  return value;
}

test('Copilot fresh managed AGENTS records a self-report without executing the submitted command', (context) => {
  const { root, projections } = fixture(context);
  const projection = projections.find((entry) => entry.canonicalPath === 'AGENTS.md');
  const options = evidenceFor(root, projection);
  const preview = run(root, { ...options, 'dry-run': true });
  assert.equal(preview[0].dryRun, true);
  assert.equal(fs.existsSync(path.join(root, STORE)), false);
  const [result] = run(root, options);
  assert.equal(result.receipt.evidenceKind, 'self-reported');
  assert.equal(result.receipt.canonicalSha256, projection.canonicalSha256);
  assert.equal(result.runtimeVerified, false);
  assert.equal(coverage(root).selfReportedCoverage.recorded, 1);
  assert.equal(coverage(root).selfReportedCoverage.status, 'partial');
  run(root, options);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, STORE))).receipts.length, 1);
  fs.appendFileSync(path.join(root, 'AGENTS.md'), '\nOwner note outside managed block.\n');
  assert.equal(coverage(root).selfReportedCoverage.recorded, 0);
  run(root, options);
  assert.equal(coverage(root).selfReportedCoverage.recorded, 1);
  const agents = path.join(root, 'AGENTS.md');
  fs.writeFileSync(agents, fs.readFileSync(agents, 'utf8').replace(MANAGED_END, `tampered\n${MANAGED_END}`));
  assert.throws(() => run(root, options), /Canonical .* changed/);
});

test('full self-report coverage retains distinct projections sharing one client surface', (context) => {
  const { root, projections } = fixture(context);
  for (const [index, projection] of projections.entries()) run(root, evidenceFor(root, projection, {}, `-${index}`));
  const receipts = JSON.parse(fs.readFileSync(path.join(root, STORE))).receipts;
  assert.equal(receipts.length, projections.length);
  assert.equal(coverage(root).selfReportedCoverage.status, 'complete');
  assert.equal(coverage(root).selfReportedCoverage.recorded, projections.length);
  const altered = { ...receipts[0], projectionPath: 'other/SKILL.md' };
  fs.writeFileSync(path.join(root, STORE), JSON.stringify({ schemaVersion: 1, receipts: [altered, ...receipts.slice(1)] }));
  assert.equal(coverage(root).selfReportedCoverage.recorded, projections.length - 1);
});

for (const [label, invalid] of [
  ['schema', { schemaVersion: 2 }], ['client', { clientId: 'other' }],
  ['surface', { surface: 'other' }], ['canonical', { canonicalPath: 'other.md' }],
  ['projection', { projectionPath: 'other.md' }], ['probe', { probe: {} }],
  ['observations absent', { observations: null }], ['observations empty', { observations: [] }],
  ['failed observation', { observations: [{ check: 'load', result: 'fail', detail: 'failed' }] }],
  ['malformed observation', { observations: [{ check: '', result: 'pass', detail: '' }] }],
]) test(`invalid ${label} evidence fails without a receipt`, (context) => {
  const { root, projections } = fixture(context);
  assert.throws(() => run(root, evidenceFor(root, projections[0], invalid)), /--evidence/);
  assert.equal(fs.existsSync(path.join(root, STORE)), false);
});

test('projection and evidence drift invalidate only their recorded observation', (context) => {
  const { root, projections } = fixture(context);
  const options = evidenceFor(root, projections[0]);
  run(root, options);
  fs.appendFileSync(path.join(root, options.evidence), '\n');
  assert.equal(coverage(root).selfReportedCoverage.recorded, 0);
  const result = checkProject(scanProject(root));
  assert.match(result.warnings.join('\n'), /changed after the receipt/);
  fs.appendFileSync(path.join(root, projections[0].path), '\nprojection drift\n');
  assert.throws(() => run(root, options), /Projection .* changed/);
});

for (const location of ['evidence', 'evidence-target', 'store', 'store-target', 'manifest', 'canonical', 'projection']) {
  test(`linked ${location} is rejected without writing outside the repository`, (context) => {
    const { root, projections } = fixture(context);
    const options = evidenceFor(root, projections[0]);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-client-outside-'));
    context.after(() => fs.rmSync(outside, { recursive: true, force: true }));
    let relative = location === 'evidence' ? 'evidence' : location === 'evidence-target' ? options.evidence
      : location === 'store' ? '.ai-governance/state' : location === 'store-target' ? STORE
        : location === 'manifest' ? '.ai-governance/manifest.json'
          : location === 'canonical' ? projections[0].canonicalPath : projections[0].path;
    const original = path.join(root, relative);
    const target = path.join(outside, 'target');
    fs.mkdirSync(path.dirname(original), { recursive: true });
    if (fs.existsSync(original)) fs.renameSync(original, target);
    else if (location === 'store') fs.mkdirSync(target);
    else fs.writeFileSync(target, '{"schemaVersion":1,"receipts":[]}');
    fs.symlinkSync(target, original);
    const before = fs.statSync(target).isFile() ? fs.readFileSync(target, 'utf8') : fs.readdirSync(target);
    assert.throws(() => run(root, options), /link/);
    const after = fs.statSync(target).isFile() ? fs.readFileSync(target, 'utf8') : fs.readdirSync(target);
    assert.deepEqual(after, before);
  });
}

test('an atomic persistence failure preserves old receipts, releases lock and prints no success', (context) => {
  const { root, projections } = fixture(context);
  const options = evidenceFor(root, projections[0]);
  run(root, options);
  const before = fs.readFileSync(path.join(root, STORE), 'utf8');
  const original = fs.renameSync;
  const log = console.log;
  const output = [];
  fs.renameSync = () => { throw Object.assign(new Error('rename denied'), { code: 'EPERM' }); };
  console.log = (value) => output.push(value);
  try { assert.throws(() => clientCommand(root, 'verify', options), /rename denied/); }
  finally { fs.renameSync = original; console.log = log; }
  assert.deepEqual(output, []);
  assert.equal(fs.readFileSync(path.join(root, STORE), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(root, `${STORE}.lock`)), false);
  assert.equal(fs.readdirSync(path.dirname(path.join(root, STORE))).some((file) => file.endsWith('.tmp')), false);
});

test('concurrent receipt writers either serialize or fail explicitly; retries preserve every identity', { timeout: 15000 }, async (context) => {
  const { root, projections } = fixture(context);
  const options = projections.slice(0, 4).map((entry, index) => evidenceFor(root, entry, {}, `-${index}`));
  const moduleUrl = pathToFileURL(path.resolve('src/cli/commands/client.mjs')).href;
  const gate = path.join(root, 'start-writers');
  const children = options.map((option) => {
    const code = `import fs from 'node:fs'; import { clientCommand } from ${JSON.stringify(moduleUrl)};
      fs.writeSync(1, 'READY\\n');
      while (!fs.existsSync(${JSON.stringify(gate)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      try { clientCommand(${JSON.stringify(root)}, 'verify', ${JSON.stringify(option)}); } catch (error) { console.error(error.message); process.exitCode = 1; }`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code]);
    let stdout = '', stderr = '';
    context.after(() => child.kill());
    const ready = new Promise((resolve, reject) => {
      child.stdout.on('data', (chunk) => { stdout += chunk; if (stdout.includes('READY')) resolve(); });
      child.on('error', reject);
      child.on('close', (status) => { if (!stdout.includes('READY')) reject(new Error(`Writer exited before ready (${status}): ${stderr}`)); });
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', (status) => resolve({ status, stderr })); });
    return { ready, done };
  });
  await Promise.all(children.map((child) => child.ready));
  fs.writeFileSync(gate, 'start');
  const results = await Promise.all(children.map((child) => child.done));
  for (const result of results) if (result.status !== 0) assert.match(result.stderr, /locked by another writer/);
  const initial = JSON.parse(fs.readFileSync(path.join(root, STORE))).receipts;
  assert.equal(initial.length, results.filter((entry) => entry.status === 0).length);
  for (const option of options) run(root, option);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, STORE))).receipts.length, options.length);
});


test('evidence hashes preserve malformed UTF-8 byte differences even when decoded JSON is identical', (context) => {
  const { root, projections } = fixture(context);
  const options = evidenceFor(root, projections[0], {
    observations: [{ check: 'loads', result: 'pass', detail: 'BYTE_MARKER' }],
  });
  const evidencePath = path.join(root, options.evidence);
  const source = fs.readFileSync(evidencePath);
  const index = source.indexOf('BYTE_MARKER');
  assert.ok(index >= 0);
  const original = Buffer.concat([source.subarray(0, index), Buffer.from([0x80]), source.subarray(index + 'BYTE_MARKER'.length)]);
  const changed = Buffer.from(original);
  changed[index] = 0x81;
  assert.equal(original.toString('utf8'), changed.toString('utf8'));
  assert.notEqual(sha256(original), sha256(changed));
  fs.writeFileSync(evidencePath, original);
  const [recorded] = run(root, options);
  assert.equal(recorded.receipt.evidenceSha256, sha256(original));
  assert.equal(coverage(root).selfReportedCoverage.recorded, 1);
  fs.writeFileSync(evidencePath, changed);
  assert.equal(coverage(root).selfReportedCoverage.recorded, 0);
  assert.match(checkProject(scanProject(root)).warnings.join('\n'), /changed after the receipt/);
});

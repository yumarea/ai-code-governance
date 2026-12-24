import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig, validateConfig } from '../src/generator.mjs';
import { requiresAdvancedObservation } from '../src/kernel/index.mjs';
import { governanceContextHash } from '../src/modules/governance/skill-governance.mjs';
import { runEngineeringPublicationGate } from '../src/release-acceptance.mjs';
import { resolveTaskExecutionMode } from '../src/modules/skills/index.mjs';
import { scanProject } from '../src/scanner.mjs';
import { sha256, stableJson } from '../src/shared/index.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/aicg.js');
const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');

function tempRepo(t, prefix = 'aicg-route-b-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return root;
}

function writeFile(root, relative, content) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function initGitBaseline(root) {
  for (const args of [
    ['init'],
    ['config', 'user.email', 'test@example.test'],
    ['config', 'user.name', 'Test'],
    ['add', '.'],
    ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'baseline'],
  ]) {
    const res = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
  }
}

function runCli(root, args, envOverrides = {}) {
  const env = { ...process.env };
  delete env.AICG_ADVANCED_MODULE;
  delete env.AICG_VERIFICATION_POLICY_SHA256;
  delete env.AICG_RECEIPT_SHA256;
  delete env.AICG_ACCEPTANCE_SHA256;
  delete env.AICG_EVALUATION_SHA256;
  Object.assign(env, envOverrides);
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
}

test('Basic source tree physically excludes private Advanced implementations and declares zero runtime dependencies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'ai-code-governance');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(Boolean(pkg.dependencies && Object.keys(pkg.dependencies).length), false);
  assert.equal(Boolean(pkg.optionalDependencies && Object.keys(pkg.optionalDependencies).length), false);
  assert.equal(Boolean(pkg.peerDependencies && Object.keys(pkg.peerDependencies).length), false);

  const forbidden = [
    ['src/cli/commands', 'field-checks.mjs'],
    ['src/cli/commands', 'verify-cases.mjs'],
    ['src/modules/agent-team', 'coordinate.mjs'],
    ['src/modules/architecture', 'delta.mjs'],
    ['src/modules/evaluation', 'development.mjs'],
    ['src/modules/evaluation', 'measure.mjs'],
    ['src/modules/repository', 'development-locator.mjs'],
    ['src/modules/testing', 'counterexamples.mjs'],
    ['src/modules/testing', 'decision.mjs'],
    ['src/modules/testing', 'observation-inputs.mjs'],
    ['src/modules/testing', 'observation-report.mjs'],
    ['src/modules/testing', 'observations.mjs'],
    ['src/modules/testing', 'observed-acceptance.mjs'],
    ['src/modules/testing', 'reconcile.mjs'],
    ['src/modules/testing', 'reproduce.mjs'],
    ['docs/internal/reference', 'field-evaluations.md'],
    ['docs/internal/reference', 'observed-verification.md'],
    ['test/helpers', 'observed-fixture.mjs'],
    ['test', 'development-context.test.mjs'],
    ['test', 'development-locator.test.mjs'],
    ['test', 'development-workflow.test.mjs'],
    ['test', 'observation-report.test.mjs'],
    ['test', 'observed-acceptance.test.mjs'],
    ['test', 'observed-completion.test.mjs'],
    ['test', 'observed-verification.test.mjs'],
    ['test', 'verification-reconcile.test.mjs'],
    ['test', 'workflow-architecture.test.mjs'],
    ['test', 'workflow-coordinate.test.mjs'],
    ['test', 'workflow-measure.test.mjs'],
    ['test', 'workflow-replay.test.mjs'],
  ].map(([dir, name]) => `${dir}/${name}`);
  assert.equal(forbidden.length, 30);
  for (const relative of forbidden) {
    assert.equal(fs.existsSync(path.join(PACKAGE_ROOT, relative)), false, `private file leaked in Basic: ${relative}`);
  }
});

test('new single repositories default to edition "basic", while legacy configs without edition preserve governanceContextHash', (t) => {
  const root = tempRepo(t, 'aicg-edition-hash-');
  writeFile(root, 'package.json', JSON.stringify({ name: 'demo', version: '1.0.0', type: 'module' }));
  writeFile(root, 'src/index.mjs', 'export const ok = true;\n');
  const scan = scanProject(root, { probeEnvironment: false });
  const fresh = defaultConfig(scan);
  assert.equal(fresh.edition, 'basic');

  const legacyWithoutEdition = { ...fresh };
  delete legacyWithoutEdition.edition;
  const validatedLegacy = validateConfig(legacyWithoutEdition);
  assert.equal(Object.hasOwn(validatedLegacy, 'edition'), false);

  const legacyHashBefore = governanceContextHash(validatedLegacy, scan);
  const explicitBasicHash = governanceContextHash(validateConfig({ ...legacyWithoutEdition, edition: 'basic' }), scan);
  assert.equal(governanceContextHash(validateConfig(legacyWithoutEdition), scan), legacyHashBefore);
  assert.notEqual(legacyHashBefore, explicitBasicHash);
});

test('Basic edition blocks all 10 @aicg/advanced actions and built-in public advanced commands with structured JSON error envelopes', (t) => {
  const root = tempRepo(t, 'aicg-basic-gate-');
  writeFile(root, 'package.json', JSON.stringify({ name: 'basic-app', version: '1.0.0', type: 'module' }));
  writeFile(root, 'src/index.mjs', 'export function greet() { return "hi"; }\n');
  writeFile(root, 'answers.json', stableJson({
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' },
  }));
  const initRes = runCli(root, ['init', '.', '--clients', 'codex', '--yes', '--no-assist', '--config', 'answers.json']);
  assert.equal(initRes.status, 0, initRes.stderr);

  const storedConfig = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/config.json'), 'utf8'));
  assert.equal(storedConfig.edition, 'basic');

  const providerCommands = [
    ['delivery.test-case.verify', ['delivery', 'test-case', 'verify', '.', '--enforce', '--json']],
    ['delivery.test-case.replay', ['delivery', 'test-case', 'replay', '.', '--work-unit', 'u.json', '--receipt', 'r.json', '--json']],
    ['evaluation.reproduce', ['evaluation', 'reproduce', '.', '--evidence', 'e.json', '--json']],
    ['evaluation.counterexamples', ['evaluation', 'counterexamples', '.', '--evidence', 'e.json', '--json']],
    ['evaluation.architecture-delta', ['evaluation', 'architecture-delta', '.', '--evidence', 'e.json', '--json']],
    ['evaluation.coordinate', ['evaluation', 'coordinate', '.', '--evidence', 'e.json', '--json']],
    ['evaluation.measure', ['evaluation', 'measure', '.', '--evidence', 'e.json', '--json']],
    ['evaluation.locate', ['evaluation', 'locate', '.', '--evidence', 'e.json', '--json']],
    ['evaluation.develop', ['evaluation', 'develop', '.', '--evidence', 'e.json', '--json']],
    ['evaluation.calibration', ['evaluation', 'calibration', '.', '--evidence', 'e.json', '--json']],
  ];

  for (const [expectedCap, args] of providerCommands) {
    const res = runCli(root, args);
    assert.equal(res.status, 1, `${expectedCap}: expected exitCode 1, got ${res.status}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.ok, false);
    assert.equal(payload.status, 'blocked');
    assert.equal(payload.code, 'ADVANCED_EDITION_REQUIRED');
    assert.equal(payload.capability, expectedCap);
    assert.equal(typeof payload.nextAction?.id, 'string');
  }

  for (const [expectedCap, args] of [
    ['telemetry.ledger', ['telemetry', 'status', '.', '--json']],
    ['delivery.sessions', ['delivery', 'inspect', '.', '--session', 's1', '--json']],
  ]) {
    const res = runCli(root, args);
    assert.equal(res.status, 1, `${expectedCap}: expected exitCode 1`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.code, 'ADVANCED_EDITION_REQUIRED');
    assert.equal(payload.capability, expectedCap);
  }

  const badUsage = runCli(root, ['evaluation', 'locate', '.', '--unknown-flag', '--json']);
  assert.equal(badUsage.status, 2);
  const usagePayload = JSON.parse(badUsage.stdout);
  assert.equal(usagePayload.code, 'AICG_USAGE');
});

test('contract validation distinguishes ADVANCED_CONTRACT_MISMATCH and ADVANCED_LOAD_FAILED, and observed projects fail closed without provider', (t) => {
  const root = tempRepo(t, 'aicg-fail-closed-');
  writeFile(root, '.gitignore', '/reports/\n');
  writeFile(root, 'package.json', JSON.stringify({ name: 'obs-app', version: '1.0.0', type: 'module' }));
  writeFile(root, 'src/index.mjs', 'export const value = 1;\n');
  writeFile(root, 'answers.json', stableJson({
    edition: 'advanced',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' },
  }));
  const initRes = runCli(root, ['init', '.', '--clients', 'codex', '--yes', '--no-assist', '--config', 'answers.json']);
  assert.equal(initRes.status, 0, initRes.stderr);

  // Relative path in AICG_ADVANCED_MODULE -> ADVANCED_LOAD_FAILED
  const relRes = runCli(root, ['evaluation', 'locate', '.', '--evidence', 'e.json', '--json'], {
    AICG_ADVANCED_MODULE: './relative-provider.mjs',
  });
  assert.equal(relRes.status, 1);
  assert.equal(JSON.parse(relRes.stdout).code, 'ADVANCED_LOAD_FAILED');

  // Incompatible contractVersion -> ADVANCED_CONTRACT_MISMATCH
  const badProvider = path.join(root, 'reports', 'bad-provider.mjs');
  writeFile(root, 'reports/bad-provider.mjs', 'export function registerAdvancedCapabilities() { return { packageName: "@aicg/advanced", version: "0.12.2", contractVersion: 99, kernelRange: ">=0.12.2 <0.13.0", capabilities: [] }; }\n');
  const mismatchRes = runCli(root, ['evaluation', 'locate', '.', '--evidence', 'e.json', '--json'], {
    AICG_ADVANCED_MODULE: badProvider,
  });
  assert.equal(mismatchRes.status, 1);
  assert.equal(JSON.parse(mismatchRes.stdout).code, 'ADVANCED_CONTRACT_MISMATCH');

  // Fail-closed completion & release-check when surface-verification v2 is present without @aicg/advanced
  writeFile(root, 'docs/ai/evidence/surface-verification.json', stableJson({
    schemaVersion: 2,
    stories: [],
    observations: [{ storyId: 's1' }],
  }));
  initGitBaseline(root);

  const completeRes = runCli(root, ['delivery', 'complete', '.', '--enforce', '--json'], {
    AICG_ADVANCED_MODULE: badProvider,
  });
  assert.equal(completeRes.status, 1);
  const completeReport = JSON.parse(completeRes.stdout);
  assert.equal(completeReport.ok, false);
  assert.equal(completeReport.observation.status, 'BLOCKED');

  const releaseRes = runCli(root, ['delivery', 'release-check', '.', '--type', 'bugfix', '--enforce', '--json'], {
    AICG_ADVANCED_MODULE: badProvider,
  });
  assert.equal(releaseRes.status, 1);
  const releaseReport = JSON.parse(releaseRes.stdout);
  assert.equal(releaseReport.ok, false);
  assert.equal(releaseReport.observedAcceptance.status, 'BLOCKED');

  // Remove surface-verification v2 and verify each pin alone (including AICG_ACCEPTANCE_SHA256)
  // triggers fail-closed across complete, release-check, request (complete & release-check), and publication gate,
  // in BOTH basic edition and missing-provider advanced edition.
  fs.rmSync(path.join(root, 'docs/ai/evidence/surface-verification.json'), { force: true });
  writeFile(root, 'chat-release.json', stableJson({ releaseAcceptance: { changeType: 'bugfix' } }));
  writeFile(root, 'chat-complete.json', stableJson({}));

  for (const pinKey of ['AICG_VERIFICATION_POLICY_SHA256', 'AICG_RECEIPT_SHA256', 'AICG_ACCEPTANCE_SHA256']) {
    assert.equal(requiresAdvancedObservation(root, null, { [pinKey]: 'a'.repeat(64) }), true, `${pinKey} detector`);
  }
  assert.equal(requiresAdvancedObservation(root, null, {}), false);

  for (const editionMode of ['basic', 'advanced']) {
    const cfgPath = path.join(root, '.ai-governance/config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.edition = editionMode;
    fs.writeFileSync(cfgPath, stableJson(cfg));
    initGitBaseline(root);

    for (const pinKey of ['AICG_VERIFICATION_POLICY_SHA256', 'AICG_RECEIPT_SHA256', 'AICG_ACCEPTANCE_SHA256']) {
      const envPin = { [pinKey]: 'a'.repeat(64), ...(editionMode === 'advanced' ? { AICG_ADVANCED_MODULE: badProvider } : {}) };

      const cRes = runCli(root, ['delivery', 'complete', '.', '--json'], envPin);
      assert.equal(cRes.status, 1, `complete ${editionMode} ${pinKey}`);
      const cJson = JSON.parse(cRes.stdout);
      assert.equal(cJson.ok, false);
      assert.equal(cJson.observation.status, 'BLOCKED');

      const rRes = runCli(root, ['delivery', 'release-check', '.', '--type', 'bugfix', '--enforce', '--json'], envPin);
      assert.equal(rRes.status, 1, `release-check ${editionMode} ${pinKey}`);
      assert.equal(JSON.parse(rRes.stdout).ok, false);

      const reqComplete = runCli(root, ['request', '.', '--text', '运行完成门禁', '--config', 'chat-complete.json', '--json'], envPin);
      assert.equal(reqComplete.status, 1, `request complete ${editionMode} ${pinKey}`);
      assert.equal(JSON.parse(reqComplete.stdout).result.observation.status, 'BLOCKED');

      const reqRelease = runCli(root, ['request', '.', '--text', '检查发布验收', '--config', 'chat-release.json', '--json'], envPin);
      assert.equal(reqRelease.status, 1, `request release-check ${editionMode} ${pinKey}`);
      assert.equal(JSON.parse(reqRelease.stdout).result.observedAcceptance.status, 'BLOCKED');

      const prevVal = process.env[pinKey];
      process.env[pinKey] = 'a'.repeat(64);
      try {
        const pubGate = runEngineeringPublicationGate(root);
        assert.equal(pubGate.ok, false, `publication gate ${editionMode} ${pinKey}`);
      } finally {
        if (prevVal === undefined) delete process.env[pinKey];
        else process.env[pinKey] = prevVal;
      }
    }
  }
});

test('executionMode decouples solo/team/auto from L0-L3 and suppresses task-team on negated queries', (t) => {
  assert.equal(resolveTaskExecutionMode({ text: '不要组队，只解释 team 命令', level: 'L0' }).mode, 'solo');
  assert.equal(resolveTaskExecutionMode({ text: 'Refactor payment service without team, run solo', level: 'L2' }).mode, 'solo');
  assert.equal(resolveTaskExecutionMode({ text: '组队：跨模块重构并做独立子代理复核', level: 'L2' }).mode, 'team');
  assert.equal(resolveTaskExecutionMode({ text: 'Refactor across modules', level: 'L3' }).mode, 'auto');
  assert.equal(resolveTaskExecutionMode({ text: 'Fix typo in README', level: 'L1' }).mode, 'solo');

  const root = tempRepo(t, 'aicg-route-exec-');
  writeFile(root, 'package.json', JSON.stringify({ name: 'route-app', version: '1.0.0', type: 'module' }));
  writeFile(root, 'src/service.mjs', 'export function pay() { return true; }\n');
  writeFile(root, 'answers.json', stableJson({
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' },
  }));
  assert.equal(runCli(root, ['init', '.', '--clients', 'codex', '--yes', '--no-assist', '--config', 'answers.json']).status, 0);

  function buildAssessment(requestText, overrides) {
    return {
      schemaVersion: 1,
      request: { text: requestText, digest: sha256(requestText) },
      intent: overrides.intent,
      mutation: overrides.mutation,
      scope: overrides.scope,
      risk: overrides.risk,
      clarity: 'clear',
      riskDomains: [],
      roleCategories: [],
      uiImpact: 'no',
      architectureImpact: 'no',
      evidence: [
        { field: 'intent', quote: requestText, rationale: 'explicit user request' },
        { field: 'mutation', quote: requestText, rationale: 'assessed mutation impact' },
        { field: 'scope', quote: requestText, rationale: 'assessed scope' },
        { field: 'risk', quote: requestText, rationale: 'assessed risk' },
        { field: 'clarity', quote: requestText, rationale: 'clear instruction' },
        { field: 'uiImpact', quote: requestText, rationale: 'no UI changes' },
        { field: 'architectureImpact', quote: requestText, rationale: 'no architecture change' },
      ],
      uncertainties: [],
    };
  }

  const l0Text = '不要组队，只解释 team 命令';
  writeFile(root, 'assess-l0.json', stableJson(buildAssessment(l0Text, {
    intent: 'read-only',
    mutation: 'none',
    scope: 'single-file',
    risk: 'low',
  })));
  const l0Route = runCli(root, ['route', '.', '--text', l0Text, '--assessment', 'assess-l0.json', '--json']);
  assert.equal(l0Route.status, 0, l0Route.stderr);
  const l0Payload = JSON.parse(l0Route.stdout);
  assert.equal(l0Payload.route.level, 'L0');
  assert.equal(l0Payload.executionMode, 'solo');
  assert.equal(l0Payload.localSkills.recommended.some((skill) => skill.id === 'task-team'), false);

  const l2SoloText = '单人执行，不要组队：修改支付校验逻辑并补齐测试';
  writeFile(root, 'assess-l2.json', stableJson(buildAssessment(l2SoloText, {
    intent: 'write',
    mutation: 'product-behavior',
    scope: 'multi-module',
    risk: 'business',
  })));
  const l2Route = runCli(root, ['route', '.', '--text', l2SoloText, '--assessment', 'assess-l2.json', '--paths', 'src/service.mjs', '--json']);
  assert.equal(l2Route.status, 0, l2Route.stderr);
  const l2Payload = JSON.parse(l2Route.stdout);
  assert.equal(l2Payload.route.level, 'L2');
  assert.equal(l2Payload.executionMode, 'solo');
  assert.equal(l2Payload.localSkills.recommended.some((skill) => skill.id === 'task-team'), false);
});

test('doctor --json reports contextHealth within 3600 B / 900 tokens across editions and all 6 preset combinations comply', (t) => {
  const root = tempRepo(t, 'aicg-doctor-health-');
  writeFile(root, 'package.json', JSON.stringify({ name: 'health-app', version: '1.0.0', type: 'module' }));
  writeFile(root, 'src/index.mjs', 'export const x = 1;\n');
  writeFile(root, 'answers.json', stableJson({
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' },
  }));
  assert.equal(runCli(root, ['init', '.', '--clients', 'codex', '--yes', '--no-assist', '--config', 'answers.json']).status, 0);

  const docRes = runCli(root, ['doctor', '.', '--json']);
  assert.equal(docRes.status, 0, docRes.stderr);
  const report = JSON.parse(docRes.stdout);
  assert.equal(report.contextHealth.status, 'healthy');
  assert.ok(report.contextHealth.startup.bytes > 0 && report.contextHealth.startup.bytes <= 3600);
  assert.equal(report.contextHealth.startup.budgetBytes, 3600);
  assert.ok(report.contextHealth.startup.estimatedTokens <= 900);
  assert.equal(report.contextHealth.startup.budgetEstimatedTokens, 900);
  assert.equal(report.advancedEdition.effectiveEdition, 'basic');
  assert.equal(report.advancedEdition.providerStatus, 'disabled-in-basic');

  const baselineRoot = tempRepo(t, 'aicg-preset-closure-');
  const scan = scanProject(baselineRoot, { probeEnvironment: false });
  for (const edition of ['basic', 'advanced']) {
    for (const governanceDepth of ['minimal', 'standard', 'complete']) {
      for (const invocationMode of ['global', 'project-local']) {
        const artifacts = buildArtifacts({
          ...defaultConfig(scan),
          edition,
          clients: ['codex'],
          governanceDepth,
          invocationMode,
        }, scan);
        const agents = artifacts.find((entry) => entry.path === 'AGENTS.md')?.content ?? '';
        const cmap = artifacts.find((entry) => entry.path === 'docs/ai/context-map.yaml')?.content ?? '';
        const always = artifacts.find((entry) => entry.path.endsWith('00_always.mdc'))?.content ?? '';
        const basePart = cmap.slice(0, cmap.indexOf('profiles:'));
        const ordLines = cmap.split(/\r?\n/);
        const start = ordLines.findIndex((line) => line === '  ordinary:');
        let end = ordLines.length;
        for (let i = start + 1; i < ordLines.length; i += 1) {
          if (/^(?:  [A-Za-z0-9_-]+:|[A-Za-z0-9_-]+:)\s*$/.test(ordLines[i])) { end = i; break; }
        }
        const selectedMap = `${basePart}profiles:\n${ordLines.slice(start, end).join('\n')}\n`;
        const joined = [agents, selectedMap, always].join('\n');
        const bytes = Buffer.byteLength(joined, 'utf8');
        const tokens = Math.ceil(joined.length / 4);
        assert.ok(bytes <= 3600, `${edition}/${governanceDepth}/${invocationMode} exceeded 3600 B: ${bytes}`);
        assert.ok(tokens <= 900, `${edition}/${governanceDepth}/${invocationMode} exceeded 900 tokens: ${tokens}`);
      }
    }
  }
});

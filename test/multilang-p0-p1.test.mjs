import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { checkProject } from '../src/checker.mjs';
import { addReadOnlyGuidance } from '../src/cli/read-only-guidance.mjs';
import { buildAgentArtifacts } from '../src/modules/governance/agents.mjs';
import { buildTechnicalStandardArtifacts } from '../src/technical-standards.mjs';
import { standardsForPack } from '../src/modules/governance/templates.mjs';
import { resolvePacks } from '../src/catalogs/index.mjs';

const CLI = path.resolve('bin/aicg.js');

function createFixture(context, name, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `aicg-multilang-${name}-`));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}

function runCli(args, env = process.env) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env });
}

test('Rust Cargo.toml and Cargo.lock yield brownfield detection, platform-rust pack, cargo test trust, and Rust standards', (context) => {
  const root = createFixture(context, 'rust-cli', {
    'Cargo.toml': [
      '[package]',
      'name = "sample-rust-cli"',
      'version = "0.1.0"',
      'edition = "2021"',
      '',
      '[dependencies]',
      'clap = { version = "4.5.0", features = ["derive"] }',
      'serde = "1.0.210"',
      '',
      '[dev-dependencies]',
      'assert_cmd = "2.0"',
      '',
    ].join('\n'),
    'Cargo.lock': [
      '[[package]]',
      'name = "serde"',
      'version = "1.0.215"',
      '',
      '[[package]]',
      'name = "clap"',
      'version = "4.5.20"',
      '',
    ].join('\n'),
    'src/main.rs': 'fn main() { println!("ok"); }\n',
  });

  const scan = scanProject(root, { probeEnvironment: false });
  assert.equal(scan.projectMode, 'brownfield');
  assert.deepEqual(scan.stacks.map((stack) => stack.id), ['platform-rust']);
  const serdeFact = scan.dependencyFacts.find((fact) => fact.ecosystem === 'cargo' && fact.name === 'serde');
  assert.equal(serdeFact?.declaredVersion, '1.0.210');
  assert.equal(serdeFact?.resolvedVersion, '1.0.215');

  const cargoCommand = scan.commands.find((candidate) => candidate.command === 'cargo test');
  assert.equal(cargoCommand?.verification?.trust?.level, 'structurally-trusted');

  const guidance = addReadOnlyGuidance('doctor', { ok: true }, scan);
  assert.ok(guidance.actionGuide.allowedVerificationCommands.includes('cargo test'));

  const config = {
    ...defaultConfig(scan),
    clients: ['antigravity'],
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  const roleNames = buildAgentArtifacts(config, scan).artifacts.map((a) => path.basename(a.path, '.md'));
  assert.ok(roleNames.includes('backend'));
  assert.equal(roleNames.includes('designer'), false);
  assert.equal(roleNames.includes('frontend'), false);

  const built = buildTechnicalStandardArtifacts(config, scan);
  const rustSkill = built.artifacts.find((artifact) => artifact.path === 'docs/ai/skills/standards/rust-error-and-ownership-boundaries/SKILL.md');
  assert.ok(rustSkill, 'expected rust-error-and-ownership-boundaries SKILL.md');
  assert.match(rustSkill.content, /```rust\n/);

  const proportionate = built.artifacts.find((artifact) => artifact.path === 'docs/ai/skills/standards/proportionate-design/SKILL.md');
  assert.match(proportionate.content, /```rust\n/);
});

test('Python CLI and Go stdlib detect language baseline packs without leaking backend-node into React-only repos', (context) => {
  const pyRoot = createFixture(context, 'py-cli', {
    'pyproject.toml': '[project]\nname = "cli-tool"\ndependencies = ["click>=8.1"]\n[project.optional-dependencies]\ntest = ["pytest>=8.0"]\n',
    'src/cli_tool/main.py': 'def run():\n    return 0\n',
  });
  const pyScan = scanProject(pyRoot, { probeEnvironment: false });
  assert.deepEqual(pyScan.stacks.map((stack) => stack.id), ['backend-python']);
  assert.deepEqual(addReadOnlyGuidance('doctor', { ok: true }, pyScan).actionGuide.allowedVerificationCommands, ['pytest']);
  const pyBuilt = buildTechnicalStandardArtifacts({ ...defaultConfig(pyScan), clients: ['antigravity'] }, pyScan);
  assert.match(pyBuilt.artifacts.find((a) => a.path === 'docs/ai/skills/standards/module-boundaries/SKILL.md').content, /```python\n/);

  const goRoot = createFixture(context, 'go-stdlib', {
    'go.mod': 'module example.com/stdlibsvc\n\ngo 1.23\n',
    'cmd/server/main.go': 'package main\nfunc main() {}\n',
  });
  const goScan = scanProject(goRoot, { probeEnvironment: false });
  assert.deepEqual(goScan.stacks.map((stack) => stack.id), ['backend-go']);
  assert.deepEqual(addReadOnlyGuidance('doctor', { ok: true }, goScan).actionGuide.allowedVerificationCommands, ['go test ./...']);
  const goBuilt = buildTechnicalStandardArtifacts({ ...defaultConfig(goScan), clients: ['antigravity'] }, goScan);
  assert.match(goBuilt.artifacts.find((a) => a.path === 'docs/ai/skills/standards/component-reuse/SKILL.md').content, /```go\n/);

  const reactTsRoot = createFixture(context, 'react-ts', {
    'package.json': JSON.stringify({ name: 'ui', dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' } }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }),
    'src/App.tsx': 'export function App() { return null; }\n',
  });
  const reactScan = scanProject(reactTsRoot, { probeEnvironment: false });
  assert.deepEqual(reactScan.stacks.map((stack) => stack.id), ['frontend-react']);
});

test('ownedByPacks routes the 5 new bilingual standards cleanly and gives React a TSX component-purity example', (context) => {
  const polyRoot = createFixture(context, 'polyglot-standards', {
    'package.json': JSON.stringify({
      name: 'web',
      dependencies: { react: '^19.0.0', next: '^15.0.0', express: '^5.0.0' },
    }),
    'pyproject.toml': '[project]\nname = "api"\ndependencies = ["fastapi>=0.115", "pydantic>=2.9"]\n',
    'go.mod': 'module example.com/svc\nrequire github.com/gin-gonic/gin v1.10.0\n',
    'Cargo.toml': '[package]\nname = "worker"\nversion = "0.1.0"\n[dependencies]\nserde = "1.0"\n',
    'pom.xml': '<project><modelVersion>4.0.0</modelVersion><dependencies><dependency><groupId>org.mybatis.spring.boot</groupId><artifactId>mybatis-spring-boot-starter</artifactId><version>3.0.4</version></dependency></dependencies></project>',
  });

  const scan = scanProject(polyRoot, { probeEnvironment: false });
  const config = { ...defaultConfig(scan), clients: ['antigravity'], artifactLanguage: 'zh-CN' };
  const built = buildTechnicalStandardArtifacts(config, scan);

  for (const id of [
    'express-http-boundaries',
    'nextjs-app-router-boundaries',
    'python-fastapi-contracts',
    'go-http-service-boundaries',
    'rust-error-and-ownership-boundaries',
    'spring-service-transactions',
  ]) {
    const skill = built.artifacts.find((artifact) => artifact.path === `docs/ai/skills/standards/${id}/SKILL.md`);
    assert.ok(skill, `expected ${id} SKILL.md`);
    const invariants = skill.content.split('## Required invariants')[1]?.split('## Decision flow')[0] ?? '';
    for (const line of invariants.split('\n').filter((item) => item.startsWith('- '))) {
      assert.match(line, /[\u3400-\u9fff]/u, `${id}: expected Chinese invariant line: ${line}`);
    }
  }

  const reactPurity = built.artifacts.find((artifact) => artifact.path === 'docs/ai/skills/standards/react-component-purity/SKILL.md');
  assert.match(reactPurity.content, /```tsx\n/);
  assert.doesNotMatch(reactPurity.content, /function handle\(request\)/);

  const selectedEntries = built.selection.selected;
  const packMap = new Map(resolvePacks(['frontend-react', 'backend-node', 'backend-python', 'backend-go', 'platform-rust', 'backend-java']).map((pack) => [
    pack.id,
    standardsForPack(pack, selectedEntries).map((entry) => entry.standard.id),
  ]));
  assert.ok(packMap.get('frontend-react').includes('nextjs-app-router-boundaries'));
  assert.equal(packMap.get('frontend-react').includes('express-http-boundaries'), false);
  assert.ok(packMap.get('backend-node').includes('express-http-boundaries'));
  assert.ok(packMap.get('backend-python').includes('python-fastapi-contracts'));
  assert.ok(packMap.get('backend-go').includes('go-http-service-boundaries'));
  assert.ok(packMap.get('platform-rust').includes('rust-error-and-ownership-boundaries'));
  assert.ok(packMap.get('backend-java').includes('spring-service-transactions'));
});

test('per-condition-group context budget suppresses false warning on healthy repos while still alerting if one group exceeds profile_max_tokens', (context) => {
  const root = createFixture(context, 'context-groups', {
    'pyproject.toml': '[project]\nname = "svc"\ndependencies = ["fastapi>=0.115"]\n',
    'src/svc/app.py': 'def app():\n    return True\n',
  });
  const scan = scanProject(root, { probeEnvironment: false });
  const config = { ...defaultConfig(scan), clients: ['antigravity'] };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  const healthy = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.equal(healthy.ok, true, healthy.errors.join('\n'));
  assert.ok(healthy.telemetry.context.conditional.effectiveSingleConditionTokens <= 7000);
  assert.equal(healthy.warnings.some((warning) => warning.startsWith('context budget:')), false, healthy.warnings.join('\n'));

  const contextMapPath = path.join(root, 'docs/ai/context-map.yaml');
  const bloated = fs.readFileSync(contextMapPath, 'utf8')
    .replace('profile_max_tokens: 7000', 'profile_max_tokens: 3500');
  fs.writeFileSync(contextMapPath, bloated);
  const narrowed = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.ok(narrowed.warnings.some((warning) => warning.includes('conditional group') && warning.includes('above context_budget.profile_max_tokens 3500')));
});

test('config init infers antigravity when .agents/rules exists and doctor reports detected-desktop when only detect_paths match', (context) => {
  const repo = createFixture(context, 'antigravity-config-init', {
    '.agents/rules/project-style.md': '# Style\nKeep functions small.\n',
    'package.json': JSON.stringify({ name: 'sample-agy', scripts: { test: 'node --test' } }),
    'src/index.js': 'export const ok = true;\n',
  });
  const initRes = runCli(['config', 'init', repo, '--yes', '--json']);
  assert.equal(initRes.status, 0, initRes.stderr);
  const template = JSON.parse(fs.readFileSync(path.join(repo, 'aicg.config.json'), 'utf8'));
  assert.deepEqual(template.clients, ['antigravity']);
  assert.equal(template.clientSupport.source, 'inferred-repository');

  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-fake-home-'));
  context.after(() => fs.rmSync(fakeHome, { recursive: true, force: true }));
  fs.mkdirSync(path.join(fakeHome, '.gemini', 'antigravity'), { recursive: true });
  const emptyPathDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-empty-bin-'));
  context.after(() => fs.rmSync(emptyPathDir, { recursive: true, force: true }));

  const doctorRes = spawnSync(process.execPath, [CLI, 'doctor', repo, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, PATH: emptyPathDir },
  });
  assert.equal(doctorRes.status, 0, doctorRes.stderr);
  const doctorPayload = JSON.parse(doctorRes.stdout);
  const agy = doctorPayload.agents.find((entry) => entry.id === 'antigravity');
  assert.equal(agy?.availability, 'detected-desktop');
  assert.equal(agy?.command, null);
});

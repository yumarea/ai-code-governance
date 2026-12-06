#!/usr/bin/env node

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseNpmPackOutput } from '../src/modules/release/publication.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-package-smoke-'));
const packDirectory = path.join(fixture, 'pack');
const installDirectory = path.join(fixture, 'install');
const projectDirectory = path.join(fixture, 'project with 空格');
const npmCli = process.env.npm_execpath;
// The sandbox HOME makes npm's default cache and log directories unwritable.
process.env.npm_config_cache = path.join(fixture, 'npm-cache');
process.env.npm_config_logs_dir = path.join(fixture, 'npm-logs');
fs.mkdirSync(process.env.npm_config_cache, { recursive: true });
fs.mkdirSync(process.env.npm_config_logs_dir, { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  return result;
}

function runNpm(args, options = {}) {
  assert.ok(npmCli, 'npm_execpath is required; run this smoke test through npm run smoke:package.');
  return run(process.execPath, [npmCli, ...args], options);
}

try {
  fs.mkdirSync(packDirectory, { recursive: true });
  fs.mkdirSync(projectDirectory, { recursive: true });
  fs.writeFileSync(path.join(projectDirectory, 'package.json'), JSON.stringify({
    dependencies: { axios: '1.7.0' },
    scripts: { verify: 'node -e "process.exit(0)"' },
  }));
  fs.mkdirSync(path.join(projectDirectory, 'src'));
  fs.writeFileSync(path.join(projectDirectory, 'src', 'http-client.ts'), "import axios from 'axios';\nexport const httpClient = axios.create({});\n");
  const answers = path.join(projectDirectory, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({
    schemaVersion: 1,
    generatedBy: 'ai-code-governance',
    toolVersion: packageVersion,
    projectName: path.basename(projectDirectory),
    projectMode: 'brownfield',
    canonicalRoot: 'docs/ai',
    clients: ['codex'],
    stacks: ['generic-unknown'],
    governanceDepth: 'standard',
    artifactLanguage: 'zh-CN',
    supportedOs: ['macos', 'windows', 'linux'],
    initialization: {
      lifecycle: 'existing',
      existingCodeStrategy: 'new-code-standard',
    },
    features: {
      knowledge: false,
      taskRuntime: false,
      hooks: false,
      externalWorkflows: false,
      ciIntegration: false,
      aiAssist: false,
    },
    domainConstraints: [],
  }));
  const packed = runNpm(['pack', '--json', '--pack-destination', packDirectory], { cwd: root });
  const packResult = parseNpmPackOutput(packed.stdout);
  assert.ok(packResult, `npm pack returned no artifact:\n${packed.stdout}\n${packed.stderr}`);
  const tarball = path.join(packDirectory, packResult.filename);
  assert.ok(fs.statSync(tarball).isFile());

  const installed = runNpm(['install', '--prefix', installDirectory, tarball, '--foreground-scripts', '--no-audit', '--no-fund'], {
    // npm >= 12 blocks install-time lifecycle scripts unless they are explicitly allowed; the
    // smoke test must exercise the real postinstall banner this package ships.
    env: { ...process.env, AICG_NO_AUTO_OPEN: '1', npm_config_dangerously_allow_all_scripts: 'true' },
  });
  assert.match(installed.stdout, /Open AICG configuration at any time/);
  const installedBin = path.join(installDirectory, 'node_modules', 'ai-code-governance', 'bin', 'aicg.js');
  assert.ok(fs.statSync(installedBin).isFile());
  const installedRoot = path.dirname(path.dirname(installedBin));
  // The first semantic handoff precedes governance generation and must resolve assets
  // inside the installed package, independently of the process working directory.
  const semanticHandoff = JSON.parse(run(process.execPath, [installedBin, 'handoff', projectDirectory,
    '--text', 'Explain the current status', '--scope', 'SEMANTIC_ASSETS', '--json'], { cwd: fixture }).stdout);
  assert.equal(semanticHandoff.semanticRequest.text, 'Explain the current status');
  assert.equal(fs.existsSync(path.join(projectDirectory, 'docs')), false);
  for (const [field, relative] of [['schemaPath', 'assets/task-semantics/assessment.schema.json'], ['promptPath', 'assets/task-semantics/host-prompt.md']]) {
    const asset = semanticHandoff.semanticRequest[field];
    assert.equal(fs.realpathSync.native(asset), fs.realpathSync.native(path.join(installedRoot, relative)));
    assert.ok(path.isAbsolute(asset));
    assert.ok(fs.statSync(asset).isFile());
    assert.ok(fs.readFileSync(asset, 'utf8').length > 0);
  }

  for (const relative of ['assets/config-ui/index.html', 'assets/config-ui/app.js', 'assets/config-ui/locale.mjs', 'assets/config-ui/messages.mjs', 'assets/config-ui/style.css', 'assets/config-ui/selector.css', 'assets/registries/bundled-skills-registry.json', 'scripts/postinstall-open-config.mjs']) {
    assert.ok(fs.statSync(path.join(installedRoot, relative)).isFile(), `missing installed configuration UI asset: ${relative}`);
  }
  for (const skillId of ['task-team', 'skill-authoring', 'professional-testing', 'project-memory', 'brownfield-onboarding', 'release-acceptance', 'next-ai-draw-io']) {
    assert.ok(fs.statSync(path.join(installedRoot, 'assets/skills', skillId, 'SKILL.md')).isFile(), `missing bundled skill snapshot: ${skillId}`);
  }
  const installedCommand = runNpm(['exec', '--prefix', installDirectory, '--', 'aicg', '--version']);
  assert.equal(installedCommand.stdout.trim(), packageVersion);
  const installedSkill = fs.readFileSync(path.join(installedRoot, 'SKILL.md'), 'utf8');
  const taskTeamAsset = path.join(installedRoot, 'assets/skills/task-team');
  const taskTeamCanonical = path.join(projectDirectory, 'docs/ai/skills/task-team');
  assert.match(installedSkill, /assets\/skills\/task-team\/SKILL\.md/);
  const guideOptions = { cwd: projectDirectory };
  const englishGuide = run(process.execPath, [installedBin, 'team', '--guide'], guideOptions).stdout;
  const chineseGuide = run(process.execPath, [installedBin, 'team', '--guide', '--locale', 'zh-CN'], guideOptions).stdout;
  for (const guide of [englishGuide, chineseGuide]) {
    assert.equal(fs.realpathSync.native(guide.trimEnd().split('\n').at(-1)), fs.realpathSync.native(path.join(taskTeamAsset, 'SKILL.md')));
  }
  const guideBody = (guide) => guide.trimEnd().split('\n').slice(0, -1).join('\n');
  for (const content of [installedSkill, guideBody(englishGuide), guideBody(chineseGuide)]) {
    assert.doesNotMatch(content, /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s]/i);
    assert.ok(!content.includes(root));
  }
  const launcherDirectory = path.join(fixture, 'launcher output');
  fs.mkdirSync(launcherDirectory);
  const launcherResult = run(process.execPath, [installedBin, 'config', 'launcher', '--yes', '--output', launcherDirectory, '--json']);
  const launcher = JSON.parse(launcherResult.stdout);
  assert.equal(launcher.status, 'created');
  assert.ok(fs.statSync(launcher.path).isFile() || fs.statSync(launcher.path).isDirectory());
  assert.equal(JSON.parse(run(process.execPath, [installedBin, 'config', 'launcher', '--yes', '--output', launcherDirectory, '--json']).stdout).status, 'unchanged');
  const requestPlan = run(process.execPath, [installedBin, 'request', projectDirectory, '--text', '初始化治理框架', '--config', answers, '--dry-run', '--json']);
  const requestPayload = JSON.parse(requestPlan.stdout);
  assert.equal(requestPayload.plan.intent, 'governance.initialize');
  assert.equal(fs.existsSync(path.join(projectDirectory, 'AGENTS.md')), false);
  run(process.execPath, [installedBin, 'request', projectDirectory, '--text', '初始化治理框架', '--config', answers, `--approve=${requestPayload.plan.planHash}`, '--json']);
  assert.ok(fs.existsSync(path.join(projectDirectory, '.ai-governance', 'manifest.json')));
  run(process.execPath, [installedBin, 'init', projectDirectory, '--yes', '--no-assist']);
  const { buildArtifacts } = await import(pathToFileURL(path.join(installedRoot, 'src/generator.mjs')));
  const { scanProject } = await import(pathToFileURL(path.join(installedRoot, 'src/scanner.mjs')));
  const { applyArtifactPlan, planArtifacts } = await import(pathToFileURL(path.join(installedRoot, 'src/managed-files.mjs')));
  const { managedContentHash } = await import(pathToFileURL(path.join(installedRoot, 'src/modules/governance/manifest.mjs')));
  const agentsPath = path.join(projectDirectory, 'AGENTS.md');
  const generatedAgents = fs.readFileSync(agentsPath, 'utf8');
  const defaultTeamLine = generatedAgents.split('\n').find((line) => line.includes('主助手每轮先负责选角色。'));
  assert.ok(defaultTeamLine, 'initialized project must route simple tasks directly');
  assert.match(defaultTeamLine, /组队.*`docs\/ai\/skills\/task-team\/SKILL\.md`/);
  const adapter = fs.readFileSync(path.join(projectDirectory, '.agents/skills/task-team/SKILL.md'), 'utf8');
  assert.match(adapter, /^name: task-team$/m);
  assert.match(adapter, /`docs\/ai\/skills\/task-team\/SKILL\.md`/);
  for (const relative of ['SKILL.md', 'references/workflow.md', 'references/aicg.md', 'assets/task-record.md', 'assets/team-plan.json', 'assets/team-receipt.json', 'LICENSE']) {
    assert.deepEqual(fs.readFileSync(path.join(taskTeamCanonical, relative)), fs.readFileSync(path.join(taskTeamAsset, relative)));
  }
  assert.doesNotMatch(generatedAgents, /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s]/i);

  // Model the pre-policy managed entrypoint with the hash an existing project would record.
  const projectNote = '# Local project instructions\n\nKeep examples in this project folder.\n\n';
  const additionalNote = '\n## Handwritten verification\n\nRun the project verification script.\n';
  const legacyTeamLine = '- 主助手每轮先负责选角色。简单任务直接处理。复杂任务运行 `aicg team --guide --locale zh-CN`。';
  const beforePolicy = projectNote + generatedAgents.replace(defaultTeamLine, legacyTeamLine) + additionalNote;
  const manifestPath = path.join(projectDirectory, '.ai-governance/manifest.json');
  const previousManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const previousAgents = previousManifest.files.find((entry) => entry.path === 'AGENTS.md');
  assert.equal(previousAgents.ownership, 'managed-block');
  previousAgents.sha256 = managedContentHash(beforePolicy, previousAgents.ownership);
  const isTeamSkill = (entry) => entry.path.startsWith('docs/ai/skills/task-team/') || entry.path === '.agents/skills/task-team/SKILL.md';
  previousManifest.files = previousManifest.files.filter((entry) => !isTeamSkill(entry));
  fs.rmSync(taskTeamCanonical, { recursive: true });
  fs.rmSync(path.join(projectDirectory, '.agents/skills/task-team'), { recursive: true });
  fs.writeFileSync(agentsPath, beforePolicy);
  fs.writeFileSync(manifestPath, JSON.stringify(previousManifest));
  run(process.execPath, [installedBin, 'sync', projectDirectory, '--dry-run']);
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), beforePolicy);
  run(process.execPath, [installedBin, 'sync', projectDirectory]);
  const upgradedAgents = projectNote + generatedAgents + additionalNote;
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), upgradedAgents);
  assert.deepEqual(fs.readFileSync(path.join(taskTeamCanonical, 'SKILL.md')), fs.readFileSync(path.join(taskTeamAsset, 'SKILL.md')));
  assert.ok(fs.statSync(path.join(projectDirectory, '.agents/skills/task-team/SKILL.md')).isFile());
  run(process.execPath, [installedBin, 'sync', projectDirectory]);
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), upgradedAgents);

  const installedConfig = JSON.parse(fs.readFileSync(path.join(projectDirectory, '.ai-governance/config.json'), 'utf8'));
  const firstUse = buildArtifacts(installedConfig, { ...scanProject(projectDirectory), governanceUsage: ['release', 'surface', 'acceptance'] });
  const { canonicalPath } = await import(pathToFileURL(path.join(installedRoot, 'src/modules/governance/layout.mjs')));
  for (const relative of ['release-acceptance-policy.json', 'surface-verification-profiles.json', 'acceptance-contract.json']) {
    const expected = canonicalPath(`docs/ai/${relative}`, installedConfig.governanceFootprint ?? 'compact');
    const artifact = firstUse.find((entry) => entry.path === expected);
    assert.ok(artifact, `missing installed Chinese first-use artifact: ${relative} (${expected})`);
    assert.match(artifact.content, /[\u3400-\u9fff]/u, `installed Chinese first-use artifact: ${relative}`);
  }
  applyArtifactPlan(projectDirectory, planArtifacts(projectDirectory, firstUse));
  run(process.execPath, [installedBin, 'check', projectDirectory, '--json']);
  const standardsPreview = run(process.execPath, [installedBin, 'standards', projectDirectory, '--json']);
  assert.equal(JSON.parse(standardsPreview.stdout).mode, 'read-only-preview');
  const chatStandardsPreview = run(process.execPath, [installedBin, 'request', projectDirectory, '--text', '生成技术规范预览', '--json']);
  assert.equal(JSON.parse(chatStandardsPreview.stdout).intent.id, 'technical-standards.preview');
  const harvestPreview = run(process.execPath, [installedBin, 'harvest', projectDirectory, '--dry-run', '--json']);
  assert.equal(JSON.parse(harvestPreview.stdout).harvest.mode, 'read-only-preview');
  run(process.execPath, [installedBin, 'harvest', projectDirectory, '--yes', '--json']);
  const promotion = run(process.execPath, [installedBin, 'promote', projectDirectory, '--id', 'project-http-client', '--entrypoint', 'src/http-client.ts', '--verify', 'npm run verify', '--yes', '--json']);
  assert.equal(JSON.parse(promotion.stdout).promotion.status, 'adopted');
  run(process.execPath, [installedBin, 'check', projectDirectory, '--json']);
  assert.ok(fs.existsSync(path.join(projectDirectory, '.ai-governance', 'manifest.json')));
  console.log('package_smoke=pass');
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}

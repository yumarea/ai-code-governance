import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assistCandidates, runAssist } from '../src/assist.mjs';
import {
  allBuiltInClientIds,
  governanceRoots,
  inferClientScopeFromRepository,
  loadAgentRegistry,
  selectedSkillDirectories,
} from '../src/catalogs/index.mjs';
import { detectInstalledClients } from '../src/cli/commands/configuration-web.mjs';
import { HELP, HELP_ZH } from '../src/cli/help.mjs';
import { promptGuidedConfig } from '../src/cli/prompts.mjs';
import { SUPPORTED_CLIENTS } from '../src/constants.mjs';
import { defaultConfig, validateConfig } from '../src/generator.mjs';
import { isProductionScopePath } from '../src/modules/repository/production-scope.mjs';
import { scanProject } from '../src/scanner.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(PACKAGE_ROOT, 'bin', 'aicg.js');

function fixture(context, name, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `aicg-antigravity-${name}-`));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}

function runCli(args, cwd = PACKAGE_ROOT) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
}

function startConfigServer(root, stateHome, extraEnv = {}) {
  const args = [CLI, 'config', 'open', root, '--no-open', '--json'];
  const child = spawn(process.execPath, args, {
    cwd: PACKAGE_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, XDG_CONFIG_HOME: stateHome, ...extraEnv },
  });
  let output = '';
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Config server did not start: ${output}`)), 20000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const line = output.split('\n').find((value) => value.startsWith('{"url"'));
      if (line) {
        clearTimeout(timeout);
        resolve(JSON.parse(line).url);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Config server exited ${code}: ${output}`));
    });
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  return { child, ready, closed };
}

test('agent registry declares Google Antigravity as a built-in client with shared skills and .agents/rules boundary', () => {
  const registry = loadAgentRegistry();
  const ids = registry.agents.map((agent) => agent.id);
  assert.deepEqual(ids, [...SUPPORTED_CLIENTS]);
  assert.ok(SUPPORTED_CLIENTS.includes('antigravity'));
  assert.equal(ids.indexOf('antigravity'), ids.indexOf('github-copilot') + 1);

  assert.deepEqual(allBuiltInClientIds(registry), [
    'codex', 'claude-code', 'cursor', 'github-copilot', 'antigravity',
  ]);
  assert.deepEqual(selectedSkillDirectories(['antigravity'], registry), ['.agents/skills']);

  const antigravity = registry.agents.find((agent) => agent.id === 'antigravity');
  assert.deepEqual(antigravity, {
    id: 'antigravity',
    label: 'Google Antigravity',
    built_in: true,
    detect_commands: ['agy', 'antigravity'],
    detect_paths: ['~/.gemini/antigravity', '~/.gemini/antigravity-cli'],
    detect_paths_by_platform: {
      darwin: [
        '/Applications/Antigravity.app',
        '~/Applications/Antigravity.app',
        '/Applications/Antigravity IDE.app',
        '~/Applications/Antigravity IDE.app',
      ],
      win32: ['%LOCALAPPDATA%/agy/bin/agy.exe'],
    },
    instruction_entry: 'AGENTS.md',
    skill_directories: ['.agents/skills'],
    rule_directories: ['.agents/rules'],
    surfaces: ['repository-instructions', 'skills'],
    runtime: {
      status: 'unverified',
      capabilities: {
        structuredRequirement: false,
        architectureProposal: false,
        boundedPatch: false,
        usageEvidence: false,
        cancellation: false,
        resume: false,
      },
    },
    assist: {
      command: 'agy',
      args: ['-i', '{prompt}'],
    },
  });

  const roots = governanceRoots(registry);
  assert.ok(roots.includes('.agents/rules'));
  assert.equal(isProductionScopePath('.agents/rules/project-style.md'), false);
});

test('repository client inference distinguishes .agents/rules for Antigravity without breaking Codex or Cursor', () => {
  const registry = loadAgentRegistry();

  const rulesOnly = inferClientScopeFromRepository(['.agents/rules/project-style.md'], registry);
  assert.deepEqual(rulesOnly.clients, ['antigravity']);

  const rulesWithShared = inferClientScopeFromRepository([
    '.agents/rules/project-style.md',
    'AGENTS.md',
    '.agents/skills/sample/SKILL.md',
  ], registry);
  assert.deepEqual(rulesWithShared.clients, ['antigravity']);

  const codexRepo = inferClientScopeFromRepository([
    'AGENTS.md',
    '.agents/skills/sample/SKILL.md',
  ], registry);
  assert.deepEqual(codexRepo.clients, ['codex']);

  const cursorRepo = inferClientScopeFromRepository([
    '.cursor/rules/style.mdc',
    '.agents/skills/sample/SKILL.md',
  ], registry);
  assert.deepEqual(cursorRepo.clients, ['cursor']);

  assert.equal(inferClientScopeFromRepository(['package.json', 'src/index.ts'], registry), null);
});

test('validateConfig preserves backward compatibility for 4-client all-built-in configs alongside 5-client configs', (context) => {
  const root = fixture(context, 'validate-all-built-in', {
    'package.json': JSON.stringify({ name: 'sample-node-app', scripts: { test: 'node --test' } }),
    'src/index.js': 'export const ok = true;\n',
  });
  const scan = scanProject(root);
  const base = defaultConfig(scan);

  const fiveClient = validateConfig({
    ...base,
    clients: ['codex', 'claude-code', 'cursor', 'github-copilot', 'antigravity'],
    clientSupport: {
      mode: 'all-built-in',
      selectedClients: ['codex', 'claude-code', 'cursor', 'github-copilot', 'antigravity'],
      source: 'cli',
    },
  });
  assert.deepEqual(fiveClient.clients, ['codex', 'claude-code', 'cursor', 'github-copilot', 'antigravity']);
  assert.equal(fiveClient.clientSupport.mode, 'all-built-in');

  const legacyFourClient = validateConfig({
    ...base,
    clients: ['codex', 'claude-code', 'cursor', 'github-copilot'],
    clientSupport: {
      mode: 'all-built-in',
      selectedClients: ['codex', 'claude-code', 'cursor', 'github-copilot'],
      source: 'cli',
    },
  });
  assert.deepEqual(legacyFourClient.clients, ['codex', 'claude-code', 'cursor', 'github-copilot']);
  assert.equal(legacyFourClient.clientSupport.mode, 'all-built-in');

  assert.throws(() => validateConfig({
    ...base,
    clients: ['codex', 'cursor'],
    clientSupport: {
      mode: 'all-built-in',
      selectedClients: ['codex', 'cursor'],
      source: 'cli',
    },
  }), /all-built-in/);
});

test('end-to-end CLI init, check, sync, and client verify support Antigravity and preserve .agents/rules', (context) => {
  const explicitRoot = fixture(context, 'cli-explicit');

  const initResult = runCli(['init', explicitRoot, '--clients', 'antigravity', '--yes', '--no-assist']);
  assert.equal(initResult.status, 0, initResult.stderr);
  assert.equal(fs.existsSync(path.join(explicitRoot, 'AGENTS.md')), true);
  assert.equal(fs.existsSync(path.join(explicitRoot, '.agents/skills/standard-module-boundaries/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(explicitRoot, 'docs/ai/README.md')), true);
  assert.equal(fs.existsSync(path.join(explicitRoot, 'docs/development/README.md')), true);
  assert.equal(fs.existsSync(path.join(explicitRoot, '.claude')), false);
  assert.equal(fs.existsSync(path.join(explicitRoot, '.cursor')), false);
  assert.equal(fs.existsSync(path.join(explicitRoot, '.github')), false);

  const checkResult = runCli(['check', explicitRoot, '--json', '--enforce']);
  assert.equal(checkResult.status, 0, checkResult.stderr);
  const checked = JSON.parse(checkResult.stdout);
  assert.equal(checked.ok, true);
  const coverage = checked.clientCoverage.find((entry) => entry.clientId === 'antigravity');
  assert.equal(coverage.declared, true);
  assert.equal(coverage.projected, true);
  assert.equal(coverage.checked, true);
  assert.equal(coverage.runtimeVerified, false);

  const drySync = runCli(['sync', explicitRoot, '--dry-run']);
  assert.equal(drySync.status, 0, drySync.stderr);
  assert.deepEqual(JSON.parse(drySync.stdout).changed, []);
  const appliedSync = runCli(['sync', explicitRoot]);
  assert.equal(appliedSync.status, 0, appliedSync.stderr);
  assert.match(appliedSync.stdout, /"changed": \[\]/u);

  const manifest = JSON.parse(fs.readFileSync(path.join(explicitRoot, '.ai-governance/manifest.json'), 'utf8'));
  const skillProjection = manifest.projections.find(
    (entry) => entry.clientId === 'antigravity' && entry.path === '.agents/skills/standard-module-boundaries/SKILL.md',
  );
  assert.ok(skillProjection, 'Antigravity skill projection receipt must be recorded');
  const evidenceRel = 'reports/antigravity-evidence.json';
  fs.mkdirSync(path.join(explicitRoot, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(explicitRoot, evidenceRel), JSON.stringify({
    schemaVersion: 1,
    clientId: 'antigravity',
    surface: skillProjection.surfaceId,
    canonicalPath: skillProjection.canonicalPath,
    projectionPath: skillProjection.path,
    probe: { command: 'agy --help' },
    observations: [{ check: 'skill-loads', result: 'pass', detail: 'Neutral Antigravity projection check.' }],
  }, null, 2));

  const verifyDry = runCli([
    'client', 'verify', explicitRoot,
    '--client', 'antigravity',
    '--projection', skillProjection.path,
    '--evidence', evidenceRel,
    '--dry-run', '--json',
  ]);
  assert.equal(verifyDry.status, 0, verifyDry.stderr);
  assert.equal(JSON.parse(verifyDry.stdout).dryRun, true);
  assert.equal(fs.existsSync(path.join(explicitRoot, '.ai-governance/state/client-runtime-verifications.json')), false);

  const verifyApply = runCli([
    'client', 'verify', explicitRoot,
    '--client', 'antigravity',
    '--projection', skillProjection.path,
    '--evidence', evidenceRel,
    '--yes', '--json',
  ]);
  assert.equal(verifyApply.status, 0, verifyApply.stderr);
  const verified = JSON.parse(verifyApply.stdout);
  assert.equal(verified.receipt.clientId, 'antigravity');
  assert.equal(verified.receipt.evidenceKind, 'self-reported');
  assert.equal(verified.runtimeVerified, false);

  const postVerifyCheck = runCli(['check', explicitRoot, '--json', '--enforce']);
  assert.equal(postVerifyCheck.status, 0, postVerifyCheck.stderr);
  const postVerifyCoverage = JSON.parse(postVerifyCheck.stdout).clientCoverage.find((entry) => entry.clientId === 'antigravity');
  assert.equal(postVerifyCoverage.selfReportedCoverage.recorded, 1);
  assert.equal(postVerifyCoverage.runtimeVerified, false);

  // Repository with .agents/rules/project-style.md infers antigravity when --clients is omitted
  // and preserves existing rules without triggering foreign executable governance refusal.
  const ruleContent = '# Project Style\nKeep handlers concise.\n';
  const inferredRoot = fixture(context, 'sample-antigravity-repo', {
    '.agents/rules/project-style.md': ruleContent,
  });
  const inferredInit = runCli(['init', inferredRoot, '--yes', '--no-assist']);
  assert.equal(inferredInit.status, 0, inferredInit.stderr);
  const inferredConfig = JSON.parse(fs.readFileSync(path.join(inferredRoot, '.ai-governance/config.json'), 'utf8'));
  assert.deepEqual(inferredConfig.clients, ['antigravity']);
  assert.equal(inferredConfig.clientSupport.source, 'inferred-repository');
  assert.equal(fs.readFileSync(path.join(inferredRoot, '.agents/rules/project-style.md'), 'utf8'), ruleContent);
  assert.equal(runCli(['check', inferredRoot, '--json', '--enforce']).status, 0);

  // Existing brownfield repository with .agents/rules and --config omitting clients also infers antigravity.
  const brownfieldInferredRoot = fixture(context, 'brownfield-antigravity-repo', {
    'package.json': JSON.stringify({ name: 'sample-antigravity-brownfield', scripts: { test: 'node --test' } }),
    'src/app.js': 'export const ok = true;\n',
    '.agents/rules/project-style.md': ruleContent,
    'aicg.config.json': JSON.stringify({
      initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' },
      artifactLanguage: 'en',
      stacks: ['generic-unknown'],
    }),
  });
  const brownfieldInit = runCli(['init', brownfieldInferredRoot, '--config', path.join(brownfieldInferredRoot, 'aicg.config.json'), '--yes', '--no-assist']);
  assert.equal(brownfieldInit.status, 0, brownfieldInit.stderr);
  const brownfieldConfig = JSON.parse(fs.readFileSync(path.join(brownfieldInferredRoot, '.ai-governance/config.json'), 'utf8'));
  assert.deepEqual(brownfieldConfig.clients, ['antigravity']);
  assert.equal(brownfieldConfig.clientSupport.source, 'inferred-repository');
  assert.equal(fs.readFileSync(path.join(brownfieldInferredRoot, '.agents/rules/project-style.md'), 'utf8'), ruleContent);
  assert.equal(runCli(['check', brownfieldInferredRoot, '--json', '--enforce']).status, 0);

  // Unowned .agents/skills/*/SKILL.md still triggers foreign executable governance refusal.
  const foreignRoot = fixture(context, 'foreign-skill-boundary', {
    '.agents/skills/custom-skill/SKILL.md': '# Foreign Skill\n',
  });
  const foreignInit = runCli(['init', foreignRoot, '--clients', 'antigravity', '--yes', '--no-assist']);
  assert.notEqual(foreignInit.status, 0);
  assert.match(foreignInit.stderr, /foreign|adopt-foreign-governance/i);

  // --clients all includes all 5 built-in clients including antigravity.
  const allRoot = fixture(context, 'all-clients');
  const allInit = runCli(['init', allRoot, '--clients', 'all', '--yes', '--no-assist']);
  assert.equal(allInit.status, 0, allInit.stderr);
  const allConfig = JSON.parse(fs.readFileSync(path.join(allRoot, '.ai-governance/config.json'), 'utf8'));
  assert.deepEqual(allConfig.clients, ['codex', 'claude-code', 'cursor', 'github-copilot', 'antigravity']);
  assert.equal(allConfig.clientSupport.mode, 'all-built-in');
});

test('CLI help, guided prompts, assist, client detection, and config UI expose Antigravity', async (context) => {
  assert.match(HELP, /\[--assist codex\|claude-code\|cursor\|deepseek\|antigravity\]/);
  assert.match(HELP_ZH, /\[--assist codex\|claude-code\|cursor\|deepseek\|antigravity\]/);

  const uiAppSource = fs.readFileSync(path.join(PACKAGE_ROOT, 'assets/config-ui/app.js'), 'utf8');
  assert.match(uiAppSource, /antigravity:\s*t\('generate-agents-md-and-agents-skills-entrypoints'\)/);

  // detectInstalledClients matches Antigravity by CLI command and platform/home paths.
  const registry = loadAgentRegistry();
  const byCommand = detectInstalledClients(registry, {
    commandExists: (cmd) => cmd === 'agy',
    pathExists: () => false,
    home: '/home/owner',
    platform: 'linux',
    env: {},
  });
  assert.deepEqual(byCommand, [{ id: 'antigravity', via: 'command' }]);

  const byHomePath = detectInstalledClients(registry, {
    commandExists: () => false,
    pathExists: (candidate) => candidate === '/home/owner/.gemini/antigravity',
    home: '/home/owner',
    platform: 'linux',
    env: {},
  });
  assert.deepEqual(byHomePath, [{ id: 'antigravity', via: 'path', path: '/home/owner/.gemini/antigravity' }]);

  const byDarwinApp = detectInstalledClients(registry, {
    commandExists: () => false,
    pathExists: (candidate) => candidate === '/Applications/Antigravity.app',
    home: '/Users/owner',
    platform: 'darwin',
    env: {},
  });
  assert.deepEqual(byDarwinApp, [{ id: 'antigravity', via: 'path', path: '/Applications/Antigravity.app' }]);

  const byWinPath = detectInstalledClients(registry, {
    commandExists: () => false,
    pathExists: (candidate) => candidate === 'C:/Users/owner/AppData/Local/agy/bin/agy.exe',
    home: 'C:/Users/owner',
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\owner\\AppData\\Local' },
  });
  assert.deepEqual(byWinPath, [{ id: 'antigravity', via: 'path', path: 'C:/Users/owner/AppData/Local/agy/bin/agy.exe' }]);

  // assistCandidates & runAssist support Antigravity via agy.
  const candidates = assistCandidates(
    { clients: ['antigravity', 'generic'] },
    { commandExists: (command) => command === 'agy' },
  );
  assert.deepEqual(candidates.map((candidate) => candidate.id), ['antigravity']);
  let recordedInvocation = null;
  const assistOk = runAssist('antigravity', '/tmp/sample-antigravity-project', {
    commandExists: (command) => command === 'agy',
    spawnSync: (command, args) => {
      recordedInvocation = { command, args };
      return { status: 0 };
    },
  });
  assert.equal(assistOk.ok, true);
  assert.equal(recordedInvocation.command, 'agy');
  assert.equal(recordedInvocation.args[0], '-i');

  const assistMissing = runAssist('antigravity', '.', { commandExists: () => false });
  assert.equal(assistMissing.ok, false);
  assert.equal(assistMissing.status, 'unverified');

  // Guided prompt menu exposes Google Antigravity and produces valid single/all-built-in selections.
  const promptRoot = fixture(context, 'guided-prompt');
  const scan = scanProject(promptRoot);
  const runGuidedWithClientChoice = async (selectBuilder) => {
    const lines = [];
    const originalLog = console.log;
    let firstQuestion = true;
    console.log = (message = '') => lines.push(String(message));
    try {
      return await promptGuidedConfig(scan, defaultConfig(scan), {
        locale: 'en',
        readline: {
          async question() {
            if (firstQuestion) {
              firstQuestion = false;
              return selectBuilder(lines);
            }
            const remaining = ['', '1', '', '1', '', '1', ''];
            // Consume remaining defaults cleanly across calls.
            if (!this._answers) this._answers = remaining;
            return this._answers.shift() ?? '';
          },
          close() {},
        },
      });
    } finally {
      console.log = originalLog;
    }
  };

  const findIndex = (lines, label) => {
    const match = lines.find((line) => line.includes(label))?.match(/^\s*(\d+)\.\s/);
    assert.ok(match, `Expected prompt option for ${label}`);
    return match[1];
  };

  const agyOnly = await runGuidedWithClientChoice((lines) => findIndex(lines, 'Google Antigravity'));
  assert.deepEqual(agyOnly.clients, ['antigravity']);
  assert.equal(agyOnly.clientSupport.mode, 'selected');

  const allBuiltIn = await runGuidedWithClientChoice((lines) => [
    findIndex(lines, 'Codex'),
    findIndex(lines, 'Claude Code'),
    findIndex(lines, 'Cursor'),
    findIndex(lines, 'GitHub Copilot'),
    findIndex(lines, 'Google Antigravity'),
  ].join(','));
  assert.deepEqual(allBuiltIn.clients, ['codex', 'claude-code', 'cursor', 'github-copilot', 'antigravity']);
  assert.equal(allBuiltIn.clientSupport.mode, 'all-built-in');

  // Loopback configuration UI exposes antigravity in boot.agents and detects ~/.gemini/antigravity.
  const uiRoot = fixture(context, 'config-ui-antigravity');
  const stateHome = fixture(context, 'config-ui-state');
  const fakeHome = fixture(context, 'config-ui-home', {
    '.gemini/antigravity/settings.json': '{}\n',
  });
  const { child, ready, closed } = startConfigServer(uiRoot, stateHome, {
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    APPDATA: fakeHome,
    LOCALAPPDATA: fakeHome,
    PATH: path.join(fakeHome, 'bin'),
  });
  try {
    const url = await ready;
    const page = await (await fetch(url)).text();
    const token = page.match(/name="aicg-session" content="([a-f0-9]+)"/)[1];
    const bootResponse = await fetch(new URL('api/bootstrap', url), {
      headers: { 'x-aicg-session': token },
    });
    assert.equal(bootResponse.status, 200);
    const boot = await bootResponse.json();
    assert.deepEqual(
      boot.agents.map((agent) => agent.id),
      ['deepseek', 'codex', 'cursor', 'claude-code', 'github-copilot', 'antigravity'],
    );
    assert.ok(boot.detectedClients.includes('antigravity'));
    assert.ok(boot.template.clients.includes('antigravity'));
    await fetch(new URL('api/close', url), {
      method: 'POST',
      headers: { 'x-aicg-session': token, origin: url.slice(0, -1), 'content-type': 'application/json' },
      body: '{}',
    });
  } finally {
    child.kill();
    await closed;
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  COMPANION_SKILL_LOCALES,
  loadCompanionSkillsRegistry,
  validateCompanionSkillsRegistry,
} from '../src/catalogs/index.mjs';
import {
  defaultLocalSkillRoots,
  discoverLocalSkills,
  findLocalSkill,
  recommendLocalSkillsForTask,
  resolveTaskExecutionMode,
} from '../src/modules/skills/index.mjs';
import { buildArtifacts, defaultConfig, validateConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { checkProject } from '../src/checker.mjs';
import { doctor } from '../src/doctor.mjs';
import { scanProject } from '../src/scanner.mjs';
import { planTask } from '../src/cli/commands/task-plan.mjs';
import { sha256 } from '../src/shared/index.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = path.join(REPO_ROOT, 'bin/aicg.js');

function tempDir(context, prefix = 'aicg-local-skills-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeSkill(root, relativeDir, { name, description = 'Local skill.', version = '1.0.0', capabilities = [], extra = '' }) {
  const dir = path.join(root, relativeDir);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    `version: ${version}`,
  ];
  if (capabilities.length > 0) {
    lines.push(`capabilities: ${JSON.stringify(capabilities)}`);
  }
  if (extra) lines.push(extra);
  lines.push('---', '', `# ${name}`, '');
  const entry = path.join(dir, 'SKILL.md');
  fs.writeFileSync(entry, lines.join('\n'));
  return entry;
}

function runCli(args, { cwd = REPO_ROOT, env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, ...env },
  });
}

function startConfigServer(root, stateHome, extraEnv = {}) {
  const child = spawn(process.execPath, [CLI, 'config', 'open', root, '--no-open', '--json'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, XDG_CONFIG_HOME: stateHome, ...extraEnv },
  });
  let output = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 20000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const line = output.split('\n').find((entry) => entry.startsWith('{"url"'));
      if (line) {
        clearTimeout(timer);
        resolve(JSON.parse(line).url);
      }
    });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited ${code}: ${output}`));
    });
  });
  return { child, ready, closed: new Promise((resolve) => child.once('close', resolve)) };
}

test('companion skills registry declares metadata only for independent companion skills', () => {
  const registry = loadCompanionSkillsRegistry();
  assert.equal(registry.schemaVersion, 1);
  assert.deepEqual(
    registry.skills.map((skill) => [skill.id, skill.when]),
    [
      ['task-team', 'always'],
      ['skill-authoring', 'always'],
      ['professional-testing', 'always'],
      ['project-memory', 'always'],
      ['brownfield-onboarding', 'existing'],
      ['release-acceptance', 'optional'],
      ['next-ai-draw-io', 'optional'],
      ['delivery-director', 'optional'],
    ],
  );
  for (const skill of registry.skills) {
    assert.match(skill.repository, /^https:\/\/github\.com\//);
    for (const forbidden of ['ref', 'treeSha256', 'assetDir', 'files', 'syncMode', 'tier']) {
      assert.equal(Object.hasOwn(skill, forbidden), false, `${skill.id} must not declare ${forbidden}`);
    }
    for (const locale of COMPANION_SKILL_LOCALES) {
      assert.ok(skill.labels[locale]?.trim(), `${skill.id} missing label for ${locale}`);
      assert.ok(skill.descriptions[locale]?.trim(), `${skill.id} missing description for ${locale}`);
    }
  }
  assert.throws(() => validateCompanionSkillsRegistry({ ...registry, schemaVersion: 2 }), /schemaVersion/);
  assert.throws(() => validateCompanionSkillsRegistry({
    schemaVersion: 1,
    skills: [{ ...registry.skills[0], ref: '0'.repeat(40) }],
  }), /bundled snapshot field/);
});

test('defaultLocalSkillRoots preserves priority order, expands tilde, and deduplicates', (context) => {
  const project = tempDir(context, 'aicg-roots-proj-');
  const home = tempDir(context, 'aicg-roots-home-');
  const extra = tempDir(context, 'aicg-roots-extra-');

  const roots = defaultLocalSkillRoots({
    root: project,
    home,
    env: { AICG_SKILL_PATHS: `~/custom-skills${path.delimiter}${extra}` },
    extraRoots: [extra, '~/another-skills'],
  });

  assert.equal(roots[0].scope, 'project');
  assert.equal(roots[0].path, path.join(project, 'docs/ai/skills'));
  const clientIndex = roots.findIndex((item) => item.scope === 'project-client');
  const configuredIndex = roots.findIndex((item) => item.scope === 'configured');
  const globalIndex = roots.findIndex((item) => item.scope === 'user-global');
  assert.ok(clientIndex > 0 && configuredIndex > clientIndex && globalIndex > configuredIndex);

  assert.ok(roots.some((item) => item.scope === 'configured' && item.path === path.join(home, 'custom-skills')));
  assert.ok(roots.some((item) => item.scope === 'configured' && item.path === path.join(home, 'another-skills')));
  assert.equal(roots.filter((item) => item.path === path.normalize(extra)).length, 1);

  for (const rel of ['.agents/skills', '.codex/skills', '.claude/skills', '.cursor/skills', '.gemini/config/skills', '.gemini/antigravity/skills', '.copilot/skills', '.dsh/skills']) {
    assert.ok(roots.some((item) => item.scope === 'user-global' && item.path === path.join(home, rel)), `missing global root ${rel}`);
  }
});

test('discoverLocalSkills finds companions and arbitrary local skills across directories, handles symlinks safely, and degrades when empty', (context) => {
  const project = tempDir(context, 'aicg-discover-proj-');
  const home = tempDir(context, 'aicg-discover-home-');
  const emptyHome = tempDir(context, 'aicg-discover-empty-');
  const customRoot = tempDir(context, 'aicg-discover-custom-');
  const symlinkSource = tempDir(context, 'aicg-discover-symlink-src-');

  // Empty environment degrades cleanly with zero errors.
  const emptyResult = discoverLocalSkills({ root: project, home: emptyHome, env: {} });
  assert.equal(emptyResult.discoveredCount, 0);
  assert.deepEqual(emptyResult.skills, []);
  assert.equal(emptyResult.companions.length, loadCompanionSkillsRegistry().skills.length);
  assert.ok(emptyResult.companions.every((item) => item.status === 'not-installed' && item.entryPath === null));

  // Populate companions across multiple client global directories + arbitrary custom tools.
  const taskTeamGlobal = writeSkill(home, '.agents/skills/task-team', {
    name: 'task-team',
    description: '>\n  Split substantial work across subagents.',
  });
  const testingGlobal = writeSkill(home, '.claude/skills/professional-testing', {
    name: 'professional-testing',
    description: 'Structured test planning.',
  });
  const memoryGlobal = writeSkill(home, '.gemini/config/skills/project-memory', {
    name: 'project-memory',
    description: 'Project behavioral memory.',
  });
  const customTool = writeSkill(home, '.codex/skills/my-custom-tool', {
    name: 'my-custom-tool',
    description: 'Custom database migration helper.',
    capabilities: ['db-migration-helper'],
  });
  const envTool = writeSkill(customRoot, 'extra-tool', {
    name: 'extra-tool',
    description: 'Loaded from AICG_SKILL_PATHS.',
    capabilities: ['openapi-lint'],
  });

  // Symlinked global skill works safely; symlink cycle does not crash; project-local symlink is skipped.
  const linkedTarget = writeSkill(symlinkSource, 'linked-skill', {
    name: 'linked-skill',
    description: 'Installed via symlink.',
  });
  fs.mkdirSync(path.join(home, '.agents/skills'), { recursive: true });
  fs.symlinkSync(path.dirname(linkedTarget), path.join(home, '.agents/skills/linked-skill'));
  // Cyclic symlink in global dir must not loop.
  fs.symlinkSync(path.join(home, '.agents/skills'), path.join(home, '.agents/skills/cycle-loop'));
  // Project-local symlink must be skipped for repo safety.
  fs.mkdirSync(path.join(project, 'docs/ai/skills'), { recursive: true });
  fs.symlinkSync(path.dirname(linkedTarget), path.join(project, 'docs/ai/skills/unsafe-proj-link'));

  // Project-local copy overrides user-global copy and keeps alternateLocations.
  const taskTeamProject = writeSkill(project, 'docs/ai/skills/task-team', {
    name: 'task-team',
    description: 'Project override for task-team.',
  });

  const discovered = discoverLocalSkills({
    root: project,
    home,
    env: { AICG_SKILL_PATHS: customRoot },
  });

  assert.equal(discovered.discoveredCount, 6);
  const byId = new Map(discovered.skills.map((item) => [item.id, item]));
  assert.equal(byId.get('task-team').entryPath, taskTeamProject);
  assert.equal(byId.get('task-team').scope, 'project');
  assert.deepEqual(byId.get('task-team').alternateLocations.map((item) => item.entryPath), [taskTeamGlobal]);

  assert.equal(byId.get('professional-testing').entryPath, testingGlobal);
  assert.equal(byId.get('project-memory').entryPath, memoryGlobal);
  assert.equal(byId.get('my-custom-tool').entryPath, customTool);
  assert.equal(byId.get('my-custom-tool').knownCompanion, false);
  assert.equal(byId.get('extra-tool').entryPath, envTool);
  assert.equal(byId.get('extra-tool').scope, 'configured');
  assert.equal(byId.has('linked-skill'), true);
  assert.equal(byId.has('unsafe-proj-link'), false);

  const companionTaskTeam = discovered.companions.find((item) => item.id === 'task-team');
  assert.equal(companionTaskTeam.status, 'available');
  assert.equal(companionTaskTeam.entryPath, taskTeamProject);
  const companionRelease = discovered.companions.find((item) => item.id === 'release-acceptance');
  assert.equal(companionRelease.status, 'not-installed');
});

test('large repo-backed skills do not exhaust scan budget or hide sibling skills while nested containers still resolve', (context) => {
  const project = tempDir(context, 'aicg-leaf-proj-');
  const home = tempDir(context, 'aicg-leaf-home-');

  const largeSkillEntry = writeSkill(home, '.codex/skills/aaa-large-repo-skill', {
    name: 'aaa-large-repo-skill',
    description: 'Large repo-backed skill with many internal files.',
  });
  for (let i = 0; i < 650; i += 1) {
    const subDir = path.join(path.dirname(largeSkillEntry), 'src', `group-${Math.floor(i / 50)}`);
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, `file-${i}.mjs`), `export const n = ${i};\n`);
  }
  const taskTeamEntry = writeSkill(home, '.codex/skills/task-team', {
    name: 'task-team',
    description: 'Sibling task-team after large skill.',
  });
  const customEntry = writeSkill(home, '.codex/skills/zzz-custom-skill', {
    name: 'zzz-custom-skill',
    description: 'Sibling custom skill after task-team.',
  });

  // Nested container without a top-level SKILL.md (like docs/ai/skills/standards/*) still resolves.
  const nestedStandard = writeSkill(project, 'docs/ai/skills/standards/module-boundaries', {
    name: 'standard-module-boundaries',
    description: 'Nested container skill.',
  });

  const discovered = discoverLocalSkills({ root: project, home, env: {} });
  const byId = new Map(discovered.skills.map((item) => [item.id, item]));
  assert.equal(byId.get('aaa-large-repo-skill')?.entryPath, largeSkillEntry);
  assert.equal(byId.get('task-team')?.entryPath, taskTeamEntry);
  assert.equal(byId.get('zzz-custom-skill')?.entryPath, customEntry);
  assert.equal(byId.get('standard-module-boundaries')?.entryPath, nestedStandard);
  assert.equal(discovered.companions.find((item) => item.id === 'task-team')?.status, 'available');
});

for (const clientRoot of ['.codex/skills', '.gemini/config/skills']) {
  test(`delivery-director routes supervision requests independently in ${clientRoot}`, (context) => {
    const root = tempDir(context);
    const home = tempDir(context);
    const id = 'delivery-director';
    const entryPath = writeSkill(home, `${clientRoot}/${id}`, { name: id });
    const teamPath = writeSkill(home, `${clientRoot}/task-team`, { name: 'task-team' });
    const localSkills = discoverLocalSkills({ root, home, env: {} });
    const route = (text) => recommendLocalSkillsForTask({ localSkills, text });

    for (const text of ['$delivery-director', '你来盯另一个对话', '你来盯另一个工具', '你来盯另一个对话，先分析问题再指挥它', 'Supervise another agent round by round.']) {
      const result = route(text);
      assert.equal(resolveTaskExecutionMode({ text }).mode, 'auto', text);
      assert.deepEqual(result.recommended.map((skill) => skill.entryPath), [entryPath], text);
      assert.equal(result.recommended[0].knownCompanion, true, text);
      assert.equal(result.missingCompanions.some((skill) => skill.id === id), false, text);
    }
    for (const text of [
      '只点评另一个对话的结果',
      '只讨论“你来盯另一个对话”的含义，不要开始',
      '请分析这种指挥方式的利弊，你来盯另一个工具的模式靠谱吗？',
      '不要委派，你来盯另一个对话',
      '把 delivery-director 加入到 AICG，告诉我怎么使用。',
      'What is delivery-director?',
      '帮我点评一下你来盯另一个工具这种监督方式',
      '我自己来，不用当监工',
      '这次单干，自己修改并测试',
      'Work solo. Supervise another agent round by round.',
      '不要使用 $delivery-director',
      '不要你来盯另一个对话',
      '修改这个接口，别改坏原来的功能',
    ]) {
      assert.equal(route(text).recommended.some((skill) => skill.id === id), false, text);
    }
    assert.equal(resolveTaskExecutionMode({ text: '单干，使用 delivery-director', level: 'L3' }).mode, 'solo');
    const joint = recommendLocalSkillsForTask({ localSkills, text: '组队，你来盯另一个工具' });
    assert.deepEqual(new Set(joint.recommended.map((s) => s.id)), new Set([id, 'task-team']));
    assert.deepEqual(route('组队完成这个功能').recommended.map((skill) => skill.entryPath), [teamPath]);
  });
}

test('missing delivery-director offers standalone installation only for supervision', (context) => {
  const localSkills = discoverLocalSkills({ root: tempDir(context), home: tempDir(context), env: {} });
  const route = (text) => recommendLocalSkillsForTask({ localSkills, text });
  const result = route('你来盯另一个对话');
  assert.deepEqual(result.recommended, []);
  const missing = result.missingCompanions.find((skill) => skill.id === 'delivery-director');
  assert.ok(missing?.repository && missing.installHint.includes(missing.repository));
  assert.equal(route('只点评另一个对话的结果').missingCompanions.some((skill) => skill.id === 'delivery-director'), false);
});

test('generated governance never bundles companion skills or embeds machine paths', (context) => {
  const root = tempDir(context, 'aicg-no-bundle-');
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex', 'claude-code', 'antigravity'] };
  for (const artifactLanguage of ['en', 'zh-CN']) {
    const artifacts = buildArtifacts({ ...config, artifactLanguage }, scan);
    for (const { id } of loadCompanionSkillsRegistry().skills) {
      assert.equal(artifacts.some((item) => item.path.startsWith(`docs/ai/skills/${id}/`)), false, `unexpected bundled canonical skill ${id}`);
      assert.equal(artifacts.some((item) => item.path.endsWith(`/${id}/SKILL.md`)), false, `unexpected bundled adapter skill ${id}`);
    }
    const agents = artifacts.find((item) => item.path === 'AGENTS.md').content;
    assert.match(agents, /`task-team`/);
    assert.match(agents, /`delivery-director`/);
    assert.doesNotMatch(agents, /docs\/ai\/skills\/(?:task-team|delivery-director)\/SKILL\.md/);
    assert.doesNotMatch(agents, /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s]/i);
  }
});

test('doctor, route, team --guide, config init, and config open reflect local skills dynamically', async (context) => {
  const root = tempDir(context, 'aicg-runtime-proj-');
  const home = tempDir(context, 'aicg-runtime-home-');
  const emptyHome = tempDir(context, 'aicg-runtime-empty-');
  const stateHome = tempDir(context, 'aicg-runtime-state-');

  const initResult = runCli(['init', root, '--clients', 'codex', '--yes', '--no-assist'], { env: { HOME: home, USERPROFILE: home } });
  assert.equal(initResult.status, 0, initResult.stderr);

  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(root, 'src/index.mjs'), 'export const hello = () => "world";\n');

  const taskTeamPath = writeSkill(home, '.agents/skills/task-team', {
    name: 'task-team',
    description: 'Team coordination.',
  });
  const customToolPath = writeSkill(home, '.claude/skills/openapi-audit', {
    name: 'openapi-audit',
    description: 'Audit OpenAPI schemas.',
    capabilities: ['openapi-audit'],
  });

  // doctor unit and CLI report discovered localSkills
  const docResult = doctor(scanProject(root), { home, env: { HOME: home } });
  const globalFromDoctor = docResult.localSkills.skills.filter((entry) => entry.scope === 'user-global');
  assert.equal(globalFromDoctor.length, 2);
  assert.equal(docResult.localSkills.companions.find((entry) => entry.id === 'task-team').entryPath, taskTeamPath);

  const cliDoctor = JSON.parse(runCli(['doctor', root, '--json'], { env: { HOME: home, USERPROFILE: home } }).stdout);
  assert.equal(cliDoctor.localSkills.skills.filter((entry) => entry.scope === 'user-global').length, 2);
  const cliDoctorEmpty = JSON.parse(runCli(['doctor', root, '--json'], { env: { HOME: emptyHome, USERPROFILE: emptyHome } }).stdout);
  assert.equal(cliDoctorEmpty.localSkills.skills.filter((entry) => entry.scope === 'user-global').length, 0);

  // route recommends installed local skills (both companion & arbitrary custom skill) and reports missing companions
  const taskText = 'Implement feature across modules and run openapi-audit';
  const assessment = {
    schemaVersion: 1,
    request: { text: taskText, digest: sha256(taskText) },
    intent: 'write',
    mutation: 'product-behavior',
    scope: 'multi-module',
    risk: 'business',
    clarity: 'clear',
    riskDomains: [],
    roleCategories: [],
    uiImpact: 'no',
    architectureImpact: 'no',
    evidence: [
      { field: 'intent', quote: taskText, rationale: 'explicit implementation request' },
      { field: 'mutation', quote: taskText, rationale: 'changes product behavior' },
      { field: 'scope', quote: taskText, rationale: 'explicit multi-module scope' },
      { field: 'risk', quote: taskText, rationale: 'ordinary business feature change' },
      { field: 'clarity', quote: taskText, rationale: 'clear feature and audit task' },
      { field: 'uiImpact', quote: taskText, rationale: 'no UI changes requested' },
      { field: 'architectureImpact', quote: taskText, rationale: 'no architecture change requested' },
    ],
    uncertainties: [],
  };
  const routed = planTask(root, {
    text: taskText,
    paths: ['src/index.mjs'],
    assessment,
    home,
    env: { HOME: home },
  });
  assert.ok(routed.localSkills.availableCount >= 2);
  assert.equal(routed.localSkills.recommended.find((entry) => entry.id === 'task-team')?.entryPath, taskTeamPath);
  assert.equal(routed.localSkills.recommended.find((entry) => entry.id === 'openapi-audit')?.entryPath, customToolPath);
  assert.ok(routed.localSkills.missingCompanions.some((entry) => entry.id === 'professional-testing'));

  // team --guide prints live local path when present and clean install hint when absent
  const guideWithSkill = runCli(['team', '--guide'], { cwd: root, env: { HOME: home, USERPROFILE: home } });
  assert.equal(guideWithSkill.status, 0, guideWithSkill.stderr);
  assert.equal(guideWithSkill.stdout.trimEnd().split('\n').at(-1), taskTeamPath);

  const guideWithoutSkill = runCli(['team', '--guide', '--locale', 'zh-CN'], { cwd: root, env: { HOME: emptyHome, USERPROFILE: emptyHome } });
  assert.equal(guideWithoutSkill.status, 0, guideWithoutSkill.stderr);
  assert.match(guideWithoutSkill.stdout, /https:\/\/github\.com\/yumarea\/task-team/);

  // config init reports localSkills dynamically
  const cfgOut = path.join(root, 'aicg.config.json');
  const cfgInit = runCli(['config', 'init', root, '--output', 'aicg.config.json', '--yes', '--json'], { env: { HOME: home, USERPROFILE: home } });
  assert.equal(cfgInit.status, 0, cfgInit.stderr);
  const cfgPayload = JSON.parse(cfgInit.stdout);
  assert.ok(cfgPayload.localSkills.availableIds.includes('task-team'));
  assert.ok(cfgPayload.localSkills.availableIds.includes('openapi-audit'));
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(cfgOut, 'utf8')), 'optionalSkills'), false);

  // config open /api/bootstrap exposes localSkills without optionalSkills
  const { child, ready, closed } = startConfigServer(root, stateHome, { HOME: home, USERPROFILE: home });
  try {
    const url = await ready;
    const html = await (await fetch(url)).text();
    assert.match(html, /id="local-skills"/);
    assert.equal(html.includes('id="optional-skills"'), false);
    const token = html.match(/name="aicg-session" content="([a-f0-9]+)"/)[1];
    const boot = await (await fetch(new URL('api/bootstrap', url), { headers: { 'x-aicg-session': token } })).json();
    assert.ok(boot.localSkills.discoveredCount >= 2);
    assert.equal(boot.localSkills.companions.find((entry) => entry.id === 'task-team').status, 'available');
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

test('legacy repositories with previously bundled skills keep prune authority and preserve manual user skills', (context) => {
  const root = tempDir(context, 'aicg-legacy-prune-');
  const scan = scanProject(root);
  const config = validateConfig({
    ...defaultConfig(scan),
    clients: ['codex'],
    optionalSkills: ['release-acceptance'],
  });
  const artifacts = buildArtifacts(config, scan);
  const legacyCanonical = 'docs/ai/skills/task-team/SKILL.md';
  const legacyAdapter = '.agents/skills/task-team/SKILL.md';
  const legacyCanonicalContent = '---\nname: task-team\ndescription: Legacy bundled copy.\n---\n# Legacy\n';
  const legacyAdapterContent = '---\nname: task-team\ndescription: Legacy adapter.\n---\nRead `docs/ai/skills/task-team/SKILL.md`.\n';

  const legacyArtifacts = [
    ...artifacts,
    { path: legacyCanonical, ownership: 'full', kind: 'task-team-skill-file', source: 'asset:task-team', content: legacyCanonicalContent },
    { path: legacyAdapter, ownership: 'full', kind: 'adapter-skill', source: legacyCanonical, content: legacyAdapterContent },
  ];
  applyArtifactPlan(root, planArtifacts(root, legacyArtifacts));

  // checkProject recognizes legacy bundled task-team as retired first-party output (warning, not unmanaged error)
  const checked = checkProject(scanProject(root));
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  assert.ok(checked.warnings.some((warning) => warning.includes('task-team') && warning.includes('sync . --prune')));

  // sync --prune --dry-run / --approve removes the legacy AICG-managed copies cleanly
  const dryPruneRun = runCli(['sync', root, '--prune', '--dry-run']);
  assert.equal(dryPruneRun.status, 0, dryPruneRun.stderr);
  const dryPrune = JSON.parse(dryPruneRun.stdout);
  assert.ok(dryPrune.operations.some((item) => item.path === legacyCanonical && item.action === 'remove-owned'));
  assert.ok(dryPrune.operations.some((item) => item.path === legacyAdapter && item.action === 'remove-owned'));

  const appliedPrune = runCli(['sync', root, '--prune', `--approve=${dryPrune.planHash}`]);
  assert.equal(appliedPrune.status, 0, appliedPrune.stderr);
  assert.equal(fs.existsSync(path.join(root, legacyCanonical)), false);
  assert.equal(fs.existsSync(path.join(root, legacyAdapter)), false);

  // Unmanaged user-installed skill at the legacy path is never removed by prune.
  const customCanonical = path.join(root, 'docs/ai/skills/task-team/SKILL.md');
  fs.mkdirSync(path.dirname(customCanonical), { recursive: true });
  fs.writeFileSync(customCanonical, legacyCanonicalContent);
  const afterManual = runCli(['sync', root, '--prune', '--dry-run']);
  assert.equal(afterManual.status, 0, afterManual.stderr);
  const afterManualPlan = JSON.parse(afterManual.stdout);
  assert.equal((afterManualPlan.operations ?? []).some((item) => item.path === legacyCanonical && item.action === 'remove-owned'), false);
  assert.equal(sha256(fs.readFileSync(customCanonical, 'utf8')), sha256(legacyCanonicalContent));
});

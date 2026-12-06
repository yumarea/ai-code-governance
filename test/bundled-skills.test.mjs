import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BUNDLED_SKILL_LOCALES,
  computeBundledSkillTreeSha256,
  loadBundledSkillFiles,
  loadBundledSkillsRegistry,
  optionalBundledSkillIds,
  optionalBundledSkills,
  resolveActiveBundledSkills,
  validateBundledSkillsRegistry,
  validateOptionalSkills,
} from '../src/catalogs/bundled-skills.mjs';
import { checkBundledSkills } from '../scripts/bundled-skills.mjs';
import { buildArtifacts, defaultConfig, validateConfig } from '../src/generator.mjs';
import { scanProject } from '../src/scanner.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { checkProject } from '../src/checker.mjs';
import { promptConfig, promptGuidedConfig } from '../src/cli/prompts.mjs';
import { sha256 } from '../src/shared/index.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = path.join(REPO_ROOT, 'bin/aicg.js');

function tempDir(context, prefix = 'aicg-bundled-skills-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 30000 });
}

function scriptedReadline(answers) {
  return {
    question: async () => answers.shift() ?? '',
    close() {},
  };
}

function copyRegistrySnapshotFixture(context) {
  const root = tempDir(context, 'aicg-snapshot-copy-');
  fs.mkdirSync(path.join(root, 'assets/registries'), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'assets/registries/bundled-skills-registry.json'), path.join(root, 'assets/registries/bundled-skills-registry.json'));
  fs.cpSync(path.join(REPO_ROOT, 'assets/skills'), path.join(root, 'assets/skills'), { recursive: true });
  return root;
}

function startConfigServer(root, stateHome) {
  const child = spawn(process.execPath, [CLI, 'config', 'open', root, '--no-open', '--json'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, XDG_CONFIG_HOME: stateHome },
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

test('bundled skills registry declares all 7 tiered skills with 5-locale metadata and pinned refs', () => {
  const registry = loadBundledSkillsRegistry();
  assert.equal(registry.schemaVersion, 1);
  assert.deepEqual(
    registry.skills.map((skill) => [skill.id, skill.tier, skill.when]),
    [
      ['task-team', 'required', 'always'],
      ['skill-authoring', 'required', 'always'],
      ['professional-testing', 'required', 'always'],
      ['project-memory', 'required', 'always'],
      ['brownfield-onboarding', 'required', 'existing'],
      ['release-acceptance', 'optional', 'selected'],
      ['next-ai-draw-io', 'optional', 'selected'],
    ],
  );
  assert.deepEqual(optionalBundledSkillIds(registry), ['release-acceptance', 'next-ai-draw-io']);
  for (const skill of registry.skills) {
    assert.match(skill.ref, /^[a-f0-9]{40}$/);
    assert.match(skill.treeSha256, /^[a-f0-9]{64}$/);
    assert.equal(skill.files.some((file) => /(?:^|\/)test\//.test(file)), false);
    for (const locale of BUNDLED_SKILL_LOCALES) {
      assert.ok(skill.labels[locale]?.trim(), `${skill.id} missing label for ${locale}`);
      assert.ok(skill.descriptions[locale]?.trim(), `${skill.id} missing description for ${locale}`);
    }
  }
  assert.throws(() => validateBundledSkillsRegistry({ ...registry, schemaVersion: 2 }), /schemaVersion/);
});

test('offline checkBundledSkills passes on repository and rejects drift, missing files, extra files, and symlinks', (context) => {
  const verified = checkBundledSkills();
  assert.equal(verified.ok, true);
  assert.equal(verified.count, 7);

  // Tampered snapshot file -> treeSha256 mismatch
  const tamperedRoot = copyRegistrySnapshotFixture(context);
  fs.appendFileSync(path.join(tamperedRoot, 'assets/skills/skill-authoring/SKILL.md'), '\n<!-- drift -->\n');
  assert.throws(() => checkBundledSkills({ root: tamperedRoot }), /treeSha256 mismatch/);
  assert.throws(() => loadBundledSkillFiles('skill-authoring', { root: tamperedRoot }), /tree digest mismatch/);

  // Missing whitelisted file
  const missingRoot = copyRegistrySnapshotFixture(context);
  fs.rmSync(path.join(missingRoot, 'assets/skills/project-memory/references/workflow.md'));
  assert.throws(() => checkBundledSkills({ root: missingRoot }), /missing whitelisted file/);

  // Unexpected stray file outside whitelist
  const extraRoot = copyRegistrySnapshotFixture(context);
  fs.writeFileSync(path.join(extraRoot, 'assets/skills/professional-testing/extra.txt'), 'unlisted\n');
  assert.throws(() => checkBundledSkills({ root: extraRoot }), /unexpected file not in registry files whitelist/);

  // Symbolic link inside snapshot directory
  const linkRoot = copyRegistrySnapshotFixture(context);
  const targetFile = path.join(linkRoot, 'outside.md');
  fs.writeFileSync(targetFile, 'outside\n');
  fs.symlinkSync(targetFile, path.join(linkRoot, 'assets/skills/task-team/link.md'));
  assert.throws(() => checkBundledSkills({ root: linkRoot }), /symbolic link is not allowed/);

  // computeBundledSkillTreeSha256 is order-independent on input array
  const a = computeBundledSkillTreeSha256([{ relative: 'SKILL.md', content: 'a' }, { relative: 'LICENSE', content: 'b' }]);
  const b = computeBundledSkillTreeSha256([{ relative: 'LICENSE', content: 'b' }, { relative: 'SKILL.md', content: 'a' }]);
  assert.equal(a, b);
});

test('tiered emission distinguishes greenfield vs existing repos and preserves the 3-file ordinary closure', (context) => {
  const greenfield = tempDir(context, 'aicg-tier-greenfield-');
  const greenfieldScan = scanProject(greenfield);
  const greenfieldConfig = { ...defaultConfig(greenfieldScan), clients: ['codex', 'claude-code'] };
  assert.deepEqual(greenfieldConfig.optionalSkills, []);
  const greenfieldArtifacts = buildArtifacts(greenfieldConfig, greenfieldScan);
  const greenfieldPaths = new Set(greenfieldArtifacts.map((entry) => entry.path));

  for (const id of ['task-team', 'skill-authoring', 'professional-testing', 'project-memory']) {
    assert.ok(greenfieldPaths.has(`docs/ai/skills/${id}/SKILL.md`), `greenfield missing ${id}`);
    assert.ok(greenfieldPaths.has(`.agents/skills/${id}/SKILL.md`), `greenfield missing codex adapter ${id}`);
    assert.ok(greenfieldPaths.has(`.claude/skills/${id}/SKILL.md`), `greenfield missing claude adapter ${id}`);
  }
  for (const absent of [
    'docs/ai/skills/brownfield-onboarding/SKILL.md',
    'docs/ai/skills/release-acceptance/SKILL.md',
    'docs/ai/skills/next-ai-draw-io/SKILL.md',
    'docs/ai/skills/brownfield-understanding/SKILL.md',
    'docs/ai/skills/standards/standard-skill-authoring/SKILL.md',
    'docs/ai/skills/standards/professional-testing/SKILL.md',
  ]) {
    assert.equal(greenfieldPaths.has(absent), false, `greenfield should not emit ${absent}`);
  }

  // Ordinary context closure remains strictly 3 files (AGENTS.md, context-map.yaml, 00_always.mdc)
  const contextMap = greenfieldArtifacts.find((entry) => entry.path === 'docs/ai/context-map.yaml').content;
  const ordinarySection = contextMap.slice(contextMap.indexOf('base:'), contextMap.indexOf('  behavior_change:'));
  assert.equal(ordinarySection.includes('skills/'), false);

  // Existing project with code additionally gets brownfield-onboarding
  const brownfield = tempDir(context, 'aicg-tier-brownfield-');
  fs.mkdirSync(path.join(brownfield, 'src'));
  fs.writeFileSync(path.join(brownfield, 'package.json'), JSON.stringify({ name: 'sample-app', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(brownfield, 'src/index.mjs'), 'export const ok = true;\n');
  const brownfieldScan = scanProject(brownfield);
  const brownfieldConfig = {
    ...defaultConfig(brownfieldScan),
    clients: ['codex'],
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  const brownfieldPaths = new Set(buildArtifacts(brownfieldConfig, brownfieldScan).map((entry) => entry.path));
  assert.ok(brownfieldPaths.has('docs/ai/skills/brownfield-onboarding/SKILL.md'));
  assert.ok(brownfieldPaths.has('.agents/skills/brownfield-onboarding/SKILL.md'));
  assert.equal(brownfieldPaths.has('docs/ai/skills/brownfield-understanding/SKILL.md'), false);
  assert.deepEqual(
    resolveActiveBundledSkills({ existingDevelopment: true, optionalSkills: [] }).map((item) => item.id),
    ['task-team', 'skill-authoring', 'professional-testing', 'project-memory', 'brownfield-onboarding'],
  );
});

test('optionalSkills validates strictly, projects selected optional skills, and passes checkProject', (context) => {
  const root = tempDir(context, 'aicg-optional-skills-');
  const scan = scanProject(root);
  const base = { ...defaultConfig(scan), clients: ['codex', 'cursor'] };

  assert.throws(() => validateOptionalSkills('release-acceptance'), /must be an array/);
  assert.throws(() => validateOptionalSkills(['release-acceptance', 'release-acceptance']), /duplicate/);
  assert.throws(() => validateOptionalSkills(['unknown-skill']), /Unsupported optional Skill/);
  assert.throws(() => validateOptionalSkills(['task-team']), /required and managed automatically/);
  assert.throws(() => validateConfig({ ...base, optionalSkills: ['skill-authoring'] }), /required and managed automatically/);

  const selectedConfig = validateConfig({ ...base, optionalSkills: ['release-acceptance', 'next-ai-draw-io'] });
  const artifacts = buildArtifacts(selectedConfig, scan);
  const byPath = new Map(artifacts.map((entry) => [entry.path, entry]));
  assert.ok(byPath.has('docs/ai/skills/release-acceptance/SKILL.md'));
  assert.ok(byPath.has('docs/ai/skills/release-acceptance/assets/release-evidence-template.json'));
  assert.ok(byPath.has('.agents/skills/release-acceptance/SKILL.md'));
  assert.ok(byPath.has('docs/ai/skills/next-ai-draw-io/SKILL.md'));
  assert.ok(byPath.has('docs/ai/skills/next-ai-draw-io/LICENSE'));
  assert.equal(byPath.has('docs/ai/skills/next-ai-draw-io/UPSTREAM.md'), false);
  assert.ok(byPath.has('.agents/skills/next-ai-draw-io/SKILL.md'));

  const contextMap = byPath.get('docs/ai/context-map.yaml').content;
  const releaseBlock = contextMap.slice(contextMap.indexOf('  release:'));
  assert.match(releaseBlock, /docs\/ai\/skills\/release-acceptance\/SKILL\.md/);

  applyArtifactPlan(root, planArtifacts(root, artifacts));
  const checkResult = checkProject(scanProject(root));
  assert.equal(checkResult.ok, true, JSON.stringify(checkResult.errors));
  assert.deepEqual(checkResult.errors, []);
});

test('config init, interactive prompts, and config open UI render optionalSkills dynamically without preselecting', async (context) => {
  const root = tempDir(context, 'aicg-optional-ui-');
  const initRes = runCli(['config', 'init', root, '--yes', '--json']);
  assert.equal(initRes.status, 0, initRes.stderr);
  const initPayload = JSON.parse(initRes.stdout);
  assert.equal(initPayload.availableOptionalSkills.length, 2);
  assert.deepEqual(initPayload.availableOptionalSkills.map((entry) => entry.id), ['release-acceptance', 'next-ai-draw-io']);
  const generatedConfig = JSON.parse(fs.readFileSync(path.join(root, 'aicg.config.json'), 'utf8'));
  assert.deepEqual(generatedConfig.optionalSkills, []);

  // Guided and full interactive prompts select optional skills when chosen
  const scan = scanProject(root);
  const guided = await promptGuidedConfig(scan, defaultConfig(scan), {
    locale: 'en',
    readline: scriptedReadline(['1', '', '1', '', '1', '', '1', '1,2']),
  });
  assert.deepEqual(guided.optionalSkills, ['release-acceptance', 'next-ai-draw-io']);

  const full = await promptConfig(scan, defaultConfig(scan), {
    locale: 'zh-CN',
    readline: scriptedReadline(['1', '', '1', '', '', '', '', 'n', 'n', 'n', 'n', '', '', 'n', '2']),
  });
  assert.deepEqual(full.optionalSkills, ['next-ai-draw-io']);

  // Loopback config UI serves 5-locale metadata and applies selected optionalSkills
  const stateHome = tempDir(context, 'aicg-web-optional-state-');
  const { child, ready, closed } = startConfigServer(root, stateHome);
  try {
    const url = await ready;
    const html = await (await fetch(url, { headers: { 'accept-language': 'ja-JP' } })).text();
    assert.match(html, /id="optional-skills"/);
    const token = html.match(/name="aicg-session" content="([a-f0-9]+)"/)[1];
    const request = async (route, body) => {
      const response = await fetch(new URL(`api/${route}`, url), {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'x-aicg-session': token,
          'accept-language': 'ja-JP',
          ...(body === undefined ? {} : { origin: url.slice(0, -1), 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, value: await response.json() };
    };
    const boot = await request('bootstrap');
    assert.equal(boot.status, 200);
    assert.deepEqual(boot.value.template.optionalSkills, []);
    assert.equal(boot.value.optionalSkills.length, optionalBundledSkills().length);
    const drawio = boot.value.optionalSkills.find((entry) => entry.id === 'next-ai-draw-io');
    assert.ok(drawio.permissions.includes('local-mcp'));
    assert.deepEqual(drawio.externalDependencies, ['@next-ai-drawio/mcp-server@0.4.1']);
    for (const locale of BUNDLED_SKILL_LOCALES) {
      assert.ok(drawio.labels[locale]);
      assert.ok(drawio.descriptions[locale]);
    }
    const updated = { ...boot.value.template, stacks: ['generic-unknown'], optionalSkills: ['release-acceptance'] };
    const saved = await request('save', { config: updated, expectedSha: boot.value.sha });
    assert.equal(saved.status, 200, JSON.stringify(saved.value));
    const preview = await request('preview', {});
    assert.equal(preview.status, 200, JSON.stringify(preview.value));
    assert.ok(preview.value.files.some((file) => file.path === 'docs/ai/skills/release-acceptance/SKILL.md'));
    const applied = await request('apply', { planHash: preview.value.planHash });
    assert.equal(applied.status, 200, JSON.stringify(applied.value));
    assert.ok(fs.existsSync(path.join(root, 'docs/ai/skills/release-acceptance/SKILL.md')));
    assert.ok(fs.existsSync(path.join(root, '.agents/skills/release-acceptance/SKILL.md')));
    await request('close', {});
  } finally {
    child.kill();
    await closed;
  }
});

test('retired overlapping skills survive ordinary sync zero-delete and prune cleanly with exact planHash approval', (context) => {
  const root = tempDir(context, 'aicg-gentle-retire-');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'legacy-member', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(root, 'src/app.mjs'), 'export const ready = true;\n');

  const initConfig = path.join(tempDir(context, 'aicg-retire-cfg-'), 'config.json');
  fs.writeFileSync(initConfig, JSON.stringify({
    clients: ['codex'],
    stacks: ['generic-unknown'],
    artifactLanguage: 'en',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' },
  }));
  const init = runCli(['init', root, '--yes', '--config', initConfig, '--no-assist']);
  assert.equal(init.status, 0, init.stderr);

  // Inject the 3 replaced dynamic skills + their Codex adapters as a legacy template left behind
  const manifestPath = path.join(root, '.ai-governance/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const legacyArtifacts = [
    {
      path: 'docs/ai/skills/standards/standard-skill-authoring/SKILL.md',
      ownership: 'full',
      kind: 'technical-standard-skill',
      source: 'technical-standard-registry',
      content: '---\nname: standard-skill-authoring\ndescription: Legacy authoring\n---\n\n# Legacy authoring\n',
    },
    {
      path: '.agents/skills/standard-standard-skill-authoring/SKILL.md',
      ownership: 'full',
      kind: 'technical-standard-adapter-skill',
      source: 'docs/ai/skills/standards/standard-skill-authoring/SKILL.md',
      content: '---\nname: standard-skill-authoring\ndescription: Legacy authoring\n---\n\nRead the complete Skill at `docs/ai/skills/standards/standard-skill-authoring/SKILL.md`.\n',
    },
    {
      path: 'docs/ai/skills/standards/professional-testing/SKILL.md',
      ownership: 'full',
      kind: 'technical-standard-skill',
      source: 'technical-standard-registry',
      content: '---\nname: professional-testing\ndescription: Legacy testing\n---\n\n# Legacy testing\n',
    },
    {
      path: '.agents/skills/standard-professional-testing/SKILL.md',
      ownership: 'full',
      kind: 'technical-standard-adapter-skill',
      source: 'docs/ai/skills/standards/professional-testing/SKILL.md',
      content: '---\nname: professional-testing\ndescription: Legacy testing\n---\n\nRead the complete Skill at `docs/ai/skills/standards/professional-testing/SKILL.md`.\n',
    },
    {
      path: 'docs/ai/skills/brownfield-understanding/SKILL.md',
      ownership: 'full',
      kind: 'brownfield-understanding-skill',
      source: 'repository-code-scan',
      content: '---\nname: brownfield-understanding\ndescription: Legacy brownfield\n---\n\n# Legacy brownfield\n',
    },
    {
      path: '.agents/skills/brownfield-understanding/SKILL.md',
      ownership: 'full',
      kind: 'brownfield-understanding-adapter-skill',
      source: 'docs/ai/skills/brownfield-understanding/SKILL.md',
      content: '---\nname: brownfield-understanding\ndescription: Legacy brownfield\n---\n\nRead the complete Skill at `docs/ai/skills/brownfield-understanding/SKILL.md`.\n',
    },
  ];
  for (const item of legacyArtifacts) {
    fs.mkdirSync(path.dirname(path.join(root, item.path)), { recursive: true });
    fs.writeFileSync(path.join(root, item.path), item.content);
    manifest.files.push({ path: item.path, ownership: item.ownership, kind: item.kind, source: item.source, sha256: sha256(item.content) });
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  // Ordinary sync is zero-delete: keeps all 6 legacy artifacts while keeping new bundled skills intact
  const syncPlain = runCli(['sync', root]);
  assert.equal(syncPlain.status, 0, `${syncPlain.stdout}\n${syncPlain.stderr}`);
  for (const item of legacyArtifacts) {
    assert.ok(fs.existsSync(path.join(root, item.path)), `ordinary sync must retain ${item.path}`);
  }
  const checkAfterSync = JSON.parse(runCli(['check', root, '--json']).stdout);
  assert.equal(checkAfterSync.ok, true, JSON.stringify(checkAfterSync.errors));
  assert.ok(checkAfterSync.warnings.some((warning) => /no longer selected|from an earlier template/.test(warning)));

  // Explicit prune preview + exact planHash approval removes the 6 retired artifacts cleanly
  const prunePreview = runCli(['sync', root, '--prune', '--dry-run']);
  assert.equal(prunePreview.status, 0, `${prunePreview.stdout}\n${prunePreview.stderr}`);
  const previewJson = JSON.parse(prunePreview.stdout);
  assert.match(previewJson.planHash, /^[a-f0-9]{64}$/);
  for (const item of legacyArtifacts) {
    assert.ok(previewJson.operations.some((op) => op.path === item.path && op.action === 'remove-owned'), `prune preview missing ${item.path}`);
  }

  const pruneApplied = runCli(['sync', root, '--prune', '--approve', previewJson.planHash]);
  assert.equal(pruneApplied.status, 0, `${pruneApplied.stdout}\n${pruneApplied.stderr}`);
  for (const item of legacyArtifacts) {
    assert.equal(fs.existsSync(path.join(root, item.path)), false, `prune must remove ${item.path}`);
  }
  const checkAfterPrune = JSON.parse(runCli(['check', root, '--json']).stdout);
  assert.equal(checkAfterPrune.ok, true, JSON.stringify(checkAfterPrune.errors));
  assert.equal(checkAfterPrune.warnings.some((warning) => /standard-skill-authoring|brownfield-understanding|standards\/professional-testing/.test(warning)), false);
});

test('deselecting an optional skill retains on ordinary sync and prunes on exact approval', (context) => {
  const root = tempDir(context, 'aicg-optional-prune-');
  const configPath = path.join(tempDir(context, 'aicg-optional-cfg-'), 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    clients: ['codex'],
    stacks: ['generic-unknown'],
    artifactLanguage: 'en',
    optionalSkills: ['release-acceptance'],
  }));
  const init = runCli(['init', root, '--yes', '--config', configPath, '--no-assist']);
  assert.equal(init.status, 0, init.stderr);
  assert.ok(fs.existsSync(path.join(root, 'docs/ai/skills/release-acceptance/SKILL.md')));
  assert.ok(fs.existsSync(path.join(root, '.agents/skills/release-acceptance/SKILL.md')));

  // Deselect release-acceptance in config and update without --prune
  fs.writeFileSync(configPath, JSON.stringify({
    clients: ['codex'],
    stacks: ['generic-unknown'],
    artifactLanguage: 'en',
    optionalSkills: [],
  }));
  const reinit = runCli(['init', root, '--yes', '--config', configPath, '--no-assist']);
  assert.equal(reinit.status, 0, reinit.stderr);
  assert.ok(fs.existsSync(path.join(root, 'docs/ai/skills/release-acceptance/SKILL.md')), 'ordinary update keeps deselected optional skill');

  // Prune removes deselected optional skill cleanly
  const preview = JSON.parse(runCli(['sync', root, '--prune', '--dry-run']).stdout);
  assert.ok(preview.operations.some((op) => op.path === 'docs/ai/skills/release-acceptance/SKILL.md' && op.action === 'remove-owned'));
  const pruned = runCli(['sync', root, '--prune', '--approve', preview.planHash]);
  assert.equal(pruned.status, 0, `${pruned.stdout}\n${pruned.stderr}`);
  assert.equal(fs.existsSync(path.join(root, 'docs/ai/skills/release-acceptance/SKILL.md')), false);
  assert.equal(fs.existsSync(path.join(root, '.agents/skills/release-acceptance/SKILL.md')), false);
  const checked = JSON.parse(runCli(['check', root, '--json']).stdout);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
});

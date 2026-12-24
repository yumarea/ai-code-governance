import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanProject } from '../src/scanner.mjs';
import { detectSurfaceSignals } from '../src/modules/repository/index.mjs';
import { doctor } from '../src/doctor.mjs';
import { renderConfigurationPage } from '../assets/config-ui/locale.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = path.join(REPO_ROOT, 'bin/aicg.js');

function tempDir(context, prefix = 'aicg-remediation-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFiles(root, map) {
  for (const [rel, content] of Object.entries(map)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

function runCli(args, { cwd = REPO_ROOT, env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, ...env },
  });
}

function runGit(root, args) {
  const res = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10000 });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res;
}

function initGitRepo(root) {
  runGit(root, ['init']);
  runGit(root, ['config', 'user.email', 'test@example.invalid']);
  runGit(root, ['config', 'user.name', 'Test Runner']);
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'initial']);
}

test('JAVA-01: detects pure Maven, Gradle, and Gradle Kotlin DSL libraries while rejecting fragments, empty Gradle, Android, and cross-module noise', (context) => {
  // 1. Pure Maven library (no Spring/Quarkus/Micronaut)
  const mavenRoot = tempDir(context, 'java-maven-');
  writeFiles(mavenRoot, {
    'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>util-lib</artifactId><version>1.0.0</version></project>',
    'src/main/java/com/example/Strings.java': 'package com.example;\npublic final class Strings {}\n',
  });
  const mavenScan = scanProject(mavenRoot, { probeEnvironment: false });
  assert.deepEqual(mavenScan.stacks.map((s) => s.id), ['backend-java']);
  assert.ok(mavenScan.commands.some((c) => c.command === 'mvn test' || c.command === 'mvn.cmd test'));

  // 2. Malformed or commented-out POM must not classify as backend-java
  const badPomRoot = tempDir(context, 'java-bad-pom-');
  writeFiles(badPomRoot, {
    'pom.xml': '<!-- <project><artifactId>fake</artifactId></project> -->\n<dependency>spring-boot</dependency>\n',
  });
  assert.deepEqual(scanProject(badPomRoot, { probeEnvironment: false }).stacks.map((s) => s.id), ['generic-unknown']);

  // 3. Gradle Groovy JVM project
  const gradleRoot = tempDir(context, 'java-gradle-');
  writeFiles(gradleRoot, {
    'build.gradle': "plugins {\n  id 'java-library'\n}\n",
    'gradlew': '#!/bin/sh\nexit 0\n',
  });
  assert.deepEqual(scanProject(gradleRoot, { probeEnvironment: false }).stacks.map((s) => s.id), ['backend-java']);

  // 4. Gradle Kotlin DSL JVM project
  const ktsRoot = tempDir(context, 'java-kts-');
  writeFiles(ktsRoot, {
    'build.gradle.kts': 'plugins {\n  kotlin("jvm") version "2.0.0"\n}\n',
    'src/main/kotlin/App.kt': 'fun main() {}\n',
  });
  assert.deepEqual(scanProject(ktsRoot, { probeEnvironment: false }).stacks.map((s) => s.id), ['backend-java']);

  // 5. Empty Gradle file without JVM evidence must NOT classify as backend-java
  const emptyGradle = tempDir(context, 'java-empty-gradle-');
  writeFiles(emptyGradle, {
    'build.gradle': '// empty build file\n',
  });
  assert.deepEqual(scanProject(emptyGradle, { probeEnvironment: false }).stacks.map((s) => s.id), ['generic-unknown']);

  // 6. Android Gradle project stays platform-android and does not fall back to backend-java
  const androidRoot = tempDir(context, 'java-android-');
  writeFiles(androidRoot, {
    'build.gradle': 'plugins { id "com.android.application" }\ndependencies { implementation "com.android.application:gradle:8.0.0" }\n',
    'src/main/AndroidManifest.xml': '<manifest package="com.example.app" />',
    'src/main/java/com/example/MainActivity.java': 'package com.example;\npublic class MainActivity {}\n',
  });
  assert.deepEqual(scanProject(androidRoot, { probeEnvironment: false }).stacks.map((s) => s.id), ['platform-android']);

  // 7. Multi-module isolation: empty build.gradle in mod-a must not borrow Java source from mod-b (which is a Rust crate with a stray .java test fixture)
  const multiRoot = tempDir(context, 'java-multi-');
  writeFiles(multiRoot, {
    'mod-a/build.gradle': 'tasks.register("noop") {}\n',
    'mod-b/Cargo.toml': '[package]\nname = "mod-b"\nversion = "0.1.0"\n',
    'mod-b/fixtures/Sample.java': 'class Sample {}\n',
  });
  const multiStacks = scanProject(multiRoot, { probeEnvironment: false }).stacks.map((s) => s.id);
  assert.ok(multiStacks.includes('platform-rust'));
  assert.equal(multiStacks.includes('backend-java'), false);
});

test('JAVA-01: surface-browser-ui denoises static Maven site, docs, and Javadoc reports (including embedded DOM scripts) while preserving real frontend apps', (context) => {
  const staticRepo = tempDir(context, 'surface-static-');
  writeFiles(staticRepo, {
    'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>org.example</groupId><artifactId>demo</artifactId></project>',
    'src/main/java/org/example/Demo.java': 'package org.example;\npublic class Demo {}\n',
    'src/site/resources/clirr-report.html': '<html><body>Report</body></html>',
    'src/site/resources/report.js': 'document.querySelector("#report"); window.location.hash = "#top";',
    'javadoc/index.html': '<html><body>Javadoc</body></html>',
    'javadoc/script.js': 'document.getElementById("navbar");',
    'docs/guide.html': '<html><body>Static doc</body></html>',
  });
  const staticScan = scanProject(staticRepo, { probeEnvironment: false });
  assert.equal(detectSurfaceSignals(staticScan).some((sig) => sig.id === 'surface-browser-ui'), false);

  // Real frontend app living under site/ or docs/ IS still detected
  const realFrontendInSite = tempDir(context, 'surface-real-site-');
  writeFiles(realFrontendInSite, {
    'site/package.json': JSON.stringify({ name: 'docs-app', dependencies: { vue: '^3.5.0' }, scripts: { dev: 'vite' } }),
    'site/vite.config.ts': 'export default {};\n',
    'site/index.html': '<html><body><div id="app"></div></body></html>',
    'site/src/main.ts': 'document.getElementById("app");\n',
  });
  const realScan = scanProject(realFrontendInSite, { probeEnvironment: false });
  assert.equal(detectSurfaceSignals(realScan).some((sig) => sig.id === 'surface-browser-ui'), true);
});

test('RAT-01: detects active vs pluginManagement-only Apache RAT and enforces governanceTracking tracked/gitignored rules', (context) => {
  // 1. pluginManagement-only POM -> potential risk, not active
  const pmOnly = tempDir(context, 'rat-pm-only-');
  writeFiles(pmOnly, {
    'pom.xml': `<project>
      <modelVersion>4.0.0</modelVersion>
      <groupId>com.example</groupId>
      <artifactId>pm-only</artifactId>
      <build>
        <pluginManagement>
          <plugins>
            <plugin><groupId>org.apache.rat</groupId><artifactId>apache-rat-plugin</artifactId></plugin>
          </plugins>
        </pluginManagement>
      </build>
    </project>`,
    'src/main/java/com/example/App.java': 'package com.example;\npublic class App {}\n',
  });
  initGitRepo(pmOnly);
  const pmInit = runCli(['config', 'init', pmOnly, '--yes', '--json']);
  assert.equal(pmInit.status, 0, pmInit.stderr);
  const pmPayload = JSON.parse(pmInit.stdout);
  assert.equal(pmPayload.governanceTracking, 'tracked');
  assert.equal(pmPayload.licenseGates.detected, true);
  assert.equal(pmPayload.licenseGates.hasActiveGate, false);
  assert.match(pmPayload.compatibilityWarnings[0], /pluginManagement/);

  // 2. Active RAT POM + pre-existing & git-tracked docs + gitignored lifecycle
  const ratRepo = tempDir(context, 'rat-active-');
  writeFiles(ratRepo, {
    'pom.xml': `<project>
      <modelVersion>4.0.0</modelVersion>
      <parent><groupId>org.apache.commons</groupId><artifactId>commons-parent</artifactId><version>78</version></parent>
      <artifactId>sample-rat</artifactId>
      <build>
        <defaultGoal>clean verify apache-rat:check</defaultGoal>
        <pluginManagement>
          <plugins>
            <plugin><groupId>org.apache.rat</groupId><artifactId>apache-rat-plugin</artifactId></plugin>
          </plugins>
        </pluginManagement>
      </build>
    </project>`,
    'AGENTS.md': '<!-- Licensed under Apache-2.0 -->\n# Existing Project AGENTS\n',
    'docs/existing-guide.md': '# Existing project doc\n',
    '.gitignore': 'target/\n',
    'src/main/java/org/example/Util.java': 'package org.example;\npublic class Util {}\n',
  });
  initGitRepo(ratRepo);

  // Also add an untracked user-created doc under docs/ai-notes.md or docs/development/user-note.md before AICG runs
  writeFiles(ratRepo, {
    'docs/development/user-preexisting.md': '# Pre-existing untracked user doc\n',
  });

  // Doctor reports active compatibility-risk before gitignored is configured
  const docBefore = doctor(scanProject(ratRepo));
  assert.ok(docBefore.preflight.diagnostics.some((d) => d.id === 'license-header-gate' && d.status === 'compatibility-risk'));

  // Invalid --governance-tracking value fails with exit code 2
  const badFlag = runCli(['config', 'init', ratRepo, '--governance-tracking', 'invalid', '--yes', '--json']);
  assert.equal(badFlag.status, 2);

  // Explicit --governance-tracking gitignored
  const cfgInit = runCli(['config', 'init', ratRepo, '--governance-tracking', 'gitignored', '--yes', '--json']);
  assert.equal(cfgInit.status, 0, cfgInit.stderr);
  const cfgJson = JSON.parse(fs.readFileSync(path.join(ratRepo, 'aicg.config.json'), 'utf8'));
  assert.equal(cfgJson.governanceTracking, 'gitignored');

  const applied = runCli(['init', ratRepo, '--clients', 'codex,claude-code', '--config', path.join(ratRepo, 'aicg.config.json'), '--yes', '--no-assist']);
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);

  const gitignore1 = fs.readFileSync(path.join(ratRepo, '.gitignore'), 'utf8');
  assert.match(gitignore1, /# ai-code-governance:local-output:start/);
  assert.match(gitignore1, /# ai-code-governance:local-governance:start/);
  assert.match(gitignore1, /^\/CLAUDE\.md$/m);
  assert.match(gitignore1, /^\/docs\/WORKFLOW\.md$/m);
  assert.match(gitignore1, /^\/docs\/ai\/context-map\.yaml$/m);
  assert.match(gitignore1, /^\/docs\/ai\/policies\/00_always\.mdc$/m);
  // Forbidden broad directory rules and pre-existing / git-tracked files must NEVER appear
  assert.doesNotMatch(gitignore1, /^\/docs\/?$/m);
  assert.doesNotMatch(gitignore1, /^\/docs\/ai\/?(?:\*\*)?$/m);
  assert.doesNotMatch(gitignore1, /existing-guide\.md/);
  assert.doesNotMatch(gitignore1, /user-preexisting\.md/);
  assert.doesNotMatch(gitignore1, /AGENTS\.md/);

  // Two consecutive syncs are completely idempotent
  const parseLeadingJson = (text) => JSON.parse(text.slice(0, text.lastIndexOf('}') + 1));
  const sync1 = parseLeadingJson(runCli(['sync', ratRepo]).stdout);
  const sync2 = parseLeadingJson(runCli(['sync', ratRepo]).stdout);
  assert.deepEqual(sync1.changed, []);
  assert.deepEqual(sync2.changed, []);
  assert.equal(fs.readFileSync(path.join(ratRepo, '.gitignore'), 'utf8'), gitignore1);

  // Modifying a user-owned seed file removes ONLY that seed file from local-governance ignore on sync and preserves content
  const seedRel = 'docs/ai/policies/00_always.mdc';
  const seedAbs = path.join(ratRepo, seedRel);
  const customizedSeed = `${fs.readFileSync(seedAbs, 'utf8')}\n10. Project-specific custom rule added by owner.\n`;
  fs.writeFileSync(seedAbs, customizedSeed, 'utf8');

  const syncAfterSeedEdit = runCli(['sync', ratRepo]);
  assert.equal(syncAfterSeedEdit.status, 0, syncAfterSeedEdit.stderr);
  const syncSeedPayload = parseLeadingJson(syncAfterSeedEdit.stdout);
  assert.deepEqual(syncSeedPayload.unignoredModifiedSeeds, [seedRel]);
  assert.ok(syncSeedPayload.warnings.some((w) => w.includes(seedRel)));
  assert.equal(fs.readFileSync(seedAbs, 'utf8'), customizedSeed);
  const gitignoreAfterSeedEdit = fs.readFileSync(path.join(ratRepo, '.gitignore'), 'utf8');
  assert.doesNotMatch(gitignoreAfterSeedEdit, /^\/docs\/ai\/policies\/00_always\.mdc$/m);
  assert.match(gitignoreAfterSeedEdit, /^\/docs\/WORKFLOW\.md$/m);

  // Check passes cleanly after sync
  const checkAfterSeed = runCli(['check', ratRepo, '--enforce', '--json']);
  assert.equal(checkAfterSeed.status, 0, checkAfterSeed.stdout);

  // Switching back to tracked removes # ai-code-governance:local-governance block while keeping all governance files intact
  cfgJson.governanceTracking = 'tracked';
  fs.writeFileSync(path.join(ratRepo, 'aicg.config.json'), `${JSON.stringify(cfgJson, null, 2)}\n`, 'utf8');
  const dryBack = runCli(['init', ratRepo, '--config', path.join(ratRepo, 'aicg.config.json'), '--yes', '--no-assist', '--dry-run']);
  assert.equal(dryBack.status, 0, dryBack.stderr);
  const backHash = dryBack.stdout.match(/"planHash":\s*"([a-f0-9]{64})"/)[1];
  const switchBack = runCli(['init', ratRepo, '--config', path.join(ratRepo, 'aicg.config.json'), '--yes', '--no-assist', `--approve=${backHash}`]);
  assert.equal(switchBack.status, 0, `${switchBack.stdout}\n${switchBack.stderr}`);
  const gitignoreTracked = fs.readFileSync(path.join(ratRepo, '.gitignore'), 'utf8');
  assert.match(gitignoreTracked, /# ai-code-governance:local-output:start/);
  assert.doesNotMatch(gitignoreTracked, /# ai-code-governance:local-governance:start/);
  assert.equal(fs.existsSync(path.join(ratRepo, 'docs/WORKFLOW.md')), true);
  assert.equal(fs.readFileSync(seedAbs, 'utf8'), customizedSeed);
});

test('config-ui renders governance-tracking and compatibility notices across all 5 supported UI locales', async (context) => {
  const template = fs.readFileSync(path.join(REPO_ROOT, 'assets/config-ui/index.html'), 'utf8');
  for (const locale of ['en', 'zh-CN', 'ja', 'ko', 'fr']) {
    const rendered = renderConfigurationPage(template, locale);
    assert.doesNotMatch(rendered, /\{\{[a-z0-9-]+\}\}/, `untranslated template token in ${locale}`);
    assert.match(rendered, /id="governance-tracking"/);
    assert.match(rendered, /id="edition-provider-notice"/);
    assert.match(rendered, /id="rat-compatibility-notice"/);
  }

  // Verify live /api/bootstrap, /api/save, /api/preview round-trip for governanceTracking & licenseGates
  const root = tempDir(context, 'web-rat-');
  const stateHome = tempDir(context, 'web-state-');
  writeFiles(root, {
    'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>org.example</groupId><artifactId>demo</artifactId><build><defaultGoal>clean verify apache-rat:check</defaultGoal></build></project>',
    'src/main/java/org/example/App.java': 'package org.example;\npublic class App {}\n',
  });
  initGitRepo(root);

  const child = spawn(process.execPath, [CLI, 'config', 'open', root, '--no-open', '--json'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, XDG_CONFIG_HOME: stateHome },
  });
  const url = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`timeout: ${out}`)), 15000);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const line = out.split('\n').find((l) => l.startsWith('{"url"'));
      if (line) { clearTimeout(timer); resolve(JSON.parse(line).url); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`exit ${code}: ${out}`)); });
  });
  try {
    const html = await (await fetch(url)).text();
    const token = html.match(/name="aicg-session" content="([a-f0-9]+)"/)[1];
    const req = async (route, body) => {
      const r = await fetch(new URL(`api/${route}`, url), {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-aicg-session': token, ...(body === undefined ? {} : { origin: url.slice(0, -1), 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: r.status, value: await r.json() };
    };
    const boot = await req('bootstrap');
    assert.equal(boot.status, 200);
    assert.equal(boot.value.template.edition, 'basic');
    assert.equal(boot.value.template.governanceTracking, 'tracked');
    assert.equal(boot.value.licenseGates.detected, true);
    assert.equal(boot.value.licenseGates.hasActiveGate, true);
    assert.ok(boot.value.advancedProvider);

    const nextCfg = { ...boot.value.template, governanceTracking: 'gitignored' };
    const saved = await req('save', { config: nextCfg, expectedSha: boot.value.sha });
    assert.equal(saved.status, 200);
    const preview = await req('preview', {});
    assert.equal(preview.status, 200);
    assert.equal(preview.value.conflicts.length, 0);
    const reopen = await req('bootstrap');
    assert.equal(reopen.value.template.governanceTracking, 'gitignored');
  } finally {
    child.kill();
  }
});

test('R3 remediation: Maven root/CDATA/anti-splice command guards, associated interactive doc apps, and CLI doctor gitignored re-localization', (context) => {
  const negativePomFixtures = [
    ['dependency', '<dependency>spring-boot</dependency>'],
    ['comment', '<!-- <project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>sum</artifactId><version>1</version></project> -->'],
    ['wrong-root', '<wrapper><project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>sum</artifactId><version>1</version></project></wrapper>'],
    ['cdata', '<sample><![CDATA[<project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>sum</artifactId><version>1</version></project>]]></sample>'],
    ['separate-fragments', '<project></project><artifactId>other</artifactId>'],
    ['anti-splice', '<pro<!-- gap -->ject><modelVersion>4.0.0</modelVersion><artifactId>sum</artifactId></pro<!-- gap -->ject>'],
  ];
  for (const [id, pomXml] of negativePomFixtures) {
    const dir = tempDir(context, `r3-neg-pom-${id}-`);
    writeFiles(dir, { 'pom.xml': pomXml });
    const scan = scanProject(dir, { probeEnvironment: false });
    assert.deepEqual(scan.stacks.map((s) => s.id), ['generic-unknown'], `${id} must not detect backend-java`);
    assert.equal(
      scan.commands.some((cmd) => cmd.source === 'pom.xml' || /\bmvn(?:\.cmd)?\s+test\b/.test(cmd.command ?? '')),
      false,
      `${id} must not recommend mvn test`,
    );
  }

  // Positive Maven POM emits backend-java and mvn test
  const posPomDir = tempDir(context, 'r3-pos-pom-');
  writeFiles(posPomDir, {
    'pom.xml': '<?xml version="1.0"?>\n<!-- metadata -->\n<project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>sum</artifactId><version>1</version></project>',
    'src/main/java/demo/Sum.java': 'package demo; class Sum { int add(int a,int b){return a+b;} }',
  });
  const posScan = scanProject(posPomDir, { probeEnvironment: false });
  assert.deepEqual(posScan.stacks.map((s) => s.id), ['backend-java']);
  assert.equal(posScan.commands.some((cmd) => cmd.source === 'pom.xml'), true);

  // Associated interactive pure HTML+JS app under docs/calculator is detected as surface-browser-ui
  const interactiveDocsDir = tempDir(context, 'r3-docs-interactive-');
  writeFiles(interactiveDocsDir, {
    'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>sum</artifactId><version>1</version></project>',
    'src/main/java/demo/Sum.java': 'package demo; class Sum { int add(int a,int b){return a+b;} }',
    'docs/calculator/index.html': '<!doctype html><html><body><input id="a"><input id="b"><button id="add">Add</button><output id="total"></output><script type="module" src="./main.js"></script></body></html>',
    'docs/calculator/main.js': 'document.getElementById("add").addEventListener("click", () => { document.querySelector("#total").textContent = Number(document.querySelector("#a").value) + Number(document.querySelector("#b").value); });',
  });
  const interactiveSignals = detectSurfaceSignals(scanProject(interactiveDocsDir, { probeEnvironment: false }));
  assert.equal(interactiveSignals.some((s) => s.id === 'surface-browser-ui'), true);

  // Unlinked JS script elsewhere under docs/ must NOT trigger false-positive surface-browser-ui
  const unlinkedDocsDir = tempDir(context, 'r3-docs-unlinked-');
  writeFiles(unlinkedDocsDir, {
    'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>sum</artifactId><version>1</version></project>',
    'src/main/java/demo/Sum.java': 'package demo; class Sum { int add(int a,int b){return a+b;} }',
    'docs/report/index.html': '<!doctype html><html><body><button id="noop">Static Label</button></body></html>',
    'docs/other/unrelated.js': 'document.getElementById("noop").addEventListener("click", () => {});',
  });
  const unlinkedSignals = detectSurfaceSignals(scanProject(unlinkedDocsDir, { probeEnvironment: false }));
  assert.equal(unlinkedSignals.some((s) => s.id === 'surface-browser-ui'), false);

  // CLI doctor --json preserves governanceTracking === "gitignored" through addReadOnlyGuidance re-localization
  const ratDocDir = tempDir(context, 'r3-doctor-rat-');
  writeFiles(ratDocDir, {
    'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>org.example</groupId><artifactId>demo</artifactId><build><defaultGoal>clean verify apache-rat:check</defaultGoal></build></project>',
    'src/main/java/org/example/App.java': 'package org.example;\npublic class App {}\n',
  });
  initGitRepo(ratDocDir);
  const trackedDoc = JSON.parse(runCli(['doctor', '.', '--json'], { cwd: ratDocDir }).stdout);
  assert.equal(trackedDoc.preflight.licenseGates.governanceTracking, 'tracked');
  assert.equal(trackedDoc.preflight.diagnostics.some((d) => d.id === 'license-header-gate'), true);

  assert.equal(runCli(['config', 'init', '.', '--governance-tracking', 'gitignored', '--yes'], { cwd: ratDocDir }).status, 0);
  assert.equal(runCli(['init', '.', '--config', 'aicg.config.json', '--yes', '--no-assist'], { cwd: ratDocDir }).status, 0);
  const gitignoredDoc = JSON.parse(runCli(['doctor', '.', '--json'], { cwd: ratDocDir }).stdout);
  assert.equal(gitignoredDoc.preflight.governanceTracking, 'gitignored');
  assert.equal(gitignoredDoc.preflight.licenseGates.governanceTracking, 'gitignored');
  assert.equal(gitignoredDoc.preflight.diagnostics.some((d) => d.id === 'license-header-gate'), false);
});

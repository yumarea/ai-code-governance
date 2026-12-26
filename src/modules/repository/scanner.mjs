import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAgentRegistry, loadCapabilityRegistry, resolveAgentDetectPaths } from '../../catalogs/index.mjs';
import { LOCAL_OUTPUT_PREFIXES } from '../../constants.mjs';
import { commandExists, commandVersion, resolveGitRoot } from '../../adapters/process/index.mjs';
import { assertNoLinkAncestor, exists, homeDirectory, readBoundedRepositoryFile, readText, walkFilesDetailed } from '../../adapters/filesystem/index.mjs';
import { isSafeRelative, matchSimpleGlob, normalizeRelative, sha256, stableJson } from '../../shared/index.mjs';
import { isProjectManifestPath } from './assessment.mjs';
import { dependencyFacts } from './dependencies.mjs';
import { loadAicgIgnore, scanExclusionEvidenceHash } from './aicg-ignore.mjs';
import {
  discoverRepositoryFamily,
  isRepositoryFamilyBoundary,
  mergeDiscoveredRepositoryMembers,
  nestedGitRepositoryMember,
} from './repository-family.mjs';
import { evaluateVerificationCommandTrust } from './verification-commands.mjs';
import { isProductionScopePath, isGovernanceArchivePath } from './production-scope.mjs';
import { parsePnpmWorkspacePatterns } from './workspace-patterns.mjs';
import { governanceRoots } from '../../catalogs/index.mjs';

const DEFAULT_SCAN_BUDGET = Object.freeze({
  maxDepth: 32,
  maxFiles: 50000,
  maxFileBytes: 2 * 1024 * 1024,
  maxDirectories: 20000,
  maxEntries: 100000,
});

const NPM_VERIFICATION_SCRIPT = /^(?:test|verify|check|lint|typecheck|type-check|build)(?::|$)/i;
const CODE_EXTENSIONS = new Set(['.c', '.cc', '.cpp', '.cs', '.cjs', '.cts', '.dart', '.go', '.h', '.hpp', '.java', '.js', '.jsx', '.kt', '.kts', '.mjs', '.mts', '.php', '.py', '.rb', '.rs', '.sh', '.svelte', '.swift', '.ts', '.tsx', '.vue']);
const NON_CODE_CONTENT_DIRECTORIES = new Set(['.swc', 'assets', 'coverage', 'dist', 'logs', 'public', 'static', 'target', 'test', 'tests', 'fixtures', '__fixtures__']);
const NON_CODE_CONTENT_EXTENSIONS = new Set(['.7z', '.apk', '.avif', '.bin', '.bmp', '.bz2', '.class', '.dmg', '.exe', '.gif', '.gz', '.ico', '.jar', '.jpeg', '.jpg', '.mp3', '.mp4', '.otf', '.pdf', '.png', '.tar', '.tgz', '.ttf', '.wav', '.webm', '.webp', '.woff', '.woff2', '.zip']);

export function verificationNpmCommands(commands) {
  const npmCommands = commands.filter((candidate) => candidate.source === 'package.json');
  const names = new Set(npmCommands.map((candidate) => candidate.name));
  return npmCommands.filter((candidate) => (
    /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(candidate.name)
    && NPM_VERIFICATION_SCRIPT.test(candidate.name)
    && !names.has(`pre${candidate.name}`)
    && !names.has(`post${candidate.name}`)
    && candidate.verification?.trust?.level === 'structurally-trusted'
  ));
}

export function trustedVerificationCommands(commands) {
  const safeNpmIds = new Set(verificationNpmCommands(commands).map((candidate) => candidate.verification.id));
  return commands.filter((candidate) => (
    candidate.verification?.purpose?.includes('verification')
    && candidate.verification?.trust?.level === 'structurally-trusted'
    && (candidate.source !== 'package.json' || safeNpmIds.has(candidate.verification.id))
  ));
}

function isGeneratedJavaScriptBundle(file) {
  if (!['.js', '.mjs', '.cjs'].includes(path.extname(file.relative).toLowerCase())) return false;
  let sample;
  try {
    const descriptor = fs.openSync(file.absolute, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const buffer = Buffer.alloc(64 * 1024);
      const read = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
      sample = buffer.subarray(0, read).toString('utf8');
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    // An unreadable oversized code file remains a blocking scan gap.
    return false;
  }
  const lines = sample.split(/\r?\n/);
  if (sample.length >= 4096 && (lines.length <= 2 || Math.max(...lines.map((line) => line.length)) > 2048)) return true;
  const segments = normalizeRelative(file.relative).toLowerCase().split('/');
  const vendorLocation = segments.some((segment) => /^(?:vendor|vendors|third[-_]?party|libs?)$/.test(segment) || /-js$/.test(segment));
  if (!vendorLocation) return false;
  const umdSignals = [
    /typeof exports\s*===?\s*["']object["']/,
    /module\.exports\s*=/,
    /typeof define\s*===?\s*["']function["']/,
    /define\.amd/,
  ];
  return sample.length >= 4096 && umdSignals.every((signal) => signal.test(sample));
}

function isOversizedFileRelevantToCodeScan(file) {
  const normalized = normalizeRelative(file.relative).toLowerCase();
  const segments = normalized.split('/');
  const extension = path.extname(normalized);
  if (segments.some((segment) => NON_CODE_CONTENT_DIRECTORIES.has(segment))) return false;
  if (NON_CODE_CONTENT_EXTENSIONS.has(extension)) return false;
  if (!CODE_EXTENSIONS.has(extension)) return false;
  // Minified vendor bundles are static dependencies, even when a project keeps
  // them beside source files instead of under a conventional public directory.
  return !isGeneratedJavaScriptBundle(file);
}

function detectProjectMode(root, files, repositoryFamily = null, packageJson = null) {
  if ((repositoryFamily?.members.length ?? 0) > 0) return 'repository-family';
  const names = new Set(files.map((file) => file.relative));
  const hasPnpmWorkspacePackages = names.has('pnpm-workspace.yaml')
    && parsePnpmWorkspacePatterns(root).some((pattern) => !pattern.startsWith('!'));
  const hasPackageJsonWorkspaces = Array.isArray(packageJson?.workspaces)
    ? packageJson.workspaces.length > 0
    : Array.isArray(packageJson?.workspaces?.packages)
      ? packageJson.workspaces.packages.length > 0
      : false;
  if (
    hasPnpmWorkspacePackages ||
    names.has('lerna.json') ||
    names.has('nx.json') ||
    names.has('turbo.json') ||
    hasPackageJsonWorkspaces
  ) {
    return 'monorepo';
  }
  return files.some((file) => isProjectManifestPath(file.relative)) ? 'brownfield' : 'greenfield';
}

function manifestText(files, patterns, packageManifests) {
  const matched = files.filter(
    (file) => file.type === 'file' && file.contentScannable !== false && patterns.some((pattern) => matchSimpleGlob(file.relative, pattern)),
  );
  const text = matched
    .map((file) => {
      try {
        return path.basename(file.relative) === 'package.json'
          ? packageManifests.get(file.relative)?.text ?? ''
          : readText(file.absolute);
      } catch {
        return '';
      }
    })
    .join('\n');
  return { matched, text };
}

function extractRootMavenProjectBody(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const cleaned = raw
    .replace(/^\uFEFF/, '')
    .replace(/<!--[\s\S]*?--!?>/g, ' ')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ' ')
    .replace(/<\?[\s\S]*?\?>/g, ' ')
    .replace(/<!DOCTYPE[^>]*>/gi, ' ')
    .trim();
  const match = cleaned.match(/^<project(?:\s[^>]*)?>([\s\S]*)<\/project\s*>$/i);
  if (!match) return null;
  const inner = match[1];
  if (/<\/project\s*>/i.test(inner)) return null;
  return inner;
}

function isValidJavaFallbackManifest(file, allFiles) {
  const base = path.basename(file.relative);
  let raw = '';
  try {
    raw = readText(file.absolute);
  } catch {
    return false;
  }
  const dir = path.dirname(file.relative);
  const inModulePrefix = dir === '.' ? '' : `${dir}/`;
  const childManifestDirs = allFiles
    .filter((entry) => entry.type === 'file'
      && entry.relative !== file.relative
      && (inModulePrefix === '' || entry.relative.startsWith(inModulePrefix))
      && ['pom.xml', 'build.gradle', 'build.gradle.kts', 'Cargo.toml', 'package.json', 'pyproject.toml', 'go.mod'].includes(path.basename(entry.relative)))
    .map((entry) => `${path.dirname(entry.relative)}/`);
  const inSameModule = (candidate) => (inModulePrefix === '' || candidate.startsWith(inModulePrefix))
    && !childManifestDirs.some((childPrefix) => childPrefix !== './' && candidate.startsWith(childPrefix));

  if (base === 'pom.xml') {
    const inner = extractRootMavenProjectBody(raw);
    if (inner === null) return false;
    return /<artifactId(?:\s[^>]*)?>\s*[^<\s]+\s*<\/artifactId\s*>/i.test(inner)
      || /<modelVersion(?:\s[^>]*)?>\s*[^<\s]+\s*<\/modelVersion\s*>/i.test(inner);
  }
  if (base === 'build.gradle' || base === 'build.gradle.kts') {
    const clean = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    if (!clean.trim()) return false;
    if (/\bcom\.android\.(?:application|library)\b/.test(clean)) return false;
    const hasAndroidManifest = allFiles.some((entry) => entry.type === 'file'
      && path.basename(entry.relative) === 'AndroidManifest.xml'
      && inSameModule(entry.relative));
    if (hasAndroidManifest) return false;
    const hasGradleJvmSignal = /\b(?:id\s*\(?\s*["'](?:java|java-library|application|groovy|scala|org\.jetbrains\.kotlin\.jvm)["']|java\b\s*(?:\n|;|\{|$)|`java(?:-library)?`|kotlin\s*\(\s*["']jvm["']\s*\)|apply\s+plugin\s*:\s*["'](?:java|java-library|groovy|scala|kotlin)["']|sourceCompatibility\b|targetCompatibility\b|JavaLanguageVersion\b)/.test(clean);
    const hasJvmSourceInModule = allFiles.some((entry) => entry.type === 'file'
      && /\.(?:java|kt)$/i.test(entry.relative)
      && inSameModule(entry.relative));
    return hasGradleJvmSignal || hasJvmSourceInModule;
  }
  return false;
}

function matchesStackDependency(fact, dependency) {
  return fact.name === dependency
    || (fact.ecosystem === 'dotnet' && dependency === 'Microsoft.NET.Sdk' && /^Microsoft\.NET\.Sdk\.(?:Web|Razor|Worker|BlazorWebAssembly|WindowsDesktop)$/.test(fact.name))
    || (fact.ecosystem === 'cmake' && dependency === 'Qt' && /^Qt[56]$/.test(fact.name))
    || (['maven', 'gradle', 'go'].includes(fact.ecosystem) && fact.name.includes(dependency));
}

function detectStacks(files, registry, facts, packageManifests) {
  const detected = [];
  for (const pack of registry.packs) {
    if (pack.id === 'generic-unknown') continue;
    const patterns = pack.detect?.manifest_any ?? [];
    if (patterns.length === 0) continue;
    const { matched } = manifestText(files, patterns, packageManifests);
    if (matched.length === 0) continue;
    const dependencies = pack.detect?.dependency_any ?? [];
    const owningManifests = dependencies.length > 0
      ? matched.filter((file) => dependencies.some((dependency) => facts.some((fact) => file.relative === fact.sourcePath && matchesStackDependency(fact, dependency))))
      : matched;
    if (owningManifests.length === 0) continue;
    const manifestPaths = owningManifests.map((file) => file.relative);
    detected.push({
      id: pack.id,
      evidence: pack.evidence,
      lifecycle: pack.lifecycle,
      paths: manifestPaths.slice(0, 8),
      manifestPaths,
    });
  }
  for (const pack of registry.packs) {
    if (pack.id === 'generic-unknown') continue;
    if (detected.some((entry) => entry.id === pack.id)) continue;
    const fallbackPatterns = pack.detect?.fallback_manifest_any ?? [];
    if (fallbackPatterns.length === 0) continue;
    if (pack.id !== 'backend-java' && detected.length > 0) continue;
    if (pack.id === 'backend-java' && detected.some((entry) => entry.id === 'platform-android')) {
      // Only allow backend-java alongside platform-android if an independent non-Android JVM module exists.
    }
    const { matched } = manifestText(files, fallbackPatterns, packageManifests);
    const validMatched = pack.id === 'backend-java'
      ? matched.filter((file) => isValidJavaFallbackManifest(file, files))
      : matched;
    if (validMatched.length === 0) continue;
    detected.push({
      id: pack.id,
      evidence: pack.evidence,
      lifecycle: pack.lifecycle,
      paths: validMatched.map((file) => file.relative).slice(0, 8),
    });
  }
  if (detected.length === 0) {
    const fallback = registry.packs.find((pack) => pack.id === 'generic-unknown');
    detected.push({ id: fallback.id, evidence: fallback.evidence, lifecycle: fallback.lifecycle, paths: [] });
  }
  return detected;
}

function commandId(unitId, runner, name) {
  return `${unitId}:${runner}:${sha256(name).slice(0, 16)}`;
}

function trustedCommand(input, evidence, legacy) {
  const verification = evaluateVerificationCommandTrust(input, evidence);
  if (!verification.purpose.includes('verification')) verification.trust = {
    level: 'declared',
    reasons: [{ code: 'verification-purpose-not-detected', severity: 'warning', message: 'The command name does not identify a verification purpose.' }],
  };
  return { ...legacy, verification };
}

function mavenModelEvidence(root, pomText) {
  const configPath = path.join(root, '.mvn', 'maven.config');
  let mavenConfig = { status: 'absent' };
  if (exists(configPath)) {
    try {
      assertNoLinkAncestor(root, '.mvn/maven.config');
      const stat = fs.statSync(configPath);
      mavenConfig = stat.isFile() && stat.size <= 64 * 1024
        ? { status: 'parsed', text: readText(configPath) }
        : { status: 'incomplete' };
    } catch {
      mavenConfig = { status: 'incomplete' };
    }
  }

  const hasParent = /<parent(?:\s[^>]*)?>[\s\S]*?<\/parent>/i.test(pomText);
  const moduleNames = [...pomText.matchAll(/<module(?:\s[^>]*)?>\s*([^<]+?)\s*<\/module>/gi)]
    .map((match) => match[1].trim());
  const modulePomTexts = [];
  let modulesComplete = true;
  for (const moduleName of moduleNames) {
    const normalized = normalizeRelative(moduleName);
    if (!isSafeRelative(normalized)) {
      modulesComplete = false;
      continue;
    }
    const modulePomRelative = `${normalized}/pom.xml`;
    const modulePomPath = path.join(root, modulePomRelative);
    try {
      assertNoLinkAncestor(root, modulePomRelative);
      const stat = fs.statSync(modulePomPath);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('unreadable module POM');
      modulePomTexts.push(readText(modulePomPath));
    } catch {
      modulesComplete = false;
    }
  }

  return {
    mavenConfig,
    parents: { status: hasParent ? 'incomplete' : 'complete', pomTexts: [] },
    modules: { status: modulesComplete ? 'complete' : 'incomplete', pomTexts: modulePomTexts },
  };
}

function detectNodePackageManager(unitRoot, repoRoot, pkg) {
  const declared = typeof pkg?.packageManager === 'string' ? pkg.packageManager.split('@')[0].trim().toLowerCase() : '';
  if (['pnpm', 'yarn', 'bun', 'npm'].includes(declared)) return declared;
  const roots = unitRoot === repoRoot ? [unitRoot] : [unitRoot, repoRoot];
  for (const dir of roots) {
    if (exists(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
    if (exists(path.join(dir, 'yarn.lock'))) return 'yarn';
    if (exists(path.join(dir, 'bun.lock')) || exists(path.join(dir, 'bun.lockb'))) return 'bun';
  }
  return 'npm';
}

function detectCommands(root, unitId = 'root', cwd = '.', rootPackage = null, repoRoot = root) {
  const commands = [];
  // Discovery never runs MSBuild or treats an unevaluated build closure as trusted.
  // Explicit targets avoid dotnet choosing an ambiguous solution implicitly.
  const dotnetTargets = fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:slnx?|csproj|fsproj|vbproj)$/i.test(entry.name))
    .map(entry => entry.name).sort();
  const solutions = dotnetTargets.filter(name => /\.slnx?$/i.test(name));
  for (const target of solutions.length ? solutions : dotnetTargets) {
    for (const operation of ['build', 'test']) {
      commands.push(trustedCommand({
        id: commandId(unitId, 'dotnet', `${operation}:${target}`), unitId, cwd, argv: ['dotnet', operation, target],
        source: { kind: 'declared', path: cwd === '.' ? target : `${cwd}/${target}`, sha256: sha256(readText(path.join(root, target))) },
        purpose: ['verification'], scopeGlobs: [], sideEffects: ['build-output', 'project-code', 'package-restore'],
      }, {}, { name: `dotnet-${operation}:${target}`, command: `dotnet ${operation} ${/\s/.test(target) ? JSON.stringify(target) : target}`, source: target }));
    }
  }
  if (rootPackage) {
    try {
      const pkg = rootPackage.manifest;
      const digest = sha256(rootPackage.text);
      const pm = detectNodePackageManager(root, repoRoot, pkg);
      for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(name)) continue;
        commands.push(trustedCommand({
          id: commandId(unitId, 'npm', name), unitId, cwd, argv: [pm, 'run', name],
          source: { kind: 'npm-script', path: cwd === '.' ? 'package.json' : `${cwd}/package.json`, sha256: digest, scriptName: name },
          purpose: NPM_VERIFICATION_SCRIPT.test(name) ? ['verification'] : [], scopeGlobs: [], sideEffects: [],
        }, { npmScripts: pkg.scripts ?? {} }, { name, command: `${pm} run ${name}`, source: 'package.json', implementation: command }));
      }
    } catch {
      // Invalid project manifests are reported as repository facts, not fatal scanner errors.
    }
  }
  if (exists(path.join(root, 'pom.xml'))) {
    try {
      assertNoLinkAncestor(root, 'pom.xml');
      const pomText = readText(path.join(root, 'pom.xml'));
      const pomBody = extractRootMavenProjectBody(pomText);
      if (pomBody !== null && /<[A-Za-z][\w:.-]*\b/.test(pomBody)) {
        const executable = process.platform === 'win32' ? 'mvn.cmd' : 'mvn';
        commands.push(trustedCommand({
          id: commandId(unitId, 'maven', 'test'), unitId, cwd, argv: [executable, 'test'],
          source: { kind: 'maven-pom', path: cwd === '.' ? 'pom.xml' : `${cwd}/pom.xml`, sha256: sha256(pomText) },
          purpose: ['verification'], scopeGlobs: [], sideEffects: ['build-output'],
        }, { pomText, mavenModel: mavenModelEvidence(root, pomText) }, { name: 'maven-test', command: `${executable} test`, source: 'pom.xml' }));
      }
    } catch {
      // A linked or unreadable POM is visible in repository facts but never executable evidence.
    }
  }
  if (exists(path.join(root, 'gradlew')) || exists(path.join(root, 'gradlew.bat'))) {
    const executable = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
    commands.push(trustedCommand({
      id: commandId(unitId, 'gradle', 'test'), unitId, cwd, argv: [executable, 'test'],
      source: { kind: 'declared', path: cwd === '.' ? 'gradlew' : `${cwd}/gradlew` }, purpose: ['verification'], scopeGlobs: [], sideEffects: ['build-output'],
    }, {}, { name: 'gradle-test', command: `${executable} test`, source: 'gradlew' }));
  }
  if (exists(path.join(root, 'go.mod'))) {
    try {
      assertNoLinkAncestor(root, 'go.mod');
      const goText = readText(path.join(root, 'go.mod'));
      const goSha = sha256(goText);
      commands.push(trustedCommand({
        id: commandId(unitId, 'go', 'test'), unitId, cwd, argv: ['go', 'test', './...'],
        source: { kind: 'go-module', path: cwd === '.' ? 'go.mod' : `${cwd}/go.mod`, sha256: goSha }, purpose: ['verification'], scopeGlobs: [], sideEffects: ['build-cache'],
      }, { goModuleComplete: true, goModuleSha256: goSha }, { name: 'go-test', command: 'go test ./...', source: 'go.mod' }));
    } catch {
      // A linked or unreadable go.mod is visible in repository facts but never executable evidence.
    }
  }
  if (exists(path.join(root, 'pyproject.toml'))) {
    try {
      assertNoLinkAncestor(root, 'pyproject.toml');
      const pyText = readText(path.join(root, 'pyproject.toml'));
      const pySha = sha256(pyText);
      const testsDir = path.join(root, 'tests');
      let usesUnittest = false;
      if (!/\bpytest\b/i.test(pyText) && exists(testsDir)) {
        try {
          const testEntries = fs.readdirSync(testsDir, { withFileTypes: true });
          usesUnittest = testEntries.some((entry) => entry.isFile() && entry.name.endsWith('.py') && /\bunittest\b/.test(readText(path.join(testsDir, entry.name), '')));
        } catch {
          usesUnittest = false;
        }
      }
      const argv = usesUnittest ? ['python3', '-m', 'unittest', 'discover', '-s', 'tests'] : ['pytest'];
      const commandText = argv.join(' ');
      commands.push(trustedCommand({
        id: commandId(unitId, 'python', 'test'), unitId, cwd, argv,
        source: { kind: 'python-config', path: cwd === '.' ? 'pyproject.toml' : `${cwd}/pyproject.toml`, sha256: pySha }, purpose: ['verification'], scopeGlobs: [], sideEffects: ['test-cache'],
      }, { pythonConfigComplete: true, pythonConfigSha256: pySha }, { name: 'python-test', command: commandText, source: 'pyproject.toml' }));
    } catch {
      // A linked or unreadable pyproject.toml is visible in repository facts but never executable evidence.
    }
  }
  if (exists(path.join(root, 'CMakeLists.txt'))) {
    try {
      assertNoLinkAncestor(root, 'CMakeLists.txt');
      const cmakeText = readText(path.join(root, 'CMakeLists.txt'));
      commands.push(trustedCommand({
        id: commandId(unitId, 'cmake', 'test'), unitId, cwd, argv: ['ctest', '--output-on-failure'],
        source: { kind: 'declared', path: cwd === '.' ? 'CMakeLists.txt' : `${cwd}/CMakeLists.txt`, sha256: sha256(cmakeText) },
        purpose: ['verification'], scopeGlobs: [], sideEffects: ['build-output'],
      }, {}, { name: 'cmake-test', command: 'ctest --output-on-failure', source: 'CMakeLists.txt' }));
    } catch {
      // A linked or unreadable CMakeLists.txt stays unverified.
    }
  }
  if (exists(path.join(root, 'Cargo.toml'))) {
    try {
      assertNoLinkAncestor(root, 'Cargo.toml');
      const cargoText = readText(path.join(root, 'Cargo.toml'));
      const cargoSha = sha256(cargoText);
      commands.push(trustedCommand({
        id: commandId(unitId, 'cargo', 'test'), unitId, cwd, argv: ['cargo', 'test'],
        source: { kind: 'cargo-manifest', path: cwd === '.' ? 'Cargo.toml' : `${cwd}/Cargo.toml`, sha256: cargoSha }, purpose: ['verification'], scopeGlobs: [], sideEffects: ['build-output'],
      }, { cargoManifestComplete: true, cargoManifestSha256: cargoSha }, { name: 'cargo-test', command: 'cargo test', source: 'Cargo.toml' }));
    } catch {
      // A linked or unreadable Cargo.toml is visible in repository facts but never executable evidence.
    }
  }
  return commands;
}

// Governance boundary prefixes: the framework-owned roots plus every client
// Skill/rule directory the agent registry declares. Reading the registry here
// means registering a new client teaches the scanner about its governance tree
// with no generator change, instead of silently misclassifying its files as
// production source. The legacy roots keep their historical form so existing
// recorded scans stay unchanged.
const GOVERNANCE_EXCLUSION_DIRECTORIES = [
  '\\.ai-governance',
  'docs\\/ai',
  ...new Set(governanceRoots()
    .filter((relative) => relative !== 'docs/ai' && relative.includes('/'))
    .map((relative) => relative.split('/')[0])),
];
const GOVERNANCE_EXCLUSION_PATTERN = new RegExp(`^(?:${GOVERNANCE_EXCLUSION_DIRECTORIES.join('|')})(?:/|$)`);

function exclusionCategory(entry) {
  if (entry.type === 'directory') return 'directory-subtree';
  const relative = entry.relative.toLowerCase();
  const base = path.posix.basename(relative);
  const extension = path.posix.extname(relative);
  if (relative === '.gitmodules' || GOVERNANCE_EXCLUSION_PATTERN.test(relative) || ['agents.md', 'claude.md'].includes(relative)) return 'governance-or-repository-boundary';
  if (isProjectManifestPath(relative) || ['package.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'pyproject.toml', 'go.mod', 'go.work', 'cargo.toml', 'cargo.lock', 'composer.json', 'pnpm-workspace.yaml', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'cmakelists.txt', 'global.json', 'nuget.config'].includes(base)) return 'manifest-or-lockfile';
  if (['.sql', '.tf', '.hcl'].includes(extension)) return 'infrastructure-or-data-source';
  if (['.yaml', '.yml'].includes(extension)) return 'configuration-or-contract';
  if (/\.(?:c|cc|cpp|cs|cjs|cts|dart|go|h|hpp|java|js|jsx|kt|kts|mjs|mts|php|py|rb|rs|sh|svelte|swift|ts|tsx|vue)$/.test(relative)) return 'product-source';
  if (isProductionScopePath(entry.relative)) return 'product-source';
  return 'generated-or-opaque';
}

const EXCLUSION_SNAPSHOT_BUDGET = Object.freeze({
  maxDepth: 32,
  maxFiles: 4096,
  maxFileBytes: 2 * 1024 * 1024,
  maxDirectories: 2048,
  maxEntries: 8192,
  maxTotalBytes: 16 * 1024 * 1024,
});

function boundedFileDigest(absolute, expectedSize = null) {
  const descriptor = fs.openSync(absolute, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const before = fs.fstatSync(descriptor);
    if (!before.isFile()) throw new Error('not a regular file');
    if (before.size > EXCLUSION_SNAPSHOT_BUDGET.maxFileBytes) throw new Error(`file exceeds ${EXCLUSION_SNAPSHOT_BUDGET.maxFileBytes} byte evidence limit`);
    if (expectedSize !== null && before.size !== expectedSize) throw new Error('file changed during evidence capture');
    const bytes = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor);
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || bytes.length !== after.size) {
      throw new Error('file changed during evidence capture');
    }
    return { sha256: sha256(bytes), bytes: bytes.length };
  } finally {
    fs.closeSync(descriptor);
  }
}

function exclusionSnapshot(entry, remainingBytes = EXCLUSION_SNAPSHOT_BUDGET.maxTotalBytes) {
  try {
    if (entry.type === 'file') {
      const size = fs.lstatSync(entry.absolute).size;
      if (size > remainingBytes) throw new Error('aggregate exclusion evidence byte budget exceeded');
      const digest = boundedFileDigest(entry.absolute);
      return { evidenceStatus: 'complete', contentSha256: sha256(stableJson({ schemaVersion: 1, type: 'file', sha256: digest.sha256, bytes: digest.bytes })), evidenceBytes: digest.bytes };
    }
    if (entry.type === 'link') {
      const target = fs.readlinkSync(entry.absolute);
      return { evidenceStatus: 'complete', contentSha256: sha256(stableJson({ schemaVersion: 1, type: 'link', target })), evidenceBytes: 0 };
    }
    if (entry.type !== 'directory') return { evidenceStatus: 'incomplete', contentSha256: null, evidenceReason: `unsupported excluded path type: ${entry.type}` };
    const walked = walkFilesDetailed(entry.absolute, {
      ...EXCLUSION_SNAPSHOT_BUDGET,
      ignored: [],
      ignoredAtAnyDepth: [],
      ignoredAtRoot: [],
      includeDirectories: true,
    });
    if (!walked.budget.complete) return { evidenceStatus: 'incomplete', contentSha256: null, evidenceReason: 'excluded directory exceeds the bounded evidence snapshot' };
    let totalBytes = 0;
    const inventory = [];
    for (const directory of walked.directories) inventory.push({ path: directory.relative, type: 'directory' });
    for (const file of walked.files) {
      if (file.type === 'link') {
        inventory.push({ path: file.relative, type: 'link', target: fs.readlinkSync(file.absolute) });
        continue;
      }
      if (file.type !== 'file') throw new Error(`unsupported excluded directory entry type: ${file.type}`);
      const directoryLimit = Math.min(EXCLUSION_SNAPSHOT_BUDGET.maxTotalBytes, remainingBytes);
      if (totalBytes + (file.size ?? 0) > directoryLimit) throw new Error(`excluded directory exceeds ${directoryLimit} byte evidence limit`);
      const digest = boundedFileDigest(file.absolute, file.size);
      totalBytes += digest.bytes;
      inventory.push({ path: file.relative, type: 'file', bytes: digest.bytes, sha256: digest.sha256 });
    }
    inventory.sort((left, right) => left.path.localeCompare(right.path) || left.type.localeCompare(right.type));
    return { evidenceStatus: 'complete', contentSha256: sha256(stableJson({ schemaVersion: 1, type: 'directory', inventory })), evidenceBytes: totalBytes };
  } catch (error) {
    return { evidenceStatus: 'incomplete', contentSha256: null, evidenceReason: error.message };
  }
}

function governanceUnitSummary(member, memberScan, unitId) {
  const manifestNames = new Set(['package.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'pyproject.toml', 'go.mod', 'go.work', 'composer.json']);
  const evidenceFiles = memberScan.files
    .filter((file) => file.type === 'file' && file.contentScannable !== false && CODE_EXTENSIONS.has(path.extname(file.relative).toLowerCase()))
    .sort((left, right) => left.relative.localeCompare(right.relative))
    .map((file) => ({ path: file.relative, absolute: file.absolute, size: file.size }));
  const result = {
    id: member.id,
    unitId,
    path: member.path,
    status: memberScan.scanBudget.complete
      && (memberScan.repositoryFamily?.issues?.length ?? 0) === 0
      && (memberScan.governanceUnits ?? []).every((unit) => ['scanned', 'uninitialized'].includes(unit.status)) ? 'scanned' : 'incomplete',
    projectMode: memberScan.projectMode,
    repositoryFamily: memberScan.repositoryFamily,
    governanceUnits: (memberScan.governanceUnits ?? []).map(({ inventory, sourceFiles, ...unit }) => ({
      ...unit,
      sourceFiles: (sourceFiles ?? []).map(({ absolute, ...file }) => file),
    })),
    stacks: memberScan.stacks,
    commands: memberScan.commands,
    manifests: memberScan.files.filter((file) => file.type === 'file' && manifestNames.has(path.basename(file.relative))).map((file) => file.relative).slice(0, 32),
    sourceFileCount: evidenceFiles.length,
    sourceFiles: evidenceFiles.slice(0, 24),
    testFiles: evidenceFiles.filter((file) => /(^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[^/]+$/.test(file.path)).map((file) => file.path).slice(0, 80),
    scanBudget: memberScan.scanBudget,
    scanIgnore: memberScan.scanIgnore,
    inventory: memberScan.files,
  };
  return result;
}

// Package metadata must come from the accepted inventory, never a second unchecked path.
function acceptedPackageManifests(root, files, limit) {
  const manifests = new Map();
  for (const file of files) {
    if (file.type !== 'file' || file.contentScannable === false || path.basename(file.relative) !== 'package.json') continue;
    try {
      const { bytes } = readBoundedRepositoryFile(root, file.relative, limit);
      const text = bytes.toString('utf8');
      manifests.set(file.relative, { text, manifest: JSON.parse(text) });
    } catch {
      // Invalid, linked or changed manifests provide no parsed project metadata.
    }
  }
  return manifests;
}

function detectPackageDependencies(packageManifests) {
  const packages = new Map();
  for (const [relative, { manifest }] of packageManifests) {
    try {
      const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
      for (const section of sections) {
        for (const [name, version] of Object.entries(manifest[section] ?? {})) {
          if (typeof name !== 'string' || typeof version !== 'string') continue;
          const current = packages.get(name) ?? { versions: new Set(), paths: new Set(), sections: new Set() };
          current.versions.add(version);
          current.paths.add(relative);
          current.sections.add(section);
          packages.set(name, current);
        }
      }
    } catch {
      // Invalid manifests remain scanner evidence but cannot provide dependency facts.
    }
  }
  return Object.fromEntries([...packages.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, detail]) => [name, {
      versions: [...detail.versions].sort((left, right) => left.localeCompare(right)),
      paths: [...detail.paths].sort((left, right) => left.localeCompare(right)),
      sections: [...detail.sections].sort((left, right) => left.localeCompare(right)),
    }]));
}

function platformId() {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

export function scanProject(target, options = {}) {
  const probeEnvironment = options.probeEnvironment === true;
  const root = path.resolve(target);
  const stat = fs.existsSync(root) ? fs.statSync(root) : null;
  if (!stat?.isDirectory()) throw new Error(`Target directory does not exist: ${root}`);
  const repositoryFamilyMaxDepth = Number.isInteger(options.repositoryFamilyMaxDepth) && options.repositoryFamilyMaxDepth >= 0
    ? options.repositoryFamilyMaxDepth : 8;
  const repositoryFamilyDepth = options._repositoryFamilyDepth ?? 0;
  const repositoryFamilyAncestry = new Set(options._repositoryFamilyAncestry ?? []);
  repositoryFamilyAncestry.add(fs.realpathSync(root));

  // Governance decisions and placement gates must see the complete product tree.
  // `walkFiles` records links but never follows them. Conventional compiler outputs,
  // runtime logs, and compiler caches are excluded at every depth because they cannot
  // provide application-source evidence and can otherwise exhaust scan budgets.
  const scanBudget = { ...DEFAULT_SCAN_BUDGET, ...(options.scanBudget ?? {}) };
  const aicgIgnore = loadAicgIgnore(root);
  let repositoryFamily = options.discoverRepositoryFamily === false ? null : discoverRepositoryFamily(root, { discoverNested: false });
  const nestedRepositoryMembers = [];
  const nestedRepositoryPaths = new Set();
  const ignoredByPolicy = [];
  let ignoredPolicyCount = 0;
  let unverifiedExclusionCount = 0;
  let exclusionEvidenceBytes = 0;
  const walked = walkFilesDetailed(root, {
    ...scanBudget,
    ignoredAtAnyDepth: ['.git', '.hg', '.svn', 'node_modules', '.worktrees', 'worktrees', '.venv', '__pycache__', '.gradle', '.angular', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.swc', 'logs', 'target', 'bin', 'obj', '.superpowers'],
    ignoredAtRoot: LOCAL_OUTPUT_PREFIXES.map((prefix) => prefix.replace(/\/$/, '')),
    caseInsensitiveIgnored: true,
    isOversizedFileRelevant: isOversizedFileRelevantToCodeScan,
    shouldIgnorePath: (entry) => {
      if (isRepositoryFamilyBoundary(entry.relative, repositoryFamily)) return true;
      if (options.discoverRepositoryFamily !== false && entry.type === 'directory') {
        const member = nestedGitRepositoryMember(entry.absolute, entry.relative);
        if (member) {
          nestedRepositoryMembers.push(member);
          nestedRepositoryPaths.add(member.path);
          return true;
        }
      }
      return aicgIgnore.shouldIgnore(entry);
    },
    onVisited: typeof options.onProgress === 'function' ? options.onProgress : undefined,
    onIgnoredPath: (entry) => {
      const rule = aicgIgnore.match(entry);
      if (!rule?.ignored) return;
      ignoredPolicyCount += 1;
      const category = isRepositoryFamilyBoundary(entry.relative, repositoryFamily) || nestedRepositoryPaths.has(entry.relative) ? 'repository-member' : exclusionCategory(entry);
      const reviewable = category !== 'generated-or-opaque' && category !== 'repository-member';
      if (reviewable) unverifiedExclusionCount += 1;
      if ((reviewable && unverifiedExclusionCount > 32) || (!reviewable && ignoredByPolicy.length >= 32)) return;
      const snapshot = exclusionSnapshot(entry, EXCLUSION_SNAPSHOT_BUDGET.maxTotalBytes - exclusionEvidenceBytes);
      exclusionEvidenceBytes += snapshot.evidenceBytes ?? 0;
      const { evidenceBytes: _evidenceBytes, ...evidence } = snapshot;
      ignoredByPolicy.push({
        path: entry.relative,
        type: entry.type,
        line: rule.line,
        pattern: rule.pattern,
        category,
        ...evidence,
      });
    },
  });
  if (options.discoverRepositoryFamily !== false && nestedRepositoryMembers.length > 0) {
    repositoryFamily = mergeDiscoveredRepositoryMembers(repositoryFamily, nestedRepositoryMembers);
  }
  const files = walked.files;
  for (const exclusion of ignoredByPolicy) exclusion.evidenceHash = scanExclusionEvidenceHash(aicgIgnore.sha256, exclusion);
  const unverifiedExclusions = ignoredByPolicy.filter((entry) => entry.category !== 'generated-or-opaque' && entry.category !== 'repository-member');
  const factFiles = files.filter((file) => !isGovernanceArchivePath(file.relative)
    && !LOCAL_OUTPUT_PREFIXES.some((prefix) => file.relative.startsWith(prefix)));
  const capabilityRegistry = loadCapabilityRegistry();
  const dependencies = dependencyFacts(root, factFiles, scanBudget.maxFileBytes);
  const packageManifests = acceptedPackageManifests(root, factFiles, scanBudget.maxFileBytes);
  const agentRegistry = loadAgentRegistry();
  const gitCommand = probeEnvironment && commandExists('git');
  const detectedGitRoot = gitCommand ? resolveGitRoot(root) : null;
  const home = homeDirectory();
  const agents = agentRegistry.agents.map((agent) => {
    const command = probeEnvironment ? agent.detect_commands.find((candidate) => commandExists(candidate)) ?? null : null;
    const detectedPath = probeEnvironment && !command && agent.id !== 'generic'
      ? resolveAgentDetectPaths(agent, { home, platform: process.platform, env: process.env }).find((candidate) => exists(candidate)) ?? null
      : null;
    const availability = agent.id === 'generic'
      ? 'built-in'
      : !probeEnvironment
        ? 'not-probed'
        : command
          ? 'detected'
          : detectedPath
            ? 'detected-desktop'
            : 'not-found';
    return {
      id: agent.id,
      label: agent.label,
      installed: agent.id === 'generic' || Boolean(command || detectedPath),
      availability,
      cliAvailable: agent.id === 'generic' ? false : Boolean(command),
      desktopDetected: Boolean(detectedPath),
      command,
      version: command ? commandVersion(command) : null,
      ...(detectedPath ? { detectedPath } : {}),
    };
  });

  const existingGovernance = governanceRoots().filter((relative) => exists(path.join(root, relative)));
  const links = files.filter((file) => file.type === 'link').map((file) => file.relative);
  const externalWorkflows = [];
  if (['openspec/config.yaml', 'openspec/specs', 'openspec/changes'].some((relative) => exists(path.join(root, relative)))) {
    externalWorkflows.push('openspec-change-governance');
  }

  const rootPackage = packageManifests.get('package.json');
  const rootManifest = rootPackage?.manifest;
  // Declared project identity survives checkout relocation. Approval still binds the
  // execution target separately, even for otherwise identical projects.
  const declaredProjectName = typeof rootManifest?.name === 'string' && rootManifest.name.trim() ? rootManifest.name.trim() : null;
  const result = {
    root,
    gitRoot: detectedGitRoot,
    git: {
      availability: probeEnvironment ? (gitCommand ? 'detected' : 'not-found') : 'not-probed',
      version: gitCommand ? commandVersion('git') : null,
      root: detectedGitRoot,
    },
    environmentProbe: probeEnvironment ? 'executed' : 'not-probed',
    projectName: declaredProjectName ?? path.basename(root),
    projectMode: detectProjectMode(root, factFiles, repositoryFamily, rootManifest),
    repositoryFamily,
    currentOs: platformId(),
    architecture: os.arch(),
    files,
    scanBudget: walked.budget,
    scanIgnore: {
      path: aicgIgnore.path,
      sha256: aicgIgnore.sha256,
      ruleCount: aicgIgnore.rules.length,
      policy: aicgIgnore.policy,
      matchedCount: ignoredPolicyCount,
      samples: ignoredByPolicy.slice(0, 32),
      evidenceBytes: exclusionEvidenceBytes,
      unverifiedExclusionCount,
      unverifiedExclusionsTruncated: unverifiedExclusionCount > 32,
      unverifiedExclusions: unverifiedExclusions.slice(0, 32),
    },
    stacks: detectStacks(factFiles, capabilityRegistry, dependencies, packageManifests),
    dependencyFacts: dependencies,
    packageDependencies: detectPackageDependencies(packageManifests),
    commands: detectCommands(root, options.unitId ?? 'root', options.commandCwd ?? '.', rootPackage),
    agents,
    existingGovernance,
    links,
    externalWorkflows,
  };

  if (repositoryFamily?.members.length) {
    result.governanceUnits = repositoryFamily.members.map((member) => {
      const familyPath = options.commandCwd && options.commandCwd !== '.'
        ? path.posix.join(options.commandCwd, member.path)
        : member.path;
      const unitId = `member-${sha256(familyPath).slice(0, 16)}`;
      if (!member.initialized) return { id: member.id, unitId, path: member.path, status: 'uninitialized' };
      try {
        const memberRoot = path.join(root, member.path);
        const memberRealRoot = fs.realpathSync(memberRoot);
        if (repositoryFamilyAncestry.has(memberRealRoot)) {
          return { id: member.id, unitId, path: member.path, status: 'cycle' };
        }
        if (repositoryFamilyDepth >= repositoryFamilyMaxDepth) {
          return { id: member.id, unitId, path: member.path, status: 'depth-limit' };
        }
        const memberScan = scanProject(memberRoot, {
          ...options,
          probeEnvironment: false,
          // Each first-level member is governed as its own single repository: we do not
          // recurse into its nested family members, grandchild submodules or nested git
          // directories. Treating the member as a single repo keeps plan output, manifest
          // size and approval scope predictable for the operator and matches the
          // repository-family contract (root owns the boundary, members are autonomous).
          discoverRepositoryFamily: false,
          repositoryFamilyMaxDepth,
          _repositoryFamilyDepth: repositoryFamilyDepth + 1,
          _repositoryFamilyAncestry: repositoryFamilyAncestry,
          unitId,
          commandCwd: familyPath,
        });
        return governanceUnitSummary(member, memberScan, unitId);
      } catch (error) {
        return { id: member.id, unitId, path: member.path, status: 'unreadable', reason: error.message };
      }
    });
  } else result.governanceUnits = [];
  return result;
}
export function scanSummary(scan) {
  return {
    target: scan.root,
    git_root: scan.gitRoot,
    git: scan.git,
    project_mode: scan.projectMode,
    repository_family: scan.repositoryFamily,
    governance_units: (scan.governanceUnits ?? []).map(({ inventory, sourceFiles, ...unit }) => ({
      ...unit,
      sourceFiles: (sourceFiles ?? []).map(({ absolute, ...file }) => file),
    })),
    current_os: scan.currentOs,
    detected_stacks: scan.stacks,
    detected_packages: scan.packageDependencies,
    dependency_facts: scan.dependencyFacts,
    detected_commands: scan.commands,
    agents: scan.agents,
    existing_governance: scan.existingGovernance,
    links: scan.links,
    scan_budget: scan.scanBudget,
    scan_ignore: scan.scanIgnore,
    external_workflows: scan.externalWorkflows,
  };
}

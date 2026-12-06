#!/usr/bin/env node
/**
 * Maintainer sync and 100% offline integrity check for bundled static Skills.
 *
 * Usage:
 *   node scripts/bundled-skills.mjs check [--root <dir>]
 *   node scripts/bundled-skills.mjs sync [--skill <id>] [--local-only] [--source-root <dir>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BUNDLED_SKILLS_REGISTRY_PATH,
  computeBundledSkillTreeSha256,
  validateBundledSkillsRegistry,
} from '../src/catalogs/bundled-skills.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fail(message) {
  throw new Error(message);
}

function readJson(file, label) {
  if (!fs.existsSync(file)) fail(`${label} is missing: ${file}`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${label} is invalid JSON: ${error.message}`);
  }
}

export function parseSkillFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) fail('SKILL.md is missing YAML frontmatter.');
  const values = {};
  const lines = match[1].split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const header = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!header) continue;
    const [, key, raw] = header;
    const value = raw.trim();
    if (/^[>|][+-]?$/.test(value)) {
      const folded = value.startsWith('>');
      const block = [];
      while (index + 1 < lines.length && (/^\s+/.test(lines[index + 1]) || lines[index + 1] === '')) {
        index += 1;
        block.push(lines[index].trim());
      }
      values[key] = block.filter(Boolean).join(folded ? ' ' : '\n');
      continue;
    }
    if (!value) {
      values[key] = '';
      continue;
    }
    if (value.startsWith('"') || value.startsWith("'")) {
      try {
        values[key] = JSON.parse(value);
      } catch {
        values[key] = value.replace(/^['"]|['"]$/g, '');
      }
    } else {
      values[key] = value;
    }
  }
  return values;
}

function walkDirectory(rootDir) {
  const files = [];
  const visit = (currentDir, prefix = '') => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(currentDir, entry.name);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) fail(`symbolic link is not allowed in bundled Skill: ${relative}`);
      if (stat.isDirectory()) {
        visit(absolute, relative);
      } else if (stat.isFile()) {
        const bytes = fs.readFileSync(absolute);
        const content = bytes.toString('utf8');
        if (!Buffer.from(content, 'utf8').equals(bytes)) fail(`non-UTF-8 file in bundled Skill: ${relative}`);
        files.push({ relative, content });
      } else {
        fail(`unsupported filesystem entry in bundled Skill: ${relative}`);
      }
    }
  };
  visit(rootDir);
  return files;
}

export function checkBundledSkills({ root = PACKAGE_ROOT } = {}) {
  const registryFile = path.join(root, BUNDLED_SKILLS_REGISTRY_PATH);
  const registry = validateBundledSkillsRegistry(readJson(registryFile, 'bundled skills registry'));
  const skillsRoot = path.join(root, 'assets/skills');
  if (!fs.existsSync(skillsRoot)) fail('assets/skills directory is missing.');
  const rootStat = fs.lstatSync(skillsRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) fail('assets/skills must be a regular directory.');

  const declaredIds = new Set(registry.skills.map((entry) => entry.id));
  const errors = [];
  for (const dirEntry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (dirEntry.name === '.DS_Store') {
      errors.push(`unexpected stray file under assets/skills: ${dirEntry.name}`);
      continue;
    }
    if (!declaredIds.has(dirEntry.name)) {
      errors.push(`undeclared entry under assets/skills: ${dirEntry.name}`);
    }
  }

  for (const entry of registry.skills) {
    const skillDir = path.join(root, entry.assetDir);
    if (!fs.existsSync(skillDir)) {
      errors.push(`${entry.id}: missing snapshot directory ${entry.assetDir}`);
      continue;
    }
    const stat = fs.lstatSync(skillDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      errors.push(`${entry.id}: ${entry.assetDir} must be a regular directory`);
      continue;
    }
    let walked;
    try {
      walked = walkDirectory(skillDir);
    } catch (error) {
      errors.push(`${entry.id}: ${error.message}`);
      continue;
    }
    const actualByRelative = new Map(walked.map((file) => [file.relative, file.content]));
    const allowedExtras = new Set(entry.syncMode === 'local-adapter' ? ['UPSTREAM.md'] : []);
    const whitelist = new Set(entry.files);

    for (const relative of actualByRelative.keys()) {
      if (!whitelist.has(relative) && !allowedExtras.has(relative)) {
        errors.push(`${entry.id}: unexpected file not in registry files whitelist: ${relative}`);
      }
    }
    const whitelistedEntries = [];
    let missingFile = false;
    for (const relative of entry.files) {
      if (!actualByRelative.has(relative)) {
        errors.push(`${entry.id}: missing whitelisted file ${relative}`);
        missingFile = true;
      } else {
        whitelistedEntries.push({ relative, content: actualByRelative.get(relative) });
      }
    }
    if (missingFile) continue;

    try {
      const meta = parseSkillFrontmatter(actualByRelative.get('SKILL.md'));
      if (meta.name !== entry.id) {
        errors.push(`${entry.id}: SKILL.md frontmatter name "${meta.name ?? ''}" must match "${entry.id}"`);
      }
      if (typeof meta.description !== 'string' || !meta.description.trim() || meta.description.length > 1024) {
        errors.push(`${entry.id}: SKILL.md frontmatter description must be 1..1024 characters`);
      }
    } catch (error) {
      errors.push(`${entry.id}: ${error.message}`);
    }

    const actualSha = computeBundledSkillTreeSha256(whitelistedEntries);
    if (actualSha !== entry.treeSha256) {
      errors.push(`${entry.id}: treeSha256 mismatch (expected ${entry.treeSha256}, actual ${actualSha}); run npm run skills:sync`);
    }
  }

  if (errors.length > 0) {
    fail(errors.join('\n'));
  }
  return {
    ok: true,
    count: registry.skills.length,
    skills: registry.skills.map((entry) => ({ id: entry.id, tier: entry.tier, when: entry.when, treeSha256: entry.treeSha256 })),
  };
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function copyWhitelistedFiles(sourceDir, destDir, files, allowedExtras = new Set()) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const relative of files) {
    const from = path.join(sourceDir, relative);
    if (!fs.existsSync(from)) fail(`source is missing whitelisted file: ${from}`);
    const stat = fs.lstatSync(from);
    if (stat.isSymbolicLink() || !stat.isFile()) fail(`source file must be a regular file: ${from}`);
    const bytes = fs.readFileSync(from);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) fail(`source file is not valid UTF-8: ${from}`);
    const to = path.join(destDir, relative);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (path.resolve(from) !== path.resolve(to)) {
      fs.writeFileSync(to, bytes);
    }
  }
  const keep = new Set([...files, ...allowedExtras]);
  const cleanDir = (currentDir, prefix = '') => {
    for (const dirEntry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${dirEntry.name}` : dirEntry.name;
      const absolute = path.join(currentDir, dirEntry.name);
      if (dirEntry.isSymbolicLink()) {
        fs.rmSync(absolute, { force: true });
        continue;
      }
      if (dirEntry.isDirectory()) {
        cleanDir(absolute, relative);
        if (fs.readdirSync(absolute).length === 0) fs.rmdirSync(absolute);
      } else if (!keep.has(relative)) {
        fs.rmSync(absolute, { force: true });
      }
    }
  };
  cleanDir(destDir);
}

function fetchPinnedUpstream(entry, callback) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `aicg-bundled-skill-${entry.id}-`));
  try {
    git(['init', '-q'], tmp);
    git(['remote', 'add', 'origin', entry.repository], tmp);
    git(['fetch', '-q', '--depth', '1', 'origin', entry.ref], tmp);
    git(['checkout', '-q', '--detach', 'FETCH_HEAD'], tmp);
    const head = git(['rev-parse', 'HEAD'], tmp);
    if (head !== entry.ref) fail(`${entry.id}: resolved ${head} instead of pinned ref ${entry.ref}`);
    callback(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function syncBundledSkills({
  root = PACKAGE_ROOT,
  skillId = null,
  localOnly = false,
  sourceRoot = null,
} = {}) {
  const registryFile = path.join(root, BUNDLED_SKILLS_REGISTRY_PATH);
  const registry = validateBundledSkillsRegistry(readJson(registryFile, 'bundled skills registry'));
  const resolvedSourceRoot = sourceRoot ? path.resolve(sourceRoot) : path.join(root, 'local/extracted-skills');
  const targets = skillId ? registry.skills.filter((entry) => entry.id === skillId) : registry.skills;
  if (skillId && targets.length === 0) fail(`unknown bundled skill id: ${skillId}`);

  for (const entry of targets) {
    const destDir = path.join(root, entry.assetDir);
    if (entry.syncMode === 'local-adapter') {
      copyWhitelistedFiles(destDir, destDir, entry.files, new Set(['UPSTREAM.md']));
    } else {
      const localCandidate = path.join(resolvedSourceRoot, entry.id);
      const localHasSkill = fs.existsSync(path.join(localCandidate, 'SKILL.md'));
      if (localHasSkill) {
        if (fs.existsSync(path.join(localCandidate, '.git'))) {
          const head = git(['rev-parse', 'HEAD'], localCandidate);
          if (head !== entry.ref) {
            fail(`${entry.id}: local source ${localCandidate} is at ${head}, expected pinned ref ${entry.ref}`);
          }
        }
        copyWhitelistedFiles(localCandidate, destDir, entry.files);
      } else if (localOnly) {
        if (!fs.existsSync(path.join(destDir, 'SKILL.md'))) {
          fail(`${entry.id}: offline sync could not find ${localCandidate} or existing snapshot ${destDir}`);
        }
        copyWhitelistedFiles(destDir, destDir, entry.files);
      } else {
        fetchPinnedUpstream(entry, (upstreamDir) => {
          copyWhitelistedFiles(upstreamDir, destDir, entry.files);
        });
      }
    }
    const entries = entry.files.map((relative) => ({
      relative,
      content: fs.readFileSync(path.join(destDir, relative), 'utf8'),
    }));
    entry.treeSha256 = computeBundledSkillTreeSha256(entries);
  }

  fs.writeFileSync(registryFile, `${JSON.stringify(registry, null, 2)}\n`);
  return checkBundledSkills({ root });
}

function parseOptions(argv) {
  const options = { command: argv[2], root: PACKAGE_ROOT, skillId: null, localOnly: false, sourceRoot: null };
  for (let index = 3; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--local-only') {
      options.localOnly = true;
    } else if (arg === '--root' && argv[index + 1]) {
      options.root = path.resolve(argv[++index]);
    } else if (arg === '--skill' && argv[index + 1]) {
      options.skillId = argv[++index];
    } else if (arg === '--source-root' && argv[index + 1]) {
      options.sourceRoot = path.resolve(argv[++index]);
    } else {
      fail(`unknown or incomplete argument: ${arg}`);
    }
  }
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseOptions(process.argv);
    if (options.command === 'check') {
      const result = checkBundledSkills({ root: options.root });
      console.log(`Bundled skills OK: ${result.count} skill(s) verified offline.`);
    } else if (options.command === 'sync') {
      const result = syncBundledSkills(options);
      console.log(`Bundled skills synced and verified: ${result.count} skill(s).`);
    } else {
      console.error('Usage: node scripts/bundled-skills.mjs <check|sync> [--skill <id>] [--local-only] [--source-root <dir>] [--root <dir>]');
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(`bundled-skills: ${error.message}`);
    process.exitCode = 1;
  }
}

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROVENANCE_FILE = '.aicg-companion.json';
const PROVENANCE_SCHEMA_VERSION = 1;
const PROVENANCE_OWNER = 'ai-code-governance';
const DEFAULT_GIT_TIMEOUT_MS = 60_000;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const VALID_ACTIONS = new Set(['install', 'update', 'status']);
const FAILURE_STATUSES = new Set(['error', 'modified', 'unmanaged', 'missing']);

const DEFAULT_REGISTRY_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../assets/registries/companion-skills-registry.json',
);

const CLIENT_SKILL_DIRS = Object.freeze({
  codex: ['.codex', 'skills'],
  antigravity: ['.gemini', 'config', 'skills'],
  'claude-code': ['.claude', 'skills'],
  cursor: ['.cursor', 'skills'],
  deepseek: ['.dsh', 'skills'],
  'github-copilot': ['.copilot', 'skills'],
});

function makeResult(id, client, status, revision, detail) {
  const entry = { id, client, status, revision: revision ?? null };
  if (detail) entry.detail = detail;
  return entry;
}

function lstatSafe(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

function statSafe(targetPath) {
  try {
    return fs.statSync(targetPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

function isSafeSingleSegment(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.startsWith('.') &&
    !/[\\/\0\r\n]/.test(name)
  );
}

function sanitizeText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^@\s/]+)@/gi, '$1***@')
    .replace(/(Authorization\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function computeTreeHash(filesMap) {
  const hash = crypto.createHash('sha256');
  const keys = Object.keys(filesMap).sort();
  for (const relPath of keys) {
    hash.update(relPath, 'utf8');
    hash.update('\0', 'utf8');
    hash.update(filesMap[relPath], 'utf8');
    hash.update('\n', 'utf8');
  }
  return hash.digest('hex');
}

function uniqueStrings(items) {
  const seen = new Set();
  const ordered = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      ordered.push(item);
    }
  }
  return ordered;
}

function detectDefaultClients(home) {
  const hasCodex = Boolean(lstatSafe(path.join(home, '.codex')));
  const hasAntigravity = Boolean(
    lstatSafe(path.join(home, '.gemini', 'config')) ||
      lstatSafe(path.join(home, '.gemini', 'antigravity')),
  );
  if (hasCodex && !hasAntigravity) return ['codex'];
  if (!hasCodex && hasAntigravity) return ['antigravity'];
  return ['codex', 'antigravity'];
}

function resolveClients(clients, home, env, errors) {
  if (clients !== undefined) {
    if (!Array.isArray(clients)) {
      errors.push(makeResult(null, null, 'error', null, 'clients must be an array of client IDs'));
      return [];
    }
    const list = [];
    for (const raw of clients) {
      if (typeof raw !== 'string' || !Object.hasOwn(CLIENT_SKILL_DIRS, raw)) {
        errors.push(makeResult(null, typeof raw === 'string' ? raw : null, 'error', null, `Unknown client: ${String(raw)}`));
      } else {
        list.push(raw);
      }
    }
    return uniqueStrings(list);
  }

  const envValue = typeof env?.AICG_SKILL_CLIENTS === 'string' ? env.AICG_SKILL_CLIENTS.trim() : '';
  if (envValue.length > 0) {
    const tokens = envValue
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    const list = [];
    for (const token of tokens) {
      if (!Object.hasOwn(CLIENT_SKILL_DIRS, token)) {
        errors.push(makeResult(null, token, 'error', null, `Unknown client in AICG_SKILL_CLIENTS: ${token}`));
      } else {
        list.push(token);
      }
    }
    return uniqueStrings(list);
  }

  return detectDefaultClients(home);
}

function loadRegistryEntries(registry, errors) {
  if (registry !== undefined) {
    if (!Array.isArray(registry)) {
      errors.push(makeResult(null, null, 'error', null, 'registry override must be an array'));
      return null;
    }
    return registry;
  }

  try {
    const raw = fs.readFileSync(DEFAULT_REGISTRY_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.skills)) {
      errors.push(makeResult(null, null, 'error', null, 'Companion registry is missing a skills array'));
      return null;
    }
    return parsed.skills;
  } catch (error) {
    errors.push(makeResult(null, null, 'error', null, sanitizeText(`Failed to load companion registry: ${error.message}`)));
    return null;
  }
}

function resolveSkills(skills, registryEntries, errors) {
  const byId = new Map();
  for (const entry of registryEntries) {
    if (entry && typeof entry.id === 'string' && !byId.has(entry.id)) {
      byId.set(entry.id, entry);
    }
  }

  if (skills === undefined) {
    const selected = [];
    for (const entry of registryEntries) {
      if (entry && (entry.autoInstall === true || (entry.autoInstall === false && entry.revision))) {
        if (!isSafeSingleSegment(entry.id)) {
          errors.push(makeResult(typeof entry.id === 'string' ? entry.id : null, null, 'error', null, `Invalid skill id: ${String(entry.id)}`));
        } else {
          selected.push(entry);
        }
      }
    }
    return selected;
  }

  if (!Array.isArray(skills)) {
    errors.push(makeResult(null, null, 'error', null, 'skills must be an array of skill IDs'));
    return [];
  }

  const seen = new Set();
  const selected = [];
  for (const id of skills) {
    if (typeof id !== 'string' || !isSafeSingleSegment(id) || !byId.has(id)) {
      errors.push(makeResult(typeof id === 'string' ? id : null, null, 'error', null, `Unknown skill id: ${String(id)}`));
      continue;
    }
    if (!seen.has(id)) {
      seen.add(id);
      selected.push(byId.get(id));
    }
  }
  return selected;
}

function parseTimeoutMs(env) {
  const raw = env?.AICG_GIT_TIMEOUT_MS;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_GIT_TIMEOUT_MS;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  return DEFAULT_GIT_TIMEOUT_MS;
}

function buildGitEnv(env) {
  const gitEnv = { ...(env ?? {}) };
  const hasPathKey = Object.keys(gitEnv).some((key) => key.toLowerCase() === 'path');
  if (!hasPathKey && process.env.PATH !== undefined) {
    gitEnv.PATH = process.env.PATH;
  }
  gitEnv.GIT_TERMINAL_PROMPT = '0';
  gitEnv.GCM_INTERACTIVE = 'never';
  gitEnv.GIT_ASKPASS = '';
  gitEnv.SSH_ASKPASS = '';
  if (!gitEnv.GIT_SSH_COMMAND && !gitEnv.GIT_SSH) gitEnv.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  return gitEnv;
}

function runGit(args, { cwd, env, timeoutMs, emptyHooksDir }) {
  const baseArgs = [
    '-c', `core.hooksPath=${emptyHooksDir}`,
    '-c', 'core.fsmonitor=false',
    '-c', 'core.autocrlf=false',
    '-c', 'submodule.recurse=false',
    '-c', 'protocol.ext.allow=never',
    '-c', 'core.askPass=',
    ...args,
  ];

  const result = spawnSync('git', baseArgs, {
    cwd,
    env: buildGitEnv(env),
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });

  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      throw new Error('Git command timed out');
    }
    if (result.error.code === 'ENOENT') {
      throw new Error('Git executable not found');
    }
    throw new Error(sanitizeText(`Git invocation failed: ${result.error.message}`));
  }

  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function runGitOrThrow(args, options, label) {
  const res = runGit(args, options);
  if (res.status !== 0) {
    const msg = sanitizeText(res.stderr || res.stdout || `exit code ${res.status ?? res.signal}`);
    throw new Error(`${label}: ${msg}`);
  }
  return res;
}

function resolveRepositorySource(repository) {
  if (typeof repository !== 'string' || repository.trim().length === 0) {
    throw new Error('Skill registry entry is missing a valid repository');
  }
  const trimmed = repository.trim();
  if (trimmed.startsWith('-') || /[\0\r\n]/.test(trimmed)) {
    throw new Error('Unsafe repository specification');
  }

  if (/^https:\/\//i.test(trimmed)) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('Invalid HTTPS repository URL');
    }
    if (parsed.protocol !== 'https:' || !parsed.hostname) {
      throw new Error('Invalid HTTPS repository URL');
    }
    return { fetchTarget: trimmed, provenanceRepo: sanitizeText(trimmed) };
  }

  if (/^file:\/\//i.test(trimmed)) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('Invalid file repository URL');
    }
    if (parsed.protocol !== 'file:') {
      throw new Error('Invalid file repository URL');
    }
    return { fetchTarget: trimmed, provenanceRepo: sanitizeText(trimmed) };
  }

  if (trimmed.includes('://') || trimmed.includes('::')) {
    throw new Error('Unsupported repository protocol');
  }

  const resolvedPath = path.resolve(trimmed);
  const info = statSafe(resolvedPath);
  if (!info || !info.isDirectory()) {
    throw new Error(`Local repository path does not exist: ${sanitizeText(trimmed)}`);
  }
  return { fetchTarget: resolvedPath, provenanceRepo: sanitizeText(trimmed) };
}

function parseSkillFrontmatterName(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;
  const frontmatter = match[1];
  const nameMatch = frontmatter.match(/^name:[ \t]*(.+?)[ \t]*$/m);
  if (!nameMatch) return null;
  let value = nameMatch[1].trim();
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1);
  }
  return value;
}

function validateGitTree(repoDir, revision, gitOpts) {
  const treeRes = runGitOrThrow(
    ['ls-tree', '-r', '-z', revision],
    gitOpts,
    'Failed to inspect commit tree',
  );
  const entries = treeRes.stdout.split('\0').filter((line) => line.length > 0);
  let hasRootSkillMd = false;

  for (const entry of entries) {
    const tabIndex = entry.indexOf('\t');
    if (tabIndex < 0) throw new Error('Malformed git tree entry');
    const meta = entry.slice(0, tabIndex).split(' ');
    const relPath = entry.slice(tabIndex + 1);
    const mode = meta[0];
    const type = meta[1];

    if (mode === '120000') {
      throw new Error(`Skill payload contains forbidden symlink: ${sanitizeText(relPath)}`);
    }
    if (mode === '160000' || type === 'commit') {
      throw new Error(`Skill payload contains forbidden submodule: ${sanitizeText(relPath)}`);
    }
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) {
      throw new Error(`Skill payload contains unsupported entry (${mode} ${type}): ${sanitizeText(relPath)}`);
    }

    const segments = relPath.split('/');
    for (const seg of segments) {
      if (!seg || seg === '.' || seg === '..' || seg.includes('\\') || seg.toLowerCase() === '.git') {
        throw new Error(`Skill payload contains forbidden path: ${sanitizeText(relPath)}`);
      }
    }

    if (relPath === 'SKILL.md') hasRootSkillMd = true;
  }

  if (!hasRootSkillMd) {
    throw new Error('Skill payload is missing root SKILL.md');
  }
}

function fetchVerifiedSkill(skill, revision, env) {
  const source = resolveRepositorySource(skill.repository);
  const { provenanceRepo } = source;
  let fetchTarget = source.fetchTarget;
  if (/^https:\/\/github\.com\/yumarea\/[a-z0-9-]+$/.test(fetchTarget)) {
    const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const ssh = env.AICG_SKILL_TRANSPORT === 'ssh' || (!env.AICG_SKILL_TRANSPORT &&
      fs.existsSync(path.join(checkout, '.git')) &&
      /^(?:ssh:\/\/)?git@github\.com[:/]yumarea\//i.test(spawnSync('git', ['remote', 'get-url', 'origin'],
        { cwd: checkout, env: buildGitEnv(env), encoding: 'utf8', timeout: 5000 }).stdout ?? ''));
    if (ssh) fetchTarget = fetchTarget.replace('https://github.com/', 'git@github.com:') + '.git';
  }
  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-companion-'));
  const repoDir = path.join(scratchRoot, 'repo');
  const emptyHooksDir = path.join(scratchRoot, 'empty-hooks');
  fs.mkdirSync(repoDir, { mode: 0o700 });
  fs.mkdirSync(emptyHooksDir, { mode: 0o700 });

  const gitOpts = {
    cwd: repoDir,
    env,
    timeoutMs: parseTimeoutMs(env),
    emptyHooksDir,
  };

  try {
    runGitOrThrow(['init', '--quiet', '-b', 'main'], gitOpts, 'Failed to initialize temporary git repository');

    const fetch = runGit(['fetch', '--no-tags', '--depth=1', '--', fetchTarget, revision], gitOpts);
    if (fetch.status !== 0) {
      throw new Error('Failed to fetch pinned revision. Check Git access and repository availability.');
    }

    const verifiedObj = runGit(['rev-parse', '--verify', '--quiet', `${revision}^{commit}`], gitOpts);
    const resolvedCommit = verifiedObj.stdout.trim().toLowerCase();
    if (verifiedObj.status !== 0 || resolvedCommit !== revision) {
      throw new Error(`Pinned commit ${revision} was not found in repository`);
    }

    // Verify commit tree before checking out any file to disk.
    validateGitTree(repoDir, revision, gitOpts);

    runGitOrThrow(
      ['checkout', '--detach', '--force', '--quiet', revision],
      gitOpts,
      'Failed to checkout pinned commit',
    );

    const headCheck = runGitOrThrow(['rev-parse', '--verify', 'HEAD'], gitOpts, 'Failed to verify checked-out HEAD');
    const actualHead = headCheck.stdout.trim().toLowerCase();
    if (actualHead !== revision) {
      throw new Error(`Checked-out commit mismatch: expected ${revision}, got ${actualHead}`);
    }

    // Verify root SKILL.md exists as a regular file and declares the expected skill name.
    const skillMdPath = path.join(repoDir, 'SKILL.md');
    const skillMdStat = lstatSafe(skillMdPath);
    if (!skillMdStat || !skillMdStat.isFile()) {
      throw new Error('Skill payload root SKILL.md is missing or not a regular file');
    }
    const skillMdContent = fs.readFileSync(skillMdPath, 'utf8');
    const declaredName = parseSkillFrontmatterName(skillMdContent);
    if (declaredName !== skill.id) {
      throw new Error(
        `Root SKILL.md name mismatch: expected "${skill.id}", found ${declaredName === null ? 'none' : `"${sanitizeText(declaredName)}"`}`,
      );
    }

    return {
      scratchRoot,
      repoDir,
      provenanceRepo,
      cleanup() {
        try {
          fs.rmSync(scratchRoot, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of own temporary scratch directory.
        }
      },
    };
  } catch (error) {
    try {
      fs.rmSync(scratchRoot, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup on failure.
    }
    throw error;
  }
}

function inspectParentPath(home, clientSegments) {
  let current = home;
  for (const segment of clientSegments) {
    current = path.join(current, segment);
    const stat = lstatSafe(current);
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      return { kind: 'symlink', path: current };
    }
    if (!stat.isDirectory()) {
      return { kind: 'not-directory', path: current };
    }
  }
  return { kind: 'ok', skillsDir: current };
}

function ensureSkillsDir(home, clientSegments) {
  let current = home;
  for (const segment of clientSegments) {
    current = path.join(current, segment);
    const stat = lstatSafe(current);
    if (!stat) {
      fs.mkdirSync(current);
      continue;
    }
    if (stat.isSymbolicLink()) {
      return { kind: 'symlink', path: current };
    }
    if (!stat.isDirectory()) {
      return { kind: 'not-directory', path: current };
    }
  }
  return { kind: 'ok', skillsDir: current };
}

function walkManagedTree(rootDir) {
  const files = Object.create(null);
  const dirs = [];

  function visit(currentDir, relPrefix) {
    const entries = fs.readdirSync(currentDir);
    for (const name of entries) {
      if (relPrefix === '' && name === PROVENANCE_FILE) continue;
      const absPath = path.join(currentDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      const stat = lstatSafe(absPath);
      if (!stat) {
        return { error: `Disappeared entry: ${relPath}` };
      }
      if (stat.isSymbolicLink()) {
        return { error: `Unexpected symlink in managed skill: ${relPath}` };
      }
      if (stat.isDirectory()) {
        dirs.push(relPath);
        const sub = visit(absPath, relPath);
        if (sub?.error) return sub;
      } else if (stat.isFile()) {
        files[relPath] = sha256Buffer(fs.readFileSync(absPath));
      } else {
        return { error: `Unsupported file type in managed skill: ${relPath}` };
      }
    }
    return null;
  }

  const issue = visit(rootDir, '');
  if (issue) return issue;
  return { files, dirs };
}

function inspectDestination(home, clientSegments, skillId) {
  const parentCheck = inspectParentPath(home, clientSegments);
  if (parentCheck.kind === 'symlink') {
    return { state: 'unmanaged', revision: null, detail: 'Client skills parent path is a symlink' };
  }
  if (parentCheck.kind === 'not-directory') {
    return { state: 'error', revision: null, detail: 'Client skills parent path is not a directory' };
  }

  const dest = path.join(parentCheck.skillsDir, skillId);
  const destStat = lstatSafe(dest);
  if (!destStat) {
    return { state: 'missing', revision: null, dest, skillsDir: parentCheck.skillsDir };
  }
  if (destStat.isSymbolicLink()) {
    return { state: 'unmanaged', revision: null, detail: 'Destination path is a symlink' };
  }
  if (!destStat.isDirectory()) {
    return { state: 'unmanaged', revision: null, detail: 'Destination path is not a directory' };
  }

  const provPath = path.join(dest, PROVENANCE_FILE);
  const provStat = lstatSafe(provPath);
  if (!provStat) {
    return { state: 'unmanaged', revision: null, detail: 'Existing directory is not managed by AICG' };
  }
  if (provStat.isSymbolicLink() || !provStat.isFile()) {
    return { state: 'unmanaged', revision: null, detail: 'Provenance marker is not a regular file' };
  }

  let provenance;
  try {
    provenance = JSON.parse(fs.readFileSync(provPath, 'utf8'));
  } catch {
    return { state: 'unmanaged', revision: null, detail: 'Provenance marker is not valid JSON' };
  }

  if (
    !provenance ||
    typeof provenance !== 'object' ||
    provenance.managedBy !== PROVENANCE_OWNER ||
    provenance.schemaVersion !== PROVENANCE_SCHEMA_VERSION ||
    provenance.id !== skillId
  ) {
    return { state: 'unmanaged', revision: null, detail: 'Provenance marker does not match AICG ownership' };
  }

  const recordedRevision =
    typeof provenance.revision === 'string' && SHA_PATTERN.test(provenance.revision)
      ? provenance.revision.toLowerCase()
      : null;

  if (
    !recordedRevision ||
    typeof provenance.treeHash !== 'string' ||
    !provenance.files ||
    typeof provenance.files !== 'object' ||
    Array.isArray(provenance.files)
  ) {
    return { state: 'modified', revision: recordedRevision, detail: 'Provenance metadata is corrupted' };
  }

  const expectedTreeHash = computeTreeHash(provenance.files);
  if (expectedTreeHash !== provenance.treeHash) {
    return { state: 'modified', revision: recordedRevision, detail: 'Provenance tree hash mismatch' };
  }

  const scanned = walkManagedTree(dest);
  if (scanned.error) {
    return { state: 'modified', revision: recordedRevision, detail: scanned.error };
  }

  const expectedKeys = Object.keys(provenance.files).sort();
  const actualKeys = Object.keys(scanned.files).sort();
  if (expectedKeys.length !== actualKeys.length) {
    return { state: 'modified', revision: recordedRevision, detail: 'Managed skill files differ from provenance manifest' };
  }

  const allowedDirs = new Set();
  for (let i = 0; i < expectedKeys.length; i += 1) {
    const relPath = expectedKeys[i];
    if (actualKeys[i] !== relPath || scanned.files[relPath] !== provenance.files[relPath]) {
      return { state: 'modified', revision: recordedRevision, detail: `Managed file modified: ${relPath}` };
    }
    const parts = relPath.split('/');
    for (let j = 1; j < parts.length; j += 1) {
      allowedDirs.add(parts.slice(0, j).join('/'));
    }
  }

  for (const dir of scanned.dirs) {
    if (!allowedDirs.has(dir)) {
      return { state: 'modified', revision: recordedRevision, detail: `Unexpected directory in managed skill: ${dir}` };
    }
  }

  return {
    state: 'managed',
    revision: recordedRevision,
    dest,
    skillsDir: parentCheck.skillsDir,
  };
}

function copyPayloadToStage(sourceRoot, stageDir) {
  const files = Object.create(null);

  function copyDir(srcDir, dstDir, relPrefix) {
    const entries = fs.readdirSync(srcDir);
    for (const name of entries) {
      if (relPrefix === '' && name === '.git') continue;
      if (relPrefix === '' && name === PROVENANCE_FILE) continue;
      if (name.toLowerCase() === '.git') {
        throw new Error(`Skill payload contains forbidden .git entry: ${relPrefix ? `${relPrefix}/${name}` : name}`);
      }
      const srcPath = path.join(srcDir, name);
      const dstPath = path.join(dstDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      const stat = lstatSafe(srcPath);
      if (!stat) {
        throw new Error(`Payload entry missing during staging: ${relPath}`);
      }
      if (stat.isSymbolicLink()) {
        throw new Error(`Skill payload contains forbidden symlink: ${relPath}`);
      }
      if (stat.isDirectory()) {
        fs.mkdirSync(dstPath);
        copyDir(srcPath, dstPath, relPath);
      } else if (stat.isFile()) {
        const data = fs.readFileSync(srcPath);
        fs.writeFileSync(dstPath, data, { mode: stat.mode & 0o777 });
        files[relPath] = sha256Buffer(data);
      } else {
        throw new Error(`Skill payload contains unsupported entry: ${relPath}`);
      }
    }
  }

  copyDir(sourceRoot, stageDir, '');
  return files;
}

function stageAndSwap({ home, clientSegments, skillId, revision, provenanceRepo, sourceDir, existingState }) {
  const dirCheck = ensureSkillsDir(home, clientSegments);
  if (dirCheck.kind === 'symlink') {
    return { status: 'unmanaged', revision: null, detail: 'Client skills parent path is a symlink' };
  }
  if (dirCheck.kind === 'not-directory') {
    return { status: 'error', revision: null, detail: 'Client skills parent path is not a directory' };
  }

  const skillsDir = dirCheck.skillsDir;
  const dest = path.join(skillsDir, skillId);
  const stageDir = fs.mkdtempSync(path.join(skillsDir, `.aicg-stage-${skillId}-`));
  let stageMoved = false;

  try {
    const files = copyPayloadToStage(sourceDir, stageDir);
    const provenance = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      managedBy: PROVENANCE_OWNER,
      id: skillId,
      repository: provenanceRepo,
      revision,
      treeHash: computeTreeHash(files),
      files,
    };
    fs.writeFileSync(
      path.join(stageDir, PROVENANCE_FILE),
      `${JSON.stringify(provenance, null, 2)}\n`,
      'utf8',
    );

    if (existingState.state === 'missing') {
      if (lstatSafe(dest)) {
        return { status: 'unmanaged', revision: null, detail: 'Destination appeared unexpectedly before swap' };
      }
      fs.renameSync(stageDir, dest);
      stageMoved = true;
      return { status: 'installed', revision };
    }

    const current = inspectDestination(home, clientSegments, skillId);
    if (current.state !== 'managed' || current.revision !== existingState.revision) {
      return { status: 'modified', revision: current.revision, detail: 'Destination changed during download' };
    }
    const backupDir = path.join(
      skillsDir,
      `.aicg-backup-${skillId}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
    );
    let backupMoved = false;

    try {
      fs.renameSync(dest, backupDir);
      backupMoved = true;
      fs.renameSync(stageDir, dest);
      stageMoved = true;
    } catch (swapError) {
      if (backupMoved && !lstatSafe(dest)) {
        try {
          fs.renameSync(backupDir, dest);
        } catch {
          // If rollback itself fails, surface the original swap error.
        }
      }
      throw swapError;
    }

    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of own backup after successful swap.
    }
    return { status: 'updated', revision };
  } finally {
    if (!stageMoved) {
      try {
        fs.rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of own staging directory.
      }
    }
  }
}

/**
 * Synchronously install, update, or inspect pinned companion skills across AI coding clients.
 *
 * @param {object} [options]
 * @param {'install'|'update'|'status'} [options.action='install'] Operation mode.
 * @param {string[]} [options.clients] Explicit client IDs; defaults to AICG_SKILL_CLIENTS or home detection.
 * @param {string[]} [options.skills] Explicit skill IDs; defaults to registry entries with autoInstall === true.
 * @param {string} [options.home=os.homedir()] Home directory root containing client config folders.
 * @param {Array<object>} [options.registry] Optional registry override array (used in tests).
 * @param {NodeJS.ProcessEnv} [options.env=process.env] Environment variables for client selection and git config.
 * @returns {{ ok: boolean, results: Array<{ id: string|null, client: string|null, status: string, revision: string|null, detail?: string }> }}
 */
export function manageCompanions({
  action = 'install',
  clients,
  skills,
  home = os.homedir(),
  registry,
  env = process.env,
} = {}) {
  const validationErrors = [];

  if (typeof action !== 'string' || !VALID_ACTIONS.has(action)) {
    validationErrors.push(makeResult(null, null, 'error', null, `Invalid action: ${String(action)}`));
  }
  if (typeof home !== 'string' || home.trim().length === 0) {
    validationErrors.push(makeResult(null, null, 'error', null, 'home must be a non-empty path string'));
  }

  const registryEntries = loadRegistryEntries(registry, validationErrors);
  const targetClients = typeof home === 'string' && home.trim().length > 0
    ? resolveClients(clients, home, env, validationErrors)
    : [];
  const targetSkills = registryEntries ? resolveSkills(skills, registryEntries, validationErrors) : [];

  if (!targetClients.length || !targetSkills.length) {
    validationErrors.push(makeResult(null, null, 'error', null, 'Select at least one client and skill'));
  }
  for (const entry of targetSkills) {
    if (!SHA_PATTERN.test(entry.revision ?? '')) {
      validationErrors.push(makeResult(entry.id, null, 'error', null, 'No pinned revision. Install this skill manually.'));
    }
  }
  if (validationErrors.length > 0) {
    return { ok: false, results: validationErrors };
  }

  const results = [];

  for (const skill of targetSkills) {
    const pinnedRevision = skill.revision.toLowerCase();
    const clientPlans = [];
    for (const client of targetClients) {
      const clientSegments = CLIENT_SKILL_DIRS[client];
      let inspected;
      try {
        inspected = inspectDestination(home, clientSegments, skill.id);
      } catch (error) {
        inspected = { state: 'error', revision: null, detail: sanitizeText(error.message) };
      }
      // Optional Skills follow updates only on clients where the user opted in.
      if (skills === undefined && !skill.autoInstall && ['missing', 'unmanaged'].includes(inspected.state)) continue;
      clientPlans.push({ client, clientSegments, inspected });
    }

    if (action === 'status') {
      for (const { client, inspected } of clientPlans) {
        if (inspected.state === 'missing') {
          results.push(makeResult(skill.id, client, 'missing', null, 'Companion skill is not installed'));
        } else if (inspected.state === 'managed') {
          if (inspected.revision === pinnedRevision) {
            results.push(makeResult(skill.id, client, 'unchanged', pinnedRevision));
          } else {
            results.push(
              makeResult(
                skill.id,
                client,
                'outdated',
                inspected.revision,
                `Update available: pinned revision is ${pinnedRevision}`,
              ),
            );
          }
        } else {
          results.push(makeResult(skill.id, client, inspected.state, inspected.revision, inspected.detail));
        }
      }
      continue;
    }

    // For install/update, download once only if at least one client requires convergence.
    const needsConvergence = clientPlans.some(
      ({ inspected }) =>
        inspected.state === 'missing' ||
        (inspected.state === 'managed' && inspected.revision !== pinnedRevision),
    );

    let fetched = null;
    let fetchErrorDetail = null;

    if (needsConvergence) {
      try {
        fetched = fetchVerifiedSkill(skill, pinnedRevision, env);
      } catch (error) {
        fetchErrorDetail = sanitizeText(error.message || 'Failed to fetch companion skill');
      }
    }

    try {
      for (const { client, clientSegments, inspected } of clientPlans) {
        if (inspected.state === 'managed' && inspected.revision === pinnedRevision) {
          results.push(makeResult(skill.id, client, 'unchanged', pinnedRevision));
          continue;
        }
        if (inspected.state === 'modified' || inspected.state === 'unmanaged' || inspected.state === 'error') {
          results.push(makeResult(skill.id, client, inspected.state, inspected.revision, inspected.detail));
          continue;
        }
        if (!fetched) {
          results.push(makeResult(skill.id, client, 'error', inspected.revision, fetchErrorDetail));
          continue;
        }

        try {
          const outcome = stageAndSwap({
            home,
            clientSegments,
            skillId: skill.id,
            revision: pinnedRevision,
            provenanceRepo: fetched.provenanceRepo,
            sourceDir: fetched.repoDir,
            existingState: inspected,
          });
          results.push(makeResult(skill.id, client, outcome.status, outcome.revision, outcome.detail));
        } catch (error) {
          results.push(
            makeResult(
              skill.id,
              client,
              'error',
              inspected.revision,
              sanitizeText(error.message || 'Failed to stage or swap companion skill'),
            ),
          );
        }
      }
    } finally {
      if (fetched) fetched.cleanup();
    }
  }

  const ok = results.every((entry) => !FAILURE_STATUSES.has(entry.status));
  return { ok, results };
}

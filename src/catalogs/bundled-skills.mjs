import path from 'node:path';
import { PACKAGE_ROOT } from '../kernel/config/constants.mjs';
import { usageError } from '../kernel/index.mjs';
import { readBoundedTextTree, readJson } from '../adapters/filesystem/index.mjs';
import { isSafeRelative, normalizeRelative, sha256 } from '../shared/index.mjs';

export const BUNDLED_SKILLS_REGISTRY_PATH = 'assets/registries/bundled-skills-registry.json';
export const BUNDLED_SKILL_LOCALES = Object.freeze(['en', 'zh-CN', 'ja', 'ko', 'fr']);

const SAFE_SKILL_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const HEX_40 = /^[a-f0-9]{40}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const GITHUB_REPO = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const TIERS = new Set(['required', 'optional']);
const SYNC_MODES = new Set(['upstream-repo', 'local-adapter']);
const EXCLUDED_WHITELIST_FILE = /(?:^|\/)(?:test|tests|\.git)\/|(?:^|\/)(?:package\.json|README\.md|UPSTREAM\.md)$/;

let cachedPackageRegistry = null;
const cachedPackageBundles = new Map();

function compareCodePoints(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function invalid(message) {
  return new Error(`Bundled Skills registry is invalid: ${message}`);
}

function assertStringArray(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw invalid(`${label} must be an array of non-empty strings.`);
  }
}

function assertLocaleMap(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${label} must be an object keyed by ${BUNDLED_SKILL_LOCALES.join(', ')}.`);
  }
  for (const locale of BUNDLED_SKILL_LOCALES) {
    if (typeof value[locale] !== 'string' || !value[locale].trim()) {
      throw invalid(`${label}.${locale} must be a non-empty string.`);
    }
  }
}

export function computeBundledSkillTreeSha256(entries) {
  const ordered = [...entries]
    .map((entry) => ({ relative: normalizeRelative(entry.relative), content: String(entry.content) }))
    .sort((left, right) => compareCodePoints(left.relative, right.relative));
  const payload = ordered
    .map((entry) => `${entry.relative}\0${sha256(entry.content)}\n`)
    .join('');
  return sha256(payload);
}

export function validateBundledSkillsRegistry(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw invalid('registry must be a JSON object.');
  }
  if (document.schemaVersion !== 1) throw invalid('schemaVersion must be 1.');
  if (!Array.isArray(document.skills) || document.skills.length === 0) {
    throw invalid('skills must be a non-empty array.');
  }
  const seenIds = new Set();
  for (const [index, entry] of document.skills.entries()) {
    const where = `skills[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid(`${where} must be an object.`);
    if (typeof entry.id !== 'string' || !SAFE_SKILL_ID.test(entry.id)) throw invalid(`${where}.id is invalid.`);
    if (seenIds.has(entry.id)) throw invalid(`duplicate skill id "${entry.id}".`);
    seenIds.add(entry.id);
    if (!TIERS.has(entry.tier)) throw invalid(`${where}.tier must be required or optional.`);
    if (entry.tier === 'required' && !['always', 'existing'].includes(entry.when)) {
      throw invalid(`${where}.when must be always or existing for required skills.`);
    }
    if (entry.tier === 'optional' && entry.when !== 'selected') {
      throw invalid(`${where}.when must be selected for optional skills.`);
    }
    if (!SYNC_MODES.has(entry.syncMode)) throw invalid(`${where}.syncMode must be upstream-repo or local-adapter.`);
    if (typeof entry.repository !== 'string' || !GITHUB_REPO.test(entry.repository)) {
      throw invalid(`${where}.repository must be a GitHub repository URL.`);
    }
    if (typeof entry.ref !== 'string' || !HEX_40.test(entry.ref)) {
      throw invalid(`${where}.ref must be a 40-hex commit SHA.`);
    }
    if (entry.assetDir !== `assets/skills/${entry.id}`) {
      throw invalid(`${where}.assetDir must equal assets/skills/${entry.id}.`);
    }
    if (!Array.isArray(entry.files) || entry.files.length === 0) {
      throw invalid(`${where}.files must be a non-empty array.`);
    }
    const seenFiles = new Set();
    for (const file of entry.files) {
      if (typeof file !== 'string' || !isSafeRelative(file) || normalizeRelative(file) !== file) {
        throw invalid(`${where}.files contains unsafe path "${file}".`);
      }
      if (EXCLUDED_WHITELIST_FILE.test(file)) {
        throw invalid(`${where}.files must exclude non-runtime file "${file}".`);
      }
      if (seenFiles.has(file)) throw invalid(`${where}.files contains duplicate path "${file}".`);
      seenFiles.add(file);
    }
    if (!seenFiles.has('SKILL.md')) throw invalid(`${where}.files must include SKILL.md.`);
    if (typeof entry.treeSha256 !== 'string' || !HEX_64.test(entry.treeSha256)) {
      throw invalid(`${where}.treeSha256 must be 64 lowercase hex characters.`);
    }
    assertStringArray(entry.routeProfiles, `${where}.routeProfiles`);
    assertStringArray(entry.permissions, `${where}.permissions`);
    assertStringArray(entry.externalDependencies, `${where}.externalDependencies`);
    assertLocaleMap(entry.labels, `${where}.labels`);
    assertLocaleMap(entry.descriptions, `${where}.descriptions`);
  }
  return document;
}

export function loadBundledSkillsRegistry({ root = PACKAGE_ROOT } = {}) {
  const isDefaultRoot = path.resolve(root) === path.resolve(PACKAGE_ROOT);
  if (isDefaultRoot && cachedPackageRegistry) return structuredClone(cachedPackageRegistry);
  let parsed;
  try {
    parsed = readJson(path.join(root, BUNDLED_SKILLS_REGISTRY_PATH));
  } catch (error) {
    throw invalid(error.message);
  }
  const validated = validateBundledSkillsRegistry(parsed);
  if (isDefaultRoot) cachedPackageRegistry = structuredClone(validated);
  return validated;
}

export function optionalBundledSkills(registry = loadBundledSkillsRegistry()) {
  return registry.skills.filter((skill) => skill.tier === 'optional');
}

export function optionalBundledSkillIds(registry = loadBundledSkillsRegistry()) {
  return optionalBundledSkills(registry).map((skill) => skill.id);
}

export function validateOptionalSkills(optionalSkills, registry = loadBundledSkillsRegistry()) {
  if (!Array.isArray(optionalSkills)) {
    throw usageError('config.optionalSkills must be an array of optional bundled Skill ids.');
  }
  const byId = new Map(registry.skills.map((skill) => [skill.id, skill]));
  const optionalIds = optionalBundledSkillIds(registry);
  const seen = new Set();
  for (const id of optionalSkills) {
    if (typeof id !== 'string' || !SAFE_SKILL_ID.test(id)) {
      throw usageError(`config.optionalSkills contains an invalid Skill id: ${String(id)}.`);
    }
    if (seen.has(id)) {
      throw usageError(`config.optionalSkills must not contain duplicate id: ${id}.`);
    }
    seen.add(id);
    const entry = byId.get(id);
    if (!entry) {
      throw usageError(`Unsupported optional Skill "${id}". Allowed values: ${optionalIds.join(', ')}.`);
    }
    if (entry.tier === 'required') {
      throw usageError(`Skill "${id}" is required and managed automatically; remove it from optionalSkills.`);
    }
  }
  return [...optionalSkills];
}

export function resolveActiveBundledSkills({ existingDevelopment = false, optionalSkills = [] } = {}, registry = loadBundledSkillsRegistry()) {
  const selected = new Set(optionalSkills ?? []);
  return registry.skills.filter((entry) => entry.when === 'always'
    || (entry.when === 'existing' && existingDevelopment)
    || (entry.when === 'selected' && selected.has(entry.id)));
}

export function loadBundledSkillFiles(idOrEntry, { root = PACKAGE_ROOT, verifyTree = true } = {}) {
  const isDefaultRoot = path.resolve(root) === path.resolve(PACKAGE_ROOT);
  const entry = typeof idOrEntry === 'string'
    ? loadBundledSkillsRegistry({ root }).skills.find((item) => item.id === idOrEntry)
    : idOrEntry;
  if (!entry) throw new Error(`Unknown bundled Skill: ${String(idOrEntry)}.`);
  if (isDefaultRoot && verifyTree && cachedPackageBundles.has(entry.id)) {
    const cached = cachedPackageBundles.get(entry.id);
    return {
      entry: structuredClone(cached.entry),
      canonicalRoot: cached.canonicalRoot,
      entryPath: cached.entryPath,
      files: cached.files.map((file) => ({ ...file })),
    };
  }
  const tree = readBoundedTextTree(path.join(root, entry.assetDir));
  const byRelative = new Map(tree.map((file) => [file.relative, file.content]));
  const orderedFiles = [...entry.files].sort(compareCodePoints);
  const selected = orderedFiles.map((relative) => {
    if (!byRelative.has(relative)) {
      throw new Error(`Bundled Skill "${entry.id}" is missing whitelisted file: ${relative}.`);
    }
    return { relative, content: byRelative.get(relative) };
  });
  if (verifyTree) {
    const actualSha = computeBundledSkillTreeSha256(selected);
    if (actualSha !== entry.treeSha256) {
      throw new Error(`Bundled Skill tree digest mismatch for "${entry.id}": expected ${entry.treeSha256}, got ${actualSha}.`);
    }
  }
  const canonicalRoot = `docs/ai/skills/${entry.id}`;
  const kind = entry.id === 'task-team' ? 'task-team-skill-file' : 'bundled-skill';
  const source = `asset:${entry.id}`;
  const files = selected.map(({ relative, content }) => ({
    relative,
    path: `${canonicalRoot}/${relative}`,
    content,
    kind,
    source,
  }));
  const result = {
    entry: structuredClone(entry),
    canonicalRoot,
    entryPath: `${canonicalRoot}/SKILL.md`,
    files,
  };
  if (isDefaultRoot && verifyTree) {
    cachedPackageBundles.set(entry.id, {
      entry: structuredClone(entry),
      canonicalRoot,
      entryPath: result.entryPath,
      files: files.map((file) => ({ ...file })),
    });
  }
  return result;
}

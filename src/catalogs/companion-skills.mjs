import path from 'node:path';
import { PACKAGE_ROOT } from '../kernel/config/constants.mjs';
import { readJson } from '../adapters/filesystem/index.mjs';

export const COMPANION_SKILLS_REGISTRY_PATH = 'assets/registries/companion-skills-registry.json';
export const COMPANION_SKILL_LOCALES = Object.freeze(['en', 'zh-CN', 'ja', 'ko', 'fr']);

const SAFE_SKILL_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const GITHUB_REPO = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const WHEN_VALUES = new Set(['always', 'existing', 'optional']);
const DISALLOWED_SNAPSHOT_KEYS = ['ref', 'treeSha256', 'assetDir', 'files', 'syncMode', 'tier'];

let cachedCompanionRegistry = null;

function invalid(message) {
  return new Error(`Companion Skills registry is invalid: ${message}`);
}

function assertStringArray(value, label, { maxLength = 32 } = {}) {
  if (!Array.isArray(value) || value.length > maxLength || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw invalid(`${label} must be a bounded array of non-empty strings.`);
  }
}

function assertLocaleMap(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${label} must be an object keyed by ${COMPANION_SKILL_LOCALES.join(', ')}.`);
  }
  for (const locale of COMPANION_SKILL_LOCALES) {
    if (typeof value[locale] !== 'string' || !value[locale].trim()) {
      throw invalid(`${label}.${locale} must be a non-empty string.`);
    }
  }
}

/** Validate the pure metadata registry of independent companion Skills. */
export function validateCompanionSkillsRegistry(document) {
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
    for (const forbidden of DISALLOWED_SNAPSHOT_KEYS) {
      if (Object.hasOwn(entry, forbidden)) {
        throw invalid(`${where} must not declare bundled snapshot field "${forbidden}".`);
      }
    }
    if (typeof entry.id !== 'string' || !SAFE_SKILL_ID.test(entry.id)) throw invalid(`${where}.id is invalid.`);
    if (seenIds.has(entry.id)) throw invalid(`duplicate skill id "${entry.id}".`);
    seenIds.add(entry.id);
    if (typeof entry.repository !== 'string' || !GITHUB_REPO.test(entry.repository)) {
      throw invalid(`${where}.repository must be a GitHub repository URL.`);
    }
    if (!WHEN_VALUES.has(entry.when)) {
      throw invalid(`${where}.when must be always, existing, or optional.`);
    }
    assertStringArray(entry.routeProfiles, `${where}.routeProfiles`);
    assertStringArray(entry.capabilities, `${where}.capabilities`);
    if (entry.capabilities.length === 0) throw invalid(`${where}.capabilities must be non-empty.`);
    assertStringArray(entry.permissions, `${where}.permissions`);
    assertStringArray(entry.externalDependencies, `${where}.externalDependencies`);
    assertLocaleMap(entry.labels, `${where}.labels`);
    assertLocaleMap(entry.descriptions, `${where}.descriptions`);
  }
  return document;
}

/** Load and validate the companion Skills metadata registry. */
export function loadCompanionSkillsRegistry({ root = PACKAGE_ROOT } = {}) {
  const isDefaultRoot = path.resolve(root) === path.resolve(PACKAGE_ROOT);
  if (isDefaultRoot && cachedCompanionRegistry) return structuredClone(cachedCompanionRegistry);
  let parsed;
  try {
    parsed = readJson(path.join(root, COMPANION_SKILLS_REGISTRY_PATH));
  } catch (error) {
    throw invalid(error.message);
  }
  const validated = validateCompanionSkillsRegistry(parsed);
  if (isDefaultRoot) cachedCompanionRegistry = structuredClone(validated);
  return validated;
}

/** Return the ordered list of known companion Skill IDs. */
export function companionSkillIds(registry = loadCompanionSkillsRegistry()) {
  return registry.skills.map((skill) => skill.id);
}

/** Look up metadata for a single known companion Skill by ID. */
export function findCompanionSkill(id, registry = loadCompanionSkillsRegistry()) {
  return registry.skills.find((skill) => skill.id === id) ?? null;
}

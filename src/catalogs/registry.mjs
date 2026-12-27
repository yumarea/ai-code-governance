import path from 'node:path';
import { CONFIG_PATH, PACKAGE_ROOT, SUPPORTED_CLIENTS } from '../constants.mjs';
import { readJson } from '../adapters/filesystem/index.mjs';
import { usageError } from '../kernel/index.mjs';
import { loadGoldenPathPack } from '../modules/stack-packs/index.mjs';

/** Historical governance roots, kept in this order because they feed a recorded hash. */
const LEGACY_GOVERNANCE_ROOTS = Object.freeze([
  'AGENTS.md',
  'CLAUDE.md',
  '.cursor/rules',
  '.claude/skills',
  '.agents/skills',
  'docs/ai',
  'docs/development',
  // The single delivery workflow document sits at the docs root, next to the canonical AI
  // governance root. It is generated governance, so the scanner must never report it as
  // unowned production source and init must be allowed to write it.
  'docs/WORKFLOW.md',
  CONFIG_PATH,
]);

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const item of Object.values(value)) deepFreeze(item);
  return value;
}

let cachedAgentRegistry = null;
let cachedCapabilityRegistry = null;
let cachedGovernanceRoots = null;
let cachedDeclaredSkillDirectories = null;

export function loadAgentRegistry() {
  if (cachedAgentRegistry) return cachedAgentRegistry;
  const registry = readJson(path.join(PACKAGE_ROOT, 'assets/registries/agent-registry.json'));
  if (registry.schema_version !== 1 || !Array.isArray(registry.agents)) {
    throw new Error('Agent registry is invalid.');
  }
  const ids = registry.agents.map((agent) => agent.id);
  for (const id of SUPPORTED_CLIENTS) {
    if (!ids.includes(id)) throw new Error(`Agent registry is missing ${id}.`);
  }
  cachedAgentRegistry = deepFreeze(registry);
  return cachedAgentRegistry;
}

/**
 * Built-in clients `--clients all` selects, in registry declaration order.
 *
 * `built_in` is deliberate: the registry also carries client entries (generic, deepseek)
 * that are selectable by id but are not part of the one-shot all-client scope, and a bare
 * `SUPPORTED_CLIENTS` list cannot distinguish them. New built-in clients are declared once
 * in the registry and every scope derivation follows.
 */
export function allBuiltInClientIds(registry = loadAgentRegistry()) {
  return registry.agents.filter((agent) => agent.built_in === true).map((agent) => agent.id);
}

export function loadCapabilityRegistry() {
  if (cachedCapabilityRegistry) return cachedCapabilityRegistry;
  const registry = readJson(path.join(PACKAGE_ROOT, 'assets/registries/capability-pack-registry.json'));
  if (registry.schema_version !== 1 || !Array.isArray(registry.packs)) {
    throw new Error('Capability pack registry is invalid.');
  }
  const ids = new Set();
  for (const pack of registry.packs) {
    if (!pack || typeof pack !== 'object' || typeof pack.id !== 'string' || pack.id.length === 0 || ids.has(pack.id)) {
      throw new Error('Capability pack registry has an invalid or duplicate pack ID.');
    }
    ids.add(pack.id);
    if (pack.contract === undefined) continue;
    if (!pack.contract || typeof pack.contract !== 'object' || Array.isArray(pack.contract)) {
      throw new Error(`Capability pack registry contract is invalid for ${pack.id}.`);
    }
    const keys = Object.keys(pack.contract);
    if (keys.length !== 1 || keys[0] !== 'goldenPathPackId' || typeof pack.contract.goldenPathPackId !== 'string' || pack.contract.goldenPathPackId.length === 0) {
      throw new Error(`Capability pack registry contract is invalid for ${pack.id}.`);
    }
  }
  cachedCapabilityRegistry = deepFreeze(registry);
  return cachedCapabilityRegistry;
}

/**
 * Resolve an opt-in Golden Path contract for a legacy capability entry.
 *
 * Stack detection intentionally does not call this function: a generic React or Node project
 * must never become a Golden Path project solely because it matched legacy registry evidence.
 */
export function resolveGoldenPathPackForCapability(id, registry = loadCapabilityRegistry()) {
  const entry = registry.packs.find((candidate) => candidate.id === id);
  if (!entry) throw usageError(`Unsupported technology stack: ${id}`);
  if (!entry.contract) return null;
  return loadGoldenPathPack(entry.contract.goldenPathPackId);
}

export function resolveAgents(ids, registry = loadAgentRegistry()) {
  const requested = [...new Set(ids)];
  if (requested.length === 0) throw usageError('Select at least one agent.');
  return requested.map((id) => {
    const agent = registry.agents.find((candidate) => candidate.id === id);
    if (!agent) throw usageError(`Unsupported agent: ${id}`);
    return agent;
  });
}
export function resolvePacks(ids, registry = loadCapabilityRegistry()) {
  const requested = [...new Set(ids)];
  if (requested.length === 0) throw usageError('Select at least one technology stack.');
  return requested.map((id) => {
    const pack = registry.packs.find((candidate) => candidate.id === id);
    if (!pack) throw usageError(`Unsupported technology stack: ${id}`);
    return pack;
  });
}

/**
 * The registry is the single source of truth for where each client reads Skills and rules.
 * Every generated adapter path derives from this map. Previously each generator repeated its
 * own `clients.includes('claude-code')` branch, which meant adding one client required editing
 * eight call sites and any missed site silently generated an unreachable adapter.
 */
export function skillDirectoryOwners(registry = loadAgentRegistry()) {
  const owners = new Map();
  for (const agent of registry.agents) {
    for (const directory of agent.skill_directories ?? []) {
      if (!owners.has(directory)) owners.set(directory, []);
      owners.get(directory).push(agent.id);
    }
  }
  return owners;
}

/** Adapter roots to write for the selected clients, in registry declaration order. */
export function selectedSkillDirectories(clients, registry = loadAgentRegistry()) {
  const selected = new Set(clients);
  return [...skillDirectoryOwners(registry).entries()]
    .filter(([, owners]) => owners.some((id) => selected.has(id)))
    .map(([directory]) => directory);
}

/** Governance-owned roots a scanner must never classify as production source. */
export function governanceRoots(registry = loadAgentRegistry()) {
  if (registry === cachedAgentRegistry && cachedGovernanceRoots) return [...cachedGovernanceRoots];
  // Roots feed `input_fingerprint`, so their order is part of a repository's recorded hash.
  // The legacy roots keep their historical position and any root a newly registered client
  // introduces is appended in sorted order. That keeps existing recorded approvals valid
  // while still covering every directory an agent can read governance from.
  const roots = new Set(LEGACY_GOVERNANCE_ROOTS);
  for (const agent of registry.agents) {
    if (agent.instruction_entry) roots.add(agent.instruction_entry);
    for (const directory of agent.skill_directories ?? []) roots.add(directory);
    for (const directory of agent.rule_directories ?? []) roots.add(directory);
  }
  const known = LEGACY_GOVERNANCE_ROOTS.filter((relative) => roots.has(relative));
  const added = [...roots].filter((relative) => !LEGACY_GOVERNANCE_ROOTS.includes(relative)).sort();
  const result = [...known, ...added];
  if (registry === cachedAgentRegistry) cachedGovernanceRoots = Object.freeze(result);
  return [...result];
}

/** Registry-declared directories an agent reads governance from, excluding entry files. */
export function declaredGovernanceDirectories(registry = loadAgentRegistry()) {
  return governanceRoots(registry).filter((relative) => !/\.[a-z0-9]+$/i.test(relative));
}

/** Registry-declared Skill directories only. */
export function declaredSkillDirectories(registry = loadAgentRegistry()) {
  if (registry === cachedAgentRegistry && cachedDeclaredSkillDirectories) return [...cachedDeclaredSkillDirectories];
  const dirs = [...skillDirectoryOwners(registry).keys()];
  if (registry === cachedAgentRegistry) cachedDeclaredSkillDirectories = Object.freeze(dirs);
  return [...dirs];
}

/**
 * Repository-home directory of every registered client's governance (`.claude`, `.dsh`, ...).
 *
 * Modules that classify a client's repository home as governance derive it here instead of
 * repeating client names, so registering a client needs no module edit. `docs/ai` is the
 * canonical root rather than a client home and is deliberately excluded.
 */
export function clientGovernanceHomeDirectories(registry = loadAgentRegistry()) {
  const homes = new Set();
  for (const agent of registry.agents) {
    for (const directory of [...(agent.skill_directories ?? []), ...(agent.rule_directories ?? [])]) {
      const home = String(directory).split('/')[0];
      if (home && home !== 'docs') homes.add(home);
    }
  }
  return [...homes].sort();
}

/**
 * Boundary helpers over the registered client governance homes. Build once per module so the
 * registry is read a single time instead of once per scanned file.
 */
export function clientGovernanceMatchers(registry = loadAgentRegistry()) {
  const homes = clientGovernanceHomeDirectories(registry);
  const set = new Set(homes);
  return {
    homes,
    /** True when the path's first segment is a client governance home. */
    isPath(relative) {
      if (typeof relative !== 'string') return false;
      return set.has(relative.replaceAll('\\', '/').split('/')[0]);
    },
    /** True when any segment of the path is a client governance home. */
    touches(relative) {
      if (typeof relative !== 'string') return false;
      return relative.replaceAll('\\', '/').split('/').some((segment) => set.has(segment));
    },
  };
}

/**
 * Clients whose governance footprint already exists in the repository.
 *
 * Client scope is the one choice AICG refuses to guess silently, because the answer decides
 * which adapter trees get written. A repository that already carries a client's governance
 * directory has answered that question itself, so the answer can be read instead of asked.
 *
 * The signal is a declared root, not a Skill file inside it: `.claude/settings.json` proves
 * Claude Code as well as `.claude/skills/x/SKILL.md` does, and an operator who deleted every
 * Skill still has the client. Roots come from the registry, so registering a client teaches
 * this function about it instead of requiring another branch here.
 *
 * `.agents` is declared by codex, cursor, antigravity and generic, so on its own it cannot
 * name a client, and neither can `AGENTS.md`. A shared root is only reported when nothing
 * else already covers one of its owners - a Cursor repository carries `.cursor/rules` next
 * to `.agents/skills`, and an Antigravity repository carries `.agents/rules` inside `.agents`,
 * so neither must be reported as also using codex.
 *
 * Returns null when the repository shows no footprint at all: silence is not ambiguity, and
 * a guess there writes adapter trees for tools that are not present.
 */
export function inferClientScopeFromRepository(relativePaths, registry = loadAgentRegistry()) {
  const owners = new Map();
  const directoryOwners = new Map();
  const add = (byPath, root, client) => {
    if (!root) return;
    if (!byPath.has(root)) byPath.set(root, new Set());
    byPath.get(root).add(client);
  };
  for (const agent of registry.agents) {
    // A client can opt out of repository inference when its declared roots are too common to
    // prove anything: `.github/` is present in almost every repository, so seeing it must not
    // silently switch Copilot on.
    if (agent.inferable === false) continue;
    add(owners, agent.instruction_entry, agent.id);
    for (const directory of [...(agent.skill_directories ?? []), ...(agent.rule_directories ?? [])]) {
      const normalized = String(directory);
      add(owners, normalized.split('/')[0], agent.id);
      add(directoryOwners, normalized, agent.id);
    }
  }
  for (const [directory, candidates] of directoryOwners) {
    const home = directory.split('/')[0];
    if (owners.get(home).size > 1 && candidates.size === 1) owners.set(directory, candidates);
  }
  const present = [...new Set(relativePaths ?? [])];
  const matched = [];
  for (const [root, candidates] of owners) {
    const path = present.find((relative) => relative === root || relative.startsWith(`${root}/`));
    if (path !== undefined) matched.push({ root, path, candidates: [...candidates] });
  }
  if (matched.length === 0) return null;
  const selected = new Set();
  for (const entry of matched) if (entry.candidates.length === 1) selected.add(entry.candidates[0]);
  const evidence = [];
  for (const entry of matched) {
    // Shared roots are satisfied when an unambiguous root already named one of their owners.
    const unambiguous = entry.candidates.length === 1;
    const covered = entry.candidates.find((id) => selected.has(id));
    const inferred = unambiguous ? entry.candidates[0] : covered ?? entry.candidates[0];
    selected.add(inferred);
    evidence.push({ root: entry.root, path: entry.path, candidates: entry.candidates, inferred, shared: !unambiguous });
  }
  const order = registry.agents.map((agent) => agent.id);
  const clients = order.filter((id) => selected.has(id));
  return { clients, evidence };
}

function expandRegistryPath(candidate, { home, env }) {
  let value = String(candidate)
    .replace(/[%]([A-Za-z_][A-Za-z0-9_]*)[%]/g, (match, name) => env[name] ?? match)
    .replace(/[$][{]([A-Za-z_][A-Za-z0-9_]*)[}]|[$]([A-Za-z_][A-Za-z0-9_]*)/g, (match, braced, bare) => env[braced ?? bare] ?? match);
  if (value === '~') value = home;
  else if (/^~[\\/]/.test(value)) value = home + '/' + value.slice(2);
  return value.split('\\').join('/');
}

/**
 * Expand registry-declared installation/config paths for an agent on the current platform.
 */
export function resolveAgentDetectPaths(agent, { home = '', platform = process.platform, env = process.env } = {}) {
  const candidates = [...(agent?.detect_paths ?? []), ...((agent?.detect_paths_by_platform ?? {})[platform] ?? [])];
  return candidates.map((candidate) => expandRegistryPath(candidate, { home, env }));
}

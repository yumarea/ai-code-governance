import path from 'node:path';
import { readText } from '../../adapters/filesystem/index.mjs';
import { canonicalPath } from './layout.mjs';

function yamlName(line, indent) {
  const match = line.match(new RegExp(`^ {${indent}}(?:([A-Za-z0-9_-]+)|["']([A-Za-z0-9_-]+)["']):\\s*$`));
  return match?.[1] ?? match?.[2] ?? null;
}

function startsTopLevelYamlNode(line) {
  return line.length > 0 && !/^\s/.test(line) && !/^\s*#/.test(line);
}

function normalizeContextMapping(content) {
  const issues = [];
  const frames = [{ indent: -1, name: null, keys: new Set() }];
  let topLevel = null;
  const lines = content.split(/\r?\n/).map((line) => {
    if (/^\s*(?:#.*)?$/.test(line)) return line;
    const formal = topLevel === 'base' || topLevel === 'profiles';
    const match = line.match(/^( *)(?:([A-Za-z0-9_-]+)|"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)'):\s*(.*?)\s*$/);
    if (!match) {
      // This parser accepts a deliberately small block-mapping subset. Explicit,
      // escaped, merge, anchor, and flow mapping keys must never shadow a route.
      if (startsTopLevelYamlNode(line) || (formal && !/^ +-\s+/.test(line))) {
        issues.push('unsupported mapping syntax in context-map routing');
      }
      return line;
    }
    const indent = match[1].length;
    const name = match[2] ?? match[3] ?? match[4];
    const value = match[5].replace(/\s+#.*$/, '');
    if (indent === 0) topLevel = name;
    while (frames.length > 1 && frames.at(-1).indent >= indent) frames.pop();
    const parent = frames.at(-1);
    if (parent.keys.has(name)) issues.push(`duplicate mapping key ${name} in context-map routing`);
    parent.keys.add(name);
    const inRouting = topLevel === 'base' || topLevel === 'profiles';
    if (inRouting) {
      const container = indent === 0 || (topLevel === 'profiles' && indent === 2);
      if ((container && value !== '')
        || (name === 'conditional' && !['', '{}'].includes(value))
        || (name === 'required' && !['', '[]'].includes(value))
        || (/^[{&*!?]/.test(value) && !(name === 'conditional' && value === '{}'))) {
        issues.push(`unsupported mapping syntax for ${name} in context-map routing`);
      }
    }
    if (value === '') frames.push({ indent, name, keys: new Set() });
    return `${match[1]}${name}:${value ? ` ${value}` : ''}`;
  });
  return { lines, issues };
}

function contextBudgetValues(lines) {
  const values = {};
  const issues = [];
  let seenHeader = 0;
  let inBudget = false;
  for (const line of lines) {
    if (line === 'context_budget:') { seenHeader += 1; inBudget = true; continue; }
    if (!inBudget) continue;
    if (startsTopLevelYamlNode(line)) { inBudget = false; continue; }
    const match = line.match(/^ {2}(startup_max_tokens|profile_max_tokens|max_required_files): (\d+)$/);
    if (!match) {
      if (/^ {2}\S/.test(line)) issues.push(`unsupported context_budget syntax: ${line.trim()}`);
      continue;
    }
    if (Object.hasOwn(values, match[1])) { issues.push(`duplicate context_budget key ${match[1]}`); continue; }
    values[match[1]] = Number(match[2]);
  }
  if (seenHeader !== 1) issues.push(`context-map must declare exactly one top-level context_budget container; found ${seenHeader}`);
  for (const key of ['startup_max_tokens', 'profile_max_tokens', 'max_required_files']) {
    if (!Object.hasOwn(values, key)) issues.push(`context_budget must declare ${key}`);
    else if (!Number.isSafeInteger(values[key]) || values[key] < 1) issues.push(`context_budget.${key} must be a positive integer`);
  }
  return { values, issues };
}

export function contextMapStructure(content) {
  const { lines, issues } = normalizeContextMapping(content);
  const profilesHeaders = lines.flatMap((line, index) => line === 'profiles:' ? [index] : []);
  const baseHeaders = lines.flatMap((line, index) => line === 'base:' ? [index] : []);
  if (profilesHeaders.length !== 1) issues.push(`expected exactly one top-level profiles container; found ${profilesHeaders.length}`);
  if (baseHeaders.length !== 1) issues.push(`expected exactly one top-level base profile; found ${baseHeaders.length}`);

  let base = null;
  if (baseHeaders.length === 1) {
    const start = baseHeaders[0];
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      if (startsTopLevelYamlNode(lines[index])) {
        end = index;
        break;
      }
    }
    base = { name: 'base', lines: lines.slice(start, end) };
  }

  const profiles = new Map();
  if (profilesHeaders.length === 1) {
    const start = profilesHeaders[0];
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      if (startsTopLevelYamlNode(lines[index])) {
        end = index;
        break;
      }
    }
    const starts = [];
    for (let index = start + 1; index < end; index += 1) {
      const name = yamlName(lines[index], 2);
      if (name) starts.push({ name, index });
    }
    for (let index = 0; index < starts.length; index += 1) {
      const current = starts[index];
      if (profiles.has(current.name)) {
        issues.push(`duplicate profile ${current.name}`);
        continue;
      }
      profiles.set(current.name, {
        name: current.name,
        lines: lines.slice(current.index, starts[index + 1]?.index ?? end),
      });
    }
  }

  return { base, profiles, budget: contextBudgetValues(lines), issues };
}

function blockRequiredPaths(block, requiredIndent, itemIndent) {
  const paths = new Set();
  let inRequired = false;
  for (const line of block?.lines ?? []) {
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
    if (line === `${' '.repeat(requiredIndent)}required:`) {
      inRequired = true;
      continue;
    }
    if (new RegExp(`^ {${requiredIndent}}[A-Za-z0-9_-]+:\\s*`).test(line)) {
      inRequired = false;
      continue;
    }
    if (!inRequired) continue;
    const item = line.match(new RegExp(`^ {${itemIndent}}-\\s+["']?([A-Za-z0-9._/-]+)["']?\\s*$`));
    if (item) paths.add(item[1]);
  }
  return paths;
}

export function profileConditionalPaths(structure, profileName, conditionName) {
  const paths = new Set();
  let inConditional = false;
  let inCondition = false;
  for (const line of structure.profiles.get(profileName)?.lines ?? []) {
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
    if (/^    conditional:\s*$/.test(line)) {
      inConditional = true;
      inCondition = false;
      continue;
    }
    if (/^    [A-Za-z0-9_-]+:\s*/.test(line)) {
      inConditional = false;
      inCondition = false;
      continue;
    }
    if (!inConditional) continue;
    const condition = line.match(/^      ([A-Za-z0-9_-]+):\s*$/);
    if (condition) {
      inCondition = condition[1] === conditionName;
      continue;
    }
    if (!inCondition) continue;
    const item = line.match(/^        -\s+["']?([A-Za-z0-9._/-]+)["']?\s*$/);
    if (item) paths.add(item[1]);
  }
  return paths;
}

function profileExtendsValues(profile) {
  return (profile?.lines ?? []).flatMap((line) => {
    const match = line.match(/^    extends:\s+["']?([A-Za-z0-9_-]+)["']?\s*$/);
    return match ? [match[1]] : [];
  });
}

function profileExtends(profile) {
  const values = profileExtendsValues(profile);
  return values.length === 1 ? values[0] : null;
}

// The set of files a profile loads, following the `extends` chain up to `base`.
function profileRequiredClosure(structure, name) {
  const paths = new Set();
  const seen = new Set();
  let current = name;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current === 'base') {
      for (const item of blockRequiredPaths(structure.base, 2, 4)) paths.add(item);
      break;
    }
    const profile = structure.profiles.get(current);
    if (!profile) break;
    for (const item of blockRequiredPaths(profile, 4, 6)) paths.add(item);
    current = profileExtends(profile);
  }
  return paths;
}

// A rough, deterministic token estimate at four characters per token. It is deliberately
// conservative for prose and stable across platforms; a real tokenizer would add a
// dependency the offline generator does not carry.
function estimateTokens(text) {
  return Math.ceil((text ?? '').length / 4);
}

// Measure the actual closure cost so the declared budget is both a gate and an observable
// sensor. The dynamic-equilibrium loop needs this number per run; nothing is written here,
// because a check must stay read-only.
function profileConditionalClosure(structure, profileName) {
  const paths = new Set();
  const profile = structure.profiles.get(profileName);
  for (const line of profile?.lines ?? []) {
    const condition = line.match(/^      ([A-Za-z0-9_-]+):\s*$/);
    if (!condition) continue;
    for (const relative of profileConditionalPaths(structure, profileName, condition[1])) paths.add(relative);
  }
  return paths;
}

export function contextBudgetUsage(root, structure, contextMapContent) {
  const values = structure.budget?.values ?? {};
  const read = (relative) => { try { return readText(path.join(root, relative)) ?? ''; } catch { return ''; } };
  const overhead = estimateTokens(contextMapContent) + estimateTokens(read('AGENTS.md'));
  const tokens = (name) => {
    let total = overhead;
    for (const relative of profileRequiredClosure(structure, name)) total += estimateTokens(read(relative));
    return total;
  };
  const profiles = Object.fromEntries([...structure.profiles.keys()].map((name) => [name, tokens(name)]));
  // Conditional routes are loaded on demand, so they never appear in the required closure. The
  // declared ceilings therefore under-report a realistic behavior-change session; measure them
  // separately and expose the number instead of pretending the closure bounds the load.
  const conditionalPaths = profileConditionalClosure(structure, 'behavior_change');
  let conditionalTokens = 0;
  for (const relative of conditionalPaths) conditionalTokens += estimateTokens(read(relative));
  const conditionGroups = {};
  let maxConditionGroup = null;
  let maxConditionTokens = 0;
  for (const line of structure.profiles.get('behavior_change')?.lines ?? []) {
    const match = line.match(/^      ([A-Za-z0-9_-]+):\s*$/);
    if (!match) continue;
    const group = match[1];
    const groupPaths = profileConditionalPaths(structure, 'behavior_change', group);
    let groupTokens = 0;
    for (const relative of groupPaths) groupTokens += estimateTokens(read(relative));
    conditionGroups[group] = { files: groupPaths.size, tokens: groupTokens };
    if (groupTokens > maxConditionTokens) {
      maxConditionTokens = groupTokens;
      maxConditionGroup = group;
    }
  }
  return {
    startup: tokens('base'),
    profiles,
    declared: {
      startup: values.startup_max_tokens ?? null,
      profile: values.profile_max_tokens ?? null,
      maxRequiredFiles: values.max_required_files ?? null,
    },
    conditional: {
      profile: 'behavior_change',
      files: conditionalPaths.size,
      tokens: conditionalTokens,
      effectiveBehaviorChangeTokens: (profiles.behavior_change ?? 0) + conditionalTokens,
      conditionGroups,
      maxConditionGroup,
      maxConditionTokens,
      effectiveSingleConditionTokens: (profiles.behavior_change ?? 0) + maxConditionTokens,
    },
  };
}

// `context_budget` used to be a decorative declaration: only max_required_files was read.
// Enforce the token ceilings against the same closure so the declared budget is a real gate.
export function contextBudgetTokenIssues(root, structure, contextMapContent) {
  const values = structure.budget?.values ?? {};
  if (!Number.isSafeInteger(values.startup_max_tokens) && !Number.isSafeInteger(values.profile_max_tokens)) return [];
  const usage = contextBudgetUsage(root, structure, contextMapContent);
  const issues = [];
  if (Number.isSafeInteger(values.startup_max_tokens) && usage.startup > values.startup_max_tokens) {
    issues.push(`base profile starts with about ${usage.startup} tokens, above context_budget.startup_max_tokens ${values.startup_max_tokens}`);
  }
  if (Number.isSafeInteger(values.profile_max_tokens)) {
    for (const [name, actual] of Object.entries(usage.profiles)) {
      if (actual > values.profile_max_tokens) issues.push(`profile ${name} loads about ${actual} tokens, above context_budget.profile_max_tokens ${values.profile_max_tokens}`);
    }
  }
  return issues;
}

export function contextMapStructureIssues(structure, gateAssertions, footprint = 'compact') {
  const issues = [...structure.issues];
  const alwaysPath = canonicalPath('docs/ai/rules/00_always.mdc', footprint);
  const releasePolicyPath = canonicalPath('docs/ai/release-acceptance-policy.json', footprint);
  if (structure.base && !blockRequiredPaths(structure.base, 2, 4).has(alwaysPath)) {
    issues.push(`base profile must require ${alwaysPath}`);
  }
  let baseRequiredSeen = false;
  let inBaseRequired = false;
  for (const line of structure.base?.lines.slice(1) ?? []) {
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
    if (/^  (?:extends|["']extends["'])\s*:/.test(line)) {
      const parent = line.match(/^  (?:extends|["']extends["'])\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/)?.[1];
      issues.push(parent ? `base profile must not extend ${parent}` : 'base profile must not declare extends');
      inBaseRequired = false;
      continue;
    }
    if (line === '  required:' && !baseRequiredSeen) {
      baseRequiredSeen = true;
      inBaseRequired = true;
      continue;
    }
    if (inBaseRequired && /^    -\s+(?:[A-Za-z0-9._/-]+|"[A-Za-z0-9._/-]+"|'[A-Za-z0-9._/-]+')\s*$/.test(line)) continue;
    issues.push('base profile contains unsupported mapping syntax');
    inBaseRequired = false;
  }
  const requiredParents = new Map([
    ['ordinary', 'base'],
    ['behavior_change', 'ordinary'],
    ['release', 'ordinary'],
  ]);
  for (const [name, expectedParent] of requiredParents) {
    const profile = structure.profiles.get(name);
    if (!profile) {
      issues.push(`missing required profile ${name}`);
      continue;
    }
    const parent = profileExtends(profile);
    if (!parent) issues.push(`profile ${name} must declare exactly one extends target`);
    else if (parent !== expectedParent) issues.push(`profile ${name} must extend ${expectedParent}, not ${parent}`);
  }
  const release = structure.profiles.get('release');
  if (gateAssertions.has('release-route') && release && !blockRequiredPaths(release, 4, 6).has(releasePolicyPath)) {
    issues.push(`release profile must require ${releasePolicyPath}`);
  }

  const known = new Set(['base', ...structure.profiles.keys()]);
  const parents = new Map();
  for (const [name, profile] of structure.profiles) {
    if (profileExtendsValues(profile).length > 1) issues.push(`profile ${name} declares duplicate extends targets`);
    const parent = profileExtends(profile);
    if (!parent) continue;
    parents.set(name, parent);
    if (!known.has(parent)) issues.push(`profile ${name} extends unknown profile ${parent}`);
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = (name) => {
    if (visiting.has(name)) {
      issues.push(`profile inheritance cycle includes ${name}`);
      return;
    }
    if (visited.has(name) || name === 'base') return;
    visiting.add(name);
    const parent = parents.get(name);
    if (parent && known.has(parent)) visit(parent);
    visiting.delete(name);
    visited.add(name);
  };
  const contextBudget = structure.budget;
  if (contextBudget) {
    issues.push(...contextBudget.issues);
    const maxRequiredFiles = contextBudget.values.max_required_files;
    if (Number.isSafeInteger(maxRequiredFiles)) {
      for (const name of ['base', ...structure.profiles.keys()]) {
        const count = profileRequiredClosure(structure, name).size;
        if (count > maxRequiredFiles) issues.push(`profile ${name} requires ${count} files, above context_budget.max_required_files ${maxRequiredFiles}`);
      }
    }
  }
  for (const name of structure.profiles.keys()) visit(name);
  return [...new Set(issues)];
}

// --- Evidence-plane isolation ------------------------------------------------
// The context plane is what an agent loads: AGENTS.md, the context-map closure and
// the routed rules. Ownership hashes, the confirmed configuration, decision ledgers,
// scores and audit reports live outside it on purpose. Loading them spends context and
// pulls attention onto the tool's own bookkeeping instead of the work, so the two
// planes are kept apart by machine checks. `.ai-governance/state/**` stays allowed:
// routed machine-readable policy snapshots are legitimate context inputs, not provenance.
const EVIDENCE_PLANE_FILES = Object.freeze(['.ai-governance/config.json', '.ai-governance/manifest.json']);
const EVIDENCE_PLANE_PREFIXES = Object.freeze(['.ai-governance/evidence/', '.ai-governance/decisions/', 'reports/aicg/', 'reviews/']);

export function isEvidencePlanePath(relative) {
  return EVIDENCE_PLANE_FILES.includes(relative) || EVIDENCE_PLANE_PREFIXES.some((prefix) => relative.startsWith(prefix));
}

export function evidencePlaneReference(content) {
  return [...EVIDENCE_PLANE_FILES, ...EVIDENCE_PLANE_PREFIXES].find((pattern) => content.includes(pattern)) ?? null;
}

// Every path a context map can route to, including conditional routes, so the
// isolation check cannot be bypassed by moving a pointer into a condition block.
export function contextMapReferencedPaths(structure) {
  const paths = new Set(['AGENTS.md', 'docs/ai/context-map.yaml']);
  const collect = (lines) => {
    for (const line of lines ?? []) {
      const match = line.match(/^\s*-\s+["']?([A-Za-z0-9._/-]+)["']?\s*$/);
      if (match) paths.add(match[1]);
    }
  };
  collect(structure.base?.lines);
  for (const profile of structure.profiles.values()) collect(profile.lines);
  return paths;
}

export function contextMapClientAdapterWarnings(structure, skillDirectories = []) {
  if (!Array.isArray(skillDirectories) || skillDirectories.length === 0) return [];
  const warnings = [];
  for (const relative of contextMapReferencedPaths(structure)) {
    if (skillDirectories.some((directory) => relative.startsWith(`${directory}/`))) {
      warnings.push(`context-map routes client adapter ${relative}; route canonical docs/ai/ Skills instead and run "aicg sync . --dry-run"`);
    }
  }
  return warnings;
}

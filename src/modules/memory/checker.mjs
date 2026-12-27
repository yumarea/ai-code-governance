import fs from 'node:fs';
import path from 'node:path';
import { runGit } from '../../adapters/process/index.mjs';
import { readBoundedRepositoryFile } from '../../adapters/filesystem/index.mjs';
import { sha256, stableJson } from '../../shared/index.mjs';
import { capabilitySourceChanged } from '../capabilities/index.mjs';
import {
  collectSeededMemoryModulePages,
  LEGACY_MEMORY_PAGE_PATTERN,
  LEGACY_MEMORY_SECTIONS,
  MEMORY_INDEX,
  MEMORY_PAGE_PATTERN,
  MEMORY_SECTIONS,
  memoryEvidenceReadLimit,
  readMemoryFile,
  routePathsMatch,
  safeMemoryPath,
  validateMemoryShape,
} from './schema.mjs';
import { isMemoryCodePath, scanProjectMemoryFacts } from './scanner.mjs';

const HASH = /^[a-f0-9]{64}$/;
const ID = /^(?:module|page|api|contract|method|data|call|source)-[a-f0-9]{16}$/;
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

function unchangedMemoryBehavior(relative, before, after) {
  if (/\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/.test(relative)) {
    return !capabilitySourceChanged(before, after, { jsx: /\.[jt]sx$/.test(relative) });
  }
  if (before === after) return true;
  // Only terminal empty physical lines are normalized in these code-only
  // grammars. Preserve every nonempty line, including Python indentation.
  // Embedded markup/data formats (PHP, Ruby, Vue, etc.) remain byte-sensitive.
  if (!/\.(?:py|go|rs|java|kt|cs|swift|dart|sql|prisma)$/.test(relative)) return false;
  const terminalLines = (source) => source.replace(/(?:\r?\n[\t ]*)+$/, '\n');
  return terminalLines(before) === terminalLines(after);
}
function unchangedBehaviorBytes(relative, before, after) {
  if (!/\.(?:[cm]?js|jsx|[cm]?ts|tsx|py|go|rs|java|kt|cs|swift|dart|sql|prisma)$/.test(relative)) return before.equals(after);
  const prior = before.toString('utf8'), next = after.toString('utf8');
  return Buffer.from(prior, 'utf8').equals(before) && Buffer.from(next, 'utf8').equals(after)
    && unchangedMemoryBehavior(relative, prior, next);
}
export function changedMemoryBehaviorPaths(root, scan, paths) {
  return paths.filter(isMemoryCodePath).filter((relative) => {
    const limit = memoryEvidenceReadLimit(relative);
    let current;
    try { current = readBoundedRepositoryFile(root, relative, limit).bytes; } catch { return true; }
    const before = runGit(scan.memoryGitRoot ?? root, ['show', `HEAD:${relative}`], { encoding: null, timeout: 15000, maxBuffer: limit });
    if (before.status !== 0) return true;
    return !unchangedBehaviorBytes(relative, before.stdout, current);
  });
}

function hasGitRepository(startDir) {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, '.git'))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function readHeadMemoryIndex(root, scan) {
  const gitTarget = scan.memoryGitRoot ?? root;
  if (!scan.gitRoot && !scan.memoryGitRoot && !hasGitRepository(gitTarget)) return null;
  const head = runGit(gitTarget, ['show', `HEAD:${MEMORY_INDEX}`], { timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
  if (head.status !== 0) return null;
  try { return validateMemoryShape(JSON.parse(head.stdout)); } catch { return null; }
}

/**
 * Inspect whether docs/memory/INDEX.json has lost expected pages, APIs, frontend request
 * contracts, call sites, or bidirectional relationships compared with the current repository
 * scan (for owned files) or git HEAD (if the index was emptied).
 */
export function inspectMemoryIndexIntegrity(root, scan, loadedMemory = null, { manifest = null, currentFacts = null } = {}) {
  let memory = loadedMemory;
  if (!memory) {
    try {
      memory = validateMemoryShape(JSON.parse(readMemoryFile(root, MEMORY_INDEX)));
    } catch (error) {
      const status = error.code === 'ENOENT' ? 'missing' : 'invalid';
      return {
        status,
        indexed: null,
        scanned: null,
        missing: null,
        wipedFromHead: false,
        wipedFromModuleSeeds: false,
        orphanedModuleSeeds: [],
        recoveryCommand: 'aicg sync . --refresh-memory --dry-run',
        issues: [`memory index ${status}: ${error.message}; recover with "aicg sync . --refresh-memory --dry-run"`],
      };
    }
  }
  const current = currentFacts ?? scanProjectMemoryFacts(scan, { previous: memory });
  const ownedPaths = new Set((memory.modules ?? []).flatMap((module) => module.owns ?? []));
  const contracts = memory.requestContracts ?? [];
  const scannedContracts = current.requestContracts ?? [];
  const scannedCounts = {
    modules: current.modules.length,
    pages: current.pages.length,
    apis: current.apis.length,
    requestContracts: scannedContracts.length,
    callSites: current.callSites.length,
  };
  const indexedCounts = {
    modules: memory.modules.length,
    pages: memory.pages.length,
    apis: memory.apis.length,
    requestContracts: contracts.length,
    callSites: memory.callSites.length,
  };
  const issues = [];
  let wipedFromHead = false;
  let wipedFromModuleSeeds = false;
  let orphanedModuleSeeds = [];
  const missing = {
    pages: [],
    apis: [],
    requestContracts: [],
    callSites: [],
    links: [],
  };

  if (ownedPaths.size === 0) {
    const head = readHeadMemoryIndex(root, scan);
    if (head && head.modules.length > 0) {
      const presentFiles = new Set((scan.files ?? []).filter((file) => file.type === 'file').map((file) => file.relative));
      const headHadLiveFiles = head.modules.some((mod) => (mod.owns ?? []).some((rel) => presentFiles.has(rel)));
      const headHadFacts = head.pages.length > 0 || head.apis.length > 0 || (head.requestContracts?.length ?? 0) > 0 || head.callSites.length > 0;
      if (headHadLiveFiles && headHadFacts) {
        wipedFromHead = true;
        issues.push(`memory index cleared compared with HEAD (modules=${head.modules.length}, pages=${head.pages.length}, apis=${head.apis.length}, requestContracts=${head.requestContracts?.length ?? 0}, callSites=${head.callSites.length}); recover safely with "aicg sync . --refresh-memory --dry-run"`);
      }
    }
    orphanedModuleSeeds = collectSeededMemoryModulePages(root, scan, manifest);
    wipedFromModuleSeeds = orphanedModuleSeeds.length > 0;
    if (!wipedFromHead && wipedFromModuleSeeds) {
      issues.push(`memory index cleared while ${orphanedModuleSeeds.length} previously seeded project-memory module page(s) still exist (${orphanedModuleSeeds.slice(0, 6).join(', ')}); restore docs/memory/INDEX.json from backup/VCS or rebuild structural facts with "aicg sync . --refresh-memory --dry-run" (authored module pages are preserved; curated ownership and summaries cannot be silently reconstructed without an existing index or git HEAD baseline)`);
    }
    return {
      status: issues.length ? 'wiped' : 'empty',
      indexed: indexedCounts,
      scanned: scannedCounts,
      missing,
      wipedFromHead,
      wipedFromModuleSeeds,
      orphanedModuleSeeds,
      recoveryCommand: 'aicg sync . --refresh-memory --dry-run',
      issues,
    };
  }

  for (const page of current.pages) {
    if (!ownedPaths.has(page.path)) continue;
    if (!memory.pages.some((entry) => entry.path === page.path)) missing.pages.push(page.path);
  }
  for (const api of current.apis) {
    if (!ownedPaths.has(api.implementationPath)) continue;
    if (!memory.apis.some((entry) => entry.implementationPath === api.implementationPath && entry.method === api.method && entry.path === api.path)) {
      missing.apis.push(`${api.method} ${api.path} (${api.implementationPath})`);
    }
  }
  for (const call of current.callSites) {
    if (!ownedPaths.has(call.path)) continue;
    const matches = memory.callSites.filter((entry) => entry.path === call.path
      && entry.method === call.method
      && routePathsMatch(entry.apiPath, call.apiPath)
      && (entry.enclosingSymbol ?? null) === (call.enclosingSymbol ?? null));
    const matched = matches.find((entry) => entry.id === call.id) ?? matches[0];
    for (const id of call.requestContractIds ?? []) {
      const expected = scannedContracts.find((entry) => entry.id === id);
      if (!matched || !expected) continue;
      const linked = contracts.some((item) => item.method === expected.method
        && routePathsMatch(item.path, expected.path)
        && matched.requestContractIds?.includes(item.id) && item.callSiteIds?.includes(matched.id));
      if (!linked) missing.links.push(`${call.path} -> requestContract ${expected.method} ${expected.path}`);
    }
    if (!matched) missing.callSites.push(`${call.method} ${call.apiPath} (${call.path})`);
  }
  for (const contract of scannedContracts) {
    const ownedCallSites = (contract.callSiteIds ?? [])
      .map((cid) => current.callSites.find((entry) => entry.id === cid))
      .filter((entry) => entry && ownedPaths.has(entry.path));
    if (!ownedCallSites.length) continue;
    const matched = contracts.some((entry) => entry.method === contract.method && routePathsMatch(entry.path, contract.path));
    if (!matched) missing.requestContracts.push(`${contract.method} ${contract.path}`);
  }
  for (const scannedPage of current.pages) {
    if (!ownedPaths.has(scannedPage.path)) continue;
    const indexedPage = memory.pages.find((entry) => entry.path === scannedPage.path);
    if (!indexedPage) continue;
    for (const cid of scannedPage.callSiteIds ?? []) {
      const scannedCall = current.callSites.find((entry) => entry.id === cid);
      if (!scannedCall || !ownedPaths.has(scannedCall.path)) continue;
      const linked = (indexedPage.callSiteIds ?? []).some((indexedCid) => {
        const indexedCall = memory.callSites.find((entry) => entry.id === indexedCid);
        return indexedCall && indexedCall.path === scannedCall.path && indexedCall.method === scannedCall.method && routePathsMatch(indexedCall.apiPath, scannedCall.apiPath);
      });
      if (!linked) missing.links.push(`${scannedPage.path} -> callSite ${scannedCall.method} ${scannedCall.apiPath}`);
    }
    for (const contractId of scannedPage.requestContractIds ?? []) {
      const scannedContract = scannedContracts.find((entry) => entry.id === contractId);
      if (!scannedContract) continue;
      const hasOwnedCall = (scannedContract.callSiteIds ?? []).some((cid) => {
        const call = current.callSites.find((entry) => entry.id === cid);
        return call && ownedPaths.has(call.path);
      });
      if (!hasOwnedCall) continue;
      const linked = (indexedPage.requestContractIds ?? []).some((indexedContractId) => {
        const indexedContract = contracts.find((entry) => entry.id === indexedContractId);
        return indexedContract && indexedContract.method === scannedContract.method && routePathsMatch(indexedContract.path, scannedContract.path);
      });
      if (!linked) missing.links.push(`${scannedPage.path} -> requestContract ${scannedContract.method} ${scannedContract.path}`);
    }
    for (const aid of scannedPage.apiIds ?? []) {
      const scannedApi = current.apis.find((entry) => entry.id === aid);
      if (!scannedApi || !ownedPaths.has(scannedApi.implementationPath)) continue;
      const linked = (indexedPage.apiIds ?? []).some((indexedAid) => {
        const indexedApi = memory.apis.find((entry) => entry.id === indexedAid);
        return indexedApi && indexedApi.method === scannedApi.method && indexedApi.path === scannedApi.path;
      });
      if (!linked) missing.links.push(`${scannedPage.path} -> api ${scannedApi.method} ${scannedApi.path}`);
    }
  }

  if (missing.pages.length) issues.push(`memory index missing expected page(s): ${missing.pages.slice(0, 6).join(', ')}; recover with "aicg sync . --refresh-memory --dry-run"`);
  if (missing.apis.length) issues.push(`memory index missing expected API(s): ${missing.apis.slice(0, 6).join(', ')}; recover with "aicg sync . --refresh-memory --dry-run"`);
  if (missing.requestContracts.length) issues.push(`memory index missing expected request contract(s): ${missing.requestContracts.slice(0, 6).join(', ')}; recover with "aicg sync . --refresh-memory --dry-run"`);
  if (missing.callSites.length) issues.push(`memory index missing expected call site(s): ${missing.callSites.slice(0, 6).join(', ')}; recover with "aicg sync . --refresh-memory --dry-run"`);
  if (missing.links.length) issues.push(`memory index missing expected page/request/API relationship(s): ${missing.links.slice(0, 6).join(', ')}; recover with "aicg sync . --refresh-memory --dry-run"`);

  return {
    status: issues.length ? 'incomplete'
      : current.gaps.some((gap) => gap.reason === 'memory scan file budget exceeded') ? 'partial' : 'complete',
    indexed: indexedCounts,
    scanned: scannedCounts,
    missing,
    wipedFromHead,
    wipedFromModuleSeeds,
    orphanedModuleSeeds,
    recoveryCommand: 'aicg sync . --refresh-memory --dry-run',
    issues,
  };
}

export function memoryIssues(root, scan, changedPaths, { manifest = null, onIntegrity = null } = {}) {
  const issues = [];
  let memory;
  try { memory = validateMemoryShape(JSON.parse(readMemoryFile(root, MEMORY_INDEX))); }
  catch (error) { return [`memory: ${error.message}`]; }
  const checkFile = (relative, label = 'evidence') => {
    try { return readMemoryFile(root, relative); }
    catch (error) { issues.push(`memory ${label}: ${error.message}`); return null; }
  };
  const checkRawFile = (relative, label = 'evidence') => {
    try { return readBoundedRepositoryFile(root, relative, memoryEvidenceReadLimit(relative)).bytes; }
    catch (error) { issues.push(`memory ${label}: ${error.message}`); return null; }
  };
  const owners = new Map();
  const entities = new Map();
  for (const kind of ['modules', 'pages', 'apis', 'requestContracts', 'methods', 'dataSources', 'callSites', 'sources']) {
    for (const entry of memory[kind] ?? []) {
      if (!entry || !ID.test(entry.id ?? '') || entities.has(entry.id)) { issues.push(`memory invalid or duplicate ${kind} id`); continue; }
      entities.set(entry.id, entry);
    }
  }
  for (const module of memory.modules) {
    if (!module || !Array.isArray(module.owns) || !Array.isArray(module.codeGlobs) || !Array.isArray(module.verifiedFrom)) { issues.push('memory invalid module ownership'); continue; }
    // A page from the earlier module-<hash>.md template stays valid: it is a seed in an existing
    // repository that ordinary sync never rewrites, and it retains the five legacy sections.
    const legacyPage = LEGACY_MEMORY_PAGE_PATTERN.test(module.memoryPage ?? '');
    if (!MEMORY_PAGE_PATTERN.test(module.memoryPage ?? '') && !legacyPage) issues.push(`memory unsafe module page: ${module.memoryPage}`);
    else {
      const page = checkFile(module.memoryPage, 'page');
      const sections = legacyPage ? LEGACY_MEMORY_SECTIONS : MEMORY_SECTIONS;
      if (page !== null) for (const section of sections) if (!new RegExp(`^## ${section}\\s*$`, 'm').test(page)) issues.push(`memory page missing section ${section}: ${module.memoryPage}`);
    }
    if (stableJson(module.codeGlobs) !== stableJson(module.owns)) issues.push(`memory ownership globs must be exact source paths: ${module.id}`);
    for (const relative of module.owns) {
      if (!safeMemoryPath(relative) || !isMemoryCodePath(relative)) issues.push(`memory unsafe owning code path: ${relative}`);
      if (owners.has(relative)) issues.push(`memory duplicate owner: ${relative}`);
      owners.set(relative, module);
      checkRawFile(relative);
    }
    if (!module.summary || module.summary.status !== 'unverified' || typeof module.summary.text !== 'string' || !Array.isArray(module.summary.verifiedFrom)
      || (module.summary.text.trim() && module.summary.verifiedFrom.length === 0)) issues.push(`memory semantic summary needs unverified evidence: ${module.id}`);
    else for (const relative of module.summary.verifiedFrom) checkFile(relative);
    for (const relative of module.verifiedFrom) checkRawFile(relative);
  }
  for (const kind of ['pages', 'apis', 'requestContracts', 'methods', 'dataSources', 'callSites']) {
    for (const entry of memory[kind] ?? []) {
      if (!entry || !entities.has(entry.moduleId) || !Array.isArray(entry.verifiedFrom) || !entry.verifiedFrom.length) { issues.push(`memory invalid owner/evidence for ${kind}`); continue; }
      for (const relative of entry.verifiedFrom) checkFile(relative);
      if (kind === 'requestContracts') {
        if (!HTTP_METHODS.has(entry.method) || typeof entry.path !== 'string' || !entry.path.startsWith('/')) issues.push(`memory invalid request contract method/path: ${entry.id}`);
        continue;
      }
      const relative = kind === 'apis' ? entry.implementationPath : entry.path;
      if (owners.get(relative)?.id !== entry.moduleId) issues.push(`memory mismatched owner: ${entry.id}`);
      if (kind === 'apis' && (!HTTP_METHODS.has(entry.method) || typeof entry.path !== 'string' || !entry.path.startsWith('/'))) issues.push(`memory invalid method/path pairing: ${entry.id}`);
    }
  }
  const reciprocal = (entries, field, targets, back, { optional = false } = {}) => {
    for (const entry of entries ?? []) {
      if (optional && entry?.[field] === undefined) continue;
      if (!entry || !Array.isArray(entry[field]) || new Set(entry[field]).size !== entry[field].length) { issues.push(`memory invalid reciprocal ${field}`); continue; }
      for (const targetId of entry[field]) {
        const target = (targets ?? []).find((item) => item?.id === targetId);
        if (!target || !Array.isArray(target[back]) || !target[back].includes(entry.id)) issues.push(`memory reciprocal ${entry.id} -> ${targetId}`);
        if (field === 'apiIds' && entry.apiPath && target && (!routePathsMatch(target.path, entry.apiPath) || target.method !== entry.method)) issues.push(`memory method/path mismatch: ${entry.id}`);
      }
    }
  };
  const contracts = memory.requestContracts ?? [];
  reciprocal(memory.pages, 'apiIds', memory.apis, 'pageIds');
  reciprocal(memory.apis, 'pageIds', memory.pages, 'apiIds');
  reciprocal(memory.callSites, 'apiIds', memory.apis, 'callSiteIds');
  reciprocal(memory.apis, 'callSiteIds', memory.callSites, 'apiIds');
  reciprocal(memory.pages, 'callSiteIds', memory.callSites, 'pageIds');
  reciprocal(memory.callSites, 'pageIds', memory.pages, 'callSiteIds');
  reciprocal(memory.modules, 'apiIds', memory.apis, 'moduleIds');
  reciprocal(memory.apis, 'moduleIds', memory.modules, 'apiIds');
  reciprocal(contracts, 'callSiteIds', memory.callSites, 'requestContractIds');
  reciprocal(memory.callSites, 'requestContractIds', contracts, 'callSiteIds', { optional: true });
  reciprocal(contracts, 'pageIds', memory.pages, 'requestContractIds');
  reciprocal(memory.pages, 'requestContractIds', contracts, 'pageIds', { optional: true });
  reciprocal(contracts, 'moduleIds', memory.modules, 'requestContractIds');
  reciprocal(memory.modules, 'requestContractIds', contracts, 'moduleIds', { optional: true });
  reciprocal(contracts, 'apiIds', memory.apis, 'requestContractIds');
  reciprocal(memory.apis, 'requestContractIds', contracts, 'apiIds', { optional: true });

  for (const [field, collection] of [['pageIds', 'pages'], ['methodIds', 'methods'], ['dataSourceIds', 'dataSources'], ['callSiteIds', 'callSites']]) {
    for (const module of memory.modules) for (const entryId of module[field]) if (!memory[collection].some((entry) => entry.id === entryId && entry.moduleId === module.id)) issues.push(`memory reciprocal module relation: ${module.id} -> ${entryId}`);
    for (const entry of memory[collection]) if (!memory.modules.some((module) => module.id === entry.moduleId && module[field].includes(entry.id))) issues.push(`memory reciprocal module relation: ${entry.id} -> ${entry.moduleId}`);
  }

  let currentFacts = null;
  const scannedFacts = () => (currentFacts ??= scanProjectMemoryFacts(scan, { previous: memory }));
  if (memory.apis.length) {
    const current = scannedFacts();
    for (const api of memory.apis) if (!current.apis.some((entry) => entry.implementationPath === api.implementationPath && entry.method === api.method && entry.path === api.path)) issues.push(`memory unsupported API evidence: ${api.id}`);
  }
  if (contracts.length) {
    const current = scannedFacts();
    for (const contract of contracts) {
      if (!(current.requestContracts ?? []).some((entry) => entry.method === contract.method && routePathsMatch(entry.path, contract.path))) {
        issues.push(`memory unsupported request contract evidence: ${contract.id}`);
      }
    }
  }
  for (const relative of memory.tests) checkFile(relative);
  const sources = new Map();
  for (const source of memory.sources) {
    if (!source || !HASH.test(source.sha256 ?? '') || !owners.has(source.path) || sources.has(source.path)) { issues.push('memory invalid source evidence'); continue; }
    sources.set(source.path, source);
    const bytes = checkRawFile(source.path, 'source');
    if (bytes !== null && sha256(bytes) !== source.sha256) {
      const before = runGit(scan.memoryGitRoot ?? root, ['show', `HEAD:${source.path}`], { encoding: null, timeout: 15000, maxBuffer: memoryEvidenceReadLimit(source.path) });
      if (before.status !== 0 || sha256(before.stdout) !== source.sha256 || !unchangedBehaviorBytes(source.path, before.stdout, bytes)) issues.push(`memory source digest mismatch: ${source.path}`);
    }
  }
  for (const relative of owners.keys()) if (!sources.has(relative)) issues.push(`memory missing source evidence: ${relative}`);
  const integrity = inspectMemoryIndexIntegrity(root, scan, memory, { manifest, currentFacts });
  if (typeof onIntegrity === 'function') onIntegrity(integrity);
  issues.push(...integrity.issues);

  let previous = null;
  if (changedPaths?.length) {
    const result = runGit(scan.memoryGitRoot ?? root, ['show', `HEAD:${MEMORY_INDEX}`], { timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
    if (result.status === 0) try { previous = validateMemoryShape(JSON.parse(result.stdout)); } catch { issues.push('memory previous ownership evidence is invalid'); }
  }
  if (Array.isArray(changedPaths)) for (const relative of changedPaths.filter(isMemoryCodePath)) {
    const owner = owners.get(relative);
    const limit = memoryEvidenceReadLimit(relative);
    let current = null, missing = false;
    try { current = readBoundedRepositoryFile(root, relative, limit).bytes; }
    catch (error) {
      if (error.code === 'ENOENT') missing = true;
      else { issues.push(`memory changed source unreadable: ${relative}: ${error.message}`); continue; }
    }
    const before = runGit(scan.memoryGitRoot ?? root, ['show', `HEAD:${relative}`], { encoding: null, timeout: 15000, maxBuffer: limit });
    if (before.status === 0 && current !== null) {
      if (unchangedBehaviorBytes(relative, before.stdout, current)) continue;
    }
    const digest = current === null ? null : sha256(current);
    const previousOwner = previous?.modules.find((entry) => entry.owns?.includes(relative));
    if (missing && !owner && previousOwner && changedPaths.includes(MEMORY_INDEX) && changedPaths.includes(previousOwner.memoryPage)) continue;
    if (!owner) { issues.push(`memory unowned behavior ${relative}: update the owning module page and ${MEMORY_INDEX}`); continue; }
    if (!changedPaths.includes(owner.memoryPage) || !changedPaths.includes(MEMORY_INDEX) || !digest || sources.get(relative)?.sha256 !== digest) issues.push(`memory stale owning code ${relative}: update ${owner.memoryPage}, ${MEMORY_INDEX} and source evidence`);
  }
  return [...new Set(issues)];
}

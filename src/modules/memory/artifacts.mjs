import fs from 'node:fs';
import path from 'node:path';
import { readBoundedRepositoryFile } from '../../adapters/filesystem/index.mjs';
import { runGit } from '../../adapters/process/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { canonicalValueDigest, sha256, stableJson } from '../../shared/index.mjs';
import { businessMemoryEnabled, historicalEnrichmentEnabled } from './policy.mjs';
import { collectSeededMemoryModulePages, emptyMemory, MEMORY_INDEX, memoryEvidenceReadLimit, memorySchema, readMemoryFile, validateMemoryShape } from './schema.mjs';
import { scanProjectMemoryFacts } from './scanner.mjs';

const NL = String.fromCharCode(10);

export function loadProjectMemory(root) {
  try { return validateMemoryShape(JSON.parse(readMemoryFile(root, MEMORY_INDEX))); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

/**
 * A module page explains business behavior rather than restating the file list. The eight
 * sections form the business memory contract; an agent or human fills them, and the
 * tool only guarantees the structure exists and that nothing claims verified business meaning
 * before the owner confirms it.
 */
function renderModulePage(module, memory, zh) {
  const owns = module.owns.map((relative) => '- ' + relative).join(NL) || (zh ? '- 无' : '- none');
  const digests = module.verifiedFrom
    .map((relative) => '- ' + relative + ': ' + (memory.sources.find((source) => source.path === relative)?.sha256 ?? 'unverified'))
    .join(NL) || (zh ? '- 无' : '- none');
  const gaps = memory.gaps.filter((gap) => module.owns.includes(gap.path)).map((gap) => '- ' + gap.path + ': ' + gap.reason).join(NL)
    || (zh ? '- 业务语义尚未验证。' : '- Business semantics remain unverified.');
  return [
    '# ' + module.path,
    '',
    '## Module Summary', '',
    zh ? '尚未验证；Agent 应提供 verifiedFrom 证据。' : 'Unverified; an Agent-authored summary must cite verifiedFrom evidence.',
    '',
    '## Capability Map', '',
    zh ? '尚未验证；不推断业务规则。' : 'Unverified; no business rules inferred.',
    '',
    '## API Surface Summary', '',
    zh ? '尚未验证；登记具体端点与方法后用 memory-check 块校验。' : 'Unverified; register concrete endpoints and methods in a memory-check block.',
    '',
    '## Core Business Logic', '',
    zh ? '尚未验证；只在负责人确认后写入。' : 'Unverified; record only after owner confirmation.',
    '',
    '## Data Sources', '',
    owns,
    '',
    '## Related Modules', '',
    zh ? '尚未验证。' : 'Unverified.',
    '',
    '## Owning Code Paths', '',
    owns,
    '',
    '## Verification Notes', '',
    digests,
    gaps,
    '',
  ].join(NL);
}

/**
 * Merge preserved business ownership and module summaries from an existing index
 * with fresh structural facts from `scanProjectMemoryFacts`, recomputing all
 * reciprocal links deterministically.
 */
export function mergeProjectMemoryFacts(existing, scanned, { root = null, includeNewFiles = true } = {}) {
  const scannedSources = new Set((scanned.sources ?? []).map((entry) => entry.path));
  const existingSourceByPath = new Map((existing?.sources ?? []).filter((entry) => entry?.path).map((entry) => [entry.path, entry]));
  const extraSourceBytes = new Map();
  const pathStillExists = (relative) => {
    if (scannedSources.has(relative)) return true;
    if (!root) return false;
    try {
      const { bytes } = readBoundedRepositoryFile(root, relative, memoryEvidenceReadLimit(relative));
      extraSourceBytes.set(relative, bytes);
      return true;
    } catch {
      return false;
    }
  };

  const preservedModules = [];
  const moduleById = new Map();
  const fileToModuleId = new Map();
  const usedPages = new Set();

  for (const prev of existing?.modules ?? []) {
    if (!prev || typeof prev.id !== 'string') continue;
    const retainedOwns = (prev.owns ?? []).filter((relative) => !fileToModuleId.has(relative) && pathStillExists(relative));
    const pageExists = root && typeof prev.memoryPage === 'string'
      ? (() => { try { return fs.lstatSync(path.join(root, prev.memoryPage)).isFile(); } catch { return false; } })()
      : false;
    if (retainedOwns.length === 0 && !(prev.summary?.text?.trim() && pageExists)) continue;
    const copy = {
      id: prev.id,
      path: prev.path,
      memoryPage: prev.memoryPage,
      owns: [...retainedOwns],
      codeGlobs: [...retainedOwns],
      status: prev.status ?? 'stated',
      summary: prev.summary ? structuredClone(prev.summary) : { status: 'unverified', text: '', verifiedFrom: [] },
      pageIds: [],
      apiIds: [],
      requestContractIds: [],
      methodIds: [],
      dataSourceIds: [],
      callSiteIds: [],
      verifiedFrom: [...new Set([...(prev.verifiedFrom ?? []).filter((rel) => retainedOwns.includes(rel) || pathStillExists(rel)), ...retainedOwns])],
    };
    preservedModules.push(copy);
    moduleById.set(copy.id, copy);
    usedPages.add(copy.memoryPage);
    for (const relative of retainedOwns) fileToModuleId.set(relative, copy.id);
  }

  if (includeNewFiles) {
    for (const scannedMod of scanned.modules ?? []) {
      const newOwns = (scannedMod.owns ?? []).filter((relative) => !fileToModuleId.has(relative));
      if (!newOwns.length) continue;
      let target = moduleById.get(scannedMod.id) ?? preservedModules.find((entry) => entry.path === scannedMod.path);
      if (!target) {
        let memoryPage = scannedMod.memoryPage;
        if (usedPages.has(memoryPage)) {
          const base = memoryPage.replace(/\/README\.md$/, '');
          memoryPage = `${base}-${scannedMod.id.slice('module-'.length, 'module-'.length + 8)}/README.md`;
        }
        usedPages.add(memoryPage);
        target = {
          id: scannedMod.id,
          path: scannedMod.path,
          memoryPage,
          owns: [],
          codeGlobs: [],
          status: 'stated',
          summary: { status: 'unverified', text: '', verifiedFrom: [] },
          pageIds: [],
          apiIds: [],
          requestContractIds: [],
          methodIds: [],
          dataSourceIds: [],
          callSiteIds: [],
          verifiedFrom: [],
        };
        preservedModules.push(target);
        moduleById.set(target.id, target);
      }
      for (const relative of newOwns) {
        target.owns.push(relative);
        target.codeGlobs.push(relative);
        if (!target.verifiedFrom.includes(relative)) target.verifiedFrom.push(relative);
        fileToModuleId.set(relative, target.id);
      }
    }
  }

  for (const mod of preservedModules) {
    mod.owns.sort();
    mod.codeGlobs = [...mod.owns];
    mod.verifiedFrom = [...new Set([...mod.verifiedFrom, ...mod.owns])].sort();
  }

  const ownedSet = new Set(fileToModuleId.keys());
  const cloneWithOwner = (entry, relative) => ({ ...structuredClone(entry), moduleId: fileToModuleId.get(relative) });

  const pages = (scanned.pages ?? [])
    .filter((entry) => ownedSet.has(entry.path))
    .map((entry) => ({
      ...cloneWithOwner(entry, entry.path),
      apiIds: [],
      requestContractIds: [],
      callSiteIds: [],
      calledMethodIds: [],
    }));
  const pageById = new Map(pages.map((entry) => [entry.id, entry]));

  const apis = (scanned.apis ?? [])
    .filter((entry) => ownedSet.has(entry.implementationPath))
    .map((entry) => ({
      ...cloneWithOwner(entry, entry.implementationPath),
      pageIds: [],
      requestContractIds: [],
      callSiteIds: [],
      moduleIds: [],
    }));
  const apiById = new Map(apis.map((entry) => [entry.id, entry]));

  const methods = (scanned.methods ?? [])
    .filter((entry) => ownedSet.has(entry.path))
    .map((entry) => cloneWithOwner(entry, entry.path));
  const methodById = new Map(methods.map((entry) => [entry.id, entry]));

  const callSites = (scanned.callSites ?? [])
    .filter((entry) => ownedSet.has(entry.path))
    .map((entry) => ({
      ...cloneWithOwner(entry, entry.path),
      pageIds: (entry.pageIds ?? []).filter((pid) => pageById.has(pid)),
      apiIds: (entry.apiIds ?? []).filter((aid) => apiById.has(aid)),
      requestContractIds: [],
      enclosingMethodId: entry.enclosingMethodId && methodById.has(entry.enclosingMethodId) ? entry.enclosingMethodId : null,
    }));
  const callById = new Map(callSites.map((entry) => [entry.id, entry]));

  const requestContracts = [];
  for (const contract of scanned.requestContracts ?? []) {
    const retainedCalls = (contract.callSiteIds ?? []).filter((cid) => callById.has(cid));
    if (!retainedCalls.length) continue;
    const primaryCall = callById.get(retainedCalls[0]);
    const retainedApis = (contract.apiIds ?? []).filter((aid) => apiById.has(aid));
    const retainedPages = (contract.pageIds ?? []).filter((pid) => pageById.has(pid));
    const retainedMethods = (contract.methodIds ?? []).filter((mid) => methodById.has(mid));
    const copy = {
      ...structuredClone(contract),
      moduleId: primaryCall.moduleId,
      apiIds: retainedApis,
      callSiteIds: retainedCalls,
      pageIds: retainedPages,
      methodIds: retainedMethods,
      moduleIds: [],
      backendStatus: retainedApis.length ? contract.backendStatus : (contract.backendStatus === 'ambiguous' ? 'ambiguous' : 'unverified-external-or-absent'),
      verifiedFrom: [...new Set(retainedCalls.map((cid) => callById.get(cid).path))].sort(),
    };
    requestContracts.push(copy);
    for (const cid of retainedCalls) callById.get(cid).requestContractIds.push(copy.id);
    for (const aid of retainedApis) apiById.get(aid).requestContractIds.push(copy.id);
  }

  const sources = (scanned.sources ?? []).filter((entry) => ownedSet.has(entry.path));
  const recordedSourcePaths = new Set(sources.map((entry) => entry.path));
  for (const relative of ownedSet) {
    if (recordedSourcePaths.has(relative)) continue;
    const bytes = extraSourceBytes.get(relative);
    if (!bytes) continue;
    recordedSourcePaths.add(relative);
    sources.push({
      id: existingSourceByPath.get(relative)?.id ?? `source-${sha256(`source:${relative}`).slice(0, 16)}`,
      path: relative,
      sha256: sha256(bytes),
      status: 'stated',
    });
  }
  sources.sort((left, right) => left.path.localeCompare(right.path));

  const existingSourceShaByPath = new Map();
  for (const source of existing?.sources ?? []) {
    if (source && typeof source.path === 'string' && typeof source.sha256 === 'string') {
      existingSourceShaByPath.set(source.path, source.sha256);
    }
  }
  const currentSourceShaByPath = new Map();
  for (const source of sources) {
    if (source && typeof source.path === 'string' && typeof source.sha256 === 'string') {
      currentSourceShaByPath.set(source.path, source.sha256);
    }
  }
  const scannedSourceShaByPath = new Map();
  for (const source of scanned.sources ?? []) {
    if (source && typeof source.path === 'string' && typeof source.sha256 === 'string') {
      scannedSourceShaByPath.set(source.path, source.sha256);
    }
  }
  const isUnchangedOwnedSource = (relative) => (
    typeof relative === 'string'
    && ownedSet.has(relative)
    && existingSourceShaByPath.has(relative)
    && currentSourceShaByPath.has(relative)
    && existingSourceShaByPath.get(relative) === currentSourceShaByPath.get(relative)
  );
  const hasValidUnchangedEvidence = (verifiedFrom) => {
    if (verifiedFrom === undefined) return true;
    if (!Array.isArray(verifiedFrom) || verifiedFrom.length === 0) return false;
    return verifiedFrom.every((rel) => {
      if (typeof rel !== 'string' || !rel) return false;
      if (existingSourceShaByPath.has(rel) || currentSourceShaByPath.has(rel) || scannedSourceShaByPath.has(rel)) {
        const currentSha = currentSourceShaByPath.get(rel) ?? scannedSourceShaByPath.get(rel);
        return existingSourceShaByPath.has(rel)
          && typeof currentSha === 'string'
          && existingSourceShaByPath.get(rel) === currentSha;
      }
      if (!root) return false;
      try { return fs.lstatSync(path.join(root, rel)).isFile(); } catch { return false; }
    });
  };

  const usedEntityIds = new Set([
    ...preservedModules.map((entry) => entry.id),
    ...pages.map((entry) => entry.id),
    ...apis.map((entry) => entry.id),
    ...requestContracts.map((entry) => entry.id),
    ...methods.map((entry) => entry.id),
    ...callSites.map((entry) => entry.id),
    ...sources.map((entry) => entry.id),
  ]);

  const dataSourceFactKey = (entry) => {
    const { id: _id, moduleId: _moduleId, verifiedFrom, ...rest } = entry;
    const evidence = Array.isArray(verifiedFrom)
      ? [...new Set(verifiedFrom)].sort()
      : (typeof entry.path === 'string' ? [entry.path] : []);
    return canonicalValueDigest({ ...rest, verifiedFrom: evidence });
  };
  const isEligibleExistingDataSource = (entry) => (
    Boolean(entry)
    && typeof entry === 'object'
    && !Array.isArray(entry)
    && typeof entry.id === 'string'
    && entry.id.length > 0
    && typeof entry.path === 'string'
    && entry.path.length > 0
    && isUnchangedOwnedSource(entry.path)
    && hasValidUnchangedEvidence(entry.verifiedFrom)
  );
  const existingDataSourceById = new Map();
  for (const entry of existing?.dataSources ?? []) {
    if (isEligibleExistingDataSource(entry) && !existingDataSourceById.has(entry.id)) {
      existingDataSourceById.set(entry.id, entry);
    }
  }
  const dataSources = [];
  const seenDataSourceFacts = new Set();
  for (const entry of scanned.dataSources ?? []) {
    if (!entry || typeof entry.path !== 'string' || !ownedSet.has(entry.path)) continue;
    let mergedEntry = cloneWithOwner(entry, entry.path);
    const prev = typeof mergedEntry.id === 'string' ? existingDataSourceById.get(mergedEntry.id) : null;
    if (prev && prev.path === mergedEntry.path) {
      const mergedVerifiedFrom = [...new Set([
        ...(Array.isArray(prev.verifiedFrom) ? prev.verifiedFrom : []),
        ...(Array.isArray(mergedEntry.verifiedFrom) ? mergedEntry.verifiedFrom : []),
      ])].sort();
      mergedEntry = {
        ...structuredClone(prev),
        ...mergedEntry,
        moduleId: mergedEntry.moduleId,
        verifiedFrom: mergedVerifiedFrom.length ? mergedVerifiedFrom : [mergedEntry.path],
      };
    }
    if (typeof mergedEntry.id === 'string' && usedEntityIds.has(mergedEntry.id)) continue;
    const factKey = dataSourceFactKey(mergedEntry);
    if (seenDataSourceFacts.has(factKey) || dataSources.length >= 4000) continue;
    if (typeof mergedEntry.id === 'string') usedEntityIds.add(mergedEntry.id);
    seenDataSourceFacts.add(factKey);
    dataSources.push(mergedEntry);
  }
  for (const entry of existing?.dataSources ?? []) {
    if (!isEligibleExistingDataSource(entry)) continue;
    const retained = {
      ...cloneWithOwner(entry, entry.path),
      ...(entry.verifiedFrom === undefined ? { verifiedFrom: [entry.path] } : {}),
    };
    if (usedEntityIds.has(retained.id)) continue;
    const factKey = dataSourceFactKey(retained);
    if (seenDataSourceFacts.has(factKey) || dataSources.length >= 4000) continue;
    usedEntityIds.add(retained.id);
    seenDataSourceFacts.add(factKey);
    dataSources.push(retained);
  }

  for (const scannedPage of scanned.pages ?? []) {
    const page = pageById.get(scannedPage.id);
    if (!page) continue;
    for (const mid of scannedPage.calledMethodIds ?? []) {
      if (methodById.has(mid) && !page.calledMethodIds.includes(mid)) page.calledMethodIds.push(mid);
    }
  }
  for (const call of callSites) {
    for (const pid of call.pageIds) {
      const page = pageById.get(pid);
      if (page && !page.callSiteIds.includes(call.id)) page.callSiteIds.push(call.id);
      for (const cid of call.requestContractIds) {
        if (page && !page.requestContractIds.includes(cid)) page.requestContractIds.push(cid);
      }
      for (const aid of call.apiIds) {
        const api = apiById.get(aid);
        if (page && !page.apiIds.includes(aid)) page.apiIds.push(aid);
        if (api && !api.pageIds.includes(pid)) api.pageIds.push(pid);
      }
    }
    for (const aid of call.apiIds) {
      const api = apiById.get(aid);
      if (api && !api.callSiteIds.includes(call.id)) api.callSiteIds.push(call.id);
    }
  }

  for (const mod of preservedModules) {
    mod.pageIds = pages.filter((entry) => entry.moduleId === mod.id).map((entry) => entry.id);
    mod.methodIds = methods.filter((entry) => entry.moduleId === mod.id).map((entry) => entry.id);
    mod.dataSourceIds = dataSources.filter((entry) => entry.moduleId === mod.id).map((entry) => entry.id);
    mod.callSiteIds = callSites.filter((entry) => entry.moduleId === mod.id).map((entry) => entry.id);
  }
  for (const api of apis) {
    api.moduleIds = [...new Set([
      api.moduleId,
      ...pages.filter((page) => api.pageIds.includes(page.id)).map((page) => page.moduleId),
      ...callSites.filter((call) => api.callSiteIds.includes(call.id)).map((call) => call.moduleId),
    ])].sort();
    for (const moduleId of api.moduleIds) {
      const mod = moduleById.get(moduleId);
      if (mod && !mod.apiIds.includes(api.id)) mod.apiIds.push(api.id);
    }
  }
  for (const contract of requestContracts) {
    contract.moduleIds = [...new Set([
      contract.moduleId,
      ...pages.filter((page) => contract.pageIds.includes(page.id)).map((page) => page.moduleId),
      ...callSites.filter((call) => contract.callSiteIds.includes(call.id)).map((call) => call.moduleId),
      ...apis.filter((api) => contract.apiIds.includes(api.id)).map((api) => api.moduleId),
    ])].sort();
    for (const moduleId of contract.moduleIds) {
      const mod = moduleById.get(moduleId);
      if (mod && !mod.requestContractIds.includes(contract.id)) mod.requestContractIds.push(contract.id);
    }
  }

  const gapFactKey = (entry) => canonicalValueDigest({ path: entry.path, reason: entry.reason.trim() });
  const isResolvedApiGap = (entry) => {
    const match = /^unresolved API (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (.+)$/.exec(entry.reason.trim());
    if (!match) return false;
    const [, method, apiPath] = match;
    return callSites.some((call) => call.path === entry.path && call.method === method && call.apiPath === apiPath && call.apiIds.length > 0);
  };
  const gaps = [];
  const seenGapFacts = new Set();
  for (const entry of scanned.gaps ?? []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (typeof entry.path !== 'string' || typeof entry.reason !== 'string' || !entry.reason.trim()) continue;
    if (!ownedSet.has(entry.path) && scannedSources.has(entry.path)) continue;
    const factKey = gapFactKey(entry);
    if (seenGapFacts.has(factKey) || gaps.length >= 4000) continue;
    seenGapFacts.add(factKey);
    gaps.push(structuredClone(entry));
  }
  for (const entry of existing?.gaps ?? []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (typeof entry.path !== 'string' || typeof entry.reason !== 'string' || !entry.reason.trim()) continue;
    if (!isUnchangedOwnedSource(entry.path) || !hasValidUnchangedEvidence(entry.verifiedFrom)) continue;
    if (isResolvedApiGap(entry)) continue;
    const factKey = gapFactKey(entry);
    if (seenGapFacts.has(factKey) || gaps.length >= 4000) continue;
    seenGapFacts.add(factKey);
    gaps.push(structuredClone(entry));
  }
  const merged = {
    ...emptyMemory(),
    modules: preservedModules,
    pages,
    apis,
    requestContracts,
    methods,
    dataSources,
    callSites,
    sources,
    tests: [...new Set([...(scanned.tests ?? []), ...(existing?.tests ?? []).filter(pathStillExists)])],
    gaps,
  };
  return validateMemoryShape(merged);
}

/**
 * Safely generate or recover docs/memory/INDEX.json without overwriting owner-curated
 * module ownership, business summaries, or authored module pages.
 */
export function buildRefreshedMemoryArtifacts(config, scan) {
  if (!businessMemoryEnabled(config)) {
    return { memory: null, discoveryFacts: null, artifacts: [], refreshSummary: null };
  }
  let existing = null;
  try {
    existing = loadProjectMemory(scan.root);
  } catch (error) {
    if (error instanceof SyntaxError || /Invalid bounded project memory schema|Invalid memory/.test(error.message)) {
      existing = null;
    } else {
      throw error;
    }
  }
  let baseline = null;
  let recoveredFrom = 'fresh-scan';
  if (existing && existing.modules.length > 0) {
    baseline = existing;
    recoveredFrom = 'existing';
  } else {
    const head = runGit(scan.memoryGitRoot ?? scan.root, ['show', `HEAD:${MEMORY_INDEX}`], { timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
    if (head.status === 0) {
      try {
        const parsed = validateMemoryShape(JSON.parse(head.stdout));
        if (parsed.modules.length > 0) {
          baseline = parsed;
          recoveredFrom = 'git-head';
        }
      } catch {
        baseline = null;
      }
    }
  }

  const includeNewFiles = historicalEnrichmentEnabled(config);
  if (!includeNewFiles && (!baseline || baseline.modules.length === 0)) {
    throw usageError('Historical enrichment is disabled and docs/memory/INDEX.json has no owned modules to refresh; enable historical enrichment or add owned modules first.');
  }

  const unrecoveredModuleSeeds = !baseline ? collectSeededMemoryModulePages(scan.root, scan) : [];
  const scanned = scanProjectMemoryFacts(scan, { previous: baseline });
  const covered = new Set(scanned.sources.map((entry) => entry.path));
  const uncovered = [
    ...(baseline?.pages ?? []), ...(baseline?.methods ?? []), ...(baseline?.callSites ?? []),
    ...(baseline?.apis ?? []).map(({ implementationPath }) => ({ path: implementationPath })),
  ].find((entry) => !covered.has(entry.path) && scan.files.some((file) => file.relative === entry.path));
  if (uncovered) throw usageError('Cannot refresh without losing indexed facts for ' + uncovered.path
    + '. Restore scan coverage or narrow the project scope before refreshing.');
  const merged = mergeProjectMemoryFacts(baseline, scanned, { root: scan.root, includeNewFiles });
  const built = buildMemoryArtifacts(config, scan, merged);
  const baselineModuleIds = new Set((baseline?.modules ?? []).map((entry) => entry.id));
  const preservedSummaries = merged.modules.filter((entry) => Boolean(entry.summary?.text?.trim())).length;
  return {
    ...built,
    refreshSummary: {
      recoveredFrom,
      includeNewFiles,
      preservedModules: merged.modules.filter((entry) => baselineModuleIds.has(entry.id)).length,
      addedModules: merged.modules.filter((entry) => !baselineModuleIds.has(entry.id)).length,
      preservedSummaries,
      ...(unrecoveredModuleSeeds.length ? {
        unrecoveredModuleSeeds,
        baselineNote: 'No prior docs/memory/INDEX.json or git HEAD baseline was available; structural facts were rebuilt from source scan while authored module pages remain untouched and curated ownership/summaries were not silently reconstructed.',
      } : {}),
      counts: {
        modules: merged.modules.length,
        pages: merged.pages.length,
        apis: merged.apis.length,
        requestContracts: merged.requestContracts.length,
        callSites: merged.callSites.length,
        methods: merged.methods.length,
        dataSources: merged.dataSources.length,
        gaps: merged.gaps.length,
      },
    },
  };
}

/** Produce artifacts only. The existing transaction owns every filesystem write. */
export function buildMemoryArtifacts(config, scan, facts) {
  if (!businessMemoryEnabled(config)) return { memory: null, discoveryFacts: null, artifacts: [] };
  const existing = facts ? null : loadProjectMemory(scan.root);
  const discovered = facts ?? scanProjectMemoryFacts(scan);
  const memory = validateMemoryShape(facts ?? existing ?? emptyMemory());
  const zh = config.artifactLanguage === 'zh-CN';
  const artifact = (path, content, kind = 'project-memory', ownership = 'seed') => ({ path, content, ownership, kind, source: 'project-memory-evidence' });
  const artifacts = [
    artifact('docs/memory/README.md', zh ? [
      '# 项目记忆',
      '',
      '本目录只记录经负责人确认、且有代码、测试、需求、ADR 或事故证据支持的业务事实。',
      '每个模块使用业务可读目录（docs/memory/<module>/README.md），包含八个章节：Module Summary、Capability Map、API Surface Summary、Core Business Logic、Data Sources、Related Modules、Owning Code Paths、Verification Notes。',
      '不要把整份 docs/memory/INDEX.json 全量读入上下文；先运行 `aicg route . --text "<task>" --paths <path1,path2>` 按需检索，再只打开命中的模块页。',
      '需要生成或安全恢复结构索引时，运行 `aicg sync . --refresh-memory --dry-run` 并按精确 planHash 批准应用；已有业务归属、摘要和模块页会被保留。',
      '',
    ].join(NL) : [
      '# Project memory',
      '',
      'This directory records owner-confirmed business facts backed by code, tests, requirements, ADRs, or incidents.',
      'Each module uses a business-readable directory (docs/memory/<module>/README.md) with eight sections: Module Summary, Capability Map, API Surface Summary, Core Business Logic, Data Sources, Related Modules, Owning Code Paths, Verification Notes.',
      'Do not load all of docs/memory/INDEX.json into context; query on demand with `aicg route . --text "<task>" --paths <path1,path2>` and open only matched module pages.',
      'To generate or safely recover structural index facts, run `aicg sync . --refresh-memory --dry-run` and apply with the exact planHash; existing business ownership, summaries, and authored module pages are preserved.',
      '',
    ].join(NL)),
    artifact('docs/memory/SCHEMA.md', memorySchema(config), 'project-memory-schema', 'full'),
    artifact(MEMORY_INDEX, stableJson(memory)),
  ];
  for (const module of memory.modules) artifacts.push(artifact(module.memoryPage, renderModulePage(module, memory, zh)));
  return { memory, discoveryFacts: discovered, artifacts };
}

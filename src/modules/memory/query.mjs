import { normalizeRelative } from '../../shared/index.mjs';
import { businessMemoryEnabled } from './policy.mjs';
import { MEMORY_INDEX, readMemoryFile, routePathsMatch, validateMemoryShape } from './schema.mjs';

const GENERIC_QUERY_TERMS = new Set([
  'src', 'app', 'apps', 'lib', 'pkg', 'web', 'api', 'apis', 'page', 'pages', 'view', 'views',
  'service', 'services', 'module', 'modules', 'component', 'components', 'shared', 'common', 'utils', 'index',
  'update', 'change', 'modify', 'fix', 'add', 'remove', 'check', 'flow', 'loading', 'load', 'list',
  'get', 'set', 'post', 'put', 'patch', 'delete', 'head', 'options',
]);

function extractQueryTerms(text, paths) {
  const explicitPaths = new Set();
  const textPaths = new Set();
  const routeQueries = [];
  const seenRoutes = new Set();
  const symbolTokens = new Set();
  const keywords = new Set();

  for (const relative of paths ?? []) {
    if (typeof relative === 'string' && relative.trim()) {
      explicitPaths.add(normalizeRelative(relative.trim()));
    }
  }

  const addRouteQuery = (method, rawPath) => {
    if (!rawPath || rawPath.length < 2) return;
    const normalizedMethod = method ? method.toUpperCase() : null;
    const key = `${normalizedMethod ?? '*'}:${rawPath}`;
    if (!seenRoutes.has(key)) {
      seenRoutes.add(key);
      routeQueries.push({ method: normalizedMethod, path: rawPath });
    }
  };

  if (typeof text === 'string' && text.trim()) {
    let remaining = text;

    // 1. Explicit HTTP method + route pairs first, stripping matched spans before path/keyword extraction.
    remaining = remaining.replace(
      /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[A-Za-z0-9_.:/{}-]+)/gi,
      (_, method, routePath) => {
        addRouteQuery(method, routePath);
        return ' ';
      },
    );

    // 2. Bare URL route paths.
    remaining = remaining.replace(
      /(^|[\s"'`(])(\/[A-Za-z0-9_.:/{}-]{2,})/g,
      (_, prefix, routePath) => {
        addRouteQuery(null, routePath);
        return `${prefix} `;
      },
    );

    // 3. Repo-relative file/directory paths mentioned in prose (strip so directory names don't become global keywords).
    remaining = remaining.replace(
      /(^|[\s"'`(])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)/g,
      (_, prefix, relPath) => {
        const normalized = normalizeRelative(relPath);
        if (normalized) textPaths.add(normalized);
        return `${prefix} `;
      },
    );

    // 4. Exact identifier tokens for Tier 1 symbol matching.
    for (const match of remaining.matchAll(/[A-Za-z_$][A-Za-z0-9_$]{2,}/g)) {
      const sym = match[0].toLowerCase();
      if (!GENERIC_QUERY_TERMS.has(sym)) symbolTokens.add(sym);
    }

    // 5. General fallback keywords from remaining prose.
    for (const match of remaining.matchAll(/[A-Za-z0-9_-]{3,}/g)) {
      const word = match[0].toLowerCase();
      if (!GENERIC_QUERY_TERMS.has(word)) keywords.add(word);
    }
  }

  const explicitList = [...explicitPaths];
  const filteredTextPaths = [...textPaths].filter(
    (tp) => !explicitList.some((ep) => ep === tp || ep.startsWith(`${tp}/`)),
  );

  return {
    explicitPaths: explicitList,
    pathTokens: [...new Set([...explicitList, ...filteredTextPaths])],
    routeQueries,
    symbolTokens: [...symbolTokens],
    keywords: [...keywords],
  };
}

function matchesExactPath(candidates, pathTokens) {
  if (!pathTokens.length) return false;
  return candidates.some((candidate) => typeof candidate === 'string' && pathTokens.includes(candidate));
}

function pathMatchScore(candidates, pathTokens) {
  if (!pathTokens.length) return 0;
  let best = 0;
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    for (const queryPath of pathTokens) {
      if (candidate === queryPath) best = Math.max(best, 100);
      else if (candidate.startsWith(`${queryPath}/`)) best = Math.max(best, 85);
    }
  }
  return best;
}

function matchesRouteQuery(entryMethod, entryPath, routeQueries) {
  if (!routeQueries.length || typeof entryPath !== 'string') return 0;
  let best = 0;
  const upperMethod = typeof entryMethod === 'string' ? entryMethod.toUpperCase() : null;
  for (const q of routeQueries) {
    if (!routePathsMatch(q.path, entryPath)) continue;
    if (q.method && upperMethod && upperMethod !== q.method) continue;
    best = Math.max(best, q.method ? 100 : 90);
  }
  return best;
}

function matchesText(value, keywords) {
  if (typeof value !== 'string' || !keywords.length) return false;
  const lower = value.toLowerCase();
  return keywords.some((kw) => lower.includes(kw));
}

function bumpScore(scoreMap, id, score) {
  const prev = scoreMap.get(id) ?? 0;
  if (score > prev) scoreMap.set(id, score);
}

function summarizeModule(module) {
  return {
    id: module.id,
    path: module.path,
    memoryPage: module.memoryPage,
    ownsCount: module.owns?.length ?? 0,
    summaryStatus: module.summary?.status ?? 'unverified',
    summaryText: module.summary?.text ?? '',
  };
}

function summarizeContract(contract) {
  return {
    id: contract.id,
    method: contract.method,
    path: contract.path,
    pathKind: contract.pathKind ?? 'static',
    queryKeys: contract.queryKeys ?? [],
    backendStatus: contract.backendStatus ?? 'unverified-external-or-absent',
    apiIds: contract.apiIds ?? [],
    pageIds: contract.pageIds ?? [],
    callSiteIds: contract.callSiteIds ?? [],
    moduleIds: contract.moduleIds ?? [],
  };
}

function summarizeApi(api) {
  return {
    id: api.id,
    method: api.method,
    path: api.path,
    implementationPath: api.implementationPath,
    pageIds: api.pageIds ?? [],
    requestContractIds: api.requestContractIds ?? [],
    callSiteIds: api.callSiteIds ?? [],
    moduleIds: api.moduleIds ?? [],
  };
}

function summarizeCallSite(call) {
  return {
    id: call.id,
    path: call.path,
    method: call.method,
    apiPath: call.apiPath,
    pathKind: call.pathKind ?? 'static',
    queryKeys: call.queryKeys ?? [],
    clientStyle: call.clientStyle,
    enclosingSymbol: call.enclosingSymbol ?? null,
    pageIds: call.pageIds ?? [],
    requestContractIds: call.requestContractIds ?? [],
    apiIds: call.apiIds ?? [],
  };
}

function summarizePage(page) {
  return {
    id: page.id,
    path: page.path,
    moduleId: page.moduleId,
    callSiteIds: page.callSiteIds ?? [],
    requestContractIds: page.requestContractIds ?? [],
    apiIds: page.apiIds ?? [],
    calledMethodIds: page.calledMethodIds ?? [],
  };
}

function summarizeMethod(method) {
  return {
    id: method.id,
    path: method.path,
    symbol: method.symbol,
    exportedAs: method.exportedAs,
    kind: method.kind,
  };
}

/**
 * Bounded on-demand lookup against docs/memory/INDEX.json.
 * Returns only matched slices plus byte/token telemetry so callers never need to
 * load the full index into context.
 */
export function queryProjectMemory(root, { config = {}, paths = [], text = '', maxModules = 8, maxItems = 20, maxSliceBytes = 8 * 1024 } = {}) {
  if (!businessMemoryEnabled(config)) {
    return {
      schemaVersion: 1,
      status: 'disabled',
      loadedOnDemand: false,
      source: MEMORY_INDEX,
      matchedModules: [],
      matchedPages: [],
      matchedRequestContracts: [],
      matchedApis: [],
      matchedCallSites: [],
      matchedMethods: [],
      memoryPagesToRead: [],
      gaps: [],
      budget: null,
    };
  }
  let raw;
  try {
    raw = readMemoryFile(root, MEMORY_INDEX);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {
        schemaVersion: 1,
        status: 'missing',
        loadedOnDemand: false,
        source: MEMORY_INDEX,
        recoveryCommand: 'aicg sync . --refresh-memory --dry-run',
        matchedModules: [],
        matchedPages: [],
        matchedRequestContracts: [],
        matchedApis: [],
        matchedCallSites: [],
        matchedMethods: [],
        memoryPagesToRead: [],
        gaps: [],
        budget: null,
      };
    }
    return {
      schemaVersion: 1,
      status: 'invalid',
      loadedOnDemand: false,
      source: MEMORY_INDEX,
      error: error.message,
      recoveryCommand: 'aicg sync . --refresh-memory --dry-run',
      matchedModules: [],
      matchedPages: [],
      matchedRequestContracts: [],
      matchedApis: [],
      matchedCallSites: [],
      matchedMethods: [],
      memoryPagesToRead: [],
      gaps: [],
      budget: null,
    };
  }

  let memory;
  try {
    memory = validateMemoryShape(JSON.parse(raw));
  } catch (error) {
    return {
      schemaVersion: 1,
      status: 'invalid',
      loadedOnDemand: false,
      source: MEMORY_INDEX,
      error: error.message,
      recoveryCommand: 'aicg sync . --refresh-memory --dry-run',
      matchedModules: [],
      matchedPages: [],
      matchedRequestContracts: [],
      matchedApis: [],
      matchedCallSites: [],
      matchedMethods: [],
      memoryPagesToRead: [],
      gaps: [],
      budget: null,
    };
  }

  const totalIndexBytes = Buffer.byteLength(raw, 'utf8');
  const totalIndexEstimatedTokens = Math.ceil(raw.length / 4);
  if (memory.modules.length === 0) {
    return {
      schemaVersion: 1,
      status: 'empty',
      loadedOnDemand: true,
      source: MEMORY_INDEX,
      recoveryCommand: 'aicg sync . --refresh-memory --dry-run',
      matchedModules: [],
      matchedPages: [],
      matchedRequestContracts: [],
      matchedApis: [],
      matchedCallSites: [],
      matchedMethods: [],
      memoryPagesToRead: [],
      gaps: [],
      budget: {
        totalIndexBytes,
        totalIndexEstimatedTokens,
        sliceBytes: 0,
        sliceEstimatedTokens: 0,
        truncated: false,
      },
    };
  }

  const terms = extractQueryTerms(text, paths);
  const contracts = memory.requestContracts ?? [];
  const symbolSet = new Set(terms.symbolTokens);
  const directModuleIds = new Set();
  const explicitModuleIds = new Set();
  const directPageIds = new Set();
  const directContractIds = new Set();
  const directApiIds = new Set();
  const directCallSiteIds = new Set();
  const directMethodIds = new Set();

  const moduleScores = new Map();
  const pageScores = new Map();
  const contractScores = new Map();
  const apiScores = new Map();
  const callSiteScores = new Map();
  const methodScores = new Map();

  // Tier 1: Precision-first matches (exact/descendant paths, method-aware routes, exact symbols).
  for (const page of memory.pages) {
    const score = pathMatchScore([page.path], terms.pathTokens);
    if (score > 0) {
      directPageIds.add(page.id);
      bumpScore(pageScores, page.id, score);
    }
  }
  for (const contract of contracts) {
    const score = matchesRouteQuery(contract.method, contract.path, terms.routeQueries);
    if (score > 0) {
      directContractIds.add(contract.id);
      bumpScore(contractScores, contract.id, score);
    }
  }
  for (const api of memory.apis) {
    const routeScore = matchesRouteQuery(api.method, api.path, terms.routeQueries);
    const pathScore = pathMatchScore([api.implementationPath], terms.pathTokens);
    const score = Math.max(routeScore, pathScore);
    if (score > 0) {
      directApiIds.add(api.id);
      bumpScore(apiScores, api.id, score);
    }
  }
  for (const call of memory.callSites) {
    const pathScore = pathMatchScore([call.path], terms.pathTokens);
    const routeScore = matchesRouteQuery(call.method, call.apiPath, terms.routeQueries);
    const symbolScore = call.enclosingSymbol && symbolSet.has(call.enclosingSymbol.toLowerCase()) ? 90 : 0;
    const score = Math.max(pathScore, routeScore, symbolScore);
    if (score > 0) {
      directCallSiteIds.add(call.id);
      bumpScore(callSiteScores, call.id, score);
    }
  }
  for (const method of memory.methods) {
    const pathScore = pathMatchScore([method.path], terms.pathTokens);
    const symbolMatch = (method.symbol && symbolSet.has(method.symbol.toLowerCase()))
      || (method.exportedAs && symbolSet.has(method.exportedAs.toLowerCase()));
    const score = Math.max(pathScore, symbolMatch ? 95 : 0);
    if (score > 0) {
      directMethodIds.add(method.id);
      bumpScore(methodScores, method.id, score);
    }
  }
  for (const mod of memory.modules) {
    const dirScore = pathMatchScore([mod.path, mod.memoryPage], terms.pathTokens);
    if (dirScore > 0) {
      explicitModuleIds.add(mod.id);
      directModuleIds.add(mod.id);
      bumpScore(moduleScores, mod.id, dirScore === 100 ? 95 : dirScore);
      continue;
    }
    const ownedExact = matchesExactPath(mod.owns ?? [], terms.pathTokens);
    if (ownedExact && !directPageIds.size && !directCallSiteIds.size && !directMethodIds.size && !directApiIds.size) {
      directModuleIds.add(mod.id);
      bumpScore(moduleScores, mod.id, 80);
    }
  }

  // Tier 2: Fuzzy keyword fallback ONLY when no Tier 1 match and no explicit path/route filter was given.
  const hasTier1Match = Boolean(
    directPageIds.size || directContractIds.size || directApiIds.size
    || directCallSiteIds.size || directMethodIds.size || directModuleIds.size,
  );
  if (!hasTier1Match && !terms.explicitPaths.length && !terms.routeQueries.length && terms.keywords.length) {
    for (const page of memory.pages) {
      if (matchesText(page.path, terms.keywords)) {
        directPageIds.add(page.id);
        bumpScore(pageScores, page.id, 40);
      }
    }
    for (const contract of contracts) {
      if (matchesText(contract.path, terms.keywords)) {
        directContractIds.add(contract.id);
        bumpScore(contractScores, contract.id, 40);
      }
    }
    for (const api of memory.apis) {
      if (matchesText(api.path, terms.keywords)) {
        directApiIds.add(api.id);
        bumpScore(apiScores, api.id, 40);
      }
    }
    for (const call of memory.callSites) {
      if (matchesText(call.apiPath, terms.keywords) || matchesText(call.enclosingSymbol, terms.keywords)) {
        directCallSiteIds.add(call.id);
        bumpScore(callSiteScores, call.id, 40);
      }
    }
    for (const method of memory.methods) {
      if (matchesText(method.symbol, terms.keywords) || matchesText(method.exportedAs, terms.keywords)) {
        directMethodIds.add(method.id);
        bumpScore(methodScores, method.id, 40);
      }
    }
    const hasEntityKeywordMatch = Boolean(
      directPageIds.size || directContractIds.size || directApiIds.size || directCallSiteIds.size || directMethodIds.size,
    );
    if (!hasEntityKeywordMatch) {
      for (const mod of memory.modules) {
        if (matchesText(mod.path, terms.keywords)) {
          explicitModuleIds.add(mod.id);
          directModuleIds.add(mod.id);
          bumpScore(moduleScores, mod.id, 30);
        }
      }
    }
  }

  const moduleIds = new Set(directModuleIds);
  const pageIds = new Set(directPageIds);
  const contractIds = new Set(directContractIds);
  const apiIds = new Set(directApiIds);
  const callSiteIds = new Set(directCallSiteIds);
  const methodIds = new Set(directMethodIds);

  // Controlled graph expansion: ONLY explicit directory/keyword modules expand siblings;
  // matched files expand strictly along their own dependency links.
  const directoryExpandedPageIds = new Set(directPageIds);
  for (const modId of [...explicitModuleIds]) {
    const mod = memory.modules.find((entry) => entry.id === modId);
    if (!mod) continue;
    for (const idValue of mod.pageIds ?? []) {
      pageIds.add(idValue);
      directoryExpandedPageIds.add(idValue);
      bumpScore(pageScores, idValue, 70);
    }
    for (const idValue of mod.callSiteIds ?? []) {
      callSiteIds.add(idValue);
      bumpScore(callSiteScores, idValue, 70);
    }
    for (const idValue of mod.requestContractIds ?? []) {
      contractIds.add(idValue);
      bumpScore(contractScores, idValue, 70);
    }
    for (const idValue of mod.apiIds ?? []) {
      apiIds.add(idValue);
      bumpScore(apiScores, idValue, 70);
    }
    for (const idValue of mod.methodIds ?? []) {
      methodIds.add(idValue);
      bumpScore(methodScores, idValue, 70);
    }
  }

  for (const methodId of [...directMethodIds]) {
    const method = memory.methods.find((entry) => entry.id === methodId);
    if (!method) continue;
    moduleIds.add(method.moduleId);
    bumpScore(moduleScores, method.moduleId, 55);
    for (const call of memory.callSites) {
      if (call.enclosingMethodId === method.id) {
        callSiteIds.add(call.id);
        bumpScore(callSiteScores, call.id, 75);
      }
    }
    for (const page of memory.pages) {
      if ((page.calledMethodIds ?? []).includes(method.id)) {
        pageIds.add(page.id);
        bumpScore(pageScores, page.id, 70);
      }
    }
  }

  for (const pageId of [...directoryExpandedPageIds]) {
    const page = memory.pages.find((entry) => entry.id === pageId);
    if (!page) continue;
    moduleIds.add(page.moduleId);
    bumpScore(moduleScores, page.moduleId, 60);
    for (const idValue of page.callSiteIds ?? []) {
      callSiteIds.add(idValue);
      bumpScore(callSiteScores, idValue, 60);
    }
    for (const idValue of page.requestContractIds ?? []) {
      contractIds.add(idValue);
      bumpScore(contractScores, idValue, 60);
    }
    for (const idValue of page.apiIds ?? []) {
      apiIds.add(idValue);
      bumpScore(apiScores, idValue, 60);
    }
    for (const idValue of page.calledMethodIds ?? []) {
      methodIds.add(idValue);
      bumpScore(methodScores, idValue, 60);
    }
  }

  for (const callId of [...callSiteIds]) {
    const call = memory.callSites.find((entry) => entry.id === callId);
    if (!call) continue;
    moduleIds.add(call.moduleId);
    bumpScore(moduleScores, call.moduleId, 55);
    const expandCallCallers = directCallSiteIds.has(callId)
      || (call.enclosingMethodId && directMethodIds.has(call.enclosingMethodId))
      || explicitModuleIds.has(call.moduleId);
    if (expandCallCallers) {
      for (const idValue of call.pageIds ?? []) {
        pageIds.add(idValue);
        bumpScore(pageScores, idValue, 65);
      }
    }
    for (const idValue of call.requestContractIds ?? []) {
      contractIds.add(idValue);
      bumpScore(contractScores, idValue, 65);
    }
    for (const idValue of call.apiIds ?? []) {
      apiIds.add(idValue);
      bumpScore(apiScores, idValue, 65);
    }
    if (call.enclosingMethodId) {
      methodIds.add(call.enclosingMethodId);
      bumpScore(methodScores, call.enclosingMethodId, 60);
    }
  }

  for (const contractId of [...contractIds]) {
    const contract = contracts.find((entry) => entry.id === contractId);
    if (!contract) continue;
    for (const idValue of contract.moduleIds ?? []) {
      moduleIds.add(idValue);
      bumpScore(moduleScores, idValue, 55);
    }
    for (const idValue of contract.apiIds ?? []) {
      apiIds.add(idValue);
      bumpScore(apiScores, idValue, 65);
    }
    if (directContractIds.has(contractId)) {
      for (const idValue of contract.pageIds ?? []) {
        pageIds.add(idValue);
        bumpScore(pageScores, idValue, 70);
      }
      for (const idValue of contract.callSiteIds ?? []) {
        callSiteIds.add(idValue);
        bumpScore(callSiteScores, idValue, 75);
      }
      for (const idValue of contract.methodIds ?? []) {
        methodIds.add(idValue);
        bumpScore(methodScores, idValue, 70);
      }
    }
  }

  for (const apiId of [...apiIds]) {
    const api = memory.apis.find((entry) => entry.id === apiId);
    if (!api) continue;
    for (const idValue of api.moduleIds ?? []) {
      moduleIds.add(idValue);
      bumpScore(moduleScores, idValue, 55);
    }
    for (const idValue of api.requestContractIds ?? []) {
      contractIds.add(idValue);
      bumpScore(contractScores, idValue, 65);
    }
    if (directApiIds.has(apiId)) {
      for (const idValue of api.pageIds ?? []) {
        pageIds.add(idValue);
        bumpScore(pageScores, idValue, 70);
      }
      for (const idValue of api.callSiteIds ?? []) {
        callSiteIds.add(idValue);
        bumpScore(callSiteScores, idValue, 75);
      }
    }
  }

  for (const pageId of [...pageIds]) {
    const page = memory.pages.find((entry) => entry.id === pageId);
    if (page) {
      moduleIds.add(page.moduleId);
      bumpScore(moduleScores, page.moduleId, 50);
    }
  }

  let truncated = false;
  const prioritize = (list, scoreMap) => [...list].sort((a, b) => {
    const diff = (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0);
    if (diff !== 0) return diff;
    return String(a.path ?? a.id).localeCompare(String(b.path ?? b.id));
  });
  const cap = (list, limit) => {
    if (list.length > limit) truncated = true;
    return list.slice(0, limit);
  };

  let matchedModules = cap(prioritize(memory.modules.filter((entry) => moduleIds.has(entry.id)), moduleScores).map(summarizeModule), maxModules);
  let matchedPages = cap(prioritize(memory.pages.filter((entry) => pageIds.has(entry.id)), pageScores).map(summarizePage), maxItems);
  let matchedRequestContracts = cap(prioritize(contracts.filter((entry) => contractIds.has(entry.id)), contractScores).map(summarizeContract), maxItems);
  let matchedApis = cap(prioritize(memory.apis.filter((entry) => apiIds.has(entry.id)), apiScores).map(summarizeApi), maxItems);
  let matchedCallSites = cap(prioritize(memory.callSites.filter((entry) => callSiteIds.has(entry.id)), callSiteScores).map(summarizeCallSite), maxItems);
  let matchedMethods = cap(prioritize(memory.methods.filter((entry) => methodIds.has(entry.id)), methodScores).map(summarizeMethod), maxItems);
  const matchedFilePaths = new Set([
    ...matchedPages.map((entry) => entry.path),
    ...matchedCallSites.map((entry) => entry.path),
    ...matchedMethods.map((entry) => entry.path),
    ...matchedApis.map((entry) => entry.implementationPath),
    ...terms.pathTokens,
    ...memory.modules.filter((entry) => explicitModuleIds.has(entry.id)).flatMap((entry) => entry.owns ?? []),
  ].filter(Boolean));
  let relevantGaps = cap(
    memory.gaps.filter((entry) => matchedFilePaths.has(entry.path) || pathMatchScore([entry.path], terms.pathTokens) > 0),
    maxItems,
  );

  const buildPayload = () => ({
    matchedModules,
    matchedPages,
    matchedRequestContracts,
    matchedApis,
    matchedCallSites,
    matchedMethods,
    gaps: relevantGaps,
  });

  // A single page may have hundreds of related IDs. Bound these before
  // discarding primary matches, using only the projected objects.
  const size = () => Buffer.byteLength(JSON.stringify(buildPayload()), 'utf8');
  for (const limit of [16, 4, 1]) {
    if (size() <= maxSliceBytes) break;
    truncated = true;
    for (const rows of Object.values(buildPayload())) {
      for (const row of rows) {
        for (const [key, value] of Object.entries(row)) {
          if (Array.isArray(value) && value.length > limit) row[key] = value.slice(0, limit);
          if (key === 'summaryText' && typeof value === 'string' && value.length > 64 * limit) {
            row[key] = value.slice(0, 64 * limit);
          }
        }
      }
    }
  }
  while (size() > maxSliceBytes) {
    truncated = true;
    if (matchedMethods.length > 2) matchedMethods = matchedMethods.slice(0, Math.ceil(matchedMethods.length / 2));
    else if (matchedCallSites.length > 2) matchedCallSites = matchedCallSites.slice(0, Math.ceil(matchedCallSites.length / 2));
    else if (relevantGaps.length > 2) relevantGaps = relevantGaps.slice(0, Math.ceil(relevantGaps.length / 2));
    else if (matchedRequestContracts.length > 2) matchedRequestContracts = matchedRequestContracts.slice(0, Math.ceil(matchedRequestContracts.length / 2));
    else if (matchedPages.length > 2) matchedPages = matchedPages.slice(0, Math.ceil(matchedPages.length / 2));
    else if (matchedModules.length > 1) matchedModules = matchedModules.slice(0, Math.ceil(matchedModules.length / 2));
    else if (matchedApis.length > 1) matchedApis = matchedApis.slice(0, Math.ceil(matchedApis.length / 2));
    else {
      // Remove a remaining peripheral entry. Preserve an exact
      // file hit until all other groups have been exhausted.
      const groups = [relevantGaps, matchedMethods, matchedCallSites, matchedApis,
        matchedRequestContracts, matchedModules, matchedPages];
      const target = groups.find((rows) => rows.length > 1) ?? groups.find((rows) => rows.length);
      if (!target) throw new RangeError('Memory slice budget too small for an empty result');
      target.pop();
    }
  }

  const memoryPagesToRead = [...new Set(matchedModules.map((entry) => entry.memoryPage).filter(Boolean))];
  const serialized = JSON.stringify(buildPayload());
  const sliceBytes = Buffer.byteLength(serialized, 'utf8');
  const sliceEstimatedTokens = Math.ceil(serialized.length / 4);
  const hasMatch = Boolean(
    matchedModules.length || matchedPages.length || matchedRequestContracts.length
    || matchedApis.length || matchedCallSites.length || matchedMethods.length,
  );

  return {
    schemaVersion: 1,
    status: hasMatch ? 'matched' : 'no-match',
    loadedOnDemand: true,
    source: MEMORY_INDEX,
    ...buildPayload(),
    memoryPagesToRead,
    budget: {
      totalIndexBytes,
      totalIndexEstimatedTokens,
      sliceBytes,
      sliceEstimatedTokens,
      maxSliceBytes,
      truncated,
    },
  };
}

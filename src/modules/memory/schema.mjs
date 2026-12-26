import path from 'node:path';
import { lstatSafe, readBoundedRepositoryFile } from '../../adapters/filesystem/index.mjs';
import { isSafeRelative, normalizeRelative } from '../../shared/index.mjs';

export const MEMORY_INDEX = 'docs/memory/INDEX.json';
export const MEMORY_LIMIT = 2 * 1024 * 1024;
export const MEMORY_PARSE_LIMIT = 128 * 1024;
export const LOCKFILE_MEMORY_LIMIT = 8 * 1024 * 1024;
export const LOCKFILE_PATTERN = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|bun\.lockb|deno\.lock|uv\.lock|poetry\.lock|Pipfile\.lock|Cargo\.lock|Gemfile\.lock|composer\.lock|symfony\.lock|gradle\.lockfile|packages\.lock\.json|Podfile\.lock|pubspec\.lock|Package\.resolved|go\.sum|go\.work\.sum)$/i;
export function memorySourceByteLimit(relative) {
  return LOCKFILE_PATTERN.test(relative ?? '') ? LOCKFILE_MEMORY_LIMIT : MEMORY_PARSE_LIMIT;
}
export function memoryEvidenceReadLimit(relative) {
  return LOCKFILE_PATTERN.test(relative ?? '') ? LOCKFILE_MEMORY_LIMIT : MEMORY_LIMIT;
}
export const MEMORY_COLLECTIONS = ['modules', 'pages', 'apis', 'methods', 'dataSources', 'callSites', 'sources', 'tests', 'gaps'];
export const OPTIONAL_MEMORY_COLLECTIONS = ['requestContracts'];
export function safeMemoryPath(value) {
  return typeof value === 'string' && isSafeRelative(value) && normalizeRelative(value) === value
    && !value.split('/').some((part) => part.toLowerCase() === '.git');
}
export function normalizeRouteSignature(routePath) {
  if (typeof routePath !== 'string') return '';
  const base = routePath.split('?')[0].trim();
  if (!base) return '';
  return base
    .split('/')
    .map((segment) => (segment.startsWith(':') || /^\{[^}]+\}$/.test(segment) ? ':*' : segment))
    .join('/');
}
export function routePathsMatch(left, right) {
  return typeof left === 'string' && typeof right === 'string'
    && normalizeRouteSignature(left) === normalizeRouteSignature(right);
}
export function readMemoryFile(root, relative, limit = MEMORY_LIMIT) {
  if (!safeMemoryPath(relative)) throw new Error(`unsafe memory/evidence path: ${relative}`);
  const { bytes } = readBoundedRepositoryFile(root, relative, limit);
  return decodeMemoryText(bytes, relative);
}
export function decodeMemoryText(bytes, relative) {
  const content = bytes.toString('utf8');
  if (!Buffer.from(content, 'utf8').equals(bytes)) throw new Error(`memory evidence must be UTF-8: ${relative}`);
  return content;
}
export function emptyMemory() {
  return {
    schemaVersion: 1,
    ...Object.fromEntries([...MEMORY_COLLECTIONS, ...OPTIONAL_MEMORY_COLLECTIONS].map((key) => [key, []])),
  };
}
export function validateMemoryShape(index) {
  if (!index || index.schemaVersion !== 1 || MEMORY_COLLECTIONS.some((key) => !Array.isArray(index[key]) || index[key].length > 4000)) throw new Error('Invalid bounded project memory schema');
  for (const key of OPTIONAL_MEMORY_COLLECTIONS) {
    if (index[key] !== undefined && (!Array.isArray(index[key]) || index[key].length > 4000)) throw new Error('Invalid bounded project memory schema');
  }
  for (const key of [...MEMORY_COLLECTIONS, ...OPTIONAL_MEMORY_COLLECTIONS].filter((key) => key !== 'tests' && index[key] !== undefined)) {
    if (index[key].some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry))) throw new Error(`Invalid memory ${key} entries`);
  }
  for (const module of index.modules) {
    for (const field of ['owns', 'codeGlobs', 'verifiedFrom', 'pageIds', 'apiIds', 'methodIds', 'dataSourceIds', 'callSiteIds']) {
      if (!Array.isArray(module[field]) || module[field].length > 4000 || module[field].some((entry) => typeof entry !== 'string')) throw new Error(`Invalid memory module ${field}`);
    }
    if (module.requestContractIds !== undefined && (!Array.isArray(module.requestContractIds) || module.requestContractIds.length > 4000 || module.requestContractIds.some((entry) => typeof entry !== 'string'))) {
      throw new Error('Invalid memory module requestContractIds');
    }
  }
  return index;
}

// The business memory contract. A module page explains business behavior, not just
// which files it owns, and every named endpoint or method can be drift-checked against code.
export const MEMORY_SECTIONS = [
  'Module Summary',
  'Capability Map',
  'API Surface Summary',
  'Core Business Logic',
  'Data Sources',
  'Related Modules',
  'Owning Code Paths',
  'Verification Notes',
];

export const MEMORY_PAGE_PATTERN = /^docs\/memory\/[a-z0-9][a-z0-9-]*\/README\.md$/;

// Pages written by the earlier module-<hash>.md template remain valid. They are seeds in an
// existing repository, so an ordinary sync never rewrites them; a new page uses the
// business-readable directory and the eight-section contract instead.
export const LEGACY_MEMORY_PAGE_PATTERN = /^docs\/memory\/modules\/module-[a-f0-9]{16}\.md$/;
export const LEGACY_MEMORY_SECTIONS = ['Purpose', 'Invariants', 'Structure', 'Evidence', 'Gaps'];

/** Collect sorted unique project-memory module seed pages that still exist on disk. */
export function collectSeededMemoryModulePages(root, scan, manifest = null) {
  let effectiveManifest = manifest;
  if (!effectiveManifest) {
    try {
      const { bytes } = readBoundedRepositoryFile(root, '.ai-governance/manifest.json', MEMORY_LIMIT);
      effectiveManifest = JSON.parse(decodeMemoryText(bytes, '.ai-governance/manifest.json'));
    } catch {
      return [];
    }
  }
  const seeds = Array.isArray(effectiveManifest?.seeds) ? effectiveManifest.seeds : [];
  const presentFiles = Array.isArray(scan?.files)
    ? new Set(scan.files.filter((file) => file?.type === 'file').map((file) => file.relative))
    : null;
  const pages = new Set();
  for (const entry of seeds) {
    if (!entry || entry.kind !== 'project-memory' || typeof entry.path !== 'string') continue;
    if (!MEMORY_PAGE_PATTERN.test(entry.path) && !LEGACY_MEMORY_PAGE_PATTERN.test(entry.path)) continue;
    if (!safeMemoryPath(entry.path)) continue;
    if (presentFiles) {
      if (!presentFiles.has(entry.path)) continue;
    } else if (!lstatSafe(path.join(root, entry.path))?.isFile()) {
      continue;
    }
    pages.add(entry.path);
  }
  return [...pages].sort();
}

export function memorySchema(config) {
  const zh = config.artifactLanguage === 'zh-CN';
  const sections = MEMORY_SECTIONS.map((section) => '- ' + section).join('\n');
  return zh
    ? `# 项目记忆契约

INDEX.json 是唯一所有权和双向查找索引。schemaVersion 为 1；modules、pages、apis、requestContracts、methods、dataSources、callSites、sources、tests、gaps 均为数组。结构事实为 stated；业务摘要由 Agent 编写，必须提供 verifiedFrom 仓库证据，保持 unverified。

每个 module 包含 id、memoryPage、owns 精确路径、codeGlobs、summary。apis 仅记录本仓真实存在的后端路由；前端请求契约记录在 requestContracts（含 method、path、pathKind、queryKeys、backendStatus），严禁从前端调用虚构后端接口。pages、callSites、requestContracts 与 apis 必须保持双向一致。sources 包含 path 与 sha256；摘要不会自动提升为已验证。机器 digest 不落 docs 树。

模块页使用业务可读目录（\`docs/memory/<module>/README.md\`），必须包含以下章节：

${sections}

在具体接口或方法所在页面用 fenced \`memory-check\` 块登记端点与方法，漂移由检查器报告。行为修改必须更新所属模块页与 INDEX.json。测试、格式和无行为修改无需记忆变动。语法不支持、未知动态请求与存在歧义的引用按 \`unknown\` / \`ambiguous\` / \`unsupported\` 记入 gaps。不要把整份 INDEX.json 全量读入上下文，先用 \`aicg route . --text "<task>" --paths <path1,path2>\` 按需检索，再只打开命中的模块页。索引缺失或受损时，用 \`aicg sync . --refresh-memory --dry-run\` 预览并用精确 \`--approve <planHash>\` 安全恢复。
`
    : `# Project memory contract

INDEX.json is the sole ownership and reciprocal lookup map. schemaVersion is 1; modules, pages, apis, requestContracts, methods, dataSources, callSites, sources, tests and gaps are bounded arrays. Structural facts are stated; Agent-authored business summaries require verifiedFrom repository evidence and remain unverified.

Each module has id, memoryPage, exact owns paths, codeGlobs and summary. apis records only real backend routes present in the repository; frontend request contracts live in requestContracts (method, path, pathKind, queryKeys, backendStatus) and never fabricate backend implementations. pages, callSites, requestContracts and apis must stay reciprocal. Sources bind path and sha256; summaries never auto-promote. Machine digests never enter the docs tree.

Module pages use a business-readable directory (\`docs/memory/<module>/README.md\`) and must contain:

${sections}

Register endpoints and methods in a fenced \`memory-check\` block on the owning page; the checker reports drift. Behavior changes update the owning module page and INDEX.json. Test-only, formatting-only and non-behavior changes need no memory churn. Unsupported syntax, unknown dynamic requests and ambiguous references are recorded in gaps (\`unknown\` / \`ambiguous\` / \`unsupported\`). Do not load full INDEX.json into context; query on demand via \`aicg route . --text "<task>" --paths <path1,path2>\` and read only matched module pages. Generate or safely recover the index via \`aicg sync . --refresh-memory --dry-run\` and exact \`--approve <planHash>\`.
`;
}

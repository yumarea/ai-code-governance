import { declaredGovernanceDirectories } from '../../catalogs/index.mjs';

// Directories that hold governance state rather than product source. Client-declared roots
// come from the agent registry so a new client is covered automatically; the local state
// roots stay explicit because no agent registry entry declares them. Compiled once because
// this predicate runs for every scanned file.
const GOVERNANCE_STATE_DIRECTORIES = ['.ai-governance', '.codex'];
const GOVERNANCE_DIRECTORY = new RegExp(`^(?:${[...new Set([
  ...GOVERNANCE_STATE_DIRECTORIES,
  ...declaredGovernanceDirectories().map((directory) => directory.split('/')[0]),
])].map((directory) => directory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})/`);

// Conservative production scope shared by work-unit and Memory gates. Unknown
// formats remain in scope; only explicit repository-local documentation,
// generated roots and test/fixture paths are excluded.
export function isGovernanceArchivePath(relative) {
  return typeof relative === 'string' && /^governance\/changes(?:\/|$)/i.test(relative.replaceAll('\\', '/'));
}

const NON_PRODUCTION_MANIFESTS = new Set([
  'aicg.config.json',
  'package.json',
  'pnpm-workspace.yaml',
  'pyproject.toml',
  'requirements.txt',
  'pipfile',
  'cargo.toml',
  'go.mod',
  'go.work',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'composer.json',
  'cmakelists.txt',
  'global.json',
  'nuget.config',
]);

export function isProductionScopePath(relative) {
  if (typeof relative !== 'string') return false;
  const normalized = relative.replaceAll('\\', '/');
  const base = normalized.split('/').pop().toLowerCase();
  return !NON_PRODUCTION_MANIFESTS.has(base)
    && !/\.(?:csproj|fsproj|vbproj|slnx?)$/i.test(base)
    && !/^(?:docs?|dist|build|coverage|reports|reviews|local)(?:\/|$)/i.test(normalized)
    && !/(?:^|\/)(?:\.local|tests?|__tests__|fixtures?|__fixtures__|node_modules|__pycache__|\.venv|venv|bin|obj|cmakefiles)(?:\/|$)/i.test(normalized)
    && !GOVERNANCE_DIRECTORY.test(normalized)
    && !isGovernanceArchivePath(normalized)
    && !/\.(?:md|mdx|txt|rst|adoc)$/i.test(normalized)
    && !/(?:^|\/)(?:readme|changelog|contributing|license)(?:[.-]|$)/i.test(normalized)
    && !/(?:\.(?:test|spec)\.|(?:^|\/)test_[^/]+|_test\.[^/]+$)/i.test(normalized)
    && !/^(?:\.gitignore|\.gitattributes|\.gitmodules|\.aicgignore)$/.test(normalized);
}

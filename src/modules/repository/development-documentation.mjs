import { businessMemoryEnabled } from '../memory/index.mjs';
import { retainedHumanDocument } from '../skills/index.mjs';
import path from 'node:path';
import { GENERATED_MARKER } from '../../constants.mjs';
import { usageError } from '../../kernel/index.mjs';
import { normalizeRelative, sha256, stableJson } from '../../shared/index.mjs';
import { readText } from '../../adapters/filesystem/index.mjs';
import { isGovernanceArchivePath } from './production-scope.mjs';

const MANIFEST_NAMES = new Set([
  'package.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle',
  'settings.gradle.kts', 'pyproject.toml', 'go.mod', 'go.work', 'composer.json',
  'Cargo.toml',
]);
const CODE_EXTENSIONS = new Set([
  '.c', '.cc', '.cpp', '.cs', '.cjs', '.cts', '.dart', '.go', '.h', '.hpp', '.java',
  '.js', '.jsx', '.kt', '.kts', '.mjs', '.mts', '.php', '.py', '.rb', '.rs', '.svelte',
  '.swift', '.ts', '.tsx', '.vue',
]);
const TEST_PATH = /(^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[^/]+$/i;
const ENTRY_PATH = /(^|\/)(?:main|index|app|server|application|bootstrap)\.[^/]+$/i;

function isManifest(relative) {
  const basename = path.posix.basename(relative);
  return MANIFEST_NAMES.has(basename) || /\.csproj$/i.test(basename);
}

function within(relative, unitPath) {
  return unitPath === '.' || relative === unitPath || relative.startsWith(`${unitPath}/`);
}

function unitId(unitPath) {
  return unitPath === '.' ? 'root' : `${unitPath.replaceAll('/', '-').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase()}-${sha256(unitPath).slice(0, 8)}`;
}

function docPath(unitPath, id) {
  return unitPath === '.' ? 'docs/development/README.md' : `docs/development/units/${id}.md`;
}

function readmePath(unitPath) {
  return unitPath === '.' ? 'README.md' : `${unitPath}/README.md`;
}

function deepestOwner(relative, roots) {
  return roots.filter((root) => within(relative, root)).sort((left, right) => right.length - left.length)[0] ?? '.';
}

/**
 * A repository with neither code nor a build manifest has no development unit worth
 * documenting. Repository-family orchestrator parents and documentation-only
 * repositories fall here: generating development documents for them produces
 * placeholder pages that describe the absence of the code they are meant to explain.
 */
export function hasDocumentableDevelopmentUnit(scan) {
  return scan.files.some((file) => file.type === 'file' && !isGovernanceArchivePath(file.relative) && file.contentScannable !== false
    && (CODE_EXTENSIONS.has(path.posix.extname(file.relative).toLowerCase()) || isManifest(file.relative)));
}

const MAVEN_AGGREGATOR = /<packaging>\s*pom\s*<\/packaging>/i;
const MAVEN_MODULES = /<modules>([\s\S]*?)<\/modules>/i;
const MAVEN_MODULE = /<module>\s*([^<]+?)\s*<\/module>/gi;

/**
 * A Maven aggregator declares its own modules in one pom. Those modules are build units
 * of a single project, not independent governance units: giving each one its own entry
 * file, development rule, and development Skill emits several files that all say the same
 * thing. The aggregator becomes one unit and its declared modules become the child
 * inventory inside that unit's document, so the file list shrinks without losing which
 * module holds which source files.
 */
function mavenAggregatorChildren(file) {
  if (!file.absolute || path.posix.basename(file.relative) !== 'pom.xml') return null;
  let content;
  try { content = readText(file.absolute); }
  catch { return null; }
  if (!MAVEN_AGGREGATOR.test(content)) return null;
  const block = content.match(MAVEN_MODULES);
  if (!block) return null;
  const declared = [...block[1].matchAll(MAVEN_MODULE)].map((match) => match[1].trim()).filter(Boolean);
  if (declared.length === 0) return null;
  const base = normalizeRelative(path.posix.dirname(file.relative) || '.');
  return declared.map((entry) => normalizeRelative(path.posix.join(base === '.' ? '' : base, entry)));
}

export function discoverDevelopmentUnits(scan) {
  const activeFiles = scan.files.filter(file => !isGovernanceArchivePath(file.relative));
  const manifestFiles = activeFiles.filter((file) => file.type === 'file' && isManifest(file.relative));
  const manifests = manifestFiles.map((file) => normalizeRelative(file.relative));
  const codeFiles = activeFiles.filter((file) => file.type === 'file' && file.contentScannable !== false && CODE_EXTENSIONS.has(path.posix.extname(file.relative).toLowerCase())).map((file) => normalizeRelative(file.relative));
  const roots = new Set(manifests.map((relative) => path.posix.dirname(relative) || '.'));
  if (codeFiles.length && (!roots.size || codeFiles.some((relative) => deepestOwner(relative, [...roots]) === '.'))) roots.add('.');
  if (!roots.size) roots.add('.');
  if (roots.size > 128) throw usageError('More than 128 development units were detected. Define narrower repository boundaries before generating development documentation.');

  const childrenByContainer = new Map();
  const absorbed = new Set();
  for (const file of manifestFiles) {
    const declared = mavenAggregatorChildren(file);
    if (!declared) continue;
    const container = normalizeRelative(path.posix.dirname(file.relative) || '.');
    const children = declared.filter((child) => roots.has(child) && child !== container);
    if (children.length === 0) continue;
    childrenByContainer.set(container, [...new Set([...(childrenByContainer.get(container) ?? []), ...children])].sort((left, right) => left.localeCompare(right)));
    for (const child of children) absorbed.add(child);
  }

  const orderedRoots = [...roots].filter((root) => !absorbed.has(root)).sort((left, right) => left.localeCompare(right));
  return orderedRoots.map((root) => {
    const ownedCode = codeFiles.filter((relative) => deepestOwner(relative, orderedRoots) === root);
    const ownedManifests = manifests.filter((relative) => path.posix.dirname(relative) === root);
    const stackIds = scan.stacks
      .filter((stack) => (stack.manifestPaths ?? stack.paths ?? []).some((relative) => deepestOwner(relative, orderedRoots) === root))
      .map((stack) => stack.id);
    const commands = scan.commands.filter((command) => (command.verification?.cwd ?? command.cwd ?? '.') === root).map((command) => ({
      id: command.verification?.id ?? command.id ?? command.name,
      command: command.command ?? command.verification?.argv?.join(' ') ?? null,
      trust: command.verification?.trust?.level ?? 'declared',
    }));
    const productionCode = ownedCode.filter((relative) => !TEST_PATH.test(relative));
    return {
      id: unitId(root),
      path: root,
      documentation: docPath(root, unitId(root)),
      readme: readmePath(root),
      manifests: ownedManifests,
      stacks: stackIds.length || scan.projectMode === 'monorepo' || orderedRoots.length > 1
        ? stackIds
        : scan.stacks.map((stack) => stack.id),
      sourceFileCount: ownedCode.length,
      // Test files are listed once, under test evidence. Repeating them in source evidence
      // made every unit document look twice as large as the code it describes.
      sourceFiles: productionCode.slice(0, 80),
      sourceInventoryTruncated: productionCode.length > 80,
      entrypointCandidates: productionCode.filter((relative) => ENTRY_PATH.test(relative)).slice(0, 24),
      testFiles: ownedCode.filter((relative) => TEST_PATH.test(relative)).slice(0, 40),
      commands,
      children: (childrenByContainer.get(root) ?? []).map((childPath) => {
        const childCode = codeFiles.filter((relative) => within(relative, childPath));
        const childProduction = childCode.filter((relative) => !TEST_PATH.test(relative));
        return {
          path: childPath,
          manifests: manifests.filter((relative) => path.posix.dirname(relative) === childPath),
          sourceFileCount: childCode.length,
          sourceFiles: childProduction.slice(0, 40),
          entrypointCandidates: childProduction.filter((relative) => ENTRY_PATH.test(relative)).slice(0, 12),
          testFiles: childCode.filter((relative) => TEST_PATH.test(relative)).slice(0, 20),
        };
      }),
    };
  });
}

function bullets(values, empty) {
  return values.length ? values.map((value) => `- \`${value}\``).join('\n') : `- ${empty}`;
}

function commandBullets(commands, empty) {
  return commands.length ? commands.map((command) => `- \`${command.command ?? command.id}\` — trust: \`${command.trust}\``).join('\n') : `- ${empty}`;
}

/**
 * Aggregator modules are inventoried inside the owning unit document instead of each
 * receiving a full generated set. The information an agent needs to locate a module's
 * source survives; the duplicate entrypoints do not.
 */
function childInventory(unit, zh) {
  if (!unit.children?.length) return '';
  const separator = zh ? '、' : ', ';
  const header = zh ? '## 子模块清单' : '## Module inventory';
  const note = zh
    ? '下列模块属于同一个聚合构建，因此共享本单元的开发文档、规则和入口，不再各自生成重复文件。改动某个模块前，先在这里定位它的源码。'
    : "These modules belong to one aggregator build, so they share this unit's document, rule, and entrypoint instead of each emitting a duplicate set. Locate a module's source here before changing it.";
  const labels = zh
    ? { manifests: '构建清单', sources: '源文件数量', entries: '入口点候选', tests: '测试文件' }
    : { manifests: 'Build manifests', sources: 'Source files', entries: 'Entrypoint candidates', tests: 'Test files' };
  const list = (values, empty) => (values.length ? values.map((value) => `\`${value}\``).join(separator) : empty);
  const blocks = unit.children.map((child) => `### \`${child.path}\`

- ${labels.manifests}: ${list(child.manifests, zh ? '未检测到' : 'not detected')}
- ${labels.sources}: ${child.sourceFileCount}
- ${labels.entries}: ${list(child.entrypointCandidates, zh ? '未通过文件名确认' : 'not confirmed by filename')}
- ${labels.tests}: ${list(child.testFiles, zh ? '未通过路径识别' : 'not recognized by path')}`).join('\n\n');
  return `\n${header}\n\n${note}\n\n${blocks}\n`;
}

function developmentDocument(unit, config) {
  const zh = config.artifactLanguage === 'zh-CN';
  const title = unit.path === '.' ? config.projectName : unit.path;
  if (zh) return `# ${title} 开发文档

<!-- ${GENERATED_MARKER} -->

> 状态：代码扫描生成的理解基线。路径和清单是观察事实；职责、契约与业务语义必须由 AI 阅读代码和测试后补全，并保留证据引用。

## 子工程边界

- ID：\`${unit.id}\`
- 路径：\`${unit.path}\`
- 技术栈候选：${unit.stacks.map((item) => `\`${item}\``).join('、') || '未识别'}
- 源文件数量：${unit.sourceFileCount}${unit.sourceInventoryTruncated ? '（下列清单已截断）' : ''}

## 构建清单

${bullets(unit.manifests, '未检测到构建清单。')}
${childInventory(unit, true)}
## 入口点候选

${bullets(unit.entrypointCandidates, '未通过文件名确认入口点；需要阅读框架配置和调用链。')}

## 源码证据

${bullets(unit.sourceFiles, '未检测到可扫描源码。')}

## 测试证据

${bullets(unit.testFiles, '未通过路径识别测试文件；不代表项目没有测试。')}

## 已发现验证命令

${commandBullets(unit.commands, '当前扫描未发现属于本子工程的可信命令；执行前必须从项目配置确认。')}

## 待 AI 依据代码补全

1. 职责、边界和主要调用链，并为每项结论引用源码或测试路径。
2. 对外契约、数据模型、状态变化、副作用、权限与错误语义。
3. 本地运行、构建、调试和验证步骤；禁止把未经执行的命令写成已验证事实。
4. 已存在的编码约定，以及可复用为 Skill 的稳定决策面。
5. 正确与错误实现形状；只有代码证据支持时才提供项目专属示例。

## 未验证与缺口

- 本文不会从文件名推断业务规则。
- 未阅读或未执行的行为必须标记为未验证。
- 代码、测试与负责人决策冲突时，记录证据并请求决定。
`;
  return `# ${title} development documentation

<!-- ${GENERATED_MARKER} -->

> Status: code-scan understanding baseline. Paths and manifests are observed facts. An AI must read code and tests before completing responsibilities, contracts, and business semantics, with evidence references retained.

## Reading guide

Human overview, diagrams and standards live together in \`docs/development/\`. Implementation uses the selected Skills under \`docs/ai/skills/\`; document navigation is not a substitute for those instructions.

## Development-unit boundary

- ID: \`${unit.id}\`
- Path: \`${unit.path}\`
- Candidate stacks: ${unit.stacks.map((item) => `\`${item}\``).join(', ') || 'unidentified'}
- Source files: ${unit.sourceFileCount}${unit.sourceInventoryTruncated ? ' (inventory below is truncated)' : ''}

## Build manifests

${bullets(unit.manifests, 'No build manifest was detected.')}
${childInventory(unit, false)}
## Entrypoint candidates

${bullets(unit.entrypointCandidates, 'No entrypoint was confirmed by filename; inspect framework configuration and call paths.')}

## Source evidence

${bullets(unit.sourceFiles, 'No scannable source file was detected.')}

## Test evidence

${bullets(unit.testFiles, 'No test file was recognized by path; this does not prove that tests are absent.')}

## Discovered verification commands

${commandBullets(unit.commands, 'No trusted command was attributed to this unit; confirm project configuration before execution.')}

## AI completion required from code evidence

1. Responsibilities, boundaries, and primary call paths, citing source or test paths for every conclusion.
2. Public contracts, data models, state changes, side effects, authorization, and error semantics.
3. Local run, build, debug, and verification steps; never present an unexecuted command as verified.
4. Existing coding conventions and stable decision surfaces suitable for reusable Skills.
5. Correct and incorrect implementation shapes only when project code supports the examples.

## Unverified areas and gaps

- This document never infers business rules from filenames.
- Unread or unexecuted behavior must remain explicitly unverified.
- When code, tests, and owner decisions conflict, record the evidence and request a decision.
`;
}

function readmeBlock(unit, config) {
  const relativeDoc = unit.path === '.' ? unit.documentation : path.posix.relative(unit.path, unit.documentation);
  if (config.artifactLanguage === 'zh-CN') return `## AI 开发入口

- 本子工程开发文档：[\`${relativeDoc}\`](${relativeDoc})
- 修改前先核对开发文档中的证据、未验证项和验证命令。
- 稳定的实现决策应进入项目 Skill；一次性事实留在开发文档中。
`;
  return `## AI development entrypoint

- Development documentation for this unit: [\`${relativeDoc}\`](${relativeDoc})
- Before changing code, reconcile the evidence, unverified areas, and verification commands in that document.
- Put stable implementation decisions in project Skills; keep one-off facts in the development document.
`;
}

function unitRule(unit, config) {
  const label = unit.path === '.' ? unit.id : unit.path;
  return `---
alwaysApply: false
profiles: [implementation]
---

# ${label} development rule

Use the development Skills selected for this task before changing this unit. Human-readable background is available in \`${unit.documentation}\`. Treat scanner facts as leads until the cited source and tests have been reviewed. Preserve existing code unless migration is separately approved. Give new or changed code one primary responsibility, keep related state, rules, and tests cohesive inside one owning module, and collaborate through a minimal public contract. Keep dependency wiring in a composition root and introduce a plugin only for a justified extension point with a versioned contract, lifecycle, and failure isolation. Keep changes inside the unit's public boundary,${businessMemoryEnabled(config) ? ' document contract and business behavior in the owning Memory page,' : ''} run a relevant trusted verification command, and record the actual result. Do not promote inferred conventions or unverified behavior into a project Skill.
`;
}

export function buildDevelopmentDocumentationArtifacts(config, scan, { guidanceForUnit = () => [] } = {}) {
  const units = discoverDevelopmentUnits(scan);
  const index = {
    schemaVersion: 1,
    status: scan.scanBudget?.complete ? 'scanned-baseline' : 'incomplete-scan',
    boundary: 'Scanner evidence is a baseline. Behavioral meaning requires code review and verification.',
    units: units.map(({ id, path: unitPath, documentation, readme, manifests, stacks, children }) => ({
      id, path: unitPath, documentation, readme, manifests, stacks,
      modules: (children ?? []).map((child) => child.path),
    })),
  };
  const artifacts = [{
    path: 'docs/ai/development/index.json', content: stableJson(index), ownership: 'full',
    kind: 'development-documentation-index', source: 'repository-code-scan',
  }];
  for (const unit of units) {
    artifacts.push({ path: unit.documentation, content: retainedHumanDocument(scan.root, unit.documentation, unit.path === '.' ? 'docs/ai/development/root.md' : `docs/ai/development/units/${unit.id}.md`, developmentDocument(unit, config)), ownership: 'seed', kind: 'development-documentation', source: 'repository-code-scan' });
    artifacts.push({ path: unit.readme, content: readmeBlock(unit, config), ownership: 'managed-block', kind: 'development-readme', source: 'repository-code-scan' });
    const localRoot = unit.path === '.' ? 'docs/ai' : `${unit.path}/docs/ai`;
    artifacts.push({ path: `${localRoot}/rules/development.md`, content: unitRule(unit, config), ownership: 'seed', kind: 'development-unit-rule', source: unit.documentation });
    if (unit.path !== '.') {
      const guidance = [...new Set(guidanceForUnit(unit))].sort();
      const additional = guidance.length ? `\nImplementation guidance for this unit:\n${guidance.map((relative) => `- \`${relative}\``).join('\n')}\n` : '';
      artifacts.push({ path: `${unit.path}/AGENTS.md`, content: `# ${unit.path} development\n\nUse the task-selected development Skills for implementation and root governance for role assignment. Human project context is documented in \`${unit.documentation}\`.${businessMemoryEnabled(config) ? ' Record verified business behavior in Memory only when enabled.' : ''}\n${additional}`, ownership: 'managed-block', kind: 'development-unit-entrypoint', source: unit.documentation });
    }
  }
  return { units, index, artifacts };
}

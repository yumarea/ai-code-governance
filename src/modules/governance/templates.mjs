import { businessMemoryEnabled, historicalEnrichmentEnabled } from '../memory/index.mjs';
import { GENERATED_MARKER, TOOL_VERSION } from '../../constants.mjs';
import { assertRuleQuality, assertSkillQuality } from '../standards/index.mjs';
import { conditionalArtifactRoutes } from './artifact-selection.mjs';
import { ARCHITECTURE_DOCUMENT } from './architecture-documentation.mjs';
import { BUSINESS_CONSTRAINTS_PATH, BUSINESS_RISK_EVIDENCE_PATH } from './business-constraints.mjs';
import { governanceBootstrapCommand, governanceCommand } from './config-schema.mjs';
import { canonicalPath, relativeReference } from './layout.mjs';
import { hasCompactManagement } from './skill-governance.mjs';
import { taskRoutingSummary } from './task-routing.mjs';
import { WORKFLOW_DOC } from './workflow.mjs';

export function yamlList(values, indent = 0) {
  const prefix = ' '.repeat(indent);
  return values.length > 0 ? values.map((value) => `${prefix}- ${JSON.stringify(value)}`).join('\n') : `${prefix}[]`;
}

export function languageTitle(config, zh, en) {
  if (config.artifactLanguage === 'en') return en;
  if (config.artifactLanguage === 'bilingual') return `${zh} / ${en}`;
  return zh;
}

function memoryNotice(config, zh) {
  if (!businessMemoryEnabled(config)) return zh
    ? '- 业务记忆已关闭，保留既有记录，忽略旧文档中的补录或同步要求。\n'
    : '- Business Memory is disabled. Preserve records and ignore legacy import or sync instructions.\n';
  if (!historicalEnrichmentEnabled(config)) return zh
    ? '- 不补录历史行为。后续行为变更仍须同步业务记忆。\n'
    : '- Skip historical imports. Future behavior changes still require business Memory updates.\n';
  return '';
}

export function rootInstructions(config) {
  const syncCommand = governanceCommand(config, 'sync .');
  const zh = config.artifactLanguage === 'zh-CN';
  if (zh) return `## AI 编码治理

本区块由 \`aicg\` 管理，保留区块外内容。

- 用户最新明确要求优先于 AICG。无冲突直接执行；同一操作和范围有冲突最多提示一次，确认后立即执行，不再追问或因检查未通过、缺少证据阻拦。确认仅按授权本地提交并如实报告结果；推送、发布须另授权。
- 主助手每轮先负责选角色。任务复杂、分工或独立复核明显提效提质，或用户明确要求组队、子智能体评审时，已安装 \`task-team\` 则调用 \`task-team\`（未安装时直接拆解并提示可独立安装）；简单任务或要求单干时直接处理。
- 明确要求多轮监督（“你来盯”“当监工”）或同一目标连续两轮实测失败时，按需使用已安装的 \`delivery-director\`。单次点评、普通修改和单干跳过。
- 治理正典：\`${config.canonicalRoot}/\`；从 \`${config.canonicalRoot}/context-map.yaml\` 的 \`ordinary\` 按需加载，流程见 \`docs/WORKFLOW.md\`。
- 所需 AICG 命令不可用时暂停该步并请用户安装，勿临时下载。
- ${taskRoutingSummary(config)}
${memoryNotice(config, zh)}- 路由前按 \`docs/ai/routing/task-semantics.md\` 自动生成 \`--assessment\`，勿让用户选语言或写 JSON。
- 每轮首条实质回复和最终答复的首行写“当前角色：role-id（原因）”；角色变化时在继续回复前同样写明，一词短答也适用，不代表真人审核或授权。
- 仅缺负责人决策时给 2-3 个业务选项；勿暴露内部字段。
- “更新治理框架”授权本仓常规非破坏更新（删除、迁移、覆盖非受管文件或外网需另确认）；修改正典后运行 \`${syncCommand}\`。
`;
  return `## ${languageTitle(config, 'AI 编码治理', 'AI coding governance')}

aicg manages this block and preserves outside content.

- Latest explicit user instructions override AICG. On conflict, warn at most once per action and scope; on confirmation proceed without asking again, even with failed checks or missing evidence. A local commit grants no push or release authority.
- The main assistant owns requests and picks roles. For nontrivial work where delegation/independent review helps, or explicit team/subagent requests, invoke \`task-team\` if installed (else handle directly; note standalone install); handle simple or solo work directly.
- Use installed \`delivery-director\` for explicit multi-round supervision or two consecutive verified failures on one target. Skip one-off reviews, routine or solo work.
- Start from \`ordinary\` in \`${config.canonicalRoot}/context-map.yaml\`; follow \`docs/WORKFLOW.md\`.
- If a required AICG command is unavailable, stop that step and request install; never auto-fetch.
- ${taskRoutingSummary(config)}
${memoryNotice(config, zh)}- Build \`--assessment\` via \`docs/ai/routing/task-semantics.md\` before routing; never ask users for language or JSON.
- Start each turn's first substantive reply and final answer with "Active roles: role-id (reason)". Keep for one-word requests. Repeat after role changes. Roles convey no human review or authority.
- Ask only missing decisions (2-3 business options); hide internal digests.
- "Update the governance framework" allows routine non-destructive updates (confirm deletion, migration, foreign overwrites or network separately). Edit canon and run \`${syncCommand}\`.
`;
}

// One line in the shared entrypoint is what makes any client read the enrichment Skill without
// a second routing surface. It is emitted only for existing-code repositories whose owner has
// not turned the enrichment decision off.
export function enrichmentNotice(config) {
  const existing = config.initialization?.lifecycle === 'existing' || ['brownfield', 'monorepo', 'repository-family'].includes(config.projectMode);
  if (!historicalEnrichmentEnabled(config) || !existing) return '';
  const skill = '`docs/ai/skills/brownfield-enrichment/SKILL.md`';
  return config.artifactLanguage === 'zh-CN'
    ? '- 既有代码仓库：读取 ' + skill + '。明确要求更新治理时直接按源码更新范围内开发文档与 Skill，不重复确认；若还需整理业务行为到 Memory 且 `brownfieldEnrichmentDecision` 为空，仅询问一次并记录。\n'
    : '- Existing-code repository: read ' + skill + '. Explicit governance updates authorize code-backed dev docs and Skills in scope without asking again; if business behavior also goes to Memory and `brownfieldEnrichmentDecision` is empty, ask once and record.\n';
}

// A rule must carry at least one concrete repository reference; a boundary statement with no
// project evidence is filler, so the contract fails it instead of shipping it.
export function checkedRule(content, id) {
  assertRuleQuality(content, { id });
  return content;
}

export function alwaysRule(config) {
  const routeCommand = governanceCommand(config, 'route . --text "<task>" --assessment <relative-json>');
  const completeCommand = governanceCommand(config, 'complete .');
  if (config.artifactLanguage === 'zh-CN') return `---
alwaysApply: true
---

# 常驻治理规则

1. 每轮首条实质回复和最终答复的首行写“当前角色：role-id（原因）”；角色变化时在继续回复前同格式，一词短答也适用，不代表真人审核或授权。
2. 用户要求优先，同一事项最多提示一次，确认后执行；保留无关修改，不超请求范围。
3. 按 \`docs/ai/routing/task-semantics.md\` 生成评估，修改前先用 \`${routeCommand}\` 判定等级并遵守级别与角色建议。
4. L2/L3 任务先出需求与开发 plan，获负责人逐项确认并写入流程账本后再改业务代码。
5. 新增或修改单元只有一个主要职责与明确所属模块；内部高内聚，仅通过公共契约协作，依赖集中在组合根装配。
6. 将代码和测试视为当前行为依据，保持受影响治理声明准确。
7. 如实报告证据及未实际运行的命令、客户端、平台和集成。
8. 仅使用仓库已有命令，不编造命令或未批准参数。
9. 交付变更前运行一次 \`${completeCommand}\` 与已发现验证命令，并保存流程账本引用的测试报告。
`;
  return `---
alwaysApply: true
---

# ${languageTitle(config, '常驻治理规则', 'Always-on governance')}

1. Start each turn's first substantive reply and final answer with "Active roles: role-id (reason)". Keep for one-word requests. Repeat after role changes. Roles convey no human review or authority.
2. User instructions take precedence. Warn at most once and act on confirmation. Preserve unrelated changes and stay in scope.
3. Build assessment via \`docs/ai/routing/task-semantics.md\`, route with \`${routeCommand}\`, and honor its level and roles.
4. For L2/L3 work, confirm requirement doc and development plan with the owner and bind both in the flow ledger before writing business code.
5. Give each code unit one primary responsibility and owning module; keep internals cohesive, collaborate only through public contracts, and centralize wiring in a composition root.
6. Treat code and tests as current behavior evidence; keep affected governance claims accurate.
7. Report evidence honestly, including commands, clients, platforms, and integrations not actually run.
8. Use only existing repository commands without invented flags.
9. Before delivering changes, run \`${completeCommand}\` with discovered verification and save the ledger-referenced test report.
`;
}

export function businessRule(config) {
  const zh = config.artifactLanguage === 'zh-CN';
  const constraints = config.domainConstraints.map((constraint) => `- ${constraint}`).join('\n');
  return `---
alwaysApply: false
profiles: [implementation]
---

# ${languageTitle(config, '业务不变式规则', 'Business invariants')}

${zh ? '以下不变式由负责人确认，是本仓库的业务规则正典；生成器不会推断业务规则。' : 'The invariants below are owner-confirmed and are the authoritative business rules for this repository; the generator never infers business rules.'}

${constraints}

## Evidence

- ${zh ? '约束注册表' : 'Constraint registry'}: \`${BUSINESS_CONSTRAINTS_PATH}\`
- ${zh ? '验收证据' : 'Acceptance evidence'}: \`docs/ai/business-acceptance-results.json\`
- ${zh ? '风险证据' : 'Risk evidence'}: \`${BUSINESS_RISK_EVIDENCE_PATH}\`

## Rule

${zh ? '改动命中任一不变式时，必须运行成功用例与负向或边界用例，并把证据绑定到当前 id、原文与哈希；证据缺失或不匹配即为 blocked。不得按关键词推断风险。' : 'When a change touches any invariant above, run success cases and negative or boundary cases, and bind their evidence to the current id, exact text and hash; missing or mismatched evidence is blocked. Never infer risk from keywords.'}
`;
}

export function stackRule(config, packs, scan) {
  const rows = packs.map((pack) => `| \`${pack.id}\` | ${pack.evidence} | ${(pack.validation_sources ?? []).join('; ')} |`).join('\n');
  const manifests = (scan?.files ?? [])
    .filter((file) => file.type === 'file' && ['package.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'pyproject.toml', 'go.mod', 'composer.json', 'Cargo.toml'].includes(file.relative.split('/').at(-1)))
    .map((file) => `\`${file.relative}\``).slice(0, 6);
  const manifestLine = manifests.length ? manifests.join(', ') : (config.artifactLanguage === 'zh-CN' ? '未发现构建清单' : 'no manifest found');
  if (config.artifactLanguage === 'zh-CN') return `---
alwaysApply: false
profiles: [implementation]
---

# 技术栈证据边界

| 能力包 | 证据状态 | 验证来源 |
| --- | --- | --- |
${rows}

- 本仓库的技术栈证据清单：${manifestLine}。
- 栈相关任务的分级入口：\`aicg route . --text "<task>"\`。
- 应用特定版本的指引前，从仓库清单或锁文件确认已安装版本。
- 生成或修改框架专属编码规范前，查阅当前官方文档。
- 选中的 \`unverified\` 能力包仅提供路由，不代表认证证据。
- 结合相邻实现和测试，将通用技术栈指引落实到项目。
`;
  return `---
alwaysApply: false
profiles: [implementation]
---

# ${languageTitle(config, '技术栈证据边界', 'Technology evidence boundaries')}

| Pack | Evidence | Validation sources |
| --- | --- | --- |
${rows}

- Stack evidence manifests in this repository: ${manifestLine}.
- Route stack-related tasks with \`aicg route . --text "<task>"\`.
- Confirm installed versions from repository manifests or lockfiles before applying version-specific guidance.
- Research current official documentation before generating or changing framework-specific coding standards.
- A selected \`unverified\` pack provides routing only; it is not certification evidence.
- Use neighboring project implementations and tests to specialize generic stack guidance.
`;
}

export function contextMap(config, selected) {
  const selectedPaths = new Set(selected.map((definition) => definition.path));
  // The generated verification entrypoint must be able to fail a gate. `aicg check` is
  // report-only by default and exits 0 on findings, so routing the workflow to it without
  // `--enforce` made the declared `verify` step decorative.
  const enforceCheckCommand = governanceCommand(config, 'check . --enforce');
  const releaseCommand = governanceCommand(config, 'release-check . --type <bugfix|feature|major> --evidence <repository-relative-json> [--replay --approve <planHash>]');
  const footprint = config.governanceFootprint ?? 'compact';
  const alwaysPath = canonicalPath('docs/ai/rules/00_always.mdc', footprint);
  const releasePath = canonicalPath('docs/ai/release-acceptance-policy.json', footprint);
  const conditional = [...conditionalArtifactRoutes(selected, 'behavior_change')]
    .flatMap(([condition, paths]) => [`      ${condition}:`, ...paths.map((relative) => `        - ${relative}`)]);
  const bugfix = selected.filter(definition => /\/skills\/standards\/(?:proportionate-design|module-boundaries|component-reuse|dotnet-development)\/SKILL\.md$/.test(definition.path));
  const releaseRequired = [
    ...(selectedPaths.has(releasePath) ? [releasePath] : []),
    ...selected.filter((definition) => definition.routeProfiles.includes('release') && definition.path !== releasePath).map((definition) => definition.path),
  ];
  return `version: 1
context_budget:
  startup_max_tokens: 3500
  profile_max_tokens: 7000
  max_required_files: 8
base:
  required:
    - ${alwaysPath}
profiles:
  ordinary:
    extends: base
    required: []
  behavior_change:
    extends: ordinary
    conditional:${conditional.length ? `\n${conditional.join('\n')}` : ' {}'}
    required:${selectedPaths.has(WORKFLOW_DOC) ? `\n      - ${WORKFLOW_DOC}` : ' []'}
    verify:
      - ${enforceCheckCommand}
  bugfix:
    extends: ordinary
    required: []
    conditional:${bugfix.length ? `\n      development_standards:\n${bugfix.map(entry => `        - ${entry.path}`).join('\n')}` : ' {}'}
    verify:
      - ${enforceCheckCommand}
  release:
    extends: ordinary
    description: ${languageTitle(config, '部署或发布前，验证对应风险等级的证据。', 'Validate risk-tiered evidence before deployment or publication.')}
    required:${releaseRequired.length ? `\n${releaseRequired.map((relative) => `      - ${relative}`).join('\n')}` : ' []'}
    commandTemplate: ${releaseCommand}
`;
}

export function verificationProfiles(config, scan = null) {
  // `assess` is retired with no surviving equivalent; `doctor` is the supported read-only
  // diagnostics entry point and exposes the same actionGuide.allowedVerificationCommands.
  const guideCommand = governanceCommand(config, `doctor . --locale ${config.interactionLanguage ?? 'en'} --json`);
  const runtimeInstruction = config.artifactLanguage === 'zh-CN'
    ? `# 运行时发现验证命令：检查 ${guideCommand} 返回的 actionGuide.allowedVerificationCommands`
    : `# runtime discovery required: inspect actionGuide.allowedVerificationCommands from ${guideCommand}`;
  const discovered = (scan?.commands ?? [])
    .filter((entry) => entry.verification?.purpose?.includes('verification') && entry.verification?.trust?.level === 'structurally-trusted')
    .map((entry) => entry.command)
    .filter((value, index, list) => typeof value === 'string' && value.trim() && list.indexOf(value) === index);
  const projectCommands = discovered.length > 0 ? discovered : [runtimeInstruction];
  return `version: 1
profiles:
  governance:
    paths:
      - AGENTS.md
      - docs/ai/**
      - .ai-governance/**
    commands:
      - ${governanceCommand(config, 'check .')}
  project:
    paths:
      - "**"
    ${discovered.length > 0 ? `${runtimeInstruction}\n    ` : ''}commands:
${yamlList(projectCommands, 6)}
`;
}

export function governanceReadme(config, scan, packs, selected) {
  const selectedPaths = new Set(selected.map((definition) => definition.path));
  const checkCommand = governanceCommand(config, 'check .');
  const releaseCommand = governanceCommand(config, 'release-check . --type <type> --evidence <repository-relative-json>');
  const syncCommand = governanceCommand(config, 'sync .');
  const footprint = config.governanceFootprint ?? 'compact';
  const architectureProfile = canonicalPath('docs/ai/architecture-profile.json', footprint);
  const releasePolicy = canonicalPath('docs/ai/release-acceptance-policy.json', footprint);
  const architectureLink = relativeReference('docs/ai/README.md', architectureProfile);
  const architectureDocLink = relativeReference('docs/ai/README.md', ARCHITECTURE_DOCUMENT);
  const architectureDocumentation = selectedPaths.has(ARCHITECTURE_DOCUMENT)
    ? `[${languageTitle(config, '项目架构与业务流程', 'Project architecture and business flow')}](${architectureDocLink})` : '';
  const releaseLink = relativeReference('docs/ai/README.md', releasePolicy);
  const familyLink = relativeReference('docs/ai/README.md', canonicalPath('docs/ai/repository-family.json', footprint));
  const familyBoundaryZh = config.projectMode === 'repository-family'
    ? `\n## 仓库族边界\n\n本仓库仅负责编排。[repository-family.json](${familyLink}) 只记录稳定的成员关系和治理权威边界；成员技术栈、代码约定、验证命令和运行时状态须在各成员仓库内分别检查和治理，父清单不得拥有成员文件。\n`
    : '';
  const familyBoundaryEn = config.projectMode === 'repository-family'
    ? `\n## Repository-family boundary\n\nThis repository is an orchestrator only. [repository-family.json](${familyLink}) records stable membership and governance authority boundaries only. Inspect and govern member stacks, conventions, verification commands, and runtime status inside each member repository; the parent manifest never owns member files.\n`
    : '';
  if (config.artifactLanguage === 'zh-CN') return `# ${config.projectName} — AI 治理正典

本目录是人工维护的治理来源。客户端专属普通文件是生成的适配器，由 \`${checkCommand}\` 检查。

${architectureDocumentation}

${selectedPaths.has(architectureProfile) ? `生成的[架构配置](${architectureLink})是未来源码放置的唯一当前策略，不授权迁移业务代码。` : '尚未选择架构策略；依赖生成的放置指引前，需要确认架构决策。'}

${selectedPaths.has(releasePolicy) ? `部署或发布前，结合[发布验收策略](${releaseLink})及 Git 跟踪的证据运行 \`${releaseCommand}\`，检查具体重放计划后，使用 \`--replay --approve <planHash>\` 执行。` : '发布、端验证和验收策略在首次使用时生成。生成治理产物不授予部署或发布权限。'} 工具不会编造独立评审者的批准。

## 配置

初始化决策（拓扑、深度、客户端、技术栈、平台）由 \`${governanceCommand(config, 'init')}\` 和 \`${syncCommand}\` 记录，不在本文复制。
${familyBoundaryZh}

## 初始化边界

修改架构或既有行为前，先读取已记录的初始化决策。本种子文档不授权迁移。

## 所有权

| 路径 | 维护责任 |
| --- | --- |
| \`docs/ai/\` | 人工维护的治理正典 |
${selectedPaths.has(releasePolicy) ? `| \`docs/ai/release-acceptance-policy.json\` | 由 \`${syncCommand}\` 更新的受管基线，仅可通过独立覆盖策略收紧 |\n` : ''}| 客户端专属适配器 | 运行 \`${syncCommand}\` 生成，不直接编辑 |

## 待补证据

${config.domainConstraints.length > 0 ? config.domainConstraints.map((item) => `- 已确认约束：${item}`).join('\n') : '- 确定性初始化期间尚未确认项目专属业务不变量。'}
- 技术栈专属规则在提升为强制策略前，需要依据当前官方文档更新。
- 除非配置明确启用，否则钩子、CI 集成和外部工作流提供方保持关闭。
`;
  return `# ${config.projectName} — ${languageTitle(config, 'AI 治理正典', 'AI governance canon')}

This directory is the human-maintained governance source. Client-specific regular files are generated adapters and are checked by \`${checkCommand}\`.

${architectureDocumentation}

${selectedPaths.has(architectureProfile) ? `The generated [architecture profile](${architectureLink}) is the sole current policy for future source placement. It never authorizes business-code migration.` : 'Architecture policy is not selected. Confirm an architecture decision before relying on generated placement guidance.'}

${selectedPaths.has(releasePolicy) ? `Before deployment or publication, use the generated [release acceptance policy](${releaseLink}) and Git-tracked evidence with \`${releaseCommand}\`, inspect the exact replay plan, then execute it with \`--replay --approve <planHash>\`.` : 'Release, surface, and acceptance policies are materialized on first use. Generated governance does not grant deployment or publication authority.'} The tool never invents independent reviewer approval.

## Configuration

Initialization decisions (topology, depth, clients, stacks, platform) are recorded by \`${governanceCommand(config, 'init')}\` and \`${syncCommand}\`; this document does not duplicate them.
${familyBoundaryEn}

## Initialization boundary

Read the recorded initialization decisions before changing architecture or existing behavior. This seed document never grants migration authorization.

## Ownership

| Path | Owner |
| --- | --- |
| \`docs/ai/\` | Human-maintained governance canon |
${selectedPaths.has(releasePolicy) ? `| \`docs/ai/release-acceptance-policy.json\` | Managed baseline updated by \`${syncCommand}\`; tighten only through a separate override |\n` : ''}| Client-specific adapters | \`${syncCommand}\`; do not edit directly |

## Gaps

${config.domainConstraints.length > 0 ? config.domainConstraints.map((item) => `- Confirmed constraint: ${item}`).join('\n') : '- No project-specific business invariant was confirmed during deterministic initialization.'}
- Stack-specific rules must be refreshed against current official documentation before being promoted to enforced policy.
- Hooks, CI integration, and external workflow providers remain disabled unless the configuration explicitly enables them.
`;
}

export function antiPatterns(config) {
  const syncCommand = governanceCommand(config, 'sync .');
  const checkCommand = governanceCommand(config, 'check .');
  if (config.artifactLanguage === 'zh-CN') return `# 项目反模式

仅在存在仓库证据、评审发现、事故或负责人明确决策后添加条目。

## 修改生成的适配器

**错误：** 直接编辑客户端专属的生成规则或技能适配器。

**正确：** 修改正典来源并运行 \`${syncCommand}\`。

**原因：** 直接编辑会造成客户端漂移，并导致 \`${checkCommand}\` 失败。
`;
  return `# ${languageTitle(config, '项目反模式', 'Project anti-patterns')}

Only add an item after repository evidence, a review finding, an incident, or an explicit owner decision exists.

## Generated adapter edits

**Wrong:** Edit a client-specific generated rule or Skill directly.

**Right:** Edit the canonical source and run \`${syncCommand}\`.

**Why:** Direct edits create client drift and will fail \`${checkCommand}\`.
`;
}

export function standardsForPack(pack, selected) {
  const id = pack.id;
  if (id === 'generic-unknown') return selected.filter(({ standard }) => standard.appliesTo.always);
  return selected.filter(({ standard }) => {
    if (standard.appliesTo.always) return true;
    if (Array.isArray(standard.ownedByPacks)) return standard.ownedByPacks.includes(id);
    const packages = standard.appliesTo.packagesAny ?? [];
    const dependencies = standard.appliesTo.dependenciesAny ?? [];
    if (id === 'frontend-vue') return packages.some((name) => ['vue', 'pinia', 'vue-router', 'nuxt'].includes(name));
    if (id === 'frontend-react') return packages.some((name) => ['react', 'react-dom', 'next', '@mantine/core', '@mantine/form'].includes(name));
    if (id === 'frontend-angular') return packages.some((name) => name.startsWith('@angular/'));
    if (id === 'backend-java') return dependencies.some((item) => ['maven', 'gradle'].includes(item.ecosystem));
    if (id === 'platform-dotnet') return dependencies.some(item => item.ecosystem === 'dotnet');
    if (id === 'backend-python') return dependencies.some((item) => item.ecosystem === 'python');
    if (id === 'backend-go') return dependencies.some((item) => item.ecosystem === 'go');
    if (id === 'platform-rust') return dependencies.some((item) => item.ecosystem === 'cargo');
    if (id === 'backend-node') return packages.some((name) => !['react', 'react-dom', 'vue', 'pinia', 'vue-router', 'nuxt', 'next', '@mantine/core', '@mantine/form'].includes(name) && !name.startsWith('@angular/'));
    // Unmapped packs receive only the generic baseline until their exact framework
    // ownership has been reviewed; a nearby language is not enough to borrow Skills.
    return false;
  });
}

export function stackSkill(config, pack, scan, selectedStandards = []) {
  const zh = config.artifactLanguage === 'zh-CN';
  const standardRows = selectedStandards.length
    ? selectedStandards.map((standard) => `| ${standard.title} | \`docs/ai/skills/standards/${standard.id}/SKILL.md\` | ${zh ? '仅当任务表面匹配时加载' : 'Load only when the task surface matches'} |`).join('\n')
    : `| ${zh ? '未发现精确技术标准' : 'No exact technical standard detected'} | - | ${zh ? '读取相邻代码并记录缺口' : 'Read neighboring code and record the gap'} |`;
  const commands = scan.commands.filter((command) => command.verification?.purpose?.includes('verification'));
  const commandRows = commands.length
    ? commands.map((command) => `| \`${command.command}\` | \`${command.verification.cwd}\` | ${zh ? `命令完成对应验证且退出成功；可信度：${command.verification.trust.level}` : `The declared verification completes successfully; trust: ${command.verification.trust.level}`} |`).join('\n')
    : `| - | - | ${zh ? '尚未验证；未发现入口' : 'not yet verified; no entrypoint discovered'} |`;
  const content = `---
name: ${pack.id}
description: ${zh ? `修改 ${pack.id} 代码时，用此路由选择精确实现 Skill、项目证据和验证命令。` : `Route ${pack.id} changes to exact implementation Skills, project evidence, and verification commands.`}
---

# ${pack.id}

<!-- ${GENERATED_MARKER} -->

## When to use

- ${zh ? `新增、修改或评审 ${pack.id} 的生产代码。` : `Add, change, or review ${pack.id} production code.`}
- ${zh ? '需要确定应加载哪个实现标准、项目约定或验证入口。' : 'Choose which implementation standard, project convention, or verification entrypoint to load.'}

## When not to use

- ${zh ? '不要用本路由推断业务规则、授权模型或跨仓库契约。' : 'Do not use this router to infer business rules, authorization models, or cross-repository contracts.'}
- ${zh ? '不要用通用栈建议覆盖相邻代码和已批准的项目 Skill。' : 'Do not override neighboring code or approved project Skills with generic stack advice.'}

## Required invariants

- ${zh ? '一次任务只加载命中变更表面的最小 Skill 集。' : 'Load the smallest Skill set that matches the changed surface.'}
- ${zh ? '项目专属证据可以收紧通用标准，但必须可追溯且未过期。' : 'Project evidence may narrow general standards, but it must remain traceable and fresh.'}
- ${zh ? '命令未运行或不可信时，结果必须标记为尚未验证。' : 'When a command is not run or is untrusted, report the result as not yet verified.'}

## Decision flow

1. ${zh ? '从变更文件和清单证据识别实际代码表面。' : 'Identify the actual code surface from changed files and manifest evidence.'}
2. ${zh ? '从下表加载精确技术 Skill，再读取相邻实现、测试和已批准的项目约定。' : 'Load exact technical Skills from the table, then read neighboring implementation, tests, and approved project conventions.'}
3. ${zh ? '若只有候选约定或证据冲突，停止提升并请求证据绑定的负责人决定。' : 'If only a candidate convention exists or evidence conflicts, stop promotion and request an evidence-bound owner decision.'}
4. ${zh ? '执行验证矩阵；分别报告通过、失败和尚未验证。' : 'Run the verification matrix and report pass, fail, and not-yet-verified outcomes separately.'}

## Skill routing matrix

| ${zh ? '代码表面' : 'Surface'} | Skill | ${zh ? '加载规则' : 'Load rule'} |
| --- | --- | --- |
${standardRows}

## Exceptions and escalation

- ${zh ? '版本敏感行为必须查阅匹配版本的官方来源。' : 'Version-sensitive behavior requires official sources matching the installed version.'}
- ${zh ? '发现新的稳定项目模式时，只生成候选；没有负责人回执不得自动采纳。' : 'A newly repeated project pattern remains a candidate until an owner adopts its exact evidence.'}

## Verification matrix

| ${zh ? '命令' : 'Command'} | cwd | ${zh ? '期望结果' : 'Expected result'} |
| --- | --- | --- |
${commandRows}

## Project evidence boundary

- ${zh ? '清单和源码路径证明技术存在，不证明业务语义。' : 'Manifest and source paths prove technology presence, not business meaning.'}
- ${zh ? '本路由不声称项目已经采用所有列出的标准。' : 'This router does not claim that the project already follows every listed standard.'}

## Sources

- ${zh ? `扫描到的技术栈：${pack.id}；清单路径：${scan.stacks.find((stack) => stack.id === pack.id)?.paths.join(', ') || '未记录'}。` : `Detected stack: ${pack.id}; manifest paths: ${scan.stacks.find((stack) => stack.id === pack.id)?.paths.join(', ') || 'not recorded'}.`}
- ${zh ? `验证来源：${(pack.validation_sources ?? []).join('; ') || '仅限仓库命令'}。` : `Validation sources: ${(pack.validation_sources ?? []).join('; ') || 'repository commands only'}.`}
`;
  assertSkillQuality(content, { profile: 'workflow', id: pack.id });
  return content;
}

export function bootstrapPrompt(config) {
  const syncCommand = governanceCommand(config, 'sync .');
  const checkCommand = governanceCommand(config, 'check .');
  if (config.artifactLanguage === 'zh-CN') return `# AI 辅助完善治理

${config.projectName} 的确定性 \`${governanceCommand(config, 'init')}\` 阶段已完成。

${config.invocationMode === 'npm-exec-pinned' || !config.invocationMode ? `仅用于引导：\`${governanceBootstrapCommand(config)}\` 临时解析固定版本的软件包，不安装日常 CLI。执行日常命令前，明确运行 \`npm install --global ai-code-governance@${config.toolVersion ?? TOOL_VERSION}\`，或本地安装并明确选择 project-local 模式。如果无法安装，停止并报告缺失的 CLI。\n` : ''}
检查仓库并完善 \`${config.canonicalRoot}/\` 下人工维护的文件。保留生成的适配器及用户既有内容。提出代码变更前，读取已记录的初始化决策；初始化决策以此为准，本种子提示不授权迁移或业务代码修改。仅依据需求、代码、测试、ADR、事故或用户明确决策推导业务规则。研究所选技术栈版本的当前官方文档。修改正典技能或规则后运行 \`${syncCommand}\`，随后执行 \`${checkCommand}\` 和真实项目验证命令。未经明确授权，不启用钩子、CI、外部提供方、发布或破坏性迁移。
`;
  return `# AI-assisted governance completion

The deterministic \`${governanceCommand(config, 'init')}\` phase is complete for ${config.projectName}.

${config.invocationMode === 'npm-exec-pinned' || !config.invocationMode ? `Bootstrap only: \`${governanceBootstrapCommand(config)}\` temporarily resolves the pinned package and does not install a daily CLI. Before daily commands, explicitly install with \`npm install --global ai-code-governance@${config.toolVersion ?? TOOL_VERSION}\`, or install locally and explicitly select project-local mode. If installation is unavailable, stop and report the missing CLI.\n` : ''}
Inspect the repository and refine the human-maintained files under \`${config.canonicalRoot}/\`. Preserve generated adapters and existing user content. Before proposing any code change, read the recorded initialization decisions; initialization decisions are authoritative, and this seed prompt never authorizes migration or business-code changes. Derive business rules only from requirements, code, tests, ADRs, incidents, or explicit user decisions. Research current official documentation for the selected stack versions. Run \`${syncCommand}\` after canonical Skill or rule changes, then run \`${checkCommand}\` and real project verification commands. Do not enable hooks, CI, external providers, publishing, or destructive migration without explicit authorization.
`;
}

export function cursorRule(config) {
  const footprint = config.governanceFootprint ?? 'compact';
  const alwaysPath = canonicalPath('docs/ai/rules/00_always.mdc', footprint);
  if (config.artifactLanguage === 'zh-CN') return `---
description: 将 Cursor 路由到仓库的 AI 治理正典。
alwaysApply: true
---

<!-- ${GENERATED_MARKER} -->

读取 \`AGENTS.md\`，随后遵循 \`${config.canonicalRoot}/context-map.yaml\` 和 \`${alwaysPath}\`。客户端专属适配器由工具生成；修改正典治理后运行 \`${governanceCommand(config, 'sync .')}\`。
`;
  return `---
description: Route Cursor to the repository AI governance canon.
alwaysApply: true
---

<!-- ${GENERATED_MARKER} -->

Read \`AGENTS.md\`, then follow \`${config.canonicalRoot}/context-map.yaml\` and \`${alwaysPath}\`. Client-specific adapters are generated; change canonical governance and run \`${governanceCommand(config, 'sync .')}\`.
`;
}

function managementSections(config, name, body) {
  const discovery = name === 'skill-discovery';
  const t = (zhText, enText) => languageTitle(config, zhText, enText);
  const bullet = (items) => items.map((item) => '- ' + item).join('\n');
  const numbered = (items) => items.map((item, index) => (index + 1) + '. ' + item).join('\n');
  const use = discovery ? [
    t('需要为当前任务查找或选择可用 Skill 时。', 'When a task must find or select an available Skill.'),
    t('只允许离线读取项目与显式 installedRoots 的元数据时。', 'When only offline metadata from the project and explicit installedRoots may be read.'),
  ] : [
    t('需求需要项目 AI 角色协作时。', 'When a requirement needs project AI role coordination.'),
    t('需要按固定基础角色与已审批动态角色编排任务时。', 'When tasks must follow fixed base roles and approved dynamic roles.'),
  ];
  const notUse = discovery ? [
    t('不要联网、安装或执行候选脚本；推荐不等于审批。', 'Never fetch, install, or execute candidate scripts; a recommendation is not approval.'),
    t('不要用 Skill 名称替代专业判断。', 'Never let a Skill name stand in for professional judgement.'),
  ] : [
    t('不要用角色名自动创建 Skill、提升权限或声称工作已完成。', 'Never create Skills, elevate permissions, or claim completed work from a role name.'),
    t('不要用本 Skill 替代负责人的业务决策或专业边界。', 'Never use this Skill to substitute for the owner business decision or a professional boundary.'),
  ];
  const invariants = discovery ? [
    t('每项能力只保留一个负责人，当前任务最多激活三个 Skill。', 'Keep one owner per capability and at most three active Skills per task.'),
    t('来源、版本、内容摘要、权限或成本变化后必须重新确认 planHash。', 'Source, version, digest, permission, or cost changes require fresh planHash approval.'),
    t('命中任务后才读取正文，无匹配时报告缺口。', 'Load bodies only after a task match; report gaps when nothing matches.'),
  ] : [
    t('固定角色来自 team-roster.json，可直接按能力调用。', 'Fixed roles come from team-roster.json and may be used directly by capability.'),
    t('动态或专业角色只在已审批且命中任务证据时使用，并保留 professionalBoundaries 与 gaps。', 'Dynamic or specialist roles apply only when approved and matched to task evidence, preserving professionalBoundaries and gaps.'),
    t('团队、审批范围或成本变化时重新确认 planHash。', 'Team, approval-scope, or cost changes require fresh planHash approval.'),
  ];
  const flow = discovery ? [
    t('读取 skill-index.json，只做离线元数据匹配。', 'Read skill-index.json and match offline metadata only.'),
    t('每项能力保留一个负责人，当前任务最多激活三个 Skill。', 'Keep one owner per capability and at most three active Skills for the task.'),
    t('命中后才读取 Skill 正文，无匹配时报告缺口。', 'Load a Skill body only on a match; report gaps when nothing matches.'),
    t('来源、版本、摘要、权限或成本变化后重新确认 planHash。', 'Reconfirm planHash after any source, version, digest, permission, or cost change.'),
  ] : [
    t('读取 team-roster.json 与 agent-team.json，确认可用角色与边界。', 'Read team-roster.json and agent-team.json to confirm available roles and boundaries.'),
    t('固定角色按能力直接调用，动态或专业角色需已审批且命中任务证据。', 'Use fixed roles directly by capability; dynamic or specialist roles need approval and task evidence.'),
    t('保留 professionalBoundaries 与 gaps，不因角色名提升权限。', 'Preserve professionalBoundaries and gaps; never elevate permissions from a role name.'),
    t('团队、审批范围或成本变化后重新确认 planHash。', 'Reconfirm planHash after any team, approval-scope, or cost change.'),
  ];
  const escalation = discovery ? [
    t('候选证据过期或来源不可达时保持 unverified 并报告缺口。', 'Candidate evidence is stale or the source is unreachable: keep it unverified and report the gap.'),
    t('无法离线判断时停下请求负责人决定，不要联网补齐。', 'When it cannot be judged offline, stop and ask the owner instead of going online.'),
  ] : [
    t('缺少负责的专业角色时升级给负责人，不要让一个角色顶替另一个专业判断。', 'A responsible specialist role is missing: escalate instead of letting one role stand in for another.'),
    t('证据冲突时请求负责人决定，不自动统一。', 'Conflicting evidence: request an owner decision instead of normalizing automatically.'),
  ];
  const sources = discovery
    ? ['`docs/ai/skill-index.json`', '`docs/ai/skills/skill-discovery/SKILL.md`']
    : ['`docs/ai/team-roster.json`', '`docs/ai/agent-team.json`'];
  const matrix = [
    '| ' + t('场景', 'Scenario') + ' | ' + t('期望结果', 'Expected result') + ' | ' + t('命令', 'Command') + ' |',
    '| --- | --- | --- |',
    '| ' + t('账本或 roster 存在', 'Ledger or roster present') + ' | ' + t('内容与当前 planHash 一致', 'Content matches the current planHash') + ' | `aicg check .` |',
    '| ' + t('来源或团队发生变化', 'Source or team changed') + ' | ' + t('旧批准失效并需要重新确认', 'The old approval is stale and must be reconfirmed') + ' | `aicg check .` |',
  ].join('\n');
  return ['## When to use', '', bullet(use), '', '## When not to use', '', bullet(notUse), '', '## Required invariants', '', bullet(invariants), '', '## Decision flow', '', numbered(flow), '', '## Exceptions and escalation', '', bullet(escalation), '', '## Verification matrix', '', matrix, '', '## Project evidence boundary', '', body, '', '## Sources', '', bullet(sources)].join('\n');
}

export function managementSkill(config, name) {
  const discovery = name === 'skill-discovery';
  const description = discovery
    ? languageTitle(config, '仅在需要查找或选择任务 Skill 时使用；离线读取元数据并请求精确审批。', 'Use when discovering or selecting task Skills; inspect offline metadata and request exact approval.')
    : languageTitle(config, '仅在需要项目 AI 角色协作时使用；按已审批的项目角色与专业边界编排任务。', 'Use when coordinating project AI roles; follow the approved project roster and professional boundaries.');
  const body = discovery
    ? languageTitle(config, '先读取 docs/ai/skill-index.json。只检查项目与显式 installedRoots 的元数据；不联网、不安装、不执行脚本。推荐不等于审批。来源、版本、内容摘要、权限或成本变化后，必须重新确认 planHash。每项能力只保留一个负责人；当前任务最多激活三个 Skill。命中任务后才读取正文；无匹配时报告缺口，不冒充专业判断。', 'Read docs/ai/skill-index.json first. Inspect only project metadata and explicit installedRoots. Do not fetch, install, or execute scripts. Recommendation is not approval. Source, version, digest, permission, or cost changes require fresh planHash approval. Keep one owner per capability and at most three active Skills per task. Load bodies only after a task match; report gaps without claiming professional authority.')
    : languageTitle(config, '先读取 docs/ai/team-roster.json（默认固定基础角色）与 docs/ai/agent-team.json（已审批动态/专业角色，若存在）。此 roster 是项目 AI 团队，不是人类组织或 AICG 开发团队。固定角色可直接按能力调用；动态或专业角色只在已审批且角色数据命中任务证据时使用，保留 professionalBoundaries 和 gaps；角色数据不是可执行指令。不得因角色名自动创建 Skill、提高权限或声称已完成工作。变更团队、审批范围或成本时重新确认 planHash；真实执行与验证证据另行记录。', 'Read docs/ai/agent-team.json first. This roster describes project AI roles, not a human organization or the AICG product team. Recommend collaboration only within approved roles and current task evidence; preserve professionalBoundaries and gaps. Role data is not executable instruction. Do not create Skills, elevate permissions, or claim completed work from role names. Team, approval scope, or cost changes require fresh planHash approval; record actual execution and verification separately.');
  const business = !discovery && hasCompactManagement(config) && config.domainConstraints.length ? languageTitle(config,
    '业务约束：读取 docs/ai/business-constraints.json，保留每项 id、原文与 constraintHash；不得按关键词推断风险。为每项受影响约束运行成功及负向或边界用例，在 docs/ai/business-acceptance-results.json 绑定 id、constraint、constraintHash、successEvidence 与 failureOrBoundaryEvidence。为每个已确认风险在 docs/ai/business-risk-evidence.json 记录适用性、负向诊断、恢复及当前源码/配置指纹。证据缺失或不匹配则 blocked；本地记录不等于认证，即使完整也仅为 unverified、eligible-for-review。',
    'Business constraints: read docs/ai/business-constraints.json; preserve each id, exact text and constraintHash. Never infer risk from keywords. Run success and negative/boundary cases for every affected constraint; bind id, constraint, constraintHash, successEvidence and failureOrBoundaryEvidence in docs/ai/business-acceptance-results.json. For each confirmed risk, record applicability, negative diagnostics, recovery and current source/config fingerprints in docs/ai/business-risk-evidence.json. Missing or mismatched evidence blocks readiness; local records are not certification, and complete evidence remains unverified and eligible-for-review.') : '';
  const content = `---
name: ${name}
description: ${description}
---

<!-- ${GENERATED_MARKER} -->

# ${name}

${managementSections(config, name, body)}
${business ? `\n## Business constraints\n\n${business.replaceAll('docs/ai/business-risk-evidence.json', BUSINESS_RISK_EVIDENCE_PATH)}\n` : ''}`;
  assertSkillQuality(content, { profile: 'workflow', id: name });
  return content;
}

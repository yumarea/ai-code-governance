import { businessMemoryEnabled, historicalEnrichmentEnabled } from '../memory/index.mjs';
import { governanceBootstrapCommand, governanceCommand } from './compiler.mjs';
import { architectureHandoffGuidance } from './architecture-documentation.mjs';

const RESEARCH_AREAS = Object.freeze([
  'repository-structure',
  'architecture-options',
  'development-practices',
  'testing-practices',
  'security-practices',
  'operations-practices',
  'migration-and-compatibility',
  'licensing-paid-sdk-and-external-costs',
]);

function unique(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))];
}

function selectedTechnologies(config, scan) {
  return unique([
    ...(config.stacks ?? []),
    ...(scan?.stacks ?? []).map((entry) => entry.id),
    ...(config.technologyPackages ?? []),
  ]);
}

function selectedClients(config) {
  return unique(config.clientSupport?.selectedClients ?? config.clients ?? []);
}

function isGreenfield(config) {
  return (config.initialization?.lifecycle ?? config.projectMode) === 'greenfield';
}

// These are instructions for the calling Agent, not a runtime completion receipt.
function completionGuidance(config, zh) {
  const command = governanceCommand(config);
  const greenfield = isGreenfield(config);
  const memoryEnabled = businessMemoryEnabled(config);
  const memoryRefreshHintZh = memoryEnabled
    ? `需要生成或安全恢复结构索引时，先运行 ${command} sync . --refresh-memory --dry-run 再按精确 planHash 批准应用；不要人工重写或覆盖已有业务归属、摘要和模块页。`
    : '业务 Memory 已关闭时，不生成、不刷新也不导入业务记忆索引。';
  const memoryRefreshHintEn = memoryEnabled
    ? `When structural index facts need generation or safe recovery, preview with ${command} sync . --refresh-memory --dry-run and apply with the exact planHash; never overwrite owner-curated business module ownership, summaries, or authored module pages.`
    : 'When Business Memory is disabled, do not generate, refresh, or import business memory indexes.';
  return zh ? [
    '交付目标：一次接收本任务后，连续完成当前版本、以实际代码为准的治理框架和已授权项目知识整理；交付实际文件，不只交计划、扫描结果、初始化骨架或一段让我再转交的提示词。当前代码没有实现的功能不得写成已有能力。',
    '复用页面已保存的选择和本次已有授权，不重复询问相同范围。能从源码、配置或测试查出的事实由你查；只有缺失的负责人决定或实际权限阻塞才询问，并继续完成不依赖该答案的工作。',
    '按下面的完成清单逐项落实：',
    '1. 核对当前工作树、构建清单、锁文件、调用方、关键实现和代表性测试，记录实际版本、开发单元和证据位置。历史知识只作线索；删除的路径和变化的行为须更新，不能直接恢复旧摘要。',
    '2. 根据真实代码完成开发单元说明、选定的系统/模块/业务流程、接口与数据契约、异常和降级分支、现有测试与运行方式；把源码事实、建议和未确认业务决定分开。没有代码的部分按需求或缺口说明，不能画成已经实现。',
    greenfield
      ? '2a. 没有实现时，只依据需求和已确认决策，选一条核心流程，提出待确认的拟议设计与验收标准：覆盖同一业务操作的全部拟议入口、公共规则归属、组件边界与交互状态归属、服务层拟议真实保证，以及对重复操作、旧状态、拒绝和恢复的处理与验收要求；列出公开入口与依赖方向。缺依据的内容列为待确认，禁止猜测业务规则，不虚构源码、文件、调用关系、测试、实现或验证结果，不创建业务骨架。'
      : '2a. 先选一条有证据的业务流程，沿入口、业务操作、数据读写和测试追踪；如果当前仓库找不到可追踪的业务流程，明确报告缺口，禁止猜测业务规则，不虚构源码、调用链或测试。按源码与测试证据列出同一业务操作的全部入口（页面、组件、路由、服务、任务等）和唯一公共规则归属；明确区分组件交互状态与服务层当前真实保证（不把假定保证写成现状），核实重复操作、旧状态、拒绝与恢复分支；指出允许调用的公开入口和禁止的依赖。引用实际路径，把观察到的源码事实、改进建议和未确认决定分开，分清可沿用做法、历史问题和待确认建议。保留旧代码不代表沿用旧缺陷。',
    '2b. 按变化原因划分职责，避免按行数拆分或预建空层。现状数量和示例不得自动变成硬规则。为最重要的边界写一条可执行的候选指南，包含适用范围（新代码和旧文件中的改动）、正确做法、反例、验证方法。区分自动检查、行为测试和独立评审，应查却零覆盖记为未验证。遵守已有授权和采纳流程，不改业务代码。',
    greenfield
      ? '2c. 没有源码时，再选一个跨模块核心业务标识，给出从选择/输入到状态传递、服务调用、提交与数据写入的拟议传播契约、换两个不同值切换的拟议验收用例（重点核对硬编码默认值、链路中丢失、覆盖与串值）以及待确认项；禁止猜测业务或虚构实现与测试结果。'
      : '2c. 再追一条跨模块业务标识，从页面选择/输入、状态与上下文传递、服务调用到提交与数据写入全程追踪；用两个不同值做切换验证（通过现有测试或可追踪静态链路），逐段核查硬编码默认值、链路中丢失、覆盖或串值问题，明确指出实际缺口和未验证环节，禁止猜测业务规则。',
    `3. 整理可复用的项目动作指南，写明适用任务、具体规则、例子、验证方法和完成条件；按需要补术语与任务到知识的索引，只加载任务命中的知识。实际检索时使用 ${command} route . --text "<task>" --paths <files> 按需读取命中的模块上下文与模块页，不要把整份 docs/memory/INDEX.json 全量读入上下文。${memoryRefreshHintZh}业务 Memory 严格服从已配置开关和已有授权，候选 Skill 不自动视为已采纳。`,
    `4. 编辑人工权威来源后，用 ${command} sync . --dry-run 检查创建、更新、保留和冲突，应用已授权的常规更新；核对编译正文、客户端投影、链接、具体源码引用和来源新鲜度。`,
    '5. 用项目自身问题核对知识可用性：一个功能该改哪里、哪些调用方与契约要同步、失败和空结果有何区别、会写哪些数据或访问哪些外部服务、用什么现有测试验证。每个回答都给出当前代码和知识入口，文件数量不能替代这项核对。',
    '5a. 再用一项后续变更检验指南。仅依据生成的指南，核对能否明确回答应改哪里、复用什么、组件状态与服务真实保证如何区分、重复操作/旧状态/拒绝/恢复及跨模块标识规则如何约束、哪种做法会违反边界、如何发现它。仅凭指南答不出来就补齐指南或标明缺口。',
    '6. 收尾再次核对本轮实际源码；期间发生变化的部分须增量更新相关知识。逐项列出交付位置、内容核对结果、实际执行结果与剩余缺口。必需内容仍是占位、断链、陈旧引用或没有项目行为说明时继续补齐；真实阻塞无法消除时明确报告未完成项。结构检查通过、知识整理、真实客户端加载和产品运行分别报告，不把绿色检查当成全部完成。',
  ] : [
    'Delivery goal: accept this task once and carry it through to current-code governance and authorized project knowledge. Deliver actual files, not only a plan, scan, initialized skeleton, or another prompt for me to relay. Never describe unimplemented behavior as an existing capability.',
    'Reuse saved page choices and existing authorization without asking again about the same scope. Look up repository facts yourself. Ask only for a missing owner decision or actual permission blocker, and continue work independent of that answer.',
    'Complete this checklist:',
    '1. Inspect the current working tree, manifests, lockfiles, callers, critical implementations and representative tests. Record actual versions, development units and evidence paths. Treat historical knowledge as leads; reconcile removed paths and changed behavior instead of restoring old digests.',
    '2. Complete unit guidance, selected system/module/business-flow views, API and data contracts, failure and degradation branches, existing tests and local workflow from source. Separate observed facts, recommendations and unconfirmed business decisions. Requirements or gaps must not masquerade as implemented code.',
    greenfield
      ? '2a. When no implementation exists yet, use only requirements and confirmed decisions to pick one core flow and provide a proposed design and acceptance criteria: cover all proposed entrypoints for the same business operation, shared rule ownership, component boundaries and interaction state ownership, intended service guarantees, proposed handling and acceptance checks for duplicate operations, stale state, rejection, and recovery, plus public entrypoints and dependency direction. List unsupported items as pending confirmation; never guess business rules, and never invent source files, call paths, tests, implementation, or verification results, and do not create application scaffolds.'
      : '2a. Start with one evidenced business flow and trace it through its entrypoint, business operations, data reads/writes, and tests; if no traceable business flow exists in the current repository, report the gap explicitly; never guess business rules or invent source paths, call chains, or tests. List all evidenced entrypoints for the same business operation (pages, components, routes, services, jobs) and the single shared rule owner; separate component interaction state from what the service layer actually guarantees today (never treat assumed guarantees as facts), explicitly checking duplicate operations, stale state, rejection, and recovery; state which public entrypoint callers may use and which dependencies are forbidden. Cite actual paths, separate observed facts, recommendations, and unconfirmed decisions, distinguish reusable practices from legacy issues, and keep in mind that preserving legacy code does not endorse legacy defects.',
    '2b. Split responsibilities by reason to change rather than line count or speculative empty layers. Current counts and examples must not automatically become hard rules. Write one actionable candidate boundary guide for the most important boundary covering scope (new code and changes in existing files), positive and negative examples, and verification methods. Distinguish automated checks, behavioral tests, and independent review; record zero coverage on an applicable check as unverified. Respect existing authorization and adoption workflows, and do not modify product code.',
    greenfield
      ? '2c. When no implementation exists yet, pick one core cross-module business identifier and provide a proposed end-to-end propagation contract from selection/input through state propagation, service invocation, submission, and data write, plus dual-value switch acceptance cases (checking hardcoding, mid-chain loss, overwrites, and cross-value leakage) and pending confirmations, without guessing business rules or inventing source files or test results.'
      : '2c. Trace one cross-module business identifier end-to-end from UI selection/input through state/context propagation and service invocation to submission and data write; verify the chain by switching between two distinct values (via existing tests or traceable static flow), check for hardcoded defaults, mid-chain loss, overwrites, or cross-value leakage, and state actual gaps and unverified links explicitly without guessing business rules.',
    `3. Author reusable project action guides with triggers, concrete rules, examples, verification and completion conditions. Add terminology and a task-to-knowledge index where useful; load only the matched knowledge. Use ${command} route . --text "<task>" --paths <files> for on-demand lookup and open only matched owning module pages instead of dumping all of docs/memory/INDEX.json into context. ${memoryRefreshHintEn} Honor configured Memory scope and authorization; candidate Skills are not automatically adopted.`,
    `4. After editing human authority sources, inspect creates, updates, keeps and conflicts with ${command} sync . --dry-run, then apply authorized routine updates. Check compiled bodies, client projections, links, concrete source references and freshness.`,
    '5. Check knowledge against project questions: where a feature belongs, which callers and contracts must change together, how failure differs from empty results, what data or external effects occur, and which existing test checks it. Give current source and knowledge entrypoints for each answer; file counts are not a substitute.',
    '5a. Self-check the guide against one follow-up change. Using only the generated guides, state where to edit, what to reuse, how component state vs real service guarantees, duplicate operations, stale state, rejection, recovery, and cross-module identifier rules apply, which approach would violate a boundary, and how that violation would be caught. If any part cannot be answered from the guides alone, complete the guide or record the gap.',
    '6. Recheck the actual source at close; update affected knowledge if it changed during the task. List each deliverable path, content check, actual execution result and remaining gap. Resolve required placeholders, broken links, stale references and missing behavioral guidance before stopping; report genuinely blocked items as incomplete. Keep structure, knowledge, real-client loading and product runtime separate; green checks do not mean all work is complete.',
  ];
}

function chinesePrompt({ root, config, phase, configPath, technologies, clients }) {
  const command = governanceCommand(config);
  const bootstrap = governanceBootstrapCommand(config, 'help').replace(/ help$/, ' ...');
  const setup = phase === 'applied'
    ? [
        '基础治理骨架已经应用。先读取当前配置和治理文件；不要重新运行 aicg init。',
        `先运行 ${command} check . --json --enforce 建立当前缺口基线；修改受管投影前先用 ${command} sync . --dry-run 预览。`,
      ]
    : [
        `基础配置文件是 ${configPath}。先运行 ${command} init . --config ${configPath} --dry-run 预览；核对后按 AICG 的精确 planHash 流程应用，不要让我手工转贴哈希。`,
        `若 aicg 不可用，停止并说明安装缺口；固定版本引导只用于安装或定位：${bootstrap}`,
      ];
  return [
    `请在真实仓库 ${root} 中使用 AICG 技能和脚本完善项目治理框架。`,
    '当前状态只能称为 handoff-ready；基础配置和固定模板只用于启动，不能称为“治理框架已完成”，也不能把模板内容当成项目最佳实践。',
    '从本轮开始，每次面向我的首条实质回复都在第一行写“当前角色：role-id（原因）”，列出本轮实际使用的所有角色并逐个说明原因。最终答复首行也写明实际角色和原因。角色称谓不代表真人审核。',
    '先读 AGENTS.md、docs/WORKFLOW.md、现有治理文件、源码、构建清单和测试，按项目自己的约束执行。不要修改业务代码，不要删除历史种子或用户文件。',
    ...setup,
    ...completionGuidance(config, true),
    architectureHandoffGuidance(config, true),
    '始终生成完整治理框架，不提供 Minimal/Standard/Complete 档位选择。开发说明、系统/模块/业务流程图集中在 docs/development/ 给人阅读；再将稳定开发动作拆成该目录下 skills/*.md 指导文档，编译为 docs/ai/skills/development/ 的完整 Skill。每项包含触发条件、具体规则、正确与错误示例、验证方法；不要只链接整篇开发文档或源码，不创建软链接。按真实技术栈落实角色文件、系统职责和交接，不把回复里的角色名当成交付。',
    `本次已选择或扫描到的技术线索：${technologies.length ? technologies.join('、') : '尚未可靠识别；必须从真实仓库继续识别'}。已选择的 AI 工具：${clients.length ? clients.join('、') : '未记录'}。`,
    '无论某项技术 AICG 以前是否收录过，都必须针对所有已选择和实际发现的技术重新调研；不要只在遇到未知技术时调研，也不要依赖 AICG 内置的固定内容离线拼装答案。',
    '使用当前 AI 工具可用的联网搜索能力，优先查官方文档或其他一手资料，包括官方仓库、标准和规范，并记录来源 URL、适用版本和查阅日期。',
    '结合当前项目约束形成项目专属建议，至少覆盖：最佳技术栈目录结构、架构备选及取舍、开发、测试、安全、运维和迁移规范、版本兼容与升级风险，以及许可证、付费 SDK、再分发限制和外部成本。',
    '先比较方案和项目现状，再让负责人确认会改变架构、技术选型、付费依赖或许可证义务的决定；现有项目不得因为通用最佳实践而自动改造业务代码。',
    !historicalEnrichmentEnabled(config)
      ? businessMemoryEnabled(config)
        ? '补全所选开发文档和架构流程图。历史补录已关闭，后续行为变更仍须同步业务记忆。约束与新 Skill 仍需负责人确认。'
        : '补全所选开发文档和架构流程图。业务记忆已关闭，保留原记录，忽略旧指引中的补录和同步要求。约束与新 Skill 仍需负责人确认。'
      : '用代码和测试证据补全每个开发单元的开发文档、Memory 与项目约束；domainConstraints 必须由负责人确认，无法从证据证明的内容不得写成事实。项目 Skill 先作为候选，只有负责人明确 add 才采纳。',
    '本轮完善当前版本的治理与知识，不为尚未提出的业务功能预生成需求、plan 或空用例。后续开发先按 `docs/ai/routing/task-semantics.md` 自动理解原文并生成 `--assessment`，无需用户选择语言或填写 JSON；沿用动态路由和既有 OpenSpec/原生权威，仅在明确授权的开发任务中按需用 `aicg delivery prepare` 准备缺失草稿。简单任务和缺陷快速路径保持轻量。按 `AGENTS.md` 为复杂任务组队，遵守原有审批和验证分级。',
    '如果 AI 工具没有网络能力、找不到足够的一手资料、版本不明确或资料互相冲突，把对应项标为 research-required 和 unverified，并列出缺少的证据；不得退回固定模板后假装已验证。',
    `完成治理内容后运行 ${command} check . --json --enforce。结构检查、资料调研、项目采用和真实验证分别报告，任何未实际执行的项保持 unverified。`,
    `同时用 ${command} check . --json --enforce 核对索引完整性和上下文预算，并用 ${command} route . --text "<task>" --paths <files> 验证按需索引检索。`,
    '最终报告用人话说明：改了什么、为什么适合这个项目、查了哪些一手资料、哪些决定已确认、哪些仍未验证、下一步由谁做什么。',
  ].join('\n');
}

function englishPrompt({ root, config, phase, configPath, technologies, clients }) {
  const command = governanceCommand(config);
  const bootstrap = governanceBootstrapCommand(config, 'help').replace(/ help$/, ' ...');
  const setup = phase === 'applied'
    ? [
        'The bootstrap governance skeleton is already applied. Read the current configuration and governance files; do not run aicg init again.',
        `First run ${command} check . --json --enforce to establish the current gaps. Preview managed projection updates with ${command} sync . --dry-run.`,
      ]
    : [
        `The base configuration is ${configPath}. Preview it with ${command} init . --config ${configPath} --dry-run, then apply the exact AICG planHash after review without asking me to relay the hash manually.`,
        `If aicg is unavailable, stop and report the installation gap. Pinned bootstrap is only for installation or discovery: ${bootstrap}`,
      ];
  return [
    `Use the AICG Skill and scripts to complete project-specific governance in the real repository at ${root}.`,
    'The current status is handoff-ready only. The base configuration and fixed templates are bootstrap material, not a completed governance framework or project best practice.',
    'Start each turn’s first substantive reply and final answer with each active role and its reason. Role labels convey no human review.',
    'Read AGENTS.md, docs/WORKFLOW.md, existing governance, source, manifests, and tests first. Follow repository rules. Do not change product code or delete historical seeds or user files.',
    ...setup,
    ...completionGuidance(config, false),
    architectureHandoffGuidance(config),
    'Always generate the complete governance framework; there is no depth selection. Keep human development documentation and system/module/business-flow diagrams together under docs/development/. Extract stable development actions into authored skills/*.md guides there, then compile their complete bodies into docs/ai/skills/development/. Include triggers, rules, correct and incorrect examples, and verification. Never substitute links to entire documents or source files for instructions; do not create symlinks. Define stack-appropriate role responsibilities and handoffs as project files, not only conversational role labels.',
    `Selected or detected technology clues: ${technologies.length ? technologies.join(', ') : 'not reliably identified; inspect the real repository to identify them'}. Selected AI tools: ${clients.length ? clients.join(', ') : 'not recorded'}.`,
    'Research every selected and actually detected technology whether or not AICG has seen it before. Do not research only unknown technologies, and do not assemble the result offline from AICG fixed content.',
    'Use the AI tool available web/search capability. Prefer official documentation, official repositories, standards, specifications, and other primary sources. Record source URLs, applicable versions, and access dates.',
    'Produce project-specific recommendations covering repository structure, architecture options and tradeoffs, development, testing, security, operations, migration, compatibility and upgrade risks, licensing, paid SDKs, redistribution constraints, and external costs.',
    'Compare options with the current project before recommending change. Ask the owner to confirm architecture, stack, paid dependency, and license-impact decisions. Never rewrite existing product code merely to match generic best practice.',
    !historicalEnrichmentEnabled(config)
      ? businessMemoryEnabled(config)
        ? 'Complete selected development guidance and architecture views. Historical enrichment is disabled. Future behavior changes still require business Memory updates. Constraints and new Skills require owner confirmation.'
        : 'Complete selected development guidance and architecture views. Business Memory is disabled. Preserve existing records and ignore older instructions to import or update them. Constraints and new Skills require owner confirmation.'
      : 'Complete development-unit guidance, Memory, and project constraints from code and test evidence. domainConstraints require owner confirmation. Propose project Skills as candidates until the owner explicitly chooses add.',
    'Complete governance and knowledge for the current version without generating requirements, plans or empty cases for unrequested features. For later development, automatically follow `docs/ai/routing/task-semantics.md` to interpret the original request and generate `--assessment`, without asking users to select a language or write JSON. Keep dynamic routing and the existing OpenSpec/native authority. Use `aicg delivery prepare` for missing drafts only in authorized development work. Keep simple and bounded bugfix paths light. Follow `AGENTS.md` for complex task teams and retain the existing approval and verification levels.',
    'When network access, primary sources, versions, or evidence are insufficient, mark the item research-required and unverified. Never fall back to a fixed template and present it as verified.',
    `After improving governance, run ${command} check . --json --enforce. Report structural checks, research, project adoption, and runtime verification separately; unexecuted claims remain unverified.`,
    `Also verify index integrity and context budget via ${command} check . --json --enforce, and verify on-demand index lookup via ${command} route . --text "<task>" --paths <files>.`,
    'Write the final report in plain language: what changed, why it fits this project, primary sources used, confirmed decisions, unverified gaps, and the next owner for each action.',
  ].join('\n');
}

export function buildGovernanceHandoff({ root, config = {}, scan = null, phase = 'configured', configPath = 'aicg.config.json', locale = null }) {
  if (!['configured', 'applied'].includes(phase)) throw new Error(`Unsupported governance handoff phase: ${phase}.`);
  const technologies = selectedTechnologies(config, scan);
  const clients = selectedClients(config);
  const language = locale ?? config.interactionLanguage ?? 'en';
  const values = { root, config, phase, configPath, technologies, clients };
  return {
    schemaVersion: 1,
    status: 'handoff-ready',
    frameworkStatus: 'bootstrap-only',
    phase,
    configPath,
    technologies,
    clients,
    research: {
      status: 'unverified',
      scope: 'all-selected-technologies',
      sourcePolicy: 'official-or-primary-current-version',
      onInsufficientEvidence: 'research-required',
      requiredAreas: [...RESEARCH_AREAS],
    },
    prompt: language === 'zh-CN' ? chinesePrompt(values) : englishPrompt(values),
  };
}

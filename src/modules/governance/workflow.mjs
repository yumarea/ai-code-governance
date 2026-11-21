/**
 * The project delivery workflow is one human-readable document, not a family of phase Skills.
 *
 * Task evidence selects requirement analysis, page design, technical decisions, planning,
 * development, testing and repair. The sections are capabilities rather than a fixed sequence.
 * file so an agent can read the whole path once instead of loading a Skill per phase. Runtime
 * progress lives in the machine state under `.ai-governance/state/`; the document never stores it.
 */
import { readBoundedRepositoryFile } from '../../adapters/filesystem/repository-state.mjs';
import { PACKAGE_ROOT } from '../../constants.mjs';
import { isSafeRelative, normalizeRelative, sha256 } from '../../shared/index.mjs';

export const WORKFLOW_DOC = 'docs/WORKFLOW.md';
export const WORKFLOW_KIND = 'project-workflow';

const WORKFLOW_TEMPLATE_VERSION = 4;
const LEGACY_WORKFLOW_TEMPLATES = [
  { version: 3 }, { version: 2 }, { version: 2, suffix: '-pre-semantic' }, { version: 1 },
];
const NL = String.fromCharCode(10);

function zh() {
  return [
    '# 项目交付治理工作流',
    '',
    '> 本文件是本项目唯一的交付流程文档。先运行动态路由，只加载本次需要的能力；以下章节不是必经流水线。',
    '',
    '先按 `docs/ai/routing/task-semantics.md` 自动理解原文并生成语义评估，不要求用户选语言或编写 JSON。再使用 `aicg route . --text "任务" --assessment <relative-json>` 查看条件能力。L0 无产物；L1 定向验证；L1.5 复现、根因与回归；L2 默认 BA、plan 和模块用例；页面增加产品设计；L3 或新项目增加技术设计。执行方使用 `aicg delivery prepare . --text "任务" --assessment <relative-json> --scope MODULE --yes` 创建缺失草稿，然后依据证据补全。',
    '不默认创建 worktree、提交、并发 Agent 或逐任务双评审；TDD 和评审深度按改动风险选择。已有 OpenSpec/原生规格、计划和设计只引用唯一权威。',
    '',
    '草稿补全后，用相同 text、scope 和 paths 执行 `aicg delivery assess` 只读检查占位符、重复正文、关键章节和用例引用。结构就绪不代表业务正确、测试已执行或负责人已验收。',
    '',
    '## 角色模型',
    '',
    '- 所有角色按需求内容动态组织与添加，不预先固定团队。',
    '- 基础角色：PM、BA、架构师、前端、后端、全栈、设计、测试。',
    '- 每个基础角色在 `docs/ai/agents/<角色>.md` 有一份运行手册；按角色读取其中的必需证据、升级条件与完成门禁。',
    '- 专业性强的需求（例如合同、法律、财务、安全）必须引入对应专业人员（例如律师），与 BA 一起分析需求；业务问题由专业人员给出建议。',
    '- 角色参与不构成专业结论或签署；对外受监管的最终结论仍需具备资质的真人确认。',
    '',
    '## 需要负责人选择的事项',
    '',
    '- 先查本轮指令、已确认的需求和设计、仓库现状与适用的项目约束。落实用户明确指定的内容和已采用的规则。扫描结果说明现状，建议、候选项与暂定偏好需要明确确认才能作为新决定。',
    '- 按维度拆开决定，只把尚未确定且会改变结果的部分交给负责人。例如目标平台与业务范围、界面布局与风格、前端/后端/数据库、公开契约、数据归属、部署方式或验收口径。用户指定 React 和 Node.js 时，保留这两层，只比较当前仍需确定的数据库；详细技术栈已定时直接沿用。',
    '- 每项给出两到三个真正可行且有不同取舍的选项，说明选择后会改变什么。可附推荐和依据。只有一种可行路径时说明限制与后果，避免凑选项。已确认信息或能查到的事实不再询问。',
    '- 记录本轮确切的选择或明确委托及其影响范围。负责人尚未回应时，将受影响的工作记为待选并暂停，继续有授权且独立的步骤。把相关决策放在发生依赖的步骤之前，例行可逆的实现细节沿用项目惯例。',
    '- 将本次待选的重要事项写入 `docs/changes/<SCOPE>/owner-decisions.json`，用 `aicg handoff` 或 `aicg delivery assess` 检查选项和状态。收到明确答复后运行 `aicg delivery choose` 记录选择，再准备受影响的计划。不要让负责人转抄内部摘要。',
    '',
    '## 流程',
    '',
    '按最终任务等级依次生成并确认所需文档：L2 确认需求、计划，L3 确认需求、设计、计划。每份文档确认后再进入下一步。只有用户明确跳过某项确认时才略过。L1 和 L1.5 走各自的轻量流程。',
    '',
    '### 1. 需求分析',
    '',
    '按需求内容组织或添加角色到团队，然后分两种情况：',
    '',
    '- **业务行为需求**：默认产出轻量 BA，包含目标、角色、现状/目标流程、业务规则、范围、验收标准和待确认事项；老项目只补本次增量。',
    '- **完整需求**：分析需求内容并逐项检查需求细节。',
    '',
    '把已确认的业务规则写入需求，涉及行为、范围、权限或验收的未决事项保留在 `openQuestions`，给出可比较的选项和场景。',
    '',
    '### 2. 页面设计',
    '',
    '- 没有用户界面的任务跳过页面设计。网站、手机端和桌面应用先查可复用的设计规范、Storybook、主题 token、组件和截图。已有设计系统时直接继承并引用，冲突交负责人决定。',
    '- 新项目需要页面设计但无现成规范，且存在未确定的页面方向时，默认给出三版实际可打开的首页或应用主屏预览。三稿复用同一需求、核心任务和代表性内容，并且只改变未定部分。风格已指定就按指定风格出稿，布局已选而风格未定就保持布局并比较风格。布局和风格均已指定时直接按要求制作，跳过竞争稿。按目标设备检查可读性和关键入口。',
    '- 路由需要三稿时，用交付准备命令创建的 `homepage-designs/a.html`、`b.html`、`c.html` 保存实际设计稿。用相同的任务文本、范围和路径运行 `aicg delivery assess`，再把三份预览和各方向的取舍交给负责人选择。',
    '- 收到负责人明确选定的方向后，运行 `aicg delivery select-design` 记录选稿，再运行交付准备命令进入实施计划。技术架构确认与页面方向选择各自记录。预览稿留在设计资料中。',
    '- 老项目缺少设计规范时，从实际页面和代码提取现状基线，记录证据与缺口。需要比较视觉方向时再给出多个方案。',
    '',
    '### 3. 架构师 PK 与开发 plan',
    '',
    'PM 按任务风险选择架构评审深度。L3、新项目或新增架构决定需要技术设计，覆盖模块、接口、数据、工程规范、兼容与回滚。常规 L2 沿用已有设计。',
    '架构文档与开发规范共用分析入口。老项目根据源码与现有权威设计整理系统总览图、模块架构图、核心业务流程图和证据引用；新项目先根据用户需求形成这三类图、开发规范及实施计划。Markdown/Mermaid 是默认来源，时序、数据和部署视图按需增加。',
    '新项目必须将具体方案交由客户确认，确认前只做分析与方案文档，不创建应用骨架、不安装依赖、不改产品或构建部署配置、不写实现代码。结构就绪仍是 awaiting-customer-confirmation；客户确认后通过现有 approval-evidence 与 approve 绑定当前方案继续，同版本同范围不重复询问，重大变更重新确认。批准记录为 operator-declared，不证明真人身份或交付验收。',
    '',
    '- 对照已确认的技术栈和项目现状，仅为仍开放的技术选型、接口与数据归属、部署等重大决定提供取舍。收到选择后再写入受影响的计划。',
    '- 保证需求与设计最终处于可实施状态，并产出开发 plan。',
    '- plan 明确模块与文件职责、依赖顺序、验证命令和完成条件；引用既有正式计划。plan 摘要绑定进 `planHash`；plan 变更使旧批准失效。',
    '',
    '### 4. 任务拆分与开发',
    '',
    'PM 根据开发 plan 拆分任务并按规模组织团队分配：',
    '',
    '- 颗粒度不要过细；每个团队都要完成完整功能。',
    '- 允许团队之间有依赖关系并据此安排先后开发。',
    '- 不得把一个很大的需求直接分给一个团队。',
    '- 完成后进入测试；行为变更同步所属记忆页。',
    '',
    '### 5. 测试',
    '',
    '开发前按模块维护稳定 Case ID，并引用 BA requirement/scenario。公共角色、环境、数据通过 schema-v2 `imports: [{path, sha256}]` 复用；选取用例后共享文件变化必须重选。覆盖成功、失败、边界、异常、权限和相关风险。',
    'PM 分配专业测试或真实用户进行功能测试，给出最终测试报告。',
    '',
    '- 自动化、AI 模拟真人与真实用户的结果必须分开记录。',
    '- 未执行的用例记 `NOT_RUN`，未通过的记 `FAIL`；不得把未跑过的用例写成通过。',
    '',
    '### 6. 修复',
    '',
    '- 不需要用户确认的**非业务问题**：自动安排团队修复并重测。',
    '- **业务问题**：置为等待负责人确认，确认后再修复；不得自行拍板。',
    '',
    '## 任务分级',
    '',
    '等级由 `aicg route` 依据改动、范围、风险和清晰度给出，不靠人工感觉：',
    '',
    '- `L0` 只读解释、评审、状态：不建立流程状态。',
    '- `L1` 本地低风险或非生产改动：定位、修改、定向验证。',
    '- `L2` 产品行为、业务契约或多模块：需求与 plan 获批后实施、验证。',
    '- `L3` 多面、架构、迁移、外部动作或高后果：需求、设计、plan 全部获批后集成实施与验证。',
    '',
    '## 状态与证据',
    '',
    '- 项目流程状态：`.ai-governance/state/flow-state.json`；交付循环状态：`.ai-governance/state/delivery-loop.json`。工具只写空基线，之后由执行方维护。',
    '- 分级与门禁：`.ai-governance/state/task-routing-policy.json` 与 `aicg route`。',
    '- 账本记录的是声明与证据引用，不等于执行或认证。',
    '',
    '## 完成定义',
    '',
    '- 影响本次交付的负责人决策已确认或获得明确委托，需求、设计与 plan 使用同一组决定。',
    '- 开发完成并运行任务所需的仓库验证命令，保存测试结果报告。',
    '- 行为变更同步所属记忆页；未确认的内容保持 `unverified` 或 gap。',
    '- 交付前运行一次 `aicg complete`。',
    '',
  ].join(NL);
}

function en() {
  return [
    '# Project Delivery Workflow',
    '',
    '> This is the only delivery workflow document. Route the task first and load only selected capabilities; the sections below are not a mandatory pipeline.',
    '',
    'First follow `docs/ai/routing/task-semantics.md` to interpret the original request and generate the assessment automatically; never require language selection or user-authored JSON. Use `aicg route . --text "task" --assessment <relative-json>` to inspect conditional capabilities. L0 creates no artifacts; L1 uses targeted verification; L1.5 uses reproduction, root cause and regression; L2 defaults to BA, plan and module cases; UI adds product design; L3 or greenfield adds technical design. Use `aicg delivery prepare . --text "task" --assessment <relative-json> --scope MODULE --yes` to create missing drafts, then complete them from evidence.',
    'Worktrees, commits, concurrent Agents and per-task double reviews are not defaults. Choose TDD and review depth from risk. Reference the single existing OpenSpec/native specification, plan and design authority.',
    '',
    'After completing drafts, run `aicg delivery assess` with the same text, scope and paths to inspect placeholders, duplicate bodies, key sections and case references. Structural readiness does not prove business accuracy, executed tests or owner acceptance.',
    '',
    '## Role model',
    '',
    '- Every role is organised and added from the requirement content; no team is fixed in advance.',
    '- Base roles: PM, BA, architect, frontend, backend, full-stack, design, test.',
    '- Each base role has a short runbook under `docs/ai/agents/<role>.md`; read the matching one for required evidence, escalation and the completion gate.',
    '- A specialised requirement (contracts, legal, finance, security) must add the matching specialist (for example a lawyer) to analyse the requirement with the BA; the specialist advises on business questions.',
    '- Role participation is not a professional conclusion or a signature; a regulated outward conclusion still needs a qualified human.',
    '',
    '## Decisions that need an owner choice',
    '',
    '- Start with the current request, approved requirements and designs, repository evidence and applicable project constraints. Carry forward explicit instructions and adopted rules. Discovery establishes current facts. A recommendation or tentative preference leaves a new decision open until the owner confirms it.',
    '- Split decisions into dimensions and present only the unresolved parts that can change the outcome. Examples include platform or business scope, layout or visual style, frontend/backend/data stack, public contracts, data ownership, deployment and acceptance. When the owner specifies React and Node.js, retain both and compare only the database if it still needs a decision. Reuse a complete specified stack.',
    '- Give two or three viable options with distinct trade-offs and explain what each would change. A recommendation may include its reasoning and evidence. If constraints leave a single viable path, explain the constraint and consequence. Look up retrievable facts and reuse settled choices.',
    '- Record the exact owner choice or explicit delegation and its scope. While a decision is open, pause dependent work and continue independently authorized steps. Resolve choices before the steps that depend on them and use repository conventions for routine reversible details.',
    '- Keep material choices for the current task in `docs/changes/<SCOPE>/owner-decisions.json`. Inspect options and status with `aicg handoff` or `aicg delivery assess`. After explicit owner direction, use `aicg delivery choose` to record the choice before affected planning. The executor handles internal digests.',
    '',
    '## Flow',
    '',
    'Use the final task level to select documents. L2 confirms requirements and plan in order. L3 confirms requirements, design, and plan in order. Confirm each document after generating it and before continuing. Skip a confirmation only when explicitly waived. L1 and L1.5 follow their lightweight flows.',
    '',
    '### 1. Requirement analysis',
    '',
    'Organise or add roles to the team from the requirement content, then branch:',
    '',
    '- **Business behavior**: default to a lean BA covering outcome, actors, current/target flow, rules, scope, acceptance and owner questions. Existing projects document only the change delta.',
    '- **Complete requirement**: analyse the content and check the requirement details item by item.',
    '',
    'Capture confirmed business rules in the requirement. Keep unresolved behavior, scope, authority and acceptance decisions in `openQuestions` with comparable options and scenarios.',
    '',
    '### 2. Page design',
    '',
    '- Skip page design for work without a user interface. For websites, mobile apps and desktop apps, check for reusable guidelines, Storybook, tokens, components and screenshots. Reference an existing design system and bring conflicts to the owner.',
    '- For a new project without a design system and with an open page-design decision, produce three viewable homepage or primary-screen previews by default. Use the same requirements, core tasks and representative content, and vary only the parts left open. Keep a prescribed visual style across layout options. When the layout is selected and the style is open, preserve the layout across style options. When layout and style are both specified, follow that direction and skip competing previews. Check legibility and key entry points at the target device sizes.',
    '- When the route requires three previews, replace the placeholders under `homepage-designs/` with actual design previews in `a.html`, `b.html` and `c.html`. Run `aicg delivery assess` with the same task text, scope and paths. Present all three previews and their trade-offs to the owner.',
    '- After the owner explicitly chooses a direction, record it with `aicg delivery select-design` and run delivery preparation again to start implementation planning. Record the technical architecture approval separately. Keep preview drafts with design material.',
    '- For an existing project without design specifications, extract a current baseline from the pages and code and record the evidence and gaps. Produce multiple options when the visual direction needs comparison.',
    '',
    '### 3. Architect PK and development plan',
    '',
    'The PM selects architecture review depth from task risk. L3, greenfield and new architecture decisions need technical design covering modules, interfaces, data, programming conventions, compatibility and rollback. Routine L2 work inherits existing design.',
    'Architecture documentation and development standards share analysis. Existing projects use source and authoritative designs for system overview, module architecture and core business flow diagrams with evidence references. New projects derive these views, conventions and an implementation plan from user requirements. Markdown/Mermaid is the default source; add sequence, data and deployment views only when justified.',
    'New projects present the concrete design for customer confirmation before application scaffolds, dependency installation, product/build/deployment configuration or implementation code. Structural readiness remains awaiting-customer-confirmation. Reuse existing approval-evidence and approve bindings to continue the current design; do not repeat approval for the same revision and scope, and reconfirm material changes. Records are operator-declared, not authenticated human identity or product acceptance.',
    '',
    '- Check the approved stack and current repository. Present trade-offs for the remaining material technology, interface, data ownership or deployment choices. Use the chosen direction in the affected plan.',
    '- Ensure the requirement and design are implementable, and produce the development plan.',
    '- State module/file responsibilities, dependencies, commands and completion criteria in the single authoritative plan. Bind its summary into `planHash`; a plan change invalidates prior approval.',
    '',
    '### 4. Task decomposition and development',
    '',
    'The PM decomposes the plan and organises teams by task size:',
    '',
    '- Keep granularity coarse; each team must deliver a complete capability.',
    '- Teams may depend on each other and be sequenced accordingly.',
    '- Never hand one very large requirement to a single team.',
    '- After development, move to testing; synchronise the owning memory page for behaviour changes.',
    '',
    '### 5. Testing',
    '',
    'Before implementation, maintain stable module Case IDs with BA requirement/scenario references. Reuse actors, environments and data through schema-v2 `imports: [{path, sha256}]`. Shared-context changes require fresh case selection. Cover success, failure, boundary, abnormal, permission and applicable risk cases.',
    'The PM assigns professional testers or real users to run functional testing and produces the final test report.',
    '',
    '- Record automated, AI-simulated-human and real-user results separately.',
    '- Record unrun cases as `NOT_RUN` and failures as `FAIL`; never report an unrun case as passing.',
    '',
    '### 6. Repair',
    '',
    '- **Non-business issues** that need no user confirmation: assign a team automatically, fix and retest.',
    '- **Business issues**: wait for owner confirmation before repairing; never decide unilaterally.',
    '',
    '## Task levels',
    '',
    'The level comes from `aicg route` based on mutation, scope, risk and clarity, not intuition:',
    '',
    '- `L0` read-only explanation, review or status: no flow state.',
    '- `L1` low-risk local or non-production change: locate, edit, targeted verification.',
    '- `L2` product behaviour, business contract or multi-module: implement and verify after requirement and plan approval.',
    '- `L3` multi-surface, architecture, migration, external action or high consequence: implement and verify after requirement, design and plan approval.',
    '',
    '## State and evidence',
    '',
    '- Project flow state: `.ai-governance/state/flow-state.json`; delivery loop state: `.ai-governance/state/delivery-loop.json`. The tool writes only the empty baseline; the executing side owns it afterwards.',
    '- Levels and gates: `.ai-governance/state/task-routing-policy.json` and `aicg route`.',
    '- A ledger records declarations and evidence references, not execution or certification.',
    '',
    '## Definition of done',
    '',
    '- Owner decisions affecting this delivery are confirmed or explicitly delegated. Requirements, design and implementation plans use the same decisions.',
    '- Development is complete, the repository verification commands the task needs were run, and a test report is saved.',
    '- Behaviour changes synchronised the owning memory page; unconfirmed content stays `unverified` or a gap.',
    '- Run `aicg complete` once before delivery.',
    '',
  ].join(NL);
}

export function workflowDocument(config) {
  return config?.artifactLanguage === 'zh-CN' ? zh() : en();
}

export function validateWorkflowPreservation(config) {
  const binding = config.workflowPreservation;
  if (binding === undefined) return;
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)
    || Object.keys(binding).some(key => !['contentSha256', 'approvalPath', 'approvalSha256'].includes(key))
    || !/^[a-f0-9]{64}$/.test(binding.contentSha256 ?? '')
    || !/^[a-f0-9]{64}$/.test(binding.approvalSha256 ?? '')
    || typeof binding.approvalPath !== 'string' || !isSafeRelative(binding.approvalPath)
    || normalizeRelative(binding.approvalPath) !== binding.approvalPath) {
    throw new Error('Invalid workflow preservation binding.');
  }
}

function containsTemplate(content, template) {
  const lines = content.split('\n');
  let position = 0;
  for (const line of template.split('\n')) {
    const found = lines.indexOf(line, position);
    if (found < 0) return false;
    position = found + 1;
  }
  return true;
}

function preservedWorkflow(config, root) {
  validateWorkflowPreservation(config);
  const binding = config.workflowPreservation;
  if (!root) throw new Error('Workflow preservation requires a repository root.');
  const approvalBytes = readBoundedRepositoryFile(root, binding.approvalPath, 64 * 1024).bytes;
  if (sha256(approvalBytes) !== binding.approvalSha256) throw new Error('Workflow approval digest mismatch.');
  const receipt = JSON.parse(approvalBytes.toString('utf8'));
  if (receipt.kind !== 'workflow-content-preservation' || receipt.status !== 'APPROVED'
    || receipt.source !== 'owner-message' || receipt.path !== WORKFLOW_DOC || receipt.sha256 !== binding.contentSha256) {
    throw new Error('Workflow approval does not bind the preserved content.');
  }
  const bytes = readBoundedRepositoryFile(root, WORKFLOW_DOC).bytes;
  if (sha256(bytes) !== binding.contentSha256) throw new Error('Workflow content digest mismatch.');
  const content = bytes.toString('utf8');
  const current = workflowDocument(config);
  if (containsTemplate(content, current)) return { content, status: 'current', templateVersion: WORKFLOW_TEMPLATE_VERSION };
  // Immutable baselines let approved documents remain valid after generator changes.
  const language = config.artifactLanguage === 'zh-CN' ? 'zh-CN' : 'en';
  const templateVersion = LEGACY_WORKFLOW_TEMPLATES.find(({ version, suffix = '' }) => {
    const baseline = readBoundedRepositoryFile(PACKAGE_ROOT, `assets/workflows/v${version}/${language}${suffix}.md`, 64 * 1024).bytes.toString('utf8');
    return containsTemplate(content, baseline);
  })?.version;
  if (!templateVersion) throw new Error('Workflow preservation cannot remove or reorder template rules from a supported baseline.');
  return { content, status: 'preserved-legacy', templateVersion,
    pendingTemplateLines: current.split('\n').filter(line => line && !content.split('\n').includes(line)) };
}

export function buildWorkflowArtifacts(config, root = null) {
  const preserved = config.workflowPreservation ? preservedWorkflow(config, root) : null;
  return {
    compatibility: preserved ? { status: preserved.status, templateVersion: preserved.templateVersion,
      pendingTemplateLines: preserved.pendingTemplateLines ?? [] } : { status: 'current', templateVersion: WORKFLOW_TEMPLATE_VERSION },
    artifacts: [{
      path: WORKFLOW_DOC,
      content: preserved ? preserved.content : workflowDocument(config),
      ownership: config.workflowPreservation ? 'seed' : 'full',
      kind: WORKFLOW_KIND,
      source: 'template:project-workflow',
    }],
  };
}

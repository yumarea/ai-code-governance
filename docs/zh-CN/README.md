<div align="center">

# AI Code Governance

**让不同的 AI 编码助手遵守同一套项目规则。**

<p>
  <a href="../../README.md">English</a> · <strong>简体中文</strong> · <a href="../ja/README.md">日本語</a> · <a href="../ko/README.md">한국어</a> · <a href="../fr/README.md">Français</a>
</p>

为 Codex、Claude Code、Cursor、GitHub Copilot、Google Antigravity 和 DeepSeek Harness 配置共享指令。AICG 先扫描仓库，再预览将生成的文件，并为影响较大的变更增加审批和验证。

[快速开始](#快速开始) · [任务分流](#自适应任务路由) · [复杂任务组队](#复杂任务自动组队) · [安全更新](#安全维护与显式发布)

需要 Node.js 22 或更新版本 · [Apache-2.0](../../LICENSE)

</div>

<!-- sync:quick-start -->
## 快速开始

AICG 先扫描仓库，再为你使用的 AI 编码助手配置共用的项目规则、Skill 和检查流程。

准备好 Node.js 22 或更新版本后，安装 CLI 并打开项目选择器。选好仓库和 AI 编码助手，预览治理文件，确认后再应用。应用后，把页面上的交接提示词发给编码助手，让它根据项目源码和测试补全规则。

```bash
npm install --global ai-code-governance
aicg config open
```

也可以在项目目录运行终端向导 `aicg init . --guided`，或把这句话发给编码助手：

> 用 AICG 为这个项目配置 Codex。先扫描仓库，把要改的文件列给我看，确认后再应用。

项目已接入时，用 `aicg check .` 检查当前治理，用 `aicg sync . --dry-run` 预览更新。

自动化配置见[项目接入](#项目接入)。临时使用可运行 `npx ai-code-governance`，也可以在安装前设置 `AICG_NO_AUTO_OPEN=1`，跳过安装时自动打开浏览器的尝试。

任务含义由已安装的宿主 AI 直接理解原文，中文、英文、日文、韩文、法文共用一份语义评估协议（`assets/task-semantics/host-prompt.md`，由宿主按需读取）。助手自动生成评估，并在任务路由、flow、handoff 和交付命令中传入 `--assessment`；用户无需选择请求语言或手写 JSON。缺少评估或含义不明确时禁止实施。AICG 再执行固定策略与改动路径的最低等级检查，不新增模型服务调用。模型判断不代表授权或独立审核；生成文件语言仍为 `en` / `zh-CN`。文中的任务命令示例均由宿主先完成语义评估。

### npm 会安装哪些内容？

全局安装只下载 **1 个主包**，提供 `aicg` 和 `aicg-calibrate` 两个命令。运行 `aicg --version` 可以确认安装结果。主包能独立使用，其余 10 个包按需安装。

以 Codex 为例，电脑上有 Git 时，运行下面两条命令即可安装并检查 4 个默认技能。AICG 从 GitHub 下载指定版本到 Codex 技能目录，保留手动安装的副本。

```bash
aicg companions install --clients codex
aicg companions status --clients codex
```

| 安装方式 | 包名与用途 |
| --- | --- |
| 上面的命令默认安装 4 个技能 | [task-team](https://www.npmjs.com/package/task-team) 拆分任务并安排独立复核。[delivery-director](https://www.npmjs.com/package/delivery-director) 比较多轮工作成果。[professional-testing](https://www.npmjs.com/package/professional-testing) 管理测试用例和证据。[aicg-project-memory](https://www.npmjs.com/package/aicg-project-memory) 记录已验证的项目行为，技能名为 `project-memory`。 |
| 用 `--id` 选装 3 个技能 | [skill-authoring](https://www.npmjs.com/package/skill-authoring) 编写技能。[brownfield-onboarding](https://www.npmjs.com/package/brownfield-onboarding) 梳理既有代码。[release-acceptance](https://www.npmjs.com/package/release-acceptance) 检查发布条件。 |
| 按各包说明单独安装 | [aicg-sentinel](https://www.npmjs.com/package/aicg-sentinel) 核对项目来源。[aicg-second-brain](https://www.npmjs.com/package/aicg-second-brain) 检索个人 Markdown 笔记。[investor-one-pager](https://www.npmjs.com/package/investor-one-pager) 制作一页融资介绍。 |

下面的命令会加装 3 个可选技能。只想装其中一个时，保留对应的技能名即可。直接用 npm 下载独立技能时，文件会放在 `node_modules` 里，还需按对应包的 README 放到助手能识别的技能目录。

```bash
aicg companions install --clients codex --id skill-authoring,brownfield-onboarding,release-acceptance
```

<!-- sync:why-aicg -->
## 为什么选择 AICG

| | 能力 | 带来的改变 |
| --- | --- | --- |
| ⚡ | **自适应流程** | L0/L1 保持轻量；只有影响程度需要时，L2/L3 才增加审批和证据要求。 |
| 🧭 | **小上下文路由** | Agent 只加载规范入口和当前任务所需的上下文切片，不读取整套治理资料。 |
| 🧩 | **理解项目现状** | 已有项目继承真实技术栈和规范；新项目诚实记录尚未建立的架构。 |
| 👥 | **动态专业团队** | 根据项目证据推荐技术和行业角色，再由负责人明确添加、暂缓或拒绝。 |
| 🔒 | **清晰授权边界** | 推荐不会自动安装 Skill、激活角色、执行命令、推送、发布或部署。 |
| ✅ | **可验证结果** | 机器门禁明确区分规范已声明、可访问、已强制和真正验证。 |

AICG 是仓库治理 CLI 和 Agent Skill，服务于新建与遗留项目，覆盖 React、Vue、Angular、Node.js、Java 等技术栈；macOS、Windows 和 Linux 的证据分别管理，不把能力声明当作验证结论。

### 从 Git 安装 AICG 和配套技能

```bash
git clone git@github.com:yumarea/ai-code-governance.git
cd ai-code-governance
npm run install:git -- --clients codex,antigravity
aicg companions status --clients codex,antigravity
```

需要 Node.js 22 及以上、npm、Git 和各所选仓库的读取权限。此命令安装全局 CLI 和客户端的配套技能。默认沿用仓库的 Git 连接方式，可用 `AICG_SKILL_TRANSPORT=ssh` 或 `AICG_SKILL_TRANSPORT=https` 指定。请保留克隆目录。以后在目录内运行 `npm run update:git -- --clients codex,antigravity`，即可先快进更新 AICG，再同步锁定版本的技能。单独的 clone 或 pull 只更新文件。明确执行安装命令可兼容默认限制安装脚本的 npm 版本。直接在克隆目录运行 `npm install` 时，若允许安装脚本也会自动安装配套技能。可设 `AICG_SKIP_COMPANIONS=1` 跳过这个钩子。

默认安装 `task-team`、`delivery-director`、`professional-testing` 和 `project-memory`。已选装的技能也会在对应客户端随版本更新。省略 `--clients` 时自动检测 Codex 和 Antigravity，全新环境默认安装到两端。其他技能可按需安装，例如 `aicg companions install --id skill-authoring --clients codex`。执行 `aicg companions update` 可补装失败项并同步当前 AICG 锁定的版本。状态检查离线执行。手工副本、本地改动和链接会保留，请处理冲突后重试。项目的日常检查与同步不下载技能。

<!-- sync:task-team -->
## 复杂任务自动组队

包括 [task-team](https://github.com/yumarea/task-team)、`delivery-director`、`skill-authoring`、`professional-testing`、`project-memory`、`brownfield-onboarding`、`release-acceptance` 和 `next-ai-draw-io` 在内的配套 Skill 与 AICG 保持完全独立，不再静态打包或拷贝进受管仓库。只要你将它们（或任意其他本地 Skill）安装在客户端的 Skill 目录（如 `~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills`、`~/.cursor/skills`、`~/.gemini/config/skills`）或项目目录内，AICG 运行时命令（`aicg doctor`、`aicg route`、`aicg team --guide`）就会自动动态发现并调用它们。

简单任务由主助手直接处理。任务影响等级（`L0`–`L3`）与执行拓扑（`executionMode`：`solo`、`team` 或 `auto`）相互解耦，AICG 不会仅因为任务属于 `L2` 或 `L3` 就强制拉起多代理组队。只有当分工或独立复核能明显提高效率与质量，或用户主动要求组队、独立子智能体评审时，AICG 才会路由到本地已安装的 `task-team` Skill（未安装时也能优雅降级并提示独立安装）。明确要求单人执行或包含否定组队语义时，任务保持在单主循环内执行且不降低对应等级的验收要求；「组队：<任务>」和「组队」快捷方式继续有效。

有兼容的 AICG CLI 时，可以选用 `aicg team . --config team-plan.json` 检查分工覆盖，加上 `--evidence team-receipt.json --enforce` 可校验审核记录与审核过的答案是否一致。Skill 会说明客户端在分派或审核上的限制。

需要连续盯进度时，在参与的客户端分别安装 `delivery-director`。可以说“你来盯另一个对话继续修，每轮用同一份数据做前后对比”。另一个对话或工具必须能实际接单，推荐技能不会自动派单。`task-team` 负责单轮分工和复核。只点评工作方式不会启动持续监督。

<!-- sync:how-it-works -->
## 工作方式

```text
扫描仓库 → 确认负责人选择 → 生成最小治理集合 → 按影响程度路由每个任务
```

1. **发现**——检查生命周期、子工程、清单、准确技术栈、脚本、既有 Agent 适配器、规范和工作流证据，不执行项目代码。
2. **决策**——选择支持的 Agent、治理文件语言、测试用例格式与位置、生命周期和迁移策略。
3. **生成**——在 `docs/ai` 维护单一规范源，为旧项目生成各子工程开发基线和 README 入口，并生成普通适配文件、所有权清单和用户实际选择的能力。
4. **路由**——简单问题直接回答，小改动本地验证，只有高影响任务才要求正式审批和更完整证据。

治理文件默认使用英文。明确选择 `zh-CN` 后生成中文治理说明，但 ID、路径、命令和 schema 字段继续保持英文。对话语言和治理文件语言相互独立。

<!-- sync:task-routing -->
## 自适应任务路由

| 等级 | 适用情况 | 必要流程 |
| --- | --- | --- |
| **L0** | 解释、发现、评审或状态查询 | 读取最少证据后直接回答；不运行治理子流程，不制订计划，不测试，不提取能力。 |
| **L1** | 文档、测试、治理文件、格式调整或低风险非生产代码修改 | 定位范围，澄清实质性歧义，修改，执行针对性验证，最后做一次完成检查。 |
| **L2** | 产品行为、业务规则、公共契约或跨模块交付 | 确认需求并批准一个实施计划，然后完成实现和行为验证。 |
| **L3** | 架构、迁移、多端、外部影响或高后果风险 | 批准需求、设计和计划，然后进行集成实施和验证。 |

任务等级综合考虑变更性质、范围、风险和清晰度，不根据句子长短决定流程深度。一个功能始终作为横跨 UI、API、服务、数据和测试的单一纵向工作单元；不会把接口或单个测试用例拆成多个治理任务。

<!-- sync:what-each-file-does -->
## 生成的每个文件分别做什么

`aicg init` 会在 `docs/ai/`、`.ai-governance/` 和各 Agent 适配器目录里写一组文件。每个文件都不是装饰——编码 Agent 在动手前会读它。

| 文件 | 编码 Agent 为什么要读 | 缺失会发生什么 |
| --- | --- | --- |
| `docs/ai/context-map.yaml` | 每次请求的第一读，告诉 Agent 仓库里有什么、模块关系如何、是单仓还是一组仓库。 | Agent 盲目探索，浪费上下文。 |
| `docs/ai/decision-ledger.json` | 记录每个「为什么这样配置」的决定，避免 Agent 之后推翻人工决策。 | Agent 反复问同一个问题，或改掉你已经选过的设置。 |
| `docs/ai/task-routing-policy.json` | 把一次改动映射到 L0/L1/L2/L3，决定需要几层审批。 | Agent 要么把小事当大事，要么把大事当小事。 |
| `docs/ai/architecture-profile.json` + `rules/15_architecture.mdc` + `module-graph.json` | 架构画像 + 规则提醒 + 模块依赖图，明确每个目录属于哪一层，禁止向下依赖。 | Agent 把业务逻辑写到工具目录，或让页面直接引用服务层。 |
| `docs/ai/business-constraints/` | 你的业务规则（例如「订单总额必须先和支付对账再确认」），Agent 改业务前必读。 | Agent 上线一次改动，把你声明过的不变量打破。 |
| `docs/ai/technical-standards/` | 行业标准快照（可访问性、安全编码、日志规范等），写代码前先查。 | Agent 按自己习惯写，不符合团队已经承诺的标准。 |
| `docs/ai/project-conventions/` | 从你代码里抽出来的项目约定 Skill：每个服务、HTTP 入口、数据契约、目录分组各一个 Skill。每个 Skill 都有 Usage 和正确/错误实现形态，引用真实证据路径，不引用行号。 | Agent 不知道新文件该放在哪、命名怎么起。 |
| `docs/ai/anti-patterns.md` | 「不要这样写」清单，明确记录反模式及其证据。 | Agent 重复你已经踩过的坑。 |
| `docs/ai/lifecycle.md` | 一个功能从需求到验证完成的固定流程。 | Agent 只写代码，跳过需求、计划或验证边界。 |
| `docs/ai/hooks.md`、`docs/ai/ci-integration.md`、`docs/ai/workflow-integrations.yaml` | **候选**集成。`hooks` 只有在真实客户端入口调用 `aicg check`、负向探针通过之后才标为 `enforced`。`ci-integration` 需要在真实 CI 上重放同样通过。 | 你以为写完就接好了，其实文件一直停在 `unverified`，必须真实系统重放才会升档。 |

**关于 `.ai-governance/manifest.json` 里的 SHA-256。** 每个受管文件都有一个 `sha256` 字段，标记 `aicg init` 写入时的内容指纹。`aicg check` 会重新计算磁盘上文件的哈希，对不上就报 `managed content drifted`，配 `--enforce` 退出码非 0。这个指纹不是冗余——它是门禁每次快速比对唯一能用的东西。删除现算反而更慢。

**关于「确认」提示。** 第一次跑 `aicg` 会问一次，因为预览必须人看得懂，planHash 又必须把要写的文件集合绑住。之后 `aicg sync` 默认零删除——不弹提示、不覆盖已漂移的受管文件、不删任何你没显式 prune 的东西。真正会再问一次的只有 prune，因为它不可逆。

1. **Agent 支持范围**——选择项目真正需要支持的客户端。已有文件只是证据，不代表用户已经授权。
2. **治理文件语言**——默认 `en`，显式支持 `zh-CN`；旧版 `bilingual` 配置继续可读。
3. **测试用例输出**——选择紧凑的 `aicg-json-v2`（推荐）或 Markdown 可读基线加 schema-v2 JSON，并选择仓库内放置目录。
4. **项目生命周期**——已有项目确认检测到的技术栈；新项目选择目标技术栈，但不会假装架构已经建立。
5. **旧代码策略**——选择 `keep-existing`、`new-code-standard` 或 `staged-migration`；初始化不会擅自改造产品代码。
6. **完整框架**——统一生成开发 Skills、角色职责和任务路由，不再选择治理档位；旧配置不能缩减基础能力。
7. **可选能力**——记忆、Git hooks、CI、工作流、Skills 和专家角色分别决策。
8. **治理版本**——新建单仓项目默认使用 `basic`（核心初始化、规则检查、任务路由、配套 Skill 动态发现、声明式测试账本，以及 `golden-path` 和 `held-out`）。切换为 `advanced` 后可启用已公开的进阶流程（Studio、交付会话、Inspect、Review、Telemetry、Candidate 与仓库家族），并在安装 `@aicg/advanced` 时加载实测核验、回执重放和七项现场评测；未声明 `edition` 的既有配置保持原有兼容行为。

需要重复配置时，可在任意目录打开本地可视化配置页，并在页面选择项目。页面提供最近项目、绝对路径输入和文件夹浏览；传入路径则直接打开该项目。页面与命令行共用同一份 `aicg.config.json`，提供带解释的选择项，并可上传或下载 JSON 以共享配置。交互式 npm 安装（项目内或全局）会尝试自动打开项目选择页；如果 npm 跳过安装脚本或浏览器不可用，可手动打开。服务仅监听 `127.0.0.1`。页面默认跟随系统语言，支持英语、简体中文、日语、韩语和法语。系统语言不在支持范围时，优先使用浏览器中受支持的语言，否则使用英语。生成文档的语言由项目配置单独选择。上传后先在页面校验和保存；应用治理前还需重新预览精确计划并明确确认。

```bash
aicg config open
aicg config open /absolute/path/to/project
```

如需直接拖拽项目文件夹，先运行一次 `aicg config launcher --yes` 创建桌面入口，然后把项目文件夹拖到 **AICG Configure** 图标上，即可打开该项目的可视化配置页。macOS 使用 `.app`，Windows 使用 `.cmd`，Linux 使用 `.desktop` 和 shell 脚本；双击入口则打开项目选择页。桌面目录不在默认位置时可指定 `--output /绝对路径/目录`。重复安装不会覆盖已有修改或其他同名文件。Linux 文件管理器可能要求将 `.desktop` 入口标记为可信。网页本身无法可靠取得拖入文件夹的磁盘绝对路径，因此网页内继续使用文件夹浏览器。

也可以先生成可编辑的配置文件。模板采用保守的扫描结果，初始只选择 Codex，并把需要负责人确认的决策集中保留在文件中。校验前必须检查内容；项目阶段存在歧义时，仍需明确填写生命周期决策。

```bash
aicg config init . --output aicg.config.json --yes
aicg config validate . --config aicg.config.json --json
aicg init . --config aicg.config.json --yes --dry-run
```

`config init` 只创建不存在的文件；相同内容重复执行会返回 unchanged，已有不同内容、符号链接、不安全路径和 `.git` 目录都会被拒绝。`config validate` 是只读操作，并与 `init` 使用同一份有效初始化计划。安装前设置 `AICG_NO_AUTO_OPEN=1` 可关闭自动打开浏览器的尝试。

仓库家族使用一个可精确审批的计划，同时保留每个成员仓的独立所有权：

```bash
aicg init . --family --yes --clients codex --no-assist --dry-run
aicg init . --family --yes --clients codex --no-assist --approve <planHash>
```

组合计划同时绑定编排仓和所有检测到的成员仓。成员仓先于编排仓执行；父清单永不拥有成员仓文件；任一仓写入或后置检查失败时，整个仓库家族都会回滚。

旧项目会获得 `docs/ai/development/index.json`、每个已识别子工程各自的证据基线，以及各 README 中的简短受管入口。使用 `aicg init ... --assist <已选 Agent>`，让已选 Agent 按 `brownfield-understanding` 流程逐个子工程阅读代码和测试、把现存业务写入 Memory、补全开发文档，并提交稳定项目 Skill 供批准。`aicg check --json` 的 `brownfield.gaps` 会列出未完成项；扫描基线本身不代表业务理解完成。实现型 Skill 必须提供正确、错误和例外代码形状；工作流 Skill 必须提供可执行流程。

所有 AICG 检查默认仅报告提醒，退出码为 0，并把 JSON 结果写入 `reports/aicg/`。显式传入 `--enforce` 才会在检查失败时返回非零退出码。已安装的提交前 hook 默认使用报告模式。

`aicg delivery test-case` 与独立的 `professional-testing` 配套 Skill（`schemaVersion: 2`）配合使用。它使用稳定 Case ID、共享上下文、最小 AI 执行包、证据绑定的 PASS/FAIL、幂等结果账本、自动补齐 `NOT_RUN` 和从账本生成的报告。自动化、AI 模拟真人与真实用户证据严格分开，外部声明结果与独立实测核验亦严格区分。

```bash
aicg delivery test-case init . --scope ACCOUNT --format aicg-json-v2 --output docs/ai/testing --yes
aicg delivery test-case validate . --manifest docs/ai/testing/ACCOUNT-test-cases.json
aicg delivery test-case select . --manifest docs/ai/testing/ACCOUNT-test-cases.json --cases ACCOUNT-TC-001 --output reports/testing/ACCOUNT-packet.json
aicg delivery test-case record . --manifest docs/ai/testing/ACCOUNT-test-cases.json --packet reports/testing/ACCOUNT-packet.json --results reports/testing/ACCOUNT-external-results.json
```

开发文档、架构图和业务流程图统一放在 `docs/development/`；开发规则从这些文档正文编译为可执行的 Skills，包含适用条件、约束、正确与错误示例以及验证矩阵。

### 可选文件与检查范围

初始化或同步时加 `--memory off`，可停用业务记忆生成和检查，包括工作单中的记忆要求。旧记录保留。仅将 `features.brownfieldEnrichment` 设为 `off` 只跳过历史补录。已有项目用 `aicg sync . --memory off --on-demand on --dry-run` 预览，核对后将 `--dry-run` 换成 `--approve <planHash>` 应用。

`--on-demand on` 推迟生成尚未使用的交付循环台账、反例指南和通用兜底技术栈。保留主流程、具体技术栈和已有文件。首次使用前用 `aicg sync . --activate delivery-loop --dry-run` 预览并按摘要确认，另两项使用 `anti-patterns` 和 `stack`。

`aicg check . --summary --json --enforce` 检查治理结构。若要一并核对项目测试，按任务要求补齐材料，在 `aicg delivery complete . --verify "<已发现的命令>" --summary --enforce` 中选择 doctor 发现的命令。两者均不能证明已经实机验收。异常与恢复用例见 `docs/internal/reference/job-checks.md`，成本对比用 `aicg evaluation compare . --base before.json --candidate after.json --enforce`，格式见 `docs/internal/reference/paired-measurement.md`。

<!-- sync:clients-and-footprint -->
## 客户端、正典布局与证据状态

每个选中的客户端读取同一套正典：`docs/ai/`、`.ai-governance/config.json` 和 `.ai-governance/manifest.json`。客户端文件只是生成的薄投影，绝不是可独立编辑的规则副本。`--clients all` 选择 `codex`、`claude-code`、`cursor`、`github-copilot` 和 `antigravity`；既有配置保留已经记录的客户端，不会因升级被悄悄扩大。GitHub Copilot 读取 `.github/copilot-instructions.md` 和 `.github/skills/`，两者都由正典派生；AICG 默认不启用 Copilot 自定义 Agent、Prompt、Hook、MCP 服务或 GitHub Actions。DeepSeek Harness 以 `deepseek` 可选、不进入 `--clients all`：它读取共享 `AGENTS.md`，并从 `.dsh/skills/` 发现 Skill。

在 `aicg config open .` 中可选择 **Google Antigravity**，也可以用 `aicg init . --clients antigravity --yes --dry-run` 预览只选择它的方案。已有治理的项目可以在配置页保留原有选项，再勾选 Antigravity。Antigravity 读取共享的 `AGENTS.md`，并从 `.agents/skills/` 发现项目 Skill。若 PATH 中有 `agy`，可用 `--assist antigravity` 交互启动。见 [Antigravity 项目规则](https://antigravity.google/docs/rules)和 [Agent Skills](https://antigravity.google/docs/skills)。

要在所有 Antigravity 工作区调用 AICG Skill，把完整的 AICG 检出目录放到 `~/.gemini/config/skills/ai-code-governance/`，并保留 `SKILL.md` 和它引用的配套文件。独立 IDE 也支持旧位置 `~/.gemini/antigravity/skills/`。在 Antigravity App 的新对话中输入 `/ai-code-governance` 即可调用。见 [Antigravity Skill 路径和调用方式](https://antigravity.google/docs/skills)。

`governanceFootprint` 记录布局。新项目默认 `compact`：`docs/ai/` 只保留 `README.md` 和 `context-map.yaml`，机器账本移入 `.ai-governance/state/`，策略、路由、证据与集成材料各归其主题目录。上表中的扁平路径是既有项目保留的 `preserve` 布局。普通 `sync` 不会移动、覆盖或删除任何被保留的文件。要收敛既有项目，先用 `aicg sync . --prune --dry-run` 预览，逐项查看旧路径、新路径、来源、哈希、引用与分类（`required`、`reachable`、`dormant-managed`、`historical-or-user`），再批准该精确计划。链接、漂移文件、用户修改和未知内容永远不会被自动处理，而是保留为人工清理候选。

`aicg check` 将结构状态 `declared`、`projected`、`checked` 与自报证据覆盖 `selfReportedCoverage` 分开报告。`aicg client verify` 按单个正典/投影路径记录用户提供的观察及当前内容哈希，不执行提交的命令，也不独立观察客户端运行。即使全部投影都有自报证据，仍保持 `runtimeVerified: false` (`runtime-verified=unverified`)、`realClientVerified: unverified`；旧的手写回执也不能证明实际运行。参见[客户端证据工作流](../internal/reference/client-evidence.zh-CN.md)。

<!-- sync:onboarding -->
## 项目接入

完成快速开始后，项目的存储后端就是仓库根目录下的 `aicg.config.json`，加上 `docs/ai/` 和 `.ai-governance/` 下生成的内容。安装顺序是 **Agent 优先、产物语言其次** —— 先选好要支持的 Agent，再决定产物语言；`artifactLanguage` 默认 `en`；选 `zh-CN` 只改变治理说明，不改变机器标识。常见的下一步选择：

1. **打开本地可视化配置页** — 页面读写的就是同一份 `aicg.config.json`，每项选择都有解释，并支持上传/下载 JSON 共享配置。在页面上应用预览过的计划，再把页面给出的提示词复制给 AI 助手（见[快速开始](#快速开始)）。

```bash
aicg config open
aicg config open /absolute/path/to/project
```

2. **安装桌面入口**（一次性），把项目文件夹拖上去就能打开配置：

```bash
aicg config launcher --yes
```

macOS 用 `.app`，Windows 用 `.cmd`，Linux 用 `.desktop` 加上 shell 脚本。桌面目录不在默认位置时可指定 `--output /绝对路径/目录`。入口从不覆盖自身已修改的文件。

3. **直接使用保存好的 JSON 文件。** 模板采用保守的扫描结果，把需要负责人确认的决策集中保留在文件中——这格式可以直接进版本控制：

```bash
aicg config init . --output aicg.config.json --yes
aicg config validate . --config aicg.config.json --json
aicg init . --config aicg.config.json --yes --dry-run
```

`config init` 只创建不存在的文件；相同内容重复执行会返回 `unchanged`，已有不同内容、符号链接、不安全路径和 `.git` 目录都会被拒绝。`config validate` 是只读操作，并与 `init` 使用同一份有效初始化计划。

5. **仓库家族**（根 + 一级子工程）使用一份可精确审批的计划，每个成员仓保持独立所有权：

```bash
aicg init . --family --yes --clients codex --no-assist --dry-run
aicg init . --family --yes --clients codex --no-assist --approve <planHash>
```

组合计划同时绑定编排仓和所有检测到的成员仓。成员仓先于编排仓执行；父清单永不拥有成员仓文件；任一仓写入或后置检查失败时，整个家族都会回滚。

6. **旧项目的棕地补充**——已有可运行代码的项目会获得 `docs/ai/development/index.json`、每个已识别子工程各自的证据基线，以及各 README 中的简短受管入口。使用 `aicg init ... --assist <已选 Agent>`，让已选 Agent 按 `brownfield-understanding` 流程逐个子工程阅读代码和测试、把现存业务写入 Memory、补全开发文档，并提交稳定项目 Skill 供批准。`aicg check --json` 的 `brownfield.gaps` 会列出未完成项；扫描基线本身不代表业务理解完成。

`aicg check` 默认仅报告提醒，退出码为 0，并把 JSON 结果写入 `reports/aicg/`。显式传入 `--enforce` 才会在检查失败时返回非零退出码。已安装的提交前 hook 默认使用报告模式。

离线发现最多预览五个范围受控的 Skill 候选，并根据项目生成专属角色清单。技术角色来自架构和交付需要，行业角色来自业务背景——例如合同类项目可能需要合格律师，餐饮软件可能需要餐饮运营专家。

```bash
aicg init . --yes --config decisions.json --dry-run
aicg init . --yes --config decisions.json --approve <planHash>
```

每条推荐都会展示来源状态、权限、成本以及明确的 `add`、`defer` 或 `reject` 决策。没有候选项会被预选。Agent 角色通过专业观点碰撞形成更好的结论，但角色 ID 不代表真实参与，AI 也不能替代具备资质的人类专业人员。

经批准的可选自适应方案受文件数、字节数和管理上下文预算约束。常规同步会保留历史或已编辑文件；删除内容必须经过独立、精确的计划审批。

<!-- sync:vertical-delivery -->
## 一个功能，一个交付边界

L2/L3 生产功能使用一个范围明确的文档覆盖完整交付。[工作单元 schema](../../assets/contracts/work-unit-schema.json)把范围、成功与失败用例、适用 QA 用例、公共 API/方法可测试性、引用、记忆影响和必要角色绑定到同一个审批哈希。

```bash
aicg delivery work-unit plan . --work-unit docs/ai/feature.json --json
aicg delivery complete . --task-level L2 --work-unit docs/ai/feature.json --approval-evidence docs/ai/approval.json --approve <planHash> --verify "npm run verify" --json
```

验证只在功能边界执行一次。必要用例输出结构化 `AICG_QA_RESULT` 标记；缺失、重复、未知、阻塞或失败的必要用例都会阻止完成。之后检查保存的证据时不会再次运行产品测试。需求、用例、命令、范围或输入发生变化后，原审批自动失效。

不受支持的语言或配置格式不能绕过门禁。无法静态推导覆盖率时，负责人需要提供与审批绑定的手工清单，或给出不存在公共表面的合理说明。

<!-- sync:safe-maintenance -->
## 安全维护与显式发布

常规同步坚持零删除：保留历史种子、未知文件、已编辑产物、休眠证据以及新预设不再包含的内容。物理清理是单独审核的事务：

```bash
aicg sync . --prune --dry-run
aicg sync . --prune --approve <planHash>
```

只有可信、未修改、完全受管理的关系才可清理。`--force` 不能绕过审批，输入变化会使计划哈希失效。应用或检查失败时会事务性恢复原始文件树。

只有明确提出发布任务时才加载发布检查：

```bash
aicg delivery release-check . --type feature --evidence docs/ai/release-evidence/candidate.json --json
aicg delivery release-check . --type feature --evidence docs/ai/release-evidence/candidate.json --replay --approve <planHash>
```

推送、发布、部署、安装 hook、发送外部消息和修改 CI 都需要独立授权。

<!-- sync:evidence -->
## 证据、成长与性能

| 状态 | 含义 |
| --- | --- |
| `stated` | 已有规范，但尚未证明其行为。 |
| `reachable` | 经过检查的入口或上下文能够解析到规范文件。 |
| `enforced` | 指定机器检查及其反向探针能够拒绝错误声明。 |
| `verified` | 指定命令、候选版本、范围、平台和结果具有当前执行证据。 |

经过验证、符合条件的 L2/L3 产品变更可以生成能力候选。纯文案、格式、fixture、只读工作和不可复用修改不会触发提取。提取、采用和晋升是三个独立的显式步骤。

确定性 fixture 会限制文件数量和字节预算。普通上下文固定为三个唯一文件，不超过 3,600 字节和 900 个估算 token。性能采样保留小型和一万文件项目的绝对上限，五万文件场景仅提供信息。这些合成结果不能证明真实 Agent 加载效果，也不能认证所有操作系统。

<!-- sync:validation -->
## 贡献者验证

运行 `aicg --version` 或 `aicg -V` 查看当前命令行版本。安装包显示 `package.json` 中的版本号。从 Git 源码运行时，补丁号加一，后面带 `-dev+<短提交号>`。有已暂存、未暂存或未跟踪的改动时，再加 `.dirty`。无法读取提交号时显示 `unknown`。每次查询都会重新计算，安装命令和项目文件中的版本号保持不变。

npm 发布、平台验证和真实客户端执行都需要各自的证据。

本地使用能够证明本次修改的最小命令。GitHub Actions 仅手动触发：日常验证选择 `fast`，本地检查通过后再按需选择 `full` 跨平台矩阵。

```bash
npm run test:fast
npm run test:full
npm run validate
npm run smoke
npm run smoke:package
node scripts/prepublish-check.mjs
npm pack --dry-run
```

`full` 矩阵在 macOS、Linux 和 Windows 上均为必需检查。只有同一平台的 Node.js 22 和 24 两项检查都通过，平台状态产物才会将该平台记为已验证。验证范围见跨平台参考文档。

`test:full` 包含性能采样器。普通 npm 发布会运行完整本地测试，确认 Git 候选干净并检查实际打包产物；只有同时提供全部组织发布变量时，才进入独立评审证据门禁，部分证据输入会按失败处理。两条路径都不会把本地结果冒充为 Windows/Linux 或真实客户端认证。

<!-- sync:architecture -->
## 架构与文档管理

```text
bin → src/cli → src/modules → src/kernel + src/shared
```

项目文档统一放在 `docs/`：面向用户的文档按语言分目录，维护者内部资料放在 `docs/internal`；根目录只保留默认英文 README。适配器隔离外部影响，目录加载带版本的资产，根目录 `src/*.mjs` 文件作为兼容门面。中文入口只链接中文说明或语言无关的机器契约：

- [产品架构](../internal/reference/product-architecture.md)
- [团队编排](../internal/reference/team-orchestration.md)
- [工作流集成](../internal/reference/workflow-integrations.md)
- [发布验收](../internal/reference/release-acceptance.md)
- [能力与平台注册表](../../assets/registries/capability-pack-registry.json)

<!-- sync:license -->
## 许可证

[Apache-2.0](../../LICENSE)

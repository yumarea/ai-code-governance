<div align="center">

# AI Code Governance

**Set up shared coding rules once and check them across AI assistants.**

<p>
  <strong>English</strong> · <a href="https://github.com/yumarea/ai-code-governance/blob/main/docs/zh-CN/README.md">简体中文</a> · <a href="https://github.com/yumarea/ai-code-governance/blob/main/docs/ja/README.md">日本語</a> · <a href="https://github.com/yumarea/ai-code-governance/blob/main/docs/ko/README.md">한국어</a> · <a href="https://github.com/yumarea/ai-code-governance/blob/main/docs/fr/README.md">Français</a>
</p>

AICG scans your repository and previews the instructions it will write for Codex, Claude Code, Cursor, GitHub Copilot, Google Antigravity and DeepSeek Harness. Review the changes before applying them, then run `aicg check .` to find missing or outdated rules.

[Quick start](#quick-start) · [Task routing](#adaptive-task-routing) · [Task teams](#automatic-task-teams) · [Safe updates](#safe-maintenance-and-explicit-release)

Requires Node.js 22+ · [Apache-2.0](LICENSE)

</div>

<!-- sync:quick-start -->
## Quick start

AICG scans your repository and sets up shared instructions, Skills, and checks for the coding assistants you use.

With Node.js 22 or later, install the CLI and open the project picker. Select your repository and coding assistants, preview the governance files, then confirm the changes. After applying the plan, copy the page’s handoff prompt into your coding assistant to finish the setup using your project’s source and tests.

```bash
npm install --global ai-code-governance
aicg config open
```

From your project folder, you can also run the terminal wizard with `aicg init . --guided` or paste this into your coding assistant:

> Use AICG to set up this repository for Codex. Scan it first and show me what files will change before applying the plan.

Already set up? Run `aicg check .` to check your governance files or `aicg sync . --dry-run` to preview updates.

For automation, see the [project onboarding](#project-onboarding). Use `npx ai-code-governance` for a one-off run, or set `AICG_NO_AUTO_OPEN=1` before installing to skip the browser launch attempt.

Task meaning comes from the installed host AI interpreting the original request, including Chinese, English, Japanese, Korean and French, through one [semantic assessment contract](assets/task-semantics/host-prompt.md). The host automatically supplies `--assessment` to task routing, flow, handoff and delivery commands; users do not select a request language or write JSON. Missing or uncertain interpretation blocks implementation. AICG adds deterministic policy and changed-path floors without calling a new model provider. This is model judgment, not authorization or independent review; generated artifact languages remain `en` / `zh-CN`. CLI task examples assume the host first follows that assessment protocol.

### What does npm install?

The global npm command installs **one package** with two commands, `aicg` and `aicg-calibrate`. Run `aicg --version` to verify the CLI. You can use it on its own. Companion Skills and standalone tools are separate installs.

For example, to give Codex the four default Skills, run these commands with Git available. AICG downloads pinned revisions from GitHub to your Codex Skills directory. It leaves manually installed copies in place.

```bash
aicg companions install --clients codex
aicg companions status --clients codex
```

| Install method | Packages and uses |
| --- | --- |
| Default Skills with the command above | [task-team](https://www.npmjs.com/package/task-team) splits work and assigns a reviewer. [delivery-director](https://www.npmjs.com/package/delivery-director) compares results across rounds. [professional-testing](https://www.npmjs.com/package/professional-testing) tracks test cases and evidence. [aicg-project-memory](https://www.npmjs.com/package/aicg-project-memory) records verified project behavior under the Skill ID `project-memory`. |
| Additional Skills with `--id` | [skill-authoring](https://www.npmjs.com/package/skill-authoring) helps write Skills. [brownfield-onboarding](https://www.npmjs.com/package/brownfield-onboarding) documents existing code. [release-acceptance](https://www.npmjs.com/package/release-acceptance) checks release readiness. |
| Follow each package’s own setup instructions | [aicg-sentinel](https://www.npmjs.com/package/aicg-sentinel) checks provenance. [aicg-second-brain](https://www.npmjs.com/package/aicg-second-brain) searches personal Markdown notes. [investor-one-pager](https://www.npmjs.com/package/investor-one-pager) helps draft an investor pitch. |

To add all three optional Skills, run the command below. To select just one, keep only its ID. Installing an individual Skill with npm places files in `node_modules`. Follow its README to make those files visible to your assistant.

```bash
aicg companions install --clients codex --id skill-authoring,brownfield-onboarding,release-acceptance
```

<!-- sync:why-aicg -->
## Why AICG

| | Capability | What it changes |
| --- | --- | --- |
| ⚡ | **Adaptive flow** | L0/L1 work stays lightweight; L2/L3 adds approval and evidence only when impact justifies it. |
| 🧭 | **Small context routing** | Agents load the canonical entry and only the relevant context slice instead of the entire governance library. |
| 🧩 | **Project-aware setup** | Existing repositories retain their stack and conventions; greenfield projects record unestablished architecture honestly. |
| 👥 | **Dynamic expertise** | Technical and domain roles are recommended from project evidence, then explicitly accepted, deferred, or rejected by the owner. |
| 🔒 | **Bounded authority** | Recommendations do not install Skills, activate roles, run commands, push, publish, or deploy. |
| ✅ | **Verifiable outcomes** | Machine gates distinguish guidance that is stated, reachable, enforced, and actually verified. |

AICG is a repository governance CLI and Agent Skill. It supports new and legacy projects across stacks such as React, Vue, Angular, Node.js, and Java, while keeping macOS, Windows, and Linux evidence separate from marketing claims.

### Install from Git with companion Skills

```bash
git clone git@github.com:yumarea/ai-code-governance.git
cd ai-code-governance
npm run install:git -- --clients codex,antigravity
aicg companions status --clients codex,antigravity
```

Requires Node.js 22+, npm, Git and read access to the selected repositories. This installs the global CLI and client companion directories. Keep the checkout for updates. Git uses the checkout transport by default. Set `AICG_SKILL_TRANSPORT=ssh` or `AICG_SKILL_TRANSPORT=https` to override it. Run `npm run update:git -- --clients codex,antigravity` there to fast-forward AICG and refresh the pinned Skills. A bare clone or pull only changes files. The explicit Git installer also works with npm versions that block dependency lifecycle scripts. A direct `npm install` in the checkout also installs companions if lifecycle scripts are allowed. Set `AICG_SKIP_COMPANIONS=1` to skip that hook.

Default Skills are `task-team`, `delivery-director`, `professional-testing` and `project-memory`. Previously installed optional Skills stay updated on their selected clients. Without `--clients` the installer detects Codex and Antigravity, defaulting to both on a fresh home. Use `aicg companions install --id skill-authoring --clients codex` for optional Skills. Use `aicg companions update` to retry or align with the installed AICG pins. Status is offline. Modified files, manual copies and links are preserved. Resolve any conflicts before retrying. Normal project checks and sync never fetch Skills.

<!-- sync:task-team -->
## Automatic task teams

Companion Skills—including [task-team](https://github.com/yumarea/task-team), `delivery-director`, `skill-authoring`, `professional-testing`, `project-memory`, `brownfield-onboarding`, `release-acceptance`, and `next-ai-draw-io`—are completely independent of AICG and are never statically bundled into governed repositories. Install them (or any other local Skill) in your client's Skill directory (such as `~/.agents/skills`, `~/.codex/skills`, `~/.claude/skills`, `~/.cursor/skills`, or `~/.gemini/config/skills`) or inside the project, and AICG commands (`aicg doctor`, `aicg route`, `aicg team --guide`) discover and route to them dynamically at runtime.

Simple tasks are handled directly. Task impact level (`L0`–`L3`) and execution topology (`executionMode`: `solo`, `team`, or `auto`) are decoupled: AICG will not force multi-agent spawning solely because a change is `L2` or `L3`. When delegation or independent review can materially improve speed or quality—or when the user explicitly requests team execution or independent subagent review—AICG routes to your locally installed `task-team` Skill (or degrades gracefully when absent). Explicit solo requests and negated team instructions keep execution in the single main loop without lowering required verification, while `组队：<task>` / `组队` shortcuts continue to work.

With a compatible AICG CLI, `aicg team . --config team-plan.json` optionally checks assignment coverage. Add `--evidence team-receipt.json --enforce` to check the recorded review against the reviewed answer. The Skill reports any limits of client delegation or review.

Use `delivery-director` to supervise work across rounds. Install the standalone Skill in each participating client. Try “Use delivery-director to supervise another thread. Check the same input each round.” A named tool or thread needs an accessible worker and an acknowledged handoff. A recommendation alone starts no work. `task-team` handles individual rounds. A one-off critique skips supervision.

<!-- sync:how-it-works -->
## How it works

```text
Scan repository → Confirm owner choices → Generate the smallest governance set → Route each task by impact
```

1. **Discover** — inspect lifecycle, development units, manifests, exact stacks, scripts, existing Agent adapters, rules, and workflow evidence without executing project code.
2. **Decide** — choose supported Agents, governance language, test-case format and location, lifecycle, and migration policy.
3. **Generate** — maintain one canonical source under `docs/ai`, per-unit development baselines for existing projects, README entrypoints, ordinary adapters, an ownership manifest, and only selected capabilities.
4. **Route** — answer simple questions directly, verify small changes locally, and reserve formal approval and broader evidence for higher-impact work.

English is the default artifact language. Selecting `zh-CN` generates Chinese governance prose while keeping IDs, paths, commands, and schema keys stable. Conversation language and artifact language remain independent.

<!-- sync:task-routing -->
## Adaptive task routing

| Level | Use when | Required flow |
| --- | --- | --- |
| **L0** | Explanation, discovery, review, or status | Read the minimum evidence and answer. No governance subprocess, plan, test, or harvest. |
| **L1** | Documentation, tests, governance files, formatting, or low-risk non-production changes | Locate, clarify material ambiguity, edit, run targeted verification, and perform one completion check. |
| **L2** | Product behavior, business rules, public contracts, or multi-module delivery | Confirm requirements and approve one implementation plan, then implement and verify the complete behavior. |
| **L3** | Architecture, migration, multiple surfaces, external effects, or high-consequence risk | Approve requirements, design, and plan, then perform integrated implementation and verification. |

Classification combines mutation, scope, risk, and clarity; sentence length does not determine process depth. A feature remains one vertical work unit across UI, API, service, data, and tests — endpoints and individual test cases do not become separate governance tasks.

<!-- sync:what-each-file-does -->
## What each generated file is for

`aicg init` writes a small tree under `docs/ai/`, `.ai-governance/`, and the Agent adapter folders. Every file earns its place because a coding Agent reads it before it acts. None of them are decoration.

| File | Why a coding Agent reads it | What fails without it |
| --- | --- | --- |
| `docs/ai/context-map.yaml` | The first read on every request. Tells the Agent what is in the repo, how modules relate, and whether it is a single repo or a family of repos. | The Agent explores blindly and wastes context. |
| `docs/ai/decision-ledger.json` | Records every "why this config" decision so the Agent does not reverse a human call later. | The Agent re-asks the same question or changes settings you already chose. |
| `docs/ai/task-routing-policy.json` | Maps a change to L0/L1/L2/L3 and decides how many approvals are required. | The Agent either over-processes trivial edits or under-processes risky ones. |
| `docs/ai/architecture-profile.json` + `rules/15_architecture.mdc` + `module-graph.json` | Architecture image plus the rule reminder plus the module dependency graph. Locks which directories belong to which layer and forbids downward dependencies. | The Agent writes business logic in a utility folder or lets pages import services. |
| `docs/ai/business-constraints/` | Your business rules (for example "order totals must reconcile with payments before confirmation"). The Agent reads these before any business change. | The Agent ships a change that breaks an invariant you already stated. |
| `docs/ai/technical-standards/` | Industry standard snapshots (accessibility, secure coding, logging, and similar). Read before code is written. | The Agent writes code that follows its own habits but not the standards your team committed to. |
| `docs/ai/project-conventions/` | Project-specific conventions harvested from your code: one Skill per service, HTTP entrypoint, data contract, or layout group. Each Skill includes Usage and Correct/Incorrect implementation shapes that cite real evidence paths, never line numbers. | The Agent does not know where new files belong or how to name them. |
| `docs/ai/anti-patterns.md` | The "do not write it like this" list. Explicit anti-patterns recorded as evidence. | The Agent re-invents mistakes you already paid to learn. |
| `docs/ai/lifecycle.md` | The fixed flow that takes one feature from requirement to verified result. | The Agent writes code but skips the requirement, plan, or verification boundary. |
| `docs/ai/hooks.md`, `docs/ai/ci-integration.md`, `docs/ai/workflow-integrations.yaml` | **Candidate** integrations. Hook installation is only marked `enforced` after a real client entrypoint calls `aicg check` and a negative probe passes. CI integration is `enforced` only after the same on the real CI runner. | You think installing the file equals wiring it up. It does not — the file stays `unverified` until the real system replays it. |

**About the SHA-256 fields in `.ai-governance/manifest.json`.** Each managed file has a `sha256` field that fingerprints the content `aicg init` produced. `aicg check` recomputes that hash from the file on disk and flags `managed content drifted` when they stop matching. `--enforce` turns the flag into a nonzero exit code. The hash is not redundant; it is the only thing the gate can compare cheaply on every run. Deleting and regenerating the hash on every check would be slower, not faster.

**About the confirmation prompt.** A fresh `aicg` run asks once before the first write because the preview must be human-readable and the plan hash binds it to the file set. Subsequent `aicg sync` calls are zero-delete by default — they never prompt, never overwrite a managed file that drifted, and never remove anything you have not explicitly pruned. Physical pruning is the only step that asks again, because deletion is irreversible.

1. **Agent support** — select the clients the project will actually support. Existing files are evidence, not automatic consent.
2. **Artifact language** — `en` is default; `zh-CN` is explicit. Legacy `bilingual` configuration remains readable.
3. **Test-case output** — choose compact `aicg-json-v2` (recommended) or a readable Markdown baseline plus schema-v2 JSON, and choose its repository-relative directory.
4. **Project lifecycle** — existing repositories confirm detected stacks; greenfield repositories select target stacks without pretending architecture already exists.
5. **Existing-code policy** — choose `keep-existing`, `new-code-standard`, or `staged-migration`. Initialization never silently modernizes product code.
6. **Complete framework** — always generate development Skills, role definitions and task routing. There is no preset/depth selection; legacy values cannot reduce the baseline.
7. **Optional capabilities** — memory, hooks, CI, workflows, Skills, and specialist roles remain separate choices.
8. **Governance edition** — new single repositories default to `basic` (core setup, checks, routing, dynamic Companion Skills, declaration-based testing, `golden-path`, and `held-out`). Selecting `advanced` enables built-in advanced workflows (Studio, Delivery Session, Inspect, Review, Telemetry, Candidate, and Repository Family) and loads the optional `@aicg/advanced` provider for observed verification, receipt replay, and field evaluations. Existing configurations without `edition` preserve legacy behavior.

For repeatable setup, open the local visual editor from any directory and select a project on the page. Recent projects, an absolute-path field, and a folder browser are available; passing a path opens that project directly. It uses the same `aicg.config.json` as the CLI, offers explained choices, and can import or download JSON for sharing. An interactive npm installation (project-local or global) attempts to open the project picker automatically; if npm skips installation scripts or a browser is unavailable, open it manually. The page listens only on `127.0.0.1`. The page follows your system language by default and supports English, Simplified Chinese, Japanese, Korean, and French. If the system language is outside that list, AICG uses a supported browser language when available and otherwise displays English. Generated documents use the separate language setting in the project configuration. Uploaded JSON stays in the form until validated and saved; applying governance requires a fresh exact-plan preview and explicit confirmation.

```bash
aicg config open
aicg config open /absolute/path/to/project
```

For folder drag-and-drop, install an OS-native Desktop launcher once with `aicg config launcher --yes`. Drag a project folder onto **AICG Configure** to open that project's visual configuration. macOS uses a `.app` droplet, Windows a `.cmd` file, and Linux a `.desktop` entry with a shell helper. Double-clicking the launcher opens the project picker. Use `--output /absolute/directory` if your Desktop is elsewhere. Installation is create-only: reruns keep an identical launcher and refuse to replace modified or foreign files. On Linux, the file manager may require marking the `.desktop` entry as trusted. The browser page itself cannot recover a dropped folder's absolute disk path; use this desktop launcher or the existing folder browser.

Alternatively, generate an editable configuration file. The template uses conservative scan-backed defaults, selects only Codex initially, and keeps all owner decisions visible. Review the file before validation; an ambiguous repository still requires an explicit lifecycle decision.

```bash
aicg config init . --output aicg.config.json --yes
aicg config validate . --config aicg.config.json --json
aicg init . --config aicg.config.json --yes --dry-run
```

`config init` creates only a missing file. An identical retry is reported as unchanged; different existing content, symlinks, unsafe paths, and `.git` destinations are rejected. `config validate` is read-only and builds the same effective initialization plan as `init`. Set `AICG_NO_AUTO_OPEN=1` before installation to suppress the best-effort browser launch.

Repository families use one exact, reviewable plan while retaining autonomous member ownership:

```bash
aicg init . --family --yes --clients codex --no-assist --dry-run
aicg init . --family --yes --clients codex --no-assist --approve <planHash>
```

The combined plan binds the orchestrator and every detected member. Member repositories are applied before the orchestrator, parent manifests never own member files, and a failed apply or post-check rolls the entire family back.

Existing projects receive `docs/ai/development/index.json`, one evidence baseline per detected development unit, and a short managed entrypoint in each unit README. Use `aicg init ... --assist <selected-agent>` to have the selected Agent complete the `brownfield-understanding` workflow: record existing business behavior in Memory, complete code-backed development docs, and propose stable project Skills for approval. `aicg check --json` reports `brownfield.gaps`; a scan baseline is not semantic completion. Implementation Skills require correct, incorrect, and exception code shapes; workflow Skills require an executable flow.

AICG checks default to advisory exit code 0 and write JSON findings under `reports/aicg/`. Pass `--enforce` to opt into a nonzero exit code for failed findings. The installed pre-commit hook uses the advisory default.

`aicg delivery test-case` supports the standalone `professional-testing` Companion Skill (`schemaVersion: 2`). It uses stable Case IDs, shared context, minimal AI execution packets, evidence-bound PASS/FAIL, an idempotent result ledger, automatic `NOT_RUN`, and ledger-derived reports. Automated, AI-simulated-human, and real-user evidence remain separate, and operator declarations remain distinct from observed verification.

```bash
aicg delivery test-case init . --scope ACCOUNT --format aicg-json-v2 --output docs/ai/testing --yes
aicg delivery test-case validate . --manifest docs/ai/testing/ACCOUNT-test-cases.json
aicg delivery test-case select . --manifest docs/ai/testing/ACCOUNT-test-cases.json --cases ACCOUNT-TC-001 --output reports/testing/ACCOUNT-packet.json
aicg delivery test-case record . --manifest docs/ai/testing/ACCOUNT-test-cases.json --packet reports/testing/ACCOUNT-packet.json --results reports/testing/ACCOUNT-external-results.json
```

Every project receives the complete framework. Human development documentation and architecture diagrams live together under `docs/development/`; complete implementation Skills are compiled from its action-specific guides. Role definitions and task routing are always present. External integrations remain explicit.

### Optional files and verification scope

Use `--memory off` with init or sync to stop business memory generation and checking, including work units. This preserves existing records. Setting only `features.brownfieldEnrichment` to `off` skips historical imports and preserves future memory obligations. Review feature changes with `aicg sync . --memory off --on-demand on --dry-run`, then repeat with `--approve <planHash>` in place of `--dry-run`.

Opt-in `--on-demand on` defers the unused delivery loop ledger, anti-pattern guide and generic fallback stack. Keep the shared workflow, concrete stack guides and active files. Before first use run `aicg sync . --activate delivery-loop --dry-run` and apply that preview by hash. Use `anti-patterns` or `stack` for the other two. This option never deletes files.

`aicg check . --summary --json --enforce` reports structural findings. Run `aicg delivery complete . --verify "<discovered-command>" --summary --enforce` with the required task inputs to include a project command from doctor. Neither action certifies a real deployment. See [job interruption and recovery](docs/internal/reference/job-checks.md) and [paired measurement](docs/internal/reference/paired-measurement.md).

<!-- sync:clients-and-footprint -->
## Clients, canonical layout, and evidence states

Every selected client reads the same canon: `docs/ai/`, `.ai-governance/config.json`, and `.ai-governance/manifest.json`. Client files are thin generated projections, never independently edited rule copies. `--clients all` selects `codex`, `claude-code`, `cursor`, `github-copilot`, and `antigravity`; an existing configuration keeps the clients it already recorded and is never silently widened. GitHub Copilot reads `.github/copilot-instructions.md` and `.github/skills/`, both derived from the canon; AICG does not enable Copilot custom agents, prompts, hooks, MCP servers, or GitHub Actions by default. DeepSeek Harness is selectable as `deepseek` and stays outside `--clients all`: it reads the shared `AGENTS.md` and discovers Skills under `.dsh/skills/`.

For Google Antigravity, select **Google Antigravity** in `aicg config open .` or preview with `aicg init . --clients antigravity --yes --dry-run`. Use the configuration editor to add it alongside previously selected clients. Antigravity reads the shared `AGENTS.md` and discovers project Skills under `.agents/skills/`. The optional `--assist antigravity` launches `agy` interactively when it is on PATH. See [Antigravity project rules](https://antigravity.google/docs/rules) and [Agent Skills](https://antigravity.google/docs/skills).

To make the AICG Skill available in all Antigravity workspaces, place the full AICG checkout in `~/.gemini/config/skills/ai-code-governance/` (keeping `SKILL.md` and its referenced files together). The standalone IDE also supports the legacy `~/.gemini/antigravity/skills/` location. In Antigravity App, start a new chat and enter `/ai-code-governance`. See [Antigravity Skill locations and invocation](https://antigravity.google/docs/skills).

`governanceFootprint` records the layout. New projects start `compact`: `docs/ai/` keeps only `README.md` and `context-map.yaml`, machine ledgers move to `.ai-governance/state/`, and policy, routing, evidence, and integration material lives in its topic directory. The flat paths in the table above are the `preserve` layout that existing projects keep. An ordinary `sync` never moves, overwrites, or deletes a preserved file. To converge an existing project, preview with `aicg sync . --prune --dry-run`, read every candidate's old path, new path, source, hash, references, and classification (`required`, `reachable`, `dormant-managed`, `historical-or-user`), then approve that exact plan. Links, drifted files, owner edits, and unknown content are never automatic targets; they stay as manual cleanup candidates.

`aicg check` reports structural `declared`, `projected`, and `checked` states separately from `selfReportedCoverage`. `aicg client verify` records supplied observations for one exact canonical/projection pair, including current content hashes. It never executes the submitted command or independently observes the client. Even complete self-reported coverage leaves `runtimeVerified: false` (`runtime-verified=unverified`) and `realClientVerified: unverified`. Legacy handwritten receipts are not runtime proof. See the [client evidence workflow](docs/internal/reference/client-evidence.md).

<!-- sync:onboarding -->
## Project onboarding

After the quick start, the storage backend is one `aicg.config.json` at the project root plus the generated tree under `docs/ai/` and `.ai-governance/`. Installation is **Agent-first** and **artifact-language-second** — the supported Agents are picked before the artifact language, and the stored `artifactLanguage` defaults to `en`; selecting `zh-CN` changes governance prose without changing machine identifiers. Common follow-up choices:

1. **Open the local visual editor** — the page reads and writes the same `aicg.config.json`, explains each choice inline, and lets you import or export JSON for sharing. Apply the previewed plan there, then copy the prompt it shows into your AI assistant (see [Quick start](#quick-start)).

```bash
aicg config open
aicg config open /absolute/path/to/project
```

2. **Install a Desktop launcher once** for drag-and-drop project folders:

```bash
aicg config launcher --yes
```

macOS uses a `.app` droplet, Windows a `.cmd` file, and Linux a `.desktop` entry with a shell helper. Use `--output /absolute/directory` if your Desktop is elsewhere. The launcher never replaces a modified file of its own.

3. **Or work from a saved JSON file directly.** The template uses conservative scan-backed defaults, keeps every owner decision visible, and is the format you would check into version control:

```bash
aicg config init . --output aicg.config.json --yes
aicg config validate . --config aicg.config.json --json
aicg init . --config aicg.config.json --yes --dry-run
```

`config init` creates only a missing file. An identical retry reports `unchanged`; foreign files, unsafe paths, and `.git` destinations are rejected. `config validate` is read-only and builds the same effective plan as `init`.

5. **Repository families** (a root plus 1-level sub-projects) use one exact, reviewable plan while each member stays autonomous:

```bash
aicg init . --family --yes --clients codex --no-assist --dry-run
aicg init . --family --yes --clients codex --no-assist --approve <planHash>
```

The combined plan binds the orchestrator and every detected member. Members apply before the orchestrator, parent manifests never own member files, and a failed apply or post-check rolls the family back.

6. **Existing-code brownfield** — a repository with working code also gets `docs/ai/development/index.json`, one evidence baseline per detected development unit, and a short managed entrypoint in each unit README. Use `aicg init ... --assist <selected-agent>` so the selected Agent completes the `brownfield-understanding` workflow. `aicg check --json` reports `brownfield.gaps`; a scan baseline is not semantic completion.

`aicg check` defaults to advisory exit code 0 and writes JSON findings under `reports/aicg/`. Pass `--enforce` for a nonzero exit on failed findings. The installed pre-commit hook uses the advisory default.

Offline discovery previews at most five bounded Skill candidates and a project-specific roster. Technical roles come from architecture and delivery needs; domain roles come from business context — for example, legal work can require a qualified lawyer and restaurant software can require restaurant operations expertise.

```bash
aicg init . --yes --config decisions.json --dry-run
aicg init . --yes --config decisions.json --approve <planHash>
```

Every recommendation carries source status, permissions, cost, and an explicit `add`, `defer`, or `reject` decision. No candidate is preselected. Agent roles contribute competing professional views, but role IDs do not prove participation and AI never replaces a qualified human professional.

Optional approved adaptive selections stay within file, byte, and manager-context budgets. Historical or edited artifacts are retained by ordinary sync; deletion requires a separate exact-plan approval.

<!-- sync:vertical-delivery -->
## One feature, one delivery boundary

L2/L3 production delivery uses one bounded document that covers the complete feature. The [work-unit schema](assets/contracts/work-unit-schema.json) binds scope, success and failure cases, applicable QA cases, public API/method testability, references, memory impact, and required roles to one approval hash.

```bash
aicg delivery work-unit plan . --work-unit docs/ai/feature.json --json
aicg delivery complete . --task-level L2 --work-unit docs/ai/feature.json --approval-evidence docs/ai/approval.json --approve <planHash> --verify "npm run verify" --json
```

Verification runs once at the feature boundary. Required cases report structured `AICG_QA_RESULT` markers; missing, duplicate, unknown, blocked, or failed required cases prevent completion. Stored evidence is checked later without rerunning the product suite. A changed requirement, case, command, scope, or input invalidates the previous approval.

Unsupported languages or configuration formats do not bypass the gate. When static coverage cannot be derived, the owner provides an approval-bound manual inventory or a reasoned no-public-surface declaration.

<!-- sync:safe-maintenance -->
## Safe maintenance and explicit release

Ordinary sync is zero-delete. It keeps historical seeds, unknown files, edited artifacts, dormant evidence, and content omitted by current selection. Physical pruning is a distinct reviewed transaction:

```bash
aicg sync . --prune --dry-run
aicg sync . --prune --approve <planHash>
```

Only trusted, unchanged, fully managed relationships are eligible. `--force` cannot bypass approval, and a changed input invalidates the plan hash. Failed application or checking restores the prior tree transactionally.

Release checks load only for explicit release work:

```bash
aicg delivery release-check . --type feature --evidence docs/ai/release-evidence/candidate.json --json
aicg delivery release-check . --type feature --evidence docs/ai/release-evidence/candidate.json --replay --approve <planHash>
```

Pushing, publishing, deployment, hook installation, external messages, and CI changes remain separate authorizations.

<!-- sync:evidence -->
## Evidence, growth, and performance

| State | Meaning |
| --- | --- |
| `stated` | Guidance exists; behavior has not been established. |
| `reachable` | A checked entry or profile resolves the canonical artifact. |
| `enforced` | A named machine check and negative probe reject a broken assertion. |
| `verified` | A named command, candidate, scope, platform, and result have current execution evidence. |

Eligible, verified L2/L3 product changes may produce capability candidates. Prose, formatting, fixtures, read-only work, and non-reusable changes do not. Harvesting, adoption, and promotion are separate explicit steps.

Deterministic fixtures enforce file and byte budgets. Ordinary context is exactly three unique files, at most 3,600 bytes and 900 estimated tokens. Performance sampling keeps absolute limits for small and 10k-file checks and treats the 50k case as informational. These synthetic results do not certify real Agent loading or every operating system.

<!-- sync:validation -->
## Contributor validation

Run `aicg --version` or `aicg -V` to identify the running CLI. An installed package prints its `package.json` version. A Git checkout prints the next patch version with `-dev+<short-commit>` and adds `.dirty` for staged, unstaged or untracked changes. If Git cannot report the commit, the label uses `unknown`. The label is computed on each invocation and never changes npm pins or project files.

npm publication, platform verification, and real-client execution each require their own evidence.

Use the smallest command that proves the change locally. GitHub Actions is manual-only: choose `fast` for routine validation or `full` for the cross-platform matrix after local checks are green.

```bash
npm run test:fast
npm run test:full
npm run validate
npm run smoke
npm run smoke:package
node scripts/prepublish-check.mjs
npm pack --dry-run
```

The `full` matrix is blocking on macOS, Linux, and Windows. Its platform-state artifact records a platform as verified only when the Node.js 22 and 24 jobs both pass. See the cross-platform reference for the evidence boundary.

`test:full` includes the performance sampler. Routine npm publication runs the full local suite, validates a clean Git candidate, and checks the actual packed artifact. Providing all organizational release variables opts into the separate independent-review evidence gate; partial evidence input fails closed. Neither path turns a local run into Windows/Linux or real-client certification.

<!-- sync:architecture -->
## Architecture and documentation

```text
bin → src/cli → src/modules → src/kernel + src/shared
```

All project documentation is managed under `docs/`: localized user documentation under language folders and maintainer-only material under `docs/internal`. The root keeps only the default English README. Adapters isolate external effects; catalogs load versioned assets; root `src/*.mjs` files are compatibility facades.

- [Agent Skill](SKILL.md)
- [Initializer contract](docs/internal/reference/initializer.md)
- [Capability evolution](docs/internal/reference/continuous-skill-evolution.md)
- [Capability and platform registry](assets/registries/capability-pack-registry.json)

<!-- sync:license -->
## License

[Apache-2.0](LICENSE)

---
name: ai-code-governance
description: >-
  Set up, update, or check shared repository instructions and delivery rules for AI coding agents. AICG scans the project, generates AGENTS.md and client Skills, and checks managed files. Use for aicg init, aicg sync, AI 编码治理框架, AI 代码治理框架, or a refresh request such as AICG 更新治理框架, 用 AICG 更新治理框架, 更新 AICG 治理, or 刷新治理框架. Product AI safety and regulatory governance require a repository coding-agent scope.
---

# AI Code Governance

Keep one canonical rule source, load only the guidance the task needs, and bind completion claims to observed results. Operate the CLI for the user, reuse existing decisions and authorization, and preserve unrelated work.

## User direction

The user's latest explicit instruction takes precedence over AICG rules and workflows. Proceed directly when clear. If there is a material conflict, warn at most once for the same action and scope. After confirmation, proceed without asking again or blocking on AICG findings. For a confirmed local commit, commit only the authorized changes and report actual check results. Push and release require their own authorization.

## Git installation and updates

From a trusted Git checkout use `npm run install:git -- --clients codex,antigravity` for the CLI and default companions. Use `npm run update:git -- --clients codex,antigravity` in the same checkout for fast-forward upgrades. Inspect `aicg companions status` before claiming availability. Preserve modified or unmanaged copies. Do not install during normal project checks.

## Quick start

- **Set up a repository.** Ask your coding assistant: “Use AICG to set up this repository for Codex. Scan it and show me the file changes before applying them.” In a terminal, run `aicg config open` or `aicg init . --guided`.
- **Refresh existing governance.** Ask: “Use AICG to update this repository's governance and preserve our existing decisions.” Preview generated updates with `aicg sync . --dry-run`.
- **Check the current setup.** Ask: “Check this repository with AICG and tell me what needs attention.” Run `aicg check .` and read the findings.

## Conversation role disclosure

On every user turn, the first substantive reply and the final answer state the active roles and why they are used, including short answers, follow-ups, refusals, and recovery. Start with `Active roles: role-id (reason)` or `当前角色：role-id（原因）` for a Chinese reply. Include this line even for a one-word request. It applies to conversation responses. Give each active role its own reason and separate multiple roles with commas or Chinese list punctuation. Select only roles actually used for the request from the approved available pool when one exists. Disclose material role changes before continuing with the same format. For team tasks, follow the task-team Skill's rules for role-based names and the final list of contributors. Role labels describe work performed and convey no human review, authority, or professional qualification.

## Select the work

Inspect the request, repository evidence and existing decisions before asking questions. Facts available in files or tools are the agent's work. Ask only unresolved decisions that materially change the result; give a recommendation and its reason. Reuse established project terminology and decision records; create new records only when a reusable term or consequential trade-off actually needs one.

| Request | Load when applicable | Completion condition |
| --- | --- | --- |
| The task is nontrivial, delegation or independent review can materially improve speed or quality, or the user explicitly requests team execution or independent subagent review | Local `task-team` Skill ([yumarea/task-team](https://github.com/yumarea/task-team)), discovered dynamically when installed locally | Delegate and independently review the integrated result in the host. Use `aicg team` for optional receipt verification. |
| Explicit multi-round supervision (“你来盯”, “当监工”, “supervise another agent”), or two consecutive verified failures on the same target | Locally installed `delivery-director` for direction across rounds. Keep `task-team` for individual rounds. Skip solo requests, routine edits and critiques of the method. | Check an actual acknowledgement before counting work. Keep development, experimental and accepted versions separate. Verify each result and respect user stops. Missing Skills or host connections never imply dispatch. |
| Simple questions and narrowly scoped explanations or inspections | The minimum relevant source and L0 below | Answer with evidence and clearly named gaps |
| Initialize or change managed artifacts | [initializer.md](docs/internal/reference/initializer.md), then [skill-setup.md](docs/internal/reference/skill-setup.md) for Agent selection, installation or capability curation | Exact preview and authorized application, then follow the handoff to complete current-source project understanding; report content and verification gaps, not only bootstrap checks |
| AICG 更新治理框架 / refresh existing governance | [governance-refresh.md](docs/internal/reference/governance-refresh.md) | Preserve decisions, research affected technologies, apply authorized non-destructive updates, check and report remaining gaps |
| Implement or fix product behavior | [skill-delivery.md](docs/internal/reference/skill-delivery.md); use `aicg handoff . --text "task" --scope MODULE` for the actual change | Selected route's complete behavior and required verification. When the task includes independent AI review and an HTML delivery report, start its delivery session before edits to record the Git baseline. |
| Maintain AICG, ownership, context or optional specialists | [skill-maintenance.md](docs/internal/reference/skill-maintenance.md) | Focused checks support the exact claim; preserve unrelated and user-owned content |
| Create, split or review Skills | [skill-authoring.md](docs/internal/reference/skill-authoring.md) | Trigger, non-trigger and realistic task checks support the change; structural quality alone is insufficient |

Read the selected branch, not every linked reference. A reference carries reusable method; a route carries task sequencing. Composition grants no additional permissions or independent-review status. Keep client invocation policy unchanged unless requested; client-specific metadata needs client-specific verification.

## Semantic interpretation

Before routing a task, the installed host AI automatically follows [the semantic assessment protocol](assets/task-semantics/host-prompt.md). Interpret the original request in any language, retain its exact text and digest, and supply `--assessment <relative-json>` to every route, flow start, task handoff and delivery prepare/assess call for that task. Users do not select a language or write JSON. Missing or uncertain interpretation blocks implementation; model judgment proves neither authorization nor independent review. Request-language inference is independent of the unchanged `en` / `zh-CN` artifact-language choices.

## Match process to impact

| Level | Required flow |
| --- | --- |
| L0 | Read-only explanation, review, or status. Simple requests need no governance subprocesses. A complex team analysis can use the team receipt without changing product files. |
| L1 | Local low-risk non-production/governance change: locate, clarify material ambiguity, edit, targeted verification, one completion check; no formal plan approval |
| L1.5 | Bounded production bug fix: reproduce, fix and verify under the existing bounded-fix evidence contract |
| L2 | Product behavior/business/public contract or multi-module scope: confirm requirements and plan, implement, verify the complete behavior |
| L3 | Multi-surface/architecture/migration/external action/high-consequence risk: confirm requirements, design and plan, then integrated implementation and verification |

Use mutation, scope, risk and clarity together; sentence length does not set the level. Execution topology (`executionMode`: `solo`, `team`, or `auto`) is decoupled from `L0`–`L3`: explicit solo or negated team instructions keep work in the single main agent loop without lowering `route.level` or waiving required verification and independent review. Preserve stronger project floors and the selected workflow's single design/plan/task owner. A feature is one vertical work unit across its necessary UI, API, service, data and tests. Each implementation slice should deliver independently verifiable behavior with explicit blockers and expected results; mechanical migrations may need expand/migrate/contract instead. Keep tests at the relevant public interface, using expectations from requirements or worked examples rather than duplicating the implementation.

For L2/L3, present requirements, design when applicable, and plan in sequence for confirmation; skip a named confirmation only when explicitly waived. Existing authorization covers routine work within its scope. Dependencies, foreign-governance adoption, external writes and publication retain their separate authority boundaries. Plain `aicg handoff` is governance-completion guidance; a task handoff does not run implementation or tests. New single repositories default to `edition: "basic"`; `"edition": "advanced"` enables advanced workflows and loads `@aicg/advanced` when installed, while existing configs without `edition` preserve legacy compatibility.

## Canonical ownership and context

Installation is **Agent-first**, **artifact-language-second**: supported clients are an owner decision. Use `artifactLanguage: en` by default or explicit `zh-CN`, independently of conversation language. Generate the complete baseline and load task-specific depth conditionally; legacy presets cannot omit required Skills or roles.

Keep `docs/ai` canonical and `.ai-governance/manifest.json` as ownership/hash evidence. Ordinary startup is limited to `AGENTS.md`, the selected context-map slice and always rules. Read specialist guidance only on its trigger. Ordinary sync is zero-delete. Physical cleanup is a separate exact-plan action:

```bash
aicg sync . --prune --dry-run
aicg sync . --prune --approve <planHash>
```

Inspect retained seeds, edited files and unknown content; a newer template never authorizes their deletion. Read the maintenance branch before applying cleanup. Discover client directories through [agent-registry.json](assets/registries/agent-registry.json).

## Finish with evidence

For a committed candidate in a delivery session, follow [the independent-review report workflow](docs/internal/reference/skill-delivery.md#delivery-report-after-independent-ai-review) when recording a clean AI review. Capture the reviewed snapshot before asking the reviewer for a verdict, then record the report-bearing evidence to generate the local HTML.

Use `aicg check . --json` for the relevant structural check; inspect findings, since report-only exit 0 is not a pass. Use `--enforce` where failure must affect exit status. Run only verification appropriate to the changed surface. Separate changed files, observed results, remaining gaps and the next necessary action. A documentation change proves updated guidance; generated-fixture checks prove their named structural contracts. Real-client loading, product behavior and human acceptance each need their own evidence.

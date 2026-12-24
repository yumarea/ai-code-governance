# Task delivery and verification

Load this reference only for its selected task branch. Return to [the Skill entrypoint](../../../SKILL.md) for another branch.

When the repository enables `"edition": "advanced"` with `@aicg/advanced` installed, structured symptom reproduction, bounded local development (`locate`, `develop`, `counterexamples`), architecture-delta checks, coordination audits, and before/after measurement are executed through `aicg evaluation <action>`. In Basic Edition (`"edition": "basic"`), those provider-backed actions fail closed with `ADVANCED_EDITION_REQUIRED`.

## User direction and local commits

The latest explicit user instruction takes precedence over AICG workflows. Act directly when clear. If there is a material conflict, combine known concerns into at most one warning. Use confirmation already given in the conversation, including across handoffs. After confirmation for the same action and scope, proceed without another question, special phrase, approval file or passing AICG report. Honor later cancellations and limit new decisions to newly requested scope.

For example, if tests failed and the user still confirms a local commit, commit the agreed changes using normal Git, verify the resulting commit and report the failed tests accurately. Keep unrelated changes out. A commit alone grants no push or release authority and does not change acceptance results. If Git or an external control actually rejects the operation, report the concrete failure and address it within the authorized scope.

## Runtime routing: L0, L1, L2, L3

Automatically follow [the host semantic protocol](../../../assets/task-semantics/host-prompt.md) before the commands below. The host interprets the original text without translation or per-language keyword lists, writes its task-scoped assessment and includes the same `--assessment <relative-json>` in every call. If the CLI requests host interpretation, fulfill that next action; do not ask users to select a language or author JSON. Unknown intent is a blocked task, never a read-only shortcut. This inference is judgment, not approval, review or verified behavior.

Architecture and business-flow documentation shares the development-guidance workflow.
Read [architecture-documentation.md](architecture-documentation.md)
when this scope is requested. Existing projects cite source and preserve authoritative
diagrams; `features.architectureDocumentation` selects an independent documentation baseline,
without authorizing business Memory enrichment. New L2/L3 projects always prepare system,
module and business-flow views plus conventions and a plan from requirements. Present the
concrete package for customer confirmation before application scaffolds, dependencies,
product configuration or implementation code. Structural readiness is not confirmation.
Reuse the existing task approval evidence for the same revision/scope; material changes
need renewed confirmation. `--yes` creates drafts only. Operator-declared receipts do not
authenticate customer identity or establish product acceptance.

For an actual development request, start with `aicg handoff . --text "task" --assessment <relative-json> --scope MODULE`
and include `--paths` when changed files are known. This read-only guide combines the existing
route, artifact preview and structural assessment into one next action. Reuse the same scope
on return: inspect `keep` files and authoritative references, complete targeted content gaps,
and reuse Case IDs/shared-context imports instead of generating duplicate documents. It writes
nothing, runs no tests and does not approve implementation. Missing configuration for a change stays
`needs-setup` without choosing clients; an explicitly read-only question needs no setup. Saved decisions are reused. `prepared-for-agent` means
only that the guide is available, never verified code or accepted delivery. Honor existing
authorization and ask only unresolved material decisions. Plain `handoff` retains the original
governance-completion prompt. Use `--locale zh-CN` for Chinese interaction independently of
artifact language; bounded fixes can pass the existing `--task-kind bugfix --bugfix <json>` evidence.

Use `aicg route . --text "task" --assessment <relative-json>` to select conditional delivery capabilities. For
business changes, use `aicg delivery prepare . --text "task" --assessment <relative-json> --scope MODULE --yes`
to create only missing BA, implementation-plan and module-case drafts. UI work inherits
existing design specifications or creates a baseline and preview; greenfield and L3
work add technical design and programming conventions. Complete drafts from current
project evidence before implementation. Preserve existing OpenSpec/native authority
by reference. Reuse module test actors, environments and data through schema-v2
`imports: [{path, sha256}]`; changed shared bytes require fresh selection. L0/L1 and
bounded bugfix paths remain light. Drafts never prove approval or acceptance, and this
route does not require worktrees, commits, multi-Agent execution or TDD for every task.

After completing the selected drafts, run `aicg delivery assess . --text "task" --assessment <relative-json> --scope MODULE`
with the same task and paths. This read-only check reports unresolved placeholders, identical
document bodies, missing BA/plan sections, design evidence links and invalid or untraceable
cases. `--enforce` returns failure for findings. `structurally-ready` is only a heuristic
content review: it does not prove business accuracy, authentic design inheritance, executed
tests or owner acceptance. Review those against actual project behavior and retain evidence.

For L2/L3 production delivery, keep one vertical feature work unit across UI, API, service, data and tests. Read the bounded [work-unit schema](../../../assets/contracts/work-unit-schema.json) only on that route. Preview with `aicg work-unit plan . --work-unit <relative-json>` and validate with `status`; neither command launches Agents. Both write local JSON reports. Bind initial success/failure cases, QA abnormal/boundary/extreme/risk applicability, canonical Memory API/public-method unit-test coverage, exact references and memory impact to the existing approval hash. A missing testability mapping, required failed/blocked/missing result, stale input or unsynchronized behavior Memory is reported as incomplete. Missing approved roles remain recommendations; role IDs do not prove participation.

Execute one selected `complete --verify` command at the work-unit boundary, with per-case `AICG_QA_RESULT` markers. Store returned `workUnit.recordedEvidence` in `verification.evidence` and `recordedResults` in `qa.results` in that same document. Hook `AICG_WORK_UNIT` points to its staged path; the hook checks stored evidence against current inputs without rerunning tests. Replay is operator-declared structural evidence, never authenticated execution. The immutable plan excludes runtime results/status to avoid a circular hash; changing requirements, cases, scope or command invalidates approval. L0/L1 and docs/test/format-only paths stay lightweight. Do not turn endpoints or individual tests into separate tasks.

When implementation enters formal testing, use the generated `professional-testing` Skill and the configured case location. Initialize schema-v2 cases with `aicg test-case init`, validate them, select the smallest packet for the current cases, then record digest-bound results. Stable Case IDs, shared actor/environment/data context, coverage decisions, and browser/API/device/terminal/mixed drivers are required. PASS/FAIL needs an existing evidence file; recording hashes evidence, fills omitted cases as `NOT_RUN`, writes an idempotent session ledger, and renders the configured-language report. Automated, AI-simulated-human, and real-user results remain distinct.

| Level | Required flow |
| --- | --- |
| L0 | Read-only explanation/review/status: inspect minimum evidence and answer, zero governance subprocesses, no harvest |
| L1 | Local low-risk non-production/governance change: locate, clarify material ambiguity, edit, target verification, one completion check; no formal plan approval |
| L2 | Product behavior/business/public contract or multi-module scope: approve requirements and plan, implement, verify behavior |
| L3 | Multi-surface/architecture/migration/external action/high-consequence risk: approve requirements, design, and plan, then integrated implementation and verification |

Combine mutation, scope, risk, and clarity; do not infer impact from sentence length. Explore only missing material decisions. Stronger evidence raises the route and cannot be silently downgraded. A generic production-source diff conservatively requires L2; sensitive sources can require L3. An explicit release intent adds release checks; mention of release is not authorization.

Use the selected workflow's existing design/plan/task owner. Do not create a second plan, require subagents for every task, or turn all work into a full lifecycle. Approval needed for external actions is distinct from implementation approval.

```bash
aicg complete . --task-level L2 --verify "npm run test" --json
```

The command checks Git evidence against the declared level and writes `reports/aicg/latest-complete.json`. All AICG checks default to report-only and exit 0 even when findings fail; `--enforce` opts into exit 1. Under-declaration remains a failed finding. Missing declaration remains `unverified-declaration`. Omit `--verify` when no product script was requested; only a discovered safe npm script is accepted. Completion itself writes no Skill, manifest, registry, or memory beyond the local report; the explicitly selected project script can have effects. Installed pre-commit hooks check only an isolated staged snapshot, without product scripts or harvest writes.

## Delivery report after independent AI review

The host can generate a local HTML report from the reviewed Git range. For a regular coding session, create a delivery session with `aicg delivery session start . --session <id> --text "<task>"` and retain that ID for review. A configured delivery runtime can use its existing session. Start the session before making task changes so AICG records the Git baseline. Existing sessions without a stored baseline use the explicitly selected ancestral range. Use full commit IDs for the baseline and candidate. The candidate must be the current HEAD with clean tracked files when the host records the review. Commit any new task files to include them in the range.

```bash
aicg review snapshot . --session <id> --base <baseline-commit> --candidate <candidate-commit> --json
```

Give the independent AI reviewer the exact range, the snapshot digest, the full path list, the task requirements, and the candidate's verification results. Ask for a verdict and explicit findings. For each outcome, capture the same scenario on both versions where feasible. Record the actual outputs and supporting verification. Use `null` for missing observations and identify any interpretation as such.

Pass the normal review evidence bundle to `aicg review evidence . --session <id> --evidence <project-relative-json> --json`. Add this optional `report` object when the candidate passed verification and the AI reviewer confirmed full coverage and no unresolved or accepted-risk findings. The enclosing bundle includes an explicit `findings` array and a distinct reviewer session with `identityClass: "ai"`.

```json
{
  "schemaVersion": 1,
  "base": "<full baseline commit ID>",
  "candidate": "<full candidate commit ID>",
  "snapshotDigest": "<digest from review snapshot>",
  "reviewerSessionId": "<reviewer session ID>",
  "verdict": "passed",
  "verification": "passed",
  "hostVerification": { "command": "npm test", "exitCode": 0, "result": "Search integration case passed." },
  "reviewedPaths": ["src/example.js"],
  "scenarios": [
    {
      "title": "Empty search",
      "outcome": "An empty query returns an empty result.",
      "before": "500",
      "after": "200 []",
      "evidence": "The search integration case passed on the candidate.",
      "paths": ["src/example.js"]
    }
  ]
}
```

Include `hostVerification` when the coding host ran verification. A delivery runtime that has reached `review-ready` can omit it. This command records the supplied host evidence without running the command or advancing the delivery session.

The CLI checks session state, review separation, findings, candidate identity, and exact path coverage. The host supplies the review verdict, verification attestation and scenario observations. The CLI records the evidence before rendering, and returns the resulting path under the project's ignored `reports/aicg/review-delivery/` directory. The HTML shows outcomes and before/after observations first, with Git patches expandable under each scenario. Git renames appear as removal/addition pairs. Committed ranges support up to 200 changed paths and 2 MiB of Git patch text. Existing evidence without a report object retains its existing recording behavior.

If rendering fails, fix the output issue and run `aicg review report . --session <id> --json` to regenerate the report from the latest recorded review evidence against its recorded commits. Recording newer evidence without a report supersedes that retry receipt. After a new candidate change, review the new candidate before recording another report. Prior HTML files remain local historical records.

Declaration-only test records remain `NOT ASSESSED` and cannot establish a verified `GO`. Protected observed verification (`aicg delivery test-case verify` and `replay`) requires `"edition": "advanced"` with `@aicg/advanced` installed; repositories carrying observed verification obligations fail closed when the advanced provider is absent.

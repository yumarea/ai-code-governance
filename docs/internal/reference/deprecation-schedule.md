# Deprecation schedule and compatibility boundaries

> [!NOTE]
> No retired CLI command, compatibility facade, or legacy configuration mode is removed in the `0.12.x` line. Removal targets the `1.0.0` major boundary after migration notices and downstream updates.

## 1. Retired top-level CLI commands (`src/cli/command-registry.mjs`)

All 12 retired top-level commands listed in `RETIRED_COMMANDS` remain wired in `COMMAND_HANDLERS` and `COMMAND_FLAGS` during `0.12.x`, emit a one-line deprecation notice to `stderr` while preserving `--json` `stdout`, and are scheduled for removal in `1.0.0`.

| Retired command | Replacement / retirement status | Target removal |
| --- | --- | --- |
| `work-unit` | `aicg delivery work-unit` | `1.0.0` |
| `test-case` | `aicg delivery test-case` | `1.0.0` |
| `complete` | `aicg delivery complete` | `1.0.0` |
| `hook` | `aicg delivery hook` | `1.0.0` |
| `release-check` | `aicg delivery release-check` | `1.0.0` |
| `evidence` | `aicg delivery complete <path> --approval-evidence <file>` (legacy `aicg complete` also routes) | `1.0.0` |
| `request` | Retired capability (`one-line chat governance routing`); use coding agent + `SKILL.md` | `1.0.0` |
| `assess` | Retired capability (`repository assessment summary`); use `aicg doctor <path> --json` | `1.0.0` |
| `architecture` | Retired capability (`architecture assessment`); use `aicg doctor <path> --json` | `1.0.0` |
| `standards` | Retired capability (`technical-standards snapshot`); read `assets/registries/technical-standard-registry.json` | `1.0.0` |
| `harvest` | Retired capability (`capability harvesting`) | `1.0.0` |
| `promote` | Retired capability (`capability promotion`) | `1.0.0` |

Note: `aicg team` was restored as an active command for Task Team coverage and receipt validation; `aicg enrich` remains wired for brownfield enrichment workflows.

## 2. Root-level compatibility facades (`src/*.mjs`)

These 28 root-level modules are re-export-only compatibility facades kept for existing scripts and tests during the `0.x` cycle and scheduled for removal in `1.0.0`. New callers must import the canonical module entrypoints (`src/cli/`, `src/modules/<domain>/index.mjs`, `src/kernel/index.mjs`, `src/shared/index.mjs`, `src/catalogs/index.mjs`, `src/adapters/`).

| Root facade | Canonical target | Target removal |
| --- | --- | --- |
| `src/architecture-assessment.mjs` | `src/modules/architecture/assessment.mjs` | `1.0.0` |
| `src/architecture-policy.mjs` | `src/modules/architecture/policy.mjs` | `1.0.0` |
| `src/args.mjs` | `src/cli/args.mjs` | `1.0.0` |
| `src/assist.mjs` | `src/adapters/agents/assist.mjs` | `1.0.0` |
| `src/capability-harvest.mjs` | `src/modules/capabilities/harvest.mjs` | `1.0.0` |
| `src/checker.mjs` | `src/modules/governance/checker.mjs` | `1.0.0` |
| `src/cli.mjs` | `src/cli/main.mjs` | `1.0.0` |
| `src/commit-completion.mjs` | `src/modules/completion/service.mjs`, `task-approval.mjs`, `task-routing.mjs` | `1.0.0` |
| `src/constants.mjs` | `src/kernel/config/constants.mjs` | `1.0.0` |
| `src/doctor.mjs` | `src/modules/diagnostics/doctor.mjs` | `1.0.0` |
| `src/dynamic-team.mjs` | `src/modules/team/product-team-plan.mjs` | `1.0.0` |
| `src/evidence.mjs` | `src/modules/evidence/index.mjs` | `1.0.0` |
| `src/execution-plan.mjs` | `src/modules/governance/execution-plan.mjs` | `1.0.0` |
| `src/generator.mjs` | `src/modules/governance/compiler.mjs` | `1.0.0` |
| `src/intents.mjs` | `src/modules/requests/intents.mjs` | `1.0.0` |
| `src/managed-files.mjs` | `src/modules/governance/managed-files.mjs` | `1.0.0` |
| `src/preconditions.mjs` | `src/adapters/filesystem/repository-state.mjs` | `1.0.0` |
| `src/project-agent-team.mjs` | `src/modules/agent-team/index.mjs` | `1.0.0` |
| `src/project-assessment.mjs` | `src/modules/repository/assessment.mjs` | `1.0.0` |
| `src/prompts.mjs` | `src/cli/prompts.mjs` | `1.0.0` |
| `src/registry.mjs` | `src/catalogs/registry.mjs` | `1.0.0` |
| `src/release-acceptance.mjs` | `src/modules/release/acceptance.mjs` | `1.0.0` |
| `src/scanner.mjs` | `src/modules/repository/scanner.mjs` | `1.0.0` |
| `src/skill-discovery.mjs` | `src/modules/skills/index.mjs` | `1.0.0` |
| `src/team-recommendation.mjs` | `src/modules/team/project-recommendation.mjs` | `1.0.0` |
| `src/technical-standards.mjs` | `src/modules/standards/technical-standards.mjs`, `skill-quality.mjs` | `1.0.0` |
| `src/testing.mjs` | `src/modules/testing/index.mjs` | `1.0.0` |
| `src/utils.mjs` | `src/shared/hashing.mjs`, `paths.mjs`, `collections.mjs` | `1.0.0` |

## 3. Legacy configuration compatibility

- **`governanceFootprint: "preserve"`**: Existing repositories without an explicit `compact` migration retain the flat `preserve` layout across `sync`. Explicit `aicg sync . --prune` remains required for layout convergence.
- **`artifactLanguage: "bilingual"`**: Legacy configurations specifying `bilingual` remain readable and valid for `0.12.x`, while new guided onboarding offers only `en` (default) and `zh-CN`.
- **`governanceDepth` (legacy preset field)**: Normalized away during config preparation while rejecting unsupported values.

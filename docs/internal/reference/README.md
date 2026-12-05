# Reference map

The existing reference filenames remain stable because they are linked from the Skill, README, generated guidance, and external installations. They are organized here by responsibility rather than duplicated into a second documentation tree.

## Foundation

- `principles.md`
- `layers.md`
- `lifecycle.md`
- `memory-layer.md`
- `cross-platform.md`

## Delivery workflow

- [skill-setup.md](skill-setup.md) — initialization and optional capability curation.
- [skill-delivery.md](skill-delivery.md) — product-change routing, drafts and verification.
- [skill-maintenance.md](skill-maintenance.md) — ownership, context, specialists and repository checks.
- [skill-authoring.md](skill-authoring.md) — composable methods, conditional references and completion criteria.
- `initializer.md`
- `governance-refresh.md`
- `architecture-documentation.md`
- `interview-protocol.md`
- `gates-and-hooks.md`
- `harness.md`
- `templates.md`
- `release-acceptance.md`
- `certification-evidence.md`
- `continuous-skill-evolution.md`
- `capability-packs.md`
- `stack-skill-generation.md`

## Integrations

- `workflow-integrations.md`

## Product

- `product-architecture.md`
- `repository-family-and-project-conventions.md`
- `team-orchestration.md`
- `ui-selection.md`

## Companion standalone Skills (`https://github.com/yumarea`)

These standalone Agent Skills work outside AICG with zero CLI dependency and optionally connect to AICG commands via their own `references/aicg.md` adapters. AICG retains its built-in templates and generation contracts for backward compatibility.

- `https://github.com/yumarea/task-team` — subagent delegation and independent review (also bundled under `assets/skills/task-team/`).
- `https://github.com/yumarea/skill-authoring` — composable Skill authoring, splitting, and quality auditing.
- `https://github.com/yumarea/professional-testing` — schema-v2 test planning, minimal AI packets, and idempotent result ledgers.
- `https://github.com/yumarea/brownfield-onboarding` — evidence-backed understanding and documentation for existing codebases.
- `https://github.com/yumarea/release-acceptance` — risk-tiered release acceptance and escalation checks.
- `https://github.com/yumarea/project-memory` — repository-scoped behavioral memory (`docs/memory/INDEX.json` and 8-section module pages, distinct from cross-project `second-brain`).

## Repository self-governance

- `public-surface-hygiene.md`
- [deprecation-schedule.md](deprecation-schedule.md) — `1.0.0` removal targets for retired CLI commands, root `src/*.mjs` facades, and legacy configuration compatibility.

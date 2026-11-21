# Project Delivery Workflow

> This is the only delivery workflow document. Route the task first and load only selected capabilities; the sections below are not a mandatory pipeline.

Use `aicg route . --text "task"` to inspect conditional capabilities. L0 creates no artifacts; L1 uses targeted verification; L1.5 uses reproduction, root cause and regression; L2 defaults to BA, plan and module cases; UI adds product design; L3 or greenfield adds technical design. Use `aicg delivery prepare . --text "task" --scope MODULE --yes` to create missing drafts, then complete them from evidence.
Worktrees, commits, concurrent Agents and per-task double reviews are not defaults. Choose TDD and review depth from risk. Reference the single existing OpenSpec/native specification, plan and design authority.

After completing drafts, run `aicg delivery assess` with the same text, scope and paths to inspect placeholders, duplicate bodies, key sections and case references. Structural readiness does not prove business accuracy, executed tests or owner acceptance.

## Role model

- Every role is organised and added from the requirement content; no team is fixed in advance.
- Base roles: PM, BA, architect, frontend, backend, full-stack, design, test.
- Each base role has a short runbook under `docs/ai/agents/<role>.md`; read the matching one for required evidence, escalation and the completion gate.
- A specialised requirement (contracts, legal, finance, security) must add the matching specialist (for example a lawyer) to analyse the requirement with the BA; the specialist advises on business questions.
- Role participation is not a professional conclusion or a signature; a regulated outward conclusion still needs a qualified human.

## Flow

Use the final task level to select documents. L2 confirms requirements and plan in order. L3 confirms requirements, design, and plan in order. Confirm each document after generating it and before continuing. Skip a confirmation only when explicitly waived. L1 and L1.5 follow their lightweight flows.

### 1. Requirement analysis

Organise or add roles to the team from the requirement content, then branch:

- **Business behavior**: default to a lean BA covering outcome, actors, current/target flow, rules, scope, acceptance and owner questions. Existing projects document only the change delta.
- **Complete requirement**: analyse the content and check the requirement details item by item.

Ask only material scope, business, authority or cost questions; reuse confirmed information and settle routine implementation details. Keep unresolved decisions in `openQuestions`.

### 2. Page design

- Skip page design for work without a user interface. For websites, mobile apps and desktop apps, check for reusable guidelines, Storybook, tokens, components and screenshots. Reference an existing design system and bring conflicts to the owner.
- For a new project that needs page design and has no existing design system, produce three viewable homepage or main-screen previews by default. Use the same core tasks and representative content. Make the concepts distinct in information hierarchy, layout, navigation or interaction priorities. Check legibility and key entry points at the target device sizes.
- Replace the placeholders under `homepage-designs/` with actual design previews in `a.html`, `b.html` and `c.html`. Run `aicg delivery assess` with the same task text, scope and paths. Present all three previews and their trade-offs to the owner.
- After the owner explicitly chooses a direction, record it with `aicg delivery select-design` and run delivery preparation again to start implementation planning. Record the technical architecture approval separately. Keep preview drafts with design material.
- For an existing project without design specifications, extract a current baseline from the pages and code and record the evidence and gaps. Produce multiple options when the visual direction needs comparison.

### 3. Architect PK and development plan

The PM selects architecture review depth from task risk. L3, greenfield and new architecture decisions need technical design covering modules, interfaces, data, programming conventions, compatibility and rollback. Routine L2 work inherits existing design.
Architecture documentation and development standards share analysis. Existing projects use source and authoritative designs for system overview, module architecture and core business flow diagrams with evidence references. New projects derive these views, conventions and an implementation plan from user requirements. Markdown/Mermaid is the default source; add sequence, data and deployment views only when justified.
New projects present the concrete design for customer confirmation before application scaffolds, dependency installation, product/build/deployment configuration or implementation code. Structural readiness remains awaiting-customer-confirmation. Reuse existing approval-evidence and approve bindings to continue the current design; do not repeat approval for the same revision and scope, and reconfirm material changes. Records are operator-declared, not authenticated human identity or product acceptance.

- Bring only decisions that change requirements, approach or task boundaries to the owner; record routine decisions in the plan.
- Ensure the requirement and design are implementable, and produce the development plan.
- State module/file responsibilities, dependencies, commands and completion criteria in the single authoritative plan. Bind its summary into `planHash`; a plan change invalidates prior approval.

### 4. Task decomposition and development

The PM decomposes the plan and organises teams by task size:

- Keep granularity coarse; each team must deliver a complete capability.
- Teams may depend on each other and be sequenced accordingly.
- Never hand one very large requirement to a single team.
- After development, move to testing; synchronise the owning memory page for behaviour changes.

### 5. Testing

Before implementation, maintain stable module Case IDs with BA requirement/scenario references. Reuse actors, environments and data through schema-v2 `imports: [{path, sha256}]`. Shared-context changes require fresh case selection. Cover success, failure, boundary, abnormal, permission and applicable risk cases.
The PM assigns professional testers or real users to run functional testing and produces the final test report.

- Record automated, AI-simulated-human and real-user results separately.
- Record unrun cases as `NOT_RUN` and failures as `FAIL`; never report an unrun case as passing.

### 6. Repair

- **Non-business issues** that need no user confirmation: assign a team automatically, fix and retest.
- **Business issues**: wait for owner confirmation before repairing; never decide unilaterally.

## Task levels

The level comes from `aicg route` based on mutation, scope, risk and clarity, not intuition:

- `L0` read-only explanation, review or status: no flow state.
- `L1` low-risk local or non-production change: locate, edit, targeted verification.
- `L2` product behaviour, business contract or multi-module: implement and verify after requirement and plan approval.
- `L3` multi-surface, architecture, migration, external action or high consequence: implement and verify after requirement, design and plan approval.

## State and evidence

- Project flow state: `.ai-governance/state/flow-state.json`; delivery loop state: `.ai-governance/state/delivery-loop.json`. The tool writes only the empty baseline; the executing side owns it afterwards.
- Levels and gates: `.ai-governance/state/task-routing-policy.json` and `aicg route`.
- A ledger records declarations and evidence references, not execution or certification.

## Definition of done

- Every open requirement, design and plan question has owner confirmation.
- Development is complete, the repository verification commands the task needs were run, and a test report is saved.
- Behaviour changes synchronised the owning memory page; unconfirmed content stays `unverified` or a gap.
- Run `aicg complete` once before delivery.

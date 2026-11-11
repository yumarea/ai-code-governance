# Standalone task teams

The chat host coordinates task teams and returns the result. The CLI checks the plan and review receipt offline. The separate `teamScope: "human"` format remains available for repository staffing advice.

## Trigger and delegate

The main assistant owns every request and selects the smallest useful set of roles. Handle simple questions and tightly scoped tasks directly. Start this workflow automatically in AICG-managed projects or where the user has enabled it in client instructions when the task has substantial independent workstreams or a material decision across specialties. Reassess if the scope grows. The staffing decision is separate from project change-risk levels. Keep all applicable project approvals and verification in place.

An explicit request for AICG Team or `组队：<任务>` also starts the workflow. Standalone `组队` uses the current deliverable. Ask what to deliver only if there is none. Handle questions and quoted examples about the command directly. Honor a user request for solo execution. If the configured client cannot delegate or run a separate reviewer, report the limitation. Child agents work only on their assignments.

Use a permitted writable task folder for the CLI plan, answer, and receipt. For a read-only project or a chat without a workspace, use a separate writable scratch folder if the host allows it. If the host provides no writable location, continue any permitted delegation and review in the chat and report that the CLI receipt could not be checked.

## Show who did the work

- Open the first substantive reply and the final answer with the main assistant's active roles and why they were used. Use `Active roles: role (reason)` or `当前角色：角色（原因）` in the answer's language. Use a readable role title alongside any project role ID. For a direct answer, this line is enough.
- Name each execution or review subagent for its actual assignment when the host lets you set a task name, such as `cost_analyst` or `independent_reviewer`. When the host supplies its own visible nickname, pair it with the readable role, such as `Cost analyst (Raman)`. Tell the user that pairing once the subagent is started and the name is available.
- In the final answer, briefly name the subagents that actually contributed, describe their work, and identify any independent reviewer separately. If a subagent has no visible nickname, use its role-based task name or title. List work done by the main assistant under its own role. Keep raw host IDs in the receipt.

## From request to assignments

1. Keep the original request verbatim as `brief`. Extract each explicit deliverable, constraint, and decision the answer must address. Give each its own ID, a verbatim quote, and an observable acceptance criterion. Compare the resulting list with the whole request. If source material or a decision is essential and unavailable, surface the gap. An assumption is not evidence.
2. Give each requirement exactly one owner. Choose the smallest useful set of roles and explain why each suits its work. Keep the reviewer out of execution and writing. Use a specialist source or qualified human when the requested conclusion requires one.
3. Save the plan as a project-relative JSON file and run `aicg team . --config team-plan.json --json`. For a project-local installation, use `npm exec --call "aicg team . --config team-plan.json --json"` and wrap subsequent team commands the same way to use the installed binary without package resolution. Pass a scratch folder's path to the installed CLI from the project root. The CLI returns `ready-for-host`, a `planDigest`, role packets, and the review scope. Verify role fit before dispatch.

For example, a user asks for a comparison and a recommendation. The two workstreams can be combined when the same evidence supports both, or separated when the recommendation needs a different decision framework.

```json
{
  "schemaVersion": 1,
  "teamScope": "task",
  "brief": "Compare the three venue quotes and recommend one within the 5,000 budget.",
  "requirements": [
    {"id":"compare","quote":"Compare the three venue quotes","acceptance":"Compare all three on total cost and material inclusions, citing each quote."},
    {"id":"recommend","quote":"recommend one within the 5,000 budget","acceptance":"Name one eligible venue, its total, and the reason for choosing it, or explain why none qualifies."}
  ],
  "assignments": [
    {"id":"venue-evaluator","title":"Venue quote evaluator","fit":"Normalizes the quotes and applies the spending cap to a single recommendation.","requirementIds":["compare","recommend"]}
  ]
}
```

## Execute, review, and deliver

1. On the complex path, spawn execution subagents with fresh contexts and self-contained packets. The coordinator may retain tightly coupled work and must honor explicit requests to delegate or review separately. Keep the returned work and real host actor IDs. Combine the work into the requested artifact and a local UTF-8 answer file with enough detail to check each requirement.
2. After synthesis, start a fresh reviewer that did not take part in execution or writing. Give it the **original brief, plan, sources, and integrated answer**. It checks omissions, role fit, evidence, and each acceptance criterion. An existing project review may count if it meets those same conditions. Record failures and blockers. Fix material findings and have the reviewer check the changed answer before updating the receipt.
3. Store the receipt as project-relative JSON and run `aicg team . --config team-plan.json --evidence team-receipt.json --enforce --json`. Use the exact `planDigest` from the CLI and the SHA-256 of the reviewed answer bytes. `delivery-checked` means the recorded checks and current answer passed the structural gate. `incomplete` includes missing or failing checks, missing contributions, open issues, and claimed separate review using an author or contributor ID. `review-limited` means all recorded checks passed in the same context. With `--enforce`, both of these latter statuses exit 1. A stale digest or malformed input exits 2.
4. Deliver the reviewed version. If you summarize it in chat, link the reviewed artifact and keep the summary within its findings. Fix recoverable gaps first. State any unresolved item and its effect on the answer. If the only limitation is review in the same context, deliver the work and identify that review limit.

A receipt for the venue example has the following shape. Fill in the digest values and quote the actual answer. Record actual host identifiers. For a failing or blocked check use `"status": "fail"` or `"status": "blocked"` and a `reason` instead of an excerpt. Put omissions that do not map to an existing ID in `openIssues`.

```json
{
  "schemaVersion": 1,
  "planDigest": "<digest from plan>",
  "answerPath": "answer.md",
  "answerSha256": "<SHA-256 of the reviewed answer bytes>",
  "answerAuthorId": "host-1",
  "contributors": [{"roleId":"venue-evaluator","actorId":"host-1"}],
  "review": {
    "actorId": "review-context-2",
    "mode": "separate-context",
    "roleChecks": [{"roleId":"venue-evaluator","status":"pass"}],
    "requirementChecks": [
      {"requirementId":"compare","status":"pass","excerpt":"North Hall: 4,600 with seating and AV. East Room: 4,900 with seating only. South Loft: 5,500 with seating and AV."},
      {"requirementId":"recommend","status":"pass","excerpt":"Choose North Hall at 4,600."}
    ],
    "openIssues": []
  }
}
```

The CLI checks exact source quotes, assignment coverage, receipt IDs, answer excerpts, and current digests. The host and reviewer assess role fit, source accuracy, and actor identity. If actor IDs are paths containing `/`, use a consistent reversible encoding for all actor IDs in the receipt, such as `host:` plus unpadded base64url of each UTF-8 ID. Plan and receipt checks are read-only. Keep task files together in a task folder and follow the workspace's rules for working notes.

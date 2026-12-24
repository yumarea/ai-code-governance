# Compare two runs

Run `aicg evaluation compare . --base before.json --candidate after.json --json --enforce` with two repository-relative files. This reads observations without running project commands or sending telemetry. Keep the input data, task definitions, host, measurement method and expected decisions fixed across builds.

```json
{
  "schemaVersion": 1,
  "build": "before",
  "suite": "dispatch-v1",
  "tokenSource": "client-total",
  "tasks": [
    {"id":"retry-1","expected":"pass","actual":"pass","elapsedMs":1520,"tokens":721,"manualLines":0,"manualMs":0,"fallback":false},
    {"id":"duplicate-1","expected":"fail","actual":"fail","elapsedMs":1820,"tokens":834,"manualLines":0,"manualMs":0,"fallback":false}
  ]
}
```

Use a unique ID per task and repetition, with the same ID and expected pass or fail on both sides. An actual value of `not-run` prevents a favorable verdict. Record elapsed time, token usage, manually edited governance lines and time spent on manual governance, and whether the run needed a fallback. Supply measured values only. Do not mix client usage with counts of terminal output tokens. Compare one measurement source at a time.

A missed rejection is a miss. An incorrect rejection is a false block. Compare returns each pair and flags increased costs, fallbacks and remaining errors for review. With enforcement, a relative win requires all candidate decisions correct and no new fallbacks, all tasks run, strictly lower total tokens and elapsed time, and no increase in total manual work. This does not demonstrate real-world acceptance, nor authenticate operator measurements.

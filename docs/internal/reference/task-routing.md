# Task routing boundaries

Task routing combines text intent, changed paths, and applicable project risk signals. The
final level is the highest applicable floor; a path override does not suppress other rules.

`taskRouting.securityPathLevel` defaults to `L3`. A project may explicitly configure `L2`
through the managed configuration workflow. Routing, work-unit planning, and completion
require that lowering decision to match the recorded configuration and its manifest hash.
Unrecorded edits, invalid manifest provenance, and linked configuration paths are rejected.
Use the existing configuration approval or baseline recovery workflow to change the decision.

The override applies only to security path tokens such as `auth`, `authorization`,
`permission`, and `tenant`. Payment and billing paths retain an `L3` floor, including paths
that also match a security token. Migration, infrastructure, security fixtures, and other
independent risk rules retain their existing floors. Security review evidence is still
required for the lightweight security route. Its warning reports both the configured path
floor and the final route, which can remain `L3` because of wording or other paths.

English security prose uses token boundaries: `ACL` is a signal, while `Oracle` is not.
Chinese deployment management UI descriptions such as `修改模型部署管理页面` are ordinary
feature descriptions. Execution wording, runtime targets, and deployment scripts or
configuration still indicate high-consequence work. Path evidence can independently raise
the level regardless of how the task is worded.

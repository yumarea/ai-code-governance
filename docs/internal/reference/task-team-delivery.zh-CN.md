# Task Team Skill

[独立 task-team Skill](../../../assets/skills/task-team/SKILL.md) 包含自动组队规则、
任务分派、独立审核流程和模板。项目初始化或同步后，可在
`docs/ai/skills/task-team/SKILL.md` 读取。通过 CLI 查看本指南时，末尾会显示包内 Skill 的路径。

按任务本身判断。任务有一定复杂度，或分工、独立复核能明显提高效率或质量时，自动进入团队流程。明确要求组队或独立子智能体评审也可以启动。说「组队：<任务>」可以启动新任务，单独说「组队」则使用当前交付任务。

[AICG 校验说明](../../../assets/skills/task-team/references/aicg.md) 说明如何选用
`aicg team` 校验任务计划和回执。客户端负责调度，独立审核者负责检查交付内容。

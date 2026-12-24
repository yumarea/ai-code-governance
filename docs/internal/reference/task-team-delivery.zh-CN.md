# Task Team Skill

[独立 task-team Skill](https://github.com/yumarea/task-team) 包含自动组队规则、
任务分派、独立审核流程和模板。AICG 与配套 Skill 保持完全独立，不会在项目内静态拷贝副本；
只要本地（项目内或客户端用户级目录如 `~/.agents/skills/task-team`）已安装，AICG 就会在运行时动态发现并输出其路径。

按任务本身判断。任务有一定复杂度，或分工、独立复核能明显提高效率或质量时，自动进入团队流程。明确要求组队或独立子智能体评审也可以启动。说「组队：<任务>」可以启动新任务，单独说「组队」则使用当前交付任务。

`task-team` 自带的 `references/aicg.md` 说明了如何选用 `aicg team` 校验任务计划和回执。客户端负责调度，独立审核者负责检查交付内容。

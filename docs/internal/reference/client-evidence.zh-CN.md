# 客户端自报证据工作流

`aicg client verify` 保存用户提供的客户端观察记录，并绑定单个客户端、运行表面、正典路径、投影路径、模板版本和当前文件内容。它不启动客户端，不执行 `probe.command`，也不能确认用户描述的结果确实发生过。

先运行 `aicg check . --json`，从 `.ai-governance/manifest.json` 选择目标投影。由操作者实际运行客户端并保留输出，再创建仓库内的 JSON，例如 `evidence/copilot.json`：

```json
{
  "schemaVersion": 1,
  "clientId": "github-copilot",
  "surface": "repository-instructions",
  "canonicalPath": "AGENTS.md",
  "projectionPath": ".github/copilot-instructions.md",
  "probe": { "command": "填写实际使用的客户端操作或命令" },
  "observations": [
    { "check": "entrypoint-load", "result": "pass", "detail": "填写实际观察结果和保留的输出位置" }
  ]
}
```

先预览，再保存：

```sh
aicg client verify . --client github-copilot --projection .github/copilot-instructions.md --evidence evidence/copilot.json --dry-run --json
aicg client verify . --client github-copilot --projection .github/copilot-instructions.md --evidence evidence/copilot.json --yes --json
aicg check . --json
```

缺失、格式错误、路径不匹配或包含失败观察的记录会被拒绝。失败运行应另行保留，不会被转换成成功。正典受管内容或投影发生漂移时，应先审查并同步再记录。

回执继续保存在 `.ai-governance/state/client-runtime-verifications.json`，新增 `evidenceKind: "self-reported"` 标记。`selfReportedCoverage` 显示每个投影、已记录数 `recorded`、总数 `total`，以及 `none`、`partial`、`complete` 状态。同一运行表面的多个投影分别保留；重复记录同一个投影会替换其旧回执。证据、正典文件（包括用户备注）、投影内容或模板变化后，该记录不再计入覆盖；记录也会在 90 天后过期。缺少准确身份及内容绑定的旧回执不计入覆盖。

即使自报证据覆盖全部投影，`runtimeVerified` 仍为 `false`，`realClientVerified` 仍为 `unverified`。当前没有独立观察真实客户端执行的实现。结构检查 `checked` 与这些状态分开报告。

保存使用独占 `.lock` 和原子替换。并发写入遇到锁时会明确失败，等待另一写入完成后重试；替换失败保留原 JSON，不输出成功。进程中断后，先确认没有写入者，再移除遗留锁并重试。证据、正典、投影和回执路径的符号链接及其祖先链接均被拒绝。这是普通仓库操作的路径保护，不是对恶意并发替换目录的进程隔离。

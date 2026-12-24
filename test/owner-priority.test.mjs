import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { scanProject } from '../src/scanner.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';

test('host guidance honors an explicit decision without converting a commit into acceptance', () => {
  for (const file of ['SKILL.md', 'AGENTS.md', 'docs/internal/reference/skill-delivery.md']) {
    const text = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.match(text, /takes precedence over AICG/);
    assert.match(text, /at most once|at most one warning/);
    assert.match(text, /without asking again|without another question/);
    assert.match(text, /local commit/);
    assert.match(text, /push (and|or) release/i);
  }
});

for (const artifactLanguage of ['zh-CN', 'en']) {
  test('the entrypoint and always rule retain user priority across sync in ' + artifactLanguage, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-priority-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, 'AGENTS.md');
    fs.writeFileSync(file, '# Workspace notes\n');
    const scan = scanProject(root);
    const config = { ...defaultConfig(scan), clients: ['codex'], artifactLanguage };
    const zh = artifactLanguage === 'zh-CN';
    const render = () => applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
    render();
    const first = fs.readFileSync(file, 'utf8');
    assert.match(first, /# Workspace notes/);
    assert.match(first, zh ? /用户最新明确要求优先于 AICG/ : /user instructions override AICG/);
    assert.match(first, zh ? /同一操作和范围.*最多提示一次.*确认后立即执行.*不再追问/ : /at most once per action and scope.*confirmation proceed without asking again/);
    assert.match(first, zh ? /检查未通过.*本地提交.*推送、发布/ : /failed checks.*local commit.*no push or release/);
    const always = fs.readFileSync(path.join(root, buildArtifacts(config, scan).find(item => item.path.endsWith('/00_always.mdc')).path), 'utf8');
    assert.match(always, zh ? /最多提示一次，确认后执行/ : /at most once and act on confirmation/);
    render();
    assert.equal(fs.readFileSync(file, 'utf8'), first);
  });
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { scanProject } from '../src/scanner.mjs';

test('every generated governance depth projects role disclosure into the ordinary conversation context', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-role-disclosure-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);

  for (const artifactLanguage of ['en', 'zh-CN']) {
    for (const governanceDepth of ['minimal', 'standard', 'complete']) {
      const config = { ...defaultConfig(scan), artifactLanguage, governanceDepth, clients: ['codex'] };
      const artifacts = buildArtifacts(config, scan);
      const entry = artifacts.find((artifact) => artifact.path === 'AGENTS.md')?.content;
      const always = artifacts.find((artifact) => artifact.path.endsWith('00_always.mdc'))?.content;
      assert.ok(entry && always, `${artifactLanguage}/${governanceDepth}: ordinary context is complete`);
      if (artifactLanguage === 'zh-CN') {
        assert.match(entry, /每轮.*首条实质回复和最终答复.*角色.*原因/);
        assert.match(always, /每轮.*首条实质回复和最终答复.*角色.*原因/);
        assert.match(entry, /首行.*当前角色：.*（原因）/);
        assert.match(always, /首行.*当前角色：.*（原因）/);
        assert.match(entry, /角色变化.*继续回复前/);
        assert.match(entry, /不代表.*真人.*审核/);
        assert.match(entry, /一词短答.*适用/);
        assert.match(always, /一词短答.*适用/);
      } else {
        for (const prose of [entry, always]) {
          assert.match(prose, /each turn.*first substantive reply and final answer/i);
          assert.match(prose, /start.*Active roles:.*\(reason\)/i);
          assert.match(prose, /repeat after role changes/i);
          assert.match(prose, /no human review/i);
          assert.match(prose, /one-word requests/i);
        }
      }
    }
  }
});

test('the AICG Skill instructs the assistant to disclose actual roles on each turn', () => {
  const skill = fs.readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /every user turn.*first substantive reply and the final answer.*active role.*why/i);
  assert.match(skill, /Start with.*Active roles:.*\(reason\)/i);
  assert.match(skill, /当前角色：.*（原因）/);
  assert.match(skill, /role changes.*before continuing/i);
  assert.match(skill, /no human review/i);
  assert.match(skill, /even for a one-word request/i);
});

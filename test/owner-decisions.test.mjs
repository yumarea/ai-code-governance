import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { semanticAssessment } from './helpers/task-assessment.mjs';
import { scanProject } from '../src/scanner.mjs';

const cli = path.resolve('bin/aicg.js');
const scope = 'SAMPLE';
const webPaths = 'apps/web,apps/server';
const planPath = 'docs/changes/SAMPLE/development-plan.md';

function fixture(t, lifecycle = 'greenfield', options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-owner-choice-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), interactionLanguage: 'zh-CN', ...options,
    initialization: { lifecycle, source: 'config', existingCodeStrategy: lifecycle === 'existing' ? 'keep-existing' : null } };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  return root;
}

function run(root, args, exit = 0) {
  const text = args[args.indexOf('--text') + 1];
  const assessment = 'assessment.json';
  fs.writeFileSync(path.join(root, assessment), JSON.stringify(semanticAssessment(text, {
    uiImpact: text === 'Implement notification preferences' ? 'no' : 'yes',
  })));
  const result = spawnSync(process.execPath, [cli, ...args, '--assessment', assessment], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, exit, result.stderr || result.stdout);
  return result.stdout;
}

function delivery(root, name, text, flags = [], exit = 0) {
  return JSON.parse(run(root, ['delivery', name, '.', '--scope', scope, '--text', text, ...flags], exit));
}

function write(root, filename, source) {
  const target = path.join(root, filename);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source);
}

test('explicit style and layout stage one preview without asking for alternatives', (t) => {
  const root = fixture(t);
  const text = '开发新网站，按照简约浅色风格设计，布局：左侧导航加双栏正文。技术栈：React、Node.js、MongoDB。';
  const route = JSON.parse(run(root, ['route', '.', '--text', text, '--paths', webPaths, '--json'])).delivery;
  assert.deepEqual(route.homepageDesignDimensions, {
    style: { status: 'fixed', value: '简约浅色' },
    layout: { status: 'fixed', value: '左侧导航加双栏正文' },
  });
  assert.equal(route.ownerDecisionProposals, undefined);
  assert.equal(route.homepageDesignRequired, undefined);
  const draft = delivery(root, 'prepare', text, ['--paths', webPaths, '--yes']);
  assert.equal(draft.ownerDecisions.status, 'not-needed');
  assert.equal(draft.files.filter(({ id }) => id === 'visual-preview').length, 1);
  assert.equal(draft.files.some(({ id }) => id.startsWith('homepage-design-')), false);
  assert.equal(fs.existsSync(path.join(root, planPath)), true);
});

test('only unresolved visual dimensions compete and an explicit change invalidates the previous choice', (t) => {
  const root = fixture(t);
  const text = '设计一个网站。布局：保留 B 版日程时间轴。';
  const drafts = delivery(root, 'prepare', text, ['--yes']);
  assert.equal(drafts.planningReadiness, 'blocked-on-homepage-design');
  assert.deepEqual(drafts.delivery.homepageDesignDimensions.layout, { status: 'fixed', value: '保留 B 版日程时间轴' });
  assert.equal(drafts.delivery.homepageDesignDimensions.style.status, 'open');
  for (const candidate of drafts.homepageDesign.candidates) {
    write(root, candidate.path, `<!doctype html><html><main>Timeline with visual direction ${candidate.choice}</main></html>`);
  }
  const review = delivery(root, 'assess', text);
  const picked = delivery(root, 'select-design', text, ['--choice', 'b', '--approve', review.homepageDesign.digest]);
  assert.equal(picked.planningReadiness, 'ready-for-planning');
  const changed = delivery(root, 'assess', '设计一个网站。布局：双栏侧边导航。', ['--enforce'], 1);
  assert.equal(changed.homepageDesign.status, 'selection-stale');

  const specifiedTheme = JSON.parse(run(root, ['route', '.', '--text', '设计一个网站，按照浅色极简风格设计。', '--json'])).delivery;
  assert.equal(specifiedTheme.homepageDesignDimensions.style.value, '浅色极简');
  assert.equal(specifiedTheme.homepageDesignDimensions.layout.status, 'open');
  const competingThemes = JSON.parse(run(root, ['route', '.', '--text', '设计一个网站，风格：极简或深色。', '--json'])).delivery;
  assert.equal(competingThemes.homepageDesignDimensions.style.status, 'open');
});

test('partial stack requests expose only unresolved technology choices and retain each explicit pick', (t) => {
  const root = fixture(t);
  const text = '开发 Web 应用和后端 API，前端用 React；后端考虑 Node.js 或 Python；需要数据库持久化。';
  const flags = ['--paths', webPaths];
  const prepared = delivery(root, 'prepare', text, [...flags, '--yes']);
  assert.deepEqual(prepared.ownerDecisions.pending.map(({ id }) => id), ['backend-stack', 'database']);
  assert.equal(prepared.planningReadiness, 'blocked-on-owner-decisions');
  assert.equal(fs.existsSync(path.join(root, planPath)), false);
  const handoff = run(root, ['handoff', '.', '--scope', scope, '--text', text, ...flags, '--locale', 'zh-CN']);
  assert.match(handoff, /后端采用哪种技术/);
  assert.match(handoff, /应用数据采用什么存储/);
  assert.match(handoff, /Python/);
  assert.doesNotMatch(handoff, /Web 前端采用哪种技术/);
  const [backend, database] = prepared.ownerDecisions.pending;
  assert.deepEqual(backend.options.map(({ id }) => id), ['node', 'python']);
  const pickedBackend = delivery(root, 'choose', text, [...flags, '--id', backend.id, '--choice', 'node', '--approve', backend.digest]);
  assert.deepEqual(pickedBackend.ownerDecisions.pending.map(({ id }) => id), ['database']);
  assert.equal(pickedBackend.planningReadiness, 'blocked-on-owner-decisions');
  const pickedBoth = delivery(root, 'choose', text, [...flags, '--id', database.id, '--choice', 'postgresql', '--approve', database.digest]);
  assert.equal(pickedBoth.ownerDecisions.status, 'selected');
  assert.equal(pickedBoth.planningReadiness, 'blocked-on-homepage-design');
  const retry = delivery(root, 'assess', text, [...flags, '--enforce'], 1);
  assert.equal(retry.ownerDecisions.decisions[0].selection.choice, 'node');
  assert.equal(retry.ownerDecisions.decisions[1].selection.choice, 'postgresql');
});

test('project-authored decisions block dependent planning, and stale options invalidate only that selection', (t) => {
  const root = fixture(t, 'existing');
  const text = 'Implement notification preferences';
  const first = { id: 'delivery-time', question: 'When are reminders sent?', recommendation: 'instant', options: [
    { id: 'instant', label: 'Immediately', tradeoff: 'Timely but interrupts active work.' },
    { id: 'digest', label: 'Once daily', tradeoff: 'Fewer interruptions with delayed updates.' },
  ] };
  const second = { id: 'recipient', question: 'Who receives reminders?', options: [
    { id: 'owner', label: 'Task owner', tradeoff: 'Reminders reach the accountable person.' },
    { id: 'team', label: 'Team', tradeoff: 'Shared awareness with a larger recipient list.' },
  ] };
  const record = () => write(root, 'docs/changes/SAMPLE/owner-decisions.json', JSON.stringify({ schemaVersion: 1, decisions: [first, second] }));
  record();
  const waiting = delivery(root, 'assess', text, ['--enforce'], 1);
  assert.equal(waiting.implementationReadiness, 'blocked-on-owner-decisions');
  assert.equal(waiting.ownerDecisions.decisions[0].selection, null, 'recommendation alone does not select');
  for (const item of waiting.ownerDecisions.pending) {
    delivery(root, 'choose', text, ['--id', item.id, '--choice', item.options[0].id, '--approve', item.digest]);
  }
  const ready = delivery(root, 'prepare', text, ['--yes']);
  assert.equal(ready.planningReadiness, 'ready-for-planning');
  assert.match(fs.readFileSync(path.join(root, planPath), 'utf8'), /Immediately/);

  first.options[0].tradeoff = 'Send only during working hours.';
  record();
  const stale = delivery(root, 'assess', text, ['--enforce'], 1);
  assert.deepEqual(stale.ownerDecisions.pending.map(({ id }) => id), ['delivery-time']);
  assert.equal(stale.ownerDecisions.pending[0].status, 'selection-stale');
  assert.equal(stale.ownerDecisions.decisions[1].selection.choice, 'owner');
  assert.equal(stale.artifacts.some(({ id }) => id === 'development-plan'), false);
  assert.equal(fs.existsSync(path.join(root, planPath)), true, 'existing draft is retained');
});

test('recorded stack or mature project evidence avoids reopening technology selections', (t) => {
  const root = fixture(t, 'greenfield', {
    stacks: ['frontend-react', 'backend-node'],
    domainConstraints: ['Use MongoDB for application storage.'],
  });
  const text = '开发 Web 应用和后端 API，需要数据库持久化。';
  const route = JSON.parse(run(root, ['route', '.', '--text', text, '--paths', webPaths, '--json']));
  assert.equal(route.delivery.ownerDecisionProposals, undefined);
});


test('natural-language declarations, exclusions and alternatives remain distinct', (t) => {
  const root = fixture(t);
  const route = (text) => JSON.parse(run(root, ['route', '.', '--text', text, '--json'])).delivery;
  for (const text of [
    'Build a web app with React, Node.js and MongoDB.',
    'Build a desktop app with Electron.',
    'Build a web application. Frontend: React. Backend: Node.js. Database: MongoDB.',
  ]) assert.equal(route(text).ownerDecisionProposals, undefined, text);

  const staticSite = route('开发纯静态网站，不需要后端或数据库，采用极简风格设计。');
  assert.deepEqual(staticSite.ownerDecisionProposals.map(({ id }) => id), ['frontend-stack']);
  assert.equal(staticSite.homepageDesignDimensions.style.value, '极简');
  const exclusion = route('开发 Web 网站和后端 API。后端不要 Java。');
  assert.deepEqual(exclusion.ownerDecisionProposals.find(({ id }) => id === 'backend-stack').options.map(({ id }) => id), ['node', 'python']);
  for (const text of ['开发 Web 应用，需要数据库。数据库不要 MongoDB。', 'Build a web UI with a database, without MongoDB.']) {
    assert.deepEqual(route(text).ownerDecisionProposals.find(({ id }) => id === 'database').options.map(({ id }) => id), ['sqlite', 'postgresql']);
  }
  assert.equal(route('Create a website in a minimal style with search.').homepageDesignDimensions.style.value, 'minimal');
  assert.equal(route('设计一个网站。必须按深色简约的风格来设计。').homepageDesignDimensions.style.value, '深色简约');
  assert.equal(route('设计一个网站。风格：简约。风格：改为深色。').homepageDesignDimensions.style.value, '深色');
  assert.equal(route('设计一个网站。推荐按照深色风格设计。').homepageDesignDimensions.style.status, 'open');
  assert.equal(route('设计一个网站。我倾向使用简约风格设计。候选布局：左侧导航。').homepageDesignDimensions.layout.status, 'open');
  const layoutOnly = route('设计一个网站。请沿用项目已确认的 B 版布局并做三款主题。');
  assert.equal(layoutOnly.homepageDesignDimensions.layout.value, '项目已确认的 B 版');
  assert.equal(layoutOnly.homepageDesignDimensions.style.status, 'open');
  const delegated = route('设计一个网站。风格：由你决定。布局：时间轴加双栏。');
  assert.equal(delegated.homepageDesignDimensions.style.status, 'delegated');
  assert.equal(delegated.homepageDesignRequired, undefined);
  const paletteOnly = route('设计一个网站。配色：蓝色。布局：时间轴加双栏。');
  assert.equal(paletteOnly.homepageDesignDimensions.style.status, 'open');
  assert.equal(paletteOnly.homepageDesignRequired, true);
});

test('platform selection exposes only its follow-up stack choices', (t) => {
  const root = fixture(t);
  const text = '开发一个小型应用';
  const before = delivery(root, 'prepare', text, ['--yes']);
  assert.deepEqual(before.ownerDecisions.pending.map(({ id }) => id), ['target-platform']);
  const [platform] = before.ownerDecisions.pending;
  const after = delivery(root, 'choose', text, ['--id', platform.id, '--choice', 'web', '--approve', platform.digest]);
  assert.deepEqual(after.ownerDecisions.pending.map(({ id }) => id), ['frontend-stack']);
  const next = delivery(root, 'choose', text, ['--id', after.ownerDecisions.pending[0].id, '--choice', 'vue',
    '--approve', after.ownerDecisions.pending[0].digest]);
  assert.equal(next.ownerDecisions.status, 'selected');
  assert.equal(next.planningReadiness, 'blocked-on-homepage-design');
  const changed = delivery(root, 'choose', text, ['--id', platform.id, '--choice', 'mobile', '--approve', platform.digest]);
  assert.deepEqual(changed.ownerDecisions.pending.map(({ id }) => id), ['mobile-stack']);
  assert.equal(changed.ownerDecisions.decisions.some(({ id }) => id === 'frontend-stack'), false);
});

test('selection actions cannot mutate state without the current host semantic assessment', (t) => {
  const root = fixture(t);
  for (const [action, flags] of [['choose', ['--id', 'frontend-stack', '--choice', 'react']], ['select-design', ['--choice', 'a']]]) {
    const output = spawnSync(process.execPath, [cli, 'delivery', action, '.', '--scope', scope,
      '--text', 'Build a new website', '--approve', 'a'.repeat(64), ...flags], { cwd: root, encoding: 'utf8' });
    assert.equal(output.status, 2, output.stderr);
    assert.match(output.stderr, /Host semantic interpretation is required/);
  }
  assert.equal(fs.existsSync(path.join(root, '.ai-governance/state/homepage-design.json')), false);
  assert.equal(fs.existsSync(path.join(root, '.ai-governance/state/owner-decisions')), false);
});

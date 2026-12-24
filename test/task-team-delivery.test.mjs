import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/aicg.js', import.meta.url));
const purchase = {
  schemaVersion: 1,
  teamScope: 'task',
  brief: 'Compare all three quotes and recommend a supplier within 5,000.',
  requirements: [
    { id: 'comparison', quote: 'Compare all three quotes', acceptance: 'Compare all three totals and material inclusions.' },
    { id: 'recommendation', quote: 'recommend a supplier within 5,000', acceptance: 'Name the supplier, its total, and the tradeoff.' },
  ],
  assignments: [
    { id: 'quote-analyst', title: 'Quote analyst', fit: 'Normalize competing quotes before comparison.', requirementIds: ['comparison'] },
    { id: 'sourcing-adviser', title: 'Sourcing adviser', fit: 'Compare eligible offers and explain the tradeoff against the spending cap.', requirementIds: ['recommendation'] },
  ],
};
const workshop = {
  schemaVersion: 1,
  teamScope: 'task',
  brief: 'Draft a 45-minute agenda for an onboarding workshop.',
  requirements: [
    { id: 'agenda', quote: 'Draft a 45-minute agenda', acceptance: 'List segments, timings, and activity instructions totaling 45 minutes.' },
  ],
  assignments: [
    { id: 'facilitator', title: 'Workshop facilitator', fit: 'Timebox onboarding activities and specify instructions for each segment.', requirementIds: ['agenda'] },
  ],
};

function setup(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-team-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (filename, contents) => fs.writeFileSync(path.join(root, filename), contents);
  const json = (filename, value) => write(filename, JSON.stringify(value));
  const run = (...args) => spawnSync(process.execPath, [cli, 'team', root, '--config', 'plan.json', '--json', ...args], { encoding: 'utf8' });
  const plan = (input) => {
    json('plan.json', input);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return JSON.parse(result.stdout);
  };
  return { root, write, json, run, plan };
}

test('the team guide resolves local task-team dynamically when present and degrades gracefully when absent', (context) => {
  const { root } = setup(context);
  const homeWithSkill = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-team-home-'));
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-team-empty-'));
  context.after(() => {
    fs.rmSync(homeWithSkill, { recursive: true, force: true });
    fs.rmSync(emptyHome, { recursive: true, force: true });
  });
  const localSkill = path.join(homeWithSkill, '.agents/skills/task-team/SKILL.md');
  fs.mkdirSync(path.dirname(localSkill), { recursive: true });
  fs.writeFileSync(localSkill, '---\nname: task-team\ndescription: Standalone team skill.\n---\n# Task Team\n');

  const guide = (homeDir, ...args) => spawnSync(process.execPath, [cli, 'team', '--guide', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir },
  });
  const english = guide(homeWithSkill);
  const chinese = guide(homeWithSkill, '--locale', 'zh-CN');
  assert.equal(english.status, 0, english.stderr);
  assert.equal(chinese.status, 0, chinese.stderr);
  assert.match(english.stdout, /Say `组队：<task>`/);
  assert.match(chinese.stdout, /自动组队/);
  for (const result of [english, chinese]) {
    assert.equal(result.stdout.trimEnd().split('\n').at(-1), localSkill);
  }
  const missingEnglish = guide(emptyHome);
  const missingChinese = guide(emptyHome, '--locale', 'zh-CN');
  assert.equal(missingEnglish.status, 0, missingEnglish.stderr);
  assert.equal(missingChinese.status, 0, missingChinese.stderr);
  assert.match(missingEnglish.stdout, /not installed locally/i);
  assert.match(missingChinese.stdout, /本地未安装/);
  assert.equal(guide(emptyHome, '--config', 'missing.json').status, 2);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('task teams in a plain folder select only host-proposed roles grounded in the specific deliverable', (context) => {
  const { root, plan } = setup(context);
  const sourcingPlan = plan(purchase);
  assert.equal(sourcingPlan.status, 'ready-for-host');
  assert.deepEqual(sourcingPlan.packets.map(({ roleId, requirements }) => [roleId, requirements.map(({ id }) => id)]), [
    ['quote-analyst', ['comparison']],
    ['sourcing-adviser', ['recommendation']],
  ]);
  assert.equal(sourcingPlan.reviewRole.id, 'delivery-reviewer');
  assert.equal(plan(purchase).planDigest, sourcingPlan.planDigest);
  const workshopPlan = plan(workshop);
  assert.deepEqual(workshopPlan.packets.map(({ roleId }) => roleId), ['facilitator']);
  assert.notEqual(workshopPlan.planDigest, sourcingPlan.planDigest);
  assert.deepEqual(fs.readdirSync(root), ['plan.json']);
});

test('task teams reject invented source quotes, missing or duplicate ownership, and fake review assignments before execution', (context) => {
  const { json, run } = setup(context);
  const cases = [
    [(input) => { input.requirements[0].quote = 'Request public bids'; }, /quote the task brief verbatim/],
    [(input) => { input.assignments.pop(); }, /recommendation has no assigned role/],
    [(input) => { input.assignments[1].requirementIds.push('comparison'); }, /exactly one owner/],
    [(input) => { input.assignments[1].requirementIds = ['irrelevant']; }, /unknown requirement/],
    [(input) => { input.assignments[1].id = 'delivery-reviewer'; }, /reserved for review/],
  ];
  for (const [mutate, expected] of cases) {
    const input = structuredClone(purchase);
    mutate(input);
    json('plan.json', input);
    const result = run();
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, expected);
  }
});

test('delivery checks bind review, role fit and each acceptance item to one answer version', (context) => {
  const { root, write, json, plan, run } = setup(context);
  const planned = plan(purchase);
  const comparison = 'A: 4,500 with delivery. B: 4,900 with delivery and training. C: 5,300 with delivery and support.';
  const recommendation = 'Select B at 4,900. The extra 400 over A covers the required training.';
  const answer = `# Quote decision\n\n${comparison}\n\n${recommendation}\n`;
  write('answer.md', answer);
  const receipt = {
    schemaVersion: 1,
    planDigest: planned.planDigest,
    answerPath: 'answer.md',
    answerSha256: createHash('sha256').update(answer).digest('hex'),
    answerAuthorId: 'host-1',
    contributors: [{ roleId: 'quote-analyst', actorId: 'host-1' }, { roleId: 'sourcing-adviser', actorId: 'worker-2' }],
    review: {
      actorId: 'review-context-3',
      mode: 'separate-context',
      roleChecks: [{ roleId: 'quote-analyst', status: 'pass' }, { roleId: 'sourcing-adviser', status: 'pass' }],
      requirementChecks: [
        { requirementId: 'comparison', status: 'pass', excerpt: comparison },
        { requirementId: 'recommendation', status: 'pass', excerpt: recommendation },
      ],
      openIssues: [],
    },
  };
  const verify = (value, expectedExit, expectedStatus) => {
    json('receipt.json', value);
    const result = run('--evidence', 'receipt.json', '--enforce');
    assert.equal(result.status, expectedExit, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.status, expectedStatus);
    return output.findings.map(({ code }) => code);
  };

  assert.deepEqual(verify(receipt, 0, 'delivery-checked'), []);
  assert.deepEqual(fs.readdirSync(root).sort(), ['answer.md', 'plan.json', 'receipt.json']);

  const missing = structuredClone(receipt);
  missing.contributors.pop();
  missing.review.requirementChecks.pop();
  missing.review.roleChecks[0] = { roleId: 'quote-analyst', status: 'fail', reason: 'Comparison used inconsistent units.' };
  missing.review.openIssues.push('An exclusion from the original brief is not addressed.');
  assert.deepEqual(verify(missing, 1, 'incomplete'), ['missing-contributor', 'role-fail', 'missing-requirement-check', 'open-review-issue']);

  const bogusEvidence = structuredClone(receipt);
  bogusEvidence.review.requirementChecks[1].excerpt = 'A claim absent from the final answer.';
  bogusEvidence.review.actorId = 'worker-2';
  assert.deepEqual(verify(bogusEvidence, 1, 'incomplete'), ['reviewer-overlaps-contributor', 'missing-answer-evidence']);

  const sameContext = structuredClone(receipt);
  sameContext.review.mode = 'same-context';
  sameContext.review.actorId = 'host-1';
  assert.deepEqual(verify(sameContext, 1, 'review-limited'), []);

  json('receipt.json', receipt);
  write('answer.md', `${answer}\nRevised.`);
  const edited = run('--evidence', 'receipt.json', '--enforce');
  assert.equal(edited.status, 2);
  assert.match(edited.stderr, /answer changed since review/);

  write('answer.md', answer);
  plan(workshop);
  const stalePlan = run('--evidence', 'receipt.json', '--enforce');
  assert.equal(stalePlan.status, 2);
  assert.match(stalePlan.stderr, /bind the current planDigest/);
});

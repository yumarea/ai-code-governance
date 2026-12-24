import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { memoryFixture, write } from './helpers/memory-fixture.mjs';
import { scanProject } from '../src/scanner.mjs';
import {
  buildRefreshedMemoryArtifacts, inspectMemoryIndexIntegrity, queryProjectMemory, scanProjectMemoryFacts,
} from '../src/modules/memory/index.mjs';

const index = 'docs/memory/INDEX.json';
const page = 'src/pages/list/OrdersPage.tsx';
const scan = (root) => scanProject(root, { probeEnvironment: false });
function fixture(context, count = 2) {
  const root = memoryFixture(context);
  const calls = Array.from({ length: count }, (_, i) => "fetch('/api/orders/" + i + "');").join('\n');
  write(root, page, 'export function Orders() {\n' + calls + '\nreturn <main />;\n}');
  const facts = scanProjectMemoryFacts(scan(root));
  write(root, index, JSON.stringify(facts));
  return { root, facts };
}

test('missing both directions of a request and call relationship fails integrity', (context) => {
  const { root, facts } = fixture(context);
  const call = facts.callSites.find((item) => item.path === page);
  const contract = facts.requestContracts.find((item) => item.callSiteIds.includes(call.id));
  call.requestContractIds = [];
  contract.callSiteIds = [];
  const result = inspectMemoryIndexIntegrity(root, scan(root), facts);
  assert.equal(result.status, 'incomplete');
  assert.ok(result.missing.links.some((link) => link.includes(contract.path)));
});

test('many relationships on one exact page fit within the advertised slice', (context) => {
  const { root } = fixture(context, 150);
  const result = queryProjectMemory(root, { paths: [page] });
  assert.equal(result.matchedPages[0].path, page);
  assert.equal(result.budget.truncated, true);
  assert.equal(result.budget.maxSliceBytes, 8192);
  assert.ok(result.budget.sliceBytes <= 8192);
});

test('bounded refresh keeps prior sources and independent evidence while reporting partial coverage', (context) => {
  const { root, facts } = fixture(context);
  const mod = facts.modules.find((item) => item.owns.includes(page));
  write(root, 'docs/owner.md', 'Review');
  write(root, 'qa/scenarios/case.sh', 'echo OK');
  mod.verifiedFrom.push('docs/owner.md');
  facts.tests.push('qa/scenarios/case.sh');
  write(root, index, JSON.stringify(facts));
  for (let i = 0; i < 160; i++) write(root, 'src/components/helper' + i + '.ts', 'export const value = 1;');
  const current = scan(root);
  const { memory } = buildRefreshedMemoryArtifacts({ features: { knowledge: true, brownfieldEnrichment: true } }, current);
  assert.equal(memory.pages.length, facts.pages.length);
  assert.equal(memory.requestContracts.length, facts.requestContracts.length);
  assert.equal(memory.callSites.length, facts.callSites.length);
  assert.ok(memory.tests.includes('qa/scenarios/case.sh'));
  assert.ok(memory.modules.find((item) => item.id === mod.id).verifiedFrom.includes('docs/owner.md'));
  assert.equal(inspectMemoryIndexIntegrity(root, current, memory).status, 'partial');
});

test('refresh preview and exact approval can recover malformed JSON through the CLI', (context) => {
  const root = memoryFixture(context);
  const cli = fileURLToPath(new URL('../bin/aicg.js', import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  write(root, 'aicg.config.json', JSON.stringify({ clients: ['codex'], artifactLanguage: 'en', stacks: ['frontend-react'],
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' } }));
  const init = ['init', '.', '--config', 'aicg.config.json'];
  const hash = run(...init, '--dry-run').match(/"planHash":\s*"([a-f0-9]+)"/)[1];
  run(...init, '--approve', hash);
  write(root, index, '{broken');
  const refresh = ['sync', '.', '--refresh-memory'];
  const plan = JSON.parse(run(...refresh, '--dry-run'));
  assert.equal(fs.readFileSync(path.join(root, index), 'utf8'), '{broken');
  run(...refresh, '--approve', plan.planHash);
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, index), 'utf8')).modules.length);
  assert.ok(JSON.parse(run('check', '.', '--json', '--enforce')).ok);
});

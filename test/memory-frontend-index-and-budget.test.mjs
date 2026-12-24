import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkProject } from '../src/checker.mjs';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import {
  buildMemoryArtifacts,
  buildRefreshedMemoryArtifacts,
  inspectMemoryIndexIntegrity,
  memoryIssues,
  queryProjectMemory,
  scanProjectMemoryFacts,
} from '../src/modules/memory/index.mjs';
import { baseline, write } from './helpers/memory-fixture.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(packageRoot, 'bin/aicg.js');

function runCli(args, cwd) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
}

function createSampleOrderPortal(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-order-portal-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  write(root, 'package.json', JSON.stringify({
    name: 'sample-order-portal',
    type: 'module',
    dependencies: { react: '19.0.0' },
  }));
  write(root, 'tsconfig.json', JSON.stringify({
    compilerOptions: {
      baseUrl: '.',
      paths: {
        '@/*': ['src/*'],
      },
    },
  }));
  write(root, 'src/shared/http.ts', [
    'export async function apiRequest<T>(path: string, mockCallback?: () => T, options?: { method?: string; body?: unknown }): Promise<T> {',
    '  void options;',
    '  return mockCallback ? mockCallback() : (undefined as T);',
    '}',
    '',
  ].join('\n'));
  write(root, 'src/services/orders/index.ts', [
    "export { listOrders, getOrder, submitOrder, archiveOrder, unusedOrderHelper } from './ordersService';",
    '',
  ].join('\n'));
  write(root, 'src/services/orders/ordersService.ts', [
    "import { apiRequest } from '@/shared/http';",
    '',
    'export interface Order { id: string; status: string }',
    '',
    'export const listOrders = async (tenantId: string): Promise<Order[]> => {',
    '  return apiRequest<Order[]>(`/api/orders?tenant=${encodeURIComponent(tenantId)}&page=1`, () => []);',
    '};',
    '',
    'export async function getOrder(orderId: string): Promise<Order> {',
    '  return apiRequest<Order>(`/api/orders/${orderId}/summary?include=items`, () => ({ id: orderId, status: "open" }));',
    '}',
    '',
    'export async function submitOrder(payload: unknown): Promise<Order> {',
    '  return apiRequest<Order>("/api/orders", () => ({ id: "o-1", status: "submitted" }), { method: "POST", body: payload });',
    '}',
    '',
    'export function archiveOrder(orderId: string) {',
    '  return apiRequest(`/api/orders/${orderId}`, () => ({ archived: true }), { method: "DELETE" });',
    '}',
    '',
    'export function unusedOrderHelper() {',
    '  return apiRequest("/api/orders/internal-audit", () => ({ ok: true }));',
    '}',
    '',
  ].join('\n'));
  write(root, 'src/pages/orders/OrdersPage.tsx', [
    "import { listOrders, submitOrder } from '@/services/orders';",
    '',
    'function loadTenantOrders(tenantId: string) {',
    '  return listOrders(tenantId);',
    '}',
    '',
    'export function OrdersPage(props: { tenantId: string; ratio: number }) {',
    '  const ratio = props.ratio / 2;',
    '  const onLoad = () => loadTenantOrders(props.tenantId);',
    '  const onSubmit = () => submitOrder({ tenantId: props.tenantId, ratio });',
    '  return (',
    '    <section data-view="orders">',
    '      <header title="Orders / Overview">Orders &amp; Summary</header>',
    '      <button onClick={onLoad}>Reload</button>',
    '      <button onClick={onSubmit}>Submit</button>',
    '    </section>',
    '  );',
    '}',
    '',
  ].join('\n'));
  write(root, 'src/pages/orders/OrderDetailPage.tsx', [
    "import { getOrder } from '@/services/orders';",
    '',
    'export function OrderDetailPage(props: { orderId: string }) {',
    '  const load = () => getOrder(props.orderId);',
    '  return <div onClick={load}>Order detail</div>;',
    '}',
    '',
  ].join('\n'));
  write(root, 'src/services/orders/uncertainCalls.ts', [
    "import { apiRequest } from '@/shared/http';",
    '',
    'export function dynamicPathCall(endpoint: string) {',
    '  return apiRequest(endpoint, () => null);',
    '}',
    '',
    'export function dynamicPrefixTemplate(prefix: string) {',
    '  return apiRequest(`${prefix}/orders`, () => null);',
    '}',
    '',
    'export function ambiguousSuffixTemplate(suffix: string) {',
    '  return apiRequest(`/api/orders${suffix}`, () => null);',
    '}',
    '',
    'export function dynamicMethodCall(options: { method: string }) {',
    '  return apiRequest("/api/orders/dynamic", () => null, options);',
    '}',
    '',
  ].join('\n'));
  write(root, 'src/services/orders/shadowedCalls.ts', [
    "import { apiRequest } from '@/shared/http';",
    '',
    'export function shadowedApiRequest(apiRequest: (p: string) => unknown) {',
    '  return apiRequest("/api/orders/shadowed");',
    '}',
    '',
    'export function unshadowedNeighbor() {',
    '  return apiRequest("/api/orders/shadowed-neighbor", () => null);',
    '}',
    '',
  ].join('\n'));
  return root;
}

test('TS/TSX pages -> services -> apiRequest produces symbol-accurate contracts, gaps, and no fabricated backend APIs', (context) => {
  const root = createSampleOrderPortal(context);
  const scan = scanProject(root, { probeEnvironment: false });
  const facts = scanProjectMemoryFacts(scan);

  assert.equal(facts.apis.length, 0, 'frontend-only repo must never fabricate backend apis');
  assert.ok(facts.pages.some((entry) => entry.path === 'src/pages/orders/OrdersPage.tsx'));
  assert.ok(facts.pages.some((entry) => entry.path === 'src/pages/orders/OrderDetailPage.tsx'));

  const contracts = facts.requestContracts;
  const listContract = contracts.find((entry) => entry.method === 'GET' && entry.path === '/api/orders');
  const submitContract = contracts.find((entry) => entry.method === 'POST' && entry.path === '/api/orders');
  const detailContract = contracts.find((entry) => entry.method === 'GET' && entry.path === '/api/orders/:orderId/summary');
  const archiveContract = contracts.find((entry) => entry.method === 'DELETE' && entry.path === '/api/orders/:orderId');
  const unusedContract = contracts.find((entry) => entry.method === 'GET' && entry.path === '/api/orders/internal-audit');

  assert.ok(listContract && submitContract && detailContract && archiveContract && unusedContract);
  assert.equal(listContract.pathKind, 'template');
  assert.deepEqual(listContract.queryKeys, ['page', 'tenant']);
  assert.deepEqual(detailContract.queryKeys, ['include']);
  assert.equal(detailContract.backendStatus, 'unverified-external-or-absent');
  assert.deepEqual(listContract.apiIds, []);

  const ordersPage = facts.pages.find((entry) => entry.path === 'src/pages/orders/OrdersPage.tsx');
  const detailPage = facts.pages.find((entry) => entry.path === 'src/pages/orders/OrderDetailPage.tsx');
  assert.ok(ordersPage.requestContractIds.includes(listContract.id));
  assert.ok(ordersPage.requestContractIds.includes(submitContract.id));
  assert.equal(ordersPage.requestContractIds.includes(detailContract.id), false, 'OrdersPage must not link to uncalled getOrder');
  assert.equal(ordersPage.requestContractIds.includes(unusedContract.id), false, 'OrdersPage must not link to unusedOrderHelper');
  assert.ok(detailPage.requestContractIds.includes(detailContract.id));
  assert.equal(detailPage.requestContractIds.includes(submitContract.id), false, 'OrderDetailPage must not link to submitOrder');
  assert.ok(listContract.pageIds.includes(ordersPage.id));
  assert.equal(listContract.pageIds.includes(detailPage.id), false);

  // Explicit distinction between unknown, ambiguous, and unsupported syntax.
  const uncertainGaps = facts.gaps.filter((entry) => entry.path === 'src/services/orders/uncertainCalls.ts');
  assert.ok(uncertainGaps.some((entry) => entry.classification === 'unknown' && /HTTP path|prefix|options/.test(entry.reason)));
  assert.ok(uncertainGaps.some((entry) => entry.classification === 'ambiguous' && /template path suffix/.test(entry.reason)));
  const shadowGaps = facts.gaps.filter((entry) => entry.path === 'src/services/orders/shadowedCalls.ts');
  assert.ok(shadowGaps.some((entry) => entry.classification === 'ambiguous' && /shadowed/.test(entry.reason)));
  assert.equal(facts.callSites.some((entry) => entry.apiPath === '/api/orders/shadowed'), false);
  assert.equal(facts.callSites.some((entry) => entry.apiPath === '/api/orders/dynamic'), false);
  assert.ok(facts.methods.some((entry) => entry.path === 'src/services/orders/ordersService.ts' && entry.exportedAs === 'listOrders'));
});

test('frontend parameterized apiRequest template pairs accurately with real backend route and flags duplicates as ambiguous', (context) => {
  const root = createSampleOrderPortal(context);
  write(root, 'src/server/ordersRoutes.ts', [
    "import { Router } from 'express';",
    'const router = Router();',
    "router.get('/api/orders/:id/summary', () => {});",
    "router.delete('/api/orders/:id', () => {});",
    "router.delete('/api/orders/:orderKey', () => {});",
    '',
  ].join('\n'));
  const facts = scanProjectMemoryFacts(scanProject(root, { probeEnvironment: false }));
  const detailContract = facts.requestContracts.find((entry) => entry.method === 'GET' && entry.path === '/api/orders/:orderId/summary');
  const archiveContract = facts.requestContracts.find((entry) => entry.method === 'DELETE' && entry.path === '/api/orders/:orderId');
  const detailApi = facts.apis.find((entry) => entry.method === 'GET' && entry.path === '/api/orders/:id/summary');

  assert.ok(detailApi);
  assert.equal(detailContract.backendStatus, 'linked');
  assert.deepEqual(detailContract.apiIds, [detailApi.id]);
  assert.ok(detailApi.requestContractIds.includes(detailContract.id));
  assert.equal(archiveContract.backendStatus, 'ambiguous');
  assert.ok(facts.gaps.some((entry) => entry.classification === 'ambiguous' && entry.reason === 'ambiguous method/path endpoint pairing'));
});

test('large populated INDEX.json stays within unchanged context budget, supports on-demand route lookup, and detects legacy route bloat', (context) => {
  const root = createSampleOrderPortal(context);
  // Add many unrelated modules so INDEX.json grows well past 30 KB (> 7,500 tokens).
  for (let i = 0; i < 18; i += 1) {
    const mod = `m${String(i).padStart(2, '0')}`;
    write(root, `src/modules/${mod}/service.ts`, [
      "import { apiRequest } from '@/shared/http';",
      `export function fetch${mod}Item(id: string) {`,
      `  return apiRequest(\`/api/${mod}/items/\${id}?include=detail\`, () => ({ id }));`,
      '}',
      `export function create${mod}Item() {`,
      `  return apiRequest('/api/${mod}/items', () => ({ ok: true }), { method: 'POST' });`,
      '}',
      '',
    ].join('\n'));
    write(root, `src/pages/${mod}/View${mod}.tsx`, [
      `import { fetch${mod}Item } from '@/modules/${mod}/service';`,
      `export function View${mod}(props: { id: string }) { return <div>{String(fetch${mod}Item(props.id))}</div>; }`,
      '',
    ].join('\n'));
  }

  const scan = scanProject(root, { probeEnvironment: false });
  const config = {
    ...defaultConfig(scan),
    clients: ['codex'],
    artifactLanguage: 'en',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  // Populate INDEX.json via safe CLI refresh.
  const previewRes = runCli(['sync', '.', '--refresh-memory', '--dry-run'], root);
  assert.equal(previewRes.status, 0, previewRes.stderr || previewRes.stdout);
  const preview = JSON.parse(previewRes.stdout);
  assert.ok(preview.planHash);
  const applyRes = runCli(['sync', '.', '--refresh-memory', '--approve', preview.planHash], root);
  assert.equal(applyRes.status, 0, applyRes.stderr || applyRes.stdout);

  const rawIndex = fs.readFileSync(path.join(root, 'docs/memory/INDEX.json'), 'utf8');
  assert.ok(Buffer.byteLength(rawIndex, 'utf8') > 30 * 1024, `expected >30KB index, got ${Buffer.byteLength(rawIndex, 'utf8')}`);

  // Unchanged thresholds (startup<=3500, profile<=7000, max_required_files<=8) must pass honestly!
  const check = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.equal(check.ok, true, JSON.stringify(check.errors));
  assert.ok(check.telemetry.context.declared.startup === 3500);
  assert.ok(check.telemetry.context.declared.profile === 7000);
  assert.ok(check.telemetry.context.conditional.effectiveSingleConditionTokens <= 7000);
  assert.ok(check.telemetry.context.conditional.conditionGroups.memory.tokens < 500);

  // On-demand route lookup returns only the matched slice, far smaller than full INDEX.json.
  const forwardRoute = runCli([
    'route', '.',
    '--text', 'Update OrdersPage loading flow',
    '--paths', 'src/pages/orders/OrdersPage.tsx',
    '--json',
  ], root);
  assert.equal(forwardRoute.status, 0, forwardRoute.stderr || forwardRoute.stdout);
  const forwardPayload = JSON.parse(forwardRoute.stdout);
  assert.equal(forwardPayload.memory.status, 'matched');
  assert.equal(forwardPayload.memory.loadedOnDemand, true);
  assert.ok(forwardPayload.memory.budget.totalIndexEstimatedTokens > 7000);
  assert.ok(forwardPayload.memory.budget.sliceBytes <= forwardPayload.memory.budget.maxSliceBytes);
  assert.ok(forwardPayload.memory.budget.sliceEstimatedTokens <= 2048);
  assert.ok(forwardPayload.memory.budget.sliceBytes < forwardPayload.memory.budget.totalIndexBytes / 3);
  assert.ok(forwardPayload.memory.matchedRequestContracts.some((entry) => entry.path === '/api/orders' && entry.method === 'GET'));
  assert.ok(forwardPayload.memory.memoryPagesToRead.includes('docs/memory/src-pages-orders/README.md'));
  assert.ok(forwardPayload.memory.memoryPagesToRead.includes('docs/memory/src-services-orders/README.md'));
  assert.equal(forwardPayload.memory.memoryPagesToRead.some((page) => page.includes('m05')), false);

  const reverseRoute = runCli([
    'route', '.',
    '--text', 'Adjust /api/orders/:orderId/summary response contract',
    '--paths', 'src/services/orders/ordersService.ts',
    '--json',
  ], root);
  assert.equal(reverseRoute.status, 0, reverseRoute.stderr || reverseRoute.stdout);
  const reversePayload = JSON.parse(reverseRoute.stdout);
  assert.ok(reversePayload.memory.matchedPages.some((entry) => entry.path === 'src/pages/orders/OrderDetailPage.tsx'));

  // Negative probe: legacy routing of full docs/memory/INDEX.json triggers real context-budget warning,
  // and ordinary sync migrates it safely to docs/memory/README.md while preserving comments and custom routes.
  const contextMapPath = path.join(root, 'docs/ai/context-map.yaml');
  const originalMap = fs.readFileSync(contextMapPath, 'utf8');
  fs.writeFileSync(
    contextMapPath,
    originalMap.replace(
      '      memory:\n        - docs/memory/README.md',
      '      memory:\n        # Owner memory note\n        - docs/memory/INDEX.json\n        - docs/custom-notes.md',
    ),
  );
  const bloatedCheck = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.ok(bloatedCheck.warnings.some((warning) => warning.includes('docs/memory/INDEX.json') && warning.includes('context budget')));

  const syncRes = runCli(['sync', '.'], root);
  assert.equal(syncRes.status, 0, syncRes.stderr || syncRes.stdout);
  const migratedMap = fs.readFileSync(contextMapPath, 'utf8');
  assert.match(migratedMap, /# Owner memory note/);
  assert.match(migratedMap, /docs\/memory\/README\.md/);
  assert.match(migratedMap, /docs\/custom-notes\.md/);
  assert.doesNotMatch(migratedMap, /docs\/memory\/INDEX\.json/);
});

test('accidental index loss and link loss are detected with actionable recovery and safely restored preserving owner work', (context) => {
  const root = createSampleOrderPortal(context);
  const scan = scanProject(root, { probeEnvironment: false });
  const config = {
    ...defaultConfig(scan),
    clients: ['codex'],
    artifactLanguage: 'en',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const preview = JSON.parse(runCli(['sync', '.', '--refresh-memory', '--dry-run'], root).stdout);
  assert.equal(runCli(['sync', '.', '--refresh-memory', '--approve', preview.planHash], root).status, 0);

  // Curate owner business summary, authored module page, and a legacy module-<hash>.md page.
  write(root, 'src/legacy/helper.ts', 'export function legacyHelper() { return 1; }\n');
  const legacyModuleId = 'module-abcdef0123456789';
  const legacyPageRel = `docs/memory/modules/${legacyModuleId}.md`;
  const legacyPageText = [
    '# src/legacy', '',
    '## Purpose', '', 'Legacy curated purpose.', '',
    '## Invariants', '', 'Legacy invariant.', '',
    '## Structure', '', 'Legacy structure.', '',
    '## Evidence', '', 'src/legacy/helper.ts', '',
    '## Gaps', '', 'None.', '',
  ].join('\n');
  write(root, legacyPageRel, legacyPageText);
  const indexPath = path.join(root, 'docs/memory/INDEX.json');
  const curatedIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  curatedIndex.modules.push({
    id: legacyModuleId,
    path: 'src/legacy',
    memoryPage: legacyPageRel,
    owns: ['src/legacy/helper.ts'],
    codeGlobs: ['src/legacy/helper.ts'],
    status: 'stated',
    summary: { status: 'unverified', text: 'Legacy module summary.', verifiedFrom: ['src/legacy/helper.ts'] },
    pageIds: [], apiIds: [], requestContractIds: [], methodIds: [], dataSourceIds: [], callSiteIds: [],
    verifiedFrom: ['src/legacy/helper.ts'],
  });
  const ordersServiceMod = curatedIndex.modules.find((entry) => entry.path === 'src/services/orders');
  ordersServiceMod.summary = {
    status: 'unverified',
    text: 'Owner-curated order service business rules.',
    verifiedFrom: ['src/services/orders/ordersService.ts'],
  };
  fs.writeFileSync(indexPath, JSON.stringify(curatedIndex, null, 2));
  const curatedPagePath = path.join(root, ordersServiceMod.memoryPage);
  const curatedPageText = fs.readFileSync(curatedPagePath, 'utf8')
    .replace('Unverified; an Agent-authored summary must cite verifiedFrom evidence.', 'Owner-authored order workflow summary.');
  fs.writeFileSync(curatedPagePath, curatedPageText);
  baseline(root);

  // 1. Drop reciprocal page <-> requestContract/callSite links and remove requestContracts.
  const brokenLinksIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  brokenLinksIndex.requestContracts = [];
  for (const call of brokenLinksIndex.callSites) {
    call.requestContractIds = [];
    call.pageIds = [];
  }
  for (const page of brokenLinksIndex.pages) {
    page.requestContractIds = [];
    page.callSiteIds = [];
  }
  for (const mod of brokenLinksIndex.modules) {
    mod.requestContractIds = [];
  }
  fs.writeFileSync(indexPath, JSON.stringify(brokenLinksIndex, null, 2));
  const linkLossCheck = JSON.parse(runCli(['check', '.', '--enforce', '--json'], root).stdout);
  assert.equal(linkLossCheck.ok, false);
  assert.equal(linkLossCheck.memoryIndex.status, 'incomplete');
  assert.ok(linkLossCheck.errors.some((entry) => entry.includes('aicg sync . --refresh-memory --dry-run')));
  assert.ok(linkLossCheck.health.nextActions.some((entry) => entry.command === 'aicg sync . --refresh-memory --dry-run'));

  // 2. Wipe INDEX.json completely compared with HEAD.
  fs.writeFileSync(indexPath, JSON.stringify({
    schemaVersion: 1, modules: [], pages: [], apis: [], requestContracts: [],
    methods: [], dataSources: [], callSites: [], sources: [], tests: [], gaps: [],
  }, null, 2));
  const wipedCheck = JSON.parse(runCli(['check', '.', '--enforce', '--json'], root).stdout);
  assert.equal(wipedCheck.ok, false);
  assert.equal(wipedCheck.memoryIndex.status, 'wiped');
  assert.equal(wipedCheck.memoryIndex.wipedFromHead, true);
  assert.ok(wipedCheck.errors.some((entry) => entry.includes('memory index cleared compared with HEAD')));

  // Ordinary sync must NOT silently overwrite or wipe (post-sync check still reports the wiped index).
  const ordinarySync = runCli(['sync', '.'], root);
  assert.equal(ordinarySync.status, 1);
  assert.equal(JSON.parse(fs.readFileSync(indexPath, 'utf8')).modules.length, 0);

  // 3. Safe recovery via CLI --refresh-memory restores facts AND preserves owner-curated summary + page from HEAD!
  const recoverPreview = JSON.parse(runCli(['sync', '.', '--refresh-memory', '--dry-run'], root).stdout);
  assert.equal(recoverPreview.memoryRefresh.recoveredFrom, 'git-head');
  assert.equal(recoverPreview.memoryRefresh.preservedSummaries, 2);
  const recoverApply = runCli(['sync', '.', '--refresh-memory', '--approve', recoverPreview.planHash], root);
  assert.equal(recoverApply.status, 0, recoverApply.stderr || recoverApply.stdout);

  const recoveredIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  assert.equal(recoveredIndex.modules.find((entry) => entry.path === 'src/services/orders').summary.text, 'Owner-curated order service business rules.');
  const recoveredLegacy = recoveredIndex.modules.find((entry) => entry.id === legacyModuleId);
  assert.equal(recoveredLegacy.memoryPage, legacyPageRel);
  assert.equal(recoveredLegacy.summary.text, 'Legacy module summary.');
  assert.equal(fs.readFileSync(path.join(root, legacyPageRel), 'utf8'), legacyPageText, 'legacy module-<hash>.md page must remain untouched');
  assert.ok(recoveredIndex.pages.length >= 2);
  assert.ok(recoveredIndex.requestContracts.length >= 5);
  assert.equal(fs.readFileSync(curatedPagePath, 'utf8'), curatedPageText, 'authored module page must never be overwritten');

  const finalCheck = JSON.parse(runCli(['check', '.', '--enforce', '--json'], root).stdout);
  assert.equal(finalCheck.ok, true, JSON.stringify(finalCheck.errors));
  assert.equal(finalCheck.memoryIndex.status, 'complete');
});

test('safe refresh respects brownfieldEnrichment off and disabled memory switch', (context) => {
  const root = createSampleOrderPortal(context);
  const scan = scanProject(root, { probeEnvironment: false });
  const config = {
    ...defaultConfig(scan),
    clients: ['codex'],
    artifactLanguage: 'en',
    features: { ...defaultConfig(scan).features, knowledge: true, brownfieldEnrichment: 'off' },
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  // With brownfieldEnrichment: 'off' and empty INDEX.json, refresh refuses to sweep unowned files.
  const blocked = runCli(['sync', '.', '--refresh-memory', '--dry-run'], root);
  assert.notEqual(blocked.status, 0);

  // When owner already owns src/pages/orders/OrdersPage.tsx + ordersService.ts, refresh updates only owned files.
  const facts = scanProjectMemoryFacts(scan);
  const partialMods = facts.modules.filter((m) => m.path === 'src/services/orders');
  const partialBuilt = buildMemoryArtifacts(config, scan, {
    ...facts,
    modules: partialMods,
    pages: [],
    apis: [],
    requestContracts: facts.requestContracts.filter((c) => c.moduleId === partialMods[0].id).map((c) => ({ ...c, pageIds: [], moduleIds: [partialMods[0].id] })),
    methods: facts.methods.filter((m) => m.moduleId === partialMods[0].id),
    dataSources: [],
    callSites: facts.callSites.filter((c) => c.moduleId === partialMods[0].id).map((c) => ({ ...c, pageIds: [] })),
    sources: facts.sources.filter((s) => partialMods[0].owns.includes(s.path)),
    gaps: facts.gaps.filter((g) => partialMods[0].owns.includes(g.path)),
  });
  for (const artifact of partialBuilt.artifacts) write(root, artifact.path, artifact.content);

  const refreshed = buildRefreshedMemoryArtifacts(config, scanProject(root, { probeEnvironment: false }));
  assert.equal(refreshed.refreshSummary.includeNewFiles, false);
  assert.deepEqual(refreshed.memory.modules.map((m) => m.path), ['src/services/orders']);

  // Disabled memory switch (knowledge: false) blocks --refresh-memory and leaves docs/memory untouched.
  const offPlan = JSON.parse(runCli(['sync', '.', '--memory', 'off'], root).stdout);
  assert.equal(runCli(['sync', '.', '--memory', 'off', '--approve', offPlan.planHash], root).status, 0);
  const disabledRefresh = runCli(['sync', '.', '--refresh-memory', '--dry-run'], root);
  assert.notEqual(disabledRefresh.status, 0);
  assert.equal(queryProjectMemory(root, { config: { features: { knowledge: false } }, text: 'orders' }).status, 'disabled');
});

test('memory query handles missing and invalid INDEX.json cleanly and integrity check handles missing modules', (context) => {
  const root = createSampleOrderPortal(context);
  assert.equal(queryProjectMemory(root, { config: { features: { knowledge: true } }, text: 'orders' }).status, 'missing');
  write(root, 'docs/memory/INDEX.json', '{broken');
  assert.equal(queryProjectMemory(root, { config: { features: { knowledge: true } }, text: 'orders' }).status, 'invalid');
  const integrity = inspectMemoryIndexIntegrity(root, scanProject(root, { probeEnvironment: false }));
  assert.equal(integrity.status, 'invalid');
  assert.equal(memoryIssues(root, scanProject(root, { probeEnvironment: false })).length, 1);
});

test('TSX pages with nested Unicode component names and unsupported child angle brackets scan and link cleanly', (context) => {
  const root = createSampleOrderPortal(context);
  write(root, 'src/pages/orders/UnicodeMenuPage.tsx', [
    "import { listOrders } from '@/services/orders';",
    '',
    'function 菜单项(props: { onSelect: () => void }) {',
    '  return <button onClick={props.onSelect}>菜单</button>;',
    '}',
    '',
    'export function UnicodeMenuPage(props: { tenantId: string }) {',
    '  return (',
    '    <div>',
    '      <菜单项 onSelect={() => listOrders(props.tenantId)} />',
    '      <span>1 < 2 <</span>',
    '    </div>',
    '  );',
    '}',
    '',
  ].join('\n'));
  const facts = scanProjectMemoryFacts(scanProject(root, { probeEnvironment: false }));
  const unicodePage = facts.pages.find((entry) => entry.path === 'src/pages/orders/UnicodeMenuPage.tsx');
  const listContract = facts.requestContracts.find((entry) => entry.method === 'GET' && entry.path === '/api/orders');
  assert.ok(unicodePage && listContract);
  assert.ok(unicodePage.requestContractIds.includes(listContract.id));
  assert.ok(listContract.pageIds.includes(unicodePage.id));
});

test('template division, oversized HTTP callback examples, and large lockfiles preserve facts and ownership', (context) => {
  const root = createSampleOrderPortal(context);
  const longPayload = 'x'.repeat(2300);
  write(root, 'src/services/orders/longMockService.ts', [
    "import { apiRequest } from '@/shared/http';",
    '',
    'export function fetchLargeMockSummary() {',
    `  return apiRequest('/api/orders/large-mock', () => ({ notes: '${longPayload}' }));`,
    '}',
    '',
  ].join('\n'));
  write(root, 'src/pages/orders/MetricsPage.tsx', [
    "import { fetchLargeMockSummary } from '@/services/orders/longMockService';",
    '',
    'export function MetricsPage(props: { totalCents: number }) {',
    '  const load = () => fetchLargeMockSummary();',
    '  const display = `${(props.totalCents / 10000).toFixed(2)}`;',
    '  return <div onClick={load}>{display}</div>;',
    '}',
    '',
    'export function SecondarySummary() {',
    '  return <span>ok</span>;',
    '}',
    '',
  ].join('\n'));
  const lockEntries = Object.fromEntries(
    Array.from({ length: 2000 }, (_, i) => [`node_modules/pkg-${i}`, { version: '1.0.0', integrity: 'sha512-sample' }]),
  );
  const largeLock = JSON.stringify({ name: 'sample-order-portal', lockfileVersion: 3, packages: lockEntries }, null, 2);
  assert.ok(Buffer.byteLength(largeLock, 'utf8') > 128 * 1024);
  write(root, 'package-lock.json', largeLock);

  const scan = scanProject(root, { probeEnvironment: false });
  const facts = scanProjectMemoryFacts(scan);

  const metricsPage = facts.pages.find((entry) => entry.path === 'src/pages/orders/MetricsPage.tsx');
  const longCall = facts.callSites.find((entry) => entry.apiPath === '/api/orders/large-mock');
  const longContract = facts.requestContracts.find((entry) => entry.path === '/api/orders/large-mock');
  assert.ok(metricsPage && longCall && longContract);
  assert.equal(longCall.example, undefined, 'oversized HTTP example must be omitted instead of dropping the fact');
  assert.equal(longCall.exampleOmitted, true);
  assert.ok(metricsPage.requestContractIds.includes(longContract.id));
  assert.ok(longContract.pageIds.includes(metricsPage.id));
  assert.ok(facts.methods.some((entry) => entry.path === 'src/pages/orders/MetricsPage.tsx' && entry.exportedAs === 'SecondarySummary'));

  const rootModule = facts.modules.find((entry) => entry.path === '.');
  assert.ok(rootModule?.owns.includes('package-lock.json'));
  assert.ok(facts.sources.some((entry) => entry.path === 'package-lock.json'));
  assert.ok(facts.gaps.some((entry) => entry.path === 'package-lock.json' && /raw file ownership/.test(entry.reason)));

  const config = {
    ...defaultConfig(scan),
    clients: ['codex'],
    artifactLanguage: 'en',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  for (const artifact of buildMemoryArtifacts(config, scan, facts).artifacts) write(root, artifact.path, artifact.content);
  assert.deepEqual(memoryIssues(root, scanProject(root, { probeEnvironment: false })), []);
});

test('queryProjectMemory prioritizes exact paths, method+route pairs, and symbols without sibling module bloat or missing-file false positives', (context) => {
  const root = createSampleOrderPortal(context);
  const scan = scanProject(root, { probeEnvironment: false });
  const facts = scanProjectMemoryFacts(scan);
  const config = {
    ...defaultConfig(scan),
    clients: ['codex'],
    artifactLanguage: 'en',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  for (const artifact of buildMemoryArtifacts(config, scan, facts).artifacts) {
    write(root, artifact.path, artifact.content);
  }

  // 1. Exact page path returns only that page and its own contract, NOT sibling OrdersPage.tsx.
  const exactPage = queryProjectMemory(root, {
    config,
    text: '',
    paths: ['src/pages/orders/OrderDetailPage.tsx'],
  });
  assert.equal(exactPage.status, 'matched');
  assert.deepEqual(exactPage.matchedPages.map((entry) => entry.path), ['src/pages/orders/OrderDetailPage.tsx']);
  assert.deepEqual(
    exactPage.matchedRequestContracts.map((entry) => `${entry.method} ${entry.path}`),
    ['GET /api/orders/:orderId/summary'],
  );

  // 2. Missing files under an existing module return no-match with empty slices.
  for (const missingPath of ['src/pages/orders/UnknownPage.tsx', 'src/pages/Unrelated.tsx']) {
    const missing = queryProjectMemory(root, { config, text: '', paths: [missingPath] });
    assert.equal(missing.status, 'no-match', missingPath);
    assert.equal(missing.matchedModules.length, 0);
    assert.equal(missing.matchedPages.length, 0);
    assert.equal(missing.matchedRequestContracts.length, 0);
    assert.equal(missing.matchedCallSites.length, 0);
    assert.equal(missing.matchedMethods.length, 0);
  }

  // 3. Exact HTTP method + route matches only POST /api/orders (not GET /api/orders) and its calling page,
  // while missing routes return no-match.
  const exactContract = queryProjectMemory(root, {
    config,
    text: 'POST /api/orders',
    paths: [],
  });
  assert.equal(exactContract.status, 'matched');
  assert.deepEqual(
    exactContract.matchedRequestContracts.map((entry) => `${entry.method} ${entry.path}`),
    ['POST /api/orders'],
  );
  assert.deepEqual(exactContract.matchedPages.map((entry) => entry.path), ['src/pages/orders/OrdersPage.tsx']);

  const missingRoute = queryProjectMemory(root, {
    config,
    text: 'POST /api/orders/does-not-exist',
    paths: [],
  });
  assert.equal(missingRoute.status, 'no-match');
  assert.equal(missingRoute.matchedRequestContracts.length, 0);

  // 4. Exact wrapper symbol returns that method, its contract, and its calling page without sibling bloat.
  const exactSymbol = queryProjectMemory(root, {
    config,
    text: 'getOrder',
    paths: [],
  });
  assert.equal(exactSymbol.status, 'matched');
  assert.equal(exactSymbol.matchedMethods[0]?.symbol, 'getOrder');
  assert.deepEqual(
    exactSymbol.matchedRequestContracts.map((entry) => `${entry.method} ${entry.path}`),
    ['GET /api/orders/:orderId/summary'],
  );
  assert.deepEqual(exactSymbol.matchedPages.map((entry) => entry.path), ['src/pages/orders/OrderDetailPage.tsx']);

  // 5. Explicit path + prose mentioning parent directory keeps exact page first without expanding siblings.
  const pathWithProse = queryProjectMemory(root, {
    config,
    text: 'Update src/pages/orders loading state',
    paths: ['src/pages/orders/OrdersPage.tsx'],
  });
  assert.equal(pathWithProse.status, 'matched');
  assert.deepEqual(pathWithProse.matchedPages.map((entry) => entry.path), ['src/pages/orders/OrdersPage.tsx']);
});

test('fresh init and sync --refresh-memory handle non-layer directories, large pnpm-lock.yaml, and preserved >128 KiB owned files without rollback', (context) => {
  const root = createSampleOrderPortal(context);
  write(root, 'src/components/layout/AppShell.tsx', 'export function AppShell() { return <div>shell</div>; }\n');
  write(root, 'src/catalog/catalogHelper.ts', 'export function formatCatalogCode(id: string) { return id.trim(); }\n');
  write(root, 'aicg.config.json', JSON.stringify({
    clients: ['codex'],
    stacks: ['frontend-react'],
    artifactLanguage: 'en',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' },
  }, null, 2));

  // >128 KiB pnpm-lock.yaml (must retain both ownership and source evidence).
  const pnpmLock = [
    "lockfileVersion: '9.0'",
    '',
    'packages:',
    ...Array.from({ length: 2200 }, (_, i) => `  pkg-${i}@1.0.0:\n    resolution: {integrity: sha512-sample-${i}}`),
    '',
  ].join('\n');
  assert.ok(Buffer.byteLength(pnpmLock, 'utf8') > 128 * 1024);
  write(root, 'pnpm-lock.yaml', pnpmLock);

  // Clean init -> dry-run + approve.
  const initPlanRes = runCli(['init', '.', '--config', 'aicg.config.json', '--dry-run'], root);
  assert.equal(initPlanRes.status, 0, initPlanRes.stderr || initPlanRes.stdout);
  const initPlanHash = initPlanRes.stdout.match(/"planHash":\s*"([a-f0-9]{64})"/)?.[1];
  assert.ok(initPlanHash);
  const initRes = runCli(['init', '.', '--config', 'aicg.config.json', '--approve', initPlanHash], root);
  assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);

  // Refresh after init must NOT emit spurious layout-domain-specialist / catalog-domain-specialist
  // from generated docs/memory/.../README.md and must preserve pnpm-lock.yaml source evidence.
  const previewRes = runCli(['sync', '.', '--refresh-memory', '--dry-run'], root);
  assert.equal(previewRes.status, 0, previewRes.stderr || previewRes.stdout);
  const preview = JSON.parse(previewRes.stdout);
  assert.equal(preview.changed.some((p) => p.includes('-domain-specialist.md')), false);

  const applyRes = runCli(['sync', '.', '--refresh-memory', '--approve', preview.planHash], root);
  assert.equal(applyRes.status, 0, applyRes.stderr || applyRes.stdout);

  const indexAfterInitRefresh = JSON.parse(fs.readFileSync(path.join(root, 'docs/memory/INDEX.json'), 'utf8'));
  const rootMod = indexAfterInitRefresh.modules.find((entry) => entry.path === '.');
  assert.ok(rootMod?.owns.includes('pnpm-lock.yaml'));
  assert.ok(indexAfterInitRefresh.sources.some((entry) => entry.path === 'pnpm-lock.yaml'));

  const enforceRes = runCli(['check', '.', '--json', '--enforce'], root);
  assert.equal(enforceRes.status, 0, enforceRes.stderr || enforceRes.stdout);

  // Also simulate an existing owned large non-lockfile (>128 KiB JSON) already owned in INDEX.json
  // so mergeProjectMemoryFacts must synthesize its bounded source digest instead of losing source evidence.
  const largeData = JSON.stringify({
    items: Array.from({ length: 2600 }, (_, i) => ({ id: `item-${i}`, label: 'sample-catalog-entry-value' })),
  });
  assert.ok(Buffer.byteLength(largeData, 'utf8') > 128 * 1024);
  write(root, 'src/data/largeCatalog.json', largeData);
  const dataMod = {
    id: 'module-1122334455667788',
    path: 'src/data',
    memoryPage: 'docs/memory/src-data/README.md',
    owns: ['src/data/largeCatalog.json'],
    codeGlobs: ['src/data/largeCatalog.json'],
    status: 'stated',
    summary: { status: 'unverified', text: 'Existing owner catalog summary.', verifiedFrom: ['src/data/largeCatalog.json'] },
    pageIds: [],
    apiIds: [],
    requestContractIds: [],
    methodIds: [],
    dataSourceIds: [],
    callSiteIds: [],
    verifiedFrom: ['src/data/largeCatalog.json'],
  };
  write(root, 'docs/memory/src-data/README.md', [
    '# src/data',
    '',
    '## Module Summary', '', 'Existing owner catalog summary.', '',
    '## Capability Map', '', 'Catalog entries.', '',
    '## API Surface Summary', '', 'None.', '',
    '## Core Business Logic', '', 'Existing.', '',
    '## Data Sources', '', '- src/data/largeCatalog.json', '',
    '## Related Modules', '', 'None.', '',
    '## Owning Code Paths', '', '- src/data/largeCatalog.json', '',
    '## Verification Notes', '', '- verified', '',
  ].join('\n'));
  indexAfterInitRefresh.modules.push(dataMod);
  write(root, 'docs/memory/INDEX.json', JSON.stringify(indexAfterInitRefresh, null, 2));

  const previewOwnedRes = runCli(['sync', '.', '--refresh-memory', '--dry-run'], root);
  assert.equal(previewOwnedRes.status, 0, previewOwnedRes.stderr || previewOwnedRes.stdout);
  const previewOwned = JSON.parse(previewOwnedRes.stdout);
  const applyOwnedRes = runCli(['sync', '.', '--refresh-memory', '--approve', previewOwned.planHash], root);
  assert.equal(applyOwnedRes.status, 0, applyOwnedRes.stderr || applyOwnedRes.stdout);

  const indexAfterOwned = JSON.parse(fs.readFileSync(path.join(root, 'docs/memory/INDEX.json'), 'utf8'));
  assert.ok(indexAfterOwned.sources.some((entry) => entry.path === 'pnpm-lock.yaml'));
  assert.ok(indexAfterOwned.sources.some((entry) => entry.path === 'src/data/largeCatalog.json'));
  assert.equal(
    indexAfterOwned.modules.find((entry) => entry.path === 'src/data')?.summary.text,
    'Existing owner catalog summary.',
  );

  const enforceOwnedRes = runCli(['check', '.', '--json', '--enforce'], root);
  assert.equal(enforceOwnedRes.status, 0, enforceOwnedRes.stderr || enforceOwnedRes.stdout);
});

test('uncommitted full wipe including modules[] is flagged via project-memory module seeds while initial empty skeletons pass and authored docs stay safe', (context) => {
  const root = createSampleOrderPortal(context);
  write(root, 'aicg.config.json', JSON.stringify({
    clients: ['codex'],
    stacks: ['frontend-react'],
    artifactLanguage: 'en',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' },
  }, null, 2));

  // 1. Initial empty skeleton (no git repo, no refresh yet): only docs/memory/README.md + INDEX.json in seeds.
  const initPlanRes = runCli(['init', '.', '--config', 'aicg.config.json', '--dry-run'], root);
  assert.equal(initPlanRes.status, 0, initPlanRes.stderr || initPlanRes.stdout);
  const initPlanHash = initPlanRes.stdout.match(/"planHash":\s*"([a-f0-9]{64})"/)?.[1];
  assert.ok(initPlanHash);
  const initRes = runCli(['init', '.', '--config', 'aicg.config.json', '--approve', initPlanHash], root);
  assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);

  const initialIntegrity = inspectMemoryIndexIntegrity(root, scanProject(root, { probeEnvironment: false }));
  assert.equal(initialIntegrity.status, 'empty');
  assert.equal(initialIntegrity.wipedFromHead, false);
  assert.equal(initialIntegrity.wipedFromModuleSeeds, false);
  assert.deepEqual(initialIntegrity.orphanedModuleSeeds, []);
  assert.deepEqual(initialIntegrity.issues, []);

  const initialCheckRes = runCli(['check', '.', '--json', '--enforce'], root);
  assert.equal(initialCheckRes.status, 0, initialCheckRes.stderr || initialCheckRes.stdout);
  assert.equal(JSON.parse(initialCheckRes.stdout).ok, true);

  // 2. Refresh populates modules and registers docs/memory/<module>/README.md seeds in manifest.seeds.
  const previewRes = runCli(['sync', '.', '--refresh-memory', '--dry-run'], root);
  assert.equal(previewRes.status, 0, previewRes.stderr || previewRes.stdout);
  const preview = JSON.parse(previewRes.stdout);
  const applyRes = runCli(['sync', '.', '--refresh-memory', '--approve', preview.planHash], root);
  assert.equal(applyRes.status, 0, applyRes.stderr || applyRes.stdout);

  // Author custom business notes on an existing module page.
  const ordersPageDoc = path.join(root, 'docs/memory/src-pages-orders/README.md');
  const authoredContent = fs.readFileSync(ordersPageDoc, 'utf8').replace(
    'Unverified; an Agent-authored summary must cite verifiedFrom evidence.',
    'Owner-authored order workflow notes preserved across full-index recovery.',
  );
  fs.writeFileSync(ordersPageDoc, authoredContent);

  // 3. Uncommitted full wipe: clear ALL arrays including modules[] (with NO git HEAD baseline).
  write(root, 'docs/memory/INDEX.json', JSON.stringify({
    schemaVersion: 1,
    modules: [],
    pages: [],
    apis: [],
    requestContracts: [],
    methods: [],
    dataSources: [],
    callSites: [],
    sources: [],
    tests: [],
    gaps: [],
  }));

  const wipedIntegrity = inspectMemoryIndexIntegrity(root, scanProject(root, { probeEnvironment: false }));
  assert.equal(wipedIntegrity.status, 'wiped');
  assert.equal(wipedIntegrity.wipedFromHead, false);
  assert.equal(wipedIntegrity.wipedFromModuleSeeds, true);
  assert.ok(wipedIntegrity.orphanedModuleSeeds.includes('docs/memory/src-pages-orders/README.md'));
  assert.ok(wipedIntegrity.issues.some((issue) => /previously seeded project-memory module page/.test(issue) && /sync \. --refresh-memory --dry-run/.test(issue)));

  const wipedCheckRes = runCli(['check', '.', '--json', '--enforce'], root);
  assert.notEqual(wipedCheckRes.status, 0);
  const wipedCheck = JSON.parse(wipedCheckRes.stdout);
  assert.equal(wipedCheck.ok, false);
  assert.ok(wipedCheck.errors.some((error) => /previously seeded project-memory module page/.test(error) && /sync \. --refresh-memory --dry-run/.test(error)));
  assert.equal(wipedCheck.health?.nextActions?.some((action) => action.id === 'recover-memory-index'), true);

  // 4. Refresh rebuilds structural facts safely without overwriting authored docs or fabricating summaries.
  const recoverPreviewRes = runCli(['sync', '.', '--refresh-memory', '--dry-run'], root);
  assert.equal(recoverPreviewRes.status, 0, recoverPreviewRes.stderr || recoverPreviewRes.stdout);
  const recoverPreview = JSON.parse(recoverPreviewRes.stdout);
  assert.equal(recoverPreview.memoryRefresh?.recoveredFrom, 'fresh-scan');
  assert.ok(recoverPreview.memoryRefresh?.unrecoveredModuleSeeds?.includes('docs/memory/src-pages-orders/README.md'));
  assert.match(recoverPreview.memoryRefresh?.baselineNote ?? '', /not silently reconstructed/);

  const recoverApplyRes = runCli(['sync', '.', '--refresh-memory', '--approve', recoverPreview.planHash], root);
  assert.equal(recoverApplyRes.status, 0, recoverApplyRes.stderr || recoverApplyRes.stdout);
  assert.equal(fs.readFileSync(ordersPageDoc, 'utf8'), authoredContent, 'authored module page must remain untouched');

  const recoveredIndex = JSON.parse(fs.readFileSync(path.join(root, 'docs/memory/INDEX.json'), 'utf8'));
  assert.ok(recoveredIndex.modules.length > 0);
  assert.equal(recoveredIndex.modules.every((mod) => mod.summary?.text === ''), true, 'curated business summaries must never be fabricated');

  const recoveredCheckRes = runCli(['check', '.', '--json', '--enforce'], root);
  assert.equal(recoveredCheckRes.status, 0, recoveredCheckRes.stderr || recoveredCheckRes.stdout);
  assert.equal(JSON.parse(recoveredCheckRes.stdout).ok, true);
});

test('page -> custom hook callback/config object -> service reachability stays symbol-accurate', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-hook-reachability-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  write(root, 'package.json', JSON.stringify({
    name: 'sample-hook-portal',
    type: 'module',
    dependencies: { react: '19.0.0' },
  }));
  write(root, 'src/shared/http.ts', [
    'export async function apiRequest<T>(path: string, mockCallback?: () => T, options?: { method?: string }): Promise<T> {',
    '  void options;',
    '  return mockCallback ? mockCallback() : (undefined as T);',
    '}',
    '',
  ].join('\n'));
  write(root, 'src/services/workflowService.ts', [
    "import { apiRequest } from '../shared/http';",
    'export type TypeOnlyService = () => Promise<void>;',
    'export function loadItems() { return apiRequest("/api/items", () => []); }',
    'export function submitItem() { return apiRequest("/api/items", () => ({ ok: true }), { method: "POST" }); }',
    'export function updateItem(id: string) { return apiRequest(`/api/items/${id}`, () => ({ ok: true }), { method: "PATCH" }); }',
    'export function removeItem(id: string) { return apiRequest(`/api/items/${id}`, () => ({ ok: true }), { method: "DELETE" }); }',
    'export function unusedServiceHelper() { return apiRequest("/api/items/unused-sibling", () => ({})); }',
    'export function importedUnused() { return apiRequest("/api/items/imported-unused", () => ({})); }',
    'export function unusedFromConst() { return apiRequest("/api/items/unused-const", () => ({})); }',
    'export function shadowKey() { return apiRequest("/api/items/shadow-key", () => ({})); }',
    'export function commentOnlyService() { return apiRequest("/api/items/comment-only", () => ({})); }',
    '',
  ].join('\n'));
  write(root, 'src/services/billingService.ts', [
    "import { apiRequest } from '../shared/http';",
    'export function syncLedger() { return apiRequest("/api/billing/sync", () => ({ ok: true }), { method: "POST" }); }',
    'export function unusedBilling() { return apiRequest("/api/billing/unused", () => ({ ok: true })); }',
    '',
  ].join('\n'));
  write(root, 'src/features/useWorkflow.ts', [
    'export function useWorkflow(opts: { onLoad: () => Promise<unknown>; onSubmit: () => Promise<unknown>; onSync: () => Promise<unknown> }) {',
    '  return { run: () => [opts.onLoad(), opts.onSubmit(), opts.onSync()] };',
    '}',
    'export function useActions(opts: { operations: Record<string, (id: string) => Promise<unknown>> }) {',
    '  return { trigger: (id: string) => opts.operations.updateItem(id) };',
    '}',
    '',
  ].join('\n'));
  write(root, 'src/pages/WorkflowPage.tsx', [
    "import { type TypeOnlyService, loadItems, submitItem, updateItem, removeItem, importedUnused, unusedFromConst, shadowKey, commentOnlyService } from '../services/workflowService';",
    "import * as billingApi from '../services/billingService';",
    "import { useWorkflow, useActions } from '../features/useWorkflow';",
    '',
    'const WORKFLOW_OPS = {',
    '  updateItem,',
    '  remove: removeItem,',
    '};',
    '',
    'const UNUSED_OPS = {',
    '  unusedFromConst,',
    '};',
    'void UNUSED_OPS;',
    '',
    'export function WorkflowPage() {',
    '  const _typed: TypeOnlyService | null = null;',
    '  void _typed;',
    '  const localObj = { shadowKey: () => "commentOnlyService" };',
    '  // commentOnlyService importedUnused',
    '  void localObj;',
    '  const flow = useWorkflow({ onLoad: loadItems, onSubmit: submitItem, onSync: billingApi.syncLedger });',
    '  const actions = useActions({ operations: WORKFLOW_OPS });',
    '  return [flow, actions];',
    '}',
    '',
  ].join('\n'));

  const facts = scanProjectMemoryFacts(scanProject(root, { probeEnvironment: false }));
  const page = facts.pages.find((entry) => entry.path === 'src/pages/WorkflowPage.tsx');
  assert.ok(page);
  const contractsById = new Map(facts.requestContracts.map((entry) => [entry.id, `${entry.method} ${entry.path}`]));
  const linked = page.requestContractIds.map((contractId) => contractsById.get(contractId)).sort();

  assert.deepEqual(linked, [
    'DELETE /api/items/:id',
    'GET /api/items',
    'PATCH /api/items/:id',
    'POST /api/billing/sync',
    'POST /api/items',
  ]);

  // Verify reciprocal links between pages, requestContracts, and callSites.
  for (const contractId of page.requestContractIds) {
    const contract = facts.requestContracts.find((entry) => entry.id === contractId);
    assert.ok(contract?.pageIds.includes(page.id));
  }
  for (const callId of page.callSiteIds) {
    const call = facts.callSites.find((entry) => entry.id === callId);
    assert.ok(call?.pageIds.includes(page.id));
  }
});

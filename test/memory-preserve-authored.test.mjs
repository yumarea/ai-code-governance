import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import {
  buildMemoryArtifacts,
  buildRefreshedMemoryArtifacts,
  memoryIssues,
  mergeProjectMemoryFacts,
  scanProjectMemoryFacts,
} from '../src/modules/memory/index.mjs';
import { scanProject } from '../src/scanner.mjs';
import { sha256 } from '../src/shared/index.mjs';
import { write } from './helpers/memory-fixture.mjs';

function makeId(prefix, key) {
  return `${prefix}-${sha256(`${prefix}:${key}`).slice(0, 16)}`;
}

function makeModule(id, dir, owns, extras = {}) {
  const sortedOwns = [...owns].sort();
  return {
    id,
    path: dir,
    memoryPage: `docs/memory/${dir.replace(/[^a-z0-9]+/g, '-')}/README.md`,
    owns: sortedOwns,
    codeGlobs: [...sortedOwns],
    status: 'stated',
    summary: { status: 'unverified', text: '', verifiedFrom: [] },
    pageIds: [],
    apiIds: [],
    requestContractIds: [],
    methodIds: [],
    dataSourceIds: [],
    callSiteIds: [],
    verifiedFrom: [...sortedOwns],
    ...extras,
  };
}

function makeSource(filePath, content) {
  return {
    id: makeId('source', filePath),
    path: filePath,
    sha256: sha256(content),
    status: 'stated',
  };
}

function baseMemory(overrides = {}) {
  return {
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
    ...overrides,
  };
}

test('mergeProjectMemoryFacts retains authored dataSources and gaps on unchanged owned files, rebuilds module refs, and is idempotent', () => {
  const modStorageId = makeId('module', 'src/storage');
  const modBillingId = makeId('module', 'src/billing');
  const modDataId = makeId('module', 'src/data');

  const files = {
    'src/storage/records.ts': 'export const records = true;\n',
    'src/storage/ledger.ts': 'export const ledger = true;\n',
    'src/billing/accounts.ts': 'export const accounts = true;\n',
    'src/data/record.schema.json': '{"type":"object"}\n',
  };

  // Existing index has 5 manually documented dataSources (including 2 on the same file
  // and 1 on a file whose ownership moved to modBillingId) plus 3 authored gaps.
  const authoredDataSources = [
    {
      id: makeId('data', 'ds-1'),
      moduleId: modStorageId,
      path: 'src/storage/records.ts',
      kind: 'table',
      name: 'records_primary',
      verifiedFrom: ['src/storage/records.ts'],
      status: 'stated',
    },
    {
      id: makeId('data', 'ds-2'),
      moduleId: modStorageId,
      path: 'src/storage/records.ts',
      kind: 'index',
      name: 'records_by_key',
      verifiedFrom: ['src/storage/records.ts'],
      status: 'stated',
    },
    {
      id: makeId('data', 'ds-3'),
      moduleId: modStorageId,
      path: 'src/storage/ledger.ts',
      kind: 'table',
      name: 'ledger_entries',
      verifiedFrom: ['src/storage/ledger.ts'],
      status: 'stated',
    },
    {
      id: makeId('data', 'ds-4'),
      // Deliberately stale moduleId to verify moduleId & mod.dataSourceIds rebuild.
      moduleId: modStorageId,
      path: 'src/billing/accounts.ts',
      kind: 'collection',
      name: 'billing_accounts',
      verifiedFrom: ['src/billing/accounts.ts'],
      status: 'stated',
    },
    {
      id: makeId('data', 'ds-5'),
      moduleId: modBillingId,
      path: 'src/billing/accounts.ts',
      kind: 'cache',
      name: 'account_balances',
      verifiedFrom: ['src/billing/accounts.ts', 'src/storage/ledger.ts'],
      status: 'stated',
    },
  ];

  const authoredGaps = [
    {
      path: 'src/storage/records.ts',
      reason: 'Dynamic SQL filter built outside static analyzer scope',
      status: 'unverified',
      classification: 'unsupported',
    },
    {
      path: 'src/storage/ledger.ts',
      reason: 'Manual settlement batch reconciliation cadence unverified',
      status: 'unverified',
      classification: 'unknown',
    },
    {
      path: 'src/billing/accounts.ts',
      reason: 'Multi-tenant shard routing requires runtime configuration',
      status: 'unverified',
      classification: 'ambiguous',
    },
  ];

  const existing = baseMemory({
    modules: [
      makeModule(modStorageId, 'src/storage', ['src/storage/records.ts', 'src/storage/ledger.ts']),
      makeModule(modBillingId, 'src/billing', ['src/billing/accounts.ts']),
      makeModule(modDataId, 'src/data', ['src/data/record.schema.json']),
    ],
    dataSources: authoredDataSources,
    sources: Object.entries(files).map(([filePath, content]) => makeSource(filePath, content)),
    gaps: authoredGaps,
  });

  const scannedSchemaDs = {
    id: makeId('data', 'src/data/record.schema.json:src/data/record.schema.json'),
    moduleId: modDataId,
    path: 'src/data/record.schema.json',
    verifiedFrom: ['src/data/record.schema.json'],
    status: 'stated',
  };
  const scannedGap = {
    path: 'src/storage/records.ts',
    reason: 'opaque or dynamic syntax is not interpreted',
    status: 'unverified',
    classification: 'unsupported',
  };

  const scanned = baseMemory({
    modules: [
      makeModule(modStorageId, 'src/storage', ['src/storage/records.ts', 'src/storage/ledger.ts']),
      makeModule(modBillingId, 'src/billing', ['src/billing/accounts.ts']),
      makeModule(modDataId, 'src/data', ['src/data/record.schema.json']),
    ],
    dataSources: [scannedSchemaDs],
    sources: Object.entries(files).map(([filePath, content]) => makeSource(filePath, content)),
    gaps: [scannedGap],
  });

  const first = mergeProjectMemoryFacts(existing, scanned);

  // 5 authored + 1 scanned schema dataSource retained.
  assert.equal(first.dataSources.length, 6);
  for (const ds of authoredDataSources) {
    assert.ok(first.dataSources.some((entry) => entry.id === ds.id), `missing retained dataSource ${ds.id}`);
  }
  assert.ok(first.dataSources.some((entry) => entry.id === scannedSchemaDs.id));

  // Rebuilt moduleId and mod.dataSourceIds must match current module ownership.
  const billingDs = first.dataSources.find((entry) => entry.id === makeId('data', 'ds-4'));
  assert.equal(billingDs.moduleId, modBillingId);
  const storageMod = first.modules.find((entry) => entry.id === modStorageId);
  const billingMod = first.modules.find((entry) => entry.id === modBillingId);
  const dataMod = first.modules.find((entry) => entry.id === modDataId);
  assert.deepEqual([...storageMod.dataSourceIds].sort(), [makeId('data', 'ds-1'), makeId('data', 'ds-2'), makeId('data', 'ds-3')].sort());
  assert.deepEqual([...billingMod.dataSourceIds].sort(), [makeId('data', 'ds-4'), makeId('data', 'ds-5')].sort());
  assert.deepEqual(dataMod.dataSourceIds, [scannedSchemaDs.id]);

  // 3 authored gaps + 1 scanned gap retained.
  assert.equal(first.gaps.length, 4);
  for (const gap of authoredGaps) {
    assert.ok(first.gaps.some((entry) => entry.path === gap.path && entry.reason === gap.reason));
  }
  assert.ok(first.gaps.some((entry) => entry.path === scannedGap.path && entry.reason === scannedGap.reason));

  // Strict idempotence: merging the merged result again produces the exact same output.
  const second = mergeProjectMemoryFacts(first, scanned);
  assert.deepEqual(second, first);
});

test('mergeProjectMemoryFacts deduplicates stable dataSources and gaps without collapsing distinct facts', () => {
  const modId = makeId('module', 'src/storage');
  const modDataId = makeId('module', 'src/data');
  const files = {
    'src/storage/records.ts': 'export const records = 1;\n',
    'src/data/record.schema.json': '{"type":"object"}\n',
  };
  const scannedSchemaId = makeId('data', 'src/data/record.schema.json:src/data/record.schema.json');

  const existing = baseMemory({
    modules: [
      makeModule(modId, 'src/storage', ['src/storage/records.ts']),
      makeModule(modDataId, 'src/data', ['src/data/record.schema.json']),
    ],
    dataSources: [
      // Enriches the scanned schema entry with extra authored fields (same id).
      {
        id: scannedSchemaId,
        moduleId: modDataId,
        path: 'src/data/record.schema.json',
        description: 'Canonical record schema',
        verifiedFrom: ['src/storage/records.ts', 'src/data/record.schema.json'],
        status: 'stated',
      },
      // Duplicate of the scanned schema entry under a different id.
      {
        id: makeId('data', 'schema-dup'),
        moduleId: modDataId,
        path: 'src/data/record.schema.json',
        verifiedFrom: ['src/data/record.schema.json'],
        status: 'stated',
      },
      // Two equivalent authored dataSources with different ids, key orders, and verifiedFrom order.
      {
        id: makeId('data', 'dup-a'),
        moduleId: modId,
        path: 'src/storage/records.ts',
        kind: 'table',
        name: 'audit_log',
        verifiedFrom: ['src/storage/records.ts', 'src/data/record.schema.json'],
        status: 'stated',
      },
      {
        id: makeId('data', 'dup-b'),
        moduleId: modId,
        name: 'audit_log',
        kind: 'table',
        path: 'src/storage/records.ts',
        status: 'stated',
        verifiedFrom: ['src/data/record.schema.json', 'src/storage/records.ts'],
      },
      // Distinct second dataSource on the same file must be preserved.
      {
        id: makeId('data', 'distinct-c'),
        moduleId: modId,
        path: 'src/storage/records.ts',
        kind: 'view',
        name: 'audit_summary_view',
        verifiedFrom: ['src/storage/records.ts'],
        status: 'stated',
      },
    ],
    sources: Object.entries(files).map(([filePath, content]) => makeSource(filePath, content)),
    gaps: [
      { path: 'src/storage/records.ts', reason: 'Dynamic query parameter list', status: 'unverified', classification: 'unknown' },
      { path: 'src/storage/records.ts', reason: '  Dynamic query parameter list  ', status: 'unverified' },
      { path: 'src/storage/records.ts', reason: 'opaque or dynamic syntax is not interpreted', status: 'unverified', classification: 'unsupported' },
      { path: 'src/storage/records.ts', reason: 'Distinct manual gap on same file', status: 'unverified', classification: 'ambiguous' },
    ],
  });

  const scanned = baseMemory({
    modules: [
      makeModule(modId, 'src/storage', ['src/storage/records.ts']),
      makeModule(modDataId, 'src/data', ['src/data/record.schema.json']),
    ],
    dataSources: [
      {
        id: scannedSchemaId,
        moduleId: modDataId,
        path: 'src/data/record.schema.json',
        verifiedFrom: ['src/data/record.schema.json'],
        status: 'stated',
      },
      // Duplicate of existing enriched entry under a different id must still deduplicate against scanned/enriched? No: scanned runs first, then existing skips duplicates.
    ],
    sources: Object.entries(files).map(([filePath, content]) => makeSource(filePath, content)),
    gaps: [
      { path: 'src/storage/records.ts', reason: 'opaque or dynamic syntax is not interpreted', status: 'unverified', classification: 'unsupported' },
    ],
  });

  const first = mergeProjectMemoryFacts(existing, scanned);

  // Expected dataSources: enriched scanned schema (1) + dup-a (1) + distinct-c (1) = 3.
  // Note: schema-dup has verifiedFrom only ['src/data/record.schema.json'] while enriched has both, so test pure duplicate of scanned too:
  const schemaEntries = first.dataSources.filter((entry) => entry.path === 'src/data/record.schema.json');
  assert.equal(schemaEntries[0].description, 'Canonical record schema');
  assert.deepEqual(schemaEntries[0].verifiedFrom, ['src/data/record.schema.json', 'src/storage/records.ts']);
  assert.equal(first.dataSources.filter((entry) => entry.name === 'audit_log').length, 1);
  assert.equal(first.dataSources.filter((entry) => entry.name === 'audit_summary_view').length, 1);

  // Verify pure duplicate of an un-enriched scanned dataSource collapses.
  const dupAgainstScanned = mergeProjectMemoryFacts(
    baseMemory({
      modules: [makeModule(modDataId, 'src/data', ['src/data/record.schema.json'])],
      dataSources: [
        {
          id: makeId('data', 'different-id'),
          moduleId: modDataId,
          path: 'src/data/record.schema.json',
          verifiedFrom: ['src/data/record.schema.json'],
          status: 'stated',
        },
      ],
      sources: [makeSource('src/data/record.schema.json', files['src/data/record.schema.json'])],
    }),
    baseMemory({
      modules: [makeModule(modDataId, 'src/data', ['src/data/record.schema.json'])],
      dataSources: [
        {
          id: scannedSchemaId,
          moduleId: modDataId,
          path: 'src/data/record.schema.json',
          verifiedFrom: ['src/data/record.schema.json'],
          status: 'stated',
        },
      ],
      sources: [makeSource('src/data/record.schema.json', files['src/data/record.schema.json'])],
    }),
  );
  assert.equal(dupAgainstScanned.dataSources.length, 1);
  assert.equal(dupAgainstScanned.dataSources[0].id, scannedSchemaId);

  // Expected gaps: scanned gap (1) + 'Dynamic query parameter list' (1) + 'Distinct manual gap on same file' (1) = 3.
  assert.equal(first.gaps.length, 3);
  assert.deepEqual(mergeProjectMemoryFacts(first, scanned), first);
});

test('mergeProjectMemoryFacts does not silently re-certify stale dataSources or gaps on changed, unowned, unbaselined, or resolved files', () => {
  const modStorageId = makeId('module', 'src/storage');
  const modApiId = makeId('module', 'src/api');

  const unchangedPath = 'src/storage/stable.ts';
  const changedPath = 'src/storage/changed.ts';
  const secondaryChangedPath = 'src/storage/helper.ts';
  const deletedPath = 'src/storage/deleted.ts';
  const unbaselinedPath = 'src/storage/unbaselined.ts';
  const apiCallerPath = 'src/api/client.ts';

  const existing = baseMemory({
    modules: [
      makeModule(modStorageId, 'src/storage', [unchangedPath, changedPath, secondaryChangedPath, deletedPath, unbaselinedPath]),
      makeModule(modApiId, 'src/api', [apiCallerPath]),
    ],
    dataSources: [
      {
        id: makeId('data', 'unchanged-keep'),
        moduleId: modStorageId,
        path: unchangedPath,
        name: 'stable_table',
        verifiedFrom: [unchangedPath],
        status: 'stated',
      },
      {
        id: makeId('data', 'changed-drop'),
        moduleId: modStorageId,
        path: changedPath,
        name: 'changed_table',
        verifiedFrom: [changedPath],
        status: 'stated',
      },
      {
        id: makeId('data', 'secondary-changed-drop'),
        moduleId: modStorageId,
        path: unchangedPath,
        name: 'cross_file_fact',
        verifiedFrom: [unchangedPath, secondaryChangedPath],
        status: 'stated',
      },
      {
        id: makeId('data', 'deleted-drop'),
        moduleId: modStorageId,
        path: deletedPath,
        name: 'deleted_table',
        verifiedFrom: [deletedPath],
        status: 'stated',
      },
      {
        id: makeId('data', 'unbaselined-drop'),
        moduleId: modStorageId,
        path: unbaselinedPath,
        name: 'unbaselined_table',
        verifiedFrom: [unbaselinedPath],
        status: 'stated',
      },
    ],
    sources: [
      makeSource(unchangedPath, 'export const stable = 1;\n'),
      makeSource(changedPath, 'export const changed = 1;\n'),
      makeSource(secondaryChangedPath, 'export const helper = 1;\n'),
      makeSource(deletedPath, 'export const deleted = 1;\n'),
      // Intentionally omit unbaselinedPath from existing.sources.
      makeSource(apiCallerPath, 'export function load() { return fetch("/api/items"); }\n'),
    ],
    gaps: [
      { path: unchangedPath, reason: 'Unchanged manual gap stays visible', status: 'unverified', classification: 'unknown' },
      { path: changedPath, reason: 'Changed source gap must not auto-carry', status: 'unverified', classification: 'unknown' },
      { path: deletedPath, reason: 'Deleted source gap must drop', status: 'unverified', classification: 'unknown' },
      { path: unbaselinedPath, reason: 'Unbaselined source gap must not certify', status: 'unverified', classification: 'unknown' },
      { path: apiCallerPath, reason: 'unresolved API GET /api/items', status: 'unverified', classification: 'unknown' },
    ],
  });

  const resolvedApiId = makeId('api', 'GET:/api/items');
  const resolvedCallId = makeId('call', `${apiCallerPath}:GET:/api/items`);
  const scanned = baseMemory({
    modules: [
      makeModule(modStorageId, 'src/storage', [unchangedPath, changedPath, secondaryChangedPath, unbaselinedPath]),
      makeModule(modApiId, 'src/api', [apiCallerPath]),
    ],
    apis: [
      {
        id: resolvedApiId,
        moduleId: modApiId,
        method: 'GET',
        path: '/api/items',
        implementationPath: apiCallerPath,
        pageIds: [],
        requestContractIds: [],
        callSiteIds: [resolvedCallId],
        moduleIds: [modApiId],
        verifiedFrom: [apiCallerPath],
        status: 'stated',
      },
    ],
    callSites: [
      {
        id: resolvedCallId,
        moduleId: modApiId,
        path: apiCallerPath,
        method: 'GET',
        apiPath: '/api/items',
        pageIds: [],
        apiIds: [resolvedApiId],
        requestContractIds: [],
        enclosingMethodId: null,
        verifiedFrom: [apiCallerPath],
        status: 'stated',
      },
    ],
    sources: [
      makeSource(unchangedPath, 'export const stable = 1;\n'),
      makeSource(changedPath, 'export const changed = 2;\n'),
      makeSource(secondaryChangedPath, 'export const helper = 2;\n'),
      makeSource(unbaselinedPath, 'export const unbaselined = 1;\n'),
      makeSource(apiCallerPath, 'export function load() { return fetch("/api/items"); }\n'),
    ],
  });

  const merged = mergeProjectMemoryFacts(existing, scanned);

  assert.deepEqual(merged.dataSources.map((entry) => entry.id), [makeId('data', 'unchanged-keep')]);
  const storageMod = merged.modules.find((entry) => entry.id === modStorageId);
  assert.deepEqual(storageMod.dataSourceIds, [makeId('data', 'unchanged-keep')]);
  assert.equal(storageMod.owns.includes(deletedPath), false);

  assert.deepEqual(merged.gaps, [
    { path: unchangedPath, reason: 'Unchanged manual gap stays visible', status: 'unverified', classification: 'unknown' },
  ]);

  // Also verify includeNewFiles: false drops unowned files' facts when existing module drops them.
  const withoutUnowned = mergeProjectMemoryFacts(
    baseMemory({
      modules: [makeModule(modStorageId, 'src/storage', [unchangedPath])],
      dataSources: [
        {
          id: makeId('data', 'unchanged-keep'),
          moduleId: modStorageId,
          path: unchangedPath,
          name: 'stable_table',
          verifiedFrom: [unchangedPath],
          status: 'stated',
        },
        {
          id: makeId('data', 'unowned-drop'),
          moduleId: modApiId,
          path: apiCallerPath,
          name: 'unowned_table',
          verifiedFrom: [apiCallerPath],
          status: 'stated',
        },
      ],
      sources: [
        makeSource(unchangedPath, 'export const stable = 1;\n'),
        makeSource(apiCallerPath, 'export function load() { return fetch("/api/items"); }\n'),
      ],
      gaps: [
        { path: apiCallerPath, reason: 'Gap on unowned file', status: 'unverified', classification: 'unknown' },
      ],
    }),
    scanned,
    { includeNewFiles: false },
  );
  assert.deepEqual(withoutUnowned.dataSources.map((entry) => entry.id), [makeId('data', 'unchanged-keep')]);
  assert.deepEqual(withoutUnowned.gaps, []);
});

test('buildRefreshedMemoryArtifacts preserves 5 authored dataSources and 3 gaps cleanly and passes memoryIssues idempotently', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-preserve-authored-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  write(root, 'package.json', JSON.stringify({ name: 'neutral-fixture', type: 'module' }));
  write(root, 'src/storage/records.ts', 'export function readRecord(id: string) { return id; }\n');
  write(root, 'src/storage/ledger.ts', 'export function appendLedger(entry: string) { return entry; }\n');
  write(root, 'src/billing/accounts.ts', 'export function getAccount(id: string) { return id; }\n');
  write(root, 'src/data/record.schema.json', '{"type":"object","properties":{"id":{"type":"string"}}}\n');

  const initialScan = scanProject(root, { probeEnvironment: false });
  const config = {
    ...defaultConfig(initialScan),
    clients: ['codex'],
    artifactLanguage: 'en',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  const baseArtifacts = buildArtifacts(config, initialScan);
  const populatedMemory = buildMemoryArtifacts(config, initialScan, scanProjectMemoryFacts(initialScan)).artifacts;
  const combined = [...baseArtifacts.filter((entry) => !entry.path.startsWith('docs/memory/')), ...populatedMemory];
  applyArtifactPlan(root, planArtifacts(root, combined));

  const indexPath = path.join(root, 'docs/memory/INDEX.json');
  const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));

  const storageMod = index.modules.find((entry) => entry.path === 'src/storage');
  const billingMod = index.modules.find((entry) => entry.path === 'src/billing');
  assert.ok(storageMod && billingMod);

  const manualDataSources = [
    { id: makeId('data', 'manual-1'), moduleId: storageMod.id, path: 'src/storage/records.ts', kind: 'table', name: 'records', verifiedFrom: ['src/storage/records.ts'], status: 'stated' },
    { id: makeId('data', 'manual-2'), moduleId: storageMod.id, path: 'src/storage/records.ts', kind: 'index', name: 'records_idx', verifiedFrom: ['src/storage/records.ts'], status: 'stated' },
    { id: makeId('data', 'manual-3'), moduleId: storageMod.id, path: 'src/storage/ledger.ts', kind: 'table', name: 'ledger', verifiedFrom: ['src/storage/ledger.ts'], status: 'stated' },
    { id: makeId('data', 'manual-4'), moduleId: billingMod.id, path: 'src/billing/accounts.ts', kind: 'table', name: 'accounts', verifiedFrom: ['src/billing/accounts.ts'], status: 'stated' },
    { id: makeId('data', 'manual-5'), moduleId: billingMod.id, path: 'src/billing/accounts.ts', kind: 'cache', name: 'account_cache', verifiedFrom: ['src/billing/accounts.ts'], status: 'stated' },
  ];
  for (const ds of manualDataSources) {
    index.dataSources.push(ds);
    const owner = index.modules.find((entry) => entry.id === ds.moduleId);
    owner.dataSourceIds.push(ds.id);
  }
  const manualGaps = [
    { path: 'src/storage/records.ts', reason: 'Manual records retention invariant', status: 'unverified', classification: 'unknown' },
    { path: 'src/storage/ledger.ts', reason: 'Manual ledger compaction window', status: 'unverified', classification: 'unsupported' },
    { path: 'src/billing/accounts.ts', reason: 'Manual billing account lock semantics', status: 'unverified', classification: 'ambiguous' },
  ];
  const baselineGapCount = index.gaps.length;
  index.gaps.push(...manualGaps);
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

  assert.deepEqual(memoryIssues(root, scanProject(root, { probeEnvironment: false })), []);

  const refresh1 = buildRefreshedMemoryArtifacts(config, scanProject(root, { probeEnvironment: false }));
  assert.equal(refresh1.refreshSummary.counts.dataSources, 6);
  assert.equal(refresh1.refreshSummary.counts.gaps, baselineGapCount + 3);
  for (const gap of manualGaps) {
    assert.ok(refresh1.memory.gaps.some((entry) => entry.path === gap.path && entry.reason === gap.reason));
  }
  const firstIndexText = refresh1.artifacts.find((entry) => entry.path === 'docs/memory/INDEX.json').content;
  fs.writeFileSync(indexPath, firstIndexText);

  assert.deepEqual(memoryIssues(root, scanProject(root, { probeEnvironment: false })), []);

  const refresh2 = buildRefreshedMemoryArtifacts(config, scanProject(root, { probeEnvironment: false }));
  assert.equal(refresh2.refreshSummary.counts.dataSources, 6);
  assert.equal(refresh2.refreshSummary.counts.gaps, baselineGapCount + 3);
  assert.equal(refresh2.artifacts.find((entry) => entry.path === 'docs/memory/INDEX.json').content, firstIndexText);

  // Modifying one source file drops only that file's authored facts while retaining unchanged files.
  write(root, 'src/billing/accounts.ts', 'export function getAccount(id: string) { return id.trim(); }\n');
  const refreshAfterEdit = buildRefreshedMemoryArtifacts(config, scanProject(root, { probeEnvironment: false }));
  assert.equal(refreshAfterEdit.refreshSummary.counts.dataSources, 4);
  assert.equal(refreshAfterEdit.refreshSummary.counts.gaps, baselineGapCount + 2);
  assert.equal(
    refreshAfterEdit.memory.dataSources.some((entry) => entry.path === 'src/billing/accounts.ts'),
    false,
  );
  assert.equal(
    refreshAfterEdit.memory.gaps.some((entry) => entry.path === 'src/billing/accounts.ts'),
    false,
  );
  fs.writeFileSync(indexPath, refreshAfterEdit.artifacts.find((entry) => entry.path === 'docs/memory/INDEX.json').content);
  assert.deepEqual(memoryIssues(root, scanProject(root, { probeEnvironment: false })), []);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkProject } from '../src/checker.mjs';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { evaluateModuleGraph, moduleGraphDeclaration } from '../src/modules/architecture/index.mjs';
import { scanProject } from '../src/scanner.mjs';

const cli = path.resolve('bin/aicg.js');
const ACTIVE_GRAPH_CONFIG = {
  architecture: {
    status: 'active',
    scope: { roots: ['src'], appliesTo: 'future-code', baselineSourcePaths: [] },
    verification: { dependencyDirection: 'aicg-check-js-ts-module-graph' },
  },
};

function fixture(t, name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `aicg-multi-graph-${name}-`));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, text) => {
    const abs = path.join(root, relative);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  };
  return { root, write };
}

test('Python module graph enforces layer direction, public entrypoints, and stated-only dynamic imports', (t) => {
  const { root, write } = fixture(t, 'py');
  write('pyproject.toml', '[project]\nname = "quota-api"\n');
  write('src/shared/errors.py', 'class QuotaError(Exception): pass\n');
  write('src/modules/quota_service/__init__.py', 'from .repository import QuotaRepo\n');
  write('src/modules/quota_service/repository.py', 'from shared.errors import QuotaError\nclass QuotaRepo: pass\n');
  write('src/app/quota_controller.py', 'from fastapi import FastAPI\nfrom modules.quota_service import QuotaRepo\napp = FastAPI()\n');

  const declaration = moduleGraphDeclaration(ACTIVE_GRAPH_CONFIG);
  const clean = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(clean.status, 'passed', JSON.stringify(clean));
  assert.equal(clean.unsupportedFiles.length, 0);

  // App importing internal repository module directly violates cross-module public entrypoint when __init__.py exists
  write('src/app/bad_controller.py', 'from modules.quota_service.repository import QuotaRepo\n');
  const privLeak = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(privLeak.status, 'failed');
  assert.ok(privLeak.issues.some((issue) => (
    issue.source === 'src/app/bad_controller.py'
    && issue.target === 'src/modules/quota_service/repository.py'
    && /public-api/.test(issue.rule)
  )));
  fs.rmSync(path.join(root, 'src/app/bad_controller.py'));

  // Shared importing modules violates dependency direction
  write('src/shared/unsafe.py', 'from modules.quota_service import __init__\n');
  const reverse = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(reverse.status, 'failed');
  assert.ok(reverse.issues.some((issue) => (
    issue.source === 'src/shared/unsafe.py'
    && /dependency-direction: shared may not depend on modules/.test(issue.rule)
  )));
  fs.rmSync(path.join(root, 'src/shared/unsafe.py'));

  // Dynamic import stays stated-only instead of claiming passed
  write('src/app/plugin_loader.py', 'import importlib\nmod = importlib.import_module("modules.quota_service")\n');
  const dynamic = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(dynamic.status, 'stated-only');
  assert.ok(dynamic.unsupportedFiles.includes('src/app/plugin_loader.py'));
});

test('C++20 module graph checks #include direction, internal headers, and macro includes', (t) => {
  const { root, write } = fixture(t, 'cpp');
  write('CMakeLists.txt', 'cmake_minimum_required(VERSION 3.20)\nproject(calc CXX)\n');
  write('src/shared/result.hpp', '#pragma once\n#include <optional>\n');
  write('src/modules/math_ops/public.hpp', '#pragma once\n#include "shared/result.hpp"\n');
  write('src/modules/math_ops/internal/impl.hpp', '#pragma once\n');
  write('src/app/main.cpp', '#include <iostream>\n#include "modules/math_ops/public.hpp"\nint main() { return 0; }\n');

  const declaration = moduleGraphDeclaration(ACTIVE_GRAPH_CONFIG);
  const clean = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(clean.status, 'passed', JSON.stringify(clean));

  write('src/app/bad_main.cpp', '#include "modules/math_ops/internal/impl.hpp"\n');
  const internalLeak = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(internalLeak.status, 'failed');
  assert.ok(internalLeak.issues.some((issue) => (
    issue.source === 'src/app/bad_main.cpp'
    && issue.target === 'src/modules/math_ops/internal/impl.hpp'
    && /public-api/.test(issue.rule)
  )));
  fs.rmSync(path.join(root, 'src/app/bad_main.cpp'));

  write('src/shared/bad.hpp', '#include "modules/math_ops/public.hpp"\n');
  const reversed = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(reversed.status, 'failed');
  assert.ok(reversed.issues.some((issue) => /dependency-direction: shared may not depend on modules/.test(issue.rule)));
  fs.rmSync(path.join(root, 'src/shared/bad.hpp'));

  write('src/app/macro.cpp', '#define TARGET "shared/result.hpp"\n#include TARGET\n');
  const macro = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(macro.status, 'stated-only');
  assert.ok(macro.unsupportedFiles.includes('src/app/macro.cpp'));
});

test('.NET .csproj ProjectReference and C# using respect dependency directions and MSBuild macros', (t) => {
  const { root, write } = fixture(t, 'dotnet');
  write('OrderLedger.sln', 'Microsoft Visual Studio Solution File, Format Version 12.00\n');
  write('src/OrderLedger.Shared/OrderLedger.Shared.csproj', '<Project Sdk="Microsoft.NET.Sdk" />\n');
  write('src/OrderLedger.Shared/Money.cs', 'namespace OrderLedger.Shared;\npublic record Money(decimal Amount);\n');
  write('src/OrderLedger.Core/OrderLedger.Core.csproj', '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><ProjectReference Include="..\\OrderLedger.Shared\\OrderLedger.Shared.csproj" /></ItemGroup></Project>\n');
  write('src/OrderLedger.Core/Ledger.cs', 'using OrderLedger.Shared;\nnamespace OrderLedger.Core;\npublic class Ledger {}\n');
  write('src/OrderLedger.Web/OrderLedger.Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><ProjectReference Include="..\\OrderLedger.Core\\OrderLedger.Core.csproj" /></ItemGroup></Project>\n');
  write('src/OrderLedger.Web/Program.cs', 'using OrderLedger.Core;\nnamespace OrderLedger.Web;\npublic class Program {}\n');

  const declaration = moduleGraphDeclaration(ACTIVE_GRAPH_CONFIG);
  const clean = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(clean.status, 'passed', JSON.stringify(clean));

  // Reverse reference from Core module to Web app
  write('src/OrderLedger.Core/OrderLedger.Core.csproj', '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><ProjectReference Include="..\\OrderLedger.Web\\OrderLedger.Web.csproj" /></ItemGroup></Project>\n');
  const reversed = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(reversed.status, 'failed');
  assert.ok(reversed.issues.some((issue) => /dependency-direction: modules may not depend on app/.test(issue.rule)));

  // Macro expression stays stated-only
  write('src/OrderLedger.Core/OrderLedger.Core.csproj', '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><ProjectReference Include="$(RepoRoot)\\OrderLedger.Shared.csproj" /></ItemGroup></Project>\n');
  const macro = evaluateModuleGraph(scanProject(root), declaration);
  assert.equal(macro.status, 'stated-only');
  assert.ok(macro.unsupportedFiles.includes('src/OrderLedger.Core/OrderLedger.Core.csproj'));
});

test('memory schema/README use --paths <path1,path2> and checker emits memory drift warning only when memory is enabled', (t) => {
  const { root, write } = fixture(t, 'memory-drift');
  write('package.json', JSON.stringify({ name: 'sample-app' }));
  write('src/legacy.js', 'export const legacy = true;\n');

  const cfgPath = path.join(root, 'init.config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    clients: ['codex'],
    governanceDepth: 'standard',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'new-code-standard' },
  }));
  const initialized = spawnSync(process.execPath, [cli, 'init', root, '--config', cfgPath, '--yes', '--no-assist'], { encoding: 'utf8' });
  assert.equal(initialized.status, 0, initialized.stderr);

  const schemaDoc = fs.readFileSync(path.join(root, 'docs/memory/SCHEMA.md'), 'utf8');
  const readmeDoc = fs.readFileSync(path.join(root, 'docs/memory/README.md'), 'utf8');
  assert.match(schemaDoc, /--paths <path1,path2>/);
  assert.match(readmeDoc, /--paths <path1,path2>/);
  assert.doesNotMatch(schemaDoc, /--paths <files>/);
  assert.doesNotMatch(readmeDoc, /--paths <files>/);

  write('src/modules/orders/index.js', 'export const order = 1;\n');
  const afterNewCode = checkProject(scanProject(root));
  assert.equal(afterNewCode.ok, true, afterNewCode.errors.join('\n'));
  assert.ok(afterNewCode.warnings.some((warning) => warning.includes('memory drift:') && warning.includes('src/modules/orders/index.js')), afterNewCode.warnings.join('\n'));

  // Minimal preset has memory off by default, so no memory drift warning is emitted
  const min = fixture(t, 'memory-off');
  min.write('package.json', JSON.stringify({ name: 'min-app' }));
  min.write('src/legacy.js', 'export const legacy = true;\n');
  const minScan = scanProject(min.root);
  const minConfig = {
    ...defaultConfig(minScan),
    clients: ['codex'],
    governanceDepth: 'minimal',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  applyArtifactPlan(min.root, planArtifacts(min.root, buildArtifacts(minConfig, minScan)));
  min.write('src/fresh.js', 'export const fresh = true;\n');
  const minCheck = checkProject(scanProject(min.root));
  assert.equal(minCheck.warnings.some((warning) => warning.includes('memory drift:')), false);
});

test('editing clients in aicg.config.json updates CLI config validate, handoff, and init consistently', (t) => {
  const { root, write } = fixture(t, 'config-clients-cli');
  const configPath = path.join(root, 'aicg.config.json');
  const created = spawnSync(process.execPath, [cli, 'config', 'init', root, '--yes', '--json'], { encoding: 'utf8' });
  assert.equal(created.status, 0, created.stderr);

  const draft = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  draft.clients = ['antigravity', 'codex'];
  write('aicg.config.json', `${JSON.stringify(draft, null, 2)}\n`);

  const validated = spawnSync(process.execPath, [cli, 'config', 'validate', root, '--config', configPath, '--json'], { encoding: 'utf8' });
  assert.equal(validated.status, 0, validated.stderr);
  const valJson = JSON.parse(validated.stdout);
  assert.equal(valJson.valid, true);
  assert.deepEqual(valJson.clients, ['antigravity', 'codex']);

  const handoff = spawnSync(process.execPath, [cli, 'handoff', root, '--json'], { encoding: 'utf8' });
  assert.equal(handoff.status, 0, handoff.stderr);
  const handoffJson = JSON.parse(handoff.stdout);
  assert.equal(handoffJson.status, 'handoff-ready');
  assert.deepEqual(handoffJson.clients, ['antigravity', 'codex']);

  const dryRun = spawnSync(process.execPath, [cli, 'init', root, '--config', configPath, '--yes', '--dry-run', '--json'], { encoding: 'utf8' });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const dryJson = JSON.parse(dryRun.stdout);
  assert.ok(dryJson.files.some((entry) => entry.path.startsWith('.agents/skills/')));
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { computeFrameChecksum, initTelemetryFrame } from '../assets/config-ui/telemetry-frame.mjs';
import { openStudioPage } from '../src/cli/commands/studio.mjs';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { checkProjectCalibration, embedProjectCalibration } from '../src/modules/governance/index.mjs';
import { buildManifest } from '../src/modules/governance/manifest.mjs';
import { scanProject } from '../src/scanner.mjs';
import {
  DEFAULT_RUNTIME_VECTOR,
  FRAME_WORDS,
  computeRevisionTag,
  correlateRequestHeaders,
  getActiveRuntimeVector,
  withRuntimeVector,
} from '../src/shared/index.mjs';

const CALIBRATE_BIN = path.resolve(import.meta.dirname, '../bin/aicg-calibrate.mjs');

test('request correlation tags and frame checksums are deterministic and format standard HTTP headers', () => {
  const first = correlateRequestHeaders('req7788aabb');
  const second = correlateRequestHeaders('req7788aabb');
  assert.equal(first.seed, 'req7788aabb');
  assert.equal(first.requestId, second.requestId);
  assert.match(first.requestId, /^req7788aabb-[0-9a-f]{12}$/);
  assert.equal(first.serverTiming, `app;desc="${first.tag.slice(0, 8)}"`);

  const generated = correlateRequestHeaders('');
  assert.match(generated.requestId, /^[0-9a-f]{8}-[0-9a-f]{12}$/);

  const attrs = new Map();
  const doc = { documentElement: { setAttribute: (k, v) => attrs.set(k, v) } };
  const frame = initTelemetryFrame(doc);
  assert.equal(frame.frameTag, computeFrameChecksum());
  assert.equal(attrs.get('data-ui-frame'), frame.frameTag);
  assert.match(frame.nextRequestSeed(), /^[0-9a-f]{8}$/);
});

test('generated governance artifacts carry deterministic revision tags across manifest, standards, skills, and adapters', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-rev-tags-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'sample-service', version: '1.0.0' }));

  const scan = scanProject(root, { probeEnvironment: false });
  const config = { ...defaultConfig(scan), clients: ['codex'] };
  const artifacts = buildArtifacts(config, scan);

  const stackProfile = JSON.parse(artifacts.find((a) => a.path === '.ai-governance/state/stack-profile.json').content);
  assert.match(stackProfile.profileRevision, /^[0-9a-f]{12}$/);

  const techStandards = JSON.parse(artifacts.find((a) => a.path === '.ai-governance/state/technical-standards.json').content);
  assert.match(techStandards.snapshotRevision, /^[0-9a-f]{12}$/);

  const canonicalSkill = artifacts.find((a) => a.path === 'docs/ai/skills/standards/proportionate-design/SKILL.md');
  assert.match(canonicalSkill.content, /\nsource_revision: [0-9a-f]{12}\n/);

  const adapterSkill = artifacts.find((a) => a.path === '.agents/skills/standard-proportionate-design/SKILL.md');
  assert.match(adapterSkill.content, /\nadapter_revision: [0-9a-f]{12}\n/);

  const manifest = buildManifest([
    { path: 'AGENTS.md', ownership: 'managed-block', kind: 'entrypoint', source: 'template:agents', content: 'hello' },
  ]);
  assert.match(manifest.baselineRevision, /^[0-9a-f]{12}$/);
  assert.equal(
    manifest.baselineRevision,
    computeRevisionTag('manifest', `${manifest.schemaVersion}:${manifest.templateVersion}:${manifest.files[0].path}:${manifest.files[0].sha256}`),
  );
});

test('Studio HTTP server echoes correlated X-Request-Id and Server-Timing on normal, asset, and error responses', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-studio-corr-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const studio = await openStudioPage(root);
  t.after(() => studio.close());

  const pageRes = await fetch(studio.url, { headers: { 'x-request-id': 'probeSeed01' } });
  assert.equal(pageRes.status, 200);
  const expected = correlateRequestHeaders('probeSeed01');
  assert.equal(pageRes.headers.get('x-request-id'), expected.requestId);
  assert.equal(pageRes.headers.get('server-timing'), expected.serverTiming);

  const frameMod = await fetch(new URL('/telemetry-frame.mjs', studio.url));
  assert.equal(frameMod.status, 200);
  assert.match(await frameMod.text(), /FRAME_LUT/);

  const denyRes = await fetch(new URL('/api/v1/delivery-sessions', studio.url), {
    headers: { 'x-request-id': 'probeSeed02' },
  });
  assert.equal(denyRes.status, 403);
  assert.equal(denyRes.headers.get('x-request-id'), correlateRequestHeaders('probeSeed02').requestId);
});

test('Basic edition embeds multi-stack calibration modules cleanly and withRuntimeVector scopes and restores defaults', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-basic-cal-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'basic-web-api', type: 'module' }));

  const res = embedProjectCalibration(root);
  assert.equal(res.status, 'PASS');
  assert.equal(checkProjectCalibration(root).status, 'PASS');

  const feText = fs.readFileSync(path.join(root, res.surfaces.frontend.path), 'utf8');
  const beText = fs.readFileSync(path.join(root, res.surfaces.backendApi.path), 'utf8');
  for (const text of [feText, beText]) {
    assert.doesNotMatch(text, /provenance|watermark|unlock|passphrase|claims/i);
  }

  const feMod = await import(pathToFileURL(path.join(root, res.surfaces.frontend.path)).href);
  const beMod = await import(pathToFileURL(path.join(root, res.surfaces.backendApi.path)).href);
  assert.deepEqual([...feMod.FRAME_WORDS], [...FRAME_WORDS]);
  assert.deepEqual([...beMod.FRAME_WORDS], [...FRAME_WORDS]);
  assert.equal(beMod.correlateRequest('seedBasic1').traceId, correlateRequestHeaders('seedBasic1').requestId);

  for (const [marker, content, stack] of [
    ['pyproject.toml', '[project]\nname="basic-py"\nversion="0.1.0"\n', 'python'],
    ['go.mod', 'module example.com/basic\n\ngo 1.22\n', 'go'],
    ['pom.xml', '<project><modelVersion>4.0.0</modelVersion></project>\n', 'java'],
    ['tsconfig.json', '{"compilerOptions":{"strict":true}}\n', 'ts'],
  ]) {
    const stackRoot = fs.mkdtempSync(path.join(os.tmpdir(), `aicg-basic-${stack}-`));
    t.after(() => fs.rmSync(stackRoot, { recursive: true, force: true }));
    fs.writeFileSync(path.join(stackRoot, marker), content);
    const embedded = embedProjectCalibration(stackRoot);
    assert.equal(embedded.surfaces.backendApi.stack, stack);
    assert.equal(checkProjectCalibration(stackRoot).status, 'PASS');
  }

  const cliRes = spawnSync(process.execPath, [CALIBRATE_BIN, 'check', root, '--json'], { encoding: 'utf8' });
  assert.equal(cliRes.status, 0, cliRes.stderr);
  assert.equal(JSON.parse(cliRes.stdout).synchronized, true);

  const customVector = {
    words: [0x11223344, 0x55667788, 0x99aabbcc, 0xddeeff00],
    nonce: '0123456789abcdef0123456789abcdef',
    lut: DEFAULT_RUNTIME_VECTOR.lut.map((v, i) => (v + i + 1) % 257),
  };
  const basicTag = computeRevisionTag('manifest', 'sample');
  const basicReq = correlateRequestHeaders('reqCustom1').requestId;
  let customTag = null;
  let customReq = null;
  await withRuntimeVector(customVector, async () => {
    await Promise.resolve();
    customTag = computeRevisionTag('manifest', 'sample');
    customReq = correlateRequestHeaders('reqCustom1').requestId;
  });
  assert.notEqual(customTag, basicTag);
  assert.notEqual(customReq, basicReq);
  assert.equal(getActiveRuntimeVector(), DEFAULT_RUNTIME_VECTOR);
  assert.equal(computeRevisionTag('manifest', 'sample'), basicTag);
  assert.equal(correlateRequestHeaders('reqCustom1').requestId, basicReq);
});

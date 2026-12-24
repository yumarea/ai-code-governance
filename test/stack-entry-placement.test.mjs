import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { architecturePlacementIssues, architectureProfileDocument, deriveArchitectureDecision } from '../src/modules/architecture/index.mjs';
import { classifyProject, discoverRepositoryFamily, scanInputFingerprint, scanProject } from '../src/modules/repository/index.mjs';
import { workspaceSnapshot } from '../src/modules/governance/independent-review.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-placement-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, text = '') => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  const scan = () => scanProject(root, { probeEnvironment: false });
  const configure = (stacks, extra = {}) => {
    const config = { stacks, initialization: { lifecycle: 'greenfield', source: 'config' }, ...extra };
    return { ...config, architecture: deriveArchitectureDecision(scan(), config) };
  };
  return { root, write, scan, configure };
}

test('Ruff caches cannot change scan inputs, lifecycle, stack, repository family, or review inventory', t => {
  const { root, write, scan } = fixture(t);
  const before = scanInputFingerprint(scan());
  write('.ruff_cache/CACHEDIR.TAG');
  write('pkg/.ruff_cache/v1/package.json', '{"dependencies":{"react":"19"}}');
  write('pkg/.ruff_cache/v1/.git', 'gitdir: .');
  write('pkg/.ruff_cache/v1/sentinel.py');
  const after = scan();
  assert.equal(scanInputFingerprint(after), before);
  assert.equal(classifyProject(after).codebase.lifecycle.value, 'greenfield');
  assert.deepEqual(after.stacks.map(stack => stack.id), ['generic-unknown']);
  assert.equal(discoverRepositoryFamily(root), null);
  assert.equal(workspaceSnapshot(root).entries.size, 0);
  write('src/.ruff_cache_source/probe.py');
  write('ruff.toml');
  assert.deepEqual(scan().files.map(file => file.relative).sort(), ['ruff.toml', 'src/.ruff_cache_source/probe.py']);
});

test('Python omits web entrypoints in advisory and active profiles without changing existing source baselines', t => {
  const { write, scan, configure } = fixture(t);
  write('pyproject.toml', '[project]\nname="sample"\n');
  write('src/setupTests.py');
  const stacks = scan().stacks.map(stack => stack.id);
  assert.deepEqual(stacks, ['backend-python']);
  for (const existingCodeStrategy of ['keep-existing', 'new-code-standard']) {
    const config = configure(stacks, { initialization: { lifecycle: 'existing', existingCodeStrategy, source: 'config' } });
    const profile = architectureProfileDocument(config);
    assert.deepEqual(profile.placement.entryFiles, ['main', 'index', 'app']);
    assert.deepEqual(architecturePlacementIssues(scan(), config), []);
    if (profile.status === 'active') {
      write('src/main.py');
      write('src/reportWebVitals.py');
      const refreshed = deriveArchitectureDecision(scan(), config, config.architecture);
      assert.deepEqual(refreshed.scope.baselineSourcePaths, ['src/setupTests.py']);
      assert.deepEqual(architecturePlacementIssues(scan(), config).map(message => message.split(':')[0]), ['src/reportWebVitals.py']);
    }
  }
});

test('selected frontend, Node and unknown stacks retain their applicable entrypoints', t => {
  const { write, scan, configure } = fixture(t);
  const names = stack => architectureProfileDocument(configure([stack])).placement.entryFiles;
  assert.ok(names('frontend-vue').includes('vite-env'));
  assert.ok(!names('frontend-vue').includes('reportWebVitals'));
  assert.ok(names('frontend-angular').includes('app.module'));
  assert.ok(names('backend-node').includes('app.module'));
  assert.ok(!names('backend-node').includes('vite-env'));
  assert.ok(names('generic-unknown').includes('vite-env'));
  const config = configure(['frontend-react']);
  for (const file of ['App.tsx', 'setupTests.ts', 'reportWebVitals.ts', 'vite-env.d.ts']) write('src/' + file);
  assert.deepEqual(architecturePlacementIssues(scan(), config), []);
});

test('mixed stacks limit frontend exceptions to the recorded frontend root, even in custom order', t => {
  const { write, scan, configure } = fixture(t);
  const config = configure(['frontend-react', 'backend-python'], {
    developmentUnits: [{ stack: 'backend-python', root: 'api' }, { stack: 'frontend-react', root: 'client' }],
  });
  const placement = architectureProfileDocument(config).placement;
  assert.ok(placement.entryFiles.includes('vite-env'));
  assert.ok(placement.entryFilesByRoot['client/src'].includes('vite-env'));
  assert.deepEqual(placement.entryFilesByRoot['api/src'], ['main', 'index', 'app']);
  write('client/src/vite-env.d.ts');
  write('api/src/main.py');
  assert.deepEqual(architecturePlacementIssues(scan(), config), []);
  write('api/src/vite-env.d.ts');
  assert.match(architecturePlacementIssues(scan(), config).join('\n'), /api\/src\/vite-env\.d\.ts/);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

function fixture(t) {
  const caller = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-version-'));
  t.after(() => fs.rmSync(caller, { recursive: true, force: true }));
  const root = path.join(caller, 'node_modules', 'ai-code-governance');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  // Git for Windows requires a regular file for the isolated global config.
  env.GIT_CONFIG_GLOBAL = path.join(caller, '.gitconfig');
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  env.GIT_CONFIG_NOSYSTEM = '1';
  function git(cwd, ...args) {
    return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
      { cwd, env, encoding: 'utf8' }).trim();
  }
  git(caller, 'init', '-q');
  git(caller, 'commit', '--allow-empty', '-qm', 'caller');
  for (const entry of ['bin', 'src', 'assets']) {
    fs.cpSync(new URL(`../${entry}`, import.meta.url), path.join(root, entry), { recursive: true });
  }
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...pkg, version: '0.12.2' }));
  fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.log\n');

  function version(flag, overrides = {}) {
    return execFileSync(process.execPath, [path.join(root, pkg.bin.aicg), flag],
      { cwd: caller, env: { ...env, ...overrides }, encoding: 'utf8' }).trim();
  }
  function checkout() {
    git(root, 'init', '-q');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'source');
    return `0.12.2+git.${git(root, 'rev-parse', 'HEAD').slice(0, 7)}`;
  }
  return { caller, root, git, version, checkout };
}

test('source version follows HEAD and untracked, staged and modified files', (t) => {
  const { root, git, version, checkout } = fixture(t);
  const clean = checkout();
  assert.equal(version('--version'), clean);
  fs.writeFileSync(path.join(root, 'ignored.log'), 'ignored');
  assert.equal(version('-V'), clean);
  const file = path.join(root, 'sample.txt');
  fs.writeFileSync(file, 'new');
  assert.equal(version('--version'), `${clean}.dirty`, 'untracked');
  git(root, 'add', 'sample.txt');
  assert.equal(version('-V'), `${clean}.dirty`, 'staged');
  git(root, 'commit', '-qm', 'add sample');
  const updated = `0.12.2+git.${git(root, 'rev-parse', 'HEAD').slice(0, 7)}`;
  assert.notEqual(updated, clean);
  assert.equal(version('--version'), updated);
  fs.writeFileSync(file, 'modified');
  assert.equal(version('-V'), `${updated}.dirty`, 'modified');
  git(root, 'restore', 'sample.txt');
  assert.equal(version('--version'), updated);

  const manifest = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  fs.writeFileSync(manifest, JSON.stringify({ ...pkg, version: '1.4.9' }));
  assert.equal(version('--version'), `1.4.9+git.${git(root, 'rev-parse', 'HEAD').slice(0, 7)}.dirty`);
});

test('version ignores the surrounding project and its Git hook environment', (t) => {
  const { caller, version, checkout } = fixture(t);
  const hook = {
    GIT_DIR: path.join(caller, '.git'),
    GIT_WORK_TREE: caller,
    GIT_INDEX_FILE: path.join(caller, '.git', 'index'),
  };
  assert.equal(version('--version'), '0.12.2');
  assert.equal(version('-V', hook), '0.12.2');
  const clean = checkout();
  assert.equal(version('--version', hook), clean);
});

test('source version falls back to unknown without Git on PATH', (t) => {
  const { root, checkout, version } = fixture(t);
  checkout();
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  assert.equal(version('--version', { [pathKey]: path.join(root, 'bin') }), '0.12.2+git.unknown');
});

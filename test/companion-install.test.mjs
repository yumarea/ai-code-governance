import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { manageCompanions } from '../scripts/companion-install.mjs';

const id = 'sample-companion';
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-companions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const repository = path.join(root, 'sample repo');
  const codex = path.join(home, '.codex', 'skills', id);
  const antigravity = path.join(home, '.gemini', 'config', 'skills', id);
  for (const dir of [repository, path.dirname(codex), path.dirname(antigravity)]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  // Git for Windows cannot open the Windows null device as a configuration file.
  const gitConfig = path.join(home, '.gitconfig');
  fs.writeFileSync(gitConfig, '');
  const env = {
    HOME: home, USERPROFILE: home, PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: gitConfig,
  };
  for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  // Keep child processes isolated even if the installer forgets to forward env.
  // Read through process.env directly: Windows resolves PATH and Path case-insensitively.
  const previous = Object.fromEntries([...Object.keys(env), 'GIT_PROBE'].map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(previous)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  const git = (...args) => execFileSync('git', args, { cwd: repository, env, encoding: 'utf8' }).trim();
  git('init', '-q', '--object-format=sha1');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(repository, 'SKILL.md'), `---\nname: ${id}\ndescription: Sample skill.\n---\n# Sample\n`);
  function commit(version) {
    fs.writeFileSync(path.join(repository, 'notes.md'), version);
    git('add', '.');
    git('commit', '-qm', version);
    return { id, repository, revision: git('rev-parse', 'HEAD'), autoInstall: true };
  }
  const first = commit('first');
  const latest = commit('latest');
  const run = (entry, options = {}) => manageCompanions({ home, env, registry: [entry], ...options });
  return { root, home, codex, antigravity, env, first, latest, run };
}

function expectStatus(report, status, clients = ['codex']) {
  assert.deepEqual(report.results.map(row => row.client).sort(), [...clients].sort());
  for (const row of report.results) {
    assert.equal(row.id, id);
    assert.equal(row.status, status, JSON.stringify(row));
  }
}

test('install pins both detected clients to the requested commit and upgrades once', t => {
  const { run, codex, antigravity, first, latest } = fixture(t);
  for (const [entry, status, version] of [
    [first, 'installed', 'first'], [first, 'unchanged', 'first'],
    [latest, 'updated', 'latest'], [latest, 'unchanged', 'latest'],
  ]) {
    const report = run(entry);
    expectStatus(report, status, ['codex', 'antigravity']);
    assert.equal(report.ok, true);
    for (const row of report.results) assert.equal(row.revision, entry.revision);
    for (const dir of [codex, antigravity]) {
      assert.equal(read(dir, 'notes.md'), version);
      assert.ok(JSON.parse(read(dir, '.aicg-companion.json')));
      assert.equal(fs.existsSync(path.join(dir, '.git')), false);
    }
  }
});

test('optional companions require selection and explicit clients override environment defaults', t => {
  const { run, first, env, codex, antigravity } = fixture(t);
  env.AICG_SKILL_CLIENTS = 'antigravity';
  const optional = { ...first, autoInstall: false };
  assert.deepEqual(run(optional).results, []);
  const registry = [optional, { ...first, id: 'unselected' }];
  expectStatus(run(optional, { registry, skills: [id], clients: ['codex'] }), 'installed');
  assert.equal(fs.existsSync(antigravity), false);
  expectStatus(run(first), 'installed', ['antigravity']);
  for (const dir of [codex, antigravity]) assert.equal(read(dir, 'notes.md'), 'first');
});

test('updates preserve manual installs and local changes outside SKILL.md', t => {
  const { run, codex, antigravity, first, latest } = fixture(t);
  fs.mkdirSync(codex);
  fs.writeFileSync(path.join(codex, 'SKILL.md'), 'manual');
  expectStatus(run(first, { clients: ['codex'] }), 'unmanaged');
  assert.equal(read(codex, 'SKILL.md'), 'manual');
  assert.deepEqual(fs.readdirSync(codex), ['SKILL.md']);
  const options = { clients: ['antigravity'] };
  expectStatus(run(first, options), 'installed', options.clients);
  const marker = read(antigravity, '.aicg-companion.json');
  fs.writeFileSync(path.join(antigravity, 'notes.md'), 'local');
  expectStatus(run(latest, options), 'modified', options.clients);
  assert.equal(read(antigravity, 'notes.md'), 'local');
  assert.equal(read(antigravity, '.aicg-companion.json'), marker);
});

test('a symlink to another managed install is never replaced or updated through the link', t => {
  const { run, codex, antigravity, first, latest } = fixture(t);
  expectStatus(run(first, { clients: ['codex'] }), 'installed');
  fs.symlinkSync(codex, antigravity, 'junction');
  const { results } = run(latest, { clients: ['antigravity'] });
  assert.equal(results.length, 1);
  assert.ok(['unmanaged', 'modified', 'error'].includes(results[0].status));
  assert.ok(fs.lstatSync(antigravity).isSymbolicLink());
  assert.equal(read(codex, 'notes.md'), 'first');
});

test('a mismatched skill name or unavailable repository cannot replace an existing install', t => {
  const { run, codex, first, latest, root } = fixture(t);
  const options = { clients: ['codex'] };
  const mismatch = run({ ...first, id: 'other-skill' }, options);
  assert.equal(mismatch.ok, false);
  assert.deepEqual(mismatch.results.map(row => row.status), ['error']);
  assert.deepEqual(fs.readdirSync(path.dirname(codex)), []);
  expectStatus(run(first, options), 'installed');
  const failed = run({ ...latest, repository: path.join(root, 'missing') }, options);
  assert.equal(failed.ok, false);
  expectStatus(failed, 'error');
  assert.equal(read(codex, 'notes.md'), 'first');
  expectStatus(run(first, options), 'unchanged');
});

test('status reads local ownership and revisions without running git or writing files', t => {
  const { run, home, root, env, first, latest } = fixture(t);
  expectStatus(run(first, { clients: ['codex'] }), 'installed');
  const snapshot = () => fs.readdirSync(home, { recursive: true }).sort().map(file =>
    [file, fs.lstatSync(path.join(home, file), { bigint: true }).ctimeNs]);
  const before = snapshot();
  const probe = path.join(root, 'git-called');
  fs.writeFileSync(path.join(root, 'git'), '#!/bin/sh\n: > "$GIT_PROBE"\nexit 1\n', { mode: 0o755 });
  env.GIT_PROBE = probe;
  env.PATH = root + path.delimiter + env.PATH;
  Object.assign(process.env, env);
  const options = { action: 'status', clients: ['codex'] };
  expectStatus(run(first, options), 'unchanged');
  expectStatus(run(latest, options), 'outdated');
  expectStatus(run(latest, { ...options, clients: ['antigravity'] }), 'missing', ['antigravity']);
  assert.equal(fs.existsSync(probe), false);
  assert.deepEqual(snapshot(), before);
});

test('default updates follow optional pins only on clients that opted in', t => {
  const { run, first, latest, antigravity } = fixture(t);
  expectStatus(run({ ...first, autoInstall: false }, { clients: ['codex'], skills: [id] }), 'installed');
  expectStatus(run({ ...latest, autoInstall: false }, { action: 'update' }), 'updated');
  assert.equal(fs.existsSync(antigravity), false);
});

test('invalid selections and unpinned entries fail before any writes', t => {
  const { run, first, codex } = fixture(t);
  for (const invalid of [{ clients: [] }, { skills: [] }, { clients: ['wrong'] },
    { skills: [id, 'unversioned'], registry: [first, { id: 'unversioned' }] }]) {
    assert.equal(run(first, invalid).ok, false);
    assert.equal(fs.existsSync(codex), false);
  }
});

test('automatic installation is scoped to direct Git installs and honors opt-out', async t => {
  const { shouldInstallCompanions } = await import('../scripts/postinstall-open-config.mjs');
  const { first } = fixture(t);
  const root = first.repository;
  const env = { npm_command: 'install', INIT_CWD: root };
  assert.equal(shouldInstallCompanions(env, root), true);
  for (const changes of [{ AICG_SKIP_COMPANIONS: '1' }, { npm_config_ignore_scripts: 'true' },
    { npm_command: 'run-script' }, { INIT_CWD: path.dirname(root) }]) {
    assert.equal(Boolean(shouldInstallCompanions({ ...env, ...changes }, root)), false);
  }
});

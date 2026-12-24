import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rebaseRelativeMarkdownLinks } from '../src/modules/skills/document-derived.mjs';
import { sha256 } from '../src/shared/index.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(REPO_ROOT, 'bin', 'aicg.js');

function runAicg(args, cwd) {
  return execFileSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function makeFixture(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `aicg-${name}-`));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'sample-web-stack',
    version: '1.0.0',
    private: true,
    scripts: { test: 'node -e "process.exit(0)"' },
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'export const ready = true;\n');
  return dir;
}

test('rebaseRelativeMarkdownLinks rebases relative links while preserving anchors, externals, and code', () => {
  const input = [
    '# Guide',
    '',
    'See [Dev README](../README.md) and [Architecture](../architecture.md#core-flow) and [Nested](./nested/topic.md#step-1 "Topic").',
    'Angle target: [Guide](<../README.md#top>).',
    'Anchor only: [Invariants](#required-invariants).',
    'External: [Docs](https://example.com/guide) and [Mail](mailto:dev@example.com) and [Root](/docs/root.md).',
    'Inline code: `[Not a link](../README.md)` and ``[Double](../architecture.md)``.',
    '',
    '```md',
    '[Fenced backtick](../README.md)',
    '```',
    '',
    '~~~markdown',
    '[Fenced tilde](../architecture.md)',
    '~~~',
    '',
    '[ref-doc]: ../README.md#section',
    '[ref-ext]: https://example.com/ref',
  ].join('\n');

  const actual = rebaseRelativeMarkdownLinks(
    input,
    'docs/development/skills/sample-guide.md',
    'docs/ai/skills/development/sample-guide/SKILL.md',
  );

  assert.match(actual, /\[Dev README\]\(\.\.\/\.\.\/\.\.\/\.\.\/development\/README\.md\)/);
  assert.match(actual, /\[Architecture\]\(\.\.\/\.\.\/\.\.\/\.\.\/development\/architecture\.md#core-flow\)/);
  assert.match(actual, /\[Nested\]\(\.\.\/\.\.\/\.\.\/\.\.\/development\/skills\/nested\/topic\.md#step-1 "Topic"\)/);
  assert.match(actual, /\[Guide\]\(<\.\.\/\.\.\/\.\.\/\.\.\/development\/README\.md#top>\)/);
  assert.match(actual, /\[Invariants\]\(#required-invariants\)/);
  assert.match(actual, /\[Docs\]\(https:\/\/example\.com\/guide\)/);
  assert.match(actual, /\[Mail\]\(mailto:dev@example\.com\)/);
  assert.match(actual, /\[Root\]\(\/docs\/root\.md\)/);
  assert.match(actual, /`\[Not a link\]\(\.\.\/README\.md\)`/);
  assert.match(actual, /``\[Double\]\(\.\.\/architecture\.md\)``/);
  assert.match(actual, /```md\n\[Fenced backtick\]\(\.\.\/README\.md\)\n```/);
  assert.match(actual, /~~~markdown\n\[Fenced tilde\]\(\.\.\/architecture\.md\)\n~~~/);
  assert.match(actual, /\[ref-doc\]: \.\.\/\.\.\/\.\.\/\.\.\/development\/README\.md#section/);
  assert.match(actual, /\[ref-ext\]: https:\/\/example\.com\/ref/);
});

test('compact and preserve init/sync emit valid relative links in README and compiled development skills', () => {
  for (const footprint of ['compact', 'preserve']) {
    const dir = makeFixture(`links-${footprint}`);
    try {
      const skillSourcePath = path.join(dir, 'docs', 'development', 'skills', 'sample-guide.md');
      fs.mkdirSync(path.dirname(skillSourcePath), { recursive: true });
      fs.mkdirSync(path.join(dir, 'docs', 'development', 'skills', 'nested'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'docs', 'development', 'skills', 'nested', 'ref.md'), '# Ref\n');

      const skillSource = [
        '---',
        'name: sample-guide',
        'description: Sample project guide for testing relative link rebasing.',
        '---',
        '',
        '# Sample Guide',
        '',
        '## When to use',
        '- When editing modules in `src/` and updating shared patterns.',
        '',
        '## Required invariants',
        '- Keep links valid across compiled skills and preserve inline code `[keep](../README.md)`.',
        '- See [Development README](../README.md), [Architecture](../architecture.md#overview), and [Nested](./nested/ref.md).',
        '- External reference: [Example](https://example.com/spec) and [Local anchor](#verification-matrix).',
        '',
        '## Correct implementation shape',
        '```md',
        '[Example inside code block](../README.md)',
        '```',
        '',
        '## Incorrect implementation shape',
        '```md',
        '[Broken raw relative link](development/architecture.md)',
        '```',
        '',
        '## Verification matrix',
        '- Run `npm test` after updating modules.',
        '',
      ].join('\n');
      fs.writeFileSync(skillSourcePath, skillSource);

      const configPath = path.join(dir, 'answers.json');
      fs.writeFileSync(configPath, JSON.stringify({
        clients: ['codex', 'antigravity'],
        governanceFootprint: footprint,
        initialization: {
          lifecycle: 'existing',
          existingCodeStrategy: 'keep-existing',
          source: 'config',
        },
        features: {
          architectureDocumentation: true,
        },
      }, null, 2) + '\n');
      runAicg(['init', '.', '--config', 'answers.json', '--yes'], dir);

      // 1. docs/ai/README.md points to ../development/architecture.md and resolves on disk.
      const readmePath = path.join(dir, 'docs', 'ai', 'README.md');
      const readme = fs.readFileSync(readmePath, 'utf8');
      assert.match(readme, /\]\(\.\.\/development\/architecture\.md\)/);
      assert.doesNotMatch(readme, /\]\(development\/architecture\.md\)/);
      assert.equal(fs.existsSync(path.resolve(path.dirname(readmePath), '../development/architecture.md')), true);

      // 2. Compiled skill rebases relative links while preserving source file and sha256.
      const compiledPath = path.join(dir, 'docs', 'ai', 'skills', 'development', 'sample-guide', 'SKILL.md');
      const compiled = fs.readFileSync(compiledPath, 'utf8');
      assert.match(compiled, /\[Development README\]\(\.\.\/\.\.\/\.\.\/\.\.\/development\/README\.md\)/);
      assert.match(compiled, /\[Architecture\]\(\.\.\/\.\.\/\.\.\/\.\.\/development\/architecture\.md#overview\)/);
      assert.match(compiled, /\[Nested\]\(\.\.\/\.\.\/\.\.\/\.\.\/development\/skills\/nested\/ref\.md\)/);
      assert.match(compiled, /\[Example\]\(https:\/\/example\.com\/spec\)/);
      assert.match(compiled, /\[Local anchor\]\(#verification-matrix\)/);
      assert.match(compiled, /`\[keep\]\(\.\.\/README\.md\)`/);
      assert.match(compiled, /```md\n\[Example inside code block\]\(\.\.\/README\.md\)\n```/);
      assert.equal(fs.existsSync(path.resolve(path.dirname(compiledPath), '../../../../development/README.md')), true);
      assert.equal(fs.existsSync(path.resolve(path.dirname(compiledPath), '../../../../development/architecture.md')), true);
      assert.equal(fs.existsSync(path.resolve(path.dirname(compiledPath), '../../../../development/skills/nested/ref.md')), true);

      // Source document is untouched and skills.json retains the source sha256.
      assert.equal(fs.readFileSync(skillSourcePath, 'utf8'), skillSource);
      const index = JSON.parse(fs.readFileSync(path.join(dir, 'docs', 'ai', 'development', 'skills.json'), 'utf8'));
      const entry = index.sources.find((item) => item.id === 'sample-guide');
      assert.ok(entry);
      assert.equal(entry.sha256, sha256(skillSource));

      // Client adapter projection routes cleanly to the canonical skill.
      const adapterPath = path.join(dir, '.agents', 'skills', 'development-sample-guide', 'SKILL.md');
      assert.equal(fs.existsSync(adapterPath), true);
      assert.match(fs.readFileSync(adapterPath, 'utf8'), /`docs\/ai\/skills\/development\/sample-guide\/SKILL\.md`/);

      // 3. Existing seed docs/ai/README.md is preserved across sync.
      const customSeed = `${readme}\n<!-- user-seed-marker -->\n`;
      fs.writeFileSync(readmePath, customSeed);
      runAicg(['sync', '.'], dir);
      assert.equal(fs.readFileSync(readmePath, 'utf8'), customSeed);

      // 4. Full governance check passes.
      runAicg(['check', '.'], dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

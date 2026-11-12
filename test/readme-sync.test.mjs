import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

const ROOT_URL = new URL('../', import.meta.url);
const PUBLIC_DOCS_URL = new URL('https://github.com/YangYuHai-7/ai-code-governance/blob/main/');
const ENGLISH_URL = new URL('README.md', ROOT_URL);
const CHINESE_URL = new URL('docs/zh-CN/README.md', ROOT_URL);
const PROJECT_HOMES = [
  { label: 'English', path: 'README.md' },
  { label: '简体中文', path: 'docs/zh-CN/README.md' },
  { label: '日本語', path: 'docs/ja/README.md' },
  { label: '한국어', path: 'docs/ko/README.md' },
  { label: 'Français', path: 'docs/fr/README.md' },
];

function syncKeys(markdown) {
  return [...markdown.matchAll(/<!--\s*sync:([a-z0-9-]+)\s*-->/g)].map((match) => match[1]);
}

function shellBlocks(markdown) {
  return [...markdown.matchAll(/```(?:bash|sh)\n([\s\S]*?)```/g)].map((match) => match[1].trim());
}

function markdownLinks(markdown) {
  return Array.from(markdown.matchAll(/\[[^\]]*\]\(([^)]+)\)/g), (match) => match[1]);
}

function htmlLinks(markdown) {
  return Array.from(markdown.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g), ([, target, label]) => ({ target, label }));
}

function localLinks(links, documentUrl) {
  return links
    .filter((target) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target))
    .map((target) => new URL(target, documentUrl));
}

function headingAnchors(markdown) {
  return Array.from(markdown.matchAll(/^#{1,6} +(.+)$/gm), ([, heading]) => (
    heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replaceAll(' ', '-')
  ));
}

test('public documentation names Copilot and distinguishes checked from runtime-verified', async () => {
  const readme = await readFile(ENGLISH_URL, 'utf8');
  assert.match(readme, /github-copilot/);
  assert.match(readme, /runtime-verified/);
  assert.match(readme, /governanceFootprint/);
  const chinese = await readFile(CHINESE_URL, 'utf8');
  assert.match(chinese, /github-copilot/);
  assert.match(chinese, /runtime-verified/);
  assert.match(chinese, /governanceFootprint/);
});

test('repository root keeps only the default English README', async () => {
  const rootReadmes = (await readdir(ROOT_URL))
    .filter((name) => /^README(?:\.|$)/i.test(name))
    .sort();

  assert.deepEqual(rootReadmes, ['README.md']);
});

test('human and internal documentation is centrally managed under docs', async () => {
  await Promise.all([
    access(new URL('docs/zh-CN/README.md', ROOT_URL)),
    access(new URL('docs/internal/assets.md', ROOT_URL)),
    access(new URL('docs/internal/reference/README.md', ROOT_URL)),
    access(new URL('docs/internal/validation/real-user-pilot-protocol.md', ROOT_URL)),
  ]);

  const rootEntries = await readdir(ROOT_URL);
  assert.equal(rootEntries.includes('references'), false);
  await assert.rejects(access(new URL('docs/i18n/', ROOT_URL)), { code: 'ENOENT' });
  await assert.rejects(access(new URL('assets/README.md', ROOT_URL)), { code: 'ENOENT' });
});

test('English and Chinese project homes keep full-guide commands and sections synchronized', async () => {
  const [english, chinese] = await Promise.all([
    readFile(ENGLISH_URL, 'utf8'),
    readFile(CHINESE_URL, 'utf8')
  ]);

  assert.deepEqual(syncKeys(chinese), syncKeys(english));
  assert.deepEqual(shellBlocks(chinese), shellBlocks(english));

  for (const target of localLinks(markdownLinks(chinese), CHINESE_URL)) {
    assert.doesNotMatch(target.pathname, /\/references\//);
    if (!target.pathname.endsWith('.md')) continue;
    const linkedDocument = await readFile(target, 'utf8');
    assert.match(linkedDocument, /[\u3400-\u9fff]/, `Chinese documentation link must resolve to Chinese content: ${target.pathname}`);
  }
});

test('each project home links to the other four languages and is allowlisted for npm packaging', async () => {
  const { files } = JSON.parse(await readFile(new URL('package.json', ROOT_URL), 'utf8'));

  for (const home of PROJECT_HOMES) {
    const url = new URL(home.path, ROOT_URL);
    const markdown = await readFile(url, 'utf8');
    const switcher = markdown.match(/<p>\s*(.+)\s*<\/p>/)?.[1];
    assert.ok(switcher?.includes(`<strong>${home.label}</strong>`), home.path);
    // npm renders the English README outside the repository's URL space.
    const linkBase = url.href === ENGLISH_URL.href ? PUBLIC_DOCS_URL : ROOT_URL;
    assert.deepEqual(htmlLinks(switcher).map(({ target, label }) => [label, new URL(target, url).href]), (
      PROJECT_HOMES.filter((other) => other !== home).map((other) => [other.label, new URL(other.path, linkBase).href])
    ), home.path);
    assert.ok(files.includes(home.path), `${home.path} must be included explicitly in the npm package`);
    assert.ok(shellBlocks(markdown).includes('npm install --global ai-code-governance\naicg config open'), home.path);
  }
});

test('local links and section shortcuts in every project home resolve', async () => {
  for (const home of PROJECT_HOMES) {
    const url = new URL(home.path, ROOT_URL);
    const markdown = await readFile(url, 'utf8');
    const links = [...markdownLinks(markdown), ...htmlLinks(markdown).map(({ target }) => target)];
    for (const target of localLinks(links, url)) {
      await access(target);
      if (target.hash && target.pathname.endsWith('.md')) {
        const linkedDocument = target.pathname === url.pathname ? markdown : await readFile(target, 'utf8');
        assert.ok(headingAnchors(linkedDocument).includes(decodeURIComponent(target.hash.slice(1))), `${home.path}: ${target}`);
      }
    }
  }
});

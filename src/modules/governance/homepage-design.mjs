import fs from 'node:fs';
import path from 'node:path';
import { assertNoLinkAncestor, createExclusiveFile, readBoundedRepositoryFile, walkFilesDetailed, writeAtomicFile } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { canonicalValueDigest, sha256, stableJson } from '../../shared/index.mjs';

export const HOMEPAGE_CHOICES = ['a', 'b', 'c'];
export const HOMEPAGE_ARTIFACTS = HOMEPAGE_CHOICES.map((choice) => `homepage-design-${choice}`);
export const HOMEPAGE_SELECTION_PATH = '.ai-governance/state/homepage-design.json';
const SCOPE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function previewDirectory(scope) {
  if (typeof scope !== 'string' || !SCOPE.test(scope)) {
    throw usageError('Homepage design scope must use 1-64 uppercase letters, digits, underscores or dashes.');
  }
  return `docs/changes/${scope}/homepage-designs`;
}

export function homepagePreviewDraft(choice, language) {
  const zh = language === 'zh-CN';
  const title = zh ? `首页设计 ${choice.toUpperCase()}` : `Homepage design ${choice.toUpperCase()}`;
  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<main data-aicg-placeholder>
<h1>${title}</h1>
<p>${zh ? '待补证据：以可打开的真实首页方案替换此模板。' : 'Replace this scaffold with a reviewable homepage design.'}</p>
</main>
</html>
`;
}

function readSelection(root) {
  let bytes;
  try { ({ bytes } = readBoundedRepositoryFile(root, HOMEPAGE_SELECTION_PATH, 16 * 1024)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let selection;
  try { selection = JSON.parse(bytes.toString('utf8')); }
  catch { throw usageError('The recorded homepage design selection is unreadable.'); }
  if (selection?.schemaVersion !== 1 || typeof selection.scope !== 'string' || !SCOPE.test(selection.scope)
    || !HOMEPAGE_CHOICES.includes(selection.choice) || typeof selection.digest !== 'string' || !SHA256.test(selection.digest)) {
    throw usageError('The recorded homepage design selection is invalid.');
  }
  return selection;
}

function reviewPreviews(root, scope) {
  const directory = previewDirectory(scope);
  const sources = new Set();
  const candidates = HOMEPAGE_CHOICES.map((choice, index) => {
    const relative = `${directory}/${choice}.html`;
    const candidate = { choice, id: HOMEPAGE_ARTIFACTS[index], path: relative };
    let bytes;
    try { ({ bytes } = readBoundedRepositoryFile(root, relative)); }
    catch (error) {
      if (error.code === 'ENOENT') return { ...candidate, status: 'missing' };
      throw error;
    }
    const source = bytes.toString('utf8');
    if (!/<html[\s>]/i.test(source) || !/<\/(?:body|html)>/i.test(source)
      || /data-aicg-placeholder|待补证据|Replace this scaffold/i.test(source)) {
      return { ...candidate, status: 'needs-preview' };
    }
    const signature = source.replace(/<!--[\s\S]*?-->/g, '').replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, '').replace(/\s+/g, ' ').trim();
    if (sources.has(signature)) return { ...candidate, status: 'duplicate' };
    sources.add(signature);
    return { ...candidate, status: 'reviewable', digest: sha256(bytes) };
  });
  if (candidates.some((candidate) => candidate.status !== 'reviewable')) return { candidates, digest: null };

  // Bind supporting assets and the comparison page along with each preview.
  assertNoLinkAncestor(root, directory);
  const files = walkFilesDetailed(path.join(root, directory), { maxDepth: 16, maxFiles: 256, maxEntries: 1024, ignored: ['.git', '.DS_Store'] });
  if (!files.budget.complete) throw usageError('Could not read the complete homepage design set.');
  const evidence = files.files.map((file) => {
    const relative = `${directory}/${file.relative}`;
    return { path: relative, digest: sha256(readBoundedRepositoryFile(root, relative).bytes) };
  }).sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const digests = new Map(evidence.map(({ path: relative, digest }) => [relative, digest]));
  if (candidates.some((candidate) => digests.get(candidate.path) !== candidate.digest)) {
    throw usageError('Homepage previews changed during review. Run delivery assess again.');
  }
  return { candidates, digest: canonicalValueDigest(evidence) };
}

export function assessHomepageDesign(root, scope, { dimensions } = {}) {
  previewDirectory(scope);
  const selection = readSelection(root);
  const reviewScope = selection?.scope ?? scope;
  const review = reviewPreviews(root, reviewScope);
  const fixed = {};
  for (const axis of ['layout', 'style']) {
    const value = dimensions?.[axis]?.status === 'fixed' ? dimensions[axis].value : selection?.fixed?.[axis];
    if (typeof value === 'string' && value) fixed[axis] = value;
  }
  const digest = review.digest && Object.keys(fixed).length ? canonicalValueDigest({ previews: review.digest, fixed }) : review.digest;
  const selected = selection && digest === selection.digest;
  return {
    scope: reviewScope,
    ...review,
    digest,
    ...(Object.keys(fixed).length ? { fixed } : {}),
    status: selected ? 'selected' : !digest ? 'needs-previews' : selection ? 'selection-stale' : 'awaiting-selection',
    selection: selected ? selection : null,
    ...(selected ? { selectedPreview: review.candidates.find((candidate) => candidate.choice === selection.choice).path } : {}),
  };
}

export function recordHomepageDesign(root, { scope, choice, approve, dimensions }) {
  previewDirectory(scope);
  if (!HOMEPAGE_CHOICES.includes(choice)) throw usageError('Select homepage design a, b, or c using --choice.');
  if (typeof approve !== 'string' || !SHA256.test(approve)) {
    throw usageError('Pass the reviewed homepage design digest from delivery assess using --approve after the owner chooses a design.');
  }
  assertNoLinkAncestor(root, HOMEPAGE_SELECTION_PATH);
  const target = path.join(root, HOMEPAGE_SELECTION_PATH);
  const lock = `${target}.lock`;
  if (!createExclusiveFile(lock, `${process.pid}\n`, 0o600)) {
    throw usageError('Homepage design selection is locked by another command. Retry after it completes.');
  }
  try {
    const review = assessHomepageDesign(root, scope, { dimensions });
    if (review.scope !== scope) throw usageError(`The homepage design set belongs to scope ${review.scope}. Use that scope to review or update the selection.`);
    if (!review.digest || review.digest !== approve) throw usageError('The homepage design set is incomplete or changed. Review the current previews and run delivery assess again.');
    if (review.selection?.choice === choice) return review;
    const selection = { schemaVersion: 1, scope, choice, digest: approve, authority: 'operator-declared', ...(review.fixed ? { fixed: review.fixed } : {}) };
    writeAtomicFile(target, stableJson(selection), null, { requireAtomic: true });
    return { ...review, status: 'selected', selection, selectedPreview: review.candidates.find((candidate) => candidate.choice === choice).path };
  } finally {
    fs.unlinkSync(lock);
  }
}

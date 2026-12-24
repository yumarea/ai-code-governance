import path from 'node:path';
import { readBoundedRepositoryFile } from '../../adapters/filesystem/index.mjs';
import { adapterSkillSuffix, computeRevisionTag, sha256, skillAdapterContent } from '../../shared/index.mjs';
import { selectedSkillDirectories } from '../../catalogs/index.mjs';

export const DEVELOPMENT_DOCUMENT_ROOT = 'docs/development';
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Keep source evidence as plain paths, never as code hyperlinks or filesystem links. */
export function migrateHumanDocument(content, previous, current) {
  const references = new Map();
  const code = target => /\.(?:[cm]?[jt]sx?|java|kt|kts|swift|vue|py|cs|go|rb|php|sh)(?:#.*)?$/i.test(target) && !/^https?:/.test(target);
  const sourcePath = target => path.posix.normalize(path.posix.join(path.posix.dirname(previous), target));
  let result = content.replace(/^\[([^\]]+)\]:\s*<?([^\s>]+)>?[^\n]*$/gm, (line, id, target) => {
    if (!code(target)) return line;
    references.set(id, sourcePath(target));
    return '';
  });
  result = result.replace(/\[([^\]]+)\]\[([^\]]+)\]/g, (text, label, id) => references.has(id) ? `${label} (source: \`${references.get(id)}\`)` : text);
  result = result.replace(/\[([^\]]+)\]\(<?([^\s)>]+)>?\)/g, (text, label, target) => {
    if (code(target)) return `${label} (source: \`${sourcePath(target)}\`)`;
    if (/^(?:https?:|#)/.test(target)) return text;
    const [file, anchor] = target.split('#');
    const resolved = sourcePath(file).replace(/^docs\/ai\/development\/root\.md$/, 'docs/development/README.md')
      .replace(/^docs\/ai\/development\//, 'docs/development/');
    return `[${label}](${path.posix.relative(path.posix.dirname(current), resolved)}${anchor ? `#${anchor}` : ''})`;
  });
  return result;
}

export function retainedHumanDocument(root, current, legacy, fallback) {
  for (const relative of [current, legacy]) {
    try {
      const content = readBoundedRepositoryFile(root, relative, 256 * 1024).bytes.toString('utf8');
      return relative === current ? content : migrateHumanDocument(content, relative, current);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return fallback;
}

function headingSkeleton(markdown) {
  return String(markdown ?? '')
    .split(/\r?\n/)
    .filter((line) => /^#{1,4}\s+/.test(line))
    .map((line) => line.trim().toLowerCase())
    .join('|');
}

function rebaseLinkTarget(rawTarget, fromDir, toDir) {
  const wrapped = rawTarget.startsWith('<') && rawTarget.endsWith('>');
  const target = wrapped ? rawTarget.slice(1, -1) : rawTarget;
  if (!target || target.startsWith('#') || target.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) {
    return rawTarget;
  }
  const suffixIndex = target.search(/[?#]/);
  const filePart = suffixIndex === -1 ? target : target.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? '' : target.slice(suffixIndex);
  if (!filePart) return rawTarget;
  const resolved = path.posix.normalize(path.posix.join(fromDir, filePart));
  if (resolved === '..' || resolved.startsWith('../')) return rawTarget;
  const rebased = path.posix.relative(toDir, resolved) || '.';
  return wrapped ? `<${rebased}${suffix}>` : `${rebased}${suffix}`;
}

function rebaseInlineMarkdownLinks(segment, fromDir, toDir) {
  return segment.replace(
    /(!?\[[^\]\n]*\]\()(<[^>\n]+>|[^\s)\n]+)((?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\))/g,
    (match, prefix, target, trailing) => `${prefix}${rebaseLinkTarget(target, fromDir, toDir)}${trailing}`,
  );
}

function rebaseLineOutsideCode(line, fromDir, toDir) {
  const refDef = line.match(/^([ ]{0,3}\[[^\]]+\]:[ \t]*)(<[^>\n]+>|[^\s]+)([\t ]*.*)$/);
  if (refDef) {
    return `${refDef[1]}${rebaseLinkTarget(refDef[2], fromDir, toDir)}${refDef[3]}`;
  }
  let result = '';
  let index = 0;
  while (index < line.length) {
    const tick = line.indexOf('`', index);
    if (tick === -1) {
      result += rebaseInlineMarkdownLinks(line.slice(index), fromDir, toDir);
      break;
    }
    if (tick > index) {
      result += rebaseInlineMarkdownLinks(line.slice(index, tick), fromDir, toDir);
    }
    let endTicks = tick;
    while (endTicks < line.length && line[endTicks] === '`') endTicks += 1;
    const fence = line.slice(tick, endTicks);
    const close = line.indexOf(fence, endTicks);
    if (close === -1) {
      result += fence;
      index = endTicks;
    } else {
      result += line.slice(tick, close + fence.length);
      index = close + fence.length;
    }
  }
  return result;
}

/** Rebase relative Markdown links when a source document is compiled to a different directory. */
export function rebaseRelativeMarkdownLinks(markdown, fromPath, toPath) {
  if (typeof markdown !== 'string' || !fromPath || !toPath) return markdown;
  const fromDir = path.posix.dirname(fromPath);
  const toDir = path.posix.dirname(toPath);
  if (fromDir === toDir) return markdown;
  const lines = markdown.split('\n');
  let activeFence = null;
  const output = lines.map((line) => {
    const trimmed = line.replace(/\r$/, '');
    const cr = line.endsWith('\r') ? '\r' : '';
    const fenceMatch = trimmed.match(/^[ ]{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!activeFence) {
        activeFence = { char: marker[0], length: marker.length };
        return line;
      }
      if (marker[0] === activeFence.char && marker.length >= activeFence.length && trimmed.slice(fenceMatch[0].length).trim() === '') {
        activeFence = null;
        return line;
      }
    }
    if (activeFence) return line;
    return `${rebaseLineOutsideCode(trimmed, fromDir, toDir)}${cr}`;
  });
  return output.join('\n');
}

/** Human documents own the instructions; compiled Skills carry their complete body. */
export function compileDevelopmentDocument(root, relative, fallback, header, targetPath = null) {
  let content = fallback;
  if (root) {
    try { content = readBoundedRepositoryFile(root, relative, 128 * 1024).bytes.toString('utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const sourceSha256 = sha256(content);
  const sourceRev = computeRevisionTag('doc', `${relative}:${sha256(headingSkeleton(content))}`);
  const compiledBody = targetPath ? rebaseRelativeMarkdownLinks(content.trim(), relative, targetPath) : content.trim();
  return {
    document: { path: relative, content, ownership: 'seed', kind: 'development-guidance-document', source: 'development-guidance' },
    content: `${header.trimEnd()}\nsource_document: ${relative}\nsource_revision: ${sourceRev}\n---\n\n${compiledBody}\n`,
    sourceSha256,
  };
}

export function humanDocumentFromSkill(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) throw new Error('Development guidance requires a named Skill header.');
  return { header: `---\n${match[1]}`, body: content.slice(match[0].length).trimStart() };
}

/** Explicitly authored project guides are compiled; filenames never invent business rules. */
export function buildProjectDocumentSkills(config, scan) {
  const artifacts = [];
  const ids = new Set();
  const sources = [];
  for (const file of scan.files ?? []) {
    if (file.type !== 'file' || !/^docs\/development\/skills\/[^/]+\.md$/.test(file.relative)) continue;
    const text = readBoundedRepositoryFile(scan.root, file.relative, 128 * 1024).bytes.toString('utf8');
    const { header, body } = humanDocumentFromSkill(text);
    const id = header.match(/^name:\s*([a-z0-9-]+)\s*$/m)?.[1];
    if (!id || !ID.test(id) || ids.has(id) || path.posix.basename(file.relative) !== `${id}.md`) throw new Error(`Invalid or duplicate development guide name: ${file.relative}`);
    ids.add(id);
    if (!/^description:\s*\S.+/m.test(header)) throw new Error(`Development guide needs a task description: ${file.relative}`);
    for (const section of ['When to use', 'Required invariants', 'Correct implementation shape', 'Incorrect implementation shape', 'Verification matrix']) {
      if (!body.includes(`## ${section}`)) throw new Error(`Development guide ${file.relative} is missing ${section}.`);
    }
    if (body.length < 200 || !body.includes('```')) throw new Error(`Development guide must contain instructions and implementation examples: ${file.relative}`);
    const canonical = `docs/ai/skills/development/${id}/SKILL.md`;
    const compiled = compileDevelopmentDocument(null, file.relative, body, header, canonical);
    sources.push({ id, document: file.relative, sha256: sha256(text), skill: canonical });
    artifacts.push({ path: canonical, content: compiled.content, ownership: 'full', kind: 'project-document-skill', source: file.relative });
    for (const directory of selectedSkillDirectories(config.clients ?? [])) artifacts.push({
      path: `${directory}/${adapterSkillSuffix(canonical)}`, content: skillAdapterContent(canonical, compiled.content),
      ownership: 'full', kind: 'project-document-adapter-skill', source: canonical,
    });
  }
  if (sources.length) artifacts.push({ path: 'docs/ai/development/skills.json', content: JSON.stringify({ schemaVersion: 1, sources }, null, 2) + '\n', ownership: 'full', kind: 'development-skill-index', source: 'development-guidance' });
  return { artifacts };
}

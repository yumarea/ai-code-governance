import path from 'node:path';
import { PACKAGE_ROOT } from '../kernel/config/constants.mjs';
import { sha256 } from '../shared/index.mjs';
import { readBoundedTextTree, readText } from '../adapters/filesystem/index.mjs';

const DRAWIO_ROOT = path.join(PACKAGE_ROOT, 'assets/skills/next-ai-draw-io');
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;

function bundleLocation(candidate) {
  if (candidate.source === 'curated:next-ai-draw-io/mcp-adapter' && candidate.capabilityOwner === 'diagram-authoring') {
    return { id: 'next-ai-draw-io', root: DRAWIO_ROOT, license: null };
  }
  return null;
}

/** Exact approved catalog candidates can be projected from packaged, pinned text. */
export function bundledSkillFiles(candidate) {
  const location = bundleLocation(candidate);
  if (!location) return null;
  if (!SAFE_ID.test(location.id)) throw new Error('Bundled Skill id is invalid.');
  const files = readBoundedTextTree(location.root).filter((file) => file.relative !== 'UPSTREAM.md');
  const manifest = files.find((file) => file.relative === 'SKILL.md');
  if (!manifest || sha256(manifest.content) !== candidate.contentSha256) throw new Error(`Bundled Skill digest mismatch: ${location.id}.`);
  if (location.license) files.push({ relative: 'LICENSE', content: readText(location.license) });
  return { id: location.id, files };
}

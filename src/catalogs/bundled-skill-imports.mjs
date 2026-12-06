import { sha256 } from '../shared/index.mjs';
import { loadBundledSkillFiles } from './bundled-skills.mjs';

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;

function bundledIdForCandidate(candidate) {
  if (candidate.source === 'curated:next-ai-draw-io/mcp-adapter' && candidate.capabilityOwner === 'diagram-authoring') {
    return 'next-ai-draw-io';
  }
  return null;
}

/** Exact approved catalog candidates can be projected from packaged, pinned text. */
export function bundledSkillFiles(candidate) {
  const id = bundledIdForCandidate(candidate);
  if (!id) return null;
  if (!SAFE_ID.test(id)) throw new Error('Bundled Skill id is invalid.');
  const loaded = loadBundledSkillFiles(id);
  const files = loaded.files.map(({ relative, content }) => ({ relative, content }));
  const manifest = files.find((file) => file.relative === 'SKILL.md');
  if (!manifest || sha256(manifest.content) !== candidate.contentSha256) throw new Error(`Bundled Skill digest mismatch: ${id}.`);
  return { id, files };
}

import path from 'node:path';
import { PACKAGE_ROOT } from '../../constants.mjs';
import { loadBundledSkillFiles } from '../../catalogs/index.mjs';

const bundleRoot = path.join(PACKAGE_ROOT, 'assets/skills/task-team');
const canonicalRoot = 'docs/ai/skills/task-team';

export const TASK_TEAM_SKILL_PATH = `${canonicalRoot}/SKILL.md`;
export const TASK_TEAM_SKILL_BUNDLE_ENTRY = path.join(bundleRoot, 'SKILL.md');
export const TASK_TEAM_SKILL_KIND = 'task-team-skill-file';

export function taskTeamSkillFiles() {
  return loadBundledSkillFiles('task-team').files.map(({ path: filePath, content, kind, source }) => ({
    path: filePath,
    content,
    kind,
    source,
  }));
}

import path from 'node:path';
import { PACKAGE_ROOT } from '../../constants.mjs';
import { readBoundedTextTree } from '../../adapters/filesystem/index.mjs';

const bundleRoot = path.join(PACKAGE_ROOT, 'assets/skills/task-team');
const canonicalRoot = 'docs/ai/skills/task-team';

export const TASK_TEAM_SKILL_PATH = `${canonicalRoot}/SKILL.md`;
export const TASK_TEAM_SKILL_BUNDLE_ENTRY = path.join(bundleRoot, 'SKILL.md');
export const TASK_TEAM_SKILL_KIND = 'task-team-skill-file';

export function taskTeamSkillFiles() {
  return readBoundedTextTree(bundleRoot).map(({ relative, content }) => ({
    path: `${canonicalRoot}/${relative}`,
    content,
    kind: TASK_TEAM_SKILL_KIND,
    source: 'asset:task-team',
  }));
}

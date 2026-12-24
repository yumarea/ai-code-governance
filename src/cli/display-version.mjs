import { exists, joinPath } from '../adapters/filesystem/files.mjs';
import { runGit } from '../adapters/process/commands.mjs';
import { PACKAGE_ROOT, TOOL_VERSION } from '../constants.mjs';

// Never use a checkout label as an npm pin, manifest version or compatibility key.
export function displayVersion() {
  // A linked checkout has its own .git directory or worktree file. An installed
  // package must not pick up the Git state of the project that invoked it.
  if (!exists(joinPath(PACKAGE_ROOT, '.git'))) return TOOL_VERSION;

  const [major, minor, patch] = TOOL_VERSION.split(/[-+]/, 1)[0].split('.');
  const base = `${major}.${minor}.${Number(patch) + 1}-dev`;
  // Git hooks can export the caller's repository and staging area.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const result = runGit(PACKAGE_ROOT, [
    '--git-dir=.git', '--work-tree=.', '--no-optional-locks',
    'status', '--porcelain=v2', '--branch', '--no-ahead-behind', '--untracked-files=normal',
  ], { env, timeout: 2000 });
  if (result.error || result.status !== 0) return `${base}+unknown`;

  const oid = /^# branch\.oid ([0-9a-f]{7,})$/m.exec(result.stdout)?.[1];
  const dirty = /^[12u?] /m.test(result.stdout);
  return `${base}+${oid?.slice(0, 7) ?? 'unknown'}${dirty ? '.dirty' : ''}`;
}

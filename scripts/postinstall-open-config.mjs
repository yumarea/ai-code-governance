import path from 'node:path';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function shouldAutoOpen({ env = process.env, platform = process.platform } = {}) {
  if (env.AICG_NO_AUTO_OPEN === '1' || env.CI
    || env.SSH_CONNECTION || env.SSH_TTY
    || (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY)) return false;
  return true;
}

export function launchConfigurationPage({ env = process.env, platform = process.platform, installDirectory = process.cwd() } = {}) {
  if (!shouldAutoOpen({ env, platform })) return false;
  const child = spawn(process.execPath, [path.join(packageRoot, 'bin/aicg.js'), 'config', 'open', '--auto-exit'], {
    cwd: installDirectory, detached: true, stdio: 'ignore', env,
  });
  child.on('error', () => {});
  child.unref();
  return true;
}

// Restrict automatic writes to a direct source install or a global Git package.
// Dependency installs, tarballs, registry packages and npm's transient Git preparation stay quiet.
export function shouldInstallCompanions(env, root = packageRoot) {
  if (env.AICG_SKIP_COMPANIONS === '1' || env.npm_config_ignore_scripts === 'true') return false;
  if (!['install', 'ci', 'update'].includes(env.npm_command)) return false;
  if (env.npm_config_global === 'true' && /^git(?:\+\w+)?:/.test(env.npm_package_resolved ?? '')) return true;
  return env.npm_command === 'install' && env.INIT_CWD && path.resolve(env.INIT_CWD) === root
    && !root.split(path.sep).includes('_cacache') && existsSync(path.join(root, '.git'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (shouldInstallCompanions(process.env)) {
    const { companionsCommand } = await import('../src/cli/commands/companions.mjs');
    companionsCommand('install');
  }
  if (!process.exitCode && launchConfigurationPage()) console.log('AICG configuration page is opening. To reopen it: aicg config open');
  else console.log('Open AICG configuration at any time with: aicg config open');
}

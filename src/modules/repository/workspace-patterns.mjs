import fs from 'node:fs';
import path from 'node:path';

export function parsePnpmWorkspacePatterns(root) {
  const absolute = path.join(root, 'pnpm-workspace.yaml');
  const stat = fs.lstatSync(absolute, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return [];
  let content;
  try {
    content = fs.readFileSync(absolute, 'utf8');
  } catch {
    return [];
  }
  const patterns = [];
  let readingPackages = false;
  for (const line of content.split(/\r?\n/)) {
    if (!readingPackages) {
      if (/^packages:\s*(?:#.*)?$/.test(line)) readingPackages = true;
      continue;
    }
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const item = line.match(/^\s{2,}-\s+(.+?)\s*$/);
    if (!item) break;
    const quoted = item[1].match(/^(?:'([^']+)'|"([^"]+)"|([^\s#]+))(?:\s+#.*)?$/);
    if (quoted) patterns.push(quoted[1] ?? quoted[2] ?? quoted[3]);
  }
  return [...new Set(patterns.filter((value) => typeof value === 'string' && value.length > 0))]
    .sort((left, right) => left.localeCompare(right));
}

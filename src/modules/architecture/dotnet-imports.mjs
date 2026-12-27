import path from 'node:path';
import { isSafeRelative, normalizeRelative } from '../../shared/index.mjs';

function stripXmlComments(content) {
  return content.replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * Extract `<ProjectReference Include="..." />` edges from a `.csproj` file without MSBuild evaluation.
 * Property/macro expressions like `$(SolutionDir)` mark the file unsupported.
 */
export function extractCsprojReferences(content) {
  const cleaned = stripXmlComments(content);
  let unsupported = false;
  const references = [];
  const totalTags = (cleaned.match(/<ProjectReference\b/gi) ?? []).length;
  let matchedTags = 0;
  const pattern = /<ProjectReference\b[^>]*\bInclude\s*=\s*["']([^"']+)["'][^>]*>/gi;
  for (const match of cleaned.matchAll(pattern)) {
    matchedTags += 1;
    const specifier = match[1].trim();
    if (!specifier || /\$\(/.test(specifier)) {
      unsupported = true;
      continue;
    }
    references.push({ specifier });
  }
  if (matchedTags !== totalTags) unsupported = true;
  return { unsupported, references };
}

export function resolveCsprojReference({ source, specifier, files }) {
  const cleanSpec = String(specifier ?? '').replaceAll('\\', '/').trim();
  const dir = path.posix.dirname(normalizeRelative(source));
  const candidate = normalizeRelative(dir === '.' ? cleanSpec : path.posix.join(dir, cleanSpec));
  if (!isSafeRelative(candidate) || !files.has(candidate)) {
    return { supported: false, target: null };
  }
  return { supported: true, target: candidate };
}

/**
 * Map a `.csproj` inside a declared root to `app`, `modules/<unit>`, or `shared`.
 */
export function classifyDotnetProjectBoundary(csprojRelative, content, declaration) {
  const roots = declaration?.scope?.roots ?? ['src'];
  const root = roots.find((candidate) => csprojRelative.startsWith(`${candidate}/`));
  if (!root) return null;
  const rest = csprojRelative.slice(root.length + 1);
  const parts = rest.split('/');
  if (parts[0] === 'app') return { layer: 'app', module: null, root };
  if (parts[0] === 'shared') return { layer: 'shared', module: null, root };
  if (parts[0] === 'modules' && parts[1]) return { layer: 'modules', module: parts[1], root };

  const base = path.posix.basename(csprojRelative);
  if (/<Project\b[^>]*\bSdk\s*=\s*["']Microsoft\.NET\.Sdk\.Web["']/i.test(content) || /\.(?:Web|Api|Host|Server)\.csproj$/i.test(base)) {
    return { layer: 'app', module: null, root };
  }
  if (/\.(?:Shared|Common|Contracts)\.csproj$/i.test(base)) {
    return { layer: 'shared', module: null, root };
  }
  const unitName = parts.length > 1 ? parts[0] : base.replace(/\.csproj$/i, '');
  return { layer: 'modules', module: unitName, root };
}

function stripCSharpCommentsAndStrings(content) {
  let out = '';
  let i = 0;
  let incomplete = false;
  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < content.length && content[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = content.indexOf('*/', i + 2);
      if (end === -1) {
        incomplete = true;
        break;
      }
      for (let k = i; k < end + 2; k += 1) {
        if (content[k] === '\n') out += '\n';
      }
      out += ' ';
      i = end + 2;
      continue;
    }
    if (ch === '@' && next === '"') {
      i += 2;
      while (i < content.length) {
        if (content[i] === '"' && content[i + 1] === '"') { i += 2; continue; }
        if (content[i] === '"') { i += 1; break; }
        if (content[i] === '\n') out += '\n';
        i += 1;
      }
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < content.length) {
        if (content[i] === '\\') { i += 2; continue; }
        if (content[i] === quote) { i += 1; break; }
        if (content[i] === '\n') { out += '\n'; i += 1; break; }
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return { stripped: out, incomplete };
}

/**
 * Extract declared C# namespaces and static `using` directives.
 */
export function extractCSharpReferences(content) {
  const { stripped, incomplete } = stripCSharpCommentsAndStrings(content);
  const namespaces = [];
  const usings = [];
  for (const match of stripped.matchAll(/^\s*(?:file\s+)?namespace\s+([A-Za-z_][A-Za-z0-9_.]*)\s*(?:;|\{)/gm)) {
    namespaces.push(match[1]);
  }
  for (const match of stripped.matchAll(/^\s*(?:global\s+)?using\s+(?:static\s+)?(?:[A-Za-z_][A-Za-z0-9_]*\s*=\s*)?([A-Za-z_][A-Za-z0-9_.]*)\s*;/gm)) {
    usings.push(match[1]);
  }
  return { unsupported: incomplete, namespaces, usings };
}

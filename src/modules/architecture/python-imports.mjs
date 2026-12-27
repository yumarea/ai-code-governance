import path from 'node:path';
import { isSafeRelative, normalizeRelative } from '../../shared/index.mjs';

function stripPythonStringsAndComments(content) {
  let out = '';
  let i = 0;
  let incomplete = false;
  while (i < content.length) {
    const ch = content[i];
    if (ch === '#') {
      while (i < content.length && content[i] !== '\n') i += 1;
      continue;
    }
    if ((ch === '"' || ch === "'") && content.slice(i, i + 3) === ch.repeat(3)) {
      const quote = ch.repeat(3);
      i += 3;
      let closed = false;
      while (i < content.length) {
        if (content[i] === '\\') {
          i += 2;
          continue;
        }
        if (content.slice(i, i + 3) === quote) {
          i += 3;
          closed = true;
          break;
        }
        if (content[i] === '\n') out += '\n';
        i += 1;
      }
      if (!closed) incomplete = true;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < content.length) {
        if (content[i] === '\\') {
          i += 2;
          continue;
        }
        if (content[i] === quote) {
          i += 1;
          break;
        }
        if (content[i] === '\n') {
          out += '\n';
          i += 1;
          break;
        }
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

function collapseLogicalLines(stripped) {
  const joined = stripped.replace(/\\\r?\n/g, ' ');
  const rawLines = joined.split(/\r?\n/);
  const lines = [];
  let buf = '';
  let parenDepth = 0;
  for (const line of rawLines) {
    buf = buf ? `${buf} ${line.trim()}` : line;
    for (const ch of line) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    }
    if (parenDepth === 0) {
      lines.push(buf);
      buf = '';
    }
  }
  if (buf) lines.push(buf);
  return lines;
}

function parseImportNames(rawList) {
  const cleaned = rawList.trim().replace(/^\(([\s\S]*)\)$/, '$1');
  if (/\*/.test(cleaned)) return { names: [], hasWildcard: true };
  const names = [];
  for (const part of cleaned.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const withoutAlias = trimmed.split(/\s+as\s+/i)[0].trim();
    if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(withoutAlias)) names.push(withoutAlias);
  }
  return { names, hasWildcard: false };
}

function stripSingleLineSuiteHeaders(segment) {
  let clause = segment;
  for (let depth = 0; depth < 8; depth += 1) {
    const match = /^\s*(?:async\s+(?:def|for|with)|def|class|if|elif|else|try|except|finally|for|while|with|match|case)\b[^:]*:\s*(.+)$/.exec(clause);
    if (!match) break;
    clause = match[1];
  }
  return clause;
}

/**
 * Extract statically declared Python imports without executing code.
 * Marks `__import__`, `importlib.import_module`, wildcard imports, and unrecognized inline import syntax as unsupported.
 */
export function extractPythonReferences(content) {
  const { stripped, incomplete } = stripPythonStringsAndComments(content);
  let unsupported = incomplete || /\b__import__\s*\(|\bimportlib\.import_module\s*\(/.test(stripped);
  const references = [];
  for (const rawLine of collapseLogicalLines(stripped)) {
    for (const segment of rawLine.split(';')) {
      const clause = stripSingleLineSuiteHeaders(segment);
      const fromMatch = /^\s*from\s+(\.{1,}[A-Za-z0-9_.]*|[A-Za-z_][A-Za-z0-9_.]*)\s+import\s+(.+?)\s*$/.exec(clause);
      if (fromMatch) {
        const [, targetExpr, importedRaw] = fromMatch;
        const dotMatch = /^(\.+)(.*)$/.exec(targetExpr);
        const dots = dotMatch ? dotMatch[1].length : 0;
        const module = dotMatch ? dotMatch[2] : targetExpr;
        const parsed = parseImportNames(importedRaw);
        if (parsed.hasWildcard) unsupported = true;
        references.push({ kind: 'from', dots, module, importedNames: parsed.names });
        continue;
      }
      const importMatch = /^\s*import\s+(.+?)\s*$/.exec(clause);
      if (importMatch) {
        const parsed = parseImportNames(importMatch[1]);
        for (const module of parsed.names) {
          references.push({ kind: 'import', dots: 0, module, importedNames: [] });
        }
        continue;
      }
      if (/(?:^|[:;\s])(?:from\s+(?:\.{1,}|[A-Za-z_])[A-Za-z0-9_.]*\s+import\b|import\s+[A-Za-z_])/.test(clause)) {
        unsupported = true;
      }
    }
  }
  return { unsupported, references };
}

function findPyFile(basePosix, files) {
  if (!basePosix || basePosix === '.') return null;
  const direct = `${basePosix}.py`;
  if (files.has(direct)) return direct;
  const pkgInit = `${basePosix}/__init__.py`;
  if (files.has(pkgInit)) return pkgInit;
  return null;
}

/**
 * Resolve a parsed Python import against repository files and declared source roots.
 * Returns matching repo targets when internal, or `{ supported: true, targets: [] }` for external libs.
 */
export function resolvePythonReference({ source, ref, roots = ['src'], files }) {
  const normalizedSource = normalizeRelative(source);
  const sourceDir = path.posix.dirname(normalizedSource);
  const modParts = ref.module ? ref.module.split('.').filter(Boolean) : [];
  const targets = new Set();

  if (ref.dots > 0) {
    let baseDir = sourceDir === '.' ? '' : sourceDir;
    const segments = baseDir ? baseDir.split('/') : [];
    const ascents = ref.dots - 1;
    if (ascents > segments.length) return { supported: false, targets: [] };
    const parentSegments = segments.slice(0, segments.length - ascents);
    const baseParts = [...parentSegments, ...modParts];
    const basePath = baseParts.join('/');
    const directTarget = findPyFile(basePath, files);
    for (const sym of ref.importedNames) {
      if (sym.includes('.')) continue;
      const subPath = basePath ? `${basePath}/${sym}` : sym;
      const subTarget = findPyFile(subPath, files);
      if (subTarget) targets.add(subTarget);
    }
    if (targets.size === 0 && directTarget) targets.add(directTarget);
    if (targets.size === 0) return { supported: false, targets: [] };
    return { supported: true, targets: [...targets].filter((t) => isSafeRelative(t)) };
  }

  const candidateBases = [];
  if (modParts.length > 0) {
    candidateBases.push(modParts.join('/'));
    for (const root of roots) {
      const cleanRoot = normalizeRelative(root);
      candidateBases.push(cleanRoot ? `${cleanRoot}/${modParts.join('/')}` : modParts.join('/'));
    }
  }

  for (const basePath of candidateBases) {
    for (const sym of ref.importedNames) {
      if (sym.includes('.')) continue;
      const subTarget = findPyFile(`${basePath}/${sym}`, files);
      if (subTarget) targets.add(subTarget);
    }
    if (targets.size === 0) {
      const directTarget = findPyFile(basePath, files);
      if (directTarget) targets.add(directTarget);
    }
  }

  return { supported: true, targets: [...targets].filter((t) => isSafeRelative(t)) };
}

import path from 'node:path';
import { isSafeRelative, normalizeRelative } from '../../shared/index.mjs';

function stripCppComments(content) {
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
    out += ch;
    i += 1;
  }
  return { stripped: out, incomplete };
}

/**
 * Extract static C/C++ `#include "..."` and `#include <...>` directives without running a preprocessor.
 * Macro-computed includes mark the file unsupported so dynamic header selection never reports clean.
 */
export function extractCppReferences(content) {
  const { stripped, incomplete } = stripCppComments(content);
  let unsupported = incomplete;
  const references = [];
  for (const line of stripped.split(/\r?\n/)) {
    const match = /^\s*#\s*include\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const rawTarget = match[1].trim();
    const quoted = /^"([^"]+)"/.exec(rawTarget);
    if (quoted) {
      references.push({ kind: 'quote', specifier: quoted[1] });
      continue;
    }
    const angled = /^<([^>]+)>/.exec(rawTarget);
    if (angled) {
      references.push({ kind: 'angle', specifier: angled[1] });
      continue;
    }
    unsupported = true;
  }
  return { unsupported, references };
}

/**
 * Resolve a C/C++ `#include` against the source directory and declared unit roots.
 */
export function resolveCppReference({ source, ref, roots = ['src'], files }) {
  const cleanSpec = String(ref.specifier ?? '').replaceAll('\\', '/').trim();
  if (!cleanSpec || cleanSpec.startsWith('/') || cleanSpec.includes('\0')) {
    return { supported: false, target: null };
  }
  if (ref.kind === 'quote') {
    const sourceDir = path.posix.dirname(normalizeRelative(source));
    const relCandidate = normalizeRelative(sourceDir === '.' ? cleanSpec : path.posix.join(sourceDir, cleanSpec));
    if (isSafeRelative(relCandidate) && files.has(relCandidate)) {
      return { supported: true, target: relCandidate };
    }
    if (relCandidate === '..' || relCandidate.startsWith('../')) {
      return { supported: false, target: null };
    }
  }
  for (const root of roots) {
    const cleanRoot = normalizeRelative(root);
    const bases = [cleanRoot, cleanRoot ? `${cleanRoot}/include` : 'include', `${cleanRoot.replace(/\/src$/, '')}/include`];
    for (const base of bases) {
      const candidate = normalizeRelative(base ? `${base}/${cleanSpec}` : cleanSpec);
      if (isSafeRelative(candidate) && files.has(candidate)) {
        return { supported: true, target: candidate };
      }
    }
  }
  if (files.has(normalizeRelative(cleanSpec)) && isSafeRelative(normalizeRelative(cleanSpec))) {
    return { supported: true, target: normalizeRelative(cleanSpec) };
  }
  // External/system headers remain ignored; relative upward traversal that misses repo files stays unsupported.
  if (ref.kind === 'quote' && cleanSpec.includes('..')) {
    return { supported: false, target: null };
  }
  return { supported: true, target: null };
}

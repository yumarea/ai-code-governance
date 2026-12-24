import path from 'node:path';
import { isSafeRelative, normalizeRelative } from '../../shared/index.mjs';

const JS_TS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];

const LINE_TERMINATOR = /[\r\n\u2028\u2029]/;

// In expression position a slash can open a regular expression. Quotes and
// comment-like characters in its body must not consume subsequent imports.
function regexPosition(previous) {
  if (!previous || previous.controlEnd) return true;
  if (previous.type === 'identifier') return ['return', 'throw', 'case', 'void', 'typeof', 'yield', 'await', 'delete', 'else', 'do', 'instanceof', 'in'].includes(previous.value);
  return previous.type === 'punctuation' && '=([{,:;!?&|^~<>'.includes(previous.value);
}

function regexEnd(content, start) {
  let inClass = false;
  for (let i = start + 1; i < content.length; i++) {
    const ch = content[i];
    if (LINE_TERMINATOR.test(ch)) return -1;
    if (ch === '\\') {
      if (LINE_TERMINATOR.test(content[i + 1])) return -1;
      i++;
    } else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      while (/[a-z]/i.test(content[i + 1] ?? '')) i++;
      return i + 1;
    }
  }
  return -1;
}

function tokenize(content) {
  const tokens = [];
  const controls = [];
  const jsxEnd = /<\/(?:[\w$.:-]+)?\s*>/y;
  let index = 0;
  let incomplete = false;
  let templateLoader = false;
  let lineBreakBefore = false;
  const push = (type, value) => {
    const token = { type, value, lineBreakBefore };
    if (type === 'punctuation' && value === '(') {
      const last = tokens.at(-1);
      controls.push(last?.type === 'identifier' && ['if', 'while', 'for', 'with', 'catch', 'switch'].includes(last.value));
    }
    if (type === 'punctuation' && value === ')' && controls.pop()) token.controlEnd = true;
    tokens.push(token);
    lineBreakBefore = false;
  };
  while (index < content.length) {
    const char = content[index];
    const next = content[index + 1];
    if (/\s/.test(char)) {
      if (LINE_TERMINATOR.test(char)) lineBreakBefore = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      index += 2;
      while (index < content.length && !LINE_TERMINATOR.test(content[index])) index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      const end = content.indexOf('*/', index + 2);
      if (end < 0) {
        incomplete = true;
        break;
      }
      if (LINE_TERMINATOR.test(content.slice(index, end + 2))) lineBreakBefore = true;
      index = end + 2;
      continue;
    }
    // Consume only a complete closing tag. A comparison can also precede a regex.
    if (char === '<' && next === '/') {
      jsxEnd.lastIndex = index;
      if (jsxEnd.test(content)) {
        push('jsx-end', '');
        index = jsxEnd.lastIndex;
        continue;
      }
    }
    if (char === '/' && regexPosition(tokens.at(-1))) {
      const end = regexEnd(content, index);
      if (end < 0) { incomplete = true; break; }
      push('regex', '');
      index = end;
      continue;
    }
    // A slash after an ambiguous expression may still begin a regex. If treating
    // it as division could mask an import behind a quote, leave the file unverified.
    if (char === '/' && /['"`]/.test(next ?? '')) incomplete = true;
    if (char === '`') {
      index += 1;
      const start = index;
      let closed = false;
      while (index < content.length) {
        if (content[index] === '\\') index += 2;
        else if (content[index] === '`') {
          index += 1;
          closed = true;
          break;
        } else index += 1;
      }
      if (!closed) incomplete = true;
      // Expressions inside templates are opaque to this lightweight scanner.
      const literal = content.slice(start, index);
      if (literal.includes('${') && /\b(?:import|require)\s*(?:\(|\/[*/])/.test(literal)) templateLoader = true;
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      let value = '';
      let escaped = false;
      let closed = false;
      index += 1;
      while (index < content.length) {
        if (content[index] === '\\' && index + 1 < content.length) {
          escaped = true;
          value += content[index + 1];
          index += 2;
        } else if (content[index] === '\n' || content[index] === '\r') {
          break;
        } else if (content[index] === quote) {
          index += 1;
          closed = true;
          break;
        } else {
          value += content[index];
          index += 1;
        }
      }
      if (!closed) incomplete = true;
      if (/;\s*(?:import|export)\b/.test(value)) incomplete = true;
      push('string', value);
      if (escaped) tokens.at(-1).escaped = true;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const start = index;
      index += 1;
      while (index < content.length && /[A-Za-z0-9_$]/.test(content[index])) index += 1;
      push('identifier', content.slice(start, index));
      continue;
    }
    push('punctuation', char);
    index += 1;
  }
  return { tokens, incomplete, templateLoader };
}

function statementStart(tokens, index) {
  return index === 0 || tokens[index].lineBreakBefore || [';', '}'].includes(tokens[index - 1].value);
}

function reference(specifier, kind, typeOnly = false) {
  return { specifier, kind, typeOnly };
}

/** Extract only literal, statically declared TypeScript module references. */
export function extractTypeScriptReferences(content) {
  if (typeof content !== 'string') return { references: [], unsupported: true, unsupportedReasons: ['invalid-source'] };
  const { tokens, incomplete, templateLoader } = tokenize(content);
  const references = [];
  const reasons = new Set(incomplete ? ['incomplete-source'] : []);
  if (templateLoader) reasons.add('template-loader');
  function addReference(token, kind, typeOnly) {
    if (token.escaped) reasons.add('escaped-specifier');
    else references.push(reference(token.value, kind, typeOnly));
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== 'identifier') continue;
    if (token.value === 'require' && tokens[index + 1]?.value === '(') {
      reasons.add(tokens[index + 2]?.type === 'string' ? 'require-call' : 'computed-require');
      continue;
    }
    if (token.value === 'import' && tokens[index + 1]?.value === '(') {
      const literal = tokens[index + 2]?.type === 'string';
      if (literal) addReference(tokens[index + 2], 'dynamic-import');
      reasons.add(literal ? 'dynamic-import' : 'computed-dynamic-import');
      continue;
    }
    if (!['import', 'export'].includes(token.value) || !statementStart(tokens, index)) continue;
    const typeOnly = tokens[index + 1]?.value === 'type';
    if (token.value === 'import' && tokens[index + 1]?.type === 'string') {
      addReference(tokens[index + 1], 'import');
      continue;
    }
    for (let cursor = index + 1; cursor < tokens.length && tokens[cursor].value !== ';'; cursor += 1) {
      if (cursor > index + 1 && tokens[cursor].lineBreakBefore && tokens[cursor].type === 'identifier' && ['import', 'export'].includes(tokens[cursor].value)) break;
      if (tokens[cursor].value === 'from' && tokens[cursor + 1]?.type === 'string') {
        addReference(tokens[cursor + 1], token.value, typeOnly);
        break;
      }
    }
  }
  return {
    references,
    unsupported: reasons.size > 0,
    unsupportedReasons: [...reasons].sort((left, right) => left.localeCompare(right)),
  };
}

function filesByPath(files) {
  const result = new Map();
  const entries = files instanceof Set ? [...files] : Array.isArray(files) ? files : [];
  for (const entry of entries) {
    const relative = typeof entry === 'string' ? entry : entry?.relative;
    if (typeof relative !== 'string' || !isSafeRelative(relative)) continue;
    result.set(normalizeRelative(relative), typeof entry === 'string' ? 'file' : entry.type ?? 'file');
  }
  return result;
}

function result(kind, target = null, packageName = null, supported = true, reason = null) {
  return { kind, target, packageName, supported, reason };
}

function resolveFile(base, files) {
  if (!isSafeRelative(base)) return { target: null, reason: 'unsafe-target' };
  const normalized = normalizeRelative(base);
  const candidates = [normalized];
  if (!path.posix.extname(normalized)) {
    for (const extension of JS_TS_EXTENSIONS) candidates.push(`${normalized}${extension}`);
    for (const extension of JS_TS_EXTENSIONS) candidates.push(`${normalized}/index${extension}`);
  }
  const linked = candidates.some((candidate) => files.get(candidate) === 'link');
  if (linked) return { target: null, reason: 'unsafe-target' };
  const targets = candidates.filter((candidate) => files.get(candidate) === 'file');
  if (targets.length !== 1) return { target: null, reason: 'unresolved-target' };
  return { target: targets[0], reason: null };
}

function tsPathTargets(specifier, paths) {
  const matches = [];
  for (const [pattern, targets] of Object.entries(paths ?? {})) {
    if (!Array.isArray(targets)) continue;
    const star = pattern.indexOf('*');
    const matchesPattern = star === -1
      ? specifier === pattern
      : specifier.startsWith(pattern.slice(0, star)) && specifier.endsWith(pattern.slice(star + 1));
    if (!matchesPattern) continue;
    const captured = star === -1 ? '' : specifier.slice(pattern.slice(0, star).length, specifier.length - pattern.slice(star + 1).length);
    for (const target of targets) if (typeof target === 'string') matches.push(target.replaceAll('*', captured));
  }
  return matches;
}

function viteTargets(specifier, viteAliases) {
  const matches = [];
  for (const [alias, replacement] of Object.entries(viteAliases ?? {})) {
    if (typeof replacement !== 'string' || !(specifier === alias || specifier.startsWith(`${alias}/`))) continue;
    matches.push(`${replacement}${specifier.slice(alias.length)}`.replace(/\/$/, ''));
  }
  return matches;
}

function packageName(specifier) {
  if (specifier.startsWith('@')) return specifier.split('/').slice(0, 2).join('/');
  return specifier.split('/')[0];
}

/** Resolve a static reference against only declared repository alias and workspace facts. */
export function resolveTypeScriptReference({ files, ...query }) {
  return resolveIndexed(query, filesByPath(files));
}

// Index only the current scan. Never reuse a previous run's view of repository paths.
export function createTypeScriptResolver(files) {
  const known = filesByPath(files);
  return query => resolveIndexed(query, known);
}

function resolveIndexed({ source, specifier, aliases = {}, workspacePackages = {} }, known) {
  if (typeof source !== 'string' || !isSafeRelative(source) || typeof specifier !== 'string' || specifier.length === 0) {
    return result('unknown', null, null, false, 'invalid-reference');
  }
  if (specifier.startsWith('.')) {
    const resolved = resolveFile(path.posix.normalize(path.posix.join(path.posix.dirname(source), specifier)), known);
    return result('relative', resolved.target, null, resolved.target !== null, resolved.reason);
  }
  if (Object.hasOwn(workspacePackages, specifier)) {
    const resolved = resolveFile(workspacePackages[specifier], known);
    return result('workspace', resolved.target, specifier, resolved.target !== null, resolved.reason);
  }
  const aliasTargets = [...tsPathTargets(specifier, aliases.tsconfigPaths), ...viteTargets(specifier, aliases.viteAliases)];
  if (aliasTargets.length > 1) return result('alias', null, null, false, 'ambiguous-alias');
  if (aliasTargets.length === 1) {
    const resolved = resolveFile(aliasTargets[0], known);
    return result('alias', resolved.target, null, resolved.target !== null, resolved.reason);
  }
  if (/^(?:@\/|~\/|#\/|src\/)/.test(specifier)) return result('alias', null, null, false, 'alias-facts-unavailable');
  return result('external', null, packageName(specifier), true, null);
}

import path from 'node:path';
import { readBoundedRepositoryFile } from '../../adapters/filesystem/index.mjs';
import { sha256 } from '../../shared/index.mjs';
import { createTypeScriptResolver } from '../architecture/index.mjs';
import { publicDeclarations, implementationBodyAfter, afterGenerics } from '../capabilities/index.mjs';
import { isProductionScopePath } from '../repository/index.mjs';
import {
  decodeMemoryText,
  emptyMemory,
  MEMORY_PARSE_LIMIT,
  memorySourceByteLimit,
  normalizeRouteSignature,
  routePathsMatch,
} from './schema.mjs';

const JS = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/;
const CODE = /\.(?:[cm]?js|jsx|tsx?|py|go|rs|java|kt|vue|svelte|cs|php|rb|swift|dart|sql|prisma)$/;
const TEST = /(?:^|\/)(?:tests?|__tests__|fixtures?)(?:\/|$)|\.(?:test|spec)\./;
const DATA = /(?:\.schema\.json|\.prisma|\.sql)$/;
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
const STATEMENT_BOUNDARIES = new Set(['export', 'import', 'const', 'let', 'var', 'class', 'function']);
const CLASS_MEMBER_PREFIXES = new Set(['public', 'private', 'protected', 'static', 'async', 'override', 'abstract', 'get', 'set']);
const LOCAL_SHADOW_KEYWORDS = new Set(['const', 'let', 'var', 'function']);
const id = (kind, value) => `${kind}-${sha256(value).slice(0, 16)}`;

function callableExpression(tokens, closes, start, end) {
  let cursor = start;
  if (tokens[cursor]?.value === 'async') cursor += 1;
  if (tokens[cursor]?.value === 'function') {
    cursor += 1;
    if (tokens[cursor]?.kind === 'identifier') cursor += 1;
    if (tokens[cursor]?.value === '<') {
      cursor = afterGenerics(tokens, closes, cursor);
      if (cursor < 0) return false;
    }
    if (tokens[cursor]?.value !== '(' || !closes.has(cursor)) return false;
    const body = implementationBodyAfter(tokens, closes, closes.get(cursor) + 1);
    return body >= 0 && closes.get(body) + 1 === end;
  }
  if (tokens[cursor]?.value === '<') {
    cursor = afterGenerics(tokens, closes, cursor);
    if (cursor < 0) return false;
  }
  if (tokens[cursor]?.value === '(' && closes.has(cursor)) cursor = closes.get(cursor) + 1;
  else if (tokens[cursor]?.kind === 'identifier') cursor += 1;
  else return false;
  if (tokens[cursor]?.value === ':') {
    const typeDepth = tokens[cursor] ? undefined : 0;
    void typeDepth;
    cursor += 1;
    let angle = 0;
    while (cursor < end) {
      const value = tokens[cursor].value;
      if (closes.has(cursor)) { cursor = closes.get(cursor) + 1; continue; }
      if (value === '<') angle += 1;
      else if (/^>{1,3}$/.test(value) && angle > 0) angle = Math.max(0, angle - value.length);
      else if (angle === 0 && value === '=>' && tokens[cursor + 1]?.value !== '{') {
        // Return-type function signatures like `(): (a: string) => void => ...` carry a nested `=>`
        // before the implementation `=>`; keep scanning only if it's a type-level arrow.
        cursor += 1;
        continue;
      } else if (angle === 0 && value === '=>') break;
      cursor += 1;
    }
  }
  return tokens[cursor]?.value === '=>' && cursor + 1 < end;
}

function initializerEnd(tokens, depths, start, fallback) {
  for (let cursor = start + 1; cursor < tokens.length; cursor += 1) {
    if (depths[cursor] !== depths[start]) continue;
    if (tokens[cursor].value === ';') return cursor;
    if (tokens[cursor].lineBreakBefore && STATEMENT_BOUNDARIES.has(tokens[cursor].value)) return cursor;
  }
  return fallback;
}

function classMemberEnd(tokens, depths, start, fallback) {
  let assigned = false;
  for (let cursor = start + 1; cursor < fallback; cursor += 1) {
    if (depths[cursor] !== depths[start]) continue;
    if (tokens[cursor].value === ';') return cursor;
    if (tokens[cursor].value === '=') { assigned = true; continue; }
    if (assigned && tokens[cursor].lineBreakBefore && tokens[cursor].kind === 'identifier'
      && (CLASS_MEMBER_PREFIXES.has(tokens[cursor].value) || ['(', ':', '='].includes(tokens[cursor + 1]?.value))) return cursor;
  }
  return fallback;
}

function literalFetchMethod({ tokens, closes }, start, argEnd) {
  const objectEnd = closes.get(start);
  if (tokens[start]?.value !== '{' || objectEnd === undefined) return null;
  if (!(objectEnd + 1 === argEnd || (tokens[objectEnd + 1]?.value === ',' && objectEnd + 2 === argEnd))) return null;
  let method = 'GET';
  let seenMethod = false;
  for (let cursor = start + 1; cursor < objectEnd;) {
    const key = tokens[cursor];
    if (!key) return null;
    if (key.value === '...') return null;
    if (!['identifier', 'string'].includes(key.kind) || key.raw.includes('\\') || key.value === '__proto__') return null;
    // Allow ES6 shorthand properties like `{ method: 'POST', body }` for non-method keys,
    // while keeping `{ method }` rejected because its HTTP method is dynamic.
    if (key.kind === 'identifier' && key.value !== 'method' && (tokens[cursor + 1]?.value === ',' || cursor + 1 === objectEnd)) {
      cursor += tokens[cursor + 1]?.value === ',' ? 2 : 1;
      continue;
    }
    if (tokens[cursor + 1]?.value !== ':') return null;
    const valueStart = cursor + 2;
    let valueEnd = valueStart;
    while (valueEnd < objectEnd && tokens[valueEnd].value !== ',') {
      valueEnd = closes.has(valueEnd) ? closes.get(valueEnd) + 1 : valueEnd + 1;
    }
    if (key.value === 'method') {
      const value = tokens[valueStart];
      if (seenMethod || valueEnd !== valueStart + 1 || value?.kind !== 'string' || value.raw.includes('\\') || !METHODS.has(value.value.toLowerCase())) return null;
      method = value.value.toUpperCase();
      seenMethod = true;
    }
    if (valueEnd === valueStart) return null;
    cursor = valueEnd + 1;
  }
  return method;
}

function splitCallArguments(tokens, closes, depths, openParen) {
  const closeParen = closes.get(openParen);
  if (closeParen === undefined) return null;
  const targetDepth = depths[openParen] + 1;
  const args = [];
  let start = openParen + 1;
  for (let cursor = openParen + 1; cursor < closeParen; cursor += 1) {
    if (depths[cursor] === targetDepth && tokens[cursor].value === ',') {
      args.push({ start, end: cursor });
      start = cursor + 1;
    }
  }
  if (start < closeParen) args.push({ start, end: closeParen });
  return { args, closeParen };
}

function extractQueryKeys(queryString) {
  const keys = [];
  for (const part of queryString.split('&')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    const key = (eq >= 0 ? trimmed.slice(0, eq) : trimmed).trim();
    if (/^[A-Za-z0-9_.-]+$/.test(key) && !keys.includes(key)) keys.push(key);
  }
  return keys.sort();
}

function templateParamName(expr) {
  const trimmed = expr.trim();
  const unwrapped = trimmed.match(/^encodeURIComponent\(\s*([^)]+?)\s*\)$/)?.[1]?.trim() ?? trimmed;
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(unwrapped)) return unwrapped;
  if (/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(unwrapped)) return unwrapped.split('.').at(-1);
  return 'param';
}

function splitTemplateLiteral(raw) {
  const inner = raw.slice(1, -1);
  const chunks = [];
  const exprs = [];
  let chunkStart = 0;
  let index = 0;
  while (index < inner.length) {
    if (inner[index] === '\\') { index += 2; continue; }
    if (inner[index] === '$' && inner[index + 1] === '{') {
      chunks.push(inner.slice(chunkStart, index));
      index += 2;
      const exprStart = index;
      let depth = 1;
      while (index < inner.length && depth > 0) {
        const ch = inner[index];
        if (ch === '\\') { index += 2; continue; }
        if (ch === "'" || ch === '"') {
          const quote = ch;
          index += 1;
          while (index < inner.length) {
            if (inner[index] === '\\') index += 2;
            else if (inner[index++] === quote) break;
          }
          continue;
        }
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
        index += 1;
      }
      if (depth !== 0) return null;
      exprs.push(inner.slice(exprStart, index - 1));
      chunkStart = index;
      continue;
    }
    index += 1;
  }
  chunks.push(inner.slice(chunkStart));
  return { chunks, exprs };
}

function parseHttpPathToken(tokens, start, end) {
  if (end !== start + 1) return { ok: false, classification: 'unknown', reason: 'dynamic, escaped or oversized HTTP path is unresolved' };
  const token = tokens[start];
  if (!token) return { ok: false, classification: 'unknown', reason: 'dynamic, escaped or oversized HTTP path is unresolved' };
  if (token.kind === 'string') {
    if (token.raw.includes('\\') || !token.value.startsWith('/') || token.value.length > 1024) {
      return { ok: false, classification: 'unknown', reason: 'dynamic, escaped or oversized HTTP path is unresolved' };
    }
    const queryIndex = token.value.indexOf('?');
    if (queryIndex < 0) {
      return { ok: true, apiPath: token.value, rawPath: token.value, pathKind: 'static', queryKeys: [], consumedTemplate: false };
    }
    const pathname = token.value.slice(0, queryIndex);
    if (!pathname.startsWith('/')) {
      return { ok: false, classification: 'unknown', reason: 'dynamic, escaped or oversized HTTP path is unresolved' };
    }
    return {
      ok: true,
      apiPath: pathname,
      rawPath: token.value,
      pathKind: 'static-with-query',
      queryKeys: extractQueryKeys(token.value.slice(queryIndex + 1)),
      consumedTemplate: false,
    };
  }
  if (token.kind === 'template') {
    if (token.raw.length > 1024 || token.raw.includes('\\')) {
      return { ok: false, classification: 'unknown', reason: 'dynamic, escaped or oversized HTTP path is unresolved', consumedTemplate: true };
    }
    const parts = splitTemplateLiteral(token.raw);
    if (!parts || !parts.chunks[0].startsWith('/')) {
      return { ok: false, classification: 'unknown', reason: 'dynamic template prefix in HTTP path is unresolved', consumedTemplate: true };
    }
    const pathChunks = [];
    const pathExprs = [];
    const queryChunks = [];
    let seenQuery = false;
    for (let i = 0; i < parts.chunks.length; i += 1) {
      const chunk = parts.chunks[i];
      if (!seenQuery) {
        const qIndex = chunk.indexOf('?');
        if (qIndex >= 0) {
          pathChunks.push(chunk.slice(0, qIndex));
          queryChunks.push(chunk.slice(qIndex + 1));
          seenQuery = true;
        } else {
          pathChunks.push(chunk);
          if (i < parts.exprs.length) pathExprs.push(parts.exprs[i]);
        }
      } else {
        queryChunks.push(chunk);
      }
    }
    let normalized = '';
    for (let i = 0; i < pathExprs.length; i += 1) {
      const prevChunk = pathChunks[i] ?? '';
      const nextChunk = pathChunks[i + 1] ?? '';
      if (!prevChunk.endsWith('/') || (nextChunk !== '' && !nextChunk.startsWith('/'))) {
        return { ok: false, classification: 'ambiguous', reason: 'ambiguous template path suffix is unresolved', consumedTemplate: true };
      }
      normalized += prevChunk + ':' + templateParamName(pathExprs[i]);
    }
    normalized += pathChunks.at(-1) ?? '';
    if (!normalized.startsWith('/')) {
      return { ok: false, classification: 'unknown', reason: 'dynamic template prefix in HTTP path is unresolved', consumedTemplate: true };
    }
    const queryKeys = seenQuery ? extractQueryKeys(queryChunks.join('&')) : [];
    return {
      ok: true,
      apiPath: normalized,
      rawPath: token.raw,
      pathKind: 'template',
      queryKeys,
      consumedTemplate: true,
    };
  }
  return { ok: false, classification: 'unknown', reason: 'dynamic, escaped or oversized HTTP path is unresolved' };
}

function loadTsConfigAliases(root) {
  try {
    const raw = readBoundedRepositoryFile(root, 'tsconfig.json', 128 * 1024).bytes.toString('utf8');
    // Strip JSONC comments/trailing commas outside quoted strings before parsing.
    let stripped = '';
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i];
      if (ch === '"') {
        const start = i;
        i += 1;
        while (i < raw.length) {
          if (raw[i] === '\\') i += 2;
          else if (raw[i++] === '"') break;
        }
        stripped += raw.slice(start, i);
        i -= 1;
        continue;
      }
      if (ch === '/' && raw[i + 1] === '/') {
        while (i < raw.length && raw[i] !== '\n') i += 1;
        stripped += '\n';
        continue;
      }
      if (ch === '/' && raw[i + 1] === '*') {
        const end = raw.indexOf('*/', i + 2);
        i = end === -1 ? raw.length : end + 1;
        continue;
      }
      stripped += ch;
    }
    stripped = stripped.replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(stripped);
    const options = parsed?.compilerOptions;
    if (!options || typeof options !== 'object') return {};
    const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/^\.\//, '').replace(/\/$/, '') : '';
    const rawPaths = options.paths && typeof options.paths === 'object' ? options.paths : {};
    const tsconfigPaths = {};
    for (const [pattern, targets] of Object.entries(rawPaths)) {
      if (!Array.isArray(targets)) continue;
      tsconfigPaths[pattern] = targets
        .filter((target) => typeof target === 'string')
        .map((target) => {
          const clean = target.replace(/^\.\//, '');
          return baseUrl && baseUrl !== '.' ? path.posix.normalize(path.posix.join(baseUrl, clean)) : clean;
        });
    }
    return { tsconfigPaths };
  } catch {
    return {};
  }
}

function parseImportClause(clauseTokens) {
  const bindings = [];
  if (!clauseTokens.length) return bindings;
  let index = 0;
  if (clauseTokens[index]?.kind === 'identifier') {
    bindings.push({ local: clauseTokens[index].value, imported: 'default' });
    index += 1;
    if (clauseTokens[index]?.value === ',') index += 1;
  }
  if (clauseTokens[index]?.value === '*' && clauseTokens[index + 1]?.value === 'as' && clauseTokens[index + 2]?.kind === 'identifier') {
    bindings.push({ local: clauseTokens[index + 2].value, imported: '*' });
    return bindings;
  }
  if (clauseTokens[index]?.value === '{') {
    index += 1;
    while (index < clauseTokens.length && clauseTokens[index].value !== '}') {
      if (clauseTokens[index].value === 'type' && clauseTokens[index + 1]?.kind === 'identifier' && !['as', ','].includes(clauseTokens[index + 1].value)) {
        index += 2;
        if (clauseTokens[index]?.value === 'as' && clauseTokens[index + 1]?.kind === 'identifier') {
          index += 2;
        }
        if (clauseTokens[index]?.value === ',') index += 1;
        continue;
      }
      if (clauseTokens[index]?.kind !== 'identifier') { index += 1; continue; }
      const imported = clauseTokens[index].value;
      let local = imported;
      index += 1;
      if (clauseTokens[index]?.value === 'as' && clauseTokens[index + 1]?.kind === 'identifier') {
        local = clauseTokens[index + 1].value;
        index += 2;
      }
      bindings.push({ local, imported });
      if (clauseTokens[index]?.value === ',') index += 1;
    }
  }
  return bindings;
}

function parseExportFromClause(clauseTokens) {
  if (clauseTokens.length === 1 && clauseTokens[0]?.value === '*') return { star: true, named: [] };
  if (clauseTokens[0]?.value !== '{') return { star: false, named: [] };
  const named = [];
  let index = 1;
  while (index < clauseTokens.length && clauseTokens[index].value !== '}') {
    if (clauseTokens[index].value === 'type' && clauseTokens[index + 1]?.kind === 'identifier' && !['as', ','].includes(clauseTokens[index + 1].value)) {
      index += 1;
    }
    if (clauseTokens[index]?.kind !== 'identifier') { index += 1; continue; }
    const local = clauseTokens[index].value;
    let exported = local;
    index += 1;
    if (clauseTokens[index]?.value === 'as' && clauseTokens[index + 1]?.kind === 'identifier') {
      exported = clauseTokens[index + 1].value;
      index += 2;
    }
    named.push({ local, exported });
    if (clauseTokens[index]?.value === ',') index += 1;
  }
  return { star: false, named };
}

function collectSymbolCalls(tokens, closes, depths, start, end, importedBindings, localDeclarations, onAmbiguousMember) {
  const calls = [];
  const localRefs = [];
  const nonValuePrev = new Set(['.', '?.', 'const', 'let', 'var', 'function', 'class', 'type', 'interface', 'typeof', 'keyof', 'extends', 'implements']);
  for (let i = start; i < end; i += 1) {
    const token = tokens[i];
    if (!token || token.kind !== 'identifier') continue;
    const prevValue = tokens[i - 1]?.value;
    const nextValue = tokens[i + 1]?.value;
    // Member call or value reference: ns.fn(...) / ns.fn<T>(...) / ns.fn
    if (nextValue === '.' && tokens[i + 2]?.kind === 'identifier') {
      const binding = importedBindings.get(token.value);
      if (binding && !nonValuePrev.has(prevValue) && tokens[i + 3]?.value !== '=') {
        if (binding.imported === '*' || binding.imported === 'default') {
          calls.push({ target: binding.target, symbol: tokens[i + 2].value });
        }
      }
      continue;
    }
    // Dynamic bracket member access on an imported namespace/object: ns[key](...)
    if (nextValue === '[' && closes.has(i + 1)) {
      const binding = importedBindings.get(token.value);
      const bracketClose = closes.get(i + 1);
      if (binding && tokens[bracketClose + 1]?.value === '(') {
        const inner = tokens.slice(i + 2, bracketClose);
        if (!(inner.length === 1 && inner[0].kind === 'string')) {
          onAmbiguousMember('dynamic member call on imported module is ambiguous');
        } else {
          calls.push({ target: binding.target, symbol: inner[0].value });
        }
      }
      continue;
    }
    if (nonValuePrev.has(prevValue)) continue;
    // Skip non-shorthand object property keys ({ key: value }), typed parameter names, and JSX prop names / assignment targets.
    if (nextValue === ':' && ['{', ',', '('].includes(prevValue)) continue;
    if (nextValue === '=') continue;
    if (importedBindings.has(token.value)) {
      const binding = importedBindings.get(token.value);
      calls.push({ target: binding.target, symbol: binding.imported });
    } else if (localDeclarations.has(token.value)) {
      localRefs.push(token.value);
    }
  }
  return { calls, localRefs };
}

export function isMemoryCodePath(relative) {
  return isProductionScopePath(relative);
}

/** Bounded static recognizers: ESM/TS declarations & imports, Express Router literals,
 * global fetch, imported axios, and apiRequest(path, mockCallback, options) calls.
 * Never fabricates backend endpoints or infers business meaning. */
export function scanProjectMemoryFacts(scan, { maxFiles = 160, previous = null } = {}) {
  const memory = emptyMemory();
  const files = scan.files.filter((file) => file.type === 'file' && isMemoryCodePath(file.relative)).sort((a, b) => a.relative.localeCompare(b.relative));
  const paths = new Set(files.map((file) => file.relative));
  const resolver = createTypeScriptResolver(files.map((file) => file.relative));
  const aliases = loadTsConfigAliases(scan.root);
  const modules = new Map();
  const usedPages = new Set();
  // Business-readable page directories replace the opaque module-<hash>.md file names, so a
  // human can open docs/memory and know what each page is about.
  const moduleSlug = (directory) => directory === '.'
    ? 'root'
    : directory.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'module';
  const imports = new Map();
  const fileGraphs = new Map();
  memory.tests = scan.files.filter((file) => file.type === 'file' && TEST.test(file.relative) && CODE.test(file.relative)).map((file) => file.relative).sort().slice(0, 160);
  const gap = (relative, reason, classification = 'unsupported') => {
    if (memory.gaps.length < 1000 && !memory.gaps.some((entry) => entry.path === relative && entry.reason === reason)) {
      memory.gaps.push({ path: relative, reason, status: 'unverified', classification });
    }
  };
  const budget = Math.max(0, Math.min(Number.isInteger(maxFiles) ? maxFiles : 160, 160));
  // A new lexically earlier directory must not displace already indexed source facts.
  // Keep the cap unchanged and report the uncovered tail explicitly.
  if (previous && files.length > budget) {
    const prior = new Set((previous.sources ?? []).map((source) => source.path));
    const structural = new Set([
      ...[...previous.pages, ...previous.methods, ...previous.callSites].map((entry) => entry.path),
      ...previous.apis.map((entry) => entry.implementationPath),
    ]);
    const rank = (file) => structural.has(file.relative) ? 0 : prior.has(file.relative) ? 1 : 2;
    files.sort((a, b) => rank(a) - rank(b));
  }
  for (const file of files.slice(budget, budget + 160)) gap(file.relative, 'memory scan file budget exceeded', 'unsupported');
  for (const file of files.slice(0, budget)) {
    const relative = file.relative;
    let bytes;
    try { bytes = readBoundedRepositoryFile(scan.root, relative, memorySourceByteLimit(relative)).bytes; } catch (error) { gap(relative, error.message, 'unsupported'); continue; }
    const directory = path.posix.dirname(relative);
    const moduleId = id('module', directory);
    if (!modules.has(directory)) {
      const base = `docs/memory/${moduleSlug(directory)}/README.md`;
      const slugged = `docs/memory/${moduleSlug(directory)}-${moduleId.slice('module-'.length, 'module-'.length + 8)}/README.md`;
      const page = usedPages.has(base) ? slugged : base;
      usedPages.add(page);
      modules.set(directory, {
        id: moduleId, path: directory, memoryPage: page, owns: [], codeGlobs: [],
        status: 'stated', summary: { status: 'unverified', text: '', verifiedFrom: [] },
        pageIds: [], apiIds: [], requestContractIds: [], methodIds: [], dataSourceIds: [], callSiteIds: [], verifiedFrom: [],
      });
    }
    const module = modules.get(directory);
    module.owns.push(relative); module.codeGlobs.push(relative); module.verifiedFrom.push(relative);
    const sourceId = id('source', relative);
    memory.sources.push({ id: sourceId, path: relative, sha256: sha256(bytes), status: 'stated' });
    const fact = (kind, key, details) => ({ id: id(kind, `${relative}:${key}`), moduleId, ...details, verifiedFrom: [relative], status: 'stated' });
    if (!CODE.test(relative) && !DATA.test(relative)) { gap(relative, 'unsupported syntax; raw file ownership and digest only', 'unsupported'); continue; }
    if (bytes.length > MEMORY_PARSE_LIMIT) { gap(relative, 'file exceeds syntax parse byte budget; only file ownership and digest are stated', 'unsupported'); continue; }
    let text;
    // Parse exactly the bytes used by the source digest, even if the file changes next.
    try { text = decodeMemoryText(bytes, relative); } catch (error) { gap(relative, error.message, 'unsupported'); continue; }
    if (DATA.test(relative)) {
      const data = fact('data', relative, { path: relative });
      memory.dataSources.push(data); module.dataSourceIds.push(data.id);
    }
    if (!JS.test(relative)) { if (!relative.endsWith('.schema.json')) gap(relative, 'unsupported syntax; only file/module ownership is stated', 'unsupported'); continue; }
    const declarations = publicDeclarations(text, { jsx: /\.[jt]sx$/.test(relative) });
    if (!declarations.closes) { gap(relative, 'unbalanced or unsupported syntax; only file ownership is stated', 'unsupported'); continue; }
    const tokens = declarations.tokens;
    const values = tokens.map((token) => token.value);
    if (tokens.length > 12000) { gap(relative, 'syntax token budget exceeded; only file ownership is stated', 'unsupported'); continue; }

    const exportedRanges = [];
    for (const entry of declarations.declarations) {
      const initializerLimit = ['const', 'let', 'var'].includes(entry.kind)
        ? initializerEnd(tokens, declarations.depths, entry.initializer, entry.endIndex)
        : entry.endIndex;
      const callable = entry.kind === 'function' || entry.kind === 'class'
        || (['const', 'let', 'var'].includes(entry.kind) && callableExpression(tokens, declarations.closes, entry.initializer,
          initializerLimit));
      if (!callable) {
        if (['const', 'let', 'var'].includes(entry.kind)
          && tokens.slice(entry.initializer, initializerLimit).some((token) => token.value === '=>')) {
          gap(relative, 'unsupported exported callable declaration; provide source-bound manual coverage', 'unsupported');
        }
        continue;
      }
      if (memory.methods.length >= 1000) { gap(relative, 'public declaration budget exceeded', 'unsupported'); break; }
      const method = fact('method', entry.exportedAs, { path: relative, symbol: entry.symbol, exportedAs: entry.exportedAs, kind: entry.kind });
      memory.methods.push(method); module.methodIds.push(method.id);
      exportedRanges.push({ methodId: method.id, symbol: entry.symbol, exportedAs: entry.exportedAs, startIndex: entry.startIndex, endIndex: entry.endIndex });
      if (entry.kind === 'class') for (let i = entry.bodyStartIndex + 1; i < entry.endIndex - 1; i += 1) {
        if (declarations.depths[i] !== declarations.depths[entry.bodyStartIndex] + 1 || tokens[i].kind !== 'identifier') continue;
        let prefix = i - 1;
        while (['public', 'private', 'protected', 'static', 'async', 'override', 'abstract', 'get', 'set'].includes(values[prefix])) prefix -= 1;
        const modifiers = values.slice(prefix + 1, i);
        const hidden = values[prefix] === '#' || modifiers.some((value) => ['private', 'protected', 'abstract'].includes(value));
        if (values[i + 1] === ':') {
          const end = classMemberEnd(tokens, declarations.depths, i, entry.endIndex - 1);
          const assignment = values.slice(i + 2, end).findIndex((value, offset) => value === '=' && declarations.depths[i + 2 + offset] === declarations.depths[i]);
          if (!hidden && assignment >= 0 && callableExpression(tokens, declarations.closes, i + 3 + assignment, end)) {
            gap(relative, 'unsupported typed public class callable field; provide source-bound manual coverage', 'unsupported');
          }
          i = values[end] === ';' || end === entry.endIndex - 1 ? end : end - 1;
          continue;
        }
        if (hidden) continue;
        let memberKind = 'method';
        if (values[i + 1] === '(') {
          const close = declarations.closes?.get(i + 1);
          if (close === undefined || implementationBodyAfter(tokens, declarations.closes, close + 1) < 0) { gap(relative, 'unsupported class method syntax', 'unsupported'); continue; }
        } else if (values[i + 1] === '=') {
          let end = i + 2;
          while (end < entry.endIndex - 1 && !(declarations.depths[end] === declarations.depths[i] && values[end] === ';')) end += 1;
          if (!callableExpression(tokens, declarations.closes, i + 2, end)) continue;
          memberKind = 'callable-field';
        } else continue;
        if (memory.methods.length >= 1000) { gap(relative, 'public declaration budget exceeded', 'unsupported'); break; }
        const symbol = `${entry.symbol}.${values[i]}`;
        const scope = modifiers.includes('static') ? 'static' : 'instance';
        if (memberKind === 'method') memberKind = modifiers.find((value) => ['get', 'set'].includes(value)) ?? 'method';
        // Export alias, receiver scope and accessor kind are distinct public
        // identities; source offsets would make formatting change their IDs.
        const identity = `${entry.exportedAs}:${scope}:${memberKind}:${values[i]}`;
        const member = fact('method', identity, { path: relative, symbol, exportedAs: `${entry.exportedAs}.${values[i]}`, kind: 'public-method', scope, memberKind });
        memory.methods.push(member); module.methodIds.push(member.id);
      }
    }
    for (let i = 0; i < tokens.length - 3; i += 1) {
      if (declarations.depths[i] === 0 && values.slice(i, i + 3).join(' ') === 'export default function' && values[i + 3] === '(') {
        gap(relative, 'unsupported anonymous default callable; provide source-bound manual coverage', 'unsupported');
      }
    }
    for (const entry of declarations.defaultExpressions) {
      if (!callableExpression(tokens, declarations.closes, entry.initializer, entry.endIndex)) continue;
      if (memory.methods.length >= 1000) { gap(relative, 'public declaration budget exceeded', 'unsupported'); break; }
      const method = fact('method', 'default', { path: relative, symbol: 'default', exportedAs: 'default', kind: 'callable-expression' });
      memory.methods.push(method); module.methodIds.push(method.id);
      exportedRanges.push({ methodId: method.id, symbol: 'default', exportedAs: 'default', startIndex: entry.startIndex, endIndex: entry.endIndex });
    }
    if (/(?:^|\/)(?:pages|views)\//.test(relative) && (declarations.declarations.length || declarations.defaultExpressions.length)) {
      const page = fact('page', relative, { path: relative, apiIds: [], requestContractIds: [], callSiteIds: [], calledMethodIds: [] });
      memory.pages.push(page); module.pageIds.push(page.id);
    }

    const importRecords = [];
    const reexports = [];
    for (let i = 0; i < tokens.length; i += 1) {
      if (declarations.depths[i] !== 0) continue;
      if (values[i] === 'import') {
        if (tokens[i + 1]?.kind === 'string') {
          importRecords.push({ specifier: tokens[i + 1].value, names: [], bindings: [], sideEffect: true });
          continue;
        }
        let end = i + 1;
        while (end < tokens.length && values[end] !== ';' && !(end > i + 1 && tokens[end].lineBreakBefore && ['export', 'import', 'const'].includes(values[end]))) end += 1;
        if (values[i + 1] === 'type' && values[i + 2] !== 'from') continue;
        const from = tokens.slice(i, end).findIndex((token) => token.value === 'from');
        if (from < 0 || tokens[i + from + 1]?.kind !== 'string') continue;
        const clauseTokens = tokens.slice(i + 1, i + from);
        importRecords.push({
          specifier: tokens[i + from + 1].value,
          names: clauseTokens.map((token) => token.value),
          bindings: parseImportClause(clauseTokens),
          sideEffect: false,
        });
      } else if (values[i] === 'export' && ['{', '*'].includes(values[i + 1])) {
        let end = i + 1;
        while (end < tokens.length && values[end] !== ';' && !(end > i + 1 && tokens[end].lineBreakBefore && ['export', 'import', 'const'].includes(values[end]))) end += 1;
        const from = tokens.slice(i, end).findIndex((token) => token.value === 'from');
        if (from < 0 || tokens[i + from + 1]?.kind !== 'string') continue;
        const specifier = tokens[i + from + 1].value;
        const resolved = resolver({ source: relative, specifier, aliases });
        if (resolved.supported && resolved.target && paths.has(resolved.target)) {
          reexports.push({ target: resolved.target, ...parseExportFromClause(tokens.slice(i + 1, i + from)) });
        } else if (resolved.reason === 'ambiguous-alias') {
          gap(relative, `ambiguous export alias: ${specifier}`, 'ambiguous');
        } else if (resolved.kind !== 'external') {
          gap(relative, `unresolved local export: ${specifier}`, 'unknown');
        }
      }
    }

    const importedBindings = new Map();
    const resolvedImports = [];
    const sideEffectImports = [];
    for (const entry of importRecords) {
      const resolved = resolver({ source: relative, specifier: entry.specifier, aliases });
      if (resolved.kind === 'external') continue;
      if (resolved.reason === 'ambiguous-alias') {
        gap(relative, `ambiguous import alias: ${entry.specifier}`, 'ambiguous');
        continue;
      }
      if (!resolved.supported || !resolved.target || !paths.has(resolved.target)) {
        gap(relative, `unresolved local import: ${entry.specifier}`, 'unknown');
        continue;
      }
      resolvedImports.push(resolved.target);
      if (entry.sideEffect) sideEffectImports.push(resolved.target);
      for (const binding of entry.bindings) {
        importedBindings.set(binding.local, { target: resolved.target, imported: binding.imported });
      }
    }
    imports.set(relative, [...new Set(resolvedImports)]);

    // Collect local function/const spans so intra-file helpers trace to exported callers.
    const localDeclarations = new Map();
    for (let i = 0; i < tokens.length; i += 1) {
      if (declarations.depths[i] !== 0) continue;
      const kind = values[i];
      if (!['function', 'const', 'let', 'var'].includes(kind) || tokens[i + 1]?.kind !== 'identifier') continue;
      const name = tokens[i + 1].value;
      if (kind === 'function') {
        let cursor = afterGenerics(tokens, declarations.closes, i + 2);
        if (cursor < 0 || values[cursor] !== '(' || !declarations.closes.has(cursor)) continue;
        const body = implementationBodyAfter(tokens, declarations.closes, declarations.closes.get(cursor) + 1);
        if (body < 0 || !declarations.closes.has(body)) continue;
        localDeclarations.set(name, { startIndex: i, endIndex: declarations.closes.get(body) + 1 });
      } else {
        const end = initializerEnd(tokens, declarations.depths, i + 2, tokens.length);
        let init = -1;
        for (let k = i + 2; k < end; k += 1) if (declarations.depths[k] === 0 && values[k] === '=') { init = k + 1; break; }
        if (init >= 0 && init < end) {
          localDeclarations.set(name, { startIndex: init, endIndex: end });
        }
      }
    }

    const symbolBodies = new Map();
    const recordBody = (key, start, end) => {
      if (symbolBodies.has(key)) return;
      symbolBodies.set(key, collectSymbolCalls(tokens, declarations.closes, declarations.depths, start, end, importedBindings, localDeclarations, (reason) => gap(relative, reason, 'ambiguous')));
    };
    for (const exp of exportedRanges) recordBody(exp.exportedAs, exp.startIndex, exp.endIndex);
    for (const [name, span] of localDeclarations) recordBody(`local:${name}`, span.startIndex, span.endIndex);
    fileGraphs.set(relative, { exportedRanges, reexports, sideEffectImports, symbolBodies });

    const express = importRecords.some((entry) => entry.specifier === 'express' && entry.names.join(' ') === '{ Router }');
    const routers = new Set();
    if (express) for (let i = 0; i < tokens.length - 5; i += 1) {
      if (declarations.depths[i] === 0 && values[i] === 'const' && tokens[i + 1].kind === 'identifier' && values.slice(i + 2, i + 6).join(' ') === '= Router ( )') routers.add(values[i + 1]);
    }
    const axiosNames = importRecords.filter((entry) => entry.specifier === 'axios' && entry.names.length === 1).map((entry) => entry.names[0]);
    const apiRequestLocals = new Set();
    const apiRequestNamespaces = new Set();
    for (const [localName, binding] of importedBindings) {
      if (binding.imported === 'apiRequest' || (binding.imported === 'default' && localName === 'apiRequest')) apiRequestLocals.add(localName);
      else if (binding.imported === '*') apiRequestNamespaces.add(localName);
    }
    for (const exp of exportedRanges) {
      if (exp.symbol === 'apiRequest' || exp.exportedAs === 'apiRequest') apiRequestLocals.add('apiRequest');
    }
    if (localDeclarations.has('apiRequest')) apiRequestLocals.add('apiRequest');

    const ambiguousFetch = tokens.some((token, i) => token.value === 'fetch' && token.kind === 'identifier'
      && (values[i + 1] !== '(' || ['function', 'const', 'let', 'var', '.', '?.'].includes(values[i - 1])));
    const ambiguousRouter = (name) => tokens.some((token, i) => token.kind === 'identifier' && token.value === name
      && !(values[i + 1] === '.' || (values[i - 1] === 'const' && values.slice(i + 1, i + 5).join(' ') === '= Router ( )')));
    const ambiguousAxios = (name) => tokens.some((token, i) => token.kind === 'identifier' && token.value === name && values[i + 1] !== '.' && values[i - 1] !== 'import');
    const ambiguousApiRequest = (name) => tokens.some((token, i) => {
      if (token.kind !== 'identifier' || token.value !== name) return false;
      if (['.', '?.'].includes(values[i - 1])) return false;
      if (declarations.depths[i] > 0 && LOCAL_SHADOW_KEYWORDS.has(values[i - 1])) return true;
      if (values[i + 1] === '=' && declarations.depths[i] > 0) return true;
      if (declarations.depths[i] > 0 && [',', '('].includes(values[i - 1]) && [',', ')', ':', '?', '='].includes(values[i + 1])) {
        // Detect inner function parameters like `function f(apiRequest: ...)` without confusing call arguments `fn(apiRequest)`.
        let scanBack = i - 1;
        while (scanBack >= 0 && values[scanBack] !== '(') scanBack -= 1;
        if (scanBack > 0 && (values[scanBack - 1] === 'function' || (tokens[scanBack - 1]?.kind === 'identifier' && values[scanBack - 2] === 'function'))) return true;
        const closeP = declarations.closes.get(scanBack);
        if (closeP !== undefined && (values[closeP + 1] === '=>' || values[closeP + 1] === '{' || values[closeP + 1] === ':')) return true;
      }
      return false;
    });

    const consumedTemplates = new Set();
    const enclosingExportAt = (tokenIndex) => {
      const matches = exportedRanges.filter((entry) => tokenIndex >= entry.startIndex && tokenIndex < entry.endIndex);
      if (!matches.length) return null;
      matches.sort((a, b) => (a.endIndex - a.startIndex) - (b.endIndex - b.startIndex));
      return matches[0];
    };

    for (let i = 0; i < tokens.length; i += 1) {
      if (memory.apis.length + memory.callSites.length >= 1000) { gap(relative, 'HTTP fact budget exceeded', 'unsupported'); break; }
      const receiver = values[i];
      const memberCall = values[i + 1] === '.' && METHODS.has(values[i + 2]) && values[i + 3] === '(';
      const isFetch = receiver === 'fetch' && values[i + 1] === '(' && !['.', '?.', 'function'].includes(values[i - 1]);
      const isDirectApiRequest = apiRequestLocals.has(receiver) && !['.', '?.', 'function', 'const', 'let', 'var'].includes(values[i - 1]);
      const isMemberApiRequest = apiRequestNamespaces.has(receiver) && values[i + 1] === '.' && values[i + 2] === 'apiRequest' && !['.', '?.'].includes(values[i - 1]);

      if (isDirectApiRequest || isMemberApiRequest) {
        const calleeEnd = isMemberApiRequest ? i + 3 : i + 1;
        let openParen = calleeEnd;
        if (tokens[openParen]?.value === '<') {
          const next = afterGenerics(tokens, declarations.closes, openParen);
          if (next > openParen) openParen = next;
        }
        if (values[openParen] !== '(' || !declarations.closes.has(openParen)) continue;
        if (ambiguousApiRequest(receiver)) {
          gap(relative, 'shadowed or rebound apiRequest receiver is unresolved', 'ambiguous');
          continue;
        }
        const split = splitCallArguments(tokens, declarations.closes, declarations.depths, openParen);
        if (!split || split.args.length === 0 || split.args.length > 3) {
          gap(relative, 'dynamic or unsupported apiRequest argument list is unresolved', 'unknown');
          continue;
        }
        const [pathArg, , optionsArg] = split.args;
        const parsedPath = parseHttpPathToken(tokens, pathArg.start, pathArg.end);
        if (parsedPath.consumedTemplate) consumedTemplates.add(pathArg.start);
        if (!parsedPath.ok) {
          gap(relative, parsedPath.reason, parsedPath.classification);
          continue;
        }
        let method = 'GET';
        if (optionsArg && !(optionsArg.end === optionsArg.start + 1 && values[optionsArg.start] === 'undefined')) {
          method = literalFetchMethod(declarations, optionsArg.start, optionsArg.end);
          if (method === null) {
            gap(relative, 'dynamic apiRequest options or method are unresolved', 'unknown');
            continue;
          }
        }
        const rawExample = text.slice(tokens[i].start, tokens[split.closeParen].end);
        const exampleTruncated = rawExample.length > 2048;
        const enclosing = enclosingExportAt(i);
        const entry = fact('call', `${i}`, {
          path: relative,
          method,
          apiPath: parsedPath.apiPath,
          rawPath: parsedPath.rawPath,
          pathKind: parsedPath.pathKind,
          queryKeys: parsedPath.queryKeys,
          clientStyle: 'apiRequest',
          enclosingSymbol: enclosing?.exportedAs ?? null,
          enclosingMethodId: enclosing?.methodId ?? null,
          requestContractIds: [],
          apiIds: [],
          pageIds: [],
          ...(exampleTruncated ? { exampleOmitted: true } : { example: rawExample }),
        });
        memory.callSites.push(entry); module.callSiteIds.push(entry.id);
        continue;
      }

      if (!memberCall && !isFetch) continue;
      const route = memberCall && routers.has(receiver);
      const client = isFetch || (memberCall && axiosNames.includes(receiver));
      if (!route && !client) { gap(relative, 'unresolved HTTP receiver; no route or client semantics inferred', 'unknown'); continue; }
      if ((isFetch && ambiguousFetch) || (route && ambiguousRouter(receiver)) || (!isFetch && client && ambiguousAxios(receiver))) { gap(relative, 'shadowed or rebound HTTP receiver is unresolved', 'ambiguous'); continue; }
      const openParen = i + (isFetch ? 1 : 3);
      const split = splitCallArguments(tokens, declarations.closes, declarations.depths, openParen);
      if (!split || split.args.length === 0) { gap(relative, 'dynamic, escaped or oversized HTTP path is unresolved', 'unknown'); continue; }
      const pathArg = split.args[0];
      const parsedPath = parseHttpPathToken(tokens, pathArg.start, pathArg.end);
      if (parsedPath.consumedTemplate) consumedTemplates.add(pathArg.start);
      if (!parsedPath.ok) {
        gap(relative, parsedPath.reason, parsedPath.classification);
        continue;
      }
      let method = isFetch ? 'GET' : values[i + 2].toUpperCase();
      if (isFetch && split.args.length >= 2) {
        const optArg = split.args[1];
        if (!(optArg.end === optArg.start + 1 && values[optArg.start] === 'undefined')) {
          method = literalFetchMethod(declarations, optArg.start, optArg.end);
          if (method === null) { gap(relative, 'dynamic fetch options or method are unresolved', 'unknown'); continue; }
        }
      }
      const rawExample = text.slice(tokens[i].start, tokens[split.closeParen].end);
      const exampleTruncated = rawExample.length > 2048;
      const enclosing = route ? null : enclosingExportAt(i);
      const entry = fact(route ? 'api' : 'call', `${i}`, route
        ? {
            path: parsedPath.apiPath,
            method,
            implementationPath: relative,
            pageIds: [],
            requestContractIds: [],
            callSiteIds: [],
          }
        : {
            path: relative,
            method,
            apiPath: parsedPath.apiPath,
            rawPath: parsedPath.rawPath,
            pathKind: parsedPath.pathKind,
            queryKeys: parsedPath.queryKeys,
            clientStyle: isFetch ? 'fetch' : 'axios',
            enclosingSymbol: enclosing?.exportedAs ?? null,
            enclosingMethodId: enclosing?.methodId ?? null,
            requestContractIds: [],
            apiIds: [],
            pageIds: [],
            ...(exampleTruncated ? { exampleOmitted: true } : { example: rawExample }),
          });
      if (route) { memory.apis.push(entry); module.apiIds.push(entry.id); }
      else { memory.callSites.push(entry); module.callSiteIds.push(entry.id); }
    }

    if (tokens.some((token, idx) => token.kind === 'opaque' || (token.kind === 'template' && !consumedTemplates.has(idx)))) {
      gap(relative, 'opaque or dynamic syntax is not interpreted', 'unsupported');
    }
  }

  // Build frontend requestContracts from callSites without ever fabricating backend apis.
  const contractsBySignature = new Map();
  for (const call of memory.callSites) {
    const signature = `${call.method} ${normalizeRouteSignature(call.apiPath)}`;
    let contract = contractsBySignature.get(signature);
    if (!contract) {
      contract = {
        id: id('contract', signature),
        kind: 'frontend-request-contract',
        moduleId: call.moduleId,
        method: call.method,
        path: call.apiPath,
        pathKind: call.pathKind ?? 'static',
        queryKeys: [],
        rawPaths: [],
        backendStatus: 'unverified-external-or-absent',
        apiIds: [],
        callSiteIds: [],
        pageIds: [],
        methodIds: [],
        moduleIds: [],
        verifiedFrom: [],
        status: 'stated',
      };
      contractsBySignature.set(signature, contract);
      memory.requestContracts.push(contract);
    }
    if (call.pathKind === 'template') contract.pathKind = 'template';
    else if (call.pathKind === 'static-with-query' && contract.pathKind === 'static') contract.pathKind = 'static-with-query';
    for (const key of call.queryKeys ?? []) if (!contract.queryKeys.includes(key)) contract.queryKeys.push(key);
    const raw = call.rawPath ?? call.apiPath;
    if (!contract.rawPaths.includes(raw)) contract.rawPaths.push(raw);
    if (!contract.verifiedFrom.includes(call.path)) contract.verifiedFrom.push(call.path);
    if (call.enclosingMethodId && !contract.methodIds.includes(call.enclosingMethodId)) contract.methodIds.push(call.enclosingMethodId);
    contract.callSiteIds.push(call.id);
    call.requestContractIds.push(contract.id);
  }
  for (const contract of memory.requestContracts) {
    contract.queryKeys.sort();
    contract.rawPaths.sort();
    contract.verifiedFrom.sort();
  }

  for (const call of memory.callSites) {
    const matches = memory.apis.filter((api) => api.method === call.method && routePathsMatch(api.path, call.apiPath));
    const contract = memory.requestContracts.find((entry) => entry.id === call.requestContractIds[0]);
    if (matches.length !== 1) {
      if (matches.length > 1) {
        if (contract) contract.backendStatus = 'ambiguous';
        gap(call.path, 'ambiguous method/path endpoint pairing', 'ambiguous');
      } else if (memory.apis.length > 0 || call.clientStyle !== 'apiRequest') {
        gap(call.path, `unresolved API ${call.method} ${call.apiPath}`, 'unknown');
      }
      continue;
    }
    const api = matches[0];
    call.apiIds.push(api.id);
    api.callSiteIds.push(call.id);
    if (contract) {
      contract.backendStatus = 'linked';
      if (!contract.apiIds.includes(api.id)) contract.apiIds.push(api.id);
      if (!api.requestContractIds.includes(contract.id)) api.requestContractIds.push(contract.id);
    }
  }

  const resolveReexportTarget = (filePath, symbolName, seen = new Set()) => {
    const key = `${filePath}:${symbolName}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const graph = fileGraphs.get(filePath);
    if (!graph) return [{ file: filePath, symbol: symbolName }];
    const hasOwnExport = graph.exportedRanges.some((exp) => exp.exportedAs === symbolName)
      || (symbolName === '*' && graph.exportedRanges.length > 0);
    if (hasOwnExport) return [{ file: filePath, symbol: symbolName }];
    const results = [];
    for (const reexp of graph.reexports) {
      if (reexp.star) {
        results.push(...resolveReexportTarget(reexp.target, symbolName, seen));
      } else {
        for (const item of reexp.named) {
          if (item.exported === symbolName || symbolName === '*') {
            results.push(...resolveReexportTarget(reexp.target, item.local, seen));
          }
        }
      }
    }
    return results.length ? results : [{ file: filePath, symbol: symbolName }];
  };

  const reachableSymbolCalls = (pagePath) => {
    const queue = [];
    const visitedBodies = new Set();
    const reachedSymbols = new Set();
    const reachedSideEffects = new Set();
    const graph = fileGraphs.get(pagePath);
    if (!graph) return { reachedSymbols, reachedSideEffects };
    for (const exp of graph.exportedRanges) queue.push({ file: pagePath, bodyKey: exp.exportedAs });
    for (const side of graph.sideEffectImports) reachedSideEffects.add(side);
    while (queue.length) {
      const next = queue.shift();
      const visitKey = `${next.file}:${next.bodyKey}`;
      if (visitedBodies.has(visitKey)) continue;
      visitedBodies.add(visitKey);
      const fileGraph = fileGraphs.get(next.file);
      if (!fileGraph) continue;
      if (!next.bodyKey.startsWith('local:')) reachedSymbols.add(`${next.file}:${next.bodyKey}`);
      const body = fileGraph.symbolBodies.get(next.bodyKey);
      if (!body) continue;
      for (const localName of body.localRefs) queue.push({ file: next.file, bodyKey: `local:${localName}` });
      for (const call of body.calls) {
        for (const target of resolveReexportTarget(call.target, call.symbol)) {
          if (target.symbol === '*') {
            const targetGraph = fileGraphs.get(target.file);
            for (const exp of targetGraph?.exportedRanges ?? []) queue.push({ file: target.file, bodyKey: exp.exportedAs });
          } else {
            queue.push({ file: target.file, bodyKey: target.symbol });
          }
        }
      }
    }
    return { reachedSymbols, reachedSideEffects };
  };

  for (const page of memory.pages) {
    const { reachedSymbols, reachedSideEffects } = reachableSymbolCalls(page.path);
    for (const method of memory.methods) {
      if (reachedSymbols.has(`${method.path}:${method.exportedAs}`) && !page.calledMethodIds.includes(method.id)) {
        page.calledMethodIds.push(method.id);
      }
    }
    for (const call of memory.callSites) {
      const matchesSymbol = call.enclosingSymbol
        ? reachedSymbols.has(`${call.path}:${call.enclosingSymbol}`)
        : (call.path === page.path || reachedSideEffects.has(call.path) || [...reachedSymbols].some((item) => item.startsWith(`${call.path}:`)));
      if (!matchesSymbol) continue;
      if (!call.pageIds.includes(page.id)) call.pageIds.push(page.id);
      if (!page.callSiteIds.includes(call.id)) page.callSiteIds.push(call.id);
      for (const contractId of call.requestContractIds) {
        if (!page.requestContractIds.includes(contractId)) page.requestContractIds.push(contractId);
        const contract = memory.requestContracts.find((entry) => entry.id === contractId);
        if (contract && !contract.pageIds.includes(page.id)) contract.pageIds.push(page.id);
      }
      for (const apiId of call.apiIds) {
        if (!page.apiIds.includes(apiId)) page.apiIds.push(apiId);
        const api = memory.apis.find((entry) => entry.id === apiId);
        if (api && !api.pageIds.includes(page.id)) api.pageIds.push(page.id);
      }
    }
  }

  memory.modules = [...modules.values()];
  for (const api of memory.apis) {
    api.moduleIds = [...new Set([api.moduleId,
      ...memory.pages.filter((page) => api.pageIds.includes(page.id)).map((page) => page.moduleId),
      ...memory.callSites.filter((call) => api.callSiteIds.includes(call.id)).map((call) => call.moduleId),
    ])].sort();
    for (const moduleId of api.moduleIds) {
      const module = memory.modules.find((entry) => entry.id === moduleId);
      if (module && !module.apiIds.includes(api.id)) module.apiIds.push(api.id);
    }
  }
  for (const contract of memory.requestContracts) {
    contract.moduleIds = [...new Set([
      contract.moduleId,
      ...memory.pages.filter((page) => contract.pageIds.includes(page.id)).map((page) => page.moduleId),
      ...memory.callSites.filter((call) => contract.callSiteIds.includes(call.id)).map((call) => call.moduleId),
      ...memory.apis.filter((api) => contract.apiIds.includes(api.id)).map((api) => api.moduleId),
    ])].sort();
    for (const moduleId of contract.moduleIds) {
      const module = memory.modules.find((entry) => entry.id === moduleId);
      if (module && !module.requestContractIds.includes(contract.id)) module.requestContractIds.push(contract.id);
    }
  }
  return memory;
}

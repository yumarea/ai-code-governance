const LINE_TERMINATOR = /[\r\n\u2028\u2029]/;
const CONTROL_KEYWORDS = new Set(['if', 'while', 'for', 'with', 'catch', 'switch']);
const EXPRESSION_KEYWORDS = new Set(['return', 'throw', 'case', 'delete', 'typeof', 'void', 'new', 'in', 'of', 'yield', 'await', 'else', 'do', 'instanceof']);
const EXPRESSION_PUNCTUATION = new Set(['(', '[', '{', '=', ':', ',', ';', '!', '?', '&&', '||', '??', '=>', '+', '-', '*', '%', '&', '|', '^', '~', '<', '>', '==', '!=', '===', '!==', '<=', '>=', '+=', '-=', '*=', '/=', '%=']);
const JSX_TAG_START = /<([\p{ID_Start}$_][\p{ID_Continue}$.:-]*)/uy;
const JSX_ATTR_NAME = /[\p{ID_Start}$_][\p{ID_Continue}$:-]*/uy;
const IDENTIFIER_PATTERN = /[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*/uy;

function matchAt(regex, content, index) {
  regex.lastIndex = index;
  return regex.exec(content);
}

function isRegexStart(tokens) {
  const previous = tokens.at(-1);
  if (!previous) return true;
  if (previous.controlEnd) return true;
  if (previous.kind === 'identifier') return EXPRESSION_KEYWORDS.has(previous.value);
  return previous.kind === 'punctuation' && EXPRESSION_PUNCTUATION.has(previous.value);
}

function isDivisionStart(tokens) {
  const previous = tokens.at(-1);
  if (!previous || previous.controlEnd) return false;
  if (['number', 'string', 'template'].includes(previous.kind)) return true;
  if (previous.kind === 'identifier') return !EXPRESSION_KEYWORDS.has(previous.value);
  return previous.kind === 'punctuation' && [']', ')', '++', '--'].includes(previous.value);
}

function isJsxStart(content, index, tokens) {
  if (!isRegexStart(tokens)) return false;
  if (content[index + 1] === '>') return true;
  const match = matchAt(JSX_TAG_START, content, index);
  if (!match) return false;
  const rest = content.slice(index + match[0].length);
  if (/^\s*,/.test(rest) || /^\s+extends\b/.test(rest) || /^\s*>\s*\(/.test(rest)) return false;
  if (/^(?:\[\s*\]|\s*=[^>]|\s*[|&?:])/.test(rest)) return false;
  return /^(?:\s|\/?>|<)/.test(rest);
}

function skipBalancedGenerics(content, index) {
  if (content[index] !== '<') return index;
  let depth = 0;
  let cursor = index;
  while (cursor < content.length) {
    const ch = content[cursor];
    if (ch === "'" || ch === '"') cursor = quotedEnd(content, cursor, ch);
    else if (ch === '<') { depth += 1; cursor += 1; }
    else if (ch === '>') {
      depth -= 1;
      cursor += 1;
      if (depth <= 0) return cursor;
    } else cursor += 1;
  }
  return cursor;
}

function quotedEnd(content, start, quote) {
  let cursor = start + 1;
  while (cursor < content.length) {
    if (content[cursor] === '\\') cursor += 2;
    else if (content[cursor++] === quote) return cursor;
  }
  return content.length;
}

function templateEnd(content, start) {
  let cursor = start + 1;
  while (cursor < content.length) {
    if (content[cursor] === '\\') cursor += 2;
    else if (content[cursor] === '`') return cursor + 1;
    else if (content[cursor] === '$' && content[cursor + 1] === '{') {
      cursor += 2;
      let depth = 1;
      let prev = null;
      const controlStack = [];
      while (cursor < content.length && depth > 0) {
        const character = content[cursor];
        if (/\s/.test(character)) { cursor += 1; continue; }
        if (character === '/' && content[cursor + 1] === '/') {
          cursor += 2;
          while (cursor < content.length && !LINE_TERMINATOR.test(content[cursor])) cursor += 1;
          continue;
        }
        if (character === '/' && content[cursor + 1] === '*') {
          const commentEnd = content.indexOf('*/', cursor + 2);
          cursor = commentEnd === -1 ? content.length : commentEnd + 2;
          continue;
        }
        if (character === '"' || character === "'") {
          cursor = quotedEnd(content, cursor, character);
          prev = { kind: 'string', value: '' };
          continue;
        }
        if (character === '`') {
          cursor = templateEnd(content, cursor);
          prev = { kind: 'template', value: '' };
          continue;
        }
        if (character === '/') {
          if (content[cursor + 1] !== '=' && isDivisionStart(prev ? [prev] : [])) {
            cursor += 1;
            prev = { kind: 'punctuation', value: '/' };
            continue;
          }
          if (isRegexStart(prev ? [prev] : [])) {
            cursor += 1;
            let characterClass = false;
            let closed = false;
            while (cursor < content.length) {
              if (content[cursor] === '\\') {
                if (LINE_TERMINATOR.test(content[cursor + 1] ?? '')) break;
                cursor += 2;
                continue;
              }
              if (content[cursor] === '[') characterClass = true;
              else if (content[cursor] === ']') characterClass = false;
              else if (content[cursor] === '/' && !characterClass) {
                cursor += 1;
                while (/[a-z]/i.test(content[cursor] ?? '')) cursor += 1;
                closed = true;
                break;
              } else if (LINE_TERMINATOR.test(content[cursor])) break;
              cursor += 1;
            }
            if (!closed) return content.length;
            prev = { kind: 'regex', value: '' };
            continue;
          }
          if (content.startsWith('/=', cursor)) {
            cursor += 2;
            prev = { kind: 'punctuation', value: '/=' };
            continue;
          }
          // Ambiguous slash grammar inside interpolation is outside this lexer.
          // Keep remaining bytes opaque rather than inventing declarations.
          return content.length;
        }
        const idMatch = matchAt(IDENTIFIER_PATTERN, content, cursor);
        if (idMatch) {
          cursor += idMatch[0].length;
          prev = { kind: 'identifier', value: idMatch[0] };
          continue;
        }
        if (/[0-9]/.test(character)) {
          cursor += 1;
          while (/[0-9A-Za-z_.]/.test(content[cursor] ?? '')) cursor += 1;
          prev = { kind: 'number', value: '' };
          continue;
        }
        const operator = OPERATORS.find((value) => content.startsWith(value, cursor)) ?? character;
        cursor += operator.length;
        if (operator === '(') {
          controlStack.push(prev?.kind === 'identifier' && CONTROL_KEYWORDS.has(prev.value));
          prev = { kind: 'punctuation', value: '(' };
        } else if (operator === ')') {
          prev = { kind: 'punctuation', value: ')', controlEnd: Boolean(controlStack.pop()) };
        } else {
          if (operator === '{') depth += 1;
          if (operator === '}') depth -= 1;
          prev = { kind: 'punctuation', value: operator };
        }
      }
    } else cursor += 1;
  }
  return content.length;
}

const OPERATORS = ['>>>=', '===', '!==', '**=', '&&=', '||=', '??=', '>>>', '<<=', '>>=', '=>', '&&', '||', '?.', '??', '++', '--', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '**', '<<', '>>', '&=', '|=', '^=', '...'];

export function sourceTokens(content, { jsx = false } = {}) {
  const tokens = [];
  const controlStack = [];
  const modeStack = [{ kind: 'js' }];
  let braceDepth = 0;
  let index = 0;
  const push = (kind, value, start, extra = null) => {
    const token = {
      kind, value, raw: content.slice(start, index), start, end: index,
      lineBreakBefore: LINE_TERMINATOR.test(content.slice(tokens.at(-1)?.end ?? 0, start)),
      ...(extra ?? {}),
    };
    tokens.push(token);
    return token;
  };
  while (index < content.length) {
    const mode = modeStack.at(-1);
    if (jsx && mode.kind === 'jsx-tag') {
      if (/\s/.test(content[index])) { index += 1; continue; }
      const start = index;
      if (content.startsWith('/>', index)) {
        index += 2;
        push('jsx', '/>', start);
        modeStack.pop();
        continue;
      }
      if (content[index] === '>') {
        index += 1;
        push('jsx', '>', start);
        modeStack[modeStack.length - 1] = { kind: 'jsx-children' };
        continue;
      }
      if (content[index] === '{') {
        index += 1;
        modeStack.push({ kind: 'jsx-expr', braceDepth });
        braceDepth += 1;
        push('punctuation', '{', start);
        continue;
      }
      if (content[index] === '<') {
        index = skipBalancedGenerics(content, index);
        continue;
      }
      if (content[index] === "'" || content[index] === '"') {
        index = quotedEnd(content, start, content[index]);
        push('jsx', 'attr-string', start);
        continue;
      }
      if (content[index] === '=') { index += 1; continue; }
      const attrMatch = matchAt(JSX_ATTR_NAME, content, index);
      if (attrMatch) {
        index += attrMatch[0].length;
        continue;
      }
      index += 1;
      continue;
    }
    if (jsx && mode.kind === 'jsx-children') {
      const start = index;
      if (content.startsWith('</', index)) {
        const closeEnd = content.indexOf('>', index + 2);
        index = closeEnd === -1 ? content.length : closeEnd + 1;
        push('jsx', '</>', start);
        modeStack.pop();
        continue;
      }
      if (content[index] === '{') {
        index += 1;
        modeStack.push({ kind: 'jsx-expr', braceDepth });
        braceDepth += 1;
        push('punctuation', '{', start);
        continue;
      }
      if (content[index] === '<') {
        if (content[index + 1] === '>') {
          index += 2;
          push('jsx', '<>', start);
          modeStack.push({ kind: 'jsx-children' });
          continue;
        }
        const tagMatch = matchAt(JSX_TAG_START, content, index);
        if (tagMatch) {
          index += tagMatch[0].length;
          push('jsx', tagMatch[1], start);
          modeStack.push({ kind: 'jsx-tag' });
          continue;
        }
        // Unsupported `<` inside JSX text (e.g. `<!-- ... -->`, `<1`, malformed `<`):
        // advance past `<` so text scanning always makes forward progress.
        index += 1;
      }
      while (index < content.length && content[index] !== '<' && content[index] !== '{') index += 1;
      if (index <= start) index = start + 1;
      if (content.slice(start, index).trim()) push('jsx', 'text', start);
      continue;
    }
    const current = content[index];
    const next = content[index + 1];
    if (/\s/.test(current)) { index += 1; continue; }
    if (current === '/' && next === '/') {
      index += 2;
      while (index < content.length && !LINE_TERMINATOR.test(content[index])) index += 1;
      continue;
    }
    if (current === '/' && next === '*') {
      const end = content.indexOf('*/', index + 2);
      index = end === -1 ? content.length : end + 2;
      continue;
    }
    const start = index;
    if (current === '/' && isRegexStart(tokens)) {
      index += 1;
      let characterClass = false;
      while (index < content.length) {
        if (content[index] === '\\') { index += 2; continue; }
        if (content[index] === '[') characterClass = true;
        if (content[index] === ']') characterClass = false;
        if (content[index] === '/' && !characterClass) {
          index += 1;
          while (/[a-z]/i.test(content[index] ?? '')) index += 1;
          break;
        }
        if (LINE_TERMINATOR.test(content[index])) break;
        index += 1;
      }
      push('regex', content.slice(start, index), start);
      continue;
    }
    if (current === '/' && next !== '=' && isDivisionStart(tokens)) {
      index += 1;
      push('punctuation', '/', start);
      continue;
    }
    if (current === '/') {
      // Slash after a closing expression may be division or a regex statement.
      // Preserve opaque bytes when this bounded lexer cannot prove the grammar.
      index = content.length;
      push('opaque', content.slice(start), start);
      continue;
    }
    if (jsx && current === '<' && isJsxStart(content, index, tokens)) {
      if (next === '>') {
        index += 2;
        push('jsx', '<>', start);
        modeStack.push({ kind: 'jsx-children' });
        continue;
      }
      const match = matchAt(JSX_TAG_START, content, index);
      index += match[0].length;
      push('jsx', match[1], start);
      modeStack.push({ kind: 'jsx-tag' });
      continue;
    }
    if (current === "'" || current === '"') {
      index = quotedEnd(content, start, current);
      const raw = content.slice(start + 1, index - 1);
      push('string', raw.replace(/\\(.)/gs, '$1'), start);
      continue;
    }
    if (current === '`') {
      index = templateEnd(content, start);
      push('template', content.slice(start, index), start);
      continue;
    }
    const idMatch = matchAt(IDENTIFIER_PATTERN, content, index);
    if (idMatch) {
      index += idMatch[0].length;
      push('identifier', idMatch[0], start);
      continue;
    }
    if (/[0-9]/.test(current)) {
      index += 1;
      while (/[0-9A-Za-z_.]/.test(content[index] ?? '')) index += 1;
      push('number', content.slice(start, index), start);
      continue;
    }
    const operator = OPERATORS.find((value) => content.startsWith(value, index)) ?? current;
    index += operator.length;
    if (operator === '(') {
      const last = tokens.at(-1);
      controlStack.push(last?.kind === 'identifier' && CONTROL_KEYWORDS.has(last.value));
      push('punctuation', operator, start);
    } else if (operator === ')') {
      push('punctuation', operator, start, controlStack.pop() ? { controlEnd: true } : null);
    } else if (operator === '{') {
      braceDepth += 1;
      push('punctuation', operator, start);
    } else if (operator === '}') {
      braceDepth -= 1;
      push('punctuation', operator, start);
      if (mode.kind === 'jsx-expr' && braceDepth === mode.braceDepth) modeStack.pop();
    } else {
      push('punctuation', operator, start);
    }
  }
  return tokens;
}

export function capabilitySourceChanged(before, after, options = {}) {
  const comparable = (source) => {
    let depth = 0;
    let declarationStatement = false;
    const values = [];
    let previous = null;
    const tokens = sourceTokens(source, options);
    const declarations = new Set(['export', 'import', 'const', 'let', 'var', 'class', 'function']);
    for (const [index, token] of tokens.entries()) {
      if (depth === 0 && token.kind === 'identifier' && declarations.has(token.value)) declarationStatement = true;
      // Normalize a declaration terminator only at EOF or before another explicit
      // declaration. Empty control bodies and expression continuations retain it.
      if (token.value === ';' && token.kind === 'punctuation' && depth === 0) {
        const next = tokens[index + 1];
        const optional = declarationStatement && (!next || (next.kind === 'identifier' && declarations.has(next.value)));
        declarationStatement = false;
        if (optional) continue;
      }
      const restricted = previous?.kind === 'identifier' && ['return', 'throw', 'yield', 'break', 'continue', 'async'].includes(previous.value);
      const postfix = ['++', '--'].includes(token.value) || ['++', '--'].includes(previous?.value);
      values.push({
        kind: token.kind,
        raw: token.kind === 'string' ? token.raw.slice(1, -1) : token.raw,
        ...(restricted || postfix || token.value === '=>' ? { lineBreakBefore: token.lineBreakBefore } : {}),
      });
      if (token.kind === 'punctuation' && ['(', '[', '{'].includes(token.value)) depth += 1;
      if (token.kind === 'punctuation' && [')', ']', '}'].includes(token.value)) depth -= 1;
      previous = token;
    }
    return values;
  };
  return JSON.stringify(comparable(before)) !== JSON.stringify(comparable(after));
}

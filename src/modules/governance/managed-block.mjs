import {
  GENERATED_MARKER,
  GITIGNORE_LOCAL_GOVERNANCE_END,
  GITIGNORE_LOCAL_GOVERNANCE_START,
  GITIGNORE_MANAGED_END,
  GITIGNORE_MANAGED_START,
  MANAGED_END,
  MANAGED_START,
} from '../../constants.mjs';

function renderBlock(body, startMarker, endMarker) {
  return `${startMarker}\n${body.trim()}\n${endMarker}`;
}

function extractBlock(content, startMarker, endMarker) {
  const start = content.indexOf(startMarker);
  const end = content.indexOf(endMarker);
  if (start === -1 && end === -1) return null;
  if (start === -1 || end === -1 || end < start) throw new Error('Managed block markers are incomplete or out of order.');
  if (start !== content.lastIndexOf(startMarker) || end !== content.lastIndexOf(endMarker)) {
    throw new Error('Managed block markers must appear exactly once.');
  }
  const endIndex = end + endMarker.length;
  return content.slice(start, endIndex);
}

function mergeBlock(current, body, startMarker, endMarker) {
  const newline = current.includes('\r\n') ? '\r\n' : '\n';
  const block = renderBlock(body, startMarker, endMarker).replaceAll('\n', newline);
  const existing = extractBlock(current, startMarker, endMarker);
  if (!existing) {
    if (current.length === 0) return `${block}${newline}`;
    const separator = current.endsWith(newline)
      ? current.endsWith(`${newline}${newline}`) ? '' : newline
      : `${newline}${newline}`;
    return `${current}${separator}${block}${newline}`;
  }
  return `${current.slice(0, current.indexOf(existing))}${block}${current.slice(current.indexOf(existing) + existing.length)}`;
}

function removeBlock(current, startMarker, endMarker) {
  const existing = extractBlock(current, startMarker, endMarker);
  if (!existing) return current;
  return `${current.slice(0, current.indexOf(existing))}${current.slice(current.indexOf(existing) + existing.length)}`;
}

export function renderManagedBlock(body) {
  return renderBlock(body, MANAGED_START, MANAGED_END);
}

export function extractManagedBlock(content) {
  return extractBlock(content, MANAGED_START, MANAGED_END);
}

export function mergeManagedBlock(current, body) {
  return mergeBlock(current, body, MANAGED_START, MANAGED_END);
}

export function removeManagedBlock(current) {
  return removeBlock(current, MANAGED_START, MANAGED_END);
}

function splitGitignorePayload(body) {
  const localIndex = body.indexOf(GITIGNORE_LOCAL_GOVERNANCE_START);
  if (localIndex === -1) {
    return { outputBody: body, localGovBody: null };
  }
  const outputBody = body.slice(0, localIndex).trim();
  const localBlock = extractBlock(body.slice(localIndex), GITIGNORE_LOCAL_GOVERNANCE_START, GITIGNORE_LOCAL_GOVERNANCE_END);
  if (!localBlock) throw new Error('Local-governance gitignore block markers are incomplete or out of order.');
  const inner = localBlock
    .slice(GITIGNORE_LOCAL_GOVERNANCE_START.length, localBlock.length - GITIGNORE_LOCAL_GOVERNANCE_END.length)
    .trim();
  return {
    outputBody,
    localGovBody: inner || null,
  };
}

function removeBlockClean(current, startMarker, endMarker) {
  const existing = extractBlock(current, startMarker, endMarker);
  if (!existing) return current;
  const newline = current.includes('\r\n') ? '\r\n' : '\n';
  const index = current.indexOf(existing);
  let before = current.slice(0, index);
  let after = current.slice(index + existing.length);
  if (before.endsWith(`${newline}${newline}`) && (after.startsWith(newline) || after.length === 0)) {
    before = before.slice(0, before.length - newline.length);
  }
  if (before.length === 0 && after.startsWith(newline)) {
    after = after.slice(newline.length);
  } else if (before.endsWith(newline) && after.startsWith(newline)) {
    after = after.slice(newline.length);
  }
  return `${before}${after}`;
}

export function renderGitignoreBlock(body) {
  const { outputBody, localGovBody } = splitGitignorePayload(body);
  const outputBlock = renderBlock(outputBody, GITIGNORE_MANAGED_START, GITIGNORE_MANAGED_END);
  if (!localGovBody) return outputBlock;
  const localBlock = renderBlock(localGovBody, GITIGNORE_LOCAL_GOVERNANCE_START, GITIGNORE_LOCAL_GOVERNANCE_END);
  return `${outputBlock}\n\n${localBlock}`;
}

export function extractGitignoreBlock(content) {
  const outputBlock = extractBlock(content, GITIGNORE_MANAGED_START, GITIGNORE_MANAGED_END);
  const localBlock = extractBlock(content, GITIGNORE_LOCAL_GOVERNANCE_START, GITIGNORE_LOCAL_GOVERNANCE_END);
  if (!outputBlock && !localBlock) return null;
  if (outputBlock && localBlock) return `${outputBlock}\n\n${localBlock}`;
  return outputBlock ?? localBlock;
}

export function mergeGitignoreBlock(current, body) {
  const { outputBody, localGovBody } = splitGitignorePayload(body);
  let next = mergeBlock(current, outputBody, GITIGNORE_MANAGED_START, GITIGNORE_MANAGED_END);
  if (localGovBody) {
    next = mergeBlock(next, localGovBody, GITIGNORE_LOCAL_GOVERNANCE_START, GITIGNORE_LOCAL_GOVERNANCE_END);
  } else {
    next = removeBlockClean(next, GITIGNORE_LOCAL_GOVERNANCE_START, GITIGNORE_LOCAL_GOVERNANCE_END);
  }
  return next;
}

export function removeGitignoreBlock(current) {
  let next = removeBlockClean(current, GITIGNORE_LOCAL_GOVERNANCE_START, GITIGNORE_LOCAL_GOVERNANCE_END);
  next = removeBlock(next, GITIGNORE_MANAGED_START, GITIGNORE_MANAGED_END);
  return next;
}

export function generatedHeader(comment = '<!--') {
  return comment === '<!--' ? `<!-- ${GENERATED_MARKER} -->` : `${comment} ${GENERATED_MARKER}`;
}

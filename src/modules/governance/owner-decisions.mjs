import fs from 'node:fs';
import path from 'node:path';
import { assertNoLinkAncestor, createExclusiveFile, readBoundedRepositoryFile, writeAtomicFile } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { canonicalValueDigest, stableJson } from '../../shared/index.mjs';

const SCOPE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const RECORD_LIMIT = 512 * 1024;

function decisionPaths(scope) {
  if (typeof scope !== 'string' || !SCOPE.test(scope)) {
    throw usageError('Owner decision scope must use 1–64 uppercase letters, digits, underscores or dashes.');
  }
  return {
    proposal: `docs/changes/${scope}/owner-decisions.json`,
    selection: `.ai-governance/state/owner-decisions/${scope}.json`,
  };
}

function readOptionalRecord(root, relative) {
  let bytes;
  try {
    ({ bytes } = readBoundedRepositoryFile(root, relative, RECORD_LIMIT));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let record;
  try {
    record = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw usageError(`Invalid JSON in ${relative}.`);
  }
  if (record?.schemaVersion !== 1) throw usageError(`Expected schemaVersion 1 in ${relative}.`);
  return record;
}

function validString(value) {
  return typeof value === 'string' && value.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(value);
}

function validId(value) {
  return typeof value === 'string' && ID.test(value);
}

function validDigest(value) {
  return typeof value === 'string' && DIGEST.test(value);
}

function readProposals(decisions, source) {
  if (!Array.isArray(decisions)) throw usageError(`Expected a decisions array in ${source}.`);
  const proposals = new Map();
  for (const entry of decisions) {
    if (!validId(entry?.id) || proposals.has(entry.id) || !validString(entry.question)
      || !Array.isArray(entry.options) || entry.options.length < 2) {
      throw usageError(`Each decision in ${source} needs a unique ID, a question and at least two options.`);
    }
    const { id, question, options, recommendation } = entry;
    const optionIds = new Set();
    const optionLabels = new Set();
    const normalizedOptions = options.map((option) => {
      if (!validId(option?.id) || optionIds.has(option.id)
        || !validString(option.label) || optionLabels.has(option.label.trim().toLowerCase()) || !validString(option.tradeoff)) {
        throw usageError(`Each option for "${id}" in ${source} needs a unique ID and label, and a trade-off.`);
      }
      optionIds.add(option.id);
      const label = option.label.trim();
      optionLabels.add(label.toLowerCase());
      return { id: option.id, label, tradeoff: option.tradeoff.trim() };
    });
    if (recommendation != null && !optionIds.has(recommendation)) {
      throw usageError(`The recommendation for "${id}" in ${source} must name one of its options.`);
    }
    proposals.set(id, { id, question: question.trim(), options: normalizedOptions, ...(recommendation == null ? {} : { recommendation }) });
  }
  return proposals;
}

function activeProposals(root, relative, proposed) {
  const active = readProposals(proposed, 'the task route');
  const local = readOptionalRecord(root, relative);
  if (local) {
    for (const [id, decision] of readProposals(local.decisions, relative)) active.set(id, decision);
  }
  return active;
}

function readSelections(root, relative, scope) {
  const record = readOptionalRecord(root, relative);
  if (!record) return new Map();
  if (record.scope !== scope || !Array.isArray(record.selections)) throw usageError(`Invalid owner decision record in ${relative}.`);
  const selections = new Map();
  for (const selection of record.selections) {
    if (!validId(selection?.id) || selections.has(selection.id) || !validId(selection.choice) || !validDigest(selection.digest)
      || selection.authority !== 'operator-declared') {
      throw usageError(`Invalid owner decision selection in ${relative}.`);
    }
    selections.set(selection.id, selection);
  }
  return selections;
}

function assessment(scope, relative, proposals, selections) {
  const decisions = [...proposals.values()].map((decision) => {
    const { id, question, options } = decision;
    // Recommendation metadata can change without changing what the owner reviewed.
    const digest = canonicalValueDigest({ scope, id, question, options });
    const selection = selections.get(id);
    const matches = selection?.digest === digest && options.some((option) => option.id === selection.choice);
    return {
      ...decision,
      digest,
      status: matches ? 'selected' : selection ? 'selection-stale' : 'awaiting-selection',
      selection: matches ? selection : null,
    };
  });
  const pending = decisions.filter((decision) => decision.status !== 'selected');
  return {
    path: relative,
    status: pending.length ? 'awaiting-selection' : decisions.length ? 'selected' : 'not-needed',
    decisions,
    pending,
  };
}

export function assessOwnerDecisions(root, { scope, proposed = [] }) {
  const { proposal, selection } = decisionPaths(scope);
  const active = activeProposals(root, proposal, proposed);
  const recorded = active.size ? readSelections(root, selection, scope) : new Map();
  return assessment(scope, proposal, active, recorded);
}

export function recordOwnerDecision(root, { scope, proposed = [], id, choice, approve }) {
  const { proposal, selection } = decisionPaths(scope);
  if (!validId(id) || !validId(choice) || !validDigest(approve)) {
    throw usageError('Provide the decision ID, an option ID and the reviewed decision digest after the owner chooses.');
  }
  assertNoLinkAncestor(root, selection);
  const target = path.join(root, selection);
  const lock = `${target}.lock`;
  if (!createExclusiveFile(lock, `${process.pid}\n`, 0o600)) {
    throw usageError('Owner decision selection is locked by another command. Retry after it completes.');
  }
  try {
    const active = activeProposals(root, proposal, proposed);
    const recorded = readSelections(root, selection, scope);
    const review = assessment(scope, proposal, active, recorded);
    const decision = review.decisions.find((entry) => entry.id === id);
    if (!decision || decision.digest !== approve) {
      throw usageError('The owner decision is missing or changed. Review the current options before recording a choice.');
    }
    if (!decision.options.some((option) => option.id === choice)) {
      throw usageError(`Option "${choice}" is unavailable for owner decision "${id}".`);
    }
    if (decision.selection?.choice === choice) return review;
    recorded.set(id, { id, choice, digest: approve, authority: 'operator-declared' });
    const content = stableJson({ schemaVersion: 1, scope, selections: [...recorded.values()] });
    if (Buffer.byteLength(content) > RECORD_LIMIT) throw usageError('The owner decision selection record exceeds its file budget.');
    writeAtomicFile(target, content, null, { requireAtomic: true });
    return assessment(scope, proposal, active, recorded);
  } finally {
    fs.unlinkSync(lock);
  }
}

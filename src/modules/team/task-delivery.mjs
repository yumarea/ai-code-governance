import { readBoundedRepositoryFile } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { canonicalValueDigest, sha256 } from '../../shared/index.mjs';

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const ACTOR_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const REVIEW_ROLE = 'delivery-reviewer';

function fields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw usageError(`${label} has invalid fields.`);
  }
}

function boundedText(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value, 'utf8') > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw usageError(`${label} must be nonempty text of at most ${limit} bytes.`);
  }
  return value.trim();
}

function boundedList(value, min, max, label) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw usageError(`${label} must contain ${min} to ${max} entries.`);
  }
  return value;
}

function identifier(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) throw usageError(`${label} is invalid.`);
  return value;
}

function uniqueIndex(entries, key, label) {
  const index = new Map();
  for (const entry of entries) {
    if (index.has(entry[key])) throw usageError(`Duplicate ${label}: ${entry[key]}.`);
    index.set(entry[key], entry);
  }
  return index;
}

export function planTaskTeam(input) {
  fields(input, ['schemaVersion', 'teamScope', 'brief', 'requirements', 'assignments'], 'Task team plan');
  if (input.schemaVersion !== 1 || input.teamScope !== 'task') {
    throw usageError('Task team plan requires schemaVersion 1 and teamScope "task".');
  }

  const brief = boundedText(input.brief, 16_384, 'brief');
  const requirements = boundedList(input.requirements, 1, 24, 'requirements').map((item) => {
    fields(item, ['id', 'quote', 'acceptance'], 'Requirement');
    const id = identifier(item.id, ID, 'requirement id');
    const quote = boundedText(item.quote, 2048, `requirement ${id} quote`);
    if (!brief.includes(quote)) throw usageError(`Requirement ${id} must quote the task brief verbatim.`);
    return { id, quote, acceptance: boundedText(item.acceptance, 1024, `requirement ${id} acceptance`) };
  });
  const requirementIndex = uniqueIndex(requirements, 'id', 'requirement id');
  const owners = new Map();
  const assignments = boundedList(input.assignments, 1, 12, 'assignments').map((item) => {
    fields(item, ['id', 'title', 'fit', 'requirementIds'], 'Assignment');
    const id = identifier(item.id, ID, 'role id');
    if (id === REVIEW_ROLE) throw usageError(`Role ${id} is reserved for review.`);
    const title = boundedText(item.title, 160, `role ${id} title`);
    const fit = boundedText(item.fit, 1024, `role ${id} fit`);
    const requirementIds = boundedList(item.requirementIds, 1, requirements.length, `role ${id} requirementIds`).map((value) => {
      const requirementId = identifier(value, ID, 'assignment requirement id');
      if (!requirementIndex.has(requirementId)) throw usageError(`Role ${id} references unknown requirement ${requirementId}.`);
      if (owners.has(requirementId)) throw usageError(`Requirement ${requirementId} must have exactly one owner.`);
      owners.set(requirementId, id);
      return requirementId;
    });
    return { id, title, fit, requirementIds };
  });
  uniqueIndex(assignments, 'id', 'role id');
  for (const { id } of requirements) {
    if (!owners.has(id)) throw usageError(`Requirement ${id} has no assigned role.`);
  }

  const binding = { schemaVersion: 1, teamScope: 'task', brief, requirements, assignments };
  return {
    ...binding,
    status: 'ready-for-host',
    planDigest: canonicalValueDigest(binding),
    packets: assignments.map(({ id, title, fit, requirementIds }) => ({
      roleId: id,
      title,
      fit,
      requirements: requirementIds.map((requirementId) => requirementIndex.get(requirementId)),
    })),
    reviewRole: {
      id: REVIEW_ROLE,
      requirementIds: requirements.map(({ id }) => id),
      roleIds: assignments.map(({ id }) => id),
    },
  };
}

function validateReviewCheck(item, idField, kind) {
  fields(item, [idField, 'status', 'reason', ...(kind === 'requirement' ? ['excerpt'] : [])], `${kind} check`);
  const id = identifier(item[idField], ID, `${kind} check id`);
  if (!['pass', 'fail', 'blocked'].includes(item.status)) throw usageError(`Invalid review status for ${id}.`);
  if (item.status !== 'pass') {
    return { id, status: item.status, reason: boundedText(item.reason, 1024, `review reason for ${id}`) };
  }
  const excerpt = kind === 'requirement' ? boundedText(item.excerpt, 2048, `answer excerpt for ${id}`) : null;
  return { id, status: item.status, excerpt };
}

function recordChecks(raw, idField, kind, expected, findings, answer) {
  const entries = boundedList(raw, 0, expected.length, `${kind} checks`).map((item) => validateReviewCheck(item, idField, kind));
  const checks = uniqueIndex(entries, 'id', `${kind} check`);
  for (const id of checks.keys()) {
    if (!expected.includes(id)) throw usageError(`Unexpected ${kind} check: ${id}.`);
  }
  for (const id of expected) {
    const check = checks.get(id);
    if (!check) findings.push({ code: `missing-${kind}-check`, id });
    else if (check.status !== 'pass') findings.push({ code: `${kind}-${check.status}`, id, detail: check.reason });
    else if (kind === 'requirement' && !answer.includes(check.excerpt)) findings.push({ code: 'missing-answer-evidence', id });
  }
}

export function checkTaskTeamDelivery(root, plan, evidencePath) {
  let receipt;
  try {
    receipt = JSON.parse(readBoundedRepositoryFile(root, evidencePath, 65_536).bytes.toString('utf8'));
  } catch {
    throw usageError('Team --evidence requires a bounded, project-relative JSON file.');
  }
  fields(receipt, ['schemaVersion', 'planDigest', 'answerPath', 'answerSha256', 'answerAuthorId', 'contributors', 'review'], 'Team delivery receipt');
  if (receipt.schemaVersion !== 1 || receipt.planDigest !== plan.planDigest) {
    throw usageError('Team delivery receipt must bind the current planDigest and schemaVersion 1.');
  }

  let answerBytes;
  try {
    answerBytes = readBoundedRepositoryFile(root, receipt.answerPath, 2 * 1024 * 1024).bytes;
  } catch {
    throw usageError('Team answerPath must be a bounded, project-relative regular file.');
  }
  const answer = answerBytes.toString('utf8');
  if (!answer.trim() || !Buffer.from(answer, 'utf8').equals(answerBytes)) throw usageError('Team answer must be nonempty UTF-8 text.');
  const answerSha256 = sha256(answerBytes);
  if (identifier(receipt.answerSha256, DIGEST, 'answerSha256') !== answerSha256) {
    throw usageError('Team answer changed since review. Review the current answer and record its digest.');
  }

  const findings = [];
  const answerAuthorId = identifier(receipt.answerAuthorId, ACTOR_ID, 'answerAuthorId');
  const expectedRoles = plan.reviewRole.roleIds;
  const contributors = uniqueIndex(boundedList(receipt.contributors, 0, expectedRoles.length, 'contributors').map((item) => {
    fields(item, ['roleId', 'actorId'], 'Contributor');
    const roleId = identifier(item.roleId, ID, 'contributor role id');
    if (!expectedRoles.includes(roleId)) throw usageError(`Unexpected contributor role: ${roleId}.`);
    return { roleId, actorId: identifier(item.actorId, ACTOR_ID, 'contributor actor id') };
  }), 'roleId', 'contributor role');
  for (const id of expectedRoles) {
    if (!contributors.has(id)) findings.push({ code: 'missing-contributor', id });
  }

  const { review } = receipt;
  fields(review, ['actorId', 'mode', 'roleChecks', 'requirementChecks', 'openIssues'], 'Delivery review');
  const reviewerId = identifier(review.actorId, ACTOR_ID, 'reviewer actor id');
  if (!['separate-context', 'same-context'].includes(review.mode)) throw usageError('Review mode must be separate-context or same-context.');
  if (review.mode === 'separate-context' && (reviewerId === answerAuthorId || [...contributors.values()].some(({ actorId }) => actorId === reviewerId))) {
    findings.push({ code: 'reviewer-overlaps-contributor' });
  }
  recordChecks(review.roleChecks, 'roleId', 'role', expectedRoles, findings, answer);
  recordChecks(review.requirementChecks, 'requirementId', 'requirement', plan.reviewRole.requirementIds, findings, answer);
  for (const issue of boundedList(review.openIssues, 0, 24, 'review openIssues')) {
    findings.push({ code: 'open-review-issue', detail: boundedText(issue, 1024, 'review issue') });
  }

  return {
    schemaVersion: 1,
    teamScope: 'task',
    planDigest: plan.planDigest,
    status: findings.length ? 'incomplete' : review.mode === 'same-context' ? 'review-limited' : 'delivery-checked',
    answerPath: receipt.answerPath,
    answerSha256,
    reviewMode: review.mode,
    findings,
    evidenceBoundary: 'Checks plan coverage, answer bytes, recorded review and actor IDs. The host supplies role fit, factual judgment and execution evidence.',
  };
}

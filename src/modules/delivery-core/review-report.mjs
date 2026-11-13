import fs from 'node:fs';
import path from 'node:path';
import { assertNoLinkAncestor, lstatSafe, writeAtomicFile } from '../../adapters/filesystem/index.mjs';
import { runGit } from '../../adapters/process/commands.mjs';
import { usageError } from '../../kernel/index.mjs';
import { canonicalValueDigest } from '../../shared/index.mjs';
import { renderReviewReport } from './review-report-html.mjs';

const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const REPORTS = 'reports/aicg/review-delivery';
const MAX_CHANGES = 200;
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--no-relative', '--ignore-submodules=none'];

function git(root, args, failure = 'Unable to read the Git review range within the report size limit.') {
  const result = runGit(root, ['--no-replace-objects', ...args], { maxBuffer: MAX_PATCH_BYTES });
  if (result.error || result.status !== 0) throw usageError(failure);
  return result.stdout;
}

function requireGitRoot(root) {
  const message = 'Review reports require the Git repository root.';
  const location = git(root, ['rev-parse', '--is-inside-work-tree', '--show-prefix'], message);
  if (location.replaceAll('\r\n', '\n') !== 'true\n\n') throw usageError(message);
}

function text(value, label, max = 4000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw usageError(`Invalid review report ${label}.`);
  return value;
}

function optionalText(value, label) {
  return value == null ? null : value === '' ? '' : text(value, label);
}

export function collectReviewSnapshot(root, session, base, candidate) {
  requireGitRoot(root);
  for (const id of [base, candidate]) {
    if (typeof id !== 'string' || !OID.test(id) || git(root, ['rev-parse', '--verify', `${id}^{commit}`]).trim() !== id) {
      throw usageError('Review reports require full Git commit IDs for the baseline and candidate.');
    }
  }
  if (session.runtime?.reviewBase && session.runtime.reviewBase !== base) {
    throw usageError('The review baseline does not match the Git commit recorded when the delivery session started.');
  }
  git(root, ['merge-base', '--is-ancestor', base, candidate], 'The review baseline must be an ancestor of the candidate.');
  const files = git(root, ['diff', ...DIFF_FLAGS, '--name-only', '-z', base, candidate, '--']).split('\0').filter(Boolean);
  if (files.length === 0 || files.length > MAX_CHANGES) throw usageError(`Review reports require 1–${MAX_CHANGES} changed paths.`);
  const changes = [];
  let bytes = 0;
  for (const file of files) {
    const patch = git(root, ['--literal-pathspecs', 'diff', ...DIFF_FLAGS, '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', base, candidate, '--', file]);
    bytes += Buffer.byteLength(patch);
    if (bytes > MAX_PATCH_BYTES) throw usageError('The review patch exceeds the report size limit.');
    changes.push({ path: file, patch });
  }
  const snapshot = { sessionId: session.id, requestDigest: session.requestDigest, requirementDigest: session.requirementDigest, base, candidate, paths: files };
  return { snapshot: { ...snapshot, digest: canonicalValueDigest({ ...snapshot, changes }) }, changes };
}

function normalizeScenarios(input, changedPaths) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 30) throw usageError('Provide 1–30 review report scenarios.');
  const knownPaths = new Set(changedPaths);
  return input.map((item) => {
    if (!item || !Array.isArray(item.paths) || item.paths.length === 0 || new Set(item.paths).size !== item.paths.length
      || item.paths.some((file) => !knownPaths.has(file))) throw usageError('Scenario paths must reference the reviewed Git diff.');
    return {
      title: text(item.title, 'scenario title', 160),
      outcome: text(item.outcome, 'scenario outcome'),
      before: optionalText(item.before, 'before evidence'),
      after: optionalText(item.after, 'after evidence'),
      evidence: optionalText(item.evidence, 'verification notes'),
      paths: item.paths,
    };
  });
}

export function prepareReviewReport(root, session, input) {
  const report = input.report;
  if (!report || report.schemaVersion !== 1 || report.verdict !== 'passed'
    || report.verification !== 'passed' || !Array.isArray(input.findings)
    || input.findings.some((finding) => !['resolved', 'rejected'].includes(finding?.disposition))) {
    throw usageError('A report requires a passing verification and AI review with an explicit list of closed findings.');
  }
  const hostVerification = report.hostVerification;
  if (hostVerification !== undefined) {
    if (['cancelled', 'blocked', 'failed'].includes(session.state)) throw usageError('This session is not eligible for a host review report.');
    if (hostVerification?.exitCode !== 0) throw usageError('Host verification must record exit code 0.');
    text(hostVerification?.command, 'host verification command', 1000);
    text(hostVerification?.result, 'host verification result');
  } else if (!['review-ready', 'completed'].includes(session.state)) {
    throw usageError('Provide host verification evidence or complete the delivery runtime verification first.');
  }
  const reviewer = input.sessions.find((entry) => entry.role === 'reviewer');
  if (reviewer?.identityClass !== 'ai' || reviewer.sessionId !== report.reviewerSessionId) {
    throw usageError('The report must identify the independent AI reviewer from the review evidence.');
  }
  const { snapshot } = collectReviewSnapshot(root, session, report.base, report.candidate);
  if (git(root, ['rev-parse', 'HEAD']).trim() !== snapshot.candidate || report.snapshotDigest !== snapshot.digest
    || git(root, ['status', '--porcelain=v1', '--untracked-files=no', '--ignore-submodules=none']).length !== 0) {
    throw usageError('The review receipt does not match the current committed candidate snapshot.');
  }
  if (!Array.isArray(report.reviewedPaths) || report.reviewedPaths.length !== snapshot.paths.length
    || new Set(report.reviewedPaths).size !== snapshot.paths.length
    || snapshot.paths.some((file) => !report.reviewedPaths.includes(file))) {
    throw usageError('The independent AI review must cover every path in the candidate diff.');
  }
  return {
    snapshot,
    reviewer: text(reviewer.identity, 'reviewer identity', 250),
    receiptDigest: canonicalValueDigest(input),
    scenarios: normalizeScenarios(report.scenarios, snapshot.paths),
    ...(hostVerification === undefined ? {} : { hostVerification: { command: hostVerification.command, result: hostVerification.result, exitCode: hostVerification.exitCode } }),
  };
}

export function publishReviewReport(root, session) {
  const report = session.runtime?.reviewReport;
  if (!report) throw usageError('This session has no eligible review report receipt.');
  const { snapshot, changes } = collectReviewSnapshot(root, session, report.snapshot.base, report.snapshot.candidate);
  if (snapshot.digest !== report.snapshot.digest) throw usageError('The saved review report no longer matches its snapshot.');
  const scenarios = normalizeScenarios(report.scenarios, snapshot.paths);
  const html = renderReviewReport({ ...snapshot, changes, scenarios, reviewer: report.reviewer, hostVerification: report.hostVerification });
  const id = canonicalValueDigest({ report, html });
  const relative = `${REPORTS}/${id}.html`;
  assertNoLinkAncestor(root, relative);
  // The managed repository must already ignore local reports.
  const ignored = runGit(root, ['check-ignore', '-q', '--', relative]);
  if (ignored.status !== 0 || ignored.error) throw usageError('Review reports require an ignored reports directory.');
  const file = path.join(root, relative);
  const existing = lstatSafe(file);
  if (existing && (!existing.isFile() || existing.size !== Buffer.byteLength(html) || fs.readFileSync(file, 'utf8') !== html)) {
    throw usageError('The stored review report differs from the expected content.');
  }
  if (!existing) writeAtomicFile(file, html, 0o600, { requireAtomic: true });
  return { status: 'generated', path: relative, candidate: snapshot.candidate };
}

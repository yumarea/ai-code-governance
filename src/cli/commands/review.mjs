import path from 'node:path';
import { openDeliverySessionStore, readBoundedRepositoryFile, readJson } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { canonicalContractDigest, recordReviewEvidence } from '../../modules/delivery-core/index.mjs';
import { collectReviewSnapshot, prepareReviewReport, publishReviewReport } from '../../modules/delivery-core/review-report.mjs';
import { assertPublicAdvancedCapability } from '../capability-loader.mjs';

function output(options, value, line) {
  process.stdout.write(options.json ? `${JSON.stringify(value, null, 2)}\n` : `${line}\n`);
}

export async function reviewCommand(target, action, options = {}) {
  if (!['evidence', 'snapshot', 'report'].includes(action)) throw usageError('review requires an action: evidence, snapshot, or report.');
  const root = path.resolve(target ?? '.');
  assertPublicAdvancedCapability(root, 'review.audit');
  if (typeof options.session !== 'string' || options.session.length === 0) throw usageError(`review ${action} requires --session <id>.`);
  const store = openDeliverySessionStore(root);
  const current = store.read(options.session);
  if (action === 'snapshot') {
    const { snapshot } = collectReviewSnapshot(root, current, options.base, options.candidate);
    output(options, snapshot, JSON.stringify(snapshot, null, 2));
    return snapshot;
  }
  if (action === 'report') {
    const report = publishReviewReport(root, current);
    output(options, report, `review report: ${report.path}`);
    return report;
  }
  if (typeof options.evidence !== 'string' || options.evidence.length === 0) throw usageError('review evidence requires --evidence <relative-json>.');
  const input = readJson(path.resolve(root, options.evidence));
  if (input?.report !== undefined) {
    const bytes = readBoundedRepositoryFile(root, options.evidence, 512 * 1024).bytes;
    if (JSON.stringify(JSON.parse(bytes.toString('utf8'))) !== JSON.stringify(input)) throw usageError('Review evidence changed while reading.');
  }
  const result = recordReviewEvidence(current, input);
  if (result.status === 'rejected') throw usageError(`review evidence rejected: ${result.gaps.join('; ')}`);

  let next = result.session;
  const { reviewReport: previousReport, ...runtime } = next.runtime;
  const report = input.report === undefined ? null : prepareReviewReport(root, current, input);
  if (report) {
    next = { ...next, runtime: { ...runtime, reviewFindings: input.findings, reviewReport: report } };
  } else if (previousReport) {
    next = { ...next, runtime };
  }

  const persisted = report && previousReport?.receiptDigest === report.receiptDigest
    ? current
    : store.compareAndSwap(options.session, canonicalContractDigest('session', current), next);
  let reportResult;
  if (report) {
    try { reportResult = publishReviewReport(root, persisted); }
    catch (error) {
      reportResult = { status: 'failed', reason: error.message, retry: 'aicg review report' };
      process.exitCode = 1;
    }
  }
  const response = { status: 'recorded', session: persisted.id, reviewSessions: persisted.runtime.reviewSessions.length, reviewRisk: persisted.runtime.reviewRisk, ...(reportResult ? { report: reportResult } : {}) };
  const detail = reportResult?.path ?? (reportResult ? `report failed: ${reportResult.reason}; retry with aicg review report` : '');
  output(options, response, `review evidence recorded for ${persisted.id}${detail ? `\n${detail}` : ''}`);
  return persisted;
}

import fs from 'node:fs';
import path from 'node:path';
import { lstatSafe, readBoundedRepositoryFile, readJson, readText } from '../../adapters/filesystem/index.mjs';
import { MANIFEST_PATH } from '../../constants.mjs';
import { isSafeRelative, sha256 } from '../../shared/index.mjs';
import { canonicalPath } from './layout.mjs';
import { managedContentHash, renderGitignoreBlock, renderManagedBlock } from './managed-files.mjs';

const ACCEPTANCE_STATUSES = new Set(['pass', 'fail', 'not-applicable', 'unverified']);
export const RUNTIME_VERIFICATIONS_PATH = '.ai-governance/state/client-runtime-verifications.json';
const RUNTIME_RECEIPT_MAX_AGE_DAYS = 90;
const BASELINE_APPLICABLE_PROBES = new Set([
  'broken-exact-path',
  'client-selection-adapter-parity',
  'checker-internal-error',
  'generated-adapter-no-links',
  'managed-adapter-drift',
  'initializer-idempotence',
  'unmanaged-file-preservation',
  'noninteractive-required-input',
]);

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function expectedManagedHash(artifact) {
  if (artifact.ownership === 'managed-block') return sha256(renderManagedBlock(artifact.content));
  if (artifact.ownership === 'gitignore-block') return sha256(renderGitignoreBlock(artifact.content));
  return sha256(artifact.content);
}

export function actualManagedHash(content, ownership) {
  return managedContentHash(content, ownership) ?? sha256('');
}

export function acceptanceEvidence(root, footprint = 'compact') {
  const ACCEPTANCE_CONTRACT_PATH = canonicalPath('docs/ai/acceptance-contract.json', footprint);
  const ACCEPTANCE_RESULTS_PATH = canonicalPath('docs/ai/acceptance-results.json', footprint);
  const resultsPath = path.join(root, ACCEPTANCE_RESULTS_PATH);
  if (!fs.existsSync(resultsPath)) {
    return {
      status: 'unverified',
      issues: [],
      warning: `${ACCEPTANCE_RESULTS_PATH}: missing; enforcement remains unverified until contract-complete negative and recovery evidence is recorded.`,
    };
  }

  const issues = [];
  let contract;
  let evidence;
  try {
    contract = readJson(path.join(root, ACCEPTANCE_CONTRACT_PATH));
  } catch (error) {
    issues.push(`${ACCEPTANCE_CONTRACT_PATH}: ${error.message}`);
  }
  try {
    evidence = readJson(resultsPath);
  } catch (error) {
    issues.push(`${ACCEPTANCE_RESULTS_PATH}: ${error.message}`);
  }
  if (!contract || !evidence) return { status: 'fail', issues };

  const families = Array.isArray(contract.required_probe_families) ? contract.required_probe_families : null;
  if (!Number.isInteger(contract.schema_version) || !families) {
    issues.push(`${ACCEPTANCE_CONTRACT_PATH}: invalid schema_version or required_probe_families.`);
    return { status: 'fail', issues };
  }
  if (evidence.contract_schema_version !== contract.schema_version) {
    issues.push(`${ACCEPTANCE_RESULTS_PATH}: contract_schema_version must equal ${contract.schema_version}.`);
  }
  if (!Array.isArray(evidence.results)) {
    issues.push(`${ACCEPTANCE_RESULTS_PATH}: results must be an array.`);
    return { status: 'fail', issues };
  }

  const expectedIds = new Set();
  for (const family of families) {
    if (!nonEmptyString(family?.id) || expectedIds.has(family.id)) {
      issues.push(`${ACCEPTANCE_CONTRACT_PATH}: probe family IDs must be non-empty and unique.`);
      continue;
    }
    expectedIds.add(family.id);
  }
  const seen = new Set();
  let applicablePasses = 0;
  let hasFailedProbe = false;
  let hasUnverifiedProbe = false;
  for (const result of evidence.results) {
    const id = result?.id;
    if (!nonEmptyString(id)) {
      issues.push(`${ACCEPTANCE_RESULTS_PATH}: every result requires a non-empty id.`);
      continue;
    }
    if (seen.has(id)) issues.push(`${ACCEPTANCE_RESULTS_PATH}: duplicate result id ${id}.`);
    seen.add(id);
    if (!expectedIds.has(id)) issues.push(`${ACCEPTANCE_RESULTS_PATH}: unknown result id ${id}.`);
    if (!ACCEPTANCE_STATUSES.has(result.status)) issues.push(`${ACCEPTANCE_RESULTS_PATH}: ${id} has invalid status ${result.status ?? 'missing'}.`);
    if (typeof result.applies !== 'boolean') issues.push(`${ACCEPTANCE_RESULTS_PATH}: ${id} applies must be boolean.`);
    if (BASELINE_APPLICABLE_PROBES.has(id) && result.applies !== true) {
      issues.push(`${ACCEPTANCE_RESULTS_PATH}: baseline probe ${id} is applicable to every generated framework and cannot be waived.`);
    }
    if (!nonEmptyString(result.applicability_reason)) issues.push(`${ACCEPTANCE_RESULTS_PATH}: ${id} requires applicability_reason.`);
    if (result.applies === true && result.status === 'not-applicable') issues.push(`${ACCEPTANCE_RESULTS_PATH}: applicable probe ${id} cannot be not-applicable.`);
    if (result.applies === false && result.status !== 'not-applicable') issues.push(`${ACCEPTANCE_RESULTS_PATH}: non-applicable probe ${id} must use not-applicable status.`);
    if (result.status === 'pass') {
      applicablePasses += 1;
      for (const field of ['entrypoint', 'negative_evidence', 'recovery_evidence', 'remaining_boundary']) {
        if (!nonEmptyString(result[field])) issues.push(`${ACCEPTANCE_RESULTS_PATH}: passing probe ${id} requires ${field}.`);
      }
    } else if (result.status === 'fail') {
      hasFailedProbe = true;
    } else if (result.status === 'unverified') {
      hasUnverifiedProbe = true;
    }
  }
  for (const id of expectedIds) {
    if (!seen.has(id)) issues.push(`${ACCEPTANCE_RESULTS_PATH}: missing required result ${id}.`);
  }
  if (issues.length > 0 || hasFailedProbe) return { status: 'fail', issues };
  if (hasUnverifiedProbe || applicablePasses === 0) {
    return {
      status: 'unverified',
      issues: [],
      warning: `${ACCEPTANCE_RESULTS_PATH}: contract coverage is valid but applicable enforcement probes are not all verified.`,
    };
  }
  return {
    status: 'unverified',
    issues: [],
    warning: `${ACCEPTANCE_RESULTS_PATH}: contract coverage and receipt fields are complete, but aicg check does not replay their real entrypoints; enforcement remains unverified.`,
  };
}

export function linkInPath(root, relative) {
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return path.relative(root, current).replaceAll('\\', '/');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  return null;
}

function runtimeReceiptEvidencePath(receipt) {
  if (typeof receipt?.evidence === 'string') return receipt.evidence;
  if (typeof receipt?.evidencePath === 'string') return receipt.evidencePath;
  return null;
}

/** Imported receipts are self-reported observations, never independent runtime proof. */
function runtimeReceiptMatches(receipt, clientId, artifact, root, actualContent) {
  const projection = artifact.projection;
  if (!receipt || typeof receipt !== 'object' || receipt.evidenceKind !== 'self-reported') return false;
  if (receipt.canonicalPath !== projection.canonicalPath || receipt.projectionPath !== artifact.path) return false;
  try {
    const canonicalBytes = readBoundedRepositoryFile(root, projection.canonicalPath).bytes;
    if (receipt.canonicalFileSha256 !== sha256(canonicalBytes)) return false;
  } catch { return false; }
  if (receipt.clientId !== clientId || receipt.surface !== projection.surfaceId) return false;
  if (typeof receipt.canonicalSha256 !== 'string' || receipt.canonicalSha256 !== sha256(projection.canonicalContent ?? '')) return false;
  if (typeof actualContent !== 'string' || typeof receipt.projectionSha256 !== 'string' || receipt.projectionSha256 !== sha256(actualContent)) return false;
  if (typeof receipt.timestamp !== 'string' || !Number.isFinite(Date.parse(receipt.timestamp))) return false;
  if (Date.parse(receipt.timestamp) > Date.now()) return false;
  if (Date.now() - Date.parse(receipt.timestamp) > RUNTIME_RECEIPT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) return false;
  if (receipt.templateVersion !== projection.templateVersion) return false;
  const evidence = runtimeReceiptEvidencePath(receipt);
  if (typeof evidence !== 'string' || evidence.length === 0 || !isSafeRelative(evidence)
    || evidence.split('/').some((part) => part.toLowerCase() === '.git')) return false;
  if (linkInPath(root, evidence)) return false;
  const stat = lstatSafe(path.join(root, evidence));
  if (!stat?.isFile() || stat.isSymbolicLink()) return false;
  {
    if (typeof receipt.evidenceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.evidenceSha256)) return false;
    let evidenceBytes;
    try {
      evidenceBytes = readBoundedRepositoryFile(root, evidence).bytes;
    } catch {
      return false;
    }
    if (sha256(evidenceBytes) !== receipt.evidenceSha256) return false;
  }
  return true;
}

/**
 * Explains why a structurally matching receipt stopped verifying, so the operator gets the
 * actionable command instead of a silent unverified client.
 */
function runtimeReceiptEvidenceProblem(receipt, clientId, projections, root, actualContentByPath) {
  if (!receipt || typeof receipt !== 'object' || receipt.clientId !== clientId) return null;
  if (typeof receipt.evidenceSha256 !== 'string') return null;
  const evidence = runtimeReceiptEvidencePath(receipt);
  for (const artifact of projections) {
    const projection = artifact.projection;
    if (receipt.surface !== projection.surfaceId || receipt.projectionPath !== artifact.path || receipt.canonicalPath !== projection.canonicalPath) continue;
    if (receipt.canonicalSha256 !== sha256(projection.canonicalContent ?? '')) continue;
    const actualContent = actualContentByPath.get(artifact.path);
    if (typeof actualContent !== 'string' || receipt.projectionSha256 !== sha256(actualContent)) continue;
    if (typeof evidence !== 'string' || evidence.length === 0 || !isSafeRelative(evidence)) {
      return `runtime verification evidence path is missing or unsafe; rerun aicg client verify . --client ${clientId} --evidence <relative-json>`;
    }
    if (linkInPath(root, evidence)) return `self-reported evidence ${evidence} traverses a link; use a repository-local regular file`;
    const stat = lstatSafe(path.join(root, evidence));
    if (!stat?.isFile() || stat.isSymbolicLink()) {
      return `runtime verification evidence ${evidence} is missing; rerun aicg client verify . --client ${clientId} --evidence ${evidence}`;
    }
    let evidenceBytes;
    try {
      evidenceBytes = readBoundedRepositoryFile(root, evidence).bytes;
    } catch {
      return `runtime verification evidence ${evidence} cannot be read; rerun aicg client verify . --client ${clientId} --evidence ${evidence}`;
    }
    if (sha256(evidenceBytes) !== receipt.evidenceSha256) {
      return `runtime verification evidence ${evidence} changed after the receipt was written; rerun aicg client verify . --client ${clientId} --evidence ${evidence}`;
    }
    return null;
  }
  return null;
}

export function readRuntimeVerificationReceipts(root, structureErrors, warnings) {
  if (!isSafeRelative(RUNTIME_VERIFICATIONS_PATH)) {
    structureErrors.push(`${RUNTIME_VERIFICATIONS_PATH}: runtime verification receipts must use a safe repository-relative path`);
    return [];
  }
  const link = linkInPath(root, RUNTIME_VERIFICATIONS_PATH);
  if (link) {
    structureErrors.push(`${RUNTIME_VERIFICATIONS_PATH}: traverses link ${link} and cannot be trusted`);
    return [];
  }
  const absolute = path.join(root, RUNTIME_VERIFICATIONS_PATH);
  const stat = lstatSafe(absolute);
  if (!stat) return [];
  if (!stat.isFile() || stat.isSymbolicLink()) {
    structureErrors.push(`${RUNTIME_VERIFICATIONS_PATH}: runtime verification receipts must be a regular non-link file`);
    return [];
  }
  let parsed;
  try {
    parsed = readJson(absolute);
  } catch (error) {
    warnings.push(`${RUNTIME_VERIFICATIONS_PATH}: ${error.message}; runtime verification stays unverified`);
    return [];
  }
  if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed?.receipts)) {
    warnings.push(`${RUNTIME_VERIFICATIONS_PATH}: schemaVersion must be 1 and receipts must be an array; runtime verification stays unverified`);
    return [];
  }
  return parsed.receipts;
}

/** No trusted client execution observer is implemented; JSON never establishes runtime proof. */
export function deriveRealClientVerification() {
  return 'unverified';
}

export function clientCoverageReport({ root, clients, expected, manifestProjections, managedCanonicalPaths, projectionLayerRecorded, runtimeReceipts, structureErrors, warnings }) {
  const coverage = [];
  for (const clientId of clients) {
    if (!projectionLayerRecorded) {
      coverage.push({
        clientId, declared: true, projected: false, checked: false, runtimeVerified: false,
        findings: [`${clientId}: projection receipts are not recorded in ${MANIFEST_PATH}; run aicg sync .`],
      });
      continue;
    }
    const projections = expected.filter((artifact) => Array.isArray(artifact?.projection?.clientIds) && artifact.projection.clientIds.includes(clientId));
    const structural = [];
    const runtimeNotes = [];
    const actualContentByPath = new Map();
    let projected = true;
    for (const artifact of projections) {
      const projection = artifact.projection;
      const relative = artifact.path;
      const canonical = projection.canonicalPath;
      const record = manifestProjections.find((entry) => entry?.clientId === clientId && entry?.path === relative) ?? null;
      if (!record) {
        projected = false;
        structural.push(`${clientId}: missing projection ${relative}; expected canonical ${canonical}; run aicg sync .`);
        continue;
      }
      if (record.surfaceId !== projection.surfaceId) {
        structural.push(`${clientId}: projection ${relative} records surface ${record.surfaceId ?? '<none>'} but expected ${projection.surfaceId}; review and sync`);
      }
      const link = linkInPath(root, relative);
      if (link) {
        structural.push(`${clientId}: ${relative} (surface ${projection.surfaceId}) is a link (${link}) and cannot be managed; replace it with a regular file and run aicg sync .`);
        continue;
      }
      let content;
      try {
        content = readText(path.join(root, relative));
      } catch {
        structural.push(`${clientId}: missing projection ${relative}; expected canonical ${canonical}; run aicg sync .`);
        continue;
      }
      actualContentByPath.set(relative, content);
      if (record.canonicalPath !== projection.canonicalPath) {
        structural.push(`${clientId}: projection ${relative} (surface ${projection.surfaceId}) source mismatch; expected canonical ${canonical} but the manifest records ${record.canonicalPath ?? '<none>'}; review and sync`);
      }
      // A canonical seed is owner-editable by design and its body is not embedded in the
      // thin adapter, so only a managed canonical artifact has recorded hash authority.
      if (managedCanonicalPaths.has(canonical) && record.canonicalSha256 !== sha256(projection.canonicalContent ?? '')) {
        structural.push(`${clientId}: projection ${relative} (surface ${projection.surfaceId}) source mismatch from ${canonical}; sync the canonical source then run aicg sync .`);
      }
      let expectedHash;
      let actualHash;
      try {
        expectedHash = expectedManagedHash(artifact);
        actualHash = actualManagedHash(content, artifact.ownership);
      } catch (error) {
        structural.push(`${clientId}: ${relative} has an unknown managed block (${error.message}); review and sync`);
        continue;
      }
      if (actualHash !== expectedHash || record.projectionSha256 !== sha256(content)) {
        structural.push(`${clientId}: projection drift from ${canonical} for surface ${projection.surfaceId} at ${relative}; review and sync`);
      }
      if (record.templateVersion !== projection.templateVersion) {
        structural.push(`${clientId}: projection ${relative} template version is ${record.templateVersion ?? '<none>'} but expected ${projection.templateVersion}; review and sync`);
      }
    }
    const expectedPaths = new Set(projections.map((artifact) => artifact.path));
    for (const record of manifestProjections.filter((entry) => entry?.clientId === clientId)) {
      if (typeof record.path === 'string' && !expectedPaths.has(record.path)) {
        structural.push(`${clientId}: unknown projection record ${record.path}; remove it from ${MANIFEST_PATH} or run aicg sync .`);
      }
    }
    const projectionEvidence = projections.map((artifact) => ({
      projectionPath: artifact.path,
      canonicalPath: artifact.projection.canonicalPath,
      surface: artifact.projection.surfaceId,
      evidenceRecorded: runtimeReceipts.some((receipt) => runtimeReceiptMatches(receipt, clientId, artifact, root, actualContentByPath.get(artifact.path))),
    }));
    const recorded = projectionEvidence.filter((entry) => entry.evidenceRecorded).length;
    const selfReportedCoverage = {
      status: recorded === 0 ? 'none' : recorded === projections.length ? 'complete' : 'partial',
      recorded, total: projections.length, projections: projectionEvidence,
    };
    const runtimeVerified = false;
    for (const receipt of runtimeReceipts) {
      const problem = runtimeReceiptEvidenceProblem(receipt, clientId, projections, root, actualContentByPath);
      if (problem) warnings.push(`${clientId}: ${problem}`);
    }
    runtimeNotes.push(`${clientId}: runtime verification is not recorded by an independent observer; ${recorded}/${projections.length} projections have current self-reported evidence`);
    structureErrors.push(...structural);
    coverage.push({ clientId, declared: true, projected, checked: projected && structural.length === 0, runtimeVerified, selfReportedCoverage, findings: [...structural, ...runtimeNotes] });
  }
  return coverage;
}

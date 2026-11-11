import path from 'node:path';
import { MANIFEST_PATH } from '../../constants.mjs';
import { lstatSafe, readJson, readText, writeText } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { isSafeRelative, sha256, stableJson } from '../../shared/index.mjs';
import { RUNTIME_VERIFICATIONS_PATH } from '../../modules/governance/checker.mjs';

const EVIDENCE_SCHEMA_VERSION = 1;
const RECEIPTS_SCHEMA_VERSION = 1;

function safeEvidencePath(value) {
  if (typeof value !== 'string' || value.length === 0 || !isSafeRelative(value)
    || value.split('/').some((part) => part.toLowerCase() === '.git')) {
    throw usageError('--evidence must be a safe repository-relative JSON path outside .git.');
  }
  return value;
}

function requireFile(root, relative, label) {
  const absolute = path.join(root, relative);
  const stat = lstatSafe(absolute);
  if (!stat) throw usageError(`${label} ${relative} is missing.`);
  if (stat.isSymbolicLink() || !stat.isFile()) throw usageError(`${label} ${relative} must be a regular non-link file.`);
  return absolute;
}

function readEvidence(root, evidencePath, expected) {
  const absolute = requireFile(root, evidencePath, '--evidence');
  let parsed;
  try {
    parsed = readJson(absolute);
  } catch (error) {
    throw usageError(`--evidence ${evidencePath} is not valid JSON: ${error.message}`);
  }
  const fail = (message) => usageError(`--evidence ${evidencePath}: ${message}`);
  if (parsed?.schemaVersion !== EVIDENCE_SCHEMA_VERSION) fail(`schemaVersion must be ${EVIDENCE_SCHEMA_VERSION}.`);
  if (parsed.clientId !== expected.clientId) fail(`clientId must be ${expected.clientId}.`);
  if (parsed.surface !== expected.surfaceId) fail(`surface must be ${expected.surfaceId}.`);
  if (typeof parsed.canonicalPath !== 'string' || parsed.canonicalPath !== expected.canonicalPath) fail(`canonicalPath must be ${expected.canonicalPath}.`);
  if (typeof parsed.projectionPath !== 'string' || parsed.projectionPath !== expected.path) fail(`projectionPath must be ${expected.path}.`);
  if (typeof parsed.probe?.command !== 'string' || parsed.probe.command.length === 0) fail('probe.command is required: record the command that actually loaded the projection.');
  if (!Array.isArray(parsed.observations) || parsed.observations.length === 0) fail('observations must be a non-empty array.');
  for (const [index, observation] of parsed.observations.entries()) {
    if (typeof observation?.check !== 'string' || observation.check.length === 0) fail(`observations[${index}].check must be a non-empty string.`);
    if (!['pass', 'fail'].includes(observation?.result)) fail(`observations[${index}].result must be pass or fail.`);
    if (typeof observation?.detail !== 'string' || observation.detail.length === 0) fail(`observations[${index}].detail must describe what was observed.`);
  }
  if (!parsed.observations.some((observation) => observation.result === 'pass')) fail('at least one observation must pass.');
  if (parsed.observations.some((observation) => observation.result === 'fail')) fail('a failing observation cannot be recorded as verified; fix it or keep the client unverified.');
  const content = readText(absolute);
  return { content, sha256: sha256(content) };
}

function selectProjection(root, clientId, options) {
  const manifestPath = path.join(root, MANIFEST_PATH);
  if (!lstatSafe(manifestPath)) throw usageError(`${MANIFEST_PATH} is missing; run aicg init or aicg sync . first.`);
  const manifest = readJson(manifestPath);
  let projections = (manifest?.projections ?? []).filter((entry) => entry?.clientId === clientId);
  if (projections.length === 0) throw usageError(`No projection is recorded for client ${clientId}; run aicg sync . first.`);
  if (typeof options.projection === 'string') projections = projections.filter((entry) => entry.path === options.projection);
  if (typeof options.canonical === 'string') projections = projections.filter((entry) => entry.canonicalPath === options.canonical);
  if (typeof options.surface === 'string') projections = projections.filter((entry) => entry.surfaceId === options.surface);
  if (projections.length === 0) throw usageError(`No recorded projection matches client ${clientId}${options.projection ? ` and --projection ${options.projection}` : ''}; check ${MANIFEST_PATH} or run aicg sync .`);
  if (projections.length > 1) {
    throw usageError(`Client ${clientId} has ${projections.length} recorded projections; select one with --projection: ${projections.map((entry) => entry.path).join(', ')}`);
  }
  return projections[0];
}

function verifiedSnapshot(root, projection) {
  const canonicalAbsolute = requireFile(root, projection.canonicalPath, 'canonical');
  const projectionAbsolute = requireFile(root, projection.path, 'projection');
  const canonicalSha256 = sha256(readText(canonicalAbsolute));
  const projectionSha256 = sha256(readText(projectionAbsolute));
  if (canonicalSha256 !== projection.canonicalSha256) {
    throw usageError(`Canonical ${projection.canonicalPath} changed since the last sync; run aicg sync . and retry.`);
  }
  if (projectionSha256 !== projection.projectionSha256) {
    throw usageError(`Projection ${projection.path} changed since the last sync; run aicg sync . and retry.`);
  }
  return { canonicalSha256, projectionSha256 };
}

function readReceipts(root) {
  const absolute = path.join(root, RUNTIME_VERIFICATIONS_PATH);
  if (!lstatSafe(absolute)) return { schemaVersion: RECEIPTS_SCHEMA_VERSION, receipts: [] };
  const parsed = readJson(absolute);
  if (!Array.isArray(parsed?.receipts)) throw usageError(`${RUNTIME_VERIFICATIONS_PATH}: receipts must be an array.`);
  return { schemaVersion: parsed.schemaVersion ?? RECEIPTS_SCHEMA_VERSION, receipts: parsed.receipts };
}

function writeReceipt(root, receipt, receipts) {
  const absolute = path.join(root, RUNTIME_VERIFICATIONS_PATH);
  writeText(absolute, stableJson({ schemaVersion: receipts.schemaVersion, receipts: receipts.receipts }));
  return { path: RUNTIME_VERIFICATIONS_PATH, receipt };
}

export function clientCommand(target, action, options) {
  const root = path.resolve(target);
  if (action !== 'verify') throw usageError('client requires an action: verify.');
  if (!options.client) throw usageError('client verify requires --client with a configured client id.');
  if (!options.evidence) throw usageError('client verify requires --evidence with a repository-relative JSON file.');
  const evidencePath = safeEvidencePath(options.evidence);
  const projection = selectProjection(root, options.client, options);
  const snapshot = verifiedSnapshot(root, projection);
  const evidence = readEvidence(root, evidencePath, projection);
  const receipt = {
    clientId: projection.clientId,
    surface: projection.surfaceId,
    canonicalSha256: snapshot.canonicalSha256,
    projectionSha256: snapshot.projectionSha256,
    timestamp: new Date().toISOString(),
    templateVersion: projection.templateVersion,
    evidence: evidencePath,
    evidenceSha256: evidence.sha256,
  };
  if (options.json) {
    console.log(JSON.stringify({ dryRun: Boolean(options['dry-run']), receipt }, null, 2));
  }
  if (options['dry-run']) return;
  if (!options.yes) throw usageError('client verify writes a runtime verification receipt and requires --yes.');
  const receipts = readReceipts(root);
  const others = receipts.receipts.filter((entry) => !(entry?.clientId === receipt.clientId && entry?.surface === receipt.surface));
  const result = writeReceipt(root, receipt, { schemaVersion: receipts.schemaVersion, receipts: [...others, receipt] });
  if (!options.json) console.log(stableJson(result));
}

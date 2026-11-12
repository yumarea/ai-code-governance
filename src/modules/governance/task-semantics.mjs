import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { usageError } from '../../kernel/index.mjs';
import { PACKAGE_ROOT } from '../../constants.mjs';
import { isSafeRelative } from '../../shared/index.mjs';

export const TASK_SEMANTIC_ENUMS = Object.freeze({
  intent: ['read-only', 'write', 'mixed', 'unknown'],
  mutation: ['none', 'governance-only', 'non-production', 'product-behavior', 'external-action', 'unknown'],
  scope: ['single-file', 'single-module', 'multi-module', 'multi-surface', 'unknown'],
  risk: ['low', 'business', 'high-consequence', 'unknown'],
  clarity: ['clear', 'locally-ambiguous', 'exploratory', 'unknown'],
  riskDomains: ['security', 'payments', 'migration', 'deployment', 'legal'],
  roleCategories: ['frontend', 'backend', 'businessAnalysis', 'legalContract'],
  uiImpact: ['yes', 'no', 'unknown'],
  architectureImpact: ['yes', 'no', 'unknown'],
});
const ARRAY_FIELDS = new Set(['riskDomains', 'roleCategories']);
const FIELDS = Object.keys(TASK_SEMANTIC_ENUMS);
const MAX_BYTES = 65536;
function fail(message) { throw usageError(`Task semantic assessment: ${message}`); }
function record(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function exactKeys(value, keys, name) {
  if (!record(value) || Object.keys(value).length !== keys.length || Object.keys(value).some((key) => !keys.includes(key))) fail(`${name} must contain exactly ${keys.join(', ')}.`);
}
function boundedString(value, max) { return typeof value === 'string' && value.trim().length > 0 && value.length <= max; }

/** Bind to the original, untrimmed request. A digest proves correspondence, not meaning. */
export function taskSemanticRequest(text) {
  if (!boundedString(text, 4000)) fail('task text must be nonempty and at most 4000 characters.');
  return {
    text, digest: crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
    schemaVersion: 1,
    schemaPath: path.join(PACKAGE_ROOT, 'assets/task-semantics/assessment.schema.json'),
    promptPath: path.join(PACKAGE_ROOT, 'assets/task-semantics/host-prompt.md'),
  };
}

/** Validate host-declared semantics; this does not validate the host's interpretation. */
export function validateTaskAssessment(text, assessment) {
  const request = taskSemanticRequest(text);
  if (assessment === null || assessment === undefined) return null;
  exactKeys(assessment, ['schemaVersion', 'request', ...FIELDS, 'evidence', 'uncertainties'], 'assessment');
  if (assessment.schemaVersion !== 1) fail('schemaVersion must be 1.');
  exactKeys(assessment.request, ['text', 'digest'], 'request');
  if (assessment.request.text !== text || assessment.request.digest !== request.digest) fail('request text and digest must match the exact original task.');
  for (const [field, allowed] of Object.entries(TASK_SEMANTIC_ENUMS)) {
    const value = assessment[field];
    if (ARRAY_FIELDS.has(field)) {
      if (!Array.isArray(value) || value.length > allowed.length || new Set(value).size !== value.length || value.some((entry) => !allowed.includes(entry))) fail(`${field} must contain unique supported values.`);
    } else if (!allowed.includes(value)) fail(`${field} must be one of ${allowed.join(', ')}.`);
  }
  if (!Array.isArray(assessment.evidence) || assessment.evidence.length < 7 || assessment.evidence.length > 32) fail('evidence must contain 7 to 32 field/quote/rationale records.');
  for (const item of assessment.evidence) {
    exactKeys(item, ['field', 'quote', 'rationale'], 'evidence item');
    if (!FIELDS.includes(item.field) || !boundedString(item.quote, 4000) || !text.includes(item.quote) || !boundedString(item.rationale, 1000)) fail('evidence must name a supported field, quote the original request, and explain its meaning.');
  }
  for (const field of FIELDS.filter((field) => !ARRAY_FIELDS.has(field) || assessment[field].length)) {
    if (!assessment.evidence.some((item) => item.field === field)) fail(`evidence is missing for ${field}.`);
  }
  if (!Array.isArray(assessment.uncertainties) || assessment.uncertainties.length > 16 || assessment.uncertainties.some((item) => !boundedString(item, 1000))) fail('uncertainties must contain at most 16 nonempty short strings.');
  if (assessment.intent === 'read-only' && !['none', 'unknown'].includes(assessment.mutation)) fail('read-only intent conflicts with a declared mutation.');
  if (['write', 'mixed'].includes(assessment.intent) && assessment.mutation === 'none') fail('write or mixed intent cannot declare no mutation.');
  if (semanticAssessmentReadiness(assessment) !== 'ready-for-owner-confirmation' && !assessment.uncertainties.length) fail('unknown, mixed or unclear meaning requires an explicit uncertainty.');
  return structuredClone(assessment);
}

export function semanticAssessmentReadiness(assessment) {
  if (!assessment) return 'assessment-required';
  if (FIELDS.some((field) => assessment[field] === 'unknown') || assessment.intent === 'mixed' || assessment.clarity !== 'clear' || assessment.uncertainties.length) return 'clarification-required';
  return 'ready-for-owner-confirmation';
}

/** Bounded local input only; no network, provider selection, or model invocation. */
export function readTaskAssessment(root, relative, text) {
  if (relative === undefined || relative === null) return null;
  if (typeof relative !== 'string' || relative.length > 512 || !isSafeRelative(relative) || relative.includes('\\')) fail('--assessment requires a safe repository-relative file path.');
  const resolvedRoot = fs.realpathSync(root);
  let target = resolvedRoot;
  for (const part of relative.split('/')) {
    target = path.join(target, part);
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) fail('assessment file must not traverse a symbolic link.');
  }
  const fileStat = fs.lstatSync(target);
  if (!fileStat.isFile() || fileStat.size > MAX_BYTES) fail('assessment must be a regular JSON file of at most 64 KiB.');
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let value;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) fail('assessment must be a regular JSON file of at most 64 KiB.');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (size > MAX_BYTES) fail('assessment file exceeds 64 KiB.');
    try { value = JSON.parse(buffer.subarray(0, size).toString('utf8')); } catch { fail('assessment file must contain valid JSON.'); }
  } finally { fs.closeSync(fd); }
  return validateTaskAssessment(text, value);
}

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ADVANCED_PACKAGE_NAME = '@aicg/advanced';
export const ADVANCED_CONTRACT_VERSION = 1;
export const SUPPORTED_EDITIONS = Object.freeze(['basic', 'advanced']);

export const ADVANCED_DELIVERY_TEST_CASE_ACTIONS = Object.freeze(['verify', 'replay']);
export const ADVANCED_EVALUATION_ACTIONS = Object.freeze([
  'reproduce',
  'counterexamples',
  'architecture-delta',
  'coordinate',
  'measure',
  'locate',
  'develop',
  'calibration',
]);

export const ADVANCED_CAPABILITY_IDS = Object.freeze([
  ...ADVANCED_DELIVERY_TEST_CASE_ACTIONS.map((name) => `delivery.test-case.${name}`),
  ...ADVANCED_EVALUATION_ACTIONS.map((name) => `evaluation.${name}`),
]);

export const PUBLIC_ADVANCED_CAPABILITY_IDS = Object.freeze([
  'studio.ui',
  'delivery.sessions',
  'review.audit',
  'telemetry.ledger',
  'candidate.evolution',
  'repository.family',
]);

export const CLI_ERROR_CODES = Object.freeze({
  ADVANCED_EDITION_REQUIRED: 'ADVANCED_EDITION_REQUIRED',
  ADVANCED_CONTRACT_MISMATCH: 'ADVANCED_CONTRACT_MISMATCH',
  ADVANCED_LOAD_FAILED: 'ADVANCED_LOAD_FAILED',
  AICG_USAGE: 'AICG_USAGE',
  AICG_INTERNAL_ERROR: 'AICG_INTERNAL_ERROR',
});

export function resolveEffectiveEdition(config) {
  if (config?.edition === 'basic') return 'basic';
  if (config?.edition === 'advanced') return 'advanced';
  return 'legacy-compatible';
}

export function isPublicAdvancedAllowed(config) {
  return resolveEffectiveEdition(config) !== 'basic';
}

export function isExternalAdvancedAllowed(config) {
  return resolveEffectiveEdition(config) === 'advanced';
}

function defaultNextActionForCode(code) {
  if (code === CLI_ERROR_CODES.ADVANCED_EDITION_REQUIRED) {
    return {
      id: 'enable-advanced',
      message: 'Enable the advanced edition and install its provider.',
    };
  }
  if (code === CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH) {
    return {
      id: 'align-advanced-version',
      message: 'Install an @aicg/advanced release matching this AICG kernel version and contractVersion 1.',
    };
  }
  if (code === CLI_ERROR_CODES.ADVANCED_LOAD_FAILED) {
    return {
      id: 'repair-advanced-provider',
      message: 'Verify AICG_ADVANCED_MODULE or reinstall @aicg/advanced.',
    };
  }
  if (code === CLI_ERROR_CODES.AICG_USAGE) {
    return {
      id: 'fix-command-arguments',
      message: 'Check required flags and options with aicg --help.',
    };
  }
  return {
    id: 'inspect-runtime-error',
    message: 'Inspect the error message and repository state before retrying.',
  };
}

export function capabilityBlockedError({
  code = CLI_ERROR_CODES.ADVANCED_EDITION_REQUIRED,
  capability = null,
  message = 'Advanced capability is unavailable.',
  nextAction = null,
  exitCode = 1,
} = {}) {
  const error = new Error(message);
  error.code = code;
  error.status = 'blocked';
  error.exitCode = exitCode;
  if (capability) error.capability = capability;
  error.nextAction = nextAction ?? defaultNextActionForCode(code);
  return error;
}

export function formatCliErrorPayload(error) {
  const knownCodes = new Set(Object.values(CLI_ERROR_CODES));
  const code = knownCodes.has(error?.code) ? error.code : CLI_ERROR_CODES.AICG_INTERNAL_ERROR;
  const status = code === CLI_ERROR_CODES.AICG_INTERNAL_ERROR ? 'error' : (error?.status ?? 'blocked');
  const payload = {
    schemaVersion: 1,
    ok: false,
    status,
    code,
    message: String(error?.message ?? 'Unexpected error.'),
  };
  if (typeof error?.capability === 'string' && error.capability.length > 0) {
    payload.capability = error.capability;
  }
  payload.nextAction = error?.nextAction && typeof error.nextAction === 'object'
    ? { id: String(error.nextAction.id ?? 'recover'), message: String(error.nextAction.message ?? '') }
    : defaultNextActionForCode(code);
  return payload;
}

export function resolveAdvancedModuleTarget(env = process.env, capability = null) {
  const override = env?.AICG_ADVANCED_MODULE;
  if (override !== undefined && String(override).trim().length > 0) {
    const raw = String(override).trim();
    if (!path.isAbsolute(raw)) {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_LOAD_FAILED,
        capability,
        message: 'AICG_ADVANCED_MODULE must be an absolute entry file path.',
      });
    }
    let stat;
    try {
      stat = fs.lstatSync(raw);
    } catch {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_LOAD_FAILED,
        capability,
        message: 'AICG_ADVANCED_MODULE does not point to an existing entry file.',
      });
    }
    if (!stat.isFile()) {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_LOAD_FAILED,
        capability,
        message: 'AICG_ADVANCED_MODULE must point to a regular file.',
      });
    }
    const resolved = fs.realpathSync(raw);
    return Object.freeze({
      kind: 'file',
      specifier: pathToFileURL(resolved).href,
      source: 'env:AICG_ADVANCED_MODULE',
    });
  }
  return Object.freeze({
    kind: 'package',
    specifier: ADVANCED_PACKAGE_NAME,
    source: `package:${ADVANCED_PACKAGE_NAME}`,
  });
}

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(String(version ?? '').trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function satisfiesKernelRange(kernelVersion, kernelRange) {
  const actual = parseSemver(kernelVersion);
  if (!actual || typeof kernelRange !== 'string' || !kernelRange.trim()) return false;
  const clauses = kernelRange.trim().split(/\s+/);
  for (const clause of clauses) {
    const match = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(clause);
    if (!match) return false;
    const operator = match[1] ?? '=';
    const target = parseSemver(match[2]);
    if (!target) return false;
    const cmp = compareSemver(actual, target);
    if (operator === '>=' && cmp < 0) return false;
    if (operator === '<=' && cmp > 0) return false;
    if (operator === '>' && cmp <= 0) return false;
    if (operator === '<' && cmp >= 0) return false;
    if (operator === '=' && cmp !== 0) return false;
  }
  return true;
}

function assertHookMap(group, name, expectedKeys, capability) {
  if (!group || typeof group !== 'object' || Array.isArray(group)) {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: `Advanced provider missing required hook group "${name}".`,
    });
  }
  const actualKeys = Object.keys(group);
  for (const key of actualKeys) {
    if (!expectedKeys.includes(key)) {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
        capability,
        message: `Advanced provider declared unsupported hook "${name}.${key}".`,
      });
    }
  }
  for (const key of expectedKeys) {
    if (typeof group[key] !== 'function') {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
        capability,
        message: `Advanced provider hook "${name}.${key}" must be a function.`,
      });
    }
  }
}

export function validateAdvancedRegistration(registration, { kernelVersion, capability = null } = {}) {
  if (!registration || typeof registration !== 'object' || Array.isArray(registration)) {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: 'Advanced provider registration must return an object.',
    });
  }
  if (registration.packageName !== ADVANCED_PACKAGE_NAME) {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: `Advanced provider packageName must be "${ADVANCED_PACKAGE_NAME}".`,
    });
  }
  if (typeof registration.version !== 'string' || !parseSemver(registration.version)) {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: 'Advanced provider version must be a valid SemVer string.',
    });
  }
  if (registration.contractVersion !== ADVANCED_CONTRACT_VERSION) {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: `Advanced provider contractVersion ${registration.contractVersion ?? 'missing'} does not match ${ADVANCED_CONTRACT_VERSION}.`,
    });
  }
  if (!satisfiesKernelRange(kernelVersion, registration.kernelRange)) {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: `Advanced provider kernelRange "${registration.kernelRange ?? ''}" is incompatible with kernel ${kernelVersion}.`,
    });
  }
  if (!Array.isArray(registration.capabilities)) {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: 'Advanced provider capabilities must be an array.',
    });
  }
  const seen = new Set();
  const allowed = new Set(ADVANCED_CAPABILITY_IDS);
  for (const id of registration.capabilities) {
    if (typeof id !== 'string' || !allowed.has(id)) {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
        capability,
        message: `Advanced provider declared unknown capability "${id}".`,
      });
    }
    if (seen.has(id)) {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
        capability,
        message: `Advanced provider declared duplicate capability "${id}".`,
      });
    }
    seen.add(id);
  }
  for (const requiredId of ADVANCED_CAPABILITY_IDS) {
    if (!seen.has(requiredId)) {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
        capability,
        message: `Advanced provider missing required capability "${requiredId}".`,
      });
    }
  }
  assertHookMap(registration.deliveryTestCaseActions, 'deliveryTestCaseActions', [...ADVANCED_DELIVERY_TEST_CASE_ACTIONS], capability);
  assertHookMap(registration.evaluationActions, 'evaluationActions', [...ADVANCED_EVALUATION_ACTIONS], capability);
  assertHookMap(registration.completionHooks, 'completionHooks', ['verifyCompletion'], capability);
  assertHookMap(registration.releaseHooks, 'releaseHooks', ['verifyAcceptance', 'verifyReviewAuthors'], capability);
  assertHookMap(registration.doctorDiagnostics, 'doctorDiagnostics', ['inspectAdvanced'], capability);
  return registration;
}

const SURFACE_VERIFICATION_VARIANTS = Object.freeze([
  'docs/ai/surface-verification.json',
  'docs/ai/evidence/surface-verification.json',
]);

function hasLinkSegment(root, relative) {
  const parts = relative.split('/').filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) return true;
  }
  return false;
}

/**
 * Fail-closed detector for repositories or invocations bound to observed business verification.
 * Basic keeps this detector so missing @aicg/advanced never downgrades an observed check into a pass.
 */
export function requiresAdvancedObservation(root, receipt = null, env = process.env) {
  if (receipt !== null && receipt !== undefined) return true;
  if (
    env?.AICG_VERIFICATION_POLICY_SHA256 !== undefined
    || env?.AICG_RECEIPT_SHA256 !== undefined
    || env?.AICG_ACCEPTANCE_SHA256 !== undefined
  ) {
    return true;
  }
  const resolvedRoot = path.resolve(root);
  return SURFACE_VERIFICATION_VARIANTS.some((relative) => {
    const candidate = path.join(resolvedRoot, relative);
    let stat;
    try {
      stat = fs.lstatSync(candidate);
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      return true;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return true;
    try {
      if (hasLinkSegment(resolvedRoot, relative)) return true;
      const map = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      return map?.schemaVersion !== 1 || Object.hasOwn(map ?? {}, 'observations');
    } catch {
      return true;
    }
  });
}

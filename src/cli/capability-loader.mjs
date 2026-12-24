import path from 'node:path';
import { readBoundedRepositoryFile } from '../adapters/filesystem/index.mjs';
import { getCapabilityDefinition } from '../catalogs/index.mjs';
import { validateConfig } from '../modules/governance/index.mjs';
import { readMemoryFile } from '../modules/memory/index.mjs';
import { CONFIG_PATH, TOOL_VERSION } from '../constants.mjs';
import {
  ADVANCED_CONTRACT_VERSION,
  ADVANCED_PACKAGE_NAME,
  CLI_ERROR_CODES,
  capabilityBlockedError,
  isExternalAdvancedAllowed,
  isPublicAdvancedAllowed,
  resolveAdvancedModuleTarget,
  resolveEffectiveEdition,
  usageError,
  validateAdvancedRegistration,
} from '../kernel/index.mjs';
import { readWorkUnit } from '../modules/work-units/index.mjs';
import { isValidRuntimeVector, sha256, stableJson } from '../shared/index.mjs';
import { loadExistingConfig } from './shared.mjs';

export function buildAdvancedProviderServices() {
  return Object.freeze({
    readWorkUnit(root, relative) {
      // The provider contract has two arguments. Read policy from this unit's repository.
      let config;
      try {
        config = validateConfig(JSON.parse(readMemoryFile(root, CONFIG_PATH)));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      return readWorkUnit(root, relative, config);
    },
    readBoundedRepositoryFile,
    sha256,
    stableJson,
    usageError,
  });
}

export function loadRepositoryConfigForEdition(target = '.') {
  const root = path.resolve(target ?? '.');
  try {
    const existing = loadExistingConfig(root);
    if (existing) return existing;
  } catch {
    // Fall through to root aicg.config.json probe.
  }
  try {
    const { bytes } = readBoundedRepositoryFile(root, 'aicg.config.json', 256 * 1024);
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    return null;
  }
  return null;
}

export function assertPublicAdvancedCapability(target, capabilityId, configOverride = undefined) {
  const config = configOverride === undefined ? loadRepositoryConfigForEdition(target) : configOverride;
  if (isPublicAdvancedAllowed(config)) return;
  const definition = getCapabilityDefinition(capabilityId);
  throw capabilityBlockedError({
    code: CLI_ERROR_CODES.ADVANCED_EDITION_REQUIRED,
    capability: capabilityId,
    message: `Capability "${capabilityId}" is disabled in the basic edition${definition ? ` (${definition.summary})` : ''}.`,
    nextAction: {
      id: 'enable-advanced',
      message: 'Set "edition": "advanced" in aicg.config.json (or use aicg config open) and apply the updated plan.',
    },
  });
}

function isMissingPackageError(error, target) {
  if (!error) return false;
  if (error.code === 'ERR_MODULE_NOT_FOUND') {
    const text = String(error.message ?? '');
    return target.kind === 'package' && text.includes(ADVANCED_PACKAGE_NAME);
  }
  return false;
}

export async function loadAdvancedCapabilities({
  target = '.',
  capability = null,
  configOverride = undefined,
  env = process.env,
} = {}) {
  const root = path.resolve(target ?? '.');
  const config = configOverride === undefined ? loadRepositoryConfigForEdition(root) : configOverride;
  if (!isExternalAdvancedAllowed(config)) {
    const effective = resolveEffectiveEdition(config);
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_EDITION_REQUIRED,
      capability,
      message: `Advanced capability${capability ? ` "${capability}"` : ''} is unavailable (current edition: ${effective}).`,
      nextAction: {
        id: 'enable-advanced',
        message: 'Enable the advanced edition and install its provider.',
      },
    });
  }
  const modTarget = resolveAdvancedModuleTarget(env, capability);
  let loaded;
  try {
    loaded = await import(modTarget.specifier);
  } catch (error) {
    if (error?.code && Object.values(CLI_ERROR_CODES).includes(error.code)) throw error;
    if (isMissingPackageError(error, modTarget)) {
      throw capabilityBlockedError({
        code: CLI_ERROR_CODES.ADVANCED_EDITION_REQUIRED,
        capability,
        message: `Advanced edition is enabled, but ${ADVANCED_PACKAGE_NAME} is not installed.`,
        nextAction: {
          id: 'install-advanced-provider',
          message: 'Enable the advanced edition and install its provider.',
        },
      });
    }
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_LOAD_FAILED,
      capability,
      message: `Failed to load ${ADVANCED_PACKAGE_NAME}: ${error?.message ?? String(error)}`,
    });
  }
  if (typeof loaded?.registerAdvancedCapabilities !== 'function') {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: `${ADVANCED_PACKAGE_NAME} does not export registerAdvancedCapabilities().`,
    });
  }
  const services = buildAdvancedProviderServices();
  let registration;
  try {
    registration = loaded.registerAdvancedCapabilities({
      kernelVersion: TOOL_VERSION,
      contractVersion: ADVANCED_CONTRACT_VERSION,
      services,
    });
  } catch (error) {
    if (error?.code && Object.values(CLI_ERROR_CODES).includes(error.code)) throw error;
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_LOAD_FAILED,
      capability,
      message: `Error while initializing ${ADVANCED_PACKAGE_NAME}: ${error?.message ?? String(error)}`,
    });
  }
  validateAdvancedRegistration(registration, { kernelVersion: TOOL_VERSION, capability });
  return Object.freeze({
    root,
    config,
    services,
    source: modTarget.source,
    registration,
  });
}

export async function invokeAdvancedCommand({
  target = '.',
  capability,
  selectAction,
  options = {},
  extraContext = {},
  env = process.env,
}) {
  const { root, config, services, registration } = await loadAdvancedCapabilities({
    target,
    capability,
    env,
  });
  const action = selectAction(registration);
  if (typeof action !== 'function') {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: `Advanced capability "${capability}" has no registered handler.`,
    });
  }
  const result = await action({
    root,
    options,
    config,
    services,
    env,
    ...extraContext,
  });
  if (!result || typeof result !== 'object' || typeof result.status !== 'string') {
    throw capabilityBlockedError({
      code: CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH,
      capability,
      message: `Advanced capability "${capability}" returned an invalid result envelope.`,
    });
  }
  if (result.code === CLI_ERROR_CODES.AICG_USAGE) {
    throw usageError(result.message || 'Invalid advanced command arguments.');
  }
  if (result.data !== undefined) {
    console.log(JSON.stringify(result.data, null, 2));
  }
  if (result.status !== 'PASS') {
    process.exitCode = 1;
  }
  return result;
}

export async function probeAdvancedProviderStatus({ target = '.', config = undefined, env = process.env } = {}) {
  const root = path.resolve(target ?? '.');
  const resolvedConfig = config === undefined ? loadRepositoryConfigForEdition(root) : config;
  const effectiveEdition = resolveEffectiveEdition(resolvedConfig);
  if (!isExternalAdvancedAllowed(resolvedConfig)) {
    return {
      effectiveEdition,
      externalProviderAllowed: false,
      providerStatus: effectiveEdition === 'basic' ? 'disabled-in-basic' : 'disabled-in-legacy-compatible',
      packageName: ADVANCED_PACKAGE_NAME,
      capabilities: [],
    };
  }
  try {
    const { registration, services, source } = await loadAdvancedCapabilities({
      target: root,
      configOverride: resolvedConfig,
      env,
    });
    const diagnostics = await registration.doctorDiagnostics.inspectAdvanced({
      root,
      config: resolvedConfig,
      services,
      env,
    });
    return {
      effectiveEdition,
      externalProviderAllowed: true,
      providerStatus: 'loaded',
      source,
      packageName: registration.packageName,
      version: registration.version,
      contractVersion: registration.contractVersion,
      capabilities: [...registration.capabilities],
      diagnostics: diagnostics?.data ?? diagnostics ?? null,
    };
  } catch (error) {
    return {
      effectiveEdition,
      externalProviderAllowed: true,
      providerStatus: error?.code === CLI_ERROR_CODES.ADVANCED_CONTRACT_MISMATCH
        ? 'contract-mismatch'
        : error?.code === CLI_ERROR_CODES.ADVANCED_LOAD_FAILED
          ? 'load-failed'
          : 'not-installed',
      code: error?.code ?? CLI_ERROR_CODES.ADVANCED_LOAD_FAILED,
      message: error?.message ?? String(error),
      packageName: ADVANCED_PACKAGE_NAME,
      capabilities: [],
    };
  }
}

export async function resolveActiveRuntimeVector(target = '.', configOverride = undefined, env = process.env) {
  const root = path.resolve(target ?? '.');
  const resolvedConfig = configOverride === undefined ? loadRepositoryConfigForEdition(root) : configOverride;
  if (!isExternalAdvancedAllowed(resolvedConfig)) return null;
  try {
    const { registration } = await loadAdvancedCapabilities({
      target: root,
      configOverride: resolvedConfig,
      env,
    });
    return isValidRuntimeVector(registration?.runtimeVector) ? registration.runtimeVector : null;
  } catch {
    return null;
  }
}

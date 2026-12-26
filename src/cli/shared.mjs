import path from 'node:path';
import { CONFIG_PATH, MANIFEST_PATH, SUPPORTED_DEPTHS } from '../constants.mjs';
import { defaultConfig, validateConfig } from '../generator.mjs';
import { loadManifest } from '../managed-files.mjs';
import { allBuiltInClientIds } from '../catalogs/index.mjs';
import { scanSummary } from '../scanner.mjs';
import { lstatSafe, readJson, readText } from '../adapters/filesystem/index.mjs';
import { usageError } from '../kernel/index.mjs';
import { sha256 } from '../shared/index.mjs';
import { assertManagedArchitectureConfigTrusted } from '../modules/governance/config-trust.mjs';
export { assertManagedArchitectureConfigTrusted };

export function clientSupportFromClients(clients, source) {
  const selectedClients = [...new Set(clients ?? [])];
  const builtInClients = allBuiltInClientIds();
  // Registry order is the canonical order, so an all-built-in scope is compared set-for-set
  // rather than by a hard-coded length. A legacy three-client selection reads as `selected`
  // because Copilot now completes the built-in scope; the clients array itself is untouched.
  const allBuiltIn = builtInClients.every((client) => selectedClients.includes(client))
    && selectedClients.every((client) => builtInClients.includes(client));
  return {
    mode: allBuiltIn ? 'all-built-in' : 'selected',
    selectedClients,
    source,
  };
}

export function normalizeClientSupport(config, { source = 'legacy-config', preferEditedClients = false } = {}) {
  const hasClients = Array.isArray(config?.clients) && config.clients.length > 0;
  const hasSupport = Boolean(config?.clientSupport && Array.isArray(config.clientSupport.selectedClients));
  if (hasClients && hasSupport) {
    const sameClients = config.clients.length === config.clientSupport.selectedClients.length
      && config.clients.every((id) => config.clientSupport.selectedClients.includes(id))
      && config.clientSupport.selectedClients.every((id) => config.clients.includes(id));
    if (!sameClients && preferEditedClients) {
      if (['config', 'inferred-repository', 'inferred-default'].includes(config.clientSupport.source)) {
        return { ...config, clientSupport: clientSupportFromClients(config.clients, 'config') };
      }
      throw usageError('config.clients conflicts with config.clientSupport.selectedClients; align both fields or remove clientSupport from the draft.');
    }
    return { ...config, clients: [...config.clientSupport.selectedClients] };
  }
  if (hasSupport) {
    return { ...config, clients: [...config.clientSupport.selectedClients] };
  }
  if (hasClients) {
    return { ...config, clientSupport: clientSupportFromClients(config.clients, source) };
  }
  return config;
}

export function normalizeConfiguredDraft(raw, { source = 'config' } = {}) {
  const normalized = normalizeClientSupport(raw, { source, preferEditedClients: true });
  if (normalized?.initialization?.lifecycle && !normalized.initialization.source) {
    return {
      ...normalized,
      initialization: { ...normalized.initialization, source },
    };
  }
  return normalized;
}

export function mergeConfig(base, supplied) {
  base = { ...base }; supplied = { ...supplied };
  for (const config of [base, supplied]) {
    if (config.governanceDepth !== undefined && !SUPPORTED_DEPTHS.includes(config.governanceDepth)) throw usageError(`Unsupported legacy governance depth: ${config.governanceDepth}`);
  }
  delete base.governanceDepth;
  delete supplied.governanceDepth;
  const inferredTestingLanguage = supplied.testing?.reportLanguage === undefined && supplied.artifactLanguage !== undefined
    ? { reportLanguage: supplied.artifactLanguage === 'zh-CN' ? 'zh-CN' : 'en' }
    : {};
  const preserveLegacyUnsetEdition = supplied.schemaVersion !== undefined
    && supplied.toolVersion !== undefined
    && !Object.hasOwn(supplied, 'edition');
  const preserveLegacyUnsetTracking = supplied.schemaVersion !== undefined
    && supplied.toolVersion !== undefined
    && !Object.hasOwn(supplied, 'governanceTracking');
  const merged = {
    ...base,
    ...supplied,
    features: { ...base.features, ...(supplied.features ?? {}), architectureDocumentation: true },
    testing: { ...base.testing, ...inferredTestingLanguage, ...(supplied.testing ?? {}) },
  };
  if (preserveLegacyUnsetEdition) delete merged.edition;
  if (preserveLegacyUnsetTracking) delete merged.governanceTracking;
  return merged;
}

export function loadExistingConfig(root) {
  try {
    return readJson(path.join(root, CONFIG_PATH));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`Cannot read existing ${CONFIG_PATH}: ${error.message}`);
  }
}

export function isLegacyUnapprovedTeamConfig(config) {
  const team = config?.agentTeam;
  return Boolean(team && typeof team === 'object' && !Array.isArray(team)
    && Object.keys(team).length === 1 && team.enabled === true
    && config.skillDiscovery?.enabled !== true);
}

export function printScan(scan) {
  console.log(JSON.stringify(scanSummary(scan), null, 2));
}

export function configForStandards(scan) {
  const existing = loadExistingConfig(scan.root);
  return validateConfig(mergeConfig(defaultConfig(scan), existing ?? {}));
}

/**
 * Read-only trust state of the managed configuration.
 *
 * The write gate (`assertManagedArchitectureConfigTrusted`) only refuses; a read-only surface
 * such as the visual editor must also explain what happened. This reports the recorded
 * manifest hash next to the current file hash without touching either file.
 */
export function inspectManagedConfigTrust(root) {
  const file = path.join(root, CONFIG_PATH);
  if (!lstatSafe(file)?.isFile()) return { state: 'none', path: CONFIG_PATH };
  const manifest = loadManifest(root);
  const entries = manifest?.files?.filter((candidate) => candidate?.path === CONFIG_PATH && candidate.ownership === 'full');
  const entry = entries?.length === 1 ? entries[0] : null;
  const actualSha = sha256(readText(file, ''));
  if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) return { state: 'unrecorded', path: CONFIG_PATH, actualSha };
  if (entry.sha256 === actualSha) return {
    state: 'trusted', path: CONFIG_PATH, sha256: actualSha,
    ...(isLegacyUnapprovedTeamConfig(loadExistingConfig(root)) ? { legacyUnapprovedTeam: true } : {}),
  };
  return { state: 'drifted', path: CONFIG_PATH, expectedSha: entry.sha256, actualSha, manifestPath: MANIFEST_PATH };
}

export function loadConfiguredGovernance(scan) {
  const existing = loadExistingConfig(scan.root);
  if (!existing) throw usageError('Capability harvest requires an initialized governance configuration. Run aicg init first.');
  const config = validateConfig(mergeConfig(defaultConfig(scan), existing));
  assertManagedArchitectureConfigTrusted(scan.root, config);
  return config;
}

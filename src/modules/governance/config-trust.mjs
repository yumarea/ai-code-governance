import path from 'node:path';
import { CONFIG_PATH, MANIFEST_PATH, TOOL_NAME } from '../../constants.mjs';
import { loadManifest } from './managed-files.mjs';
import { assertNoLinkAncestor, readText } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { sha256 } from '../../shared/index.mjs';

// Shared by planning, completion and configuration writes. Filesystem trust is checked
// at the configuration boundary; the pure routing classifier receives validated inputs.
export function assertManagedArchitectureConfigTrusted(root, config, { allowDrifted = false } = {}) {
  const securityLevelOverride = config?.taskRouting?.securityPathLevel === 'L2';
  if (!config?.architecture && config?.adaptiveDecisions === undefined && !securityLevelOverride) return;
  if (config?.adaptiveDecisions !== undefined || securityLevelOverride) {
    assertNoLinkAncestor(root, CONFIG_PATH);
    assertNoLinkAncestor(root, MANIFEST_PATH);
  }
  const manifest = loadManifest(root);
  const entries = manifest?.files?.filter((candidate) => candidate?.path === CONFIG_PATH && candidate.ownership === 'full');
  const entry = entries?.length === 1 ? entries[0] : null;
  if (config.adaptiveDecisions !== undefined && (manifest?.schemaVersion !== 1 || manifest.generatedBy !== TOOL_NAME || entry?.kind !== 'configuration' || entry.source !== 'confirmed-decisions')) throw usageError('Adaptive decision receipts require a trusted managed configuration manifest.');
  if (securityLevelOverride && (manifest?.schemaVersion !== 1 || manifest.generatedBy !== TOOL_NAME || entry?.kind !== 'configuration' || entry.source !== 'confirmed-decisions')) throw usageError('The security path level override requires a trusted managed configuration manifest.');
  // A baseline rebuild is an owner-confirmed, backed-up transaction: the visual editor shows
  // the recorded and current hashes and regenerates config + manifest through exact approval.
  // Ordinary init/sync and `--force` still refuse a drifted baseline.
  if (allowDrifted) return;
  const content = readText(path.join(root, CONFIG_PATH), '');
  if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '') || sha256(content) !== entry.sha256) {
    throw usageError('The managed architecture configuration drifted, or adaptive decision receipts drifted, or task routing configuration drifted, from the recorded manifest. Refuse to reuse or rewrite the baseline; restore the known-good config before running aicg write commands.');
  }
  if (securityLevelOverride && JSON.parse(content).taskRouting?.securityPathLevel !== 'L2') {
    throw usageError('The security path level override must match the recorded managed configuration.');
  }
}

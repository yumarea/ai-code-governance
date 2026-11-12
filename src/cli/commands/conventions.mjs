import path from 'node:path';
import { usageError } from '../../kernel/index.mjs';
import { scanProject } from '../../scanner.mjs';
import { defaultConfig, validateConfig } from '../../generator.mjs';
import { discoverProjectConventionCandidates } from '../../modules/standards/project-conventions.mjs';
import { readCanonicalPath } from '../../modules/governance/index.mjs';
import { adaptiveDecisionEvidenceHash } from '../../modules/skills/index.mjs';
import { scanProjectMemoryFacts } from '../../modules/memory/index.mjs';
import { stableJson } from '../../shared/index.mjs';
import { readText, writeText } from '../../adapters/filesystem/index.mjs';
import { assertManagedArchitectureConfigTrusted, loadExistingConfig, mergeConfig } from '../shared.mjs';

const LEGACY_CONVENTIONS_PATH = 'docs/ai/project-conventions.json';

function previousCandidateIds(currentText) {
  try {
    const parsed = JSON.parse(currentText);
    if (Array.isArray(parsed?.candidates)) return parsed.candidates.map((candidate) => candidate?.id).filter((id) => typeof id === 'string');
  } catch {
    // A seed that is missing or unreadable is replaced by the current evidence; the old ids are
    // only used for the human-readable added/removed summary.
  }
  return [];
}

/**
 * `conventions refresh` rewrites only the user-owned project-convention catalog seed.
 *
 * `aicg check` compares the recorded evidence digests with a fresh scan, but the normal
 * `init`/`sync` flow hands a seed to the project after the first write and never rebuilds it
 * (`artifact-plan` preserves seeds). Without this explicit command an operator has to extract
 * the fresh candidates from an `init --dry-run` payload by hand. The command writes no rule,
 * route, or adaptive receipt: it only accepts the currently observed evidence as the new
 * baseline, which is exactly the owner decision that the seed's user-owned status requires.
 * Deferred or rejected adaptive receipts stay authoritative: rejected candidates are dropped
 * from the catalog, while deferred candidates remain listed for a later decision.
 */
export function conventionsCommand(target, action, options = {}) {
  if (action !== 'refresh') throw usageError('conventions requires an action: refresh.');
  const root = path.resolve(target);
  const scan = scanProject(root);
  const existing = loadExistingConfig(scan.root);
  const config = validateConfig(mergeConfig(defaultConfig(scan), existing ?? {}));
  assertManagedArchitectureConfigTrusted(scan.root, config);

  const relative = readCanonicalPath(scan.root, LEGACY_CONVENTIONS_PATH);
  const absolute = path.join(scan.root, relative);
  const currentText = readText(absolute, '');
  const previousIds = previousCandidateIds(currentText);

  const discovery = discoverProjectConventionCandidates(scan, scanProjectMemoryFacts(scan));
  const receipts = config.adaptiveDecisions?.skills ?? [];
  const isRejected = (candidate) => receipts.some((entry) => entry.id === candidate.id
    && entry.action === 'reject'
    && entry.evidenceHash === adaptiveDecisionEvidenceHash(candidate));
  const kept = discovery.candidates.filter((candidate) => !isRejected(candidate));
  const catalog = { ...discovery, candidates: kept };
  const content = stableJson(catalog);
  const changed = currentText !== content;
  const ids = kept.map((candidate) => candidate.id);
  const added = ids.filter((id) => !previousIds.includes(id));
  const removed = previousIds.filter((id) => !ids.includes(id));

  const output = {
    action: 'refresh',
    path: relative,
    changed,
    candidateCount: ids.length,
    candidateIds: ids,
    gapIds: discovery.gaps.map((gap) => gap.id),
    rejectedCount: discovery.candidates.length - kept.length,
    added,
    removed,
    boundary: 'Refreshes only the user-owned project convention catalog seed. It writes no rule, route, or adaptive receipt; --yes is required to change disk.',
  };

  if (!changed) {
    if (options.json) console.log(JSON.stringify(output, null, 2));
    else console.log(`conventions_refresh=unchanged path=${relative} candidates=${ids.length} gaps=${output.gapIds.length}`);
    return output;
  }
  const preview = {
    ...output,
    ...(options['dry-run'] ? { dryRun: true } : {}),
    ...(options['dry-run'] ? {} : { written: true }),
  };
  if (options['dry-run']) {
    if (options.json) console.log(JSON.stringify(preview, null, 2));
    else {
      console.log(`conventions_refresh=dry-run path=${relative} candidates=${ids.length} gaps=${output.gapIds.length} added=${added.length} removed=${removed.length}`);
      console.log('run again with --yes to accept the current evidence as the new baseline');
    }
    return preview;
  }
  if (!options.yes) {
    throw usageError(`conventions refresh would rewrite ${relative} with the current evidence; re-run with --yes to accept it, or --dry-run to preview.`);
  }
  writeText(absolute, content);
  if (options.json) console.log(JSON.stringify(preview, null, 2));
  else {
    console.log(`conventions_refresh=changed path=${relative} candidates=${ids.length} gaps=${output.gapIds.length} added=${added.length} removed=${removed.length}`);
    console.log('boundary=' + output.boundary);
  }
  return preview;
}

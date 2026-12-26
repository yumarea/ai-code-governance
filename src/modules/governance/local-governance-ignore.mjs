import path from 'node:path';
import {
  CONFIG_PATH,
  GITIGNORE_LOCAL_GOVERNANCE_END,
  GITIGNORE_LOCAL_GOVERNANCE_START,
  MANAGED_END,
  MANAGED_START,
} from '../../constants.mjs';
import { lstatSafe, readText } from '../../adapters/filesystem/index.mjs';
import { runGit } from '../../adapters/process/index.mjs';
import { normalizeRelative, sha256 } from '../../shared/index.mjs';
import { resolveGovernanceTracking } from './config-schema.mjs';
import { canonicalPath, remapContentPaths } from './layout.mjs';
import { loadManifest } from './manifest-store.mjs';

const GIT_LS_OPTIONS = { timeout: 5000, maxBuffer: 4 * 1024 * 1024 };

export function isLocalGovernanceIgnoreCandidatePath(relative) {
  return relative === 'docs/WORKFLOW.md'
    || relative === 'CLAUDE.md'
    || relative.endsWith('/CLAUDE.md')
    || relative === 'AGENTS.md'
    || relative.endsWith('/AGENTS.md')
    || relative === 'README.md'
    || relative.endsWith('/README.md')
    || relative.startsWith('docs/ai/')
    || relative.startsWith('docs/development/')
    || relative.startsWith('docs/memory/');
}

export function hasOutsideManagedContent(absolute) {
  const diskText = readText(absolute, '');
  const start = diskText.indexOf(MANAGED_START);
  const end = diskText.indexOf(MANAGED_END);
  if (start === -1 || end === -1 || end < start) return diskText.trim().length > 0;
  return diskText.slice(0, start).trim().length > 0
    || diskText.slice(end + MANAGED_END.length).trim().length > 0;
}

export function gitTrackedSet(root) {
  if (!root) return new Set();
  try {
    const res = runGit(root, ['ls-files', '-z'], GIT_LS_OPTIONS);
    if (res.error || res.status !== 0 || typeof res.stdout !== 'string') return new Set();
    return new Set(
      res.stdout
        .split('\0')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => normalizeRelative(entry)),
    );
  } catch {
    return new Set();
  }
}

export function isSeedUnmodifiedByUser(absolute, createdRecord, desiredSha) {
  const diskSha = sha256(readText(absolute, ''));
  return diskSha === createdRecord.initialSha256 || diskSha === desiredSha;
}

export function computeEligibleLocalGovernancePaths({ root, config, selected, footprint }) {
  if (resolveGovernanceTracking(config) !== 'gitignored' || !root) return [];
  const previousManifest = loadManifest(root);
  const hasExplicitCreatedList = Array.isArray(previousManifest?.createdGovernanceDocs);
  const createdMap = new Map(
    (previousManifest?.createdGovernanceDocs ?? [])
      .filter((entry) => entry && typeof entry.path === 'string' && typeof entry.initialSha256 === 'string')
      .map((entry) => [normalizeRelative(entry.path), entry]),
  );
  const previousManagedFull = new Set(
    (previousManifest?.files ?? [])
      .filter((entry) => entry && entry.ownership === 'full' && typeof entry.path === 'string')
      .map((entry) => normalizeRelative(entry.path)),
  );
  const gitTracked = gitTrackedSet(root);
  const eligible = [];

  for (const definition of selected) {
    if (!definition || definition.path === '.gitignore') continue;
    if (definition.activation === 'evidence-produced') continue;
    const finalPath = canonicalPath(normalizeRelative(definition.path), footprint);
    if (!isLocalGovernanceIgnoreCandidatePath(finalPath)) continue;
    if (gitTracked.has(finalPath)) continue;

    const built = definition.build(selected);
    if (!built?.source || built.source === 'runtime-evidence') continue;

    const absolute = path.join(root, finalPath);
    const stat = lstatSafe(absolute);
    if (!stat) {
      // File does not exist before AICG creates it in this plan.
      eligible.push(finalPath);
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    const desiredContent = remapContentPaths(built.content, footprint);
    const desiredSha = sha256(desiredContent);
    const createdRecord = createdMap.get(finalPath);
    if (createdRecord) {
      if (definition.ownership === 'seed' && !isSeedUnmodifiedByUser(absolute, createdRecord, desiredSha)) {
        continue;
      }
      if (definition.ownership === 'managed-block' && hasOutsideManagedContent(absolute)) {
        continue;
      }
      eligible.push(finalPath);
      continue;
    }
    // Transition from tracked -> gitignored on an already-initialized AICG repository:
    // accept only untracked files proven to be unmodified AICG outputs.
    if (!hasExplicitCreatedList && previousManifest) {
      if (definition.ownership === 'full' && previousManagedFull.has(finalPath)) {
        eligible.push(finalPath);
      } else if (definition.ownership === 'seed' && sha256(readText(absolute, '')) === desiredSha) {
        eligible.push(finalPath);
      } else if (definition.ownership === 'managed-block' && !hasOutsideManagedContent(absolute)) {
        eligible.push(finalPath);
      }
    }
  }

  return [...new Set(eligible)].sort((left, right) => left.localeCompare(right));
}

export function buildGitignoreBody({ root, config, selected, footprint }) {
  const baseBody = '!/reviews/\n/reviews/*\n!/reports/\n/reports/*\n!/local/\n/local/*';
  const localPaths = computeEligibleLocalGovernancePaths({ root, config, selected, footprint });
  if (localPaths.length === 0) return baseBody;
  const rules = localPaths.map((relative) => `/${relative}`).join('\n');
  return `${baseBody}\n\n${GITIGNORE_LOCAL_GOVERNANCE_START}\n${rules}\n${GITIGNORE_LOCAL_GOVERNANCE_END}`;
}

function readTrackingFromOperations(root, operations) {
  const cfgOp = operations.find((op) => !op.remove && op.path === CONFIG_PATH);
  const raw = cfgOp ? (cfgOp.desired ?? cfgOp.content ?? '') : readText(path.join(root, CONFIG_PATH), '');
  if (!raw) return 'tracked';
  try {
    return resolveGovernanceTracking(JSON.parse(raw));
  } catch {
    return 'tracked';
  }
}

export function computeCreatedGovernanceDocs(root, operations, previousManifest) {
  if (readTrackingFromOperations(root, operations) !== 'gitignored') {
    return { createdGovernanceDocs: [], unignoredModifiedSeeds: [] };
  }
  const hasExplicitCreatedList = Array.isArray(previousManifest?.createdGovernanceDocs);
  const prevMap = new Map(
    (previousManifest?.createdGovernanceDocs ?? [])
      .filter((entry) => entry && typeof entry.path === 'string' && typeof entry.initialSha256 === 'string')
      .map((entry) => [normalizeRelative(entry.path), entry]),
  );
  const previousManagedFull = new Set(
    (previousManifest?.files ?? [])
      .filter((entry) => entry && entry.ownership === 'full' && typeof entry.path === 'string')
      .map((entry) => normalizeRelative(entry.path)),
  );
  const gitTracked = gitTrackedSet(root);
  const nextCreated = [];
  const unignoredModifiedSeeds = [];

  for (const operation of operations) {
    if (!operation || operation.remove || operation.candidate === true || typeof operation.path !== 'string') continue;
    const relative = normalizeRelative(operation.path);
    if (!isLocalGovernanceIgnoreCandidatePath(relative)) continue;
    if (!operation.source || operation.source === 'runtime-evidence') continue;
    if (gitTracked.has(relative)) continue;

    const stat = lstatSafe(operation.absolute);
    const prevRecord = prevMap.get(relative) ?? null;
    const desiredText = operation.desired ?? operation.content ?? '';
    const desiredSha = sha256(desiredText);
    const templateSha = sha256(operation.content ?? desiredText);

    if (!stat) {
      nextCreated.push({
        path: relative,
        initialSha256: desiredSha,
      });
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    if (prevRecord) {
      if (operation.ownership === 'seed') {
        if (!isSeedUnmodifiedByUser(operation.absolute, prevRecord, templateSha) && !operation.changed) {
          unignoredModifiedSeeds.push(relative);
          continue;
        }
        nextCreated.push({
          path: relative,
          initialSha256: operation.changed ? desiredSha : prevRecord.initialSha256,
        });
        continue;
      }
      if (operation.ownership === 'managed-block' && hasOutsideManagedContent(operation.absolute)) {
        unignoredModifiedSeeds.push(relative);
        continue;
      }
      nextCreated.push({
        path: relative,
        initialSha256: desiredSha,
      });
      continue;
    }
    if (!hasExplicitCreatedList && previousManifest) {
      if (operation.ownership === 'full' && previousManagedFull.has(relative)) {
        nextCreated.push({ path: relative, initialSha256: desiredSha });
      } else if (operation.ownership === 'seed' && sha256(readText(operation.absolute, '')) === templateSha) {
        nextCreated.push({ path: relative, initialSha256: templateSha });
      } else if (operation.ownership === 'managed-block' && !hasOutsideManagedContent(operation.absolute)) {
        nextCreated.push({ path: relative, initialSha256: desiredSha });
      }
    }
  }

  nextCreated.sort((left, right) => left.path.localeCompare(right.path));
  unignoredModifiedSeeds.sort((left, right) => left.localeCompare(right));
  return {
    createdGovernanceDocs: nextCreated,
    unignoredModifiedSeeds,
  };
}

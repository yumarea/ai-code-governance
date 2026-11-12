import fs from 'node:fs';
import path from 'node:path';
import { usageError } from '../../kernel/index.mjs';
import { stableJson } from '../../shared/index.mjs';
import { assertNoLinkAncestor } from './repository-state.mjs';
import { lstatSafe, readJson, writeAtomicFile } from './files.mjs';

/** Serialize receipt replacement by identity; never downgrade atomic rename to a partial copy. */
export function writeClientEvidenceReceipt(root, relative, receipt) {
  const absolute = path.join(root, relative);
  const lockRelative = `${relative}.lock`;
  assertNoLinkAncestor(root, relative);
  assertNoLinkAncestor(root, lockRelative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  let descriptor;
  try { descriptor = fs.openSync(path.join(root, lockRelative), 'wx', 0o600); } catch (error) {
    if (error.code === 'EEXIST') throw usageError('Client evidence store is locked by another writer; retry after it finishes. If interrupted, inspect and remove the stale .lock file before retrying.');
    throw error;
  }
  try {
    assertNoLinkAncestor(root, relative);
    const stat = lstatSafe(absolute);
    let receipts = [];
    if (stat) {
      if (!stat.isFile() || stat.isSymbolicLink()) throw usageError(`${relative}: receipt store must be a regular non-link file.`);
      const parsed = readJson(absolute);
      if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed?.receipts)) throw usageError(`${relative}: schemaVersion must be 1 and receipts must be an array.`);
      receipts = parsed.receipts;
    }
    const others = receipts.filter((entry) => !(entry?.clientId === receipt.clientId
      && entry?.surface === receipt.surface && entry?.canonicalPath === receipt.canonicalPath
      && entry?.projectionPath === receipt.projectionPath));
    writeAtomicFile(absolute, stableJson({ schemaVersion: 1, receipts: [...others, receipt] }), 0o600, { requireAtomic: true });
    return { path: relative, receipt };
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(path.join(root, lockRelative));
  }
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGit } from '../../adapters/process/index.mjs';
import { assertNoLinkAncestor } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { isSafeRelative } from '../../shared/index.mjs';

const GIT_OUTPUT_LIMIT = 16 * 1024 * 1024;
const BATCH_BYTES = 8 * 1024 * 1024;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

function checkedGit(root, args, options = {}) {
  const result = runGit(root, args, { maxBuffer: GIT_OUTPUT_LIMIT, ...options });
  if (result.error || result.status !== 0) throw usageError('Cannot read the staged Git index for the pre-commit completion gate.');
  return result.stdout;
}

function indexEntries(root) {
  const bytes = checkedGit(root, ['ls-files', '--stage', '-t', '-z'], { encoding: 'buffer' });
  const decoded = bytes.toString('utf8');
  if (!Buffer.from(decoded).equals(bytes)) throw usageError('The staged Git index contains a path that is not valid UTF-8.');
  const records = decoded.split('\0').filter(Boolean);
  const entries = [];
  for (const record of records) {
    const tab = record.indexOf('\t');
    if (record.startsWith('S ')) continue; // checkout-index --all omits skip-worktree paths.
    const meta = /^H (100644|100755|120000|160000) ([0-9a-f]{40}|[0-9a-f]{64}) 0$/.exec(record.slice(0, tab));
    const relative = record.slice(tab + 1);
    const unsafePath = relative.split('/').some((part) => part.toLowerCase() === '.git' || (
      process.platform === 'win32' && (/[:<>"|?*]|[ .]$/.test(part) || WINDOWS_RESERVED_NAME.test(part) || /^git~1$/i.test(part))
    ));
    if (tab < 0 || !meta || !isSafeRelative(relative) || relative.includes('\\') || unsafePath) {
      throw usageError('The staged Git index contains an unresolved or unsupported path.');
    }
    const [, mode, object] = meta;
    entries.push({ relative, mode, object });
  }
  return entries;
}

function gitUsesSymlinks(root) {
  const result = runGit(root, ['config', '--type=bool', '--get', 'core.symlinks']);
  if (!result.error && result.status === 1) return process.platform !== 'win32';
  if (!result.error && result.status === 0) {
    const configured = result.stdout.trim();
    if (configured === 'true' || configured === 'false') return configured === 'true';
  }
  throw usageError('Cannot read the Git symlink setting for the staged snapshot.');
}

function withRegularBlob(target, mode, write) {
  const descriptor = fs.openSync(target, 'wx', mode);
  try {
    write(descriptor);
    if (process.platform !== 'win32') fs.fchmodSync(descriptor, mode);
  } finally {
    fs.closeSync(descriptor);
  }
}

function blobInput(entries) {
  return Buffer.from(entries.map(({ object }) => `${object}\n`).join(''));
}

function blobMetadata(root, entries, symlinks) {
  const metadata = checkedGit(root, ['--no-replace-objects', 'cat-file', '--batch-check'], { input: blobInput(entries) }).trimEnd().split('\n');
  if (metadata.length !== entries.length) throw usageError('Git returned incomplete staged blob metadata.');
  return metadata.map((record, index) => {
    const entry = entries[index];
    const [object, type, sizeText, extra] = record.split(' ');
    const size = Number(sizeText);
    if (object !== entry.object || type !== 'blob' || !/^\d+$/.test(sizeText ?? '') || extra !== undefined || !Number.isSafeInteger(size)) {
      throw usageError('The staged Git index contains an invalid blob.');
    }
    if (symlinks && size > 64 * 1024) throw usageError('A staged symbolic link exceeds the snapshot size budget.');
    const header = Buffer.from(`${record}\n`);
    return { ...entry, size, header, outputBytes: header.length + size + 1 };
  });
}

function writeBatch(root, tree, entries, outputBytes, symlinks) {
  // Raw blobs bypass autocrlf, explicit eol attributes and configured checkout filters.
  const output = checkedGit(root, ['--no-replace-objects', 'cat-file', '--batch'], { input: blobInput(entries), encoding: 'buffer', maxBuffer: BATCH_BYTES });
  if (output.length !== outputBytes) throw usageError('Git returned an unexpected staged blob size.');
  let offset = 0;
  for (const entry of entries) {
    const dataStart = offset + entry.header.length;
    const dataEnd = dataStart + entry.size;
    if (!output.subarray(offset, dataStart).equals(entry.header) || output[dataEnd] !== 0x0a) {
      throw usageError('Git returned an invalid staged blob record.');
    }
    const target = path.join(tree, entry.relative);
    if (symlinks) assertNoLinkAncestor(tree, entry.relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const bytes = output.subarray(dataStart, dataEnd);
    if (symlinks) fs.symlinkSync(bytes, target, 'file');
    else withRegularBlob(target, entry.mode === '100755' ? 0o755 : 0o644, (descriptor) => fs.writeFileSync(descriptor, bytes));
    offset = dataEnd + 1;
  }
}

function writeLargeBlob(root, tree, entry) {
  const target = path.join(tree, entry.relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  withRegularBlob(target, entry.mode === '100755' ? 0o755 : 0o644, (descriptor) => {
    checkedGit(root, ['--no-replace-objects', 'cat-file', 'blob', entry.object], { stdio: ['ignore', descriptor, 'pipe'] });
    if (fs.fstatSync(descriptor).size !== entry.size) throw usageError('Git returned an unexpected staged blob size.');
  });
}

function snapshotBlobs(root, tree, entries, symlinks = false) {
  if (!entries.length) return;
  const blobs = blobMetadata(root, entries, symlinks);
  let batch = [];
  let outputBytes = 0;
  for (const entry of blobs) {
    if (outputBytes + entry.outputBytes > BATCH_BYTES && batch.length) {
      writeBatch(root, tree, batch, outputBytes, symlinks);
      batch = [];
      outputBytes = 0;
    }
    if (entry.outputBytes > BATCH_BYTES) {
      // Stream large regular blobs directly into exclusive files, keeping the same heap bound.
      writeLargeBlob(root, tree, entry);
    } else {
      batch.push(entry);
      outputBytes += entry.outputBytes;
    }
  }
  if (batch.length) writeBatch(root, tree, batch, outputBytes, symlinks);
}

export function withIndexSnapshot(root, action) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-index-snapshot-'));
  try {
    const tree = path.join(directory, 'tree');
    fs.mkdirSync(tree);
    const index = indexEntries(root);
    // Gitlinks are empty directory boundaries in checkout-index. Their contents
    // belong to a different repository and are never read by this snapshot.
    const pathKey = (relative) => process.platform === 'win32' ? relative.toLowerCase() : relative;
    const gitlinks = new Set(index.filter((entry) => entry.mode === '160000').map((entry) => pathKey(entry.relative)));
    for (const entry of index) {
      const parts = pathKey(entry.relative).split('/');
      for (let length = 1; length < parts.length; length++) {
        if (gitlinks.has(parts.slice(0, length).join('/'))) throw usageError('The staged Git index contains content beneath a Gitlink.');
      }
      if (entry.mode === '160000') fs.mkdirSync(path.join(tree, entry.relative), { recursive: true });
    }
    const entries = index.filter((entry) => entry.mode !== '160000');
    const realLinks = entries.some((entry) => entry.mode === '120000') && gitUsesSymlinks(root);
    // Match Git's literal target-text checkout when symlinks are disabled. With real links,
    // create them after every regular file so regular-file writes cannot traverse a link.
    snapshotBlobs(root, tree, realLinks ? entries.filter((entry) => entry.mode !== '120000') : entries);
    if (realLinks) snapshotBlobs(root, tree, entries.filter((entry) => entry.mode === '120000'), true);
    return action(tree);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

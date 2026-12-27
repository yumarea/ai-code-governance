import { parentPort, workerData } from 'node:worker_threads';
import { scanProject } from './scanner.mjs';

/**
 * Runs repository scans off the main event loop so the HTTP server can keep answering
 * /api/progress while a large repository is walked. Supports both one-shot invocation via
 * workerData.root and reusable persistent message-driven scans to avoid repeated V8 isolate boots.
 */
function runScan(root, options, id = undefined) {
  const prefix = id === undefined ? {} : { id };
  const scan = scanProject(root, {
    probeEnvironment: false,
    ...(options ?? {}),
    onProgress: (progress) => parentPort.postMessage({ ...prefix, type: 'progress', progress }),
  });
  parentPort.postMessage({ ...prefix, type: 'result', scan });
}

if (workerData?.root) {
  runScan(workerData.root, workerData.options);
} else {
  parentPort.on('message', ({ id, root, options }) => {
    try {
      runScan(root, options, id);
    } catch (error) {
      parentPort.postMessage({ id, type: 'error', message: error?.message ?? String(error) });
    }
  });
}

#!/usr/bin/env node

import { run } from '../src/cli.mjs';
import { formatCliErrorPayload } from '../src/kernel/index.mjs';

const rawArgs = process.argv.slice(2);
const wantsJson = rawArgs.includes('--json');

run(rawArgs).catch((error) => {
  if (wantsJson) {
    console.log(JSON.stringify(formatCliErrorPayload(error), null, 2));
  }
  const prefix = error?.code === 'AICG_USAGE' ? 'Usage error' : 'Error';
  console.error(`${prefix}: ${error?.message ?? String(error)}`);
  process.exitCode = error?.exitCode ?? (error?.code === 'AICG_USAGE' ? 2 : 1);
});

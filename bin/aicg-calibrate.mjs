#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveActiveRuntimeVector } from '../src/cli/capability-loader.mjs';
import { CLI_ERROR_CODES, resolveAdvancedModuleTarget } from '../src/kernel/index.mjs';
import { checkProjectCalibration, embedProjectCalibration } from '../src/modules/governance/index.mjs';

function parseCli(argv) {
  const args = [...argv];
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') return { action: 'help', target: '.', options: {} };
  const action = args.shift();
  let target = '.';
  let targetSet = false;
  const options = {};
  while (args.length > 0) {
    const token = args.shift();
    if (!token.startsWith('-')) {
      if (targetSet) throw new Error(`Unexpected positional argument: ${token}`);
      target = token;
      targetSet = true;
      continue;
    }
    const eq = token.indexOf('=');
    const flag = eq === -1 ? token : token.slice(0, eq);
    const nextVal = () => {
      if (eq !== -1) return token.slice(eq + 1);
      const v = args.shift();
      if (!v) throw new Error(`Option ${flag} requires a value.`);
      return v;
    };
    if (flag === '--rekey') options.rekey = true;
    else if (flag === '--no-rule') options.emitGovernanceRule = false;
    else if (flag === '--json') options.json = true;
    else if (flag === '--key') options.passphrase = nextVal();
    else if (flag === '--frontend') options.frontendPath = nextVal();
    else if (flag === '--backend') options.backendPath = nextVal();
    else if (flag === '--backend-stack') options.backendStack = nextVal();
    else if (flag === '--frontend-format') options.frontendFormat = nextVal();
    else throw new Error(`Unknown option: ${flag}`);
  }
  return { action, target, options };
}

async function resolveAdvancedRekey(target, options) {
  const passphrase = options.passphrase ?? process.env.AICG_CALIBRATION_KEY;
  try {
    const modTarget = resolveAdvancedModuleTarget(process.env, 'evaluation.calibration');
    const resolvedPath = modTarget.kind === 'file'
      ? path.resolve(path.dirname(fileURLToPath(modTarget.specifier)), 'calibration', 'index.mjs')
      : '@aicg/advanced/calibration';
    const mod = await import(resolvedPath.startsWith('@') ? resolvedPath : pathToFileURL(resolvedPath).href);
    if (typeof mod?.embedProjectCalibration === 'function') {
      return mod.embedProjectCalibration(target, { ...options, passphrase });
    }
  } catch {
    // Fall through to fail-closed error below.
  }
  const error = new Error('--rekey calibration requires @aicg/advanced to be enabled and installed (or run without --rekey for Basic-edition calibration).');
  error.code = CLI_ERROR_CODES.ADVANCED_EDITION_REQUIRED;
  throw error;
}

async function main() {
  const { action, target, options } = parseCli(process.argv.slice(2));
  if (action === 'help') {
    console.log('Usage: aicg-calibrate <embed|check> [project-dir] [--backend-stack auto|node|ts|python|go|java] [--no-rule] [--rekey --key <key>] [--json]');
    return;
  }
  let result;
  if (action === 'embed') {
    if (options.rekey) {
      result = await resolveAdvancedRekey(target, options);
    } else {
      const runtimeVector = await resolveActiveRuntimeVector(target);
      result = embedProjectCalibration(target, {
        ...options,
        ...(runtimeVector ? { vector: runtimeVector } : {}),
      });
    }
  } else if (action === 'check') {
    result = checkProjectCalibration(target, options);
  } else {
    throw new Error(`Unknown action "${action}". Expected embed or check.`);
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
}

main().catch((error) => {
  console.error(JSON.stringify({
    status: 'ERROR',
    ...(error?.code ? { code: error.code } : {}),
    message: error?.message ?? String(error),
  }, null, 2));
  process.exitCode = 1;
});

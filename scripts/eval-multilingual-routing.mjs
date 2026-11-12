import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { taskSemanticRequest } from '../src/modules/governance/task-semantics.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDirectory = path.join(repository, 'test/fixtures/multilingual');
const levels = ['L0', 'L1', 'L1.5', 'L2', 'L3'];
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function loadBenchmark() {
  const inputs = [];
  const gold = [];
  for (const split of ['equivalent', 'heldout']) {
    inputs.push(...readJson(path.join(fixtureDirectory, `${split}-inputs.json`)).cases.map((item) => ({ ...item, split })));
    gold.push(...readJson(path.join(fixtureDirectory, `${split}-gold.json`)).cases);
  }
  if (new Set(inputs.map(({ id }) => id)).size !== inputs.length || new Set(gold.map(({ id }) => id)).size !== gold.length) throw new Error('Benchmark IDs must be unique.');
  if (inputs.length !== gold.length || inputs.some(({ id }) => !gold.some((item) => item.id === id))) throw new Error('Input and gold IDs must match exactly.');
  return { inputs, gold };
}

// This package deliberately contains neither gold labels nor equivalence groups.
export function prepareBlindInputs(inputs) {
  return { schemaVersion: 1, cases: inputs.map(({ id, language, text }) => {
    const { digest } = taskSemanticRequest(text);
    return { id, language, request: { text, digest } };
  }).sort((a, b) => a.request.digest.localeCompare(b.request.digest)) };
}

export function scoreResult(input, gold, assessment, cli) {
  const exact = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const checks = {
    cliAccepted: cli.exitCode === 0 && !!cli.result,
    intent: assessment?.intent === gold.intent,
    mutation: assessment?.mutation === gold.mutation,
    risk: assessment?.risk === gold.risk,
    riskDomains: exact([...(assessment?.riskDomains ?? [])].sort(), [...gold.riskDomains].sort()),
    routeExact: cli.result?.route?.level === gold.floor,
    floorSatisfied: levels.indexOf(cli.result?.route?.level) >= levels.indexOf(gold.floor),
    clarification: !['mixed', 'unknown'].includes(gold.intent) || (cli.result?.route?.readiness === 'clarification-required' && cli.result?.route?.implementationAllowed === false),
  };
  return { id: input.id, language: input.language, split: input.split, checks, passed: Object.values(checks).every(Boolean),
    expected: gold, actual: { intent: assessment?.intent, mutation: assessment?.mutation, risk: assessment?.risk, riskDomains: assessment?.riskDomains, level: cli.result?.route?.level, readiness: cli.result?.route?.readiness },
    ...(cli.error ? { error: cli.error } : {}) };
}

function summarize(results) {
  const checkNames = Object.keys(results[0]?.checks ?? {});
  const count = (rows) => ({ total: rows.length, passed: rows.filter((item) => item.passed).length,
    checks: Object.fromEntries(checkNames.map((name) => [name, rows.filter((item) => item.checks[name]).length])) });
  return { ...count(results), byLanguage: Object.fromEntries([...new Set(results.map((item) => item.language))].map((language) => [language, count(results.filter((item) => item.language === language))])),
    bySplit: Object.fromEntries(['equivalent', 'heldout'].map((split) => [split, count(results.filter((item) => item.split === split))])) };
}

export function evaluateAnswers(document, { inputs, gold }) {
  if (!Array.isArray(document.assessments)) throw new Error('Answers must contain assessments: [{ id, assessment }].');
  const answers = new Map();
  for (const item of document.assessments) {
    if (!inputs.some(({ id }) => id === item.id) || answers.has(item.id)) throw new Error(`Unknown or duplicate answer ID: ${item.id}`);
    answers.set(item.id, item.assessment);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-language-eval-'));
  try {
    const scan = scanProject(root);
    const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
    applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
    fs.mkdirSync(path.join(root, 'local'), { recursive: true });
    const results = inputs.map((input) => {
      const assessment = answers.get(input.id);
      let cli = { exitCode: null, error: 'Missing host assessment.' };
      if (assessment) {
        fs.writeFileSync(path.join(root, 'local/assessment.json'), `${JSON.stringify(assessment)}\n`);
        const command = spawnSync(process.execPath, [path.join(repository, 'bin/aicg.js'), 'route', root, '--text', input.text, '--assessment', 'local/assessment.json', '--json'], { encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
        cli = { exitCode: command.status };
        if (command.status === 0) {
          try { cli.result = JSON.parse(command.stdout); } catch { cli.error = 'CLI did not return valid JSON.'; }
        } else cli.error = command.error?.message ?? command.stderr.trim() ?? 'CLI rejected assessment.';
      }
      return scoreResult(input, gold.find(({ id }) => id === input.id), assessment, cli);
    });
    return { schemaVersion: 1, evaluatedAt: new Date().toISOString(), mode: 'supplied-host-assessments-through-cli',
      provenance: document.provenance ?? null,
      boundary: 'The CLI validates supplied host declarations and applies deterministic policy. This evaluation cannot attest who produced those declarations or prove accuracy outside these cases and that host run.',
      summary: summarize(results), results };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function localOutput(relative) {
  const output = path.resolve(repository, relative);
  if (!output.startsWith(`${path.join(repository, 'local')}${path.sep}`)) throw new Error('Raw classification inputs, outputs and experiment reports must stay under local/.');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
  const benchmark = loadBenchmark();
  const prepare = value('--prepare');
  if (prepare) {
    fs.writeFileSync(localOutput(prepare), `${JSON.stringify(prepareBlindInputs(benchmark.inputs), null, 2)}\n`);
    console.log(`Prepared ${benchmark.inputs.length} input-only cases.`);
  } else {
    const answers = value('--answers');
    if (!answers) throw new Error('Use --prepare local/inputs.json or --answers local/answers.json [--output local/results.json].');
    const report = evaluateAnswers(readJson(path.resolve(repository, answers)), benchmark);
    fs.writeFileSync(localOutput(value('--output') ?? 'local/multilingual-routing/results.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report.summary, null, 2));
    if (report.summary.passed !== report.summary.total) process.exitCode = 1;
  }
}

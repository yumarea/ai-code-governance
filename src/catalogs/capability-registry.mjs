import {
  ADVANCED_CAPABILITY_IDS,
  ADVANCED_PACKAGE_NAME,
  PUBLIC_ADVANCED_CAPABILITY_IDS,
} from '../kernel/index.mjs';

export const CAPABILITY_REGISTRY = Object.freeze({
  'project.governance': Object.freeze({
    id: 'project.governance',
    edition: 'basic',
    provider: 'core',
    required: true,
    dependencies: Object.freeze([]),
    summary: 'Repository scan, canonical rules, client projections, check, sync, and enrich.',
  }),
  'project.routing': Object.freeze({
    id: 'project.routing',
    edition: 'basic',
    provider: 'core',
    required: true,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Semantic L0-L3 task routing, single-loop executionMode recommendation, and handoff.',
  }),
  'project.memory': Object.freeze({
    id: 'project.memory',
    edition: 'basic',
    provider: 'core',
    required: true,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Repository-scoped behavioral memory and drift checks.',
  }),
  'project.flow': Object.freeze({
    id: 'project.flow',
    edition: 'basic',
    provider: 'core',
    required: true,
    dependencies: Object.freeze(['project.routing']),
    summary: 'Basic project flow ledger, single-feature work-unit, and completion verification.',
  }),
  'testing.cases': Object.freeze({
    id: 'testing.cases',
    edition: 'basic',
    provider: 'core',
    required: true,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Schema-v2 test case manifests, execution packets, and operator-declared result ledgers.',
  }),
  'diagnostics.doctor': Object.freeze({
    id: 'diagnostics.doctor',
    edition: 'basic',
    provider: 'core',
    required: true,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Environment preflight, companion Skill discovery, and contextHealth diagnostics.',
  }),
  'studio.ui': Object.freeze({
    id: 'studio.ui',
    edition: 'advanced',
    provider: 'built-in-advanced',
    required: false,
    dependencies: Object.freeze(['delivery.sessions']),
    summary: 'Local browser Studio for inspecting and creating delivery sessions.',
  }),
  'delivery.sessions': Object.freeze({
    id: 'delivery.sessions',
    edition: 'advanced',
    provider: 'built-in-advanced',
    required: false,
    dependencies: Object.freeze(['project.flow']),
    summary: 'Recoverable multi-step delivery session state machine and session inspection.',
  }),
  'review.audit': Object.freeze({
    id: 'review.audit',
    edition: 'advanced',
    provider: 'built-in-advanced',
    required: false,
    dependencies: Object.freeze(['delivery.sessions']),
    summary: 'Session-bound review snapshots, review evidence, and HTML delivery reports.',
  }),
  'telemetry.ledger': Object.freeze({
    id: 'telemetry.ledger',
    edition: 'advanced',
    provider: 'built-in-advanced',
    required: false,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Opt-in local gate telemetry ledger and equilibrium recommendations.',
  }),
  'candidate.evolution': Object.freeze({
    id: 'candidate.evolution',
    edition: 'advanced',
    provider: 'built-in-advanced',
    required: false,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Candidate rule observation and offline evaluation review.',
  }),
  'repository.family': Object.freeze({
    id: 'repository.family',
    edition: 'advanced',
    provider: 'built-in-advanced',
    required: false,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Transactional multi-repository family governance orchestration.',
  }),
  'delivery.test-case.verify': Object.freeze({
    id: 'delivery.test-case.verify',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['testing.cases']),
    summary: 'Live driver execution and cryptographic observation receipt generation.',
  }),
  'delivery.test-case.replay': Object.freeze({
    id: 'delivery.test-case.replay',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['testing.cases']),
    summary: 'Deterministic offline replay of pinned observation receipts.',
  }),
  'evaluation.reproduce': Object.freeze({
    id: 'evaluation.reproduce',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['testing.cases']),
    summary: 'Cross-snapshot complaint reproduction and deterministic triage.',
  }),
  'evaluation.counterexamples': Object.freeze({
    id: 'evaluation.counterexamples',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['testing.cases']),
    summary: 'Contract-driven counterexample generation and scoring.',
  }),
  'evaluation.architecture-delta': Object.freeze({
    id: 'evaluation.architecture-delta',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Baseline-aware import-graph, JSON-contract, and byte-budget delta checks.',
  }),
  'evaluation.coordinate': Object.freeze({
    id: 'evaluation.coordinate',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Cross-client execution and adversarial review queue coordination.',
  }),
  'evaluation.measure': Object.freeze({
    id: 'evaluation.measure',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Paired multi-run token, latency, and rework quantification.',
  }),
  'evaluation.locate': Object.freeze({
    id: 'evaluation.locate',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Bounded lexical source/test span locator with whole-file digests.',
  }),
  'evaluation.develop': Object.freeze({
    id: 'evaluation.develop',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['evaluation.locate']),
    summary: 'Scoped local-patch development turn preparation.',
  }),
  'evaluation.calibration': Object.freeze({
    id: 'evaluation.calibration',
    edition: 'advanced',
    provider: ADVANCED_PACKAGE_NAME,
    required: false,
    dependencies: Object.freeze(['project.governance']),
    summary: 'Cross-surface request correlation and runtime frame calibration verification.',
  }),
});

export function getCapabilityDefinition(id) {
  return Object.hasOwn(CAPABILITY_REGISTRY, id) ? CAPABILITY_REGISTRY[id] : null;
}

export function listRegisteredCapabilities({ edition = null, provider = null } = {}) {
  return Object.values(CAPABILITY_REGISTRY).filter((entry) => (
    (edition === null || entry.edition === edition)
    && (provider === null || entry.provider === provider)
  ));
}

export { ADVANCED_CAPABILITY_IDS, PUBLIC_ADVANCED_CAPABILITY_IDS };

import { taskSemanticRequest } from '../../src/modules/governance/task-semantics.mjs';

// Manually labeled protocol fixtures. This helper does not infer meaning from any language.
export function semanticAssessment(text, overrides = {}) {
  const { digest } = taskSemanticRequest(text);
  const value = {
    schemaVersion: 1, request: { text, digest }, intent: 'write', mutation: 'product-behavior',
    scope: 'single-module', risk: 'low', clarity: 'clear', riskDomains: [], roleCategories: [],
    uiImpact: 'no', architectureImpact: 'no', uncertainties: [], ...overrides,
  };
  value.evidence ??= ['intent', 'mutation', 'scope', 'risk', 'clarity', 'uiImpact', 'architectureImpact',
    ...(value.riskDomains.length ? ['riskDomains'] : []), ...(value.roleCategories.length ? ['roleCategories'] : [])]
    .map((field) => ({ field, quote: text, rationale: `Manually labeled fixture: ${field} is ${JSON.stringify(value[field])}.` }));
  return value;
}
export function readOnlyAssessment(text, overrides = {}) {
  return semanticAssessment(text, { intent: 'read-only', mutation: 'none', scope: 'single-file', ...overrides });
}

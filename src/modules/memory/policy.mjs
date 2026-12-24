// An explicit opt-out applies to future changes as well as historical imports.
// A declined import alone must never waive the ongoing delivery contract.
export function businessMemoryEnabled(config) {
  return config?.features?.knowledge !== false;
}

export function historicalEnrichmentEnabled(config) {
  return businessMemoryEnabled(config) && config?.features?.brownfieldEnrichment !== 'off'
    && config?.brownfieldEnrichmentDecision?.status !== 'declined';
}

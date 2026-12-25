// A command's exit policy and evidence scope are independent. Never turn a
// successful structural check or project process into a runtime attestation.
export function verificationSummary(result, stage) {
  const completion = stage === 'complete';
  const check = completion ? result.governance : result;
  const stopped = result.status === 'error' || result.preflight?.status === 'blocked';
  const project = result.projectVerification;
  const projectStatus = project?.status === 'not-requested' ? 'not-run' : project?.status;
  return {
    governance: stopped || !check ? 'not-run' : check.ok ? 'passed' : 'failed',
    ...(check?.verdict ? { verdict: check.verdict } : {}),
    architecture: check?.health?.stages?.architecture ?? 'unverified',
    project: project?.replayed ? 'recorded-only' : projectStatus ?? 'not-run',
    command: project?.command ?? null,
    ...(result.taskRoute ? { route: result.taskRoute.status, minimumLevel: result.taskRoute.minimumLevel } : {}),
    surface: result.surfaceVerification?.status ?? 'not-run',
    realEnvironment: 'not-verified',
    approval: result.taskApproval?.status ?? 'not-run',
    memory: result.memory?.status ?? check?.memoryPolicy?.status ?? 'not-run',
    historicalEnrichment: check?.memoryPolicy?.historicalEnrichment ?? 'unknown',
    completion: !completion ? 'not-run' : stopped ? 'blocked' : result.ok ? 'passed' : 'failed',
    production: result.productionReadiness?.state ?? 'unverified',
  };
}

export function printVerification(result, options) {
  const { summary, reportPath, gateMode, ok } = result;
  if (!options.json && result.status !== 'error') console.log(Object.entries(summary).filter(([, value]) => value !== null)
    .map(([key, value]) => key + '=' + value).join(' '));
  if (!options.summary) return false;
  const governance = result.governance ?? result;
  const errors = [
    ...(governance.errors ?? []),
    ...(result.memory?.issues ?? []),
    ...(result.taskApproval?.gaps ?? []),
    ...(result.flow?.gaps ?? []),
    ...(result.workUnit?.issues ?? []),
    ...(result.surfaceVerification?.issues ?? []),
    ...(result.observation?.issues ?? []),
  ];
  if (result.preflight?.status === 'blocked') errors.push(result.preflight.reason);
  if (result.routeAccepted === false || result.taskRoute?.status === 'upgrade-required') {
    errors.push(...(result.taskRoute?.reasons ?? []));
    if (!result.taskRoute?.reasons?.length) errors.push('Task route was not accepted.');
  }
  const project = result.projectVerification;
  if (project && !['passed', 'not-requested'].includes(project.status)) {
    const reason = project.failureReason || project.qaError;
    errors.push(reason ? 'Project verification ' + project.status + ': ' + reason
      : project.status === 'failed' ? 'Project command failed.' : 'Project verification ' + project.status + '.');
  }
  if (!ok && !errors.length) errors.push('Check blocked. See the full report for details.');
  const warnings = governance.warnings ?? [];
  if (options.json) console.log(JSON.stringify({ ok, summary, errors, warnings, reportPath, gateMode }));
  else {
    for (const error of errors) console.error('FAIL: ' + error);
    for (const warning of warnings) console.warn('WARN: ' + warning);
  }
  return true;
}

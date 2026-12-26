import fs from 'node:fs';
import path from 'node:path';
import { clientGovernanceMatchers } from '../../catalogs/index.mjs';
import { MANAGED_END, MANAGED_START } from '../../constants.mjs';
import { resolveEffectiveEdition } from '../../kernel/index.mjs';
import { estimateCjkWeightedTokens, estimateTokens } from '../../shared/index.mjs';
import { discoverLocalSkills } from '../skills/index.mjs';
import { diagnosePrerequisites } from './preflight.mjs';

const CLIENT_GOVERNANCE = clientGovernanceMatchers();
const STARTUP_BUDGET_BYTES = 3600;
const STARTUP_BUDGET_TOKENS = 900;

function extractOrdinaryContextMapSlice(contextMapText) {
  const index = contextMapText.indexOf('profiles:');
  if (index === -1) return contextMapText;
  const lines = contextMapText.split(/\r?\n/);
  const start = lines.findIndex((line) => line === '  ordinary:');
  if (start === -1) return contextMapText;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^(?:  [A-Za-z0-9_-]+:|[A-Za-z0-9_-]+:)\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return `${contextMapText.slice(0, index)}profiles:\n${lines.slice(start, end).join('\n')}\n`;
}

function extractAgentsStartupSlices(rawAgents) {
  const start = rawAgents.indexOf(MANAGED_START);
  const end = rawAgents.indexOf(MANAGED_END);
  let managedBody = rawAgents;
  let userPreservedBytes = 0;
  if (start !== -1 && end !== -1 && end > start) {
    const fullBlock = rawAgents.slice(start, end + MANAGED_END.length);
    userPreservedBytes = Math.max(0, Buffer.byteLength(rawAgents, 'utf8') - Buffer.byteLength(fullBlock, 'utf8'));
    managedBody = `${rawAgents.slice(start + MANAGED_START.length, end).trim()}\n`;
  }
  const baselineBody = managedBody
    .split(/\r?\n/)
    .filter((line) => !line.includes('docs/ai/skills/brownfield-enrichment/SKILL.md'))
    .join('\n');
  return {
    managedBody,
    baselineBody,
    userPreservedBytes,
  };
}

function inspectContextHealth(scan, localSkills, config) {
  const startupCandidates = [
    'AGENTS.md',
    'docs/ai/context-map.yaml',
    ['docs/ai/policies/00_always.mdc', 'docs/ai/rules/00_always.mdc', '.ai-governance/policy/rules/00_always.mdc'],
  ];
  const startupFiles = [];
  const baselineParts = [];
  const activeManagedParts = [];
  const fullClosureParts = [];
  let userPreservedAgentsBytes = 0;
  let declaredMaxTokens = null;
  for (const candidate of startupCandidates) {
    const options = Array.isArray(candidate) ? candidate : [candidate];
    const matched = options.find((rel) => {
      try {
        return fs.lstatSync(path.join(scan.root, rel)).isFile();
      } catch {
        return false;
      }
    });
    if (!matched) continue;
    const raw = fs.readFileSync(path.join(scan.root, matched), 'utf8');
    fullClosureParts.push(raw);
    if (matched === 'AGENTS.md') {
      const slices = extractAgentsStartupSlices(raw);
      userPreservedAgentsBytes = slices.userPreservedBytes;
      const bytes = Buffer.byteLength(slices.baselineBody, 'utf8');
      const activeBytes = Buffer.byteLength(slices.managedBody, 'utf8');
      startupFiles.push({
        path: matched,
        bytes,
        activeManagedBytes: activeBytes,
        userPreservedBytes: userPreservedAgentsBytes,
        measurement: 'managed-ordinary-baseline',
      });
      baselineParts.push(slices.baselineBody);
      activeManagedParts.push(slices.managedBody);
    } else if (matched.endsWith('context-map.yaml')) {
      const declaredMatch = raw.match(/^\s*startup_max_tokens:\s*(\d+)\s*$/m);
      if (declaredMatch) declaredMaxTokens = Number.parseInt(declaredMatch[1], 10);
      const measuredText = extractOrdinaryContextMapSlice(raw);
      const bytes = Buffer.byteLength(measuredText, 'utf8');
      startupFiles.push({ path: matched, bytes, measurement: 'ordinary-profile-slice' });
      baselineParts.push(measuredText);
      activeManagedParts.push(measuredText);
    } else {
      const bytes = Buffer.byteLength(raw, 'utf8');
      startupFiles.push({ path: matched, bytes, measurement: 'full-file' });
      baselineParts.push(raw);
      activeManagedParts.push(raw);
    }
  }
  const startupInitialized = startupFiles.length === 3;
  const baselineJoined = startupInitialized ? baselineParts.join('\n') : '';
  const activeJoined = startupInitialized ? activeManagedParts.join('\n') : '';
  const fullClosureJoined = startupInitialized ? fullClosureParts.join('\n') : '';
  const startupBytes = startupInitialized ? Buffer.byteLength(baselineJoined, 'utf8') : 0;
  const activeManagedBytes = startupInitialized ? Buffer.byteLength(activeJoined, 'utf8') : 0;
  const estimatedStartupTokens = startupInitialized ? estimateTokens(baselineJoined) : 0;
  const activeEstimatedTokens = startupInitialized ? estimateTokens(activeJoined) : 0;
  const fullStartupClosureEstimatedTokens = startupInitialized ? estimateTokens(fullClosureJoined) : 0;
  const activeCjkWeightedEstimatedTokens = startupInitialized ? estimateCjkWeightedTokens(activeJoined) : null;
  const headroomBytes = STARTUP_BUDGET_BYTES - startupBytes;
  const activeHeadroomBytes = STARTUP_BUDGET_BYTES - activeManagedBytes;
  const advisories = [];
  if (startupInitialized && (startupBytes > STARTUP_BUDGET_BYTES || estimatedStartupTokens > STARTUP_BUDGET_TOKENS)) {
    advisories.push({
      id: 'startup-bytes-exceeded',
      severity: 'warning',
      message: `Ordinary 3-file startup slice uses ${startupBytes} B (~${estimatedStartupTokens} tokens), exceeding the ${STARTUP_BUDGET_BYTES} B / ${STARTUP_BUDGET_TOKENS} token budget.`,
    });
  }
  if (startupInitialized && (activeManagedBytes > STARTUP_BUDGET_BYTES || activeEstimatedTokens > STARTUP_BUDGET_TOKENS)) {
    advisories.push({
      id: 'active-startup-bytes-exceeded',
      severity: 'warning',
      message: `Active managed 3-file startup slice uses ${activeManagedBytes} B (~${activeEstimatedTokens} tokens), exceeding the ${STARTUP_BUDGET_BYTES} B / ${STARTUP_BUDGET_TOKENS} token budget.`,
    });
  } else if (startupInitialized && startupBytes <= STARTUP_BUDGET_BYTES && activeHeadroomBytes <= 64) {
    advisories.push({
      id: 'startup-headroom-tight',
      severity: 'info',
      message: `Active startup slice has ${activeHeadroomBytes} B headroom remaining; keep new guidance in on-demand Skills or reference docs.`,
    });
  }
  if (startupInitialized && userPreservedAgentsBytes > 2048) {
    advisories.push({
      id: 'user-agents-prose-large',
      severity: 'info',
      message: `Preserved project-owned AGENTS.md content outside the AICG block uses ${userPreservedAgentsBytes} B; consider moving detailed domain guides to on-demand docs.`,
    });
  }
  const discoveredSkills = localSkills?.skills ?? [];
  const descriptionMap = new Map();
  let totalSkillBytes = 0;
  for (const skill of discoveredSkills) {
    let bytes = 0;
    try {
      bytes = fs.statSync(skill.entryPath).size;
    } catch {
      bytes = 0;
    }
    totalSkillBytes += bytes;
    const desc = String(skill.description ?? '').trim();
    if (!desc) {
      advisories.push({
        id: 'skill-description-missing',
        severity: 'warning',
        skillId: skill.id,
        message: `Skill "${skill.id}" has an empty description and may fail progressive discovery.`,
      });
    } else {
      const normalized = desc.toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
      if (descriptionMap.has(normalized)) {
        advisories.push({
          id: 'skill-trigger-overlap',
          severity: 'info',
          skillId: skill.id,
          overlapsWith: descriptionMap.get(normalized),
          message: `Skill "${skill.id}" shares an identical leading trigger description with "${descriptionMap.get(normalized)}".`,
        });
      } else {
        descriptionMap.set(normalized, skill.id);
      }
    }
  }
  const declaredOk = declaredMaxTokens === null || activeEstimatedTokens <= declaredMaxTokens;
  const status = !startupInitialized
    ? 'uninitialized'
    : startupBytes <= STARTUP_BUDGET_BYTES
      && estimatedStartupTokens <= STARTUP_BUDGET_TOKENS
      && activeManagedBytes <= STARTUP_BUDGET_BYTES
      && activeEstimatedTokens <= STARTUP_BUDGET_TOKENS
      && declaredOk
      ? 'healthy'
      : 'over-budget';
  return {
    status,
    edition: resolveEffectiveEdition(config),
    measurementKind: 'measured-bytes-estimated-tokens',
    startup: {
      initialized: startupInitialized,
      fileCount: startupFiles.length,
      files: startupFiles,
      bytes: startupBytes,
      budgetBytes: STARTUP_BUDGET_BYTES,
      headroomBytes: startupInitialized ? headroomBytes : null,
      activeHeadroomBytes: startupInitialized ? activeHeadroomBytes : null,
      estimatedTokens: startupInitialized ? estimatedStartupTokens : null,
      fullStartupClosureEstimatedTokens: startupInitialized ? fullStartupClosureEstimatedTokens : null,
      budgetEstimatedTokens: STARTUP_BUDGET_TOKENS,
      activeManagedBytes: startupInitialized ? activeManagedBytes : 0,
      activeEstimatedTokens: startupInitialized ? activeEstimatedTokens : null,
      activeCjkWeightedEstimatedTokens,
      declaredMaxTokens,
      userPreservedAgentsBytes,
    },
    skills: {
      discoveredCount: discoveredSkills.length,
      totalEntryBytes: totalSkillBytes,
      estimatedEntryTokens: Math.ceil(totalSkillBytes / 4),
    },
    advisories,
  };
}

export function doctor(scan, { locale = 'en', extraSkillRoots = [], home = null, env = process.env, config = null, advancedEdition = null } = {}) {
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  const agents = scan.agents.map((agent) => ({
    id: agent.id,
    availability: agent.availability,
    cliAvailable: Boolean(agent.cliAvailable),
    desktopDetected: Boolean(agent.desktopDetected),
    command: agent.command,
    version: agent.version,
  }));
  const checks = {
    targetDirectory: fs.statSync(scan.root).isDirectory(),
    writable: (() => {
      try {
        fs.accessSync(scan.root, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    })(),
    nodeSupported: nodeMajor >= 22,
    environmentCommandProbe: scan.environmentProbe,
    gitCommand: scan.environmentProbe === 'executed' ? scan.git?.availability === 'detected' : 'not-probed',
    gitRepository: scan.environmentProbe === 'executed' ? Boolean(scan.gitRoot) : 'not-probed',
    repositoryScanComplete: scan.scanBudget?.complete !== false,
  };
  const localSkills = discoverLocalSkills({
    root: scan.root,
    extraRoots: extraSkillRoots,
    home,
    env,
  });
  return {
    ok: checks.targetDirectory && checks.writable && checks.nodeSupported && checks.gitCommand !== false && checks.repositoryScanComplete,
    target: scan.root,
    currentOs: scan.currentOs,
    architecture: scan.architecture,
    node: process.versions.node,
    gitRoot: scan.gitRoot,
    git: scan.git,
    scanBudget: scan.scanBudget,
    checks,
    preflight: diagnosePrerequisites(scan, {
      locale,
      governanceTracking: config?.governanceTracking === 'gitignored' ? 'gitignored' : 'tracked',
    }),
    agents,
    localSkills,
    contextHealth: inspectContextHealth(scan, localSkills, config),
    ...(advancedEdition ? { advancedEdition } : {}),
    managedLinksDetected: scan.links.filter((relative) => (CLIENT_GOVERNANCE.touches(relative) || /(^|\/)docs\/ai(\/|$)/.test(relative))),
    // `doctor` is the surviving read-only diagnostics entry point, but it reports
    // environment and repository state only. It does NOT fold in the retired advisory
    // commands: repository assessment, architecture assessment, the technical-standards
    // snapshot, and human-role team advice have no surviving command. This boundary states
    // that diagnosis never moves files or rewrites business code, regardless of how deep a
    // subsequent `init` approval goes.
    boundary: 'This assessment is advisory. It does not move files, rewrite business code, or authorize a migration.',
  };
}

export function printDoctor(result, json = false) {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`doctor=${result.ok ? 'pass' : 'fail'} os=${result.currentOs} arch=${result.architecture} node=${result.node}`);
  if (result.actionGuide) {
    console.log(`BOUNDARY: ${result.actionGuide.projectMode.meaning}`);
    console.log(`BOUNDARY: ${result.actionGuide.lifecycle.meaning}`);
    for (const step of result.nextSteps ?? []) {
      console.log(`NEXT: ${step.description}${step.command ? ` | command=${step.command}` : ''}`);
    }
  }
  console.log(`target=${result.target}`);
  for (const [name, value] of Object.entries(result.checks)) console.log(`${name}=${typeof value === 'boolean' ? (value ? 'pass' : 'fail') : value}`);
  for (const agent of result.agents) console.log(`agent.${agent.id}=${agent.version ?? agent.availability}`);
  if (result.localSkills) {
    const availableCompanions = (result.localSkills.companions ?? [])
      .filter((entry) => entry.status === 'available')
      .map((entry) => entry.id);
    console.log(`local_skills=${result.localSkills.discoveredCount} available_companions=${availableCompanions.join(',') || 'none'}`);
  }
  for (const link of result.managedLinksDetected) console.warn(`WARN: managed link detected: ${link}`);
}

import path from 'node:path';
import { buildDevelopmentGuidance } from '../../modules/governance/development-guidance.mjs';
import { usageError } from '../../kernel/index.mjs';
import { scanProject } from '../../scanner.mjs';
import { classifyTaskRoute, minimumTaskLevelFromPaths, securityDomainPaths } from '../../modules/governance/task-routing.mjs';
import { recommendTaskRoles } from '../../modules/governance/task-role-routing.mjs';
import { buildDeliveryCapabilityPlan, readDeliveryAuthority } from '../../modules/governance/delivery-capabilities.mjs';
import { assertManagedArchitectureConfigTrusted, loadExistingConfig, mergeConfig } from '../shared.mjs';
import { defaultConfig, validateConfig } from '../../generator.mjs';

const WRITE_SIGNAL = /(?:修复|修改|更改|改动|新增|添加|实现|重构|开发|编辑|写入|\b(?:fix(?:es|ed|ing)?|change(?:s|d|ing)?|modif(?:y|ies|ied|ying)|edit(?:s|ed|ing)?|add(?:s|ed|ing)?|implement(?:s|ed|ing)?|refactor(?:s|ed|ing)?|build(?:s|ing)?|built|write(?:s|ing)?|wrote|written)\b)/gi;
const READ_ONLY_SIGNAL = /(?:只读|仅(?:做|进行)?(?:评估|审查|检查|分析|查看|解释|读取|调研|复核|总结)|只(?:做|进行)?(?:评估|审查|检查|分析|查看|解释|读取|调研|复核|总结)|\bread[- ]only\b|\b(?:review|analyse|analyze|inspect|evaluate|check|explain)\s+only\b|\bonly\s+(?:review|analyse|analyze|inspect|evaluate|check|explain)\b)/gi;
const HIGH_RISK_SIGNAL = /(?:迁移|发布|支付|权限|认证|migration|deploy|release|payment|authorization|authentication)/i;
// "部署" is also an ordinary business noun (模型部署/部署管理/部署记录). Only treat it as an
// infrastructure action when an execution verb precedes it or it names runtime machinery.
// Generic editing verbs also apply to business UI, so they are not execution evidence.
const DEPLOY_ACTION_PREFIX = /(?:执行|进行|完成|准备|回滚|重新|手动|自动|实施)[^，。；;,.!?！？\n]{0,8}(?:部署|deploy(?:ment)?s?)/gi;
const DEPLOY_INFRA_TARGET = /(?:部署|deploy(?:ment)?s?)[^，。；;,.!?！？\n]{0,8}(?:到|至|环境|集群|服务器|生产|线上|预发|机房|k8s|docker|compose|容器|节点|主机|云|脚本|配置|流水线|命令)/gi;
const DEPLOY_WRITE_SIGNAL = /(?:(?:执行|进行|完成|准备|回滚|重新|手动|实施)[^，。；;,.!?！？\n]{0,8}部署|(?:将|把)[^，。；;,.!?！？\n]{0,8}部署(?:到|至)[^，。；;,.!?！？\n]{1,16}|部署(?:到|至)[^，。；;,.!?！？\n]{1,16})/gi;
const BUSINESS_SIGNAL = /(?:业务|合同|需求|规则|流程|business|contract|requirements|workflow)/i;
// Security semantics are usually stated in prose before any implementation path exists (for
// example "Ed25519 验签" or "应用凭证轮换"). Treat them as a high-consequence signal so a
// planning-time route does not silently return a low level that the later code change should
// never have had.
const SECURITY_SIGNAL = /(?:鉴权|验签|凭证|密钥|签名|公钥|私钥|轮换|访问控制|越权|提权|身份校验|权限校验|授权|认证|租户|隔离级别|\b(?:nonce|csrf|jwt|oauth|rbac|acl|multi-tenancy|tenants?|permissions?|authorization|authentication|payments?|billing)\b)/gi;

function infrastructureDeploySignal(text) {
  DEPLOY_ACTION_PREFIX.lastIndex = 0;
  DEPLOY_INFRA_TARGET.lastIndex = 0;
  return DEPLOY_ACTION_PREFIX.test(text) || DEPLOY_INFRA_TARGET.test(text);
}

function highRiskSignal(text) {
  return HIGH_RISK_SIGNAL.test(text) || infrastructureDeploySignal(text);
}

function uniqueSignals(matches) {
  return [...new Set(matches.map((value) => value.toLocaleLowerCase()))];
}

function clausePrefix(text, index) {
  const boundary = Math.max(
    text.lastIndexOf(',', index - 1), text.lastIndexOf('，', index - 1),
    text.lastIndexOf(';', index - 1), text.lastIndexOf('；', index - 1),
    text.lastIndexOf('.', index - 1), text.lastIndexOf('。', index - 1),
    text.lastIndexOf('!', index - 1), text.lastIndexOf('！', index - 1),
    text.lastIndexOf('?', index - 1), text.lastIndexOf('？', index - 1),
    text.lastIndexOf('\n', index - 1),
  );
  return text.slice(boundary + 1, index);
}

function isNegatedWriteSignal(text, index) {
  const prefix = clausePrefix(text, index);
  // Keep this deterministic and bounded: explicit read-only scopes and local clause negation
  // suppress keyword hits, while contrast words and "not only" keep real write requests visible.
  if (/\bnot\s+only\s*$/i.test(prefix)) return false;
  const chineseReadOnlyScope = /^\s*(?:仅|只)(?:做|进行)?(?:评估|审查|检查|分析|查看|解释|读取|调研|复核|总结)(?![^\n]*?(?:但|却|而是|除非))[^\n]*$/;
  const englishReadOnlyScope = /^\s*(?:(?:only\s+)?(?:review|analyse|analyze|inspect|evaluate|check|explain)\s+only|only\s+(?:review|analyse|analyze|inspect|evaluate|check|explain))(?![^\n]*?\b(?:but|however|instead|unless|then)\b)[^\n]*$/i;
  if (chineseReadOnlyScope.test(prefix) || englishReadOnlyScope.test(prefix)) return true;
  const chineseNegation = /(?:不要|不得|禁止|避免|无需|无须|不需(?:要)?|不允许|不应|不能|不)\s*(?:(?:对|将|把|任何|该|这些|此|目标|相关|文件|代码|内容|项目|仓库|它|其|进行|作|做|再|直接)\s*)*$/;
  const englishNegation = /(?:\bdo\s+not|\bdon't|\bmust\s+not|\bshould\s+not|\bshouldn't|\bcannot|\bcan't|\bnever|\bwithout|\bavoid|\bno)\s+(?:(?:make|making|any|the|a|an|file|files|code|source|content|project|repository|repo|please|directly)\s+)*$/i;
  const chineseCoordinatedNegation = /(?:不要|不得|禁止|避免|无需|无须|不需(?:要)?|不允许|不应|不能|不)\s*(?:(?:对|将|把|任何|该|这些|此|目标|相关|文件|代码|内容|项目|仓库|它|其|进行|作|做|再|直接|修复|修改|更改|改动|新增|添加|实现|重构|开发|编辑|写入|或|和|与|以及|、)\s*)*$/;
  const englishCoordinatedNegation = /(?:\bdo\s+not|\bdon't|\bmust\s+not|\bshould\s+not|\bshouldn't|\bcannot|\bcan't|\bnever|\bwithout|\bavoid|\bno)\s+(?:(?:make|making|any|the|a|an|file|files|code|source|content|project|repository|repo|please|directly|fix(?:es|ed|ing)?|change(?:s|d|ing)?|modif(?:y|ies|ied|ying)|edit(?:s|ed|ing)?|add(?:s|ed|ing)?|implement(?:s|ed|ing)?|refactor(?:s|ed|ing)?|build(?:s|ing)?|built|write(?:s|ing)?|wrote|written|or|and)\s+)*$/i;
  return chineseNegation.test(prefix) || englishNegation.test(prefix)
    || chineseCoordinatedNegation.test(prefix) || englishCoordinatedNegation.test(prefix);
}

export function classifyTaskTextIntent(text) {
  // Deployment execution is itself a write intent, even without a generic editing verb.
  // Explanations and questions about that action do not become execution requests.
  const deployWrites = [...text.matchAll(DEPLOY_WRITE_SIGNAL)].filter((match) => {
    const prefix = clausePrefix(text, match.index);
    return !/^\s*(?:请)?(?:说明|解释|介绍|如何|怎么|怎样|是否|能否|评估|审查|检查|分析|查看|调研|复核|总结)(?![^\n]*(?:但|然后|而是))[^\n]*$/.test(prefix);
  });
  const writeMatches = [...text.matchAll(WRITE_SIGNAL), ...deployWrites].sort((left, right) => left.index - right.index);
  const positiveWriteSignals = [];
  const negatedWriteSignals = [];
  for (const match of writeMatches) {
    const target = isNegatedWriteSignal(text, match.index) ? negatedWriteSignals : positiveWriteSignals;
    target.push(match[0]);
  }
  const readOnlySignals = uniqueSignals([...text.matchAll(READ_ONLY_SIGNAL)].map((match) => match[0]));
  const positive = uniqueSignals(positiveWriteSignals);
  const negated = uniqueSignals(negatedWriteSignals);
  const hasReadOnlyEvidence = readOnlySignals.length > 0 || negated.length > 0;
  const classification = positive.length > 0 && hasReadOnlyEvidence
    ? 'ambiguous-write'
    : positive.length > 0
      ? 'write'
      : hasReadOnlyEvidence
        ? 'read-only'
        : 'unspecified';
  return { classification, positiveWriteSignals: positive, negatedWriteSignals: negated, readOnlySignals };
}

export function planTask(root, { text, paths = [], taskKind = 'feature', bugfix = null } = {}) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw usageError('route --text requires a nonempty task of at most 4000 characters.');
  const scan = scanProject(root);
  const existing = loadExistingConfig(scan.root);
  if (!existing) throw usageError('Task role routing requires initialized governance. Run aicg init first.');
  const config = validateConfig(mergeConfig(defaultConfig(scan), existing));
  assertManagedArchitectureConfigTrusted(scan.root, config);
  if (!Array.isArray(paths) || paths.length > 128) throw usageError('route paths must be an array of at most 128 repository-relative paths.');
  const pathLevel = paths.length ? minimumTaskLevelFromPaths(paths, config, { taskKind, bugfix }) : 'L0';
  const securityPaths = securityDomainPaths(paths);
  const securityPathLevel = config.taskRouting?.securityPathLevel;
  const textIntent = classifyTaskTextIntent(text);
  const securitySignals = uniqueSignals([...text.matchAll(SECURITY_SIGNAL)].map((match) => match[0]));
  const securityDomainText = securitySignals.length > 0;
  // Callers pass changed paths as mutation evidence, so path evidence outranks prose that says
  // the task is read-only. The conflict remains visible in intentEvidence and reasonCodes.
  const wantsWrite = textIntent.positiveWriteSignals.length > 0 || paths.length > 0;
  const surfaceCount = new Set(paths.map((relative) => relative.split('/')[0])).size;
  const classifiedRoute = classifyTaskRoute({
    mutation: !wantsWrite ? 'none' : ['L2', 'L3'].includes(pathLevel) || textIntent.positiveWriteSignals.length > 0 ? 'product-behavior' : 'non-production',
    scope: pathLevel === 'L3' && surfaceCount > 1 ? 'multi-surface' : surfaceCount > 1 ? 'multi-module' : paths.length ? 'single-module' : 'single-file',
    risk: wantsWrite && (highRiskSignal(text) || securityDomainText || (pathLevel === 'L3' && surfaceCount <= 1)) ? 'high-consequence' : wantsWrite && BUSINESS_SIGNAL.test(text) ? 'business' : 'low',
    clarity: paths.length || !wantsWrite ? 'clear' : 'locally-ambiguous',
    taskKind,
    bugfix,
  });
  // Text-only routing cannot see production/security/migration surfaces: surface it
  // instead of silently returning a low level and approvals for a write task.
  const pathEvidenceMissing = wantsWrite && paths.length === 0;
  const intentReasonCode = textIntent.classification === 'read-only'
    ? 'text-intent:read-only-explicit'
    : textIntent.classification === 'ambiguous-write'
      ? 'text-intent:ambiguous-write-conservative'
      : textIntent.classification === 'write'
        ? 'text-intent:write'
        : null;
  const route = {
    ...classifiedRoute,
    level: ['L0', 'L1', 'L1.5', 'L2', 'L3'].indexOf(pathLevel) > ['L0', 'L1', 'L1.5', 'L2', 'L3'].indexOf(classifiedRoute.level) ? pathLevel : classifiedRoute.level,
    reasonCodes: [
      ...classifiedRoute.reasonCodes,
      ...(intentReasonCode ? [intentReasonCode] : []),
      ...(paths.length ? ['path-evidence:changed-paths-priority'] : []),
      ...(pathEvidenceMissing ? ['path-evidence:missing-route-may-underestimate'] : []),
      ...(securityDomainText ? ['security-text:security-domain'] : []),
      ...(securityPaths.length ? ['path-evidence:security-domain'] : []),
      ...(securityPaths.length && securityPathLevel === 'L2' ? ['path-evidence:security-domain-l2-override'] : []),
      ...(paths.length && config.taskRouting?.productionMinimumLevel && ['L2', 'L3'].includes(pathLevel) ? ['path-evidence:project-production-floor'] : []),
    ],
    intentEvidence: {
      ...textIntent,
      effectiveIntent: wantsWrite ? 'write' : 'read-only',
      changedPathCount: paths.length,
      pathEvidenceMissing,
      securitySignals,
      securityPaths,
    },
  };
  const recommendation = recommendTaskRoles({ taskText: text, changedPaths: paths, route, availableRoles: config.agentTeam?.enabled ? config.agentTeam.roleProposals : [], taskKind, bugfix, config });
  const effectiveLevel = recommendation.routeEvidence.effectiveLevel;
  const warnings = [];
  if (pathEvidenceMissing) {
    warnings.push('route was planned without --paths; text-only routing cannot see production, security or migration surfaces, so level/risk/approvals may be underestimated. Re-run with --paths <repository-relative paths> before acting.');
  }
  if (securityDomainText && paths.length === 0 && textIntent.classification !== 'read-only') {
    warnings.push('security-sensitive wording was detected without --paths; text-only routing cannot tell which security surface will change, so treat the returned level and approvals as a lower bound. Re-run with --paths <repository-relative paths> before acting.');
  }
  if (securityPaths.length && securityPathLevel === 'L2') {
    warnings.push(`The project sets the security-path floor to L2 (taskRouting.securityPathLevel=L2); the final route is ${effectiveLevel} after all text, path and risk rules. Record the security review (threat/abuse cases, authorization matrix, rotation/expiry) in the task report before completion.`);
  }
  return {
    schemaVersion: 1,
    task: text,
    route: { ...route, level: effectiveLevel },
    ...(warnings.length ? { warnings } : {}),
    roles: recommendation,
    developmentGuidance: buildDevelopmentGuidance(scan.root, config, scan, effectiveLevel, paths),
    delivery: buildDeliveryCapabilityPlan({ text, paths, route: { ...route, level: effectiveLevel }, config, scan, authority: readDeliveryAuthority(scan.root) }),
    process: {
      [effectiveLevel]: {
        L0: 'Answer or analyze using read-only evidence; no implementation or test run is required.',
        L1: 'Confirm the local change scope, apply a small reversible change, run targeted verification, and write a test result report.',
        'L1.5': 'Reproduce the defect, apply a bounded fix, rerun the reproduction and the affected cases, and write the fix report; requirements, design and architect PK approvals are skipped.',
        L2: 'Confirm requirements and the implementation plan, obtain user approval before code changes, implement one vertical feature, run behavior tests, and write a test result report.',
        L3: 'Confirm requirements and design, obtain user approval before code changes and external actions, run integrated verification, and write a test result report.',
      }[effectiveLevel],
      implementationConsent: wantsWrite ? 'required-before-business-code-change' : 'not-applicable',
      governanceApplicationConsent: 'exact-plan-approval-before-application',
      skillGrowth: 'candidate-only-until-user-approval',
      commitGate: 'report-only-by-default',
    },
    status: recommendation.status === 'role-gap' || recommendation.status === 'human-review-required' ? recommendation.status : 'plan-ready-for-owner-confirmation',
    boundary: 'This command plans work only. It does not launch Agents, edit code, run tests, or satisfy a professional human review requirement.',
  };
}

export function taskPlanCommand(target, options) {
  if (!options.text) throw usageError('route requires --text.');
  const paths = options.paths ? options.paths.split(',').map((value) => value.trim()).filter(Boolean) : [];
  const taskKind = options['task-kind'] ?? 'feature';
  let bugfix = null;
  if (options.bugfix !== undefined) {
    try { bugfix = JSON.parse(options.bugfix); } catch { throw usageError('route --bugfix must be a JSON object of booleans.'); }
  }
  const result = planTask(path.resolve(target), { text: options.text, paths, taskKind, bugfix });
  console.log(JSON.stringify(result, null, 2));
  return result;
}

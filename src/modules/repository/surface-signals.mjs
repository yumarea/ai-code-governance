import path from 'node:path';
import { GENERATED_MARKER, LOCAL_OUTPUT_PREFIXES, PACKAGE_ROOT } from '../../constants.mjs';
import { readJson, readText } from '../../adapters/filesystem/index.mjs';
import { clientGovernanceHomeDirectories } from '../../catalogs/index.mjs';

const SIGNAL_KINDS = ['browser-ui', 'node-http', 'file-persistence'];
const REQUIRED_FIELDS = ['id', 'kind', 'source', 'confidence', 'evidenceLevel', 'gaps'];
const PROFILE_IDS = ['http-contract', 'dom-smoke', 'browser-smoke', 'file-recovery'];
const SOURCE_EXTENSIONS = new Set(['.html', '.htm', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts']);
const GOVERNANCE_PREFIXES = ['docs/ai/', '.ai-governance/', ...clientGovernanceHomeDirectories().map((home) => `${home}/`), ...LOCAL_OUTPUT_PREFIXES];

export const SURFACE_VERIFICATION_PATH = 'docs/ai/surface-verification.json';
export const SURFACE_EVIDENCE_MARKER_PREFIX = 'AICG_SURFACE_EVIDENCE ';

const VERIFICATION_PROFILES = Object.freeze([
  { id: 'http-contract', signalIds: ['surface-node-http'], environment: 'node', acceptedScriptPrefixes: ['test:http', 'verify:http', 'test:contract', 'verify:contract'] },
  { id: 'dom-smoke', signalIds: ['surface-browser-ui'], environment: 'node-dom', acceptedScriptPrefixes: ['test:dom', 'verify:dom'] },
  { id: 'browser-smoke', signalIds: ['surface-browser-ui'], environment: 'browser', acceptedScriptPrefixes: ['test:browser', 'verify:browser', 'test:e2e', 'verify:e2e'] },
  { id: 'file-recovery', signalIds: ['surface-file-persistence'], environment: 'node', acceptedScriptPrefixes: ['test:recovery', 'verify:recovery', 'test:persistence', 'verify:persistence'] },
]);

export function surfaceVerificationProfiles(config = {}) {
  return {
    schemaVersion: 1,
    generatedMarker: GENERATED_MARKER,
    profiles: VERIFICATION_PROFILES.map((profile) => ({ ...profile })),
    statuses: ['passed', 'blocked', 'unverified', 'not-applicable'],
    declarationPath: SURFACE_VERIFICATION_PATH,
    markerContract: {
      prefix: SURFACE_EVIDENCE_MARKER_PREFIX,
      schemaVersion: 1,
      requiredFields: ['storyId', 'signalId', 'profileId', 'entrypoint', 'outcome'],
      requiredOutcome: 'passed',
      binding: config.artifactLanguage === 'zh-CN' ? '每个字段必须精确匹配所选已声明用户故事。没有精确匹配的标记时，零退出码不构成端验证证据。' : 'Every field must exactly match the selected declared story. A zero exit without one exact marker is not surface evidence.',
    },
    claimBoundary: config.artifactLanguage === 'zh-CN' ? '配置仅标识安全且属于项目的验证入口，不会将检测到的端视为已支持，也不会执行未声明的命令。' : 'Profiles identify safe project-owned verification entrypoints. They do not make a detected surface supported or execute undeclared commands.',
  };
}

export function validateSurfaceVerificationContract(contract) {
  if (!contract || contract.schemaVersion !== 1) throw new Error('Surface verification contract schemaVersion must be 1.');
  if (!Array.isArray(contract.signalKinds) || SIGNAL_KINDS.some((kind) => !contract.signalKinds.includes(kind))) {
    throw new Error(`Surface verification contract signalKinds must include: ${SIGNAL_KINDS.join(', ')}.`);
  }
  if (!Array.isArray(contract.requiredSignalFields) || REQUIRED_FIELDS.some((field) => !contract.requiredSignalFields.includes(field))) {
    throw new Error(`Surface verification contract requiredSignalFields must include: ${REQUIRED_FIELDS.join(', ')}.`);
  }
  if (!Array.isArray(contract.confidenceLevels) || !['high', 'medium', 'low'].every((level) => contract.confidenceLevels.includes(level))) {
    throw new Error('Surface verification contract confidenceLevels must include high, medium, and low.');
  }
  if (!Array.isArray(contract.evidenceLevels) || contract.evidenceLevels.length !== 1 || contract.evidenceLevels[0] !== 'detected-unverified') {
    throw new Error('Surface verification contract evidenceLevels must contain only detected-unverified.');
  }
  if (!Array.isArray(contract.verificationProfiles) || PROFILE_IDS.some((profile) => !contract.verificationProfiles.includes(profile))) {
    throw new Error(`Surface verification contract verificationProfiles must include: ${PROFILE_IDS.join(', ')}.`);
  }
  return true;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const item of Object.values(value)) deepFreeze(item);
  return value;
}

let cachedSurfaceContract = null;

export function loadSurfaceVerificationContract() {
  if (cachedSurfaceContract) return cachedSurfaceContract;
  const contract = readJson(path.join(PACKAGE_ROOT, 'assets/contracts/surface-verification-contract.json'));
  validateSurfaceVerificationContract(contract);
  cachedSurfaceContract = deepFreeze(contract);
  return cachedSurfaceContract;
}

const STATIC_DOC_PREFIX_PATTERN = /^(?:.+\/)?(?:src\/site|site|docs|javadoc)\//;
const FRONTEND_APP_CONFIG_NAMES = new Set([
  'vite.config.js', 'vite.config.mjs', 'vite.config.ts', 'vite.config.mts',
  'webpack.config.js', 'webpack.config.mjs', 'webpack.config.cjs', 'webpack.config.ts',
  'rollup.config.js', 'rollup.config.mjs', 'rollup.config.ts',
  'next.config.js', 'next.config.mjs', 'next.config.ts',
  'nuxt.config.js', 'nuxt.config.mjs', 'nuxt.config.ts',
  'astro.config.js', 'astro.config.mjs', 'astro.config.ts',
  'svelte.config.js', 'svelte.config.mjs', 'svelte.config.ts',
  'angular.json', 'docusaurus.config.js', 'docusaurus.config.ts',
]);
const FRONTEND_UI_DEP_PATTERN = /^(?:react|react-dom|vue|@angular\/core|svelte|solid-js|preact|lit|next|nuxt|astro|vite|@vitejs\/|webpack|@docusaurus\/|vitepress)$/;

function staticDocPrefix(relative) {
  const match = relative.match(/^((?:.+\/)?(?:src\/site|site|docs|javadoc))\//);
  return match ? `${match[1]}/` : null;
}

function hasFrontendAppEvidenceInDirectory(allFiles, dirPrefix) {
  for (const file of allFiles) {
    if (file.type !== 'file' || !file.relative.startsWith(dirPrefix)) continue;
    if (GOVERNANCE_PREFIXES.some((prefix) => file.relative.startsWith(prefix))) continue;
    const base = path.basename(file.relative);
    const ext = path.extname(base).toLowerCase();
    if (['.jsx', '.tsx', '.vue', '.svelte'].includes(ext)) return true;
    if (FRONTEND_APP_CONFIG_NAMES.has(base)) return true;
    if (file.relative.includes('/.vitepress/')) return true;
    if (base === 'package.json' && file.contentScannable !== false) {
      try {
        const pkg = JSON.parse(readText(file.absolute));
        const deps = [
          ...Object.keys(pkg?.dependencies ?? {}),
          ...Object.keys(pkg?.devDependencies ?? {}),
        ];
        const scripts = Object.keys(pkg?.scripts ?? {});
        if (deps.some((dep) => FRONTEND_UI_DEP_PATTERN.test(dep))
          || scripts.some((name) => /^(?:dev|start|serve|build|preview)$/.test(name))) {
          return true;
        }
      } catch {
        // Unreadable or invalid manifest is not frontend app evidence.
      }
    }
  }
  return false;
}

const INTERACTIVE_HTML_CONTROL_PATTERN = /<(?:input|button|select|textarea|form|dialog)\b/i;
const INLINE_HTML_EVENT_ATTR_PATTERN = /\bon(?:click|input|change|submit|keydown|keyup|pointerdown|pointerup)\s*=\s*["'][^"']+["']/i;
const INTERACTIVE_JS_EVENT_PATTERN = /\baddEventListener\s*\(\s*["'](?:click|input|change|submit|keydown|keyup|pointerdown|pointerup)["']|\.(?:onclick|oninput|onchange|onsubmit|onkeydown|onkeyup)\s*=|\bon(?:click|input|change|submit)\s*=/;

function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ');
}

function resolveReferencedLocalScript(htmlRelative, rawSrc) {
  const cleanSrc = String(rawSrc ?? '').trim().split(/[?#]/)[0].trim();
  if (!cleanSrc || /^(?:https?:|data:|blob:|javascript:|\/\/)/i.test(cleanSrc)) return null;
  if (cleanSrc.startsWith('/')) {
    const normalized = path.posix.normalize(cleanSrc.slice(1));
    return normalized.startsWith('..') ? null : normalized;
  }
  const baseDir = path.posix.dirname(htmlRelative);
  const joined = baseDir === '.' ? cleanSrc : `${baseDir}/${cleanSrc}`;
  const normalized = path.posix.normalize(joined);
  return normalized.startsWith('..') ? null : normalized;
}

function collectInteractiveDocPaths(allFiles, dirPrefix) {
  const allowed = new Set();
  const byRelative = new Map();
  for (const file of allFiles) {
    if (file.type === 'file' && file.contentScannable !== false) {
      byRelative.set(file.relative, file);
    }
  }
  for (const file of allFiles) {
    if (file.type !== 'file' || file.contentScannable === false || !file.relative.startsWith(dirPrefix)) continue;
    if (GOVERNANCE_PREFIXES.some((prefix) => file.relative.startsWith(prefix))) continue;
    const ext = path.extname(file.relative).toLowerCase();
    if (ext !== '.html' && ext !== '.htm') continue;
    let rawHtml;
    try {
      rawHtml = readText(file.absolute);
    } catch {
      continue;
    }
    const cleanHtml = rawHtml.replace(/<!--[\s\S]*?-->/g, ' ');
    if (!INTERACTIVE_HTML_CONTROL_PATTERN.test(cleanHtml)) continue;

    let hasAssociatedInteraction = INLINE_HTML_EVENT_ATTR_PATTERN.test(cleanHtml);
    if (!hasAssociatedInteraction) {
      for (const inlineMatch of cleanHtml.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (INTERACTIVE_JS_EVENT_PATTERN.test(stripJsComments(inlineMatch[1]))) {
          hasAssociatedInteraction = true;
          break;
        }
      }
    }
    const matchedScripts = [];
    for (const srcMatch of cleanHtml.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
      const targetRel = resolveReferencedLocalScript(file.relative, srcMatch[1]);
      if (!targetRel) continue;
      const scriptFile = byRelative.get(targetRel);
      if (!scriptFile) continue;
      try {
        const scriptText = stripJsComments(readText(scriptFile.absolute));
        if (INTERACTIVE_JS_EVENT_PATTERN.test(scriptText)) {
          hasAssociatedInteraction = true;
          matchedScripts.push(targetRel);
        }
      } catch {
        // Ignore unreadable script candidate.
      }
    }
    if (hasAssociatedInteraction) {
      allowed.add(file.relative);
      for (const scriptRel of matchedScripts) allowed.add(scriptRel);
    }
  }
  return allowed;
}

function isStaticDocumentationOrReportFile(relative, allFiles, appRootCache, interactiveDocCache) {
  if (!STATIC_DOC_PREFIX_PATTERN.test(relative)) return false;
  const prefix = staticDocPrefix(relative);
  if (!prefix) return false;
  if (!appRootCache.has(prefix)) {
    appRootCache.set(prefix, hasFrontendAppEvidenceInDirectory(allFiles, prefix));
  }
  if (appRootCache.get(prefix) === true) return false;
  if (!interactiveDocCache.has(prefix)) {
    interactiveDocCache.set(prefix, collectInteractiveDocPaths(allFiles, prefix));
  }
  return !interactiveDocCache.get(prefix).has(relative);
}

function candidateFiles(scan) {
  const appRootCache = new Map();
  const interactiveDocCache = new Map();
  return scan.files.filter((file) => (
    file.type === 'file'
    && file.contentScannable !== false
    && SOURCE_EXTENSIONS.has(path.extname(file.relative).toLowerCase())
    && !GOVERNANCE_PREFIXES.some((prefix) => file.relative.startsWith(prefix))
    && !isStaticDocumentationOrReportFile(file.relative, scan.files, appRootCache, interactiveDocCache)
  ));
}

function contentEvidence(files, matcher) {
  const paths = [];
  for (const file of files) {
    let content;
    try {
      content = readText(file.absolute);
    } catch {
      continue;
    }
    if (matcher(content, file.relative)) paths.push(file.relative);
  }
  return paths.sort((left, right) => left.localeCompare(right)).slice(0, 12);
}

function signal(kind, paths, confidence, suggestedVerificationProfile, gaps) {
  return {
    id: `surface-${kind}`,
    kind,
    source: { type: 'static-repository-evidence', paths },
    confidence,
    evidenceLevel: 'detected-unverified',
    gaps,
    suggestedVerificationProfile,
  };
}

export function detectSurfaceSignals(scan) {
  loadSurfaceVerificationContract();
  const files = candidateFiles(scan);
  const browserPaths = contentEvidence(files, (content, relative) => (
    /\.html?$/i.test(relative)
    || /\b(?:document|window|localStorage|sessionStorage)\s*[.[]/.test(content)
    || /\b(?:createElement|querySelector|getElementById)\s*\(/.test(content)
  ));
  const httpPaths = contentEvidence(files, (content) => (
    /(?:from\s*|require\s*\(\s*)['"](?:node:)?https?['"]/.test(content)
    || /\bcreateServer\s*\(/.test(content)
  ));
  const filePaths = contentEvidence(files, (content) => (
    /(?:from\s*|require\s*\(\s*)['"](?:node:)?fs(?:\/promises)?['"]/.test(content)
  ));
  const signals = [];
  if (browserPaths.length > 0) signals.push(signal('browser-ui', browserPaths, 'high', 'browser-smoke', [
    'DOM interaction and user-story reachability have not been executed.',
    'Browser compatibility and accessibility remain unverified.',
  ]));
  if (httpPaths.length > 0) signals.push(signal('node-http', httpPaths, 'high', 'http-contract', [
    'Listening behavior, routes, authentication, and request limits have not been exercised.',
  ]));
  if (filePaths.length > 0) signals.push(signal('file-persistence', filePaths, 'medium', 'file-recovery', [
    'Durability, locking, concurrent writers, crash recovery, and multi-instance behavior remain unverified.',
  ]));
  return signals;
}

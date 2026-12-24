import { businessMemoryEnabled } from '../memory/index.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { declaredSkillDirectories, loadCompanionSkillsRegistry } from '../../catalogs/index.mjs';

const SAFE_SKILL_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const MAX_SCAN_DEPTH = 3;
const MAX_SCAN_ENTRIES = 512;
const MAX_SKILL_BYTES = 64 * 1024;

export const GLOBAL_SKILL_RELATIVE_DIRS = Object.freeze([
  '.agents/skills',
  '.codex/skills',
  '.claude/skills',
  '.cursor/skills',
  '.gemini/config/skills',
  '.gemini/antigravity/skills',
  '.copilot/skills',
  '.dsh/skills',
]);

function resolveHome({ home = null, env = process.env } = {}) {
  if (typeof home === 'string' && home.trim()) return path.resolve(home.trim());
  const fromEnv = env?.HOME || env?.USERPROFILE;
  if (typeof fromEnv === 'string' && fromEnv.trim()) return path.resolve(fromEnv.trim());
  return path.resolve(os.homedir());
}

function expandTilde(value, homeDir) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return homeDir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Compute ordered local Skill search roots without touching the network.
 * Priority: project canonical -> project client adapters -> configured paths -> user global directories.
 */
export function defaultLocalSkillRoots({ root = null, home = null, env = process.env, extraRoots = [] } = {}) {
  const homeDir = resolveHome({ home, env });
  const candidates = [];

  if (typeof root === 'string' && root.trim()) {
    const projectRoot = path.resolve(root);
    candidates.push({
      path: path.join(projectRoot, 'docs/ai/skills'),
      scope: 'project',
      sourceLabel: 'project:docs/ai/skills',
    });
    for (const dir of declaredSkillDirectories()) {
      candidates.push({
        path: path.join(projectRoot, dir),
        scope: 'project-client',
        sourceLabel: `project:${dir}`,
      });
    }
  }

  const configuredRaw = [];
  if (typeof env?.AICG_SKILL_PATHS === 'string' && env.AICG_SKILL_PATHS.trim()) {
    for (const segment of env.AICG_SKILL_PATHS.split(path.delimiter)) {
      if (segment.trim()) configuredRaw.push(segment.trim());
    }
  }
  if (Array.isArray(extraRoots)) {
    for (const entry of extraRoots) {
      if (typeof entry === 'string' && entry.trim()) configuredRaw.push(entry.trim());
    }
  }
  for (const raw of configuredRaw) {
    const expanded = expandTilde(raw, homeDir);
    if (!expanded) continue;
    const resolved = typeof root === 'string' && root.trim() && !path.isAbsolute(expanded)
      ? path.resolve(root, expanded)
      : path.resolve(expanded);
    candidates.push({
      path: resolved,
      scope: 'configured',
      sourceLabel: `configured:${raw}`,
    });
  }

  if (env?.AICG_DISABLE_GLOBAL_SKILL_DISCOVERY !== '1') {
    for (const relative of GLOBAL_SKILL_RELATIVE_DIRS) {
      candidates.push({
        path: path.join(homeDir, relative),
        scope: 'user-global',
        sourceLabel: `global:~/${relative}`,
      });
    }
  }

  const seen = new Set();
  const deduped = [];
  for (const item of candidates) {
    const key = path.normalize(item.path);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ ...item, path: key });
  }
  return deduped;
}

function unquoteScalar(raw) {
  const text = raw.trim();
  if (!text) return '';
  if (text.startsWith('"')) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, text.endsWith('"') ? -1 : undefined);
    }
  }
  if (text.startsWith("'")) {
    return text.slice(1, text.endsWith("'") ? -1 : undefined).replaceAll("''", "'");
  }
  return text;
}

function parseListValue(raw) {
  if (Array.isArray(raw)) return raw.map((item) => String(item).trim()).filter(Boolean);
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      return trimmed.slice(1, -1).split(',').map((item) => unquoteScalar(item)).filter(Boolean);
    }
  }
  return trimmed.split(',').map((item) => unquoteScalar(item)).filter(Boolean);
}

/**
 * Tolerantly parse YAML frontmatter from a local SKILL.md without throwing on unknown
 * third-party metadata fields.
 */
export function parseLocalSkillFrontmatter(content) {
  if (typeof content !== 'string') return {};
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  const lines = match[1].split(/\r?\n/);
  const values = {};

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const header = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!header) continue;
    const [, key, raw] = header;
    const value = raw.trim();
    if (/^[>|][+-]?$/.test(value)) {
      const folded = value.startsWith('>');
      const block = [];
      let blockIndent = null;
      while (index + 1 < lines.length && (/^\s+/.test(lines[index + 1]) || lines[index + 1] === '')) {
        index += 1;
        const nextLine = lines[index];
        if (!nextLine.trim()) {
          block.push('');
          continue;
        }
        const indent = nextLine.match(/^\s+/)[0].length;
        blockIndent ??= indent;
        block.push(nextLine.slice(Math.min(indent, blockIndent)));
      }
      const joined = folded
        ? block.join('\n').replace(/([^\n])\n(?=[^\n])/g, '$1 ').replace(/\s+/g, ' ').trim()
        : block.join('\n').trim();
      values[key] = joined;
      continue;
    }
    if (!value) {
      const listItems = [];
      let lookahead = index + 1;
      while (lookahead < lines.length) {
        const nextLine = lines[lookahead];
        if (!nextLine.trim() || /^\s*#/.test(nextLine)) {
          lookahead += 1;
          continue;
        }
        const itemMatch = nextLine.match(/^\s+-\s+(.+)$/);
        if (itemMatch) {
          listItems.push(unquoteScalar(itemMatch[1]));
          index = lookahead;
          lookahead += 1;
          continue;
        }
        if (/^\s+/.test(nextLine)) {
          // Nested YAML map (e.g. metadata:); skip safely without failing.
          index = lookahead;
          lookahead += 1;
          continue;
        }
        break;
      }
      values[key] = listItems.length > 0 ? listItems : '';
      continue;
    }
    values[key] = unquoteScalar(value);
  }

  const name = typeof values.name === 'string' ? values.name.trim() : '';
  const description = typeof values.description === 'string' ? values.description.trim().slice(0, 1024) : '';
  const version = typeof values.version === 'string' && values.version.trim() && !/[\r\n\0]/.test(values.version)
    ? values.version.trim()
    : 'unverified';
  const capabilities = parseListValue(values.capabilities).filter((item) => SAFE_SKILL_ID.test(item));
  const permissions = parseListValue(values.permissions).filter((item) => SAFE_SKILL_ID.test(item));

  return { name, description, version, capabilities, permissions };
}

function readBoundedSkillText(filePath, { allowSymlinks }) {
  const lstat = fs.lstatSync(filePath);
  if (!allowSymlinks && lstat.isSymbolicLink()) return null;
  const stat = allowSymlinks ? fs.statSync(filePath) : lstat;
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SKILL_BYTES) return null;
  const bytes = fs.readFileSync(filePath);
  if (bytes.length > MAX_SKILL_BYTES) return null;
  const content = bytes.toString('utf8');
  if (!Buffer.from(content, 'utf8').equals(bytes)) return null;
  return content;
}

function scanSkillRoot(rootSpec) {
  const allowSymlinks = rootSpec.scope === 'user-global' || rootSpec.scope === 'configured';
  let rootLstat;
  try {
    rootLstat = fs.lstatSync(rootSpec.path);
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : 'unreadable', entries: [] };
  }
  if (!allowSymlinks && rootLstat.isSymbolicLink()) {
    return { status: 'unreadable', entries: [] };
  }
  let rootStat;
  try {
    rootStat = allowSymlinks ? fs.statSync(rootSpec.path) : rootLstat;
  } catch {
    return { status: 'unreadable', entries: [] };
  }
  if (!rootStat.isDirectory()) {
    return { status: 'unreadable', entries: [] };
  }

  const entries = [];
  const visitedRealDirs = new Set();
  let visitedCount = 0;

  const walk = (dirPath, depth) => {
    if (depth > MAX_SCAN_DEPTH || visitedCount >= MAX_SCAN_ENTRIES) return;
    if (allowSymlinks) {
      let realDir;
      try {
        realDir = fs.realpathSync(dirPath);
      } catch {
        return;
      }
      if (visitedRealDirs.has(realDir)) return;
      visitedRealDirs.add(realDir);
    }

    if (depth >= 1) {
      const skillFilePath = path.join(dirPath, 'SKILL.md');
      let skillLstat = null;
      try {
        skillLstat = fs.lstatSync(skillFilePath);
      } catch {
        skillLstat = null;
      }
      if (skillLstat) {
        if (!allowSymlinks && skillLstat.isSymbolicLink()) return;
        let skillStat = skillLstat;
        if (allowSymlinks && skillLstat.isSymbolicLink()) {
          try {
            skillStat = fs.statSync(skillFilePath);
          } catch {
            skillStat = null;
          }
        }
        if (skillStat?.isFile()) {
          let content = null;
          try {
            content = readBoundedSkillText(skillFilePath, { allowSymlinks });
          } catch {
            content = null;
          }
          if (content) {
            const meta = parseLocalSkillFrontmatter(content);
            const dirName = path.basename(dirPath);
            const id = SAFE_SKILL_ID.test(meta.name) ? meta.name : SAFE_SKILL_ID.test(dirName) ? dirName : null;
            if (id) {
              entries.push({
                id,
                name: meta.name || id,
                description: meta.description || '',
                version: meta.version || 'unverified',
                capabilities: meta.capabilities.length > 0 ? meta.capabilities : [id],
                permissions: meta.permissions,
                entryPath: skillFilePath,
                directory: dirPath,
                scope: rootSpec.scope,
                sourceLabel: rootSpec.sourceLabel,
              });
            }
          }
          // A directory containing SKILL.md is a leaf Skill; never recurse into its internal repo/test trees.
          return;
        }
      }
    }

    let dirEntries;
    try {
      dirEntries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch {
      return;
    }

    for (const dirEntry of dirEntries) {
      if (visitedCount >= MAX_SCAN_ENTRIES) break;
      if (dirEntry.name.startsWith('.') || dirEntry.name === 'node_modules') continue;
      visitedCount += 1;
      const fullPath = path.join(dirPath, dirEntry.name);

      if (dirEntry.isSymbolicLink() && !allowSymlinks) continue;

      let targetStat;
      try {
        targetStat = allowSymlinks ? fs.statSync(fullPath) : fs.lstatSync(fullPath);
      } catch {
        continue;
      }

      if (targetStat.isDirectory()) {
        // Skip internal project-conventions scratch candidates that are not standalone skills.
        if (rootSpec.scope === 'project' && depth === 0 && dirEntry.name === 'project-conventions') continue;
        walk(fullPath, depth + 1);
      }
    }
  };

  walk(rootSpec.path, 0);
  return { status: 'available', entries };
}

/**
 * Dynamically discover locally installed Skills across project directories, explicit paths,
 * and mainstream client user-global directories. Never reads or executes scripts.
 */
export function discoverLocalSkills({ root = null, home = null, env = process.env, extraRoots = [] } = {}) {
  const companionRegistry = loadCompanionSkillsRegistry();
  const companionsById = new Map(companionRegistry.skills.map((item) => [item.id, item]));
  const roots = defaultLocalSkillRoots({ root, home, env, extraRoots });

  const scannedRoots = [];
  const discoveredById = new Map();

  for (const rootSpec of roots) {
    const result = scanSkillRoot(rootSpec);
    scannedRoots.push({
      path: rootSpec.path,
      scope: rootSpec.scope,
      sourceLabel: rootSpec.sourceLabel,
      status: result.status,
    });
    for (const item of result.entries) {
      const existing = discoveredById.get(item.id);
      if (!existing) {
        const companion = companionsById.get(item.id) ?? null;
        discoveredById.set(item.id, {
          ...item,
          capabilities: companion && item.capabilities.length === 1 && item.capabilities[0] === item.id
            ? [...companion.capabilities]
            : item.capabilities,
          knownCompanion: Boolean(companion),
          repository: companion?.repository ?? null,
          routeProfiles: companion ? [...companion.routeProfiles] : [],
          alternateLocations: [],
        });
      } else if (existing.entryPath !== item.entryPath) {
        existing.alternateLocations.push({
          entryPath: item.entryPath,
          scope: item.scope,
          sourceLabel: item.sourceLabel,
        });
      }
    }
  }

  const skills = [...discoveredById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const companions = companionRegistry.skills.map((entry) => {
    const found = discoveredById.get(entry.id) ?? null;
    return {
      id: entry.id,
      status: found ? 'available' : 'not-installed',
      when: entry.when,
      repository: entry.repository,
      routeProfiles: [...entry.routeProfiles],
      capabilities: [...entry.capabilities],
      permissions: [...entry.permissions],
      externalDependencies: [...entry.externalDependencies],
      labels: structuredClone(entry.labels),
      descriptions: structuredClone(entry.descriptions),
      entryPath: found?.entryPath ?? null,
      directory: found?.directory ?? null,
      scope: found?.scope ?? null,
      sourceLabel: found?.sourceLabel ?? null,
    };
  });

  return {
    schemaVersion: 1,
    discoveredCount: skills.length,
    skills,
    companions,
    scannedRoots,
  };
}

/** Find a single locally installed Skill by ID using standard discovery priority. */
export function findLocalSkill(skillId, options = {}) {
  if (typeof skillId !== 'string' || !SAFE_SKILL_ID.test(skillId)) return null;
  return discoverLocalSkills(options).skills.find((entry) => entry.id === skillId) ?? null;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMatchesToken(text, token) {
  if (!text || !token) return false;
  const normalized = token.replaceAll('-', '[\\s_-]+');
  return new RegExp(`(?:^|[^A-Za-z0-9])${normalized}(?:$|[^A-Za-z0-9])`, 'i').test(text)
    || text.toLowerCase().includes(token.toLowerCase());
}

function explicitlySolo(source) {
  return /\b(?:work\s+solo|solo(?:\s+mode|\s+only)?|single[-\s]?agent|no\s+(?:subagents?|task-team|team|delegation)|do\s+not\s+delegate|without\s+(?:subagents?|team|delegation))\b|(?:不要|无需|不用|别|禁止)\s*(?:组队|子智能体|子代理|委派|分派|多\s*agent)|单干|我自己(?:来|改)|(?:单独|独自|单人)(?:完成|执行|处理|开发)/i.test(source);
}

export function resolveTaskExecutionMode({
  level = 'L0',
  text = '',
  taskText = '',
  paths = [],
  assessment = null,
} = {}) {
  const source = String(text || taskText || '');
  if (explicitlySolo(source)) {
    return {
      mode: 'solo',
      defaultLoop: 'single-agent-shared-context',
      reason: 'Explicit solo or negated delegation directive takes precedence without lowering taskLevel or required independent verification gates.',
    };
  }
  const metaCommandMention = /\bteam\s+(?:command|flag|cli|option|help|subcommand)\b|team\s*命令|解释\s*team/i.test(source);
  const explicitTeam = !metaCommandMention && (
    /\b(?:task-team|use\s+subagents?|spawn\s+subagents?|delegate\s+to|independent\s+review|team\s+execution)\b|^组队[:：\s]|(?:请|用|使用|启动)?组队(?:执行|评审|完成|分析|开发)?|子智能体|子代理|独立(?:子智能体|子代理)?(?:评审|复核|验收)/i.test(source)
  );
  if (explicitTeam) {
    return {
      mode: 'team',
      defaultLoop: 'single-loop-with-isolated-subagents',
      reason: 'Explicit team execution, delegation, or independent fresh-context review requested.',
    };
  }
  if (automaticTeamScope({ level, paths, assessment })) {
    return {
      mode: 'auto',
      defaultLoop: 'single-agent-shared-context',
      reason: 'Keep exploration, planning, and coupled edits in one shared main loop; offload parallel slices or fresh-context review only when beneficial.',
    };
  }
  if (requestsDeliveryDirection(source)) {
    return {
      mode: 'auto',
      defaultLoop: 'single-agent-shared-context',
      reason: 'Coordinate rounds in the main thread. Use only available workers within the requested scope.',
    };
  }
  return {
    mode: 'solo',
    defaultLoop: 'single-agent-shared-context',
    reason: 'Single-loop shared context avoids lossy subagent handoffs for bounded work.',
  };
}

function automaticTeamScope({ level, paths, assessment }) {
  const multiScope = ['multi-module', 'multi-surface'].includes(assessment?.scope)
    || (Array.isArray(paths) && paths.length >= 3)
    || level === 'L3';
  return multiScope && assessment?.intent !== 'read-only' && level !== 'L0';
}

// These are discovery hints. Only the host can verify earlier rounds and choose a worker.
const DIRECTION_EXCLUSIONS = [
  /(?:别|不要|不用|无需|禁止|取消|不再)\s*(?:再|你来)?(?:使用|调用|启用|启动|用|让你|你来)?\s*(?:[$/]?delivery-director|盯|当监工|监督|指挥)/i,
  /\b(?:do not|don't|never|without|no)\s+(?:use\s+)?(?:[$/]?delivery-director|supervis\w*|oversee)\b/i,
  /(?:只讨论|仅讨论|只点评|仅点评|只解释|只问|不要开始|不启动监督)|(?:点评|评价).{0,32}(?:指挥|监督|方式|delivery-director)/i,
  /分析.{0,24}(?:指挥|监督).{0,6}(?:方式|模式|方法|利弊)|(?:介绍|解释|安装|配置|接入|评审|怎么用|如何使用).{0,18}delivery-director/i,
  /delivery-director.{0,18}(?:加入到|怎么用|是什么|如何使用|安装方法)|\b(?:explain|install|review|critique|what is|how to use)\b.{0,24}(?:delivery-director|supervision)/i,
];
const DIRECTION_SIGNALS = [
  /(?:^|[^\w-])delivery-director(?![\w-])/i,
  /你来盯|你盯着|当监工|盯紧做|留个底.{0,8}别改坏|每轮.{0,16}前后对比/,
  /(?:你来带|指挥|监督|督促).{0,18}(?:另一个对话|另一个工具|agent|codex|antigravity)/i,
  /\b(?:supervise|oversee|direct)\s+(?:(?:this|that|the|another|an?)\s+)?(?:agent|thread|conversation|tool|codex|antigravity)\b/i,
  /\b(?:supervise|oversee)\b.{0,36}\b(?:round by round|before-after check)\b/i,
];

function requestsDeliveryDirection(text) {
  return !explicitlySolo(text) && DIRECTION_SIGNALS.some((pattern) => pattern.test(text))
    && !DIRECTION_EXCLUSIONS.some((pattern) => pattern.test(text));
}

const COMPANION_MATCHERS = [
  {
    id: 'delivery-director',
    match: ({ text }) => requestsDeliveryDirection(text),
    reason: 'Explicit multi-round supervision or handoff request. Check acknowledgements and verify progress before advancing.',
  },
  {
    id: 'task-team',
    match: ({ level, text, paths, assessment }) => {
      const execution = resolveTaskExecutionMode({ level, text, paths, assessment });
      return execution.mode === 'team' || (execution.mode === 'auto' && automaticTeamScope({ level, paths, assessment }));
    },
    reason: 'Multi-module/high-consequence scope or explicit team/independent-review signal.',
  },
  {
    id: 'professional-testing',
    match: ({ level, text }) => ['L1.5', 'L2', 'L3'].includes(level)
      || /\b(?:test|testing|qa|spec)\b|测试/i.test(text),
    reason: 'Change requires structured test planning and verification evidence.',
  },
  {
    id: 'project-memory',
    match: ({ level, text }) => ['L2', 'L3'].includes(level)
      || /\bmemory\b|记忆/i.test(text),
    reason: 'Behavior change may affect repository behavioral memory.',
  },
  {
    id: 'brownfield-onboarding',
    match: ({ level, text, lifecycle }) => lifecycle === 'existing'
      && (level === 'L3' || /\b(?:onboard|understand|brownfield)\b|存量|接管|理解/i.test(text)),
    reason: 'Existing repository requires unit-by-unit source-backed onboarding.',
  },
  {
    id: 'skill-authoring',
    match: ({ text, paths }) => paths.some((relative) => /(?:^|\/)skills\/|\/SKILL\.md$/i.test(relative))
      || /\bskill\b|编写\s*skill/i.test(text),
    reason: 'Task touches or requests Skill authoring or auditing.',
  },
  {
    id: 'release-acceptance',
    match: ({ text, assessment }) => (assessment?.riskDomains ?? []).includes('deployment')
      || /\b(?:release|deploy)\b|发版|发布|验收/i.test(text),
    reason: 'Task involves release readiness, deployment, or acceptance gating.',
  },
  {
    id: 'next-ai-draw-io',
    match: ({ text, paths }) => paths.some((relative) => /\.drawio$/i.test(relative))
      || /\b(?:drawio|draw\.io|diagram|architecture diagram)\b|架构图|流程图|画图/i.test(text),
    reason: 'Task requests or touches editable architecture/flow diagrams.',
  },
];

/**
 * Recommend installed local Skills (both known companions and arbitrary third-party Skills)
 * for a routed task, and report missing relevant companions without failing or fetching.
 */
export function recommendLocalSkillsForTask({
  localSkills,
  config,
  level = 'L0',
  text = '',
  paths = [],
  lifecycle = 'greenfield',
  assessment = null,
} = {}) {
  const discovery = localSkills ?? { discoveredCount: 0, skills: [], companions: [] };
  const installedById = new Map((discovery.skills ?? []).map((item) => [item.id, item]));
  const companionsById = new Map((discovery.companions ?? []).map((item) => [item.id, item]));
  const recommended = [];
  const missingCompanions = [];
  const matchedIds = new Set(businessMemoryEnabled(config) ? [] : ['project-memory']);

  for (const rule of COMPANION_MATCHERS) {
    if (matchedIds.has(rule.id)) continue;
    if (!rule.match({ level, text, paths, lifecycle, assessment })) continue;
    matchedIds.add(rule.id);
    const installed = installedById.get(rule.id);
    if (installed) {
      recommended.push({
        id: installed.id,
        entryPath: installed.entryPath,
        directory: installed.directory,
        scope: installed.scope,
        sourceLabel: installed.sourceLabel,
        reason: rule.reason,
        knownCompanion: true,
      });
    } else {
      const meta = companionsById.get(rule.id);
      if (meta) {
        missingCompanions.push({
          id: meta.id,
          repository: meta.repository,
          reason: rule.reason,
          installHint: `Install independently from ${meta.repository} into ~/.agents/skills/${meta.id} (or your client's Skills directory).`,
        });
      }
    }
  }

  // Match any arbitrary third-party locally installed Skill by id or declared capability.
  for (const skill of discovery.skills ?? []) {
    if (matchedIds.has(skill.id) || skill.knownCompanion) continue;
    const tokens = [skill.id, ...(skill.capabilities ?? [])];
    const matchedToken = tokens.find((token) => token.length >= 3 && textMatchesToken(text, token))
      ?? (paths.some((relative) => new RegExp(`(^|[/_-])${escapeRegExp(skill.id)}([/_.-]|$)`, 'i').test(relative)) ? skill.id : null);
    if (!matchedToken) continue;
    matchedIds.add(skill.id);
    recommended.push({
      id: skill.id,
      entryPath: skill.entryPath,
      directory: skill.directory,
      scope: skill.scope,
      sourceLabel: skill.sourceLabel,
      reason: `Matches local Skill capability/token "${matchedToken}".`,
      knownCompanion: false,
    });
  }

  return {
    status: 'discovered',
    availableCount: discovery.discoveredCount ?? (discovery.skills?.length ?? 0),
    availableIds: (discovery.skills ?? []).map((item) => item.id),
    recommended,
    missingCompanions,
  };
}

import { assessOwnerDecisions } from './owner-decisions.mjs';

const UNRESOLVED = /(?:待定|未定|不确定|还没定|没想好|推荐|倾向|候选|请比较|建议|考虑|可选|选项|都行|或|还是|\b(?:or|either|maybe|recommend|suggest|prefer|consider|options?|alternatives?|undecided|unspecified|versus|vs)\b)/i;
const DO_NOT_USE = /(?:不要|不用|不采用|不使用|不沿用|不需要|无需|无须|不想|别用|排除|\b(?:do not|don't|never|avoid|without|no)\b)/i;
const INPUT_CLAUSE = /[。！？!?；;\n]+|\.(?=\s|$)|[,，]\s*(?=(?:前端|后端|数据库|存储|视觉风格|布局|主题|风格|采用|使用|沿用|指定|不需要|不要|无需|for the|for storage|the backend|the frontend|frontend|backend|database|use\b|using\b|without\b|no\b|do not\b))|\s+(?=without\s)|\s*\b(?:but|however)\s+|但(?:是)?/i;
const INTENT_TO_SET_STACK = /(?:技术栈|(?:前端|后端|数据库|存储)\s*(?:[:：]|用|为)|采用|使用|沿用|指定|基于|用\s*[a-z]|\b(?:stack|use|using|with|powered by|run on|built on)\b|\b(?:frontend|backend|database|storage)\s*:)/i;
const DELEGATED = /(?:由你决定|由你选|你来定|交给你|由助手决定|\b(?:you decide|your choice|up to you|choose for me|agent decides)\b)/i;

const VISUAL_DIMENSIONS = {
  style: [
    /(?:视觉风格|界面风格|视觉方向|风格|主题)\s*[:：]\s*([^,，]+)/,
    /(?:按(?:照)?|采用|使用|指定|沿用|保留|统一用|走|做成)\s*((?:(?!布局|并(?:做|给|出|提供)|再(?:做|给|出|提供))[^,，]){1,72}?)\s*(?:的)?(?:风格|主题|风)(?=\s*(?:来|设计|制作|实现|开发|做|[,，]|$))/,
    /\b(?:visual style|theme)\s*:\s*([^,]+)/i,
    /\b(?:in|use|using|follow|keep)\s+(?:the\s+|a\s+|an\s+)?([^,]{1,72}?)\s+(?:visual style|style|theme)(?=\s*(?:[,，]|with\b|for\b|and\b|$))/i,
  ],
  layout: [
    /(?:首页|主屏|页面)?布局\s*[:：]\s*([^,，]+)/,
    /(?:按(?:照)?|采用|使用|指定|沿用|保留|统一用|选定|选)\s*([^,，]{1,72}?)\s*(?:的)?布局(?=\s*(?:并|再|来|设计|制作|实现|开发|[,，]|$))/,
    /\blayout\s*:\s*([^,]+)/i,
    /\b(?:use|using|follow|keep)\s+(?:the\s+|a\s+)?([^,]{1,72}?)\s+layout(?=\s*(?:[,，]|$))/i,
  ],
};

const NOT_A_DIRECTION = /^(?:[-?？]+|无|开放|待选|默认|现有|existing|current|default|open|tbd|any)$/i;
const FRONTEND = /\b(?:react(?! native)|next(?:\.js)?|vue(?:\.js)?|nuxt|svelte|angular|astro|vanilla\s+(?:js|html)|html\s*(?:\/|\+|and|与)?\s*css)\b/i;
const MOBILE = /(?:\b(?:flutter|react native|swiftui|swift|kotlin|jetpack compose|capacitor|ionic)\b|原生开发)/i;
const DESKTOP = /\b(?:electron|tauri|qt|wpf|winui|appkit|swiftui|flutter)\b/i;
const BACKEND = /\b(?:node(?:\.js)?|nestjs|fastify|express(?:\.js)?|python|flask|fastapi|django|java|spring(?:\s+boot)?|go(?:lang)?|rust|dotnet|asp\.net|ruby|rails|php|laravel|deno|bun)\b|\.net\b/i;
const DATABASE = /\b(?:sqlite|postgres(?:ql)?|mysql|mariadb|mongodb|documentdb|dynamodb|firestore|sql\s+server|oracle|duckdb|supabase|cockroachdb)\b/i;
const PERSISTENCE = /(?:数据(?:库|持久化)|持久(?:化|保存)|(?:保存|存储)(?:记录|数据)|(?:记录|数据)(?:保存|存储)|离线保存|\b(?:database|persistence|persist\w*|store records|save records|local storage|offline storage)\b)/i;
const MOBILE_SURFACE = /(?:手机端|移动端|移动应用|\b(?:mobile(?: app)?|ios|android)\b)/i;
const DESKTOP_SURFACE = /(?:桌面端|桌面应用|\bdesktop (?:app|client)\b)/i;
const WEB_SURFACE = /(?:网站|网页|web\s*版|\b(?:web(?:\s*(?:app|client|version|site))?|website|browser)\b)|(?:^|\/)(?:web|frontend)(?:\/|$)/i;
const MINI_PROGRAM_SURFACE = /(?:小程序|\bmini(?:\s*|-)(?:app|program)\b)/i;
const BACKEND_SURFACE = /(?:后端|服务端|独立服务|\b(?:backend|server(?:-side)?|api)\b)/i;
const DATABASE_PATH = /(?:^|\/)(?:database|db|migrations|schema)(?:\/|$)/i;
const ALTERNATIVES = /(?:或|还是|二选一|\b(?:or|versus|vs)\b)/i;
const BUILD = /(?:开发|实现|创建|搭建|新建|做(?:一[个款套]|个)|\b(?:build|create|implement|develop)\b)/i;

function clearClauses(text) {
  return text.split(INPUT_CLAUSE).filter((clause) => !UNRESOLVED.test(clause) && !DO_NOT_USE.test(clause));
}

function delegated(clauses, area) {
  return clauses.some((clause) => area.test(clause) && DELEGATED.test(clause));
}

export function homepageDirection(text, config = {}) {
  const clauses = [...(config.domainConstraints ?? []).flatMap(clearClauses), ...clearClauses(text)];
  return Object.fromEntries(Object.entries(VISUAL_DIMENSIONS).map(([axis, patterns]) => {
    const area = axis === 'style' ? /风格|主题|\b(?:style|theme)\b/i : /布局|\blayout\b/i;
    for (const clause of [...clauses].reverse()) {
      if (area.test(clause) && DELEGATED.test(clause)) return [axis, { status: 'delegated' }];
      const value = patterns.map((pattern) => pattern.exec(clause)?.[1]?.trim().replace(/^(?:改为|改成|更新为|设为)\s*/, '').trim())
        .find((candidate) => candidate && !NOT_A_DIRECTION.test(candidate));
      if (value) return [axis, { status: 'fixed', value }];
    }
    return [axis, { status: 'open' }];
  }));
}

function decision(id, zh, question, options) {
  return { id, question: question[zh ? 1 : 0], options: options.map(([key, label, en, cn]) => ({ id: key, label, tradeoff: zh ? cn : en })) };
}

/** Bootstrap only decisions whose applicability is supported by the request or paths. */
export function projectTechnologyChoices({ text, paths, config, ui, greenfield, platform = null }) {
  if (!greenfield || !BUILD.test(text)) return [];
  const zh = config.interactionLanguage === 'zh-CN' || (!config.interactionLanguage && /[\u3400-\u9fff]/.test(text));
  const clauses = text.split(INPUT_CLAUSE);
  const excluded = clauses.filter((clause) => DO_NOT_USE.test(clause));
  const input = [...clauses.filter((clause) => !DO_NOT_USE.test(clause)), ...paths].join(' ');
  const delegateStack = delegated(clauses, /技术栈|\bstack\b/i);
  if (delegateStack) return [];
  const constraints = [...clearClauses(text).filter((clause) => INTENT_TO_SET_STACK.test(clause)),
    ...(config.domainConstraints ?? []).flatMap(clearClauses)].join('\n');
  const stacks = config.stacks ?? [];
  const mobile = platform === 'mobile' || MOBILE_SURFACE.test(input);
  const desktop = platform === 'desktop' || DESKTOP_SURFACE.test(input);
  const web = platform === 'web' || WEB_SURFACE.test(input);
  const decisions = [];
  const excludesLayer = (area, technology) => excluded.some((clause) => area.test(clause) && !technology.test(clause));
  const add = (entry, technology = null, aliases = {}) => {
    if (!technology) {
      decisions.push(entry);
      return;
    }
    const names = (clause) => (clause.match(new RegExp(technology.source, 'gi')) ?? [])
      .map((name) => name.toLowerCase()).map((name) => aliases[name] ?? name);
    const forbidden = new Set(excluded.flatMap(names));
    const shortlist = clauses.find((clause) => !DO_NOT_USE.test(clause) && ALTERNATIVES.test(clause) && new Set(names(clause)).size > 1);
    const requested = shortlist ? new Set(names(shortlist)) : null;
    // Let the task agent explain specific candidates outside this built-in list.
    if (requested && [...requested].some((id) => !entry.options.some((option) => option.id === id))) return;
    const options = entry.options.filter(({ id }) => !forbidden.has(id) && (!requested || requested.has(id)));
    if (options.length > 1) decisions.push({ ...entry, options });
  };

  if (ui && web && !delegated(clauses, /前端|\bfrontend\b/i) && !stacks.some((stack) => /^frontend-(?!mobile)/.test(stack)) && !FRONTEND.test(constraints)) {
    add(decision('frontend-stack', zh, ['Which web frontend stack should the project use?', 'Web 前端采用哪种技术？'], [
      ['react', 'React', 'Broad component ecosystem. The team needs to set common routing and state conventions.', '组件生态广，需要统一路由和状态管理约定。'],
      ['vue', 'Vue', 'Integrated single-file components and conventional tooling. Team familiarity matters for maintenance.', '单文件组件和配套工具集中，后期维护取决于团队熟悉度。'],
      ['svelte', 'Svelte', 'Compact component syntax and compiler-driven updates. Confirm availability of the libraries the project needs.', '组件写法简洁，由编译器处理更新，需要确认项目所需的第三方组件。'],
    ]), FRONTEND, { 'vue.js': 'vue' });
  }
  if (ui && mobile && !delegated(clauses, MOBILE_SURFACE) && !MOBILE.test(constraints)) {
    add(decision('mobile-stack', zh, ['How should the mobile app be built?', '移动端采用哪种开发方式？'], [
      ['native', zh ? '原生开发' : 'Native', 'Strong platform integration. Supporting both iOS and Android takes separate platform work.', '系统能力集成直接，同时支持 iOS 和 Android 需要分别维护。'],
      ['flutter', 'Flutter', 'Shares a Dart UI codebase. Platform features still need native bridges where required.', '可共享 Dart 界面代码，部分系统能力仍需原生桥接。'],
      ['react-native', 'React Native', 'Shares React and TypeScript skills. Native modules still need platform-specific verification.', '可复用 React 和 TypeScript 经验，原生模块仍需分平台验证。'],
    ]), MOBILE, { 'react native': 'react-native', '原生开发': 'native' });
  }
  if (ui && desktop && !delegated(clauses, DESKTOP_SURFACE) && !DESKTOP.test(constraints)) {
    add(decision('desktop-stack', zh, ['Which desktop approach fits the app?', '桌面端采用哪种开发方式？'], [
      ['electron', 'Electron', 'Reuse web UI skills and a consistent bundled runtime. Installation size is higher.', '复用 Web 界面和统一的运行时，安装包通常更大。'],
      ['tauri', 'Tauri', 'Reuse a web UI with the system WebView. Native integration requires additional Rust and platform expertise.', '用系统 WebView 运行 Web 界面，原生集成需要 Rust 和平台经验。'],
    ]), DESKTOP);
  }
  if (ui && !web && !mobile && !desktop && !MINI_PROGRAM_SURFACE.test(input) && !stacks.some((stack) => stack.startsWith('frontend-'))
    && ![FRONTEND, MOBILE, DESKTOP].some((pattern) => pattern.test(constraints))) {
    add(decision('target-platform', zh, ['Where should users first use the app?', '首版应用在哪个平台使用？'], [
      ['web', zh ? '浏览器' : 'Browser', 'Open a link without installation. Local device and background capabilities depend on the browser.', '打开链接即可使用，本机设备和后台能力受浏览器限制。'],
      ['mobile', zh ? '手机端' : 'Mobile', 'Better fit for phone-first use and platform capabilities. Requires mobile distribution and device testing.', '适合主要在手机上使用，可接入移动系统能力，需要分发和真机测试。'],
      ['desktop', zh ? '桌面端' : 'Desktop', 'Fits desktop-heavy work and local integration. Requires per-platform packaging and updates.', '适合长时间桌面操作与本机集成，需要按操作系统打包和更新。'],
    ]));
  }
  if (BACKEND_SURFACE.test(input) && !excludesLayer(BACKEND_SURFACE, BACKEND)
    && !delegated(clauses, BACKEND_SURFACE) && !stacks.some((stack) => stack.startsWith('backend-')) && !BACKEND.test(constraints)) {
    add(decision('backend-stack', zh, ['Which backend stack should the project use?', '后端采用哪种技术？'], [
      ['node', 'Node.js', 'Share JavaScript or TypeScript across layers. CPU-heavy jobs need a separate execution strategy.', '可在前后端共用 JavaScript 或 TypeScript，计算密集型任务需单独安排。'],
      ['python', 'Python', 'Fits existing Python data or automation code. Teams using TypeScript also maintain a separate runtime.', '适合复用已有 Python 数据处理或自动化代码，搭配 TypeScript 时需要维护两套运行环境。'],
      ['java', 'Java', 'Fits teams with JVM infrastructure and conventions. It adds a separate build and deployment toolchain.', '适合已有 JVM 基建和开发规范的团队，需要一套独立的构建部署工具链。'],
    ]), BACKEND, { 'node.js': 'node' });
  }
  if ((PERSISTENCE.test(input) || paths.some((relative) => DATABASE_PATH.test(relative)))
    && !excludesLayer(PERSISTENCE, DATABASE) && !delegated(clauses, PERSISTENCE) && !DATABASE.test(constraints)) {
    add(decision('database', zh, ['Where should the application persist its records?', '应用数据采用什么存储？'], [
      ['sqlite', 'SQLite', 'Simple for local or single-instance use. Shared multi-instance writes need a different design.', '本地或单实例维护简单，多实例共享写入需要其他设计。'],
      ['postgresql', 'PostgreSQL', 'Supports relationships, transactions and reporting. Requires a database service.', '适合关联数据、事务和统计，需要数据库服务。'],
      ['mongodb', 'MongoDB', 'Fits document-shaped records. Cross-entity integrity and reporting need explicit design.', '适合按文档组织的记录，跨实体一致性和统计需要专门设计。'],
    ]), DATABASE, { postgres: 'postgresql' });
  }
  return decisions;
}

/** Expose platform-specific decisions only after a platform was explicitly selected. */
export function assessDeliveryOwnerDecisions(root, scope, delivery) {
  const proposed = delivery.ownerDecisionProposals ?? [];
  const review = assessOwnerDecisions(root, { scope, proposed });
  const platform = review.decisions.find(({ id }) => id === 'target-platform')?.selection?.choice;
  const followups = platform ? delivery.ownerDecisionFollowups?.[platform] : null;
  if (!followups?.length) return { review, proposed };
  const active = [...proposed, ...followups];
  return { review: assessOwnerDecisions(root, { scope, proposed: active }), proposed: active };
}

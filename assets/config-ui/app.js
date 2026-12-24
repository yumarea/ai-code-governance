import { translateConfiguration } from './locale.mjs';
import { initTelemetryFrame } from './telemetry-frame.mjs';

const locale = document.documentElement.lang;
const t = (id, values) => translateConfiguration(locale, id, values);
const listSeparator = /^(?:zh|ja)(?:[-_]|$)/i.test(locale) ? '、' : ', ';
const formatList = (items) => items.join(listSeparator);

const session = document.querySelector('meta[name="aicg-session"]').content;
initTelemetryFrame(document);
const $ = (id) => document.getElementById(id);
// Owner-facing labels: [short name, what it actually does]. The page is the owner's
// surface, so a capability's consequence matters more than its internal key.
const featureLabels = {
  knowledge: [t('project-knowledge'), t('record-project-conventions-and-context')],
  taskRuntime: [t('long-running-tasks'), t('support-tasks-that-span-multiple-sessions')],
  hooks: [t('pre-commit-checks'), t('run-governance-checks-before-each-git-commit')],
  externalWorkflows: [t('external-workflows'), t('generate-material-for-connecting-external-workflows')],
  ciIntegration: [t('ci-integration'), t('generate-entrypoints-for-continuous-integration')],
  deliveryLoop: [t('requirements-through-testing'), t('generate-workflow-templates-from-requirements-through-testing')],
  aiAssist: [t('ai-review'), t('after-applying-have-ai-review-and-score')],
};
// Labels come from the agent registry; hints describe each client's entrypoint.
const clientHints = {
  deepseek: t('generate-agents-md-and-dsh-skills-entrypoints'),
  codex: t('generate-agents-md-and-agents-skills-entrypoints'),
  cursor: t('generate-cursor-rules-and-skill-entrypoints'),
  'claude-code': t('generate-claude-md-and-claude-skills-entrypoints'),
  'github-copilot': t('generate-instructions-and-skills-under-github'),
  antigravity: t('generate-agents-md-and-agents-skills-entrypoints'),
};
const osLabels = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };
const strategyLabels = { 'keep-existing': t('keep-as-is'), 'new-code-standard': t('new-code-only'), 'staged-migration': t('staged-migration') };
const familyLabels = {
  'web-frontend': t('browser-frontend-stack'), 'web-backend': t('server-side-web-stack'), dotnet: t('net-platform'),
  'native-mobile': t('native-mobile-app'), 'hybrid-mobile': t('cross-platform-mobile-app'), desktop: t('desktop-app'),
  'systems-embedded': t('systems-or-embedded-development'), generic: t('use-when-the-scan-cannot-identify-a'),
};
const stackLabels = {
  'frontend-react': t('react-frontend'), 'frontend-vue': t('vue-frontend'), 'frontend-angular': t('angular-frontend'),
  'frontend-svelte': t('svelte-frontend'), 'backend-node': t('node-js-backend'), 'backend-java': t('java-backend'),
  'backend-python': t('python-backend'), 'backend-go': t('go-backend'), 'backend-php': t('php-backend'),
  'platform-dotnet': t('net-platform'), 'platform-android': t('native-android'), 'platform-ios': t('native-ios'),
  'platform-hybrid-mobile': t('cross-platform-mobile'), 'platform-desktop': t('desktop-app'), 'platform-c-cpp': t('c-c-systems-development'),
  'generic-unknown': t('generic-or-unknown'),
};
let base = null;
let sha = null;
let previewHash = null;
let toolVersion = null;
let currentAdvancedProvider = null;
let currentObservationRequired = false;
let currentLicenseGates = null;
let generation = 0;
let controller = null;
let downloadUrl = null;
let currentRoot = null;
let home = null;
let browseLocation = null;
let dirty = false;
let selecting = false;
let projectAssessment = null;
let applying = false;
let applyControls = [];
let agentRegistry = [];
let builtInClients = [];
let nativePickerAvailable = false;
let routeStage = 'select';
let currentHandoff = null;

function describeFamily(family, includePaths = true) {
  const members = family.members ?? [];
  const skipped = family.skipped?.length ?? 0;
  return t('member-repositories', {
    count: members.length,
    paths: includePaths && members.length ? ' (' + formatList(members) + ')' : '',
    skipped: skipped ? t('not-checked-out', { count: skipped }) : '',
  });
}

function updateRouteGuide(stage = routeStage) {
  routeStage = stage;
  const lifecycle = $('lifecycle')?.value;
  $('route-new')?.classList.toggle('current', lifecycle === 'greenfield' && stage !== 'select');
  $('route-existing')?.classList.toggle('current', lifecycle === 'existing' && stage !== 'select');
  const status = $('route-status');
  if (!status) return;
  if (stage === 'select') status.textContent = t('select-a-project-folder-to-begin-selection');
  else if (stage === 'applied') status.textContent = t('governance-files-are-applied-run-project-checks');
  else if (stage === 'preview-blocked') status.textContent = t('preview-ready-with-issues-to-address-resolve');
  else if (stage === 'preview') status.textContent = t('configuration-saved-and-changes-previewed-review-the');
  else if (lifecycle === 'greenfield') status.textContent = t('for-a-new-project-confirm-the-ai');
  else if (lifecycle === 'existing') status.textContent = t('for-an-existing-project-review-the-scan');
  else status.textContent = t('project-state-is-unclear-choose-new-project');
}

// Feedback must be visible wherever the owner is looking. The page action bar is sticky at the
// bottom, so every message also appears as a floating toast above it instead of only in the
// top notice, which a scrolled-down owner never sees.
let toastTimer = null;
function showToast(value, error = false) {
  const toast = $('toast');
  if (!toast) return;
  clearTimeout(toastTimer);
  if (value) {
    toast.textContent = value;
    toast.classList.toggle('error', error);
    toast.hidden = false;
    // Auto-dismiss so a transient message never lingers; errors stay readable longer.
    // Repeating progress updates reset the timer, so the toast stays for the whole operation.
    toastTimer = setTimeout(() => { toast.hidden = true; }, error ? 8000 : 4000);
  } else {
    toast.hidden = true;
  }
}

function message(value, error = false) {
  $('notice').textContent = value;
  $('notice').classList.toggle('error', error);
  showToast(value, error);
}

function invalidate() {
  generation += 1;
  controller?.abort();
  controller = null;
  previewHash = null;
  currentHandoff = null;
  $('apply').disabled = true;
  $('apply').hidden = true;
  // Any configuration change invalidates the preview, so the preview action becomes available
  // again and the previous file list is cleared.
  const preview = $('save-preview');
  if (preview) preview.hidden = false;
  $('preview-result').replaceChildren();
  hideHandoff();
  if (currentRoot) updateRouteGuide('configure');
}

// Translate common interaction errors while preserving server diagnostics for troubleshooting.
function describeApiError(raw) {
  const messageIds = {
    "No system folder picker is available. Enter the path manually.": 'no-system-folder-picker-is-available-enter',
    "Another operation is running.": 'another-operation-is-running',
    "Configuration changed on disk. Reload before saving.": 'configuration-changed-on-disk-reload-before-saving',
    "Preview the saved configuration again before applying.": 'preview-the-saved-configuration-again-before-applying',
    "Save the configuration before previewing.": 'save-the-configuration-before-previewing',
    "Select a project directory first.": 'select-a-project-directory-first',
  };
  if (Object.hasOwn(messageIds, raw)) return t(messageIds[raw]);
  return t('could-not-complete-the-operation') + '\n' + raw;
}

async function api(route, body) {
  controller?.abort();
  controller = new AbortController();
  const response = await fetch('/api/' + route, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-aicg-session': session, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
  const result = await response.json();
  if (!response.ok) {
    const details = Array.isArray(result.verificationErrors) ? result.verificationErrors : [];
    const raw = result.error || ('HTTP ' + response.status);
    const error = /approved project team is missing a required field/.test(raw)
      ? t('the-legacy-project-agent-team-has-no')
      : /managed architecture configuration drifted|adaptive decision receipts drifted/.test(raw)
      ? t('the-governance-configuration-differs-from-its-ledger')
      : describeApiError(raw);
    throw new Error([error].concat(details).join('\n'));
  }
  return result;
}

// A drifted managed baseline is a refusal by design. Keep it to one line plus the two hashes,
// and put the recovery in a single owner-clicked button.
function renderTrustWarning(trust) {
  const box = $('trust-warning');
  if (!box) return;
  box.replaceChildren();
  if (!trust || trust.state === 'none' || (trust.state === 'trusted' && !trust.legacyUnapprovedTeam)) { box.hidden = true; return; }
  const short = (value) => (value ? value.slice(0, 12) + '…' : t('missing'));
  const title = document.createElement('strong');
  const line = document.createElement('p');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'primary';
  button.textContent = t('back-up-and-rebuild-baseline');
  if (trust.legacyUnapprovedTeam) {
    title.textContent = t('preview-blocked-the-legacy-project-agent-team');
    line.textContent = t('the-original-configuration-is-backed-up-unapproved');
  } else if (trust.state === 'unrecorded') {
    title.textContent = t('aicg-needs-a-trusted-ledger-record-before');
    line.textContent = t('current-file', { actual: short(trust.actualSha) });
  } else {
    title.textContent = t('preview-and-apply-are-blocked-because-the');
    line.textContent = t('ledger-current-file', { expected: short(trust.expectedSha), actual: short(trust.actualSha) });
  }
  button.addEventListener('click', () => action(rebaseline));
  box.append(title, line, button);
  box.hidden = false;
}

// One-click, owner-confirmed baseline rebuild: back up the current managed config, then
// regenerate config + manifest from the values on the page through the exact-plan transaction.
async function rebaseline() {
  if (!window.confirm(t('back-up-the-current-ai-governance-config'))) return;
  const config = collect();
  setApplying(true);
  try {
    const result = await api('rebaseline', { config, expectedSha: sha });
    const data = await api('bootstrap');
    showProject(data);
    const notes = [];
    const backups = result.backupPaths ?? (result.backupPath ? [result.backupPath] : []);
    if (backups.length) notes.push(t('original-files-backed-up-to-reports-aicg'));
    if (result.skillManagementDropped) notes.push(t('skill-management-disabled-for-lack-of-approval'));
    message(t('baseline-rebuilt-you-can-now-preview-changes', { notes: notes.length ? ' ' + formatList(notes) : '' }));
  } finally { setApplying(false); }
}

function setApplying(active) {
  applying = active;
  if (active) {
    applyControls = [...document.querySelectorAll('button, input, select, textarea')].map((control) => ({ control, disabled: control.disabled }));
    for (const { control } of applyControls) control.disabled = true;
    $('workspace').setAttribute('aria-busy', 'true');
    $('notice').classList.add('busy');
    message(t('applying-configuration-and-checking-the-project'));
  } else {
    for (const { control, disabled } of applyControls) control.disabled = disabled;
    applyControls = [];
    $('workspace').removeAttribute('aria-busy');
    $('notice').classList.remove('busy');
  }
}

function choices(container, name, entries, selected, describe = () => '') {
  const parent = $(container);
  parent.replaceChildren();
  for (const { id, label } of entries) {
    const input = document.createElement('input');
    input.type = 'checkbox'; input.name = name; input.value = id; input.checked = selected.includes(id);
    const title = document.createElement('span'); title.textContent = label;
    const detail = describe(id);
    if (detail) { const small = document.createElement('small'); small.textContent = detail; title.append(small); }
    const wrapper = document.createElement('label'); wrapper.className = 'choice'; wrapper.append(input, title); parent.append(wrapper);
  }
}

function checked(name) {
  return [...document.querySelectorAll('input[name="' + name + '"]:checked')].map((input) => input.value);
}

function ansChip(text, on) {
  const span = document.createElement('span');
  span.className = 'chip' + (on === false ? '' : ' on');
  span.textContent = text;
  return span;
}

function renderAns(id, chips) {
  $(id).replaceChildren(...chips);
}

// Each checklist row shows the current answer as a chip, so the owner can read the whole
// configuration without opening a single editor.
function syncSummaries() {
  const clients = checked('clients');
  const names = clients.map((id) => { const found = agentRegistry.find((agent) => agent.id === id); return found ? found.label : id; });
  const chips = names.slice(0, 2).map((name) => ansChip(name));
  if (names.length > 2) chips.push(ansChip('+' + (names.length - 2)));
  renderAns('ans-clients', names.length ? chips : [ansChip(t('none-selected'), false)]);
  const lifecycle = $('lifecycle').value;
  const lifecycleText = lifecycle === 'greenfield' ? t('new-project') : lifecycle === 'existing' ? (strategyLabels[$('strategy').value] || t('keep-as-is')) : t('to-confirm');
  renderAns('ans-lifecycle', [ansChip(lifecycleText, lifecycle !== '')]);
  const constraints = $('constraints').value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  renderAns('ans-constraints', [ansChip(constraints.length ? t('rules-entered', { count: constraints.length }) : t('skipped'), constraints.length > 0)]);
}

function fill(config) {
  base = structuredClone(config);
  const clients = config.clientSupport?.selectedClients ?? config.clients ?? [];
  document.querySelectorAll('input[name="clients"]').forEach((input) => { input.checked = clients.includes(input.value); });
  document.querySelectorAll('input[name="stacks"]').forEach((input) => { input.checked = (config.stacks ?? []).includes(input.value); });
  document.querySelectorAll('input[name="java-frameworks"]').forEach((input) => { input.checked = (config.technologyPackages ?? []).includes(input.value); });
  document.querySelectorAll('input[name="oses"]').forEach((input) => { input.checked = (config.supportedOs ?? []).includes(input.value); });
  document.querySelectorAll('input[name="features"]').forEach((input) => { input.checked = Boolean(config.features?.[input.value]); });
  $('brownfield-enrichment').value = config.features?.brownfieldEnrichment ?? 'ask';
  $('edition').value = config.edition ?? '';
  if ($('governance-tracking')) $('governance-tracking').value = config.governanceTracking ?? 'tracked';
  $('lifecycle').value = config.initialization?.lifecycle ?? (projectAssessment?.codebase.lifecycle.value === 'ambiguous' ? '' : projectAssessment?.codebase.lifecycle.value === 'greenfield' ? 'greenfield' : 'existing');
  $('strategy').value = config.initialization?.existingCodeStrategy ?? 'keep-existing';
  $('artifact-language').value = config.artifactLanguage ?? 'en';
  $('interaction-language').value = config.interactionLanguage ?? 'zh-CN';
  $('code-language').value = config.codeDocumentationPolicy ?? 'inherit-existing';
  $('case-format').value = config.testing?.caseFormat ?? 'aicg-json-v2';
  $('case-root').value = config.testing?.caseRoot ?? 'docs/ai/testing';
  $('report-root').value = config.testing?.reportRoot ?? 'reports/testing';
  $('report-language').value = config.testing?.reportLanguage ?? 'zh-CN';
  $('human-perspective').value = config.testing?.humanPerspective ?? 'ask';
  $('constraints').value = (config.domainConstraints ?? []).join('\n');
  lifecycleChanged();
  syncFeatureAvailability();
  syncCompatibilityNotices();
  syncSummaries();
  invalidate();
  dirty = false;
}

function syncCompatibilityNotices() {
  const editionBox = $('edition-provider-notice');
  if (editionBox) {
    const editionVal = $('edition')?.value ?? '';
    if (editionVal === 'advanced' && currentAdvancedProvider) {
      editionBox.hidden = false;
      if (currentAdvancedProvider.providerStatus === 'loaded') {
        editionBox.className = 'sub';
        editionBox.textContent = t('advanced-provider-loaded', { version: currentAdvancedProvider.version || '0.12.2' });
      } else if (currentAdvancedProvider.providerStatus === 'not-installed') {
        editionBox.className = 'warn';
        editionBox.textContent = currentObservationRequired
          ? t('advanced-provider-missing-blocked')
          : t('advanced-provider-missing-warning');
      } else {
        editionBox.className = 'warn';
        editionBox.textContent = t('advanced-provider-error', { status: currentAdvancedProvider.providerStatus });
      }
    } else {
      editionBox.hidden = true;
      editionBox.textContent = '';
    }
  }
  const ratBox = $('rat-compatibility-notice');
  if (ratBox) {
    if (currentLicenseGates?.detected) {
      ratBox.hidden = false;
      const trackingVal = $('governance-tracking')?.value ?? 'tracked';
      if (trackingVal === 'gitignored') {
        ratBox.className = 'sub';
        ratBox.textContent = t('rat-compatibility-mitigated');
      } else {
        ratBox.className = 'warn';
        ratBox.textContent = currentLicenseGates.hasActiveGate
          ? t('rat-compatibility-active-warning')
          : t('rat-compatibility-potential-warning');
      }
    } else {
      ratBox.hidden = true;
      ratBox.textContent = '';
    }
  }
}

function lifecycleChanged() {
  $('strategy-wrap').hidden = $('lifecycle').value !== 'existing';
  const hint = $('stacks-hint');
  if (hint) hint.textContent = $('lifecycle').value === 'greenfield'
    ? t('there-is-no-code-to-scan-in')
    : t('technologies-were-selected-from-the-scan-keep');
}

// The complete baseline is fixed; integration switches retain their own authority.
function syncFeatureAvailability() {}

function collect() {
  const config = structuredClone(base);
  delete config.governanceDepth;
  // adaptiveDecisions is managed state, not an owner decision: it lives in
  // .ai-governance/config.json and a draft that carries it is rejected by aicg init --config.
  delete config.adaptiveDecisions;
  const clients = checked('clients');
  if (!clients.length) throw new Error(t('select-at-least-one-ai-coding-tool'));
  if (!$('lifecycle').value) throw new Error(t('choose-existing-business-code-or-new-project'));
  // Built-in membership comes from the agent registry. The page shows a curated order, so an
  // all-built-in scope is emitted in registry order because the validator compares it exactly.
  const builtIn = builtInClients.length ? builtInClients : agentRegistry.filter((agent) => agent.builtIn).map((agent) => agent.id);
  const selected = new Set(clients);
  const allBuiltIn = builtIn.length > 0 && builtIn.every((id) => selected.has(id)) && clients.every((id) => builtIn.includes(id));
  const emitted = allBuiltIn ? builtIn : clients;
  config.clients = emitted;
  const recordedClients = base.clientSupport?.selectedClients ?? base.clients ?? [];
  config.clientSupport = { ...(config.clientSupport ?? {}), mode: allBuiltIn ? 'all-built-in' : 'selected', selectedClients: emitted,
    source: emitted.length === recordedClients.length && emitted.every((id, index) => id === recordedClients[index]) ? (base.clientSupport?.source ?? 'config') : 'config' };
  config.stacks = checked('stacks');
  if (!config.stacks.length) throw new Error(t('select-at-least-one-technology-the-project'));
  const javaFrameworks = [...document.querySelectorAll('input[name="java-frameworks"]')];
  const knownFrameworks = new Set(javaFrameworks.map((input) => input.value));
  config.technologyPackages = [...(config.technologyPackages ?? []).filter((name) => !knownFrameworks.has(name)), ...checked('java-frameworks')];
  if (!config.stacks.includes('backend-java') && checked('java-frameworks').length) throw new Error(t('select-java-backend-before-choosing-a-java'));
  config.supportedOs = checked('oses');
  config.features = { ...(config.features ?? {}) };
  for (const key of Object.keys(featureLabels)) config.features[key] = checked('features').includes(key);
  config.features.brownfieldEnrichment = $('brownfield-enrichment').value;
  if ($('edition').value) config.edition = $('edition').value;
  else delete config.edition;
  if ($('governance-tracking')) {
    const trackingVal = $('governance-tracking').value;
    if (trackingVal === 'gitignored') config.governanceTracking = 'gitignored';
    else if (Object.hasOwn(base, 'governanceTracking') || trackingVal === 'tracked') config.governanceTracking = trackingVal || 'tracked';
  }
  config.artifactLanguage = $('artifact-language').value;
  config.interactionLanguage = $('interaction-language').value;
  config.codeDocumentationPolicy = $('code-language').value;
  config.initialization = { ...(config.initialization ?? {}), lifecycle: $('lifecycle').value };
  if (config.initialization.lifecycle === 'existing') config.initialization.existingCodeStrategy = $('strategy').value;
  else delete config.initialization.existingCodeStrategy;
  if (!base.initialization?.source || base.initialization?.lifecycle !== config.initialization.lifecycle
    || (base.initialization?.existingCodeStrategy ?? null) !== (config.initialization.existingCodeStrategy ?? null)) {
    config.initialization.source = 'config';
  }
  config.testing = { ...(config.testing ?? {}), schemaVersion: 1, caseFormat: $('case-format').value, caseRoot: $('case-root').value.trim(), reportRoot: $('report-root').value.trim(), reportLanguage: $('report-language').value, humanPerspective: $('human-perspective').value };
  config.domainConstraints = $('constraints').value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return config;
}

async function action(callback) {
  if (applying) return;
  try { await callback(); }
  catch (error) { if (error.name !== 'AbortError') message(error.message, true); }
}

const MAX_PREVIEW_FILES = 300;

function actionMeta(action) {
  if (action === 'create') return [t('create'), 'create'];
  if (action === 'replace-owned') return [t('replace'), 'replace'];
  return [t('update'), 'update'];
}

// Group planned files by their real repository directory so the owner reads the same tree
// they see on disk, instead of a flat path list.
function previewTree(files) {
  const root = { dirs: new Map(), files: [] };
  for (const entry of files) {
    const parts = entry.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push({ name: parts[parts.length - 1], action: entry.action });
  }
  return root;
}

function renderTree(node) {
  const list = document.createElement('ul'); list.className = 'tree';
  const dirs = [...node.dirs.entries()].sort((left, right) => left[0].localeCompare(right[0]));
  const files = [...node.files].sort((left, right) => left.name.localeCompare(right.name));
  for (const [name, child] of dirs) {
    const item = document.createElement('li'); item.className = 'dir';
    const label = document.createElement('span'); label.className = 'dir-name'; label.textContent = name + '/';
    item.append(label, renderTree(child));
    list.append(item);
  }
  for (const file of files) {
    const meta = actionMeta(file.action);
    const item = document.createElement('li'); item.className = 'file ' + meta[1];
    const badge = document.createElement('span'); badge.className = 'badge-act ' + meta[1]; badge.textContent = meta[0];
    const name = document.createElement('span'); name.className = 'path-name'; name.textContent = file.name;
    item.append(badge, name);
    list.append(item);
  }
  return list;
}

function renderPreview(result) {
  const target = $('preview-result'); target.replaceChildren();
  target.classList.add('tree-view');
  const changed = result.files.filter((item) => item.changed);
  const creates = changed.filter((item) => item.action === 'create').length;
  const replacements = changed.filter((item) => item.action === 'replace-owned').length;
  const updates = changed.length - creates - replacements;
  const title = document.createElement('strong'); title.textContent = t('change-preview', { id: result.planHash.slice(0, 8) });
  const info = document.createElement('p'); info.className = 'preview-counts';
  info.textContent = t('files-changed-create-update-replace', { total: changed.length, creates, updates, replacements });
  target.append(title, info);
  const shown = changed.slice(0, MAX_PREVIEW_FILES);
  target.append(renderTree(previewTree(shown)));
  if (changed.length > shown.length) { const more = document.createElement('p'); more.textContent = t('showing-the-first-of-files', { limit: MAX_PREVIEW_FILES, total: changed.length }); target.append(more); }
  if (result.conflicts.length) { const warning = document.createElement('p'); warning.className = 'warn'; warning.textContent = t('resolve-before-applying', { items: formatList(result.conflicts) }); target.append(warning); }
  if (result.notices?.length) { for (const noteText of result.notices) { const note = document.createElement('p'); note.className = 'sub'; note.textContent = noteText; target.append(note); } }
  if (result.skippedMembers?.length) { const note = document.createElement('p'); note.textContent = t('uninitialized-submodules-skipped', { items: formatList(result.skippedMembers) }); target.append(note); }
  if (result.linksToMigrate.length) { const warning = document.createElement('p'); warning.className = 'warn'; warning.textContent = t('links-requiring-manual-migration', { count: result.linksToMigrate.length }); target.append(warning); }
}

function renderRecent(paths) {
  const target = $('recent-projects'); target.replaceChildren();
  if (!paths.length) { const empty = document.createElement('p'); empty.className = 'empty-recent'; empty.textContent = t('no-recent-projects'); target.append(empty); return; }
  for (const projectPath of paths) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = projectPath;
    button.addEventListener('click', () => action(() => selectProject(projectPath)));
    target.append(button);
  }
}

function renderMatches(paths, label) {
  const target = $('drop-matches');
  target.replaceChildren();
  if (!paths.length) { target.hidden = true; return; }
  const heading = document.createElement('h3'); heading.textContent = label; target.append(heading);
  for (const candidate of paths) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = candidate;
    button.addEventListener('click', () => action(() => selectProject(candidate)));
    target.append(button);
  }
  target.hidden = false;
}

// The primary control follows the field: with a typed path it opens that project, otherwise it
// opens the system folder dialog. Keeping the label honest is what the report asked for.
function syncProjectPathControls() {
  const typed = Boolean($('project-path').value.trim());
  $('open-project').disabled = !typed;
  if ($('choose-folder')) $('choose-folder').textContent = typed ? t('open-this-project') : t('choose-folder');
}

function showSelector() {
  invalidate();
  renderMatches([], '');
  renderTrustWarning(null);
  $('workspace').hidden = true;
  $('selector').hidden = false;
  $('cancel-switch').hidden = !currentRoot;
  $('project-line').hidden = !currentRoot;
  $('project').textContent = currentRoot ? t('waiting-to-switch', { project: currentRoot }) : t('no-project-selected');
  $('switch-project').hidden = true;
  $('hero-note').textContent = t('choose-a-project-to-generate-a-governance');
  $('choose-folder').hidden = !nativePickerAvailable;
  $('browse-toggle').hidden = nativePickerAvailable;
  if (nativePickerAvailable) $('browser-box').hidden = true;
  syncProjectPathControls();
  updateRouteGuide('select');
}

function showProject(data) {
  currentRoot = data.root;
  home = data.home;
  agentRegistry = data.agents ?? [];
  builtInClients = data.builtInClients ?? agentRegistry.filter((agent) => agent.builtIn).map((agent) => agent.id);
  currentAdvancedProvider = data.advancedProvider ?? null;
  currentObservationRequired = data.observationRequired === true;
  currentLicenseGates = data.licenseGates ?? null;
  renderRecent(data.recent ?? []);
  renderTrustWarning(data.managedTrust);
  $('project').textContent = data.root;
  $('project-path').value = data.root;
  $('project-line').hidden = false;
  $('hero-note').textContent = t('project-scanned-confirm-the-choices-below-everything');
  $('selector').hidden = true;
  $('browser-box').hidden = true;
  $('workspace').hidden = false;
  $('switch-project').hidden = false;
  sha = data.sha;
  projectAssessment = data.assessment;
  const classification = data.assessment.codebase;
  // `template` is what the server restored: the applied governance config when one exists,
  // otherwise the editable draft, otherwise the scan-backed defaults.
  const selected = data.template ?? data.config ?? {};
  const source = data.configSource === 'editable' ? t('project-configuration-file') : data.configSource === 'managed' ? t('applied-governance-configuration') : t('repository-scan');
  $('assessment-summary').textContent = !data.scanComplete ? t('the-scan-is-incomplete-confirm-the-choices')
    : classification.lifecycle.value === 'existing' ? t('existing-business-code-was-detected')
      : classification.lifecycle.value === 'greenfield' ? t('the-project-appears-to-be-new-and')
        : t('the-project-state-could-not-be-identified');
  const family = data.repositoryFamily;
  renderFamilyScope(family);
  $('greet-sub').textContent = family?.family
    ? t('repository-family-to-manage', { members: describeFamily(family) })
    : t('project-confirm-the-choices-below', { project: data.root });
  const details = $('assessment-details'); details.replaceChildren();
  for (const line of [
    { text: t('evidence', { evidence: formatList(classification.evidence.sourceFiles.slice(0, 3)) || formatList(classification.evidence.manifests.slice(0, 3)) || t('no-business-code-detected') }) },
    { id: 'config-source', text: t('configuration-source', { source }) },
    { text: t('technologies', { stacks: formatList((selected.stacks ?? []).map((id) => stackLabels[id] ?? id)) || t('unknown') }) },
    { text: t('ai-tools', { clients: formatList(selected.clientSupport?.selectedClients ?? selected.clients ?? []) }) },
    { text: t('repository-family', { members: family?.family ? describeFamily(family, false) : t('no') }) },
  ]) { const item = document.createElement('div'); if (line.id) item.id = line.id; item.textContent = line.text; details.append(item); }
  choices('clients', 'clients', data.agents, selected.clients ?? [], (id) => clientHints[id]);
  choices('stacks', 'stacks', data.stacks.map(({ id }) => ({ id, label: stackLabels[id] ?? id })), selected.stacks ?? [],
    (id) => familyLabels[data.stacks.find((item) => item.id === id)?.family] ?? t('select-if-the-project-uses-it'));
  choices('oses', 'oses', Object.keys(osLabels).map((id) => ({ id, label: osLabels[id] })), selected.supportedOs ?? []);
  choices('features', 'features', Object.entries(featureLabels).map(([id, values]) => ({ id, label: values[0] })), Object.entries(selected.features ?? {}).filter(([, enabled]) => enabled).map(([id]) => id),
    (id) => featureLabels[id]?.[1] ?? '');
  const localContainer = $('local-skills');
  if (localContainer) {
    localContainer.replaceChildren();
    const discovered = data.localSkills?.skills ?? [];
    const companions = data.localSkills?.companions ?? [];
    const companionIds = new Set(companions.map((entry) => entry.id));
    if (discovered.length === 0 && companions.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = t('local-skills-empty');
      localContainer.append(empty);
    } else {
      for (const entry of companions) {
        const line = document.createElement('div');
        const label = entry.labels?.[locale] ?? entry.labels?.en ?? entry.id;
        line.textContent = entry.status === 'available'
          ? t('local-skill-available', { id: entry.id, label, source: entry.sourceLabel ?? entry.entryPath ?? '' })
          : t('local-skill-not-installed', { id: entry.id, label, repo: entry.repository ?? '' });
        localContainer.append(line);
      }
      for (const entry of discovered.filter((item) => !companionIds.has(item.id))) {
        const line = document.createElement('div');
        line.textContent = t('local-skill-available', { id: entry.id, label: entry.name || entry.id, source: entry.sourceLabel ?? entry.entryPath ?? '' });
        localContainer.append(line);
      }
    }
  }
  fill(selected);
  updateRouteGuide('configure');
  if (data.handoff) {
    showHandoff(data.handoff);
    updateRouteGuide('applied');
  }
  if (data.configSource === 'managed') message(data.config
    ? t('applied-governance-settings-restored-the-aicg-config')
    : t('applied-governance-settings-restored-review-any-changes'));
  else if (data.config) message(t('project-configuration-loaded-review-any-changes-and'));
  else if (data.detectedClients?.length) {
    const names = data.detectedClients.map((id) => { const found = agentRegistry.find((agent) => agent.id === id); return found ? found.label : id; });
    message(t('detected-and-selected-on-this-device-confirm', { tools: formatList(names) }));
  } else message(t('choices-filled-in-from-the-scan-review'));
}

// The server scans and plans synchronously before it answers, so a large repository takes a
// while and the wait cannot stream real per-file progress from the blocked event loop. An
// honest indeterminate indicator with elapsed time and stage labels keeps the page alive.
const SCAN_STAGES = [
  { at: 0, text: t('scanning-files') },
  { at: 4, text: t('identifying-technologies-and-development-units') },
  { at: 12, text: t('planning-governance-files') },
];
let scanTimer = null;
let scanStartedAt = 0;
// Repository-family scope: the owner picks which member repositories this generation
// touches. Default is every scanned member; a deselected member is never planned or written.
function renderFamilyScope(family) {
  const scope = $('family-scope');
  const box = $('family-members');
  if (!scope || !box) return;
  box.replaceChildren();
  const members = family?.family ? (family.members ?? []) : [];
  if (!members.length) { scope.hidden = true; return; }
  for (const member of members) {
    const label = document.createElement('label');
    label.className = 'choice';
    const input = document.createElement('input');
    input.type = 'checkbox'; input.name = 'family-members'; input.value = member; input.checked = true;
    const span = document.createElement('span'); span.textContent = member;
    label.append(input, span);
    box.append(label);
  }
  scope.hidden = false;
}

function familyMembers() {
  const boxes = [...document.querySelectorAll('input[name="family-members"]')];
  if (!boxes.length) return null;
  return boxes.filter((box) => box.checked).map((box) => box.value);
}

// Poll the worker's progress directly; api() aborts the in-flight request, so it cannot be used here.
function startProgressPolling(write) {
  const interval = setInterval(async () => {
    try {
      const response = await fetch('/api/progress', { headers: { 'x-aicg-session': session } });
      if (!response.ok) return;
      const progress = (await response.json()).progress;
      if (progress) write(progress);
    } catch { /* a transient poll failure never blocks the scan */ }
  }, 700);
  return () => clearInterval(interval);
}

function setScanning(active, title, note) {
  const box = $('scanning');
  if (!box) return;
  if (active) {
    if (title) $('scanning-title').textContent = title;
    scanStartedAt = Date.now();
    const tick = () => {
      const seconds = Math.round((Date.now() - scanStartedAt) / 1000);
      const stage = [...SCAN_STAGES].reverse().find((entry) => seconds >= entry.at) ?? SCAN_STAGES[0];
      $('scanning-note').textContent = t('elapsed-s', { stage: stage.text, seconds, note: note || t('reading-technologies-development-units-and-verification-commands-2') });
    };
    tick();
    clearInterval(scanTimer);
    scanTimer = setInterval(tick, 1000);
    box.hidden = false;
  } else {
    clearInterval(scanTimer);
    scanTimer = null;
    box.hidden = true;
  }
}

async function selectProject(projectPath) {
  if (selecting) return;
  selecting = true;
  invalidate();
  setScanning(true, t('scanning-repository'), t('reading-technologies-development-units-and-verification-commands-2'));
  const stopPoll = startProgressPolling((progress) => {
    const seconds = Math.round((Date.now() - scanStartedAt) / 1000);
    const note = t('scanning-files-code-files-elapsed-s', { entries: progress.entries, files: progress.files, seconds });
    $('scanning-note').textContent = note;
    showToast(note);
  });
  try {
    const data = await api('project', { path: projectPath });
    showProject(data);
  } finally { stopPoll(); selecting = false; setScanning(false); }
}

async function browse(directory) {
  if (selecting) return;
  const data = await api('directories?path=' + encodeURIComponent(directory));
  browseLocation = data.directory;
  $('browser-box').hidden = false;
  $('browse-path').textContent = data.directory;
  $('browse-up').disabled = !data.parent;
  $('browse-up').dataset.parent = data.parent ?? '';
  const target = $('browse-entries'); target.replaceChildren();
  if (!data.directories.length) { const empty = document.createElement('div'); empty.className = 'browse-empty'; empty.textContent = t('no-subfolders-are-available-in-this-directory'); target.append(empty); }
  for (const name of data.directories) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = '📁 ' + name;
    button.addEventListener('click', () => action(() => browse(data.directory + (data.directory.endsWith('/') ? '' : '/') + name)));
    target.append(button);
  }
}

async function bootstrap() {
  setScanning(true);
  try {
    const data = await api('bootstrap');
    home = data.home;
    toolVersion = data.toolVersion ?? null;
    nativePickerAvailable = data.nativePicker === true;
    renderRecent(data.recent ?? []);
    if (data.root) showProject(data);
    else showSelector();
  } finally { setScanning(false); }
}

async function chooseFolder({ forcePicker = false } = {}) {
  // A path the owner already typed is a choice: open that project instead of re-opening the
  // system dialog. Only an empty field starts the picker, so "type a path, click once" reaches
  // the next step; clearing the field, or a drop that cannot be located, still offers the picker.
  const typed = $('project-path').value.trim();
  if (typed && !forcePicker) return selectProject(typed);
  message(t('choose-the-project-folder-in-the-system'));
  const result = await api('choose-folder', {});
  if (!result.path) { message(t('selection-canceled')); return; }
  $('project-path').value = result.path;
  syncProjectPathControls();
  await selectProject(result.path);
}

// A browser hides the absolute path of a folder dragged from Finder, so a drop selects
// directly only when the browser exposes a file URL or path; otherwise it opens the OS dialog.
function droppedPath(event) {
  const transfer = event.dataTransfer;
  if (!transfer) return null;
  const candidates = [];
  for (const type of ['text/uri-list', 'text/plain']) {
    const value = transfer.getData(type);
    if (value) candidates.push(...value.split(/\r?\n/));
  }
  const file = transfer.files?.[0];
  if (file?.path) candidates.push(file.path);
  for (const candidate of candidates) {
    let value = candidate.trim().replace(/^file:\/\//, '');
    if (!value) continue;
    try { value = decodeURIComponent(value); } catch { /* keep the raw value */ }
    while (value.length > 1 && (value.endsWith('/') || value.endsWith('\\'))) value = value.slice(0, -1);
    if (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) return value;
  }
  return null;
}

function readDroppedDirectory(entry) {
  return new Promise((resolve) => {
    const reader = entry.createReader();
    const collected = [];
    const readBatch = () => {
      reader.readEntries((batch) => {
        if (!batch.length || collected.length >= 60) { resolve(collected.slice(0, 60)); return; }
        for (const child of batch) { if (collected.length < 60) collected.push({ name: child.name, dir: child.isDirectory }); }
        readBatch();
      }, () => resolve(collected.slice(0, 60)));
    };
    readBatch();
  });
}

// The browser cannot name the dropped folder's path, but it can name its children. Send that
// fingerprint to the local server, which finds the matching directory on disk.
async function handleDrop(event) {
  const path = droppedPath(event);
  if (path) { $('project-path').value = path; return selectProject(path); }
  let droppedDirectory = null;
  for (const candidate of [...(event.dataTransfer?.items ?? [])]) {
    if (candidate.kind !== 'file' || typeof candidate.webkitGetAsEntry !== 'function') continue;
    const entry = candidate.webkitGetAsEntry();
    if (entry?.isDirectory) { droppedDirectory = entry; break; }
  }
  if (droppedDirectory) {
    message(t('searching-this-device-for-the-folder'));
    const entries = await readDroppedDirectory(droppedDirectory);
    const located = await api('locate', { name: droppedDirectory.name, entries });
    if (located.matches.length === 1) { $('project-path').value = located.matches[0]; return selectProject(located.matches[0]); }
    if (located.matches.length > 1) { renderMatches(located.matches, t('several-folders-have-this-name-select-one')); message(t('several-folders-match-select-one-below'), true); return undefined; }
  }
  if (nativePickerAvailable) {
    message(t('folder-not-found-on-this-device-the'));
    return chooseFolder({ forcePicker: true });
  }
  message(t('the-browser-cannot-read-the-full-path'), true);
  return undefined;
}

$('choose-folder').addEventListener('click', () => action(chooseFolder));
$('selector').addEventListener('dragover', (event) => { event.preventDefault(); $('selector').classList.add('dropping'); });
$('selector').addEventListener('dragleave', () => $('selector').classList.remove('dropping'));
$('selector').addEventListener('drop', (event) => { event.preventDefault(); $('selector').classList.remove('dropping'); action(() => handleDrop(event)); });

document.querySelectorAll('[data-toggle]').forEach((button) => {
  button.addEventListener('click', () => {
    const panel = $('edit-' + button.dataset.toggle);
    const open = panel.hidden;
    panel.hidden = !open;
    button.textContent = open ? t('collapse') : button.dataset.closed;
  });
});

$('project-form').addEventListener('submit', (event) => { event.preventDefault(); action(() => selectProject($('project-path').value.trim())); });
$('project-path').addEventListener('input', syncProjectPathControls);
$('switch-project').addEventListener('click', () => {
  if (dirty && !window.confirm(t('you-have-unsaved-changes-switch-projects-and'))) return;
  showSelector(); message(t('select-another-project-the-current-project-stays'));
});
$('cancel-switch').addEventListener('click', () => { $('selector').hidden = true; $('workspace').hidden = false; $('switch-project').hidden = false; $('project').textContent = currentRoot; });
$('browse-toggle').addEventListener('click', () => action(() => browse($('project-path').value.trim() || home)));
$('browse-up').addEventListener('click', () => action(() => browse($('browse-up').dataset.parent)));
$('browse-use').addEventListener('click', () => action(() => selectProject(browseLocation)));
$('import-export-toggle').addEventListener('click', () => { const box = $('import-export'); box.hidden = !box.hidden; });

$('editor').addEventListener('input', () => { invalidate(); dirty = true; lifecycleChanged(); syncFeatureAvailability(); syncCompatibilityNotices(); syncSummaries(); });
$('editor').addEventListener('change', () => { invalidate(); dirty = true; lifecycleChanged(); syncFeatureAvailability(); syncCompatibilityNotices(); syncSummaries(); });

async function previewConfiguration() {
  const mark = generation;
  const result = await api('preview', { members: familyMembers() ?? undefined });
  if (mark !== generation) {
    // The page changed while the preview ran, so this result no longer describes what the
    // owner sees. Say so instead of silently re-enabling the button with an empty preview.
    renderPreviewError(t('the-page-changed-during-preview-so-the'));
    return true;
  }
  previewHash = result.planHash;
  currentHandoff = result.handoff ?? null;
  const blocked = result.conflicts.length > 0 || result.linksToMigrate.length > 0;
  $('apply').hidden = false;
  $('apply').disabled = blocked;
  // The file list is now on screen, so the preview button is redundant: the owner either applies
  // or edits the configuration, and an edit restores the button. Keep it only when the preview is
  // blocked, so the owner can re-preview after fixing the reported problem.
  const previewButton = $('save-preview');
  if (previewButton) previewButton.hidden = !blocked;
  renderPreview(result);
  updateRouteGuide(blocked ? 'preview-blocked' : 'preview');
  message(blocked ? t('preview-ready-resolve-the-issues-before-applying') : t('preview-ready-check-the-file-list-then'), blocked);
  return blocked;
}
// One action saves and previews, replacing separate validation, save and preview buttons.
async function saveAndPreview() {
  const config = collect();
  const saved = await api('save', { config, expectedSha: sha });
  sha = saved.sha;
  base = structuredClone(config);
  dirty = false;
  const sourceLine = $('config-source');
  if (sourceLine) sourceLine.textContent = t('configuration-source', { source: t('project-configuration-file') });
  invalidate();
  setPreviewing(true);
  let blocked = true;
  try {
    blocked = await previewConfiguration();
  } catch (error) {
    // An aborted preview used to vanish silently: the button re-enabled with no result and no
    // explanation. Always tell the owner what happened and keep the state on screen.
    const text = error.name === 'AbortError'
      ? t('preview-interrupted-because-the-page-changed-preview')
      : error.message;
    renderPreviewError(text);
    message(text, true);
  } finally { setPreviewing(false); }
  // A blocked preview must not hand off a prompt that tells an agent to generate: the owner has
  // to resolve the reported conflict first.
  if (blocked) hideHandoff(); else showHandoff(currentHandoff);
}

// Preview re-scans the whole repository and plans every artifact, which on a large or
// repository-family project can take tens of seconds. Disable the button and show what is
// happening instead of leaving the preview area empty.
let previewPollStop = null;
function setPreviewing(active) {
  const button = $('save-preview');
  if (active) {
    if (button) button.disabled = true;
    $('workspace').setAttribute('aria-busy', 'true');
    message(t('preparing-the-governance-preview-large-projects-or'));
    renderPreviewPending();
    scanStartedAt = Date.now();
    previewPollStop = startProgressPolling((progress) => {
      const note = t('preparing-preview-files-code-files-elapsed-s', { entries: progress.entries, files: progress.files, seconds: Math.round((Date.now() - scanStartedAt) / 1000) });
      $('notice').textContent = note;
      showToast(note);
    });
  } else {
    if (previewPollStop) { previewPollStop(); previewPollStop = null; }
    if (button) button.disabled = false;
    $('workspace').removeAttribute('aria-busy');
  }
}

function renderPreviewError(text) {
  const target = $('preview-result');
  if (!target) return;
  target.replaceChildren();
  const box = document.createElement('p');
  box.className = 'preview-counts';
  box.textContent = text;
  target.append(box);
  updateRouteGuide('configure');
}

function renderPreviewPending() {
  const target = $('preview-result');
  if (!target) return;
  target.replaceChildren();
  const box = document.createElement('p');
  box.className = 'preview-counts';
  box.textContent = t('preparing-preview-large-projects-or-repository-families');
  target.append(box);
}
// The server owns the canonical handoff contract so page and CLI output cannot drift.
function showHandoff(handoff) {
  const box = $('handoff'); const text = $('handoff-text');
  if (!box || !text || !handoff?.prompt) { hideHandoff(); return; }
  currentHandoff = handoff;
  const note = box.querySelector('p');
  if (note) note.textContent = handoff.phase === 'applied'
    ? t('the-governance-baseline-is-applied-give-the')
    : t('configuration-saved-give-the-task-below-to-2');
  text.lang = locale === 'zh-CN' ? 'zh-CN' : 'en';
  text.value = handoff.prompt;
  box.hidden = false;
}
function hideHandoff() { const box = $('handoff'); if (box) box.hidden = true; }

// The plan is applied, so the preview/apply loop is over. Hide those controls and offer the next
// step: hand the applied framework to an AI to complete with code-backed evidence.
function markApplied(handoff) {
  previewHash = null;
  $('apply').hidden = true;
  $('apply').disabled = true;
  const previewButton = $('save-preview');
  if (previewButton) previewButton.hidden = true;
  showHandoff(handoff);
  if (!$('handoff').hidden) $('handoff-title').focus();
  updateRouteGuide('applied');
}

$('family-scope')?.addEventListener('change', invalidate);
$('save-preview').addEventListener('click', () => action(saveAndPreview));
const applyLoading = $('apply-loading');
applyLoading.addEventListener('cancel', (event) => event.preventDefault());
$('apply').addEventListener('click', () => action(async () => {
  if (!previewHash || !window.confirm(t('apply-plan-to-the-current-project', { hash: previewHash }))) return;
  const hash = previewHash;
  invalidate();
  setApplying(true);
  let result;
  try {
    applyLoading.showModal();
    result = await api('apply', { planHash: hash, members: familyMembers() ?? undefined });
  } finally {
    applyLoading.close();
    setApplying(false);
    if (!result) $('save-preview').focus();
  }
  markApplied(result.handoff);
  const review = result.governanceReview;
  message(review
    ? t('governance-files-applied-and-structure-verified-independent', { status: review.status, score: review.score, path: review.reportPath })
    : t('governance-files-applied-the-project-check-passed'));
}));
$('download').addEventListener('click', () => action(async () => {
  const config = collect();
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2) + '\n'], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = downloadUrl; link.download = 'aicg.config.json'; link.click();
  message(t('configuration-downloaded-check-it-for-project-specific'));
}));
$('upload').addEventListener('change', () => action(async () => {
  const file = $('upload').files[0]; if (!file) return;
  if (file.size > 128 * 1024) throw new Error(t('the-configuration-file-must-be-at-most'));
  const config = JSON.parse(await file.text());
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(t('choose-a-json-configuration-object'));
  fill(config); dirty = true; $('upload').value = ''; message(t('configuration-loaded-into-the-page-review-and'));
}));
$('handoff-copy')?.addEventListener('click', () => action(async () => {
  const text = $('handoff-text')?.value ?? '';
  if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); message(t('prompt-copied-paste-it-into-your-ai')); }
  else { $('handoff-text').select(); document.execCommand('copy'); message(t('prompt-copied')); }
}));
$('close').addEventListener('click', () => action(async () => { await api('close', {}); message(t('the-local-configuration-service-has-stopped-you')); }));
window.addEventListener('pagehide', () => { if (!applying) controller?.abort(); if (downloadUrl) URL.revokeObjectURL(downloadUrl); });
action(bootstrap);

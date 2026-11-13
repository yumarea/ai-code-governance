const HTML_ENTITIES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);
}

function renderOutput(label, value) {
  let output = '<p class="missing">No output recorded.</p>';
  if (value != null) {
    output = value === ''
      ? '<p class="missing">Empty output.</p>'
      : `<pre class="output"><code>${escapeHtml(value)}</code></pre>`;
  }
  return `<div class="pane"><h3>${label}</h3>${output}</div>`;
}

function renderChange({ path, patch }) {
  const title = `<code>${escapeHtml(path)}</code>`;
  if (!patch) {
    return `<div class="change"><h4>${title}</h4><p class="missing">No Git diff excerpt available.</p></div>`;
  }

  const lines = patch.replace(/\n$/, '').split('\n').map((line) => {
    const escaped = escapeHtml(line);
    if (/^(diff |index |@@|--- |\+\+\+ )/.test(line)) return `<span class="meta">${escaped}</span>`;
    if (line.startsWith('+')) return `<span class="added">${escaped}</span>`;
    if (line.startsWith('-')) return `<span class="removed">${escaped}</span>`;
    return escaped;
  }).join('\n');
  return `<div class="change"><h4>${title}</h4><pre class="patch" tabindex="0" aria-label="Git diff for ${escapeHtml(path)}"><code>${lines}</code></pre></div>`;
}

function renderScenario(scenario, index, changesByPath) {
  const { title, outcome, before, after, evidence, paths } = scenario;
  const changes = [...new Set(paths)].map((path) => changesByPath.get(path)).filter(Boolean);
  return `<section class="scenario" id="scenario-${index + 1}">
    <h2>${escapeHtml(title)}</h2>
    <p class="outcome">${escapeHtml(outcome)}</p>
    <div class="comparison">
      ${renderOutput('Before', before)}
      ${renderOutput('After', after)}
    </div>
    <div class="evidence">
      <h3>Scenario evidence</h3>
      ${evidence?.trim()
        ? `<p class="record">${escapeHtml(evidence)}</p>`
        : '<p class="missing">No scenario evidence recorded.</p>'}
    </div>
    ${changes.length
      ? `<details><summary>Git diff for this scenario <span>(${changes.length})</span></summary>${changes.map(renderChange).join('\n')}</details>`
      : '<p class="missing">No Git diff linked to this scenario.</p>'}
  </section>`;
}

export function renderReviewReport({ sessionId, base, candidate, scenarios, changes, reviewer, hostVerification }) {
  const changesByPath = new Map(changes.map((change) => [change.path, change]));
  const linkedPaths = new Set(scenarios.flatMap(({ paths }) => paths));
  const additionalChanges = changes.filter(({ path }) => !linkedPaths.has(path));
  const reviewerIdentity = typeof reviewer === 'string' ? reviewer : reviewer?.identity;
  const scenarioLinks = scenarios.map(({ title }, index) =>
    `<li><a href="#scenario-${index + 1}">${escapeHtml(title)}</a></li>`).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AICG Delivery Review Report</title>
<style>
  :root {
    color-scheme: light;
    --navy: #111d31;
    --ink: #192334;
    --muted: #4e6078;
    --paper: #f2f5f8;
    --line: #d2deea;
    --blue: #16498f;
    --mono: "IBM Plex Mono", "SFMono-Regular", Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--paper);
    color: var(--ink);
    font: 16px/1.55 Inter, system-ui, sans-serif;
    overflow-wrap: anywhere;
  }
  h1, h2, h3, h4, p, dl, dd { margin: 0; }
  h3, h4 { font-size: .94rem; }
  pre, code { font-family: var(--mono); }
  a, summary { color: var(--blue); }
  :focus-visible { outline: 3px solid #2867df; outline-offset: 4px; }
  .shell { width: min(1080px, calc(100% - 3rem)); margin-inline: auto; }
  header { background: var(--navy); color: #f1f5ff; }
  .brand { padding-block: .9rem; border-bottom: 1px solid #36465c; font-weight: 700; }
  .intro { padding-block: 2rem 2.2rem; }
  h1 { font-size: clamp(2rem, 5vw, 3.25rem); line-height: 1.15; letter-spacing: -.04em; }
  .metadata {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
    gap: .75rem 1.5rem;
    margin-top: 1.25rem;
  }
  dt { color: #bacbe2; font-size: .8rem; }
  dd { font-size: .9rem; }
  main { padding-block: 1.5rem 3rem; }
  nav { margin-bottom: 1.5rem; border-bottom: 1px solid var(--line); }
  nav ul { display: flex; flex-wrap: wrap; gap: .6rem 1.3rem; margin: 0; padding: 0 0 .8rem; list-style: none; }
  nav a { font-weight: 600; text-underline-offset: .18em; }
  .scenario + .scenario { margin-top: 2rem; }
  h2 { font-size: clamp(1.45rem, 3vw, 1.95rem); line-height: 1.25; }
  .outcome { margin-top: .35rem; color: var(--muted); white-space: pre-wrap; }
  .comparison {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    margin-top: 1rem;
    border: 1px solid var(--line);
    border-radius: .7rem;
    overflow: hidden;
    background: #fff;
  }
  .pane { min-width: 0; padding: 1rem; }
  .pane + .pane { border-left: 1px solid var(--line); background: #f5fbf8; }
  .pane + .pane h3 { color: #145a46; }
  .output {
    margin: .65rem 0 0;
    padding: .75rem;
    border-radius: .4rem;
    background: #172539;
    color: #e4eeff;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: .83rem;
  }
  .evidence { margin-block: 1rem; }
  .record { margin-top: .2rem; white-space: pre-wrap; }
  .missing { color: var(--muted); font-size: .9rem; }
  .pane .missing { margin-top: .65rem; }
  details { border-block: 1px solid var(--line); }
  summary { padding: .75rem 0; font-weight: 650; cursor: pointer; }
  summary span { color: var(--muted); font-weight: 400; }
  .change { margin-bottom: 1rem; }
  .patch {
    margin: .4rem 0 0;
    padding: .65rem;
    overflow: auto;
    max-height: 28rem;
    border: 1px solid var(--line);
    border-radius: .4rem;
    background: #fff;
    font-size: .8rem;
    white-space: pre;
    overflow-wrap: normal;
    tab-size: 4;
  }
  .patch code { display: block; min-width: max-content; }
  .patch span { display: inline-block; min-width: 100%; }
  .patch .meta { color: #4e6078; }
  .patch .added { color: #13583f; background: #e6f5eb; }
  .patch .removed { color: #882e35; background: #ffeded; }
  .additional { margin-top: 2rem; }
  @media (max-width: 650px) {
    .shell { width: calc(100% - 1.75rem); }
    .comparison { grid-template-columns: minmax(0, 1fr); }
    .pane + .pane { border-left: 0; border-top: 1px solid var(--line); }
  }
</style>
</head>
<body>
<header>
  <div class="shell">
    <div class="brand">AICG</div>
    <div class="intro">
      <h1>Delivery review report</h1>
      <dl class="metadata">
        <div><dt>Delivery session</dt><dd><code>${escapeHtml(sessionId)}</code></dd></div>
        <div><dt>Review outcome</dt><dd>Passed · No unresolved findings recorded</dd></div>
        <div><dt>Independent reviewer</dt><dd>${reviewerIdentity ? escapeHtml(reviewerIdentity) : 'Not recorded'}</dd></div>
        <div><dt>Base commit</dt><dd><code>${escapeHtml(base)}</code></dd></div>
        <div><dt>Candidate commit</dt><dd><code>${escapeHtml(candidate)}</code></dd></div>
        ${hostVerification ? `<div><dt>Host verification record</dt><dd><code>${escapeHtml(hostVerification.command)}</code> · ${escapeHtml(hostVerification.result)}</dd></div>` : ''}
      </dl>
    </div>
  </div>
</header>
<main class="shell">
  ${scenarios.length > 1 ? `<nav aria-label="Acceptance scenarios"><ul>${scenarioLinks}</ul></nav>` : ''}
  ${scenarios.map((scenario, index) => renderScenario(scenario, index, changesByPath)).join('\n')}
  ${scenarios.length === 0 ? '<p class="missing">No acceptance scenarios recorded.</p>' : ''}
  ${additionalChanges.length
    ? `<details class="additional"><summary>${scenarios.length ? 'Additional changes' : 'Git changes'} <span>(${additionalChanges.length})</span></summary>${additionalChanges.map(renderChange).join('\n')}</details>`
    : ''}
</main>
</body>
</html>
`;
}

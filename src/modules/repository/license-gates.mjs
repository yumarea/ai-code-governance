import fs from 'node:fs';
import path from 'node:path';

function readBoundedManifest(file) {
  try {
    if (file.type !== 'file' || file.contentScannable === false) return null;
    if (fs.lstatSync(file.absolute).isSymbolicLink()) return null;
    const stat = fs.statSync(file.absolute);
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    return fs.readFileSync(file.absolute, 'utf8');
  } catch {
    return null;
  }
}

export function detectLicenseHeaderGates(scan) {
  const gates = [];
  for (const file of scan?.files ?? []) {
    const base = path.basename(file.relative);
    if (base === 'pom.xml') {
      const raw = readBoundedManifest(file);
      if (!raw) continue;
      const clean = raw.replace(/<!--[\s\S]*?-->/g, '');
      const hasRatPlugin = /<artifactId>\s*apache-rat-plugin\s*<\/artifactId>/i.test(clean);
      const hasDefaultGoalRat = /<defaultGoal(?:\s[^>]*)?>[^<]*\bapache-rat:check\b[^<]*<\/defaultGoal>/i.test(clean);
      if (!hasRatPlugin && !hasDefaultGoalRat) continue;
      const outsidePluginManagement = clean.replace(/<pluginManagement(?:\s[^>]*)?>[\s\S]*?<\/pluginManagement>/gi, '');
      const hasActiveBuildPlugin = /<artifactId>\s*apache-rat-plugin\s*<\/artifactId>/i.test(outsidePluginManagement);
      const hasApacheParent = hasRatPlugin
        && /<parent(?:\s[^>]*)?>[\s\S]*?<groupId>\s*org\.apache(?:\.[A-Za-z0-9_.-]+)?\s*<\/groupId>[\s\S]*?<\/parent>/i.test(clean);
      const enforcement = (hasDefaultGoalRat || hasActiveBuildPlugin || hasApacheParent) ? 'active' : 'potential';
      gates.push({
        id: 'apache-rat-plugin',
        tool: 'Apache RAT',
        manifest: file.relative,
        enforcement,
      });
    } else if (base === 'build.gradle' || base === 'build.gradle.kts') {
      const raw = readBoundedManifest(file);
      if (!raw) continue;
      const clean = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      if (/\borg\.nosphere\.apache\.rat\b/.test(clean)) {
        gates.push({
          id: 'gradle-apache-rat',
          tool: 'Apache RAT (Gradle)',
          manifest: file.relative,
          enforcement: 'active',
        });
      }
    }
  }
  gates.sort((a, b) => a.manifest.localeCompare(b.manifest) || a.id.localeCompare(b.id));
  return {
    detected: gates.length > 0,
    hasActiveGate: gates.some((gate) => gate.enforcement === 'active'),
    gates,
  };
}

export function formatLicenseGateCompatibilityNotice(licenseGates, { locale = 'en', governanceTracking = 'tracked' } = {}) {
  if (!licenseGates?.detected || governanceTracking === 'gitignored') return null;
  const manifests = [...new Set(licenseGates.gates.map((gate) => gate.manifest))].join(', ');
  const zh = locale === 'zh-CN';
  if (licenseGates.hasActiveGate) {
    return zh
      ? `在 ${manifests} 中检测到 Apache RAT 许可证检查（构建期生效）。默认 tracked 模式下新建治理文档可能因缺少项目许可证头导致构建失败；若目标仓库未配置豁免，建议显式使用 --governance-tracking gitignored（或在配置中将 "governanceTracking" 设为 "gitignored"）后再执行初始化或同步。`
      : `Detected active Apache RAT license checking in ${manifests}. Under default "tracked" mode, newly generated governance documents without project license headers may fail native builds; if the project does not exempt governance docs, explicitly set --governance-tracking gitignored (or "governanceTracking": "gitignored" in config) and apply.`;
  }
  return zh
    ? `在 ${manifests} 的 pluginManagement 中检测到 Apache RAT 插件声明（潜在兼容性风险）。若父级或特定构建 Profile 启用了许可证头门禁，可显式设置 "governanceTracking": "gitignored"。`
    : `Detected Apache RAT declared in pluginManagement (${manifests}). This is a potential license-check risk if activated by a parent POM or build profile; explicitly set "governanceTracking": "gitignored" if strict license checks run.`;
}

import path from 'node:path';
import { projectSourcePaths } from '../repository/index.mjs';
import { isArchitectureNonSourcePath } from './source-classification.mjs';
import { GENERATED_MARKER } from '../../constants.mjs';
import { readText } from '../../adapters/filesystem/index.mjs';
import { isSafeRelative } from '../../shared/index.mjs';
import { extractTypeScriptReferences, resolveTypeScriptReference } from './typescript-imports.mjs';
import { extractPythonReferences, resolvePythonReference } from './python-imports.mjs';
import { extractCppReferences, resolveCppReference } from './cpp-imports.mjs';
import { classifyDotnetProjectBoundary, extractCSharpReferences, extractCsprojReferences, resolveCsprojReference } from './dotnet-imports.mjs';

const JS_TS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];
const PYTHON_EXTENSIONS = ['.py'];
const CPP_EXTENSIONS = ['.c', '.cc', '.cpp', '.cxx', '.h', '.hpp'];
const CSHARP_EXTENSIONS = ['.cs'];

export function resolveModuleGraphProfile(config) {
  const stacks = new Set([...(config?.stacks ?? []), ...(config?.architecture?.stackCandidates ?? [])]);
  const hasJs = [...stacks].some((id) => (
    id.startsWith('frontend-') || id === 'backend-node' || id === 'platform-hybrid-mobile' || id === 'platform-desktop'
  ));
  const nonJs = [
    stacks.has('backend-python') ? 'python' : null,
    stacks.has('platform-dotnet') ? 'dotnet' : null,
    stacks.has('platform-c-cpp') ? 'c-cpp' : null,
  ].filter(Boolean);
  if (!hasJs && nonJs.length === 1) {
    if (nonJs[0] === 'python') return { language: 'python', publicEntrypoints: ['__init__', 'index'] };
    if (nonJs[0] === 'dotnet') return { language: 'dotnet', publicEntrypoints: ['ProjectReference'] };
    return { language: 'c-cpp', publicEntrypoints: ['include'] };
  }
  if ((hasJs && nonJs.length > 0) || nonJs.length > 1) {
    return { language: 'multi-language', publicEntrypoints: ['index', '__init__'] };
  }
  return { language: 'js-ts', publicEntrypoints: ['index'] };
}

export function moduleGraphDeclaration(config) {
  if (config?.architecture?.status !== 'active' || config.architecture.verification?.dependencyDirection !== 'aicg-check-js-ts-module-graph') return null;
  const roots = config.architecture.scope?.roots ?? ['src'];
  const { language, publicEntrypoints } = resolveModuleGraphProfile(config);
  return {
    schemaVersion: 1,
    generatedMarker: GENERATED_MARKER,
    status: 'active',
    language,
    scope: {
      roots: [...roots],
      appliesTo: config.architecture.scope?.appliesTo ?? 'future-code',
      baselineSourcePaths: [...(config.architecture.scope?.baselineSourcePaths ?? [])],
    },
    layers: [
      { id: 'app', roots: roots.map((root) => `${root}/app`), allowedDependencies: ['modules', 'shared'] },
      { id: 'modules', roots: roots.map((root) => `${root}/modules`), allowedDependencies: ['shared'], publicEntrypoints },
      { id: 'shared', roots: roots.map((root) => `${root}/shared`), allowedDependencies: [] },
    ],
    crossModulePrivateImports: 'forbidden',
    internalPathAllowlist: [],
    claimBoundary: config.artifactLanguage === 'zh-CN'
      ? '仅检查可静态分析的 JS/TS、Python、C/C++ 与 .NET（.csproj/C#）依赖方向及跨模块公共入口。动态加载、路径别名、宏包含、运行时解析、内聚性与单一职责仍未经验证。'
      : 'Only statically analyzable JS/TS, Python, C/C++, and .NET (.csproj/C#) dependency directions and cross-module public entrypoints are checked. Dynamic loading, aliases, macro includes, runtime resolution, cohesion, and single responsibility remain unverified.',
  };
}

export function validateModuleGraphDeclaration(declaration) {
  if (!declaration || declaration.schemaVersion !== 1 || declaration.status !== 'active' || !['js-ts', 'python', 'dotnet', 'c-cpp', 'multi-language'].includes(declaration.language)) {
    throw new Error('Module graph declaration must be an active schemaVersion 1 document.');
  }
  const layers = new Map((declaration.layers ?? []).map((layer) => [layer.id, layer]));
  if (!declaration.scope || !['future-code', 'new-modules-only'].includes(declaration.scope.appliesTo) || !Array.isArray(declaration.scope.baselineSourcePaths)) {
    throw new Error('Module graph declaration requires a future-code or new-modules-only scope with baselineSourcePaths.');
  }
  if (declaration.scope.baselineSourcePaths.some((relative) => !isSafeRelative(relative)) || new Set(declaration.scope.baselineSourcePaths).size !== declaration.scope.baselineSourcePaths.length) {
    throw new Error('Module graph baselineSourcePaths must be unique safe repository-relative paths.');
  }
  const sourceRoots = declaration.scope.roots ?? ['src'];
  if (!Array.isArray(sourceRoots) || !sourceRoots.length || sourceRoots.some(root => !isSafeRelative(root) || path.posix.normalize(root) !== root || root === '.' || root.includes('\\')) || new Set(sourceRoots).size !== sourceRoots.length || sourceRoots.some((root, i) => sourceRoots.some((other, j) => i !== j && root.startsWith(`${other}/`)))) throw new Error('Module graph requires safe, non-overlapping source roots.');
  for (const id of ['app', 'modules', 'shared']) {
    const layer = layers.get(id);
    if (!layer || !Array.isArray(layer.roots) || layer.roots.length === 0 || !Array.isArray(layer.allowedDependencies)) {
      throw new Error(`Module graph declaration is missing the ${id} layer contract.`);
    }
    for (const root of layer.roots) {
      if (!isSafeRelative(root) || !sourceRoots.some(sourceRoot => root === `${sourceRoot}/${id}`)) throw new Error(`Module graph root is unsafe: ${root}.`);
    }
  }
  if (declaration.crossModulePrivateImports !== 'forbidden') throw new Error('Cross-module private imports must remain forbidden.');
  if (!Array.isArray(declaration.internalPathAllowlist)) throw new Error('Module graph internalPathAllowlist must be an array.');
  return declaration;
}

function boundary(relative, declaration) {
  const root = (declaration.scope.roots ?? ['src']).find(candidate => relative.startsWith(`${candidate}/`));
  if (!root) return null;
  const parts = relative.slice(root.length + 1).split('/');
  if (parts.length === 1 && /^(main|index|app|bootstrap)\./i.test(parts[0])) return { layer: 'app', module: null, root };
  if (parts[0] === 'app') return { layer: 'app', module: null, root };
  if (parts[0] === 'shared') return { layer: 'shared', module: null, root };
  if (parts[0] === 'modules' && parts[1]) return { layer: 'modules', module: parts[1], root };
  return null;
}

function allowlisted(declaration, source, target) {
  return declaration.internalPathAllowlist.some((entry) => (
    entry && entry.source === source && entry.target === target
  ));
}

function checkEdge({ declaration, layers, fileSet, source, target, sourceBoundary, targetBoundary, issues, kind = 'js-ts' }) {
  if (!target || allowlisted(declaration, source, target)) return;
  if (sourceBoundary.root !== targetBoundary.root) {
    issues.push({ source, target, rule: 'cross-unit: application source must use an explicit shared contract instead of another unit implementation' });
    return;
  }
  const allowed = layers.get(sourceBoundary.layer)?.allowedDependencies ?? [];
  if (sourceBoundary.layer !== targetBoundary.layer && !allowed.includes(targetBoundary.layer)) {
    issues.push({
      source,
      target,
      rule: `dependency-direction: ${sourceBoundary.layer} may not depend on ${targetBoundary.layer}`,
    });
    return;
  }
  if (declaration.crossModulePrivateImports !== 'forbidden') return;
  if (targetBoundary.layer !== 'modules' || sourceBoundary.module === targetBoundary.module) return;
  if (sourceBoundary.layer !== 'modules' && sourceBoundary.layer !== 'app') return;

  if (kind === 'js-ts') {
    const publicNames = layers.get('modules')?.publicEntrypoints ?? ['index'];
    const targetBase = path.posix.basename(target).replace(path.posix.extname(target), '');
    const hasPublicEntrypoint = sourceBoundary.layer === 'modules'
      || JS_TS_EXTENSIONS.some((ext) => publicNames.some((entry) => fileSet.has(`${targetBoundary.root}/modules/${targetBoundary.module}/${entry}${ext}`)));
    if (hasPublicEntrypoint && !publicNames.includes(targetBase)) {
      issues.push({ source, target, rule: 'public-api: cross-module imports must target the module public entrypoint' });
    }
    return;
  }

  if (kind === 'python') {
    const targetBase = path.posix.basename(target).replace(/\.py$/i, '');
    const hasPublicEntrypoint = sourceBoundary.layer === 'modules'
      || ['__init__.py', 'index.py'].some((entry) => fileSet.has(`${targetBoundary.root}/modules/${targetBoundary.module}/${entry}`));
    if (hasPublicEntrypoint && !['__init__', 'index'].includes(targetBase)) {
      issues.push({ source, target, rule: 'public-api: cross-module imports must target the module public entrypoint' });
    }
    return;
  }

  if (kind === 'cpp') {
    const modulePrefix = `${targetBoundary.root}/modules/${targetBoundary.module}/`;
    const subPath = target.startsWith(modulePrefix) ? target.slice(modulePrefix.length) : target;
    const isPrivatePath = /(?:^|\/)(?:internal|detail|private)\//i.test(subPath) || /\.(?:c|cc|cpp|cxx)$/i.test(subPath);
    if (isPrivatePath) {
      issues.push({ source, target, rule: 'public-api: cross-module imports must target the module public entrypoint' });
    }
  }
}

export function evaluateModuleGraph(scan, declaration) {
  if (!declaration) return { status: 'stated-only', issues: [], inspectedFiles: [], unsupportedFiles: [] };
  validateModuleGraphDeclaration(declaration);
  const roots = declaration.scope.roots ?? ['src'];
  const fileSet = new Set(scan.files.filter((file) => file.type === 'file').map((file) => file.relative));
  const baseline = declaration.scope.appliesTo === 'new-modules-only'
    ? new Set(declaration.scope.baselineSourcePaths)
    : new Set();
  const implementation = new Set(projectSourcePaths(scan));
  const candidates = scan.files.filter(file => {
    if (file.type !== 'file') return false;
    const isCppHeader = ['.h', '.hpp'].includes(path.extname(file.relative).toLowerCase()) && boundary(file.relative, declaration);
    if (!implementation.has(file.relative) && !isCppHeader) return false;
    return !baseline.has(file.relative)
      && !isArchitectureNonSourcePath(file.relative, roots)
      && !/(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[^/]+$/i.test(file.relative);
  });

  const layers = new Map(declaration.layers.map((layer) => [layer.id, layer]));
  const issues = [];
  const inspected = new Set();
  const unsupportedFiles = [];

  // Discover .csproj units inside declared roots (used for both project-reference edges and owning .cs boundaries).
  const hasDotnetFiles = scan.files.some((file) => file.type === 'file' && /\.(?:csproj|cs)$/i.test(file.relative));
  const allCsproj = hasDotnetFiles
    ? scan.files
      .filter((file) => file.type === 'file' && /\.csproj$/i.test(file.relative) && !isArchitectureNonSourcePath(file.relative, roots))
      .sort((left, right) => left.relative.localeCompare(right.relative))
    : [];
  const csprojBoundaryByDir = new Map();
  const inspectedCsprojFiles = [];
  for (const proj of allCsproj) {
    let content;
    try {
      content = readText(proj.absolute);
    } catch {
      if (!baseline.has(proj.relative)) unsupportedFiles.push(proj.relative);
      continue;
    }
    const projBoundary = classifyDotnetProjectBoundary(proj.relative, content, declaration);
    if (!projBoundary) continue;
    csprojBoundaryByDir.set(path.posix.dirname(proj.relative), projBoundary);
    if (baseline.has(proj.relative) || /(^|\/)(?:test|tests|__tests__)\/|\.Tests?\.csproj$/i.test(proj.relative)) continue;
    inspectedCsprojFiles.push(proj.relative);
    inspected.add(proj.relative);
    const refs = extractCsprojReferences(content);
    if (refs.unsupported) unsupportedFiles.push(proj.relative);
    for (const ref of refs.references) {
      const resolved = resolveCsprojReference({ source: proj.relative, specifier: ref.specifier, files: fileSet });
      if (!resolved.supported) {
        unsupportedFiles.push(proj.relative);
        continue;
      }
      const targetDir = path.posix.dirname(resolved.target);
      const targetBoundary = csprojBoundaryByDir.get(targetDir)
        ?? (() => {
          const targetEntry = allCsproj.find((entry) => entry.relative === resolved.target);
          if (!targetEntry) return null;
          try {
            return classifyDotnetProjectBoundary(resolved.target, readText(targetEntry.absolute), declaration);
          } catch {
            return null;
          }
        })();
      if (!targetBoundary) continue;
      checkEdge({
        declaration,
        layers,
        fileSet,
        source: proj.relative,
        target: resolved.target,
        sourceBoundary: projBoundary,
        targetBoundary,
        issues,
        kind: 'dotnet',
      });
    }
  }

  const csBoundary = (relative) => {
    const direct = boundary(relative, declaration);
    if (direct) return direct;
    let dir = path.posix.dirname(relative);
    while (dir && dir !== '.') {
      if (csprojBoundaryByDir.has(dir)) return csprojBoundaryByDir.get(dir);
      const next = path.posix.dirname(dir);
      if (next === dir) break;
      dir = next;
    }
    return null;
  };

  // Pre-index repository C# namespaces so static `using` edges can check layer directions.
  const csNamespaceOwners = new Map();
  const csharpCandidates = new Map();
  if (hasDotnetFiles) {
    const candidateRelatives = new Set(candidates.map((candidate) => candidate.relative));
    for (const file of scan.files) {
      if (file.type !== 'file' || !CSHARP_EXTENSIONS.includes(path.extname(file.relative).toLowerCase())) continue;
      const owner = csBoundary(file.relative);
      if (!owner) continue;
      let content;
      try {
        content = readText(file.absolute);
      } catch {
        continue;
      }
      const parsed = extractCSharpReferences(content);
      for (const ns of parsed.namespaces) {
        if (!csNamespaceOwners.has(ns)) csNamespaceOwners.set(ns, []);
        csNamespaceOwners.get(ns).push({ file: file.relative, boundary: owner });
      }
      if (candidateRelatives.has(file.relative)) {
        csharpCandidates.set(file.relative, { file, parsed, owner });
      }
    }
  }

  for (const source of candidates) {
    const ext = path.extname(source.relative).toLowerCase();
    const isJsTs = JS_TS_EXTENSIONS.includes(ext);
    const isPy = PYTHON_EXTENSIONS.includes(ext);
    const isCpp = CPP_EXTENSIONS.includes(ext);
    const isCSharp = CSHARP_EXTENSIONS.includes(ext);
    if (!isJsTs && !isPy && !isCpp && !isCSharp) {
      unsupportedFiles.push(source.relative);
      continue;
    }
    const sourceBoundary = isCSharp ? csBoundary(source.relative) : boundary(source.relative, declaration);
    if (!sourceBoundary) {
      unsupportedFiles.push(source.relative);
      continue;
    }
    inspected.add(source.relative);

    let content;
    if (!isCSharp) {
      try {
        content = readText(source.absolute);
      } catch {
        unsupportedFiles.push(source.relative);
        continue;
      }
    }

    if (isJsTs) {
      const references = extractTypeScriptReferences(content);
      if (references.unsupported) unsupportedFiles.push(source.relative);
      for (const reference of references.references) {
        const resolved = resolveTypeScriptReference({ source: source.relative, specifier: reference.specifier, files: fileSet });
        if (!resolved.supported) {
          unsupportedFiles.push(source.relative);
          continue;
        }
        const target = resolved.target;
        if (!target || allowlisted(declaration, source.relative, target)) continue;
        const targetBoundary = boundary(target, declaration);
        if (!targetBoundary) {
          if (target && implementation.has(target)) unsupportedFiles.push(source.relative);
          continue;
        }
        checkEdge({ declaration, layers, fileSet, source: source.relative, target, sourceBoundary, targetBoundary, issues, kind: 'js-ts' });
      }
      continue;
    }

    if (isPy) {
      const references = extractPythonReferences(content);
      if (references.unsupported) unsupportedFiles.push(source.relative);
      for (const ref of references.references) {
        const resolved = resolvePythonReference({ source: source.relative, ref, roots, files: fileSet });
        if (!resolved.supported) {
          unsupportedFiles.push(source.relative);
          continue;
        }
        for (const target of resolved.targets) {
          if (!target || allowlisted(declaration, source.relative, target)) continue;
          const targetBoundary = boundary(target, declaration);
          if (!targetBoundary) {
            if (implementation.has(target)) unsupportedFiles.push(source.relative);
            continue;
          }
          checkEdge({ declaration, layers, fileSet, source: source.relative, target, sourceBoundary, targetBoundary, issues, kind: 'python' });
        }
      }
      continue;
    }

    if (isCpp) {
      const references = extractCppReferences(content);
      if (references.unsupported) unsupportedFiles.push(source.relative);
      for (const ref of references.references) {
        const resolved = resolveCppReference({ source: source.relative, ref, roots, files: fileSet });
        if (!resolved.supported) {
          unsupportedFiles.push(source.relative);
          continue;
        }
        const target = resolved.target;
        if (!target || allowlisted(declaration, source.relative, target)) continue;
        const targetBoundary = boundary(target, declaration);
        if (!targetBoundary) {
          if (implementation.has(target)) unsupportedFiles.push(source.relative);
          continue;
        }
        checkEdge({ declaration, layers, fileSet, source: source.relative, target, sourceBoundary, targetBoundary, issues, kind: 'cpp' });
      }
      continue;
    }

    const entry = csharpCandidates.get(source.relative);
    if (!entry) {
      unsupportedFiles.push(source.relative);
      continue;
    }
    if (entry.parsed.unsupported) unsupportedFiles.push(source.relative);
    for (const ns of entry.parsed.usings) {
      const owners = csNamespaceOwners.get(ns) ?? [];
      for (const targetOwner of owners) {
        if (targetOwner.file === source.relative || allowlisted(declaration, source.relative, targetOwner.file)) continue;
        checkEdge({
          declaration,
          layers,
          fileSet,
          source: source.relative,
          target: targetOwner.file,
          sourceBoundary,
          targetBoundary: targetOwner.boundary,
          issues,
          kind: 'dotnet',
        });
      }
    }
  }

  issues.sort((left, right) => `${left.source}\0${left.target}\0${left.rule}`.localeCompare(`${right.source}\0${right.target}\0${right.rule}`));
  const inspectedFiles = [...inspected].sort((left, right) => left.localeCompare(right));
  const unsupportedSet = new Set(unsupportedFiles);
  return {
    status: issues.length > 0 ? 'failed' : unsupportedSet.size > 0 ? 'stated-only' : inspectedFiles.length === 0 ? 'uncovered' : 'passed',
    issues,
    inspectedFiles,
    coverage: { candidateFiles: candidates.length + inspectedCsprojFiles.length, inspectedFiles: inspectedFiles.length, unsupportedFiles: unsupportedSet.size },
    unsupportedFiles: [...unsupportedSet].sort((left, right) => left.localeCompare(right)),
  };
}

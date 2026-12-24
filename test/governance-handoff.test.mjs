import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildGovernanceHandoff } from '../src/modules/governance/handoff-prompt.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(packageRoot, 'bin/aicg.js');

function config(overrides = {}) {
  return {
    interactionLanguage: 'zh-CN',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
    clients: ['codex', 'deepseek'],
    stacks: ['backend-java', 'generic-unknown'],
    technologyPackages: ['org.springframework.boot:spring-boot-starter-webmvc', 'vendor:new-runtime'],
    ...overrides,
  };
}

test('handoff treats every selected technology as live research work and keeps bootstrap honest', () => {
  const handoff = buildGovernanceHandoff({ root: '/sample/member-app', config: config(), phase: 'configured', configPath: 'aicg.config.json' });

  assert.equal(handoff.schemaVersion, 1);
  assert.equal(handoff.status, 'handoff-ready');
  assert.equal(handoff.frameworkStatus, 'bootstrap-only');
  assert.equal(handoff.research.status, 'unverified');
  assert.equal(handoff.research.scope, 'all-selected-technologies');
  assert.deepEqual(handoff.technologies, [
    'backend-java',
    'generic-unknown',
    'org.springframework.boot:spring-boot-starter-webmvc',
    'vendor:new-runtime',
  ]);

  for (const required of [
    '真实仓库',
    '所有已选择和实际发现的技术',
    '官方文档或其他一手资料',
    '目录结构',
    '架构备选',
    '开发、测试、安全、运维和迁移',
    '许可证',
    '付费 SDK',
    '外部成本',
    '固定模板只用于启动',
    'research-required',
    'unverified',
    'handoff-ready',
    'aicg check . --json --enforce',
  ]) assert.match(handoff.prompt, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(handoff.prompt, /backend-java、generic-unknown、org\.springframework\.boot:spring-boot-starter-webmvc、vendor:new-runtime/);
  assert.match(handoff.prompt, /aicg init \. --config aicg\.config\.json --dry-run/);
  assert.match(handoff.prompt, /不能称为“治理框架已完成”/);
});

test('applied and configured handoffs share the same research contract while changing only the setup step', () => {
  const configured = buildGovernanceHandoff({ root: '/sample/member-app', config: config(), phase: 'configured' });
  const applied = buildGovernanceHandoff({ root: '/sample/member-app', config: config(), phase: 'applied' });

  assert.deepEqual(applied.research, configured.research);
  assert.deepEqual(applied.technologies, configured.technologies);
  assert.match(applied.prompt, /不要重新运行 aicg init/);
  assert.doesNotMatch(applied.prompt, /aicg init \. --config/);
  assert.match(applied.prompt, /aicg check \. --json --enforce/);
});

test('handoff CLI emits the same structured contract from a saved base configuration', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-handoff-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'aicg.config.json'), JSON.stringify(config()));

  const result = spawnSync(process.execPath, [bin, 'handoff', root, '--config', 'aicg.config.json', '--json'], {
    cwd: packageRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const handoff = JSON.parse(result.stdout);
  assert.equal(handoff.status, 'handoff-ready');
  assert.equal(handoff.phase, 'configured');
  assert.equal(handoff.configPath, 'aicg.config.json');
  assert.match(handoff.prompt, /所有已选择和实际发现的技术/);
});

test('CLI configuration validation returns the same handoff without a second authoring flow', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-config-handoff-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(root, 'aicg.config.json');
  fs.writeFileSync(configPath, JSON.stringify(config()));

  const result = spawnSync(process.execPath, [bin, 'config', 'validate', root, '--config', configPath, '--json'], {
    cwd: packageRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.valid, true);
  assert.equal(payload.handoff.status, 'handoff-ready');
  assert.equal(payload.handoff.phase, 'configured');
  assert.match(payload.handoff.prompt, /固定模板只用于启动/);
});

test('v2 governance guidance covers locale, lifecycle, and phase combinations with ordering and boundaries', () => {
  for (const locale of ['zh-CN', 'en']) {
    for (const lifecycle of ['existing', 'greenfield']) {
      for (const phase of ['configured', 'applied']) {
        const handoff = buildGovernanceHandoff({
          root: '/sample/member-app',
          config: config({
            interactionLanguage: locale,
            initialization: lifecycle === 'existing'
              ? { lifecycle, existingCodeStrategy: 'keep-existing', source: 'config' }
              : { lifecycle, source: 'config' },
            features: { architectureDocumentation: true },
          }),
          phase,
          configPath: phase === 'applied' ? '.ai-governance/config.json' : 'aicg.config.json',
          locale,
        });
        const prompt = handoff.prompt;
        const idx2 = prompt.indexOf('\n2. ');
        const idx2a = prompt.indexOf('\n2a. ');
        const idx2b = prompt.indexOf('\n2b. ');
        const idx3 = prompt.indexOf('\n3. ');
        const idx5 = prompt.indexOf('\n5. ');
        const idx5a = prompt.indexOf('\n5a. ');
        const idx6 = prompt.indexOf('\n6. ');
        assert.ok(idx2 !== -1 && idx2a > idx2 && idx2b > idx2a && idx3 > idx2b, `${locale}/${lifecycle}/${phase} checklist 2..3 order`);
        assert.ok(idx5 !== -1 && idx5a > idx5 && idx6 > idx5a, `${locale}/${lifecycle}/${phase} checklist 5..6 order`);

        if (locale === 'zh-CN') {
          if (lifecycle === 'existing') {
            assert.match(prompt, /先选一条有证据的业务流程/);
            assert.match(prompt, /找不到可追踪的业务流程，明确报告缺口/);
            assert.match(prompt, /保留旧代码不代表沿用旧缺陷/);
            assert.doesNotMatch(prompt, /没有实现时，只依据需求和已确认决策/);
          } else {
            assert.match(prompt, /没有实现时，只依据需求和已确认决策/);
            assert.match(prompt, /不虚构源码、文件、调用关系、测试、实现或验证结果/);
            assert.doesNotMatch(prompt, /先选一条有证据的业务流程/);
          }
          assert.match(prompt, /按变化原因划分职责，避免按行数拆分或预建空层/);
          assert.match(prompt, /现状数量和示例不得自动变成硬规则/);
          assert.match(prompt, /适用范围（新代码和旧文件中的改动）、正确做法、反例、验证方法/);
          assert.match(prompt, /区分自动检查、行为测试和独立评审，应查却零覆盖记为未验证/);
          assert.match(prompt, /遵守已有授权和采纳流程，不改业务代码/);
          assert.match(prompt, /再用一项后续变更检验指南/);
          assert.match(prompt, /候选 Skill 不自动视为已采纳/);
          assert.match(prompt, /research-required/);
          assert.match(prompt, /unverified/);
          assert.match(prompt, /aicg check \. --json --enforce/);
          if (phase === 'configured') assert.match(prompt, /init \. --config aicg\.config\.json --dry-run/);
          else assert.match(prompt, /不要重新运行 aicg init/);
        } else {
          if (lifecycle === 'existing') {
            assert.match(prompt, /Start with one evidenced business flow/);
            assert.match(prompt, /if no traceable business flow exists in the current repository, report the gap explicitly/);
            assert.match(prompt, /preserving legacy code does not endorse legacy defects/);
            assert.doesNotMatch(prompt, /When no implementation exists yet/);
          } else {
            assert.match(prompt, /When no implementation exists yet, use only requirements and confirmed decisions/);
            assert.match(prompt, /never invent source files, call paths, tests, implementation, or verification results/);
            assert.doesNotMatch(prompt, /Start with one evidenced business flow/);
          }
          assert.match(prompt, /Split responsibilities by reason to change rather than line count or speculative empty layers/);
          assert.match(prompt, /Current counts and examples must not automatically become hard rules/);
          assert.match(prompt, /scope \(new code and changes in existing files\), positive and negative examples, and verification methods/);
          assert.match(prompt, /Distinguish automated checks, behavioral tests, and independent review; record zero coverage on an applicable check as unverified/);
          assert.match(prompt, /Respect existing authorization and adoption workflows, and do not modify product code/);
          assert.match(prompt, /Self-check the guide against one follow-up change/);
          assert.match(prompt, /candidate Skills are not automatically adopted/);
          assert.match(prompt, /research-required/);
          assert.match(prompt, /unverified/);
          assert.match(prompt, /aicg check \. --json --enforce/);
          if (phase === 'configured') assert.match(prompt, /init \. --config aicg\.config\.json --dry-run/);
          else assert.match(prompt, /do not run aicg init again/);
        }
      }
    }
  }
});

test('v2 guidance preserves memory policy combinations across locales', () => {
  const memoryCases = [
    {
      features: { knowledge: false, brownfieldEnrichment: 'off' },
      'zh-CN': /业务记忆已关闭，保留原记录/,
      en: /Business Memory is disabled/,
    },
    {
      features: { knowledge: true, brownfieldEnrichment: 'off' },
      'zh-CN': /历史补录已关闭，后续行为变更仍须同步业务记忆/,
      en: /Historical enrichment is disabled\. Future behavior changes still require business Memory updates/,
    },
    {
      features: { knowledge: true, brownfieldEnrichment: 'on' },
      'zh-CN': /用代码和测试证据补全每个开发单元的开发文档、Memory 与项目约束/,
      en: /Complete development-unit guidance, Memory, and project constraints from code and test evidence/,
    },
  ];
  for (const entry of memoryCases) {
    for (const locale of ['zh-CN', 'en']) {
      const prompt = buildGovernanceHandoff({
        root: '/sample/member-app',
        config: config({ interactionLanguage: locale, features: entry.features }),
        phase: 'applied',
        configPath: '.ai-governance/config.json',
        locale,
      }).prompt;
      assert.match(prompt, entry[locale]);
      assert.match(prompt, /\n2a\. /);
      assert.match(prompt, /\n2b\. /);
      assert.match(prompt, /\n5a\. /);
    }
  }
});

test('handoff CLI emits v2 bilingual guidance for configured greenfield and applied existing repos', (context) => {
  const configuredRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-handoff-greenfield-'));
  const appliedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-handoff-applied-'));
  context.after(() => {
    fs.rmSync(configuredRoot, { recursive: true, force: true });
    fs.rmSync(appliedRoot, { recursive: true, force: true });
  });

  fs.writeFileSync(
    path.join(configuredRoot, 'aicg.config.json'),
    JSON.stringify(config({
      stacks: ['frontend-react'],
      technologyPackages: [],
      initialization: { lifecycle: 'greenfield', source: 'config' },
    })),
  );
  fs.mkdirSync(path.join(appliedRoot, '.ai-governance'), { recursive: true });
  fs.writeFileSync(
    path.join(appliedRoot, '.ai-governance/config.json'),
    JSON.stringify(config({
      stacks: ['frontend-react'],
      technologyPackages: [],
      initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
    })),
  );

  for (const locale of ['zh-CN', 'en']) {
    const configuredResult = spawnSync(
      process.execPath,
      [bin, 'handoff', configuredRoot, '--config', 'aicg.config.json', '--locale', locale, '--json'],
      { cwd: packageRoot, encoding: 'utf8' },
    );
    assert.equal(configuredResult.status, 0, configuredResult.stderr || configuredResult.stdout);
    const configuredHandoff = JSON.parse(configuredResult.stdout);
    assert.equal(configuredHandoff.phase, 'configured');
    assert.match(configuredHandoff.prompt, locale === 'zh-CN' ? /没有实现时，只依据需求和已确认决策/ : /When no implementation exists yet/);
    assert.match(configuredHandoff.prompt, locale === 'zh-CN' ? /init \. --config aicg\.config\.json --dry-run/ : /init \. --config aicg\.config\.json --dry-run/);
    assert.match(configuredHandoff.prompt, locale === 'zh-CN' ? /再用一项后续变更检验指南/ : /Self-check the guide against one follow-up change/);

    const appliedResult = spawnSync(
      process.execPath,
      [bin, 'handoff', appliedRoot, '--locale', locale, '--json'],
      { cwd: packageRoot, encoding: 'utf8' },
    );
    assert.equal(appliedResult.status, 0, appliedResult.stderr || appliedResult.stdout);
    const appliedHandoff = JSON.parse(appliedResult.stdout);
    assert.equal(appliedHandoff.phase, 'applied');
    assert.match(appliedHandoff.prompt, locale === 'zh-CN' ? /先选一条有证据的业务流程/ : /Start with one evidenced business flow/);
    assert.match(appliedHandoff.prompt, locale === 'zh-CN' ? /不要重新运行 aicg init/ : /do not run aicg init again/);
    assert.match(appliedHandoff.prompt, locale === 'zh-CN' ? /再用一项后续变更检验指南/ : /Self-check the guide against one follow-up change/);
  }
});

test('v3 governance guidance covers entrypoints, service guarantees, identifier tracing, and tool usage across locales, lifecycles, and phases', () => {
  for (const locale of ['zh-CN', 'en']) {
    for (const lifecycle of ['existing', 'greenfield']) {
      for (const phase of ['configured', 'applied']) {
        const handoff = buildGovernanceHandoff({
          root: '/sample/member-app',
          config: config({
            interactionLanguage: locale,
            initialization: lifecycle === 'existing'
              ? { lifecycle, existingCodeStrategy: 'keep-existing', source: 'config' }
              : { lifecycle, source: 'config' },
            features: { architectureDocumentation: true, knowledge: true },
          }),
          phase,
          configPath: phase === 'applied' ? '.ai-governance/config.json' : 'aicg.config.json',
          locale,
        });
        const prompt = handoff.prompt;
        const idx2b = prompt.indexOf('\n2b. ');
        const idx2c = prompt.indexOf('\n2c. ');
        const idx3 = prompt.indexOf('\n3. ');
        assert.ok(idx2b !== -1 && idx2c > idx2b && idx3 > idx2c, `${locale}/${lifecycle}/${phase} checklist 2b..2c..3 order`);

        if (locale === 'zh-CN') {
          assert.match(prompt, /禁止猜测业务规则/);
          assert.match(prompt, /重复操作、旧状态、拒绝/);
          assert.match(prompt, /恢复/);
          assert.match(prompt, /跨模块.*业务标识/);
          assert.match(prompt, /两个不同值/);
          assert.match(prompt, /硬编码默认值、链路中丢失/);
          assert.match(prompt, /aicg route \. --text "<task>" --paths <files>/);
          assert.match(prompt, /aicg sync \. --refresh-memory --dry-run/);
          assert.match(prompt, /仅依据生成的指南/);
          if (lifecycle === 'existing') {
            assert.match(prompt, /列出同一业务操作的全部入口.*唯一公共规则归属/);
            assert.match(prompt, /区分组件交互状态与服务层当前真实保证/);
            assert.match(prompt, /把观察到的源码事实、改进建议和未确认决定分开/);
          } else {
            assert.match(prompt, /拟议设计与验收标准/);
            assert.match(prompt, /拟议传播契约.*拟议验收用例/);
          }
        } else {
          assert.match(prompt, /never guess business rules/);
          assert.match(prompt, /duplicate operations, stale state, rejection, and recovery/);
          assert.match(prompt, /cross-module business identifier/);
          assert.match(prompt, /two distinct values|dual-value switch/);
          assert.match(prompt, /hardcoding|hardcoded defaults/);
          assert.match(prompt, /aicg route \. --text "<task>" --paths <files>/);
          assert.match(prompt, /aicg sync \. --refresh-memory --dry-run/);
          assert.match(prompt, /Using only the generated guides/);
          if (lifecycle === 'existing') {
            assert.match(prompt, /all evidenced entrypoints for the same business operation.*single shared rule owner/);
            assert.match(prompt, /separate component interaction state from what the service layer actually guarantees today/);
            assert.match(prompt, /separate observed facts, recommendations, and unconfirmed decisions/);
          } else {
            assert.match(prompt, /proposed design and acceptance criteria/);
            assert.match(prompt, /proposed end-to-end propagation contract.*dual-value switch acceptance cases/);
          }
        }
      }
    }
  }
});

test('v3 handoff respects disabled business memory without instructing index refresh', () => {
  for (const locale of ['zh-CN', 'en']) {
    const prompt = buildGovernanceHandoff({
      root: '/sample/member-app',
      config: config({
        interactionLanguage: locale,
        features: { knowledge: false, brownfieldEnrichment: 'off' },
      }),
      phase: 'applied',
      configPath: '.ai-governance/config.json',
      locale,
    }).prompt;
    assert.doesNotMatch(prompt, /--refresh-memory/);
    assert.match(prompt, locale === 'zh-CN' ? /不生成、不刷新也不导入业务记忆索引/ : /do not generate, refresh, or import business memory indexes/);
  }
});

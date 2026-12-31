import type {
  AssetMappingConfig,
  AtlasDocument,
  LineTemplateFile,
  PerformanceCandidate,
  PerformanceContentFile,
  PerformancePoolFile,
  PerformanceTuningFile,
} from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  ATLAS_IMAGE_NAME,
  DEFAULT_ASSET_FALLBACK_CHAIN,
  DEFAULT_TUNING,
  EDITOR_FORMAT_VERSION,
  EXPORT_PATHS,
} from '../src/lib/constants';
import { DEFORM_RESERVED_NOTE, createDefaultDeformConfig } from '../src/lib/deform';
import {
  buildExport,
  createAtlasImageFile,
  exportAssetMappingFile,
  exportJsonText,
  exportLineTemplatesFile,
  exportPerformanceContentFile,
  exportPerformancePoolFile,
  exportTuningFile,
  parseProject,
  serializeProject,
  type AssetMappingFile,
  type ExportResult,
} from '../src/lib/export';
import {
  addFrame,
  setFallbackChain,
  updateTuningOverride,
  type EditorProject,
} from '../src/lib/project';
import {
  validateAtlasDocument,
  validateLineTemplatesFile,
  validatePerformanceContentFile,
  validatePerformancePoolFile,
  validateProject,
  validateTuningFile,
} from '../src/lib/validation';
import {
  createValidProject,
  makeCandidate,
  makeFrame,
  makeTemplate,
  withCandidates,
} from './helpers';

function parseError(text: string): string {
  const result = parseProject(text);
  if (result.ok) throw new Error('期望解析失败，但实际解析成功');
  return result.error;
}

function parseJsonFile<T>(result: ExportResult, path: string): T {
  const file = result.files.find((item) => item.path === path);
  if (!file) throw new Error(`缺少导出文件：${path}`);
  expect(file.kind).toBe('json');
  expect(typeof file.content).toBe('string');
  return JSON.parse(file.content as string) as T;
}

function requireMood(file: PerformanceTuningFile) {
  const mood = file.tuning.mood;
  if (!mood) throw new Error('导出调优缺少 mood');
  return mood;
}

function requireBond(file: PerformanceTuningFile) {
  const bond = file.tuning.bond;
  if (!bond) throw new Error('导出调优缺少 bond');
  return bond;
}

const REQUIRED_CHAIN = ['{kind}:{mood}:{name}', '{kind}:neutral:{name}', '{kind}:idle'];
const CUSTOM_CHAIN = [...REQUIRED_CHAIN, 'custom:{name}'];
const OVERRIDE_CHAIN = [...REQUIRED_CHAIN, 'override:{name}'];

describe('export 导出文件构造', () => {
  it('导出候选池：保留有效字段、省略空 lineTemplateId/缺失可选字段并深拷贝数组', () => {
    const defaultProject = createValidProject();
    const defaultPool = exportPerformancePoolFile(defaultProject);
    expect(defaultPool.formatVersion).toBe(EDITOR_FORMAT_VERSION);
    expect(defaultPool.candidates).toEqual([
      {
        id: 'cand_success',
        event: 'success',
        action: 'idle',
        emotion: 'neutral',
        durationMs: 2400,
        weight: 2,
        minLevel: 'stranger',
        cooldownKey: 'success',
        interruptible: true,
        effects: ['sparkle'],
        lineTemplateId: 'line_success',
      },
    ]);
    defaultPool.candidates[0]?.effects?.push('extra');
    expect(defaultProject.candidates[0]?.effects).toEqual(['sparkle']);

    const bare: PerformanceCandidate = {
      id: 'c_bare',
      event: 'receive',
      action: 'idle',
      emotion: 'neutral',
      durationMs: 1200,
      weight: 0.5,
      minLevel: 'stranger',
      cooldownKey: 'receive',
      interruptible: false,
      lineTemplateId: '   ',
      moods: ['happy'],
      tags: ['demo'],
    };
    const barePool = exportPerformancePoolFile(withCandidates(createValidProject(), [bare]));
    expect(barePool.candidates).toHaveLength(1);
    const exported = barePool.candidates[0];
    expect(exported).toBeDefined();
    if (exported) {
      expect(exported).toEqual({
        id: 'c_bare',
        event: 'receive',
        action: 'idle',
        emotion: 'neutral',
        durationMs: 1200,
        weight: 0.5,
        minLevel: 'stranger',
        cooldownKey: 'receive',
        interruptible: false,
        moods: ['happy'],
        tags: ['demo'],
      });
      expect('lineTemplateId' in exported).toBe(false);
      expect('effects' in exported).toBe(false);
      exported.moods?.push('sad');
      exported.tags?.push('mutated');
    }
    expect(bare.moods).toEqual(['happy']);
    expect(bare.tags).toEqual(['demo']);
  });

  it('导出台词模板：保留 tags 并深拷贝', () => {
    const base = createValidProject();
    const tagged = makeTemplate('line_tagged', {
      eventType: 'receive',
      mood: 'happy',
      text: '{name} 收到',
      tags: ['g1', 'g2'],
    });
    const project: EditorProject = { ...base, lineTemplates: [...base.lineTemplates, tagged] };
    const file = exportLineTemplatesFile(project);
    expect(file.formatVersion).toBe(EDITOR_FORMAT_VERSION);
    expect(file.templates).toEqual(project.lineTemplates);
    expect(file.templates[0]).not.toBe(project.lineTemplates[0]);
    const exportedTagged = file.templates[1];
    expect(exportedTagged).not.toBe(tagged);
    expect(exportedTagged?.tags).not.toBe(tagged.tags);
    exportedTagged?.tags?.push('mutated');
    expect(tagged.tags).toEqual(['g1', 'g2']);
  });

  it('导出调优：合并默认值、深拷贝隔离、回退链取映射并在显式覆盖时优先', () => {
    const base = createValidProject();
    const first = exportTuningFile(base);
    const second = exportTuningFile(base);
    expect(first.formatVersion).toBe(EDITOR_FORMAT_VERSION);
    expect(first.tuning).toEqual(DEFAULT_TUNING);
    expect(first.tuning).not.toBe(DEFAULT_TUNING);
    const firstMood = requireMood(first);
    expect(firstMood).not.toBe(DEFAULT_TUNING.mood);
    firstMood.step = 0.99;
    expect(requireMood(second).step).toBe(DEFAULT_TUNING.mood.step);
    expect(DEFAULT_TUNING.mood.step).toBe(0.15);

    const partial = updateTuningOverride(base, {
      mood: { step: 0.25 },
      bond: { interactionGain: 4 },
      defaultBeats: {
        success: { lineDelayMs: 50, actionStartMs: 100, effectStartMs: 20, holdMs: 900 },
      },
    });
    const partialFile = exportTuningFile(partial);
    const partialMood = requireMood(partialFile);
    const partialBond = requireBond(partialFile);
    expect(partialMood.step).toBe(0.25);
    expect(partialMood.inertia).toBe(DEFAULT_TUNING.mood.inertia);
    expect(partialBond.interactionGain).toBe(4);
    expect(partialBond.thresholds).toEqual(DEFAULT_TUNING.bond.thresholds);
    expect(partialFile.tuning.defaultBeats.success).toEqual({
      lineDelayMs: 50,
      actionStartMs: 100,
      effectStartMs: 20,
      holdMs: 900,
    });
    expect(partialFile.tuning.defaultBeats.error).toEqual(DEFAULT_TUNING.defaultBeats.error);
    expect(partialFile.tuning.assetFallbackChain).toEqual(DEFAULT_ASSET_FALLBACK_CHAIN);

    const synced = exportTuningFile(setFallbackChain(base, CUSTOM_CHAIN));
    expect(synced.tuning.assetFallbackChain).toEqual(CUSTOM_CHAIN);
    expect(validateTuningFile(synced)).toEqual([]);

    const overridden = updateTuningOverride(setFallbackChain(base, CUSTOM_CHAIN), {
      assetFallbackChain: OVERRIDE_CHAIN,
    });
    expect(exportTuningFile(overridden).tuning.assetFallbackChain).toEqual(OVERRIDE_CHAIN);

    const noMappingChain: EditorProject = {
      ...base,
      assetMapping: { ...base.assetMapping, fallbackChain: undefined as unknown as string[] },
    };
    expect(exportTuningFile(noMappingChain).tuning.assetFallbackChain).toEqual(DEFAULT_ASSET_FALLBACK_CHAIN);
  });

  it('导出素材映射：深拷贝且容器缺失时回落为空表/默认回退链', () => {
    const base = setFallbackChain(createValidProject(), CUSTOM_CHAIN);
    const file = exportAssetMappingFile(base);
    expect(file.formatVersion).toBe(EDITOR_FORMAT_VERSION);
    expect(file.mapping).toEqual(base.assetMapping);
    expect(file.mapping).not.toBe(base.assetMapping);
    expect(file.mapping.actions).not.toBe(base.assetMapping.actions);
    expect(file.mapping.fallbackChain).not.toBe(base.assetMapping.fallbackChain);
    file.mapping.actions.idle = 'changed';
    file.mapping.fallbackChain.push('mutated');
    expect(base.assetMapping.actions.idle).toBe('idle');
    expect(base.assetMapping.fallbackChain).toEqual(CUSTOM_CHAIN);

    const degenerate: EditorProject = {
      ...createValidProject(),
      assetMapping: {
        actions: undefined,
        emotions: null,
        effects: undefined,
        fallbackChain: null,
      } as unknown as AssetMappingConfig,
    };
    expect(exportAssetMappingFile(degenerate).mapping).toEqual({
      actions: {},
      emotions: {},
      effects: {},
      fallbackChain: DEFAULT_ASSET_FALLBACK_CHAIN,
    });
  });

  it('JSON 文本格式、工程序列化与图集图片文件描述', () => {
    expect(exportJsonText({ a: 1, b: ['x'] })).toBe('{\n  "a": 1,\n  "b": [\n    "x"\n  ]\n}\n');
    expect(exportJsonText(undefined)).toBe('null\n');
    expect(exportJsonText('hi')).toBe('"hi"\n');

    const project = createValidProject();
    const text = serializeProject(project);
    expect(text).toBe(exportJsonText(project));
    expect(text.endsWith('\n')).toBe(true);
    expect(JSON.parse(text)).toEqual(project);

    const png = new Uint8Array([137, 80, 78, 71]);
    const imageFile = createAtlasImageFile(png);
    expect(imageFile.path).toBe(EXPORT_PATHS.atlasImage);
    expect(imageFile.path).toBe('src/renderer/phaser/assets/atlases/atlas.png');
    expect(imageFile.kind).toBe('png');
    expect(imageFile.content).toBe(png);
    expect(imageFile.description).toContain('图集位图');
  });
});

describe('export buildExport', () => {
  it('合法工程生成 6 个 JSON 文件，路径与内容可再次通过产物校验', () => {
    const project = createValidProject();
    const result = buildExport(project);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.files.map((file) => file.path)).toEqual([
      EXPORT_PATHS.pool,
      EXPORT_PATHS.lines,
      EXPORT_PATHS.tuning,
      EXPORT_PATHS.assetMapping,
      EXPORT_PATHS.performanceContent,
      EXPORT_PATHS.atlasJson,
    ]);
    for (const file of result.files) {
      expect(file.kind).toBe('json');
      expect(typeof file.content).toBe('string');
      expect((file.content as string).endsWith('\n')).toBe(true);
      expect(file.description.length).toBeGreaterThan(0);
    }

    const pool = parseJsonFile<PerformancePoolFile>(result, EXPORT_PATHS.pool);
    expect(pool).toEqual(exportPerformancePoolFile(project));
    expect(validatePerformancePoolFile(pool)).toEqual([]);

    const lines = parseJsonFile<LineTemplateFile>(result, EXPORT_PATHS.lines);
    expect(lines).toEqual(exportLineTemplatesFile(project));
    expect(validateLineTemplatesFile(lines)).toEqual([]);

    const tuning = parseJsonFile<PerformanceTuningFile>(result, EXPORT_PATHS.tuning);
    expect(tuning).toEqual(exportTuningFile(project));
    expect(validateTuningFile(tuning)).toEqual([]);

    const mapping = parseJsonFile<AssetMappingFile>(result, EXPORT_PATHS.assetMapping);
    expect(mapping).toEqual(exportAssetMappingFile(project));
    expect(mapping.mapping).toEqual(project.assetMapping);

    const content = parseJsonFile<PerformanceContentFile>(result, EXPORT_PATHS.performanceContent);
    expect(content).toEqual(exportPerformanceContentFile(project));
    expect(content.formatVersion).toBe(EDITOR_FORMAT_VERSION);
    expect(content.content).toEqual(project.performanceContent);
    expect(validatePerformanceContentFile(content)).toEqual([]);

    const atlas = parseJsonFile<AtlasDocument>(result, EXPORT_PATHS.atlasJson);
    expect(atlas).toEqual(result.atlas?.document);
    expect(validateAtlasDocument(atlas)).toEqual([]);
    expect(atlas.meta).toEqual({
      image: ATLAS_IMAGE_NAME,
      width: 134,
      height: 68,
      version: EDITOR_FORMAT_VERSION,
    });
    expect(result.atlas?.packed.placements).toHaveLength(2);
    expect(result.atlas?.packed.width).toBe(134);
    expect(result.atlas?.packed.height).toBe(68);
  });

  it('调优导出与素材映射回退链保持同步，显式覆盖优先', () => {
    let project = setFallbackChain(createValidProject(), CUSTOM_CHAIN);
    project = updateTuningOverride(project, {
      mood: { step: 0.25 },
      bond: { thresholds: { familiar: 10, trusted: 20, close: 40 } },
    });
    expect(validateProject(project)).toEqual([]);

    const result = buildExport(project);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);

    const tuning = parseJsonFile<PerformanceTuningFile>(result, EXPORT_PATHS.tuning);
    expect(tuning.tuning.assetFallbackChain).toEqual(CUSTOM_CHAIN);
    expect(requireMood(tuning).step).toBe(0.25);
    expect(requireBond(tuning).thresholds).toEqual({ familiar: 10, trusted: 20, close: 40 });
    expect(requireBond(tuning).interactionGain).toBe(DEFAULT_TUNING.bond.interactionGain);
    expect(validateTuningFile(tuning)).toEqual([]);

    const mapping = parseJsonFile<AssetMappingFile>(result, EXPORT_PATHS.assetMapping);
    expect(mapping.mapping.fallbackChain).toEqual(CUSTOM_CHAIN);

    const explicit = updateTuningOverride(project, { assetFallbackChain: OVERRIDE_CHAIN });
    expect(validateProject(explicit)).toEqual([]);
    const explicitResult = buildExport(explicit);
    expect(explicitResult.ok).toBe(true);
    const explicitTuning = parseJsonFile<PerformanceTuningFile>(explicitResult, EXPORT_PATHS.tuning);
    expect(explicitTuning.tuning.assetFallbackChain).toEqual(OVERRIDE_CHAIN);
  });

  it('警告不阻断导出，并保留工程 warning 与图集构建 warning', () => {
    const project = addFrame(createValidProject(), makeFrame('frame_extra', 'idle_extra', { x: 128, y: 0 }));
    const result = buildExport(project);
    expect(result.ok).toBe(true);
    expect(result.files).toHaveLength(6);
    expect(result.issues.some((issue) => issue.severity === 'error')).toBe(false);
    expect(
      result.issues.some((issue) => issue.severity === 'warn' && issue.code === 'FRAME_UNUSED'),
    ).toBe(true);
    expect(
      result.issues.some(
        (issue) => issue.severity === 'warn' && issue.code === 'ATLAS_BUILD_WARNING' && issue.message.includes('FRAME_UNUSED'),
      ),
    ).toBe(true);
    const atlas = parseJsonFile<AtlasDocument>(result, EXPORT_PATHS.atlasJson);
    expect(atlas.frames.map((frame) => frame.name)).toContain('idle_extra');
    expect(validateAtlasDocument(atlas)).toEqual([]);
  });

  it('候选未绑定台词时仍可导出，候选池中省略空 lineTemplateId', () => {
    const project = withCandidates(createValidProject(), [
      makeCandidate('c_noline', { lineTemplateId: '', effects: ['sparkle'] }),
    ]);
    const result = buildExport(project);
    expect(result.ok).toBe(true);
    expect(result.files).toHaveLength(6);
    expect(
      result.issues.some((issue) => issue.severity === 'warn' && issue.code === 'CANDIDATE_NO_LINE'),
    ).toBe(true);
    const pool = parseJsonFile<PerformancePoolFile>(result, EXPORT_PATHS.pool);
    expect(pool.candidates).toHaveLength(1);
    const candidate = pool.candidates[0];
    expect(candidate).toBeDefined();
    if (candidate) {
      expect('lineTemplateId' in candidate).toBe(false);
      expect(candidate.effects).toEqual(['sparkle']);
    }
    expect(validatePerformancePoolFile(pool)).toEqual([]);
  });

  it('工程存在 error 时直接阻断导出', () => {
    const project = withCandidates(createValidProject(), [
      makeCandidate('c_bad', { durationMs: 100, effects: ['sparkle'] }),
    ]);
    const result = buildExport(project);
    expect(result.ok).toBe(false);
    expect(result.files).toEqual([]);
    expect(result.atlas).toBeUndefined();
    expect(result.issues.some((issue) => issue.code === 'CANDIDATE_DURATION')).toBe(true);
    expect(result.issues.some((issue) => issue.severity === 'error')).toBe(true);
  });

  it('空文本或被 core 判为未知的占位符会阻断导出，避免产物被 core 丢弃', () => {
    const base = createValidProject();

    const emptyTemplateProject: EditorProject = {
      ...base,
      lineTemplates: base.lineTemplates.map((item) => ({ ...item, text: '   ' })),
    };
    const emptyResult = buildExport(emptyTemplateProject);
    expect(emptyResult.ok).toBe(false);
    expect(emptyResult.files).toEqual([]);
    expect(
      emptyResult.issues.some(
        (issue) => issue.severity === 'error' && issue.code === 'LINE_TEMPLATE_EMPTY_TEXT',
      ),
    ).toBe(true);

    const legacyPlaceholderProject: EditorProject = {
      ...base,
      lineTemplates: base.lineTemplates.map((item) => ({ ...item, text: '出错了：{reason}' })),
    };
    const placeholderResult = buildExport(legacyPlaceholderProject);
    expect(placeholderResult.ok).toBe(false);
    expect(placeholderResult.files).toEqual([]);
    expect(
      placeholderResult.issues.some(
        (issue) => issue.severity === 'error' && issue.code === 'PLACEHOLDER_UNKNOWN',
      ),
    ).toBe(true);
  });

  it('图集打包失败时返回 ATLAS_BUILD_FAILED 并阻断导出', () => {
    const base = createValidProject();
    const wideFrames = base.frames.map((frame) => ({ ...frame, anchor: { ...frame.anchor }, w: 3000 }));
    const wide: EditorProject = { ...base, frames: wideFrames };
    // 工程级校验不限制单帧宽度；默认 maxWidth=2048 的打包器会在此抛错
    expect(validateProject(wide)).toEqual([]);
    const result = buildExport(wide);
    expect(result.ok).toBe(false);
    expect(result.files).toEqual([]);
    expect(result.atlas).toBeUndefined();
    expect(result.issues.some((issue) => issue.code === 'ATLAS_BUILD_FAILED')).toBe(true);
    expect(result.issues.some((issue) => issue.severity === 'error' && issue.code === 'ATLAS_BUILD_FAILED')).toBe(
      true,
    );
  });
});

describe('export parseProject / serializeProject', () => {
  it('完整工程序列化后解析可无损往返', () => {
    let project = setFallbackChain(createValidProject(), CUSTOM_CHAIN);
    project = updateTuningOverride(project, {
      mood: { step: 0.2 },
      bond: { thresholds: { familiar: 10, trusted: 20, close: 40 } },
      defaultBeats: { success: { lineDelayMs: 30, actionStartMs: 60, effectStartMs: 10, holdMs: 800 } },
    });
    project = { ...project, name: '往返工程', updatedAt: 123456789 };

    const parsed = parseProject(serializeProject(project));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.project).toEqual(project);
      expect(parsed.project).not.toBe(project);
      expect(parsed.project.frames).not.toBe(project.frames);
      expect(parsed.project.frames[0]).not.toBe(project.frames[0]);
      expect(parsed.project.candidates).not.toBe(project.candidates);
      expect(parsed.project.assetMapping.fallbackChain).toEqual(CUSTOM_CHAIN);
      expect(parsed.project.assetMapping.fallbackChain).not.toBe(project.assetMapping.fallbackChain);
    }
  });

  it('最小工程与缺失/空容器时宽容补齐默认值', () => {
    const minimal = parseProject(JSON.stringify({ formatVersion: '1.0.0' }));
    expect(minimal.ok).toBe(true);
    if (minimal.ok) {
      const project = minimal.project;
      expect(project.formatVersion).toBe('1.0.0');
      expect(project.name).toBe('未命名工程');
      expect(project.updatedAt).toBe(0);
      expect(project.sources).toEqual([]);
      expect(project.frames).toEqual([]);
      expect(project.animations).toEqual([]);
      expect(project.candidates).toEqual([]);
      expect(project.lineTemplates).toEqual([]);
      expect(project.tuningOverride).toEqual({});
      expect(project.assetMapping).toEqual({
        actions: {},
        emotions: {},
        effects: {},
        fallbackChain: DEFAULT_ASSET_FALLBACK_CHAIN,
      });
      expect(project.assetMapping.fallbackChain).not.toBe(DEFAULT_ASSET_FALLBACK_CHAIN);
      expect(project.deform).toEqual(createDefaultDeformConfig());
    }

    const nulls = parseProject(
      JSON.stringify({
        formatVersion: '1.0.0',
        assetMapping: null,
        tuningOverride: null,
        deform: null,
      }),
    );
    expect(nulls.ok).toBe(true);
    if (nulls.ok) {
      expect(nulls.project.assetMapping).toEqual({
        actions: {},
        emotions: {},
        effects: {},
        fallbackChain: DEFAULT_ASSET_FALLBACK_CHAIN,
      });
      expect(nulls.project.tuningOverride).toEqual({});
      expect(nulls.project.deform).toEqual(createDefaultDeformConfig());
    }
  });

  it('宽松归一化版本、名称、映射表、回退链、变形预留与调优覆盖', () => {
    const parsed = parseProject(
      JSON.stringify({
        formatVersion: ' 1.2.3 ',
        name: 42,
        updatedAt: 'not-a-number',
        sources: [{ id: 's1' }],
        assetMapping: {
          actions: { idle: 'idle_res', wave: 123 },
          emotions: null,
          effects: {},
          fallbackChain: ['a', 7, 'b'],
        },
        deform: {
          enabled: true,
          layers: [{ id: 'layer_1' }],
          params: null,
          keyframes: [{ timeMs: 100 }],
          note: 99,
        },
        tuningOverride: { mood: { step: 0.2 } },
      }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const project = parsed.project;
      expect(project.formatVersion).toBe('1.2.3');
      expect(project.name).toBe('未命名工程');
      expect(project.updatedAt).toBe(0);
      expect(project.sources).toEqual([{ id: 's1' }]);
      expect(project.frames).toEqual([]);
      expect(project.animations).toEqual([]);
      expect(project.assetMapping).toEqual({
        actions: { idle: 'idle_res', wave: '' },
        emotions: {},
        effects: {},
        fallbackChain: ['a', 'b'],
      });
      expect(project.tuningOverride).toEqual({ mood: { step: 0.2 } });
      expect((project.deform as unknown as { enabled: boolean }).enabled).toBe(true);
      expect(project.deform.layers).toEqual([{ id: 'layer_1' }]);
      expect(project.deform.params).toEqual(createDefaultDeformConfig().params);
      expect(project.deform.keyframes).toEqual([{ timeMs: 100 }]);
      expect(project.deform.note).toBe(DEFORM_RESERVED_NOTE);
    }
  });

  it('拒绝非法 JSON、非对象顶层、缺失/不支持版本及非法数组/容器', () => {
    expect(parseError('{bad')).toContain('不是合法的 JSON');
    for (const text of ['[]', 'null', '"text"', '123']) {
      expect(parseError(text)).toBe('工程文件顶层必须是 JSON 对象');
    }
    for (const text of ['{}', '{"formatVersion":""}', '{"formatVersion":"   "}', '{"formatVersion":123}']) {
      expect(parseError(text)).toBe('工程文件缺少 formatVersion');
    }
    for (const version of ['2.0.0', '2', '0.9.0']) {
      expect(parseError(JSON.stringify({ formatVersion: version }))).toBe(`不支持的工程格式主版本：${version}`);
    }

    const arrayFields = ['sources', 'frames', 'animations', 'candidates', 'lineTemplates'];
    for (const key of arrayFields) {
      expect(parseError(JSON.stringify({ formatVersion: '1.0.0', [key]: { a: 1 } }))).toBe(
        `工程字段 ${key} 必须是数组`,
      );
      expect(parseError(JSON.stringify({ formatVersion: '1.0.0', [key]: [{}, 'bad'] }))).toBe(
        `工程字段 ${key}[1] 必须是对象`,
      );
    }

    for (const value of [[], 'text', 42]) {
      expect(parseError(JSON.stringify({ formatVersion: '1.0.0', assetMapping: value }))).toBe(
        'assetMapping 必须是对象',
      );
      expect(parseError(JSON.stringify({ formatVersion: '1.0.0', tuningOverride: value }))).toBe(
        'tuningOverride 必须是对象',
      );
      expect(parseError(JSON.stringify({ formatVersion: '1.0.0', deform: value }))).toBe(
        'deform 必须是对象',
      );
    }

    expect(parseError(JSON.stringify({ formatVersion: '1.0.0', assetMapping: { actions: [] } }))).toBe(
      'assetMapping.actions 必须是对象',
    );
    expect(parseError(JSON.stringify({ formatVersion: '1.0.0', assetMapping: { emotions: 'x' } }))).toBe(
      'assetMapping.emotions 必须是对象',
    );
    expect(parseError(JSON.stringify({ formatVersion: '1.0.0', assetMapping: { effects: 5 } }))).toBe(
      'assetMapping.effects 必须是对象',
    );
    expect(parseError(JSON.stringify({ formatVersion: '1.0.0', assetMapping: { fallbackChain: 'x' } }))).toBe(
      'assetMapping.fallbackChain 必须是数组',
    );
  });
});

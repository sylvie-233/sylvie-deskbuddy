import type {
  AssetMappingConfig,
  AtlasDocument,
  LineTemplate,
  LineTemplateFile,
  PerformanceCandidate,
  PerformanceContentConfig,
  PerformanceContentFile,
  PerformancePoolFile,
  PerformanceTuningFile,
  PerformanceTuningOverride,
} from '@deskbuddy/types';
import { createDefaultPerformanceContentConfig } from '@deskbuddy/core';
import { buildAtlasDocument, type PackedAtlas } from './atlas';
import {
  DEFAULT_ASSET_FALLBACK_CHAIN,
  EDITOR_FORMAT_VERSION,
  EXPORT_PATHS,
  resolvePerformanceTuning,
} from './constants';
import { createDefaultDeformConfig, type DeformReservedConfig } from './deform';
import type { AnimationAsset, EditorProject, FrameAsset, SpriteSource } from './project';
import { getEditorActionCatalog } from './character/modelActions';
import { normalizeCharacterModelProject } from './character/projectModel';
import {
  hasErrors,
  validateAtlasDocument,
  validateLineTemplatesFile,
  validatePerformanceContentFile,
  validatePerformancePoolFile,
  validateProject,
  validateTuningFile,
  type ValidationIssue,
} from './validation';

export interface ExportFile {
  path: string;
  kind: 'json' | 'png' | 'text';
  content: string | Uint8Array;
  description: string;
}

export interface ExportResult {
  ok: boolean;
  issues: ValidationIssue[];
  files: ExportFile[];
  atlas?: {
    document: AtlasDocument;
    packed: PackedAtlas;
  };
}

/** 素材映射导出文件的落盘结构：{ formatVersion, mapping } */
export interface AssetMappingFile {
  formatVersion: string;
  mapping: AssetMappingConfig;
}

export type ParseProjectResult =
  | { ok: true; project: EditorProject }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeCandidate(candidate: PerformanceCandidate): PerformanceCandidate {
  const copy: PerformanceCandidate = {
    id: candidate.id,
    event: candidate.event,
    action: candidate.action,
    emotion: candidate.emotion,
    durationMs: candidate.durationMs,
    weight: candidate.weight,
    minLevel: candidate.minLevel,
    cooldownKey: candidate.cooldownKey,
    interruptible: candidate.interruptible,
  };
  if (Array.isArray(candidate.effects)) copy.effects = [...candidate.effects];
  if (typeof candidate.lineTemplateId === 'string' && candidate.lineTemplateId.trim().length > 0) {
    copy.lineTemplateId = candidate.lineTemplateId;
  }
  if (Array.isArray(candidate.moods)) copy.moods = [...candidate.moods];
  if (Array.isArray(candidate.tags)) copy.tags = [...candidate.tags];
  return copy;
}

function normalizeTemplate(template: LineTemplate): LineTemplate {
  const copy: LineTemplate = {
    id: template.id,
    eventType: template.eventType,
    mood: template.mood,
    minLevel: template.minLevel,
    text: template.text,
  };
  if (Array.isArray(template.tags)) copy.tags = [...template.tags];
  return copy;
}

function cloneMapping(mapping: AssetMappingConfig): AssetMappingConfig {
  return {
    actions: { ...(mapping.actions ?? {}) },
    emotions: { ...(mapping.emotions ?? {}) },
    effects: { ...(mapping.effects ?? {}) },
    fallbackChain: [...(mapping.fallbackChain ?? DEFAULT_ASSET_FALLBACK_CHAIN)],
  };
}

export function exportPerformancePoolFile(project: EditorProject): PerformancePoolFile {
  return {
    formatVersion: EDITOR_FORMAT_VERSION,
    candidates: project.candidates.map((candidate) => normalizeCandidate(candidate)),
  };
}

export function exportLineTemplatesFile(project: EditorProject): LineTemplateFile {
  return {
    formatVersion: EDITOR_FORMAT_VERSION,
    templates: project.lineTemplates.map((template) => normalizeTemplate(template)),
  };
}

/**
 * 输出合并默认值后的完整 PerformanceTuningFile：
 * - 工程 tuningOverride 深合并到 DEFAULT_TUNING（与主项目设置口径一致）；
 * - 若未显式覆盖 assetFallbackChain，则采用工程素材映射中的回退链，保持两份导出物一致。
 */
export function exportTuningFile(project: EditorProject): PerformanceTuningFile {
  const resolved = resolvePerformanceTuning(project.tuningOverride);
  const overrideChain = project.tuningOverride?.assetFallbackChain;
  if (!Array.isArray(overrideChain) && Array.isArray(project.assetMapping?.fallbackChain)) {
    resolved.assetFallbackChain = [...project.assetMapping.fallbackChain];
  }
  return {
    formatVersion: EDITOR_FORMAT_VERSION,
    tuning: resolved,
  };
}

export function exportAssetMappingFile(project: EditorProject): AssetMappingFile {
  return {
    formatVersion: EDITOR_FORMAT_VERSION,
    mapping: cloneMapping(project.assetMapping),
  };
}


/** 导出演出全外置内容配置（待机演出 / 点击回应 / 表演指令 / 快捷指令） */
export function exportPerformanceContentFile(project: EditorProject): PerformanceContentFile {
  const content = project.performanceContent ?? createDefaultPerformanceContentConfig();
  return {
    formatVersion: EDITOR_FORMAT_VERSION,
    content: JSON.parse(JSON.stringify(content)) as PerformanceContentConfig,
  };
}

/** 格式化 JSON：2 空格缩进 + 结尾换行 */
export function exportJsonText(value: unknown): string {
  const text = JSON.stringify(value, null, 2);
  return text === undefined ? 'null\n' : `${text}\n`;
}

export function serializeProject(project: EditorProject): string {
  return exportJsonText(project);
}

/** 由 UI 用 Canvas 渲染图集位图后构造 PNG 导出文件（纯逻辑层不依赖 Canvas） */
export function createAtlasImageFile(pngBytes: Uint8Array): ExportFile {
  return {
    path: EXPORT_PATHS.atlasImage,
    kind: 'png',
    content: pngBytes,
    description: '图集位图（由编辑器按打包布局绘制原画后导出）',
  };
}

function issueKey(issue: ValidationIssue): string {
  return `${issue.severity}|${issue.code}|${issue.path ?? ''}|${issue.message}`;
}

function mergeIssues(lists: readonly ValidationIssue[][]): ValidationIssue[] {
  const seen = new Set<string>();
  const merged: ValidationIssue[] = [];
  for (const list of lists) {
    for (const issue of list) {
      const key = issueKey(issue);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(issue);
    }
  }
  return merged;
}

/**
 * 校验工程并生成完整导出文件集合：
 * - 工程存在 error 时直接阻断（files 为空）；
 * - 否则生成 4 个配置 JSON + atlas.json，并再次用对应校验器校验产物；
 * - 产物校验出现 error 同样阻断；atlas PNG 由 UI 调用 createAtlasImageFile 追加。
 */
export function buildExport(project: EditorProject): ExportResult {
  const projectIssues = validateProject(project);
  if (hasErrors(projectIssues)) {
    return { ok: false, issues: projectIssues, files: [] };
  }

  let atlasResult: ReturnType<typeof buildAtlasDocument>;
  try {
    atlasResult = buildAtlasDocument(project);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      issues: [...projectIssues, { severity: 'error', code: 'ATLAS_BUILD_FAILED', message }],
      files: [],
    };
  }

  const pool = exportPerformancePoolFile(project);
  const lines = exportLineTemplatesFile(project);
  const tuning = exportTuningFile(project);
  const assetMapping = exportAssetMappingFile(project);
  const performanceContent = exportPerformanceContentFile(project);
  const atlasJson = atlasResult.document;

  const files: ExportFile[] = [
    {
      path: EXPORT_PATHS.pool,
      kind: 'json',
      content: exportJsonText(pool),
      description: '演出候选池配置',
    },
    {
      path: EXPORT_PATHS.lines,
      kind: 'json',
      content: exportJsonText(lines),
      description: '台词模板配置',
    },
    {
      path: EXPORT_PATHS.tuning,
      kind: 'json',
      content: exportJsonText(tuning),
      description: '演出调优参数（已合并默认值）',
    },
    {
      path: EXPORT_PATHS.assetMapping,
      kind: 'json',
      content: exportJsonText(assetMapping),
      description: '动作/情绪/特效素材映射配置',
    },
    {
      path: EXPORT_PATHS.performanceContent,
      kind: 'json',
      content: exportJsonText(performanceContent),
      description: '演出内容配置（待机演出/点击回应/表演指令/快捷指令）',
    },
    {
      path: EXPORT_PATHS.atlasJson,
      kind: 'json',
      content: exportJsonText(atlasJson),
      description: 'Phaser 图集描述文件',
    },
  ];

  const atlasWarnings: ValidationIssue[] = atlasResult.warnings.map((warning) => ({
    severity: 'warn',
    code: 'ATLAS_BUILD_WARNING',
    message: warning,
  }));

  // 合并动作目录：内置动作 + 当前模型 Motion 的 action（与桌面端配置校验口径一致）
  const actionCatalog = getEditorActionCatalog(project.characterModel?.document);
  const generatedIssues = mergeIssues([
    atlasWarnings,
    validatePerformancePoolFile(pool, { availableActions: actionCatalog.actions }),
    validateLineTemplatesFile(lines),
    validateTuningFile(tuning),
    validatePerformanceContentFile(performanceContent),
    validateAtlasDocument(atlasJson),
  ]);
  const issues = mergeIssues([projectIssues, generatedIssues]);
  const ok = !hasErrors(issues);

  return {
    ok,
    issues,
    files: ok ? files : [],
    atlas: {
      document: atlasResult.document,
      packed: atlasResult.packed,
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 工程加载（.dbproj.json）
// ─────────────────────────────────────────────────────────────

function readRecordArray(
  raw: Record<string, unknown>,
  key: string,
): { ok: true; value: Record<string, unknown>[] } | { ok: false; error: string } {
  const value = raw[key];
  if (value === undefined || value === null) return { ok: true, value: [] };
  if (!Array.isArray(value)) return { ok: false, error: `工程字段 ${key} 必须是数组` };
  for (let index = 0; index < value.length; index += 1) {
    if (!isRecord(value[index])) {
      return { ok: false, error: `工程字段 ${key}[${index}] 必须是对象` };
    }
  }
  return { ok: true, value: value as Record<string, unknown>[] };
}

function readMappingTable(
  rawTable: unknown,
  path: string,
): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
  if (rawTable === undefined || rawTable === null) return { ok: true, value: {} };
  if (!isRecord(rawTable)) return { ok: false, error: `${path} 必须是对象` };
  const table: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawTable)) {
    table[key] = typeof value === 'string' ? value : '';
  }
  return { ok: true, value: table };
}

function parseAssetMapping(raw: unknown): { ok: true; value: AssetMappingConfig } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return {
      ok: true,
      value: {
        actions: {},
        emotions: {},
        effects: {},
        fallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
      },
    };
  }
  if (!isRecord(raw)) return { ok: false, error: 'assetMapping 必须是对象' };

  const actions = readMappingTable(raw.actions, 'assetMapping.actions');
  if (!actions.ok) return actions;
  const emotions = readMappingTable(raw.emotions, 'assetMapping.emotions');
  if (!emotions.ok) return emotions;
  const effects = readMappingTable(raw.effects, 'assetMapping.effects');
  if (!effects.ok) return effects;

  let fallbackChain: string[];
  if (raw.fallbackChain === undefined || raw.fallbackChain === null) {
    fallbackChain = [...DEFAULT_ASSET_FALLBACK_CHAIN];
  } else if (!Array.isArray(raw.fallbackChain)) {
    return { ok: false, error: 'assetMapping.fallbackChain 必须是数组' };
  } else {
    fallbackChain = raw.fallbackChain.filter((item): item is string => typeof item === 'string');
  }

  return {
    ok: true,
    value: {
      actions: actions.value,
      emotions: emotions.value,
      effects: effects.value,
      fallbackChain,
    },
  };
}

function parseDeform(raw: unknown): DeformReservedConfig {
  const defaults = createDefaultDeformConfig();
  if (!isRecord(raw)) return defaults;
  const deform: DeformReservedConfig = {
    enabled: false,
    layers: Array.isArray(raw.layers) ? (raw.layers as DeformReservedConfig['layers']) : defaults.layers,
    params: Array.isArray(raw.params) ? (raw.params as DeformReservedConfig['params']) : defaults.params,
    keyframes: Array.isArray(raw.keyframes) ? (raw.keyframes as DeformReservedConfig['keyframes']) : defaults.keyframes,
    note: typeof raw.note === 'string' ? raw.note : defaults.note,
  };
  if (raw.enabled === true) {
    (deform as unknown as { enabled: boolean }).enabled = true;
  }
  return deform;
}

/**
 * 解析 .dbproj.json（宽容补齐缺失的可选顶层字段；拒绝非对象、非法数组结构、
 * 缺少 formatVersion 或主版本不是 1.x 的文件）。
 */
export function parseProject(text: string): ParseProjectResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `工程文件不是合法的 JSON：${message}` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: '工程文件顶层必须是 JSON 对象' };
  }

  if (typeof parsed.formatVersion !== 'string' || parsed.formatVersion.trim().length === 0) {
    return { ok: false, error: '工程文件缺少 formatVersion' };
  }
  const formatVersion = parsed.formatVersion.trim();
  const major = formatVersion.split('.')[0];
  if (major !== '1') {
    return { ok: false, error: `不支持的工程格式主版本：${formatVersion}` };
  }

  const sources = readRecordArray(parsed, 'sources');
  if (!sources.ok) return sources;
  const frames = readRecordArray(parsed, 'frames');
  if (!frames.ok) return frames;
  const animations = readRecordArray(parsed, 'animations');
  if (!animations.ok) return animations;
  const candidates = readRecordArray(parsed, 'candidates');
  if (!candidates.ok) return candidates;
  const lineTemplates = readRecordArray(parsed, 'lineTemplates');
  if (!lineTemplates.ok) return lineTemplates;

  if (parsed.assetMapping !== undefined && parsed.assetMapping !== null && !isRecord(parsed.assetMapping)) {
    return { ok: false, error: 'assetMapping 必须是对象' };
  }
  const assetMapping = parseAssetMapping(parsed.assetMapping);
  if (!assetMapping.ok) return assetMapping;

  if (
    parsed.tuningOverride !== undefined &&
    parsed.tuningOverride !== null &&
    !isRecord(parsed.tuningOverride)
  ) {
    return { ok: false, error: 'tuningOverride 必须是对象' };
  }
  const tuningOverride: PerformanceTuningOverride =
    isRecord(parsed.tuningOverride) ? (parsed.tuningOverride as unknown as PerformanceTuningOverride) : {};

  if (parsed.deform !== undefined && parsed.deform !== null && !isRecord(parsed.deform)) {
    return { ok: false, error: 'deform 必须是对象' };
  }

  const performanceContent: PerformanceContentConfig =
    isRecord(parsed.performanceContent)
      ? (parsed.performanceContent as unknown as PerformanceContentConfig)
      : createDefaultPerformanceContentConfig();

  const project: EditorProject = {
    formatVersion,
    name: typeof parsed.name === 'string' ? parsed.name : '未命名工程',
    updatedAt:
      typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
    sources: sources.value as unknown as SpriteSource[],
    frames: frames.value as unknown as FrameAsset[],
    animations: animations.value as unknown as AnimationAsset[],
    candidates: candidates.value as unknown as PerformanceCandidate[],
    lineTemplates: lineTemplates.value as unknown as LineTemplate[],
    tuningOverride,
    assetMapping: assetMapping.value,
    deform: parseDeform(parsed.deform),
    performanceContent,
    characterModel: normalizeCharacterModelProject(parsed.characterModel),
  };
  return { ok: true, project };
}

/**
 * 导出模块与预览成片的纯逻辑辅助（不触碰 DOM / Canvas，可在 Node 中单测）。
 * 文件字节统计、导出闸门、成片场景准备与帧时序都在这里完成，组件只负责渲染与触发下载。
 */
import type {
  AffinityLevel,
  AssetMappingConfig,
  LineTemplate,
  MoodLabel,
  PerformanceBeat,
  PerformanceCandidate,
  PerformanceEvent,
} from '@deskbuddy/types';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  EMOTION_LABEL_TEXT,
  EXPORT_PATHS,
  LEVEL_LABEL_TEXT,
  MOOD_LABEL_TEXT,
  affinityLevelIndex,
  performancePriority,
  renderLineTemplate,
  resolvePerformanceTuning,
  templatesAvailableAtLevel,
} from '../../lib';
import type {
  AnimationAsset,
  EditorProject,
  ExportFile,
  FrameAsset,
  SimulationResult,
  ValidationIssue,
} from '../../lib';
import { clampBeat } from '../performance/performanceHelpers';
import { resolveAnimationFrames, frameDurationAt } from '../sprite/spriteLogic';

// ─────────────────────────────────────────────────────────────
// 导出清单与校验闸门
// ─────────────────────────────────────────────────────────────

export interface ExportTargetHint {
  key: keyof typeof EXPORT_PATHS;
  label: string;
  path: string;
  description: string;
}

/** 导出物目标落盘路径（相对 apps/desktop），与 EXPORT_PATHS 对齐 */
export const EXPORT_TARGET_HINTS: readonly ExportTargetHint[] = [
  {
    key: 'pool',
    label: '演出候选池',
    path: EXPORT_PATHS.pool,
    description: '候选集合 JSON（PerformancePool）',
  },
  {
    key: 'lines',
    label: '台词模板',
    path: EXPORT_PATHS.lines,
    description: '模板集合 JSON（LineTemplateFile）',
  },
  {
    key: 'tuning',
    label: '演出调优参数',
    path: EXPORT_PATHS.tuning,
    description: '合并默认值后的完整 PerformanceTuning',
  },
  {
    key: 'assetMapping',
    label: '素材映射',
    path: EXPORT_PATHS.assetMapping,
    description: '动作/情绪/特效映射与回退链',
  },
  {
    key: 'performanceContent',
    label: '演出内容配置',
    path: EXPORT_PATHS.performanceContent,
    description: '待机主动演出、点击回应、表演指令与快捷指令',
  },
  {
    key: 'atlasJson',
    label: '图集 JSON',
    path: EXPORT_PATHS.atlasJson,
    description: 'Phaser 图集描述（帧坐标、尺寸、锚点、动画）',
  },
  {
    key: 'atlasImage',
    label: '图集位图',
    path: EXPORT_PATHS.atlasImage,
    description: '按打包布局绘制的 PNG 图集',
  },
];

export function exportTargetHintFor(filePath: string): ExportTargetHint | undefined {
  return EXPORT_TARGET_HINTS.find((hint) => hint.path === filePath);
}

export function basenameOfPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? filePath;
}

const TEXT_ENCODER = new TextEncoder();

/** 计算导出文件字节数：字符串按 UTF-8 计数，二进制取字节长度 */
export function exportFileSizeBytes(file: ExportFile): number {
  if (typeof file.content === 'string') return TEXT_ENCODER.encode(file.content).length;
  return file.content.byteLength;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface ExportManifestSummary {
  fileCount: number;
  totalBytes: number;
  totalLabel: string;
}

export function summarizeExportManifest(files: readonly ExportFile[]): ExportManifestSummary {
  const totalBytes = files.reduce((sum, file) => sum + exportFileSizeBytes(file), 0);
  return { fileCount: files.length, totalBytes, totalLabel: formatByteSize(totalBytes) };
}

export interface ExportGate {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  /** 存在告警且尚未勾选确认 */
  needsAck: boolean;
  allowed: boolean;
  blockReason?: string;
}

/**
 * 导出闸门：错误阻断；告警需勾选确认后放行；无错误且（无告警或已确认）允许导出。
 */
export function evaluateExportGate(issues: readonly ValidationIssue[], acknowledged: boolean): ExportGate {
  const errors = issues.filter((issue) => issue.severity === 'error');
  const warnings = issues.filter((issue) => issue.severity === 'warn');
  if (errors.length > 0) {
    const gate: ExportGate = {
      errors,
      warnings,
      needsAck: warnings.length > 0,
      allowed: false,
      blockReason: `存在 ${errors.length} 个错误，已阻断导出`,
    };
    return gate;
  }
  if (warnings.length > 0 && !acknowledged) {
    const gate: ExportGate = {
      errors,
      warnings,
      needsAck: true,
      allowed: false,
      blockReason: `存在 ${warnings.length} 条告警，请先勾选「我已确认告警并继续导出」`,
    };
    return gate;
  }
  return { errors, warnings, needsAck: warnings.length > 0, allowed: true };
}

export type ExportFileMime = 'application/json' | 'image/png' | 'text/plain';

export function exportFileMime(file: ExportFile): ExportFileMime {
  if (file.kind === 'json') return 'application/json';
  if (file.kind === 'png') return 'image/png';
  return 'text/plain';
}

/** 构造可交给下载工具写入的 Blob（JSON / 文本按 UTF-8，PNG 为二进制） */
export function exportFileBlob(file: ExportFile, blobCtor: typeof Blob = Blob): Blob {
  const mime = exportFileMime(file);
  if (typeof file.content === 'string') {
    return new blobCtor([file.content], { type: `${mime};charset=utf-8` });
  }
  const copy = new Uint8Array(file.content.byteLength);
  copy.set(file.content);
  return new blobCtor([copy], { type: mime });
}

// ─────────────────────────────────────────────────────────────
// 预览成片：场景准备与帧时序
// ─────────────────────────────────────────────────────────────

export const CLIP_WIDTH = 480;
export const CLIP_HEIGHT = 360;
export const CLIP_FPS = 10;
export const CLIP_DURATION_OPTIONS: readonly number[] = [2000, 3000, 5000];

/** 与模拟试跑一致的示例台词变量，用于预览成片渲染模板 */
export const CLIP_SAMPLE_VARS: Record<string, string | number> = {
  name: 'Sylvie',
  query: '示例查询',
  fileName: '示例文档.pdf',
  count: 3,
  reason: '网络波动',
  time: '',
};

export interface ClipFrameRef {
  frame: FrameAsset;
  /** 原画 dataUrl；缺失时为 null，由绘制层显示占位 */
  dataUrl: string | null;
}

export interface ClipScene {
  candidate: PerformanceCandidate;
  mood: MoodLabel;
  event: PerformanceEvent;
  /** 实际播放时长：min(候选时长, 单段上限) */
  durationMs: number;
  /** 候选请求时长是否被单段上限截断 */
  durationTruncated: boolean;
  beat: PerformanceBeat;
  bubbleDurationMs: number;
  effects: string[];
  lineText: string;
  lineFromSimulation: boolean;
  lineMissing: boolean;
  animation?: AnimationAsset;
  frames: ClipFrameRef[];
  priority: number;
  interruptible: boolean;
  fallbackUsed: boolean;
  maxSegmentMs: number;
  actionLabel: string;
  emotionLabel: string;
}

function pickHighestLevelTemplate(templates: readonly LineTemplate[]): LineTemplate | undefined {
  let best: LineTemplate | undefined;
  let bestIndex = -1;
  for (const template of templates) {
    const index = affinityLevelIndex(template.minLevel);
    if (index > bestIndex) {
      best = template;
      bestIndex = index;
    }
  }
  return best;
}

/** 预览成片台词：优先模拟结果，其次候选绑定模板，最后按事件/心情取最高阶段模板 */
export function previewLineForCandidate(
  project: EditorProject,
  candidate: PerformanceCandidate,
  mood: MoodLabel,
  level: AffinityLevel = 'close',
): { lineText: string; lineMissing: boolean; templateId?: string } {
  const templates = project.lineTemplates;
  if (typeof candidate.lineTemplateId === 'string' && candidate.lineTemplateId.trim().length > 0) {
    const exact = templates.find((template) => template.id === candidate.lineTemplateId);
    if (exact) {
      return { lineText: renderLineTemplate(exact.text, CLIP_SAMPLE_VARS), lineMissing: false, templateId: exact.id };
    }
  }
  const eligible = templatesAvailableAtLevel(templates, level, candidate.event).filter(
    (template) => template.eventType === candidate.event,
  );
  const exactMood = eligible.filter((template) => template.mood === mood);
  const neutral = eligible.filter((template) => template.mood === 'neutral');
  const picked = pickHighestLevelTemplate(exactMood) ?? pickHighestLevelTemplate(neutral) ?? pickHighestLevelTemplate(eligible);
  if (picked) {
    return { lineText: renderLineTemplate(picked.text, CLIP_SAMPLE_VARS), lineMissing: false, templateId: picked.id };
  }
  return { lineText: '（未绑定台词模板，显示通用气泡）', lineMissing: true };
}

/** 为成片预览挑选动画：优先动作标签匹配，其次动画名/情绪标签匹配，带帧者优先 */
export function pickPreviewAnimation(
  project: EditorProject,
  candidate: PerformanceCandidate,
): AnimationAsset | undefined {
  const animations = project.animations;
  if (animations.length === 0) return undefined;
  const score = (animation: AnimationAsset): number => {
    let value = 0;
    if (animation.tags.action !== undefined && animation.tags.action === candidate.action) value += 4;
    if (animation.name === candidate.action) value += 3;
    if (animation.tags.emotion !== undefined && animation.tags.emotion === candidate.emotion) value += 2;
    if (animation.name === candidate.emotion) value += 1;
    if (animation.frameIds.length > 0) value += 0.5;
    return value;
  };
  let best: AnimationAsset | undefined;
  let bestScore = -1;
  for (const animation of animations) {
    const current = score(animation);
    if (current > bestScore) {
      best = animation;
      bestScore = current;
    }
  }
  if (best && bestScore > 0) return best;
  return animations.find((animation) => animation.frameIds.length > 0) ?? animations[0];
}

/**
 * 准备预览成片场景：时长裁剪、节拍、台词、动画/帧、优先级与可打断性。
 * simulation 仅在抽中同一候选时用于台词与回退信息，避免展示过期结果。
 */
export function prepareClipScene(
  project: EditorProject,
  candidate: PerformanceCandidate,
  simulation?: SimulationResult | null,
): ClipScene {
  const tuning = resolvePerformanceTuning(project.tuningOverride);
  const maxSegmentMs = Math.max(0, tuning.maxSegmentDurationMs);
  const rawDuration = Number.isFinite(candidate.durationMs) ? Math.max(0, candidate.durationMs) : 0;
  const durationMs = Math.min(rawDuration, maxSegmentMs);
  const durationTruncated = rawDuration > maxSegmentMs;
  const event = candidate.event;
  const beat = clampBeat(tuning.defaultBeats[event], { durationMs, maxSegmentMs });

  const simulationMatches = Boolean(simulation && simulation.picked && simulation.picked.id === candidate.id);
  const mood: MoodLabel = simulationMatches && simulation?.input.mood
    ? simulation.input.mood
    : candidate.moods?.[0] ?? 'neutral';

  let lineText = '';
  let lineMissing = false;
  let lineFromSimulation = false;
  if (simulationMatches && simulation) {
    lineText = simulation.lineRendered ?? simulation.lineText ?? '';
    lineMissing = simulation.lineMissing === true;
    lineFromSimulation = true;
  } else {
    const preview = previewLineForCandidate(project, candidate, mood);
    lineText = preview.lineText;
    lineMissing = preview.lineMissing;
  }

  const animation = pickPreviewAnimation(project, candidate);
  const sourceById = new Map(project.sources.map((source) => [source.id, source.dataUrl]));
  const frames: ClipFrameRef[] = animation
    ? resolveAnimationFrames(project, animation).map((frame) => ({
        frame,
        dataUrl: sourceById.get(frame.sourceId) ?? null,
      }))
    : [];

  const priority = simulationMatches && simulation ? simulation.priority : performancePriority(event);
  // 与 core 口径一致：可打断性来自候选自身（或显式请求覆盖），error / waiting 不强制锁定
  const interruptible =
    simulationMatches && simulation ? simulation.interruptible : candidate.interruptible !== false;

  const scene: ClipScene = {
    candidate,
    mood,
    event,
    durationMs,
    durationTruncated,
    beat,
    bubbleDurationMs: tuning.bubbleDurationMs,
    effects: Array.isArray(candidate.effects) ? candidate.effects.filter((item) => typeof item === 'string') : [],
    lineText,
    lineFromSimulation,
    lineMissing,
    frames,
    priority,
    interruptible,
    fallbackUsed: simulationMatches ? Boolean(simulation?.fallbackUsed) : false,
    maxSegmentMs,
    actionLabel: ACTION_LABEL_TEXT[candidate.action] ?? candidate.action,
    emotionLabel: EMOTION_LABEL_TEXT[candidate.emotion] ?? candidate.emotion,
  };
  if (animation) scene.animation = animation;
  return scene;
}

/** 成片 GIF 捕获帧数（默认 10fps） */
export function clipFrameCount(durationMs: number, fps = CLIP_FPS): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(fps) || fps <= 0) return 1;
  return Math.max(1, Math.ceil(durationMs / (1000 / fps)));
}

/** 成片 GIF 各帧对应的播放时间（毫秒） */
export function clipFrameTimes(durationMs: number, fps = CLIP_FPS): number[] {
  const count = clipFrameCount(durationMs, fps);
  const interval = 1000 / fps;
  const safeDuration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  const times: number[] = [];
  for (let index = 0; index < count; index += 1) {
    times.push(Math.min(safeDuration, index * interval));
  }
  return times;
}

/** 按播放时间计算动画帧下标：支持 fps / frameDurations、循环次数与单次播放 */
export function frameIndexAtTime(
  animation: AnimationAsset | undefined,
  framesLength: number,
  elapsedMs: number,
): number {
  if (!animation || framesLength <= 0) return 0;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  let total = 0;
  const durations: number[] = [];
  for (let index = 0; index < framesLength; index += 1) {
    const duration = frameDurationAt(animation, index);
    durations.push(duration);
    total += duration;
  }
  if (total <= 0) return 0;

  let time = elapsedMs;
  if (time >= total) {
    if (!animation.loop) return framesLength - 1;
    if (animation.loopCount !== undefined) {
      const plays = Math.max(1, Math.floor(animation.loopCount));
      if (time >= total * plays) return framesLength - 1;
    }
    time %= total;
  }

  let cursor = 0;
  for (let index = 0; index < durations.length; index += 1) {
    const duration = durations[index] ?? 0;
    cursor += duration;
    if (time < cursor) return index;
  }
  return framesLength - 1;
}

/** 气泡在该时刻是否可见：从 lineDelayMs 起持续 bubbleDurationMs，且不超过演出时长 */
export function bubbleActiveAt(
  beat: PerformanceBeat,
  durationMs: number,
  bubbleDurationMs: number,
  elapsedMs: number,
): boolean {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(elapsedMs)) return false;
  if (!Number.isFinite(bubbleDurationMs) || bubbleDurationMs <= 0) return false;
  const start = Math.max(0, Number.isFinite(beat.lineDelayMs) ? beat.lineDelayMs : 0);
  const end = Math.min(durationMs, start + bubbleDurationMs);
  if (end <= start) return false;
  return elapsedMs >= start && elapsedMs <= end;
}

/** 特效窗口：effectStartMs ~ 演出结束，且候选至少有一个特效 */
export function effectActiveAt(
  beat: PerformanceBeat,
  durationMs: number,
  effectCount: number,
  elapsedMs: number,
): boolean {
  if (effectCount <= 0) return false;
  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(elapsedMs)) return false;
  const start = Math.max(0, Number.isFinite(beat.effectStartMs) ? beat.effectStartMs : 0);
  return elapsedMs >= start && elapsedMs <= durationMs;
}

/** 当前播放进度 0~1 */
export function clipProgress(elapsedMs: number, clipDurationMs: number): number {
  if (!Number.isFinite(clipDurationMs) || clipDurationMs <= 0) return 0;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  return Math.min(1, Math.max(0, elapsedMs / clipDurationMs));
}

/** 阶段中文文案（导出/预览展示复用） */
export function levelLabel(level: AffinityLevel): string {
  return LEVEL_LABEL_TEXT[level];
}

/** 心情中文文案（导出/预览展示复用） */
export function moodLabel(mood: MoodLabel): string {
  return MOOD_LABEL_TEXT[mood];
}

/**
 * 在导出前检查当前工程状态：供 UI 生成「目标落盘路径」对照表与统计。
 * 纯展示辅助，不修改工程。
 */
export function exportTargetLabel(path: string): string {
  const hint = exportTargetHintFor(path);
  return hint ? `${hint.label}（${hint.path}）` : path;
}

/** 默认映射表的键数量统计（用于导出概览） */
export function mappingCountSummary(mapping: AssetMappingConfig): {
  actions: number;
  emotions: number;
  effects: number;
  fallbackChain: number;
} {
  return {
    actions: Object.keys(mapping.actions ?? {}).length,
    emotions: Object.keys(mapping.emotions ?? {}).length,
    effects: Object.keys(mapping.effects ?? {}).length,
    fallbackChain: Array.isArray(mapping.fallbackChain) ? mapping.fallbackChain.length : 0,
  };
}

/** 导出面板使用的阶段列表（保持与 lib 一致的顺序） */
export const EXPORT_LEVELS: readonly AffinityLevel[] = AFFINITY_LEVELS;

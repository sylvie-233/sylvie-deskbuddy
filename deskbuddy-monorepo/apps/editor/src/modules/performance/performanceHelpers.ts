/**
 * 演出编排模块的纯逻辑 UI 辅助（不触碰 DOM / Canvas，可在 Node 中单测）。
 * 规则口径（节拍上限、阶段可见性、素材回退、占位符、映射匹配）全部复用 lib 与主项目默认值。
 */
import type {
  AffinityLevel,
  AssetMappingConfig,
  LineTemplate,
  MoodLabel,
  PerformanceBeat,
  PerformanceCandidate,
  PerformanceEvent,
  PetAction,
  PetEmotion,
} from '@deskbuddy/types';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  ALLOWED_PLACEHOLDERS,
  DEFAULT_ASSET_FALLBACK_CHAIN,
  DEFAULT_TUNING,
  EMOTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  KNOWN_EFFECT_NAMES,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PET_ACTIONS,
  PET_EMOTIONS,
  PERFORMANCE_EVENTS,
  PLACEHOLDER_PATTERN,
  affinityLevelIndex,
  getModelActionInfos,
  meetsAffinityLevel,
  resolveAssetKey,
  resolvePerformanceTuning,
} from '../../lib';
import type {
  CandidateGroupTree,
  EditorProject,
  GroupKey,
  MappingKind,
  TemplateGroupTree,
  ValidationIssue,
} from '../../lib';

export type PerformanceSection = 'candidates' | 'timeline' | 'lines' | 'content' | 'simulation';

export const PERFORMANCE_SECTIONS: readonly { id: PerformanceSection; label: string; hint: string }[] = [
  { id: 'candidates', label: '候选池', hint: '按事件 × 心情 × 关系阶段组织候选' },
  { id: 'timeline', label: '节拍时间线', hint: '编排各事件默认节拍并预览时序' },
  { id: 'lines', label: '台词模板', hint: '维护台词与占位符校验' },
  { id: 'content', label: '演出内容', hint: '维护待机主动演出、点击回应、表演指令与快捷指令' },
  { id: 'simulation', label: '演出模拟', hint: '三层状态试跑与阶段开放度对比' },
];

// ─────────────────────────────────────────────────────────────
// 节拍与时间线
// ─────────────────────────────────────────────────────────────

export const BEAT_FIELDS: readonly { key: keyof PerformanceBeat; label: string; hint: string }[] = [
  { key: 'lineDelayMs', label: '台词延迟', hint: '气泡台词相对演出开始的延迟' },
  { key: 'actionStartMs', label: '动作起始', hint: '角色动作相对演出开始的延迟' },
  { key: 'effectStartMs', label: '特效起始', hint: '特效相对演出开始的延迟' },
  { key: 'holdMs', label: '收尾停留', hint: '收尾台词上屏后停留，再回落待机' },
];

export const BEAT_ORDER_HINT = '收尾台词先上屏 → 动作/特效后停留回落';

export interface BeatClampOptions {
  /** 候选演出时长（未选候选时省略，以 maxSegmentMs 作为上限） */
  durationMs?: number;
  /** 单段演出最长时长，默认取主项目 DEFAULT_TUNING.maxSegmentDurationMs */
  maxSegmentMs?: number;
}

/** 单个节拍字段允许的最大值：所有字段不超过单段上限，收尾停留额外不超过候选时长 */
export function beatFieldMax(field: keyof PerformanceBeat, options: BeatClampOptions = {}): number {
  const maxSegment = Number.isFinite(options.maxSegmentMs)
    ? Math.max(0, options.maxSegmentMs ?? DEFAULT_TUNING.maxSegmentDurationMs)
    : DEFAULT_TUNING.maxSegmentDurationMs;
  if (field !== 'holdMs') return maxSegment;
  if (options.durationMs !== undefined && Number.isFinite(options.durationMs)) {
    return Math.min(maxSegment, Math.max(0, options.durationMs));
  }
  return maxSegment;
}

/** 节拍字段约束：非负、取整，收尾停留不超过候选时长 / 单段上限 */
export function clampBeatValue(
  field: keyof PerformanceBeat,
  value: number,
  options: BeatClampOptions = {},
): number {
  if (!Number.isFinite(value)) return 0;
  const max = beatFieldMax(field, options);
  return Math.round(Math.min(max, Math.max(0, value)));
}

/** 将整组节拍约束到合法范围 */
export function clampBeat(beat: PerformanceBeat, options: BeatClampOptions = {}): PerformanceBeat {
  return {
    lineDelayMs: clampBeatValue('lineDelayMs', beat.lineDelayMs, options),
    actionStartMs: clampBeatValue('actionStartMs', beat.actionStartMs, options),
    effectStartMs: clampBeatValue('effectStartMs', beat.effectStartMs, options),
    holdMs: clampBeatValue('holdMs', beat.holdMs, options),
  };
}

/** 某事件当前生效的默认节拍（默认值 + tuningOverride 合并） */
export function resolveEventBeat(project: EditorProject, event: PerformanceEvent): PerformanceBeat {
  const tuning = resolvePerformanceTuning(project.tuningOverride);
  return { ...tuning.defaultBeats[event] };
}

export interface BeatWarningOptions {
  durationMs: number;
  hasEffects: boolean;
}

/** 节拍时序告警：停留超过时长、各起始晚于时长、特效早于动作 */
export function beatWarnings(beat: PerformanceBeat, options: BeatWarningOptions): string[] {
  const warnings: string[] = [];
  const { durationMs, hasEffects } = options;
  if (!Number.isFinite(durationMs) || durationMs <= 0) return warnings;

  if (beat.holdMs > durationMs) {
    warnings.push(`收尾停留 ${beat.holdMs}ms 超过演出时长 ${durationMs}ms，运行时会被截断`);
  }
  if (beat.lineDelayMs > durationMs) {
    warnings.push(`台词延迟 ${beat.lineDelayMs}ms 超过演出时长 ${durationMs}ms`);
  }
  if (beat.actionStartMs > durationMs) {
    warnings.push(`动作起始 ${beat.actionStartMs}ms 超过演出时长 ${durationMs}ms`);
  }
  if (hasEffects) {
    if (beat.effectStartMs > durationMs) {
      warnings.push(`特效起始 ${beat.effectStartMs}ms 超过演出时长 ${durationMs}ms`);
    }
    // 特效起始为 0 表示「随演出立即开始」，视为有意配置；仅对显式早于动作的延迟给出提示
    if (beat.effectStartMs > 0 && beat.effectStartMs < beat.actionStartMs) {
      warnings.push(
        `特效起始（${beat.effectStartMs}ms）早于动作起始（${beat.actionStartMs}ms），请确认时序是否符合预期`,
      );
    }
  }
  return warnings;
}

/** 节拍顺序说明（固定口径 + 当前数值） */
export function describeBeatOrder(beat: PerformanceBeat, hasEffects: boolean): string {
  const effectPart = hasEffects ? ` → 特效（+${beat.effectStartMs}ms）` : '';
  return `台词（+${beat.lineDelayMs}ms） → 动作（+${beat.actionStartMs}ms）${effectPart} → 停留 ${beat.holdMs}ms 后回落待机`;
}

export interface BeatRow {
  key: 'line' | 'action' | 'effect' | 'hold';
  label: string;
  field: keyof PerformanceBeat;
  startMs: number;
  endMs: number;
  inactive: boolean;
}

export interface BeatRowOptions {
  durationMs: number;
  bubbleDurationMs: number;
  hasEffects: boolean;
}

/** 计算时间线四行（台词 / 动作 / 特效 / 停留）的起止时间，用于可视化与拖拽 */
export function computeBeatRows(beat: PerformanceBeat, options: BeatRowOptions): BeatRow[] {
  const duration = Number.isFinite(options.durationMs) ? Math.max(0, options.durationMs) : 0;
  const bubble = Number.isFinite(options.bubbleDurationMs) ? Math.max(0, options.bubbleDurationMs) : 0;
  const clampToDuration = (value: number): number =>
    Number.isFinite(value) ? Math.min(duration, Math.max(0, value)) : 0;

  const lineStart = clampToDuration(beat.lineDelayMs);
  const lineEnd = Math.min(duration, Math.max(lineStart, lineStart + bubble));
  const actionStart = clampToDuration(beat.actionStartMs);
  const effectStart = options.hasEffects ? clampToDuration(beat.effectStartMs) : 0;
  const holdLen = Math.min(duration, Math.max(0, Number.isFinite(beat.holdMs) ? beat.holdMs : 0));
  const holdStart = Math.max(0, duration - holdLen);

  return [
    {
      key: 'line',
      label: '台词',
      field: 'lineDelayMs',
      startMs: lineStart,
      endMs: lineEnd,
      inactive: duration <= 0,
    },
    {
      key: 'action',
      label: '动作',
      field: 'actionStartMs',
      startMs: actionStart,
      endMs: duration,
      inactive: duration <= 0,
    },
    {
      key: 'effect',
      label: '特效',
      field: 'effectStartMs',
      startMs: effectStart,
      endMs: options.hasEffects ? duration : 0,
      inactive: !options.hasEffects || duration <= 0,
    },
    {
      key: 'hold',
      label: '停留',
      field: 'holdMs',
      startMs: holdStart,
      endMs: duration,
      inactive: duration <= 0 || holdLen <= 0,
    },
  ];
}

/** 候选在时间线中的预览时长：min(候选时长, 单段上限)；未选候选时取单段上限 */
export function candidateBeatDuration(project: EditorProject, candidate?: PerformanceCandidate): number {
  const tuning = resolvePerformanceTuning(project.tuningOverride);
  const maxSegment = Math.max(0, tuning.maxSegmentDurationMs);
  if (!candidate) return maxSegment;
  const raw = Number.isFinite(candidate.durationMs) ? Math.max(0, candidate.durationMs) : 0;
  return Math.min(raw, maxSegment);
}

// ─────────────────────────────────────────────────────────────
// 候选池辅助
// ─────────────────────────────────────────────────────────────

/** 每个关系阶段是否能看到该候选（minLevel <= level） */
export function candidateVisibleLevels(minLevel: AffinityLevel): Array<{ level: AffinityLevel; visible: boolean }> {
  return AFFINITY_LEVELS.map((level) => ({ level, visible: meetsAffinityLevel(level, minLevel) }));
}

export interface CandidatePoolFilterState {
  event?: PerformanceEvent;
  mood?: MoodLabel;
  /** 精确筛选最低阶段 */
  level?: AffinityLevel;
  /** 仅看当前阶段可用（minLevel <= currentLevel） */
  availableOnly?: boolean;
  currentLevel?: AffinityLevel;
  search?: string;
}

function candidateMatchesSearch(candidate: PerformanceCandidate, rawSearch: string): boolean {
  const query = rawSearch.trim().toLowerCase();
  if (query.length === 0) return true;
  return [
    candidate.id,
    candidate.event,
    candidate.action,
    candidate.emotion,
    candidate.cooldownKey,
    candidate.lineTemplateId ?? '',
    ...(candidate.effects ?? []),
    ...(candidate.moods ?? []),
    ...(candidate.tags ?? []),
  ]
    .join('\n')
    .toLowerCase()
    .includes(query);
}

/** 候选池筛选：事件、心情（命中 moods 中任意一项）、最低阶段、当前阶段可用、关键词 */
export function filterPoolCandidates(
  candidates: readonly PerformanceCandidate[],
  filters: CandidatePoolFilterState,
): PerformanceCandidate[] {
  const currentLevel = filters.currentLevel ?? 'stranger';
  return candidates.filter((candidate) => {
    if (filters.event !== undefined && candidate.event !== filters.event) return false;
    if (filters.mood !== undefined) {
      const moods = candidate.moods;
      if (!Array.isArray(moods) || !moods.includes(filters.mood)) return false;
    }
    if (filters.level !== undefined && candidate.minLevel !== filters.level) return false;
    if (filters.availableOnly === true && !meetsAffinityLevel(currentLevel, candidate.minLevel)) return false;
    if (filters.search !== undefined && !candidateMatchesSearch(candidate, filters.search)) return false;
    return true;
  });
}

export interface CandidateDisplayGroup {
  event: PerformanceEvent;
  moodKey: GroupKey;
  total: number;
  levelCounts: Record<AffinityLevel, number>;
  levelGroups: Array<{ level: AffinityLevel; candidates: PerformanceCandidate[] }>;
}

const MOOD_GROUP_ORDER: readonly GroupKey[] = [...MOOD_LABELS, 'any'];

/** 把 groupCandidates 的分组树按固定顺序摊平，便于渲染分组列表与计数 */
export function flattenCandidateGroups(tree: CandidateGroupTree): CandidateDisplayGroup[] {
  const groups: CandidateDisplayGroup[] = [];
  for (const event of PERFORMANCE_EVENTS) {
    const eventBucket = tree[event];
    if (!eventBucket) continue;
    for (const moodKey of MOOD_GROUP_ORDER) {
      const moodBucket = eventBucket[moodKey];
      if (!moodBucket) continue;
      const levelCounts: Record<AffinityLevel, number> = { stranger: 0, familiar: 0, trusted: 0, close: 0 };
      const levelGroups: Array<{ level: AffinityLevel; candidates: PerformanceCandidate[] }> = [];
      let total = 0;
      for (const level of AFFINITY_LEVELS) {
        const list = moodBucket[level] ?? [];
        levelCounts[level] = list.length;
        total += list.length;
        if (list.length > 0) levelGroups.push({ level, candidates: list });
      }
      if (total > 0) groups.push({ event, moodKey, total, levelCounts, levelGroups });
    }
  }
  return groups;
}

// ─────────────────────────────────────────────────────────────
// 校验问题定位
// ─────────────────────────────────────────────────────────────

function scopedPrefix(kind: 'candidate' | 'template', project: EditorProject, id: string): string | null {
  if (kind === 'candidate') {
    const index = project.candidates.findIndex((candidate) => candidate.id === id);
    return index >= 0 ? `candidates[${index}]` : null;
  }
  const index = project.lineTemplates.findIndex((template) => template.id === id);
  return index >= 0 ? `lineTemplates[${index}]` : null;
}

function issueBelongsTo(
  issue: ValidationIssue,
  prefix: string | null,
  id: string,
): boolean {
  const path = issue.path;
  if (typeof path !== 'string' || path.length === 0) return false;
  if (prefix !== null && (path === prefix || path.startsWith(`${prefix}.`))) return true;
  return path.includes(id);
}

/** 与某个候选相关的校验问题（按 candidates[index] 路径前缀或 id 匹配） */
export function issuesForCandidate(
  issues: readonly ValidationIssue[],
  project: EditorProject,
  candidateId: string,
): ValidationIssue[] {
  const prefix = scopedPrefix('candidate', project, candidateId);
  return issues.filter((issue) => issueBelongsTo(issue, prefix, candidateId));
}

/** 与某条台词模板相关的校验问题 */
export function issuesForTemplate(
  issues: readonly ValidationIssue[],
  project: EditorProject,
  templateId: string,
): ValidationIssue[] {
  const prefix = scopedPrefix('template', project, templateId);
  return issues.filter((issue) => issueBelongsTo(issue, prefix, templateId));
}

/** 把路径中的数组下标替换成对象 id，便于在属性面板中显示（如 candidates[cand_1].weight） */
export function displayScopedPath(
  path: string | undefined,
  kind: 'candidate' | 'template',
  project: EditorProject,
  id: string,
): string {
  if (!path) return '';
  const prefix = scopedPrefix(kind, project, id);
  if (!prefix) return path;
  const root = kind === 'candidate' ? 'candidates' : 'lineTemplates';
  const replaced = `${root}[${id}]`;
  if (path === prefix) return replaced;
  if (path.startsWith(`${prefix}.`)) return `${replaced}${path.slice(prefix.length)}`;
  return path;
}

// ─────────────────────────────────────────────────────────────
// 台词模板辅助
// ─────────────────────────────────────────────────────────────

export interface TemplateDisplayGroup {
  eventType: PerformanceEvent;
  mood: MoodLabel;
  total: number;
  levelCounts: Record<AffinityLevel, number>;
  levelGroups: Array<{ level: AffinityLevel; templates: LineTemplate[] }>;
}

/** 把 groupTemplates 的分组树按事件 → 心情 → 关系阶段固定顺序摊平 */
export function flattenTemplateGroups(tree: TemplateGroupTree): TemplateDisplayGroup[] {
  const groups: TemplateDisplayGroup[] = [];
  for (const eventType of PERFORMANCE_EVENTS) {
    const eventBucket = tree[eventType];
    if (!eventBucket) continue;
    for (const mood of MOOD_LABELS) {
      const moodBucket = eventBucket[mood];
      if (!moodBucket) continue;
      const levelCounts: Record<AffinityLevel, number> = { stranger: 0, familiar: 0, trusted: 0, close: 0 };
      const levelGroups: Array<{ level: AffinityLevel; templates: LineTemplate[] }> = [];
      let total = 0;
      for (const level of AFFINITY_LEVELS) {
        const list = moodBucket[level] ?? [];
        levelCounts[level] = list.length;
        total += list.length;
        if (list.length > 0) levelGroups.push({ level, templates: list });
      }
      if (total > 0) groups.push({ eventType, mood, total, levelCounts, levelGroups });
    }
  }
  return groups;
}

export interface PlaceholderSegment {
  text: string;
  kind: 'text' | 'known' | 'unknown';
  name?: string;
}

/** 与 core KNOWN_PLACEHOLDERS 同源的白名单：仅 name/count/query/fileName 视为已知占位符 */
const ALLOWED_PLACEHOLDER_SET: ReadonlySet<string> = new Set<string>(ALLOWED_PLACEHOLDERS);

/** 把台词文本切分为普通文本 / 已知占位符 / 未知占位符，用于高亮显示 */
export function splitPlaceholderSegments(text: string): PlaceholderSegment[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const regex = new RegExp(PLACEHOLDER_PATTERN.source, 'g');
  const segments: PlaceholderSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const start = match.index;
    const literal = match[0];
    const name = match[1] ?? '';
    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), kind: 'text' });
    }
    segments.push({
      text: literal,
      kind: ALLOWED_PLACEHOLDER_SET.has(name) ? 'known' : 'unknown',
      name,
    });
    lastIndex = start + literal.length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), kind: 'text' });
  }
  return segments;
}

export interface PlaceholderInsertResult {
  text: string;
  cursor: number;
}

/** 在光标/选区位置插入占位符，返回新文本与插入后的光标位置 */
export function insertPlaceholderAt(
  text: string,
  placeholderName: string,
  selectionStart: number,
  selectionEnd: number,
): PlaceholderInsertResult {
  const token = `{${placeholderName}}`;
  const length = text.length;
  const start = Number.isFinite(selectionStart)
    ? Math.min(length, Math.max(0, Math.floor(selectionStart)))
    : length;
  const rawEnd = Number.isFinite(selectionEnd) ? Math.max(start, Math.floor(selectionEnd)) : start;
  const end = Math.min(length, rawEnd);
  const nextText = `${text.slice(0, start)}${token}${text.slice(end)}`;
  return { text: nextText, cursor: start + token.length };
}

export interface TemplateDraftFields {
  eventType: PerformanceEvent;
  mood: MoodLabel;
  minLevel: AffinityLevel;
  text: string;
}

/** 同一分组（事件 × 心情 × 最低阶段）内文本重复的模板（用于编辑时防重复提示） */
export function findDuplicateTemplates(
  project: EditorProject,
  draft: TemplateDraftFields,
  excludeId?: string,
): LineTemplate[] {
  const text = draft.text.trim();
  if (text.length === 0) return [];
  return project.lineTemplates.filter(
    (template) =>
      template.id !== excludeId &&
      template.eventType === draft.eventType &&
      template.mood === draft.mood &&
      template.minLevel === draft.minLevel &&
      template.text.trim() === text,
  );
}

/** 引用了指定台词模板的候选列表 */
export function lineTemplateReferenceCandidates(project: EditorProject, templateId: string): PerformanceCandidate[] {
  return project.candidates.filter((candidate) => candidate.lineTemplateId === templateId);
}

export function truncateText(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1))}…`;
}

// ─────────────────────────────────────────────────────────────
// 候选素材解析（模拟台 / 预览共用）
// ─────────────────────────────────────────────────────────────

export type AssetKind = 'action' | 'emotion' | 'effect';

export interface CandidateAssetResolution {
  kind: AssetKind;
  label: string;
  name: string;
  directMapped: boolean;
  resolvedKey?: string;
  usedFallback: boolean;
}

function assetLabel(kind: AssetKind, name: string): string {
  if (kind === 'action') return ACTION_LABEL_TEXT[name as PetAction] ?? name;
  if (kind === 'emotion') return EMOTION_LABEL_TEXT[name as PetEmotion] ?? name;
  return name;
}

function mappingTableOf(mapping: AssetMappingConfig, kind: AssetKind): Record<string, string> {
  if (kind === 'action') return mapping.actions ?? {};
  if (kind === 'emotion') return mapping.emotions ?? {};
  return mapping.effects ?? {};
}

function hasNonEmptyEntry(table: Record<string, string> | undefined, key: string): boolean {
  if (!table || !Object.prototype.hasOwnProperty.call(table, key)) return false;
  const value = table[key];
  return typeof value === 'string' && value.trim().length > 0;
}

/** 候选动作/情绪/特效的直接映射状态与回退解析结果 */
export function resolveCandidateAssets(
  project: EditorProject,
  candidate: PerformanceCandidate,
  mood: MoodLabel,
): CandidateAssetResolution[] {
  const mapping = project.assetMapping;
  const rows: Array<{ kind: AssetKind; name: string }> = [
    { kind: 'action', name: candidate.action },
    { kind: 'emotion', name: candidate.emotion },
  ];
  for (const effect of candidate.effects ?? []) {
    if (typeof effect === 'string' && effect.trim().length > 0) rows.push({ kind: 'effect', name: effect });
  }
  return rows.map(({ kind, name }) => {
    const table = mappingTableOf(mapping, kind);
    const directMapped = hasNonEmptyEntry(table, name);
    const resolvedKey = resolveAssetKey(kind, name, mood, mapping);
    const result: CandidateAssetResolution = {
      kind,
      label: assetLabel(kind, name),
      name,
      directMapped,
      usedFallback: !directMapped,
    };
    if (resolvedKey !== undefined) result.resolvedKey = resolvedKey;
    return result;
  });
}

// ─────────────────────────────────────────────────────────────
// 素材映射辅助
// ─────────────────────────────────────────────────────────────

/** 与 @deskbuddy/core ASSET_FALLBACK_CHAIN 一致的必需回退模式（本地镜像常量，见 lib/constants.ts） */
export const MAPPING_REQUIRED_PATTERNS: readonly string[] = [...DEFAULT_ASSET_FALLBACK_CHAIN];

export const MAPPING_KIND_LABEL: Record<MappingKind, string> = {
  actions: '动作',
  emotions: '情绪',
  effects: '特效',
};

export function mappingTable(mapping: AssetMappingConfig, kind: MappingKind): Record<string, string> {
  return mapping[kind] ?? {};
}

/** 新增映射行的候选键列表（动作使用内置枚举 + 可选的模型 Motion 动作，情绪使用枚举，特效使用常见特效名） */
export function mappingKeyOptions(
  kind: MappingKind,
  extraActions?: readonly string[],
): readonly string[] {
  if (kind === 'actions') {
    if (!extraActions || extraActions.length === 0) return PET_ACTIONS;
    return Array.from(new Set<string>([...PET_ACTIONS, ...extraActions]));
  }
  if (kind === 'emotions') return PET_EMOTIONS;
  return KNOWN_EFFECT_NAMES;
}

export interface MappingRowAnalysis {
  matched: boolean;
  matchedAnimations: string[];
  matchedCandidates: string[];
  matchedFrames: string[];
}

/**
 * 检查映射行是否能在动画标签 / 动画名 / 帧名 / 候选引用中找到对应资源。
 * 动作比较 animation.tags.action，情绪比较 animation.tags.emotion，特效比较候选 effects 与帧/动画名。
 */
export function analyzeMappingRow(
  project: EditorProject,
  kind: MappingKind,
  key: string,
  value: string,
): MappingRowAnalysis {
  const trimmedKey = key.trim();
  const trimmedValue = value.trim();
  const matchedAnimations: string[] = [];
  const matchedFrames: string[] = [];
  const matchedCandidates: string[] = [];

  for (const animation of project.animations) {
    let hit = false;
    if (kind === 'actions') {
      hit =
        animation.tags.action === trimmedKey ||
        animation.tags.action === trimmedValue ||
        animation.name === trimmedKey ||
        animation.name === trimmedValue;
    } else if (kind === 'emotions') {
      hit =
        animation.tags.emotion === trimmedKey ||
        animation.tags.emotion === trimmedValue ||
        animation.name === trimmedKey ||
        animation.name === trimmedValue;
    } else {
      hit = animation.name === trimmedKey || animation.name === trimmedValue;
    }
    if (hit) matchedAnimations.push(animation.name);
  }

  if (kind === 'effects') {
    for (const frame of project.frames) {
      if (frame.name === trimmedKey || frame.name === trimmedValue) matchedFrames.push(frame.name);
    }
  }

  for (const candidate of project.candidates) {
    if (kind === 'actions' && (candidate.action === trimmedKey || candidate.action === trimmedValue)) {
      matchedCandidates.push(candidate.id);
    } else if (kind === 'emotions' && (candidate.emotion === trimmedKey || candidate.emotion === trimmedValue)) {
      matchedCandidates.push(candidate.id);
    } else if (
      kind === 'effects' &&
      (candidate.effects ?? []).some((effect) => effect === trimmedKey || effect === trimmedValue)
    ) {
      matchedCandidates.push(candidate.id);
    }
  }

  return {
    matched: matchedAnimations.length > 0 || matchedFrames.length > 0 || matchedCandidates.length > 0,
    matchedAnimations,
    matchedCandidates,
    matchedFrames,
  };
}

/** 回退链校验：至少一项、不允许空行、必须包含主项目要求的三个基础模式 */
export function fallbackChainIssues(chain: readonly string[]): string[] {
  if (!Array.isArray(chain) || chain.length === 0) return ['素材回退链至少保留一项'];
  const issues: string[] = [];
  const normalized: string[] = [];
  chain.forEach((pattern, index) => {
    if (typeof pattern !== 'string' || pattern.trim().length === 0) {
      issues.push(`回退链第 ${index + 1} 项不能为空`);
    } else {
      normalized.push(pattern.trim());
    }
  });
  for (const required of MAPPING_REQUIRED_PATTERNS) {
    if (!normalized.includes(required)) {
      const label =
        required === '{kind}:neutral:{name}'
          ? 'neutral 回退模式'
          : required === '{kind}:idle'
            ? '基础 idle 回退模式'
            : '当前心情模式';
      issues.push(`缺少必需的回退模式：${required}（${label}）`);
    }
  }
  return issues;
}

/** 上移 / 下移回退链条目；越界时返回原数组副本 */
export function moveChainItem(chain: readonly string[], index: number, delta: -1 | 1): string[] {
  const next = [...chain];
  const target = index + delta;
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next;
  const current = next[index];
  const other = next[target];
  if (current === undefined || other === undefined) return next;
  next[index] = other;
  next[target] = current;
  return next;
}

/** 展开回退链模式：{kind} / {mood} / {name} */
export function expandFallbackPattern(pattern: string, kind: string, mood: string, name: string): string {
  return pattern
    .split('{kind}')
    .join(kind)
    .split('{mood}')
    .join(mood)
    .split('{name}')
    .join(name);
}

/** 示例解析可选的资源名（枚举 + 映射键 + 候选引用，去重保序） */
export function mappingSampleNameOptions(project: EditorProject, kind: AssetKind): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (name: string): void => {
    if (name.trim().length > 0 && !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  };
  const mappingKey: MappingKind = kind === 'action' ? 'actions' : kind === 'emotion' ? 'emotions' : 'effects';
  const base = mappingKeyOptions(mappingKey);
  for (const option of base) add(option);
  if (kind === 'action') {
    for (const info of getModelActionInfos(project.characterModel?.document)) add(info.action);
  }
  for (const key of Object.keys(mappingTable(project.assetMapping, mappingKey))) add(key);
  for (const candidate of project.candidates) {
    if (kind === 'action') add(candidate.action);
    else if (kind === 'emotion') add(candidate.emotion);
    else for (const effect of candidate.effects ?? []) add(effect);
  }
  return result;
}

export interface SampleResolution {
  resolvedKey?: string;
  resourceValue?: string;
  matchedPattern?: string;
  matchedLabel: string;
  usedFallback: boolean;
}

/** 用 resolveAssetKey 做实际解析，并补充命中的回退链模式 / 映射资源名说明 */
export function explainSampleResolution(
  project: EditorProject,
  kind: AssetKind,
  name: string,
  mood: MoodLabel,
): SampleResolution {
  const mapping = project.assetMapping;
  const table = mappingTableOf(mapping, kind);
  const chain =
    Array.isArray(mapping.fallbackChain) && mapping.fallbackChain.length > 0
      ? mapping.fallbackChain.filter((pattern) => typeof pattern === 'string' && pattern.trim().length > 0)
      : [...DEFAULT_ASSET_FALLBACK_CHAIN];

  const resolvedKey = resolveAssetKey(kind, name, mood, mapping);
  if (resolvedKey === undefined) {
    return { matchedLabel: '未解析（回退 idle）', usedFallback: true };
  }

  const primaryExpected = chain[0] ? expandFallbackPattern(chain[0], kind, mood, name) : '';
  const usedFallback = resolvedKey !== primaryExpected;

  let matchedPattern: string | undefined;
  for (const pattern of chain) {
    if (!pattern.includes('{name}')) continue;
    if (expandFallbackPattern(pattern, kind, mood, name) === resolvedKey) {
      matchedPattern = pattern;
      break;
    }
  }
  if (matchedPattern === undefined) {
    for (const pattern of chain) {
      if (pattern.includes('{name}')) continue;
      if (expandFallbackPattern(pattern, kind, mood, name) === resolvedKey) {
        matchedPattern = pattern;
        break;
      }
    }
  }

  let resourceValue: string | undefined;
  if (hasNonEmptyEntry(table, resolvedKey)) {
    resourceValue = table[resolvedKey]?.trim();
  } else {
    const hit = Object.entries(table).find(
      ([, value]) => typeof value === 'string' && value.trim().length > 0 && value.trim() === resolvedKey,
    );
    if (hit) resourceValue = hit[1].trim();
  }

  let matchedLabel: string;
  if (matchedPattern !== undefined) matchedLabel = `回退链模式 ${matchedPattern}`;
  else if (resolvedKey === name) matchedLabel = '直接键映射';
  else if (resolvedKey === `${kind}:idle` || resolvedKey === 'idle') matchedLabel = '基础 idle 回退';
  else matchedLabel = '映射值命中';

  const result: SampleResolution = { matchedLabel, usedFallback };
  if (matchedPattern !== undefined) result.matchedPattern = matchedPattern;
  result.resolvedKey = resolvedKey;
  if (resourceValue !== undefined) result.resourceValue = resourceValue;
  return result;
}

export interface EffectReference {
  name: string;
  candidateIds: string[];
  mapped: boolean;
  known: boolean;
}

/** 特效名引用列表：候选引用、映射键与常见特效名合并，标注是否已映射 */
export function effectReferenceList(project: EditorProject): EffectReference[] {
  const effectTable = project.assetMapping.effects ?? {};
  const map = new Map<string, { candidateIds: string[]; known: boolean }>();
  const ensure = (name: string, known: boolean): { candidateIds: string[]; known: boolean } => {
    let entry = map.get(name);
    if (!entry) {
      entry = { candidateIds: [], known };
      map.set(name, entry);
    } else if (known) {
      entry.known = true;
    }
    return entry;
  };

  for (const candidate of project.candidates) {
    for (const effect of candidate.effects ?? []) {
      if (typeof effect !== 'string' || effect.trim().length === 0) continue;
      const entry = ensure(effect, false);
      if (!entry.candidateIds.includes(candidate.id)) entry.candidateIds.push(candidate.id);
    }
  }
  for (const key of Object.keys(effectTable)) {
    if (key.trim().length > 0) ensure(key, false);
  }
  for (const known of KNOWN_EFFECT_NAMES) ensure(known, true);

  return Array.from(map.entries())
    .map(([name, entry]) => ({
      name,
      candidateIds: entry.candidateIds,
      mapped: hasNonEmptyEntry(effectTable, name),
      known: entry.known,
    }))
    .sort((a, b) => {
      const referencedDiff = Number(b.candidateIds.length > 0) - Number(a.candidateIds.length > 0);
      if (referencedDiff !== 0) return referencedDiff;
      return a.name.localeCompare(b.name);
    });
}

/** 动画标签摘要，供素材映射页展示可用名称 */
export function describeAnimationTags(project: EditorProject): Array<{
  id: string;
  name: string;
  frameCount: number;
  action?: string;
  emotion?: string;
  event: string;
  mood: string;
  minLevel: string;
}> {
  return project.animations.map((animation) => {
    const row: {
      id: string;
      name: string;
      frameCount: number;
      action?: string;
      emotion?: string;
      event: string;
      mood: string;
      minLevel: string;
    } = {
      id: animation.id,
      name: animation.name,
      frameCount: animation.frameIds.length,
      event: animation.tags.event,
      mood: animation.tags.mood,
      minLevel: animation.tags.minLevel,
    };
    if (animation.tags.action !== undefined) row.action = animation.tags.action;
    if (animation.tags.emotion !== undefined) row.emotion = animation.tags.emotion;
    return row;
  });
}

/** 阶段顺序比较（供列表排序等使用，复用 lib 顺序） */
export function compareLevelOrder(a: AffinityLevel, b: AffinityLevel): number {
  return affinityLevelIndex(a) - affinityLevelIndex(b);
}

/** 事件的展示顺序与中文文案 */
export function eventOptionList(): Array<{ value: PerformanceEvent; label: string }> {
  return PERFORMANCE_EVENTS.map((event) => ({ value: event, label: `${EVENT_LABEL_TEXT[event]}（${event}）` }));
}

/** 关系阶段的展示顺序与中文文案 */
export function levelOptionList(): Array<{ value: AffinityLevel; label: string }> {
  return AFFINITY_LEVELS.map((level) => ({ value: level, label: `${LEVEL_LABEL_TEXT[level]}（${level}）` }));
}

/** 心情的展示顺序与中文文案 */
export function moodOptionList(): Array<{ value: MoodLabel; label: string }> {
  return MOOD_LABELS.map((mood) => ({ value: mood, label: `${MOOD_LABEL_TEXT[mood]}（${mood}）` }));
}

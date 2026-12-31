import type {
  AffinityLevel,
  AssetMappingConfig,
  BondState,
  LineTemplate,
  MoodEvent,
  MoodLabel,
  MoodState,
  PerformanceBeat,
  PerformanceCandidate,
  PerformanceEvent,
  PerformanceTuning,
} from '@deskbuddy/types';
import {
  ASSET_FALLBACK_CHAIN,
  AssetFallback,
  BondModel,
  LineBank,
  MoodModel,
  PERFORMANCE_EVENT_PRIORITY,
  PET_ACTIONS,
  PerformanceDirector,
  isActionName,
  PerformancePool,
  mergePerformanceTuning,
} from '@deskbuddy/core';
import type {
  BondUpdate,
  DirectedPerformanceScript,
  DirectorDecision,
  DirectorRequest,
  PerformanceHistoryRecord,
  ResolvedAssetKeys,
} from '@deskbuddy/core';
import { getEditorActionCatalog } from './character/modelActions';
import {
  ACTION_LABEL_TEXT,
  EMOTION_LABEL_TEXT,
  meetsAffinityLevel,
} from './constants';
import type { EditorProject } from './project';

export { PERFORMANCE_EVENT_PRIORITY };

export type SimulationFallbackReason = 'no_candidate' | 'no_line' | 'asset_missing';

export interface SimulationInput {
  event: PerformanceEvent;
  mood: MoodLabel;
  level: AffinityLevel;
  seed?: number;
  /** 近期候选历史（按候选 ID 给出；内部会转换为 core Pool 的 cooldownKey 历史） */
  recentCandidateIds?: string[];
  /** 本次模拟覆盖单段时长上限（不修改工程调优） */
  maxSegmentMs?: number;
  /** 台词变量；缺省使用固定试跑示例变量，数字会转成字符串 */
  vars?: Record<string, string | number | undefined>;
  /** 透传 PerformanceDirector：强制抢占（跳过锁定与优先级比较，并清空旧队列） */
  force?: boolean;
  /** 透传 PerformanceDirector：显式请求可打断性；false 会锁定脚本，true 仍尊重候选自身 interruptible=false */
  interruptible?: boolean;
  /** 透传 PerformanceDirector：长任务标记 */
  longRunning?: boolean;
  /** MoodModel 失败升级档位覆盖；缺省按 error 事件自动累计连续失败 */
  failureCount?: number;
  /** 逻辑时间戳（ms）；连续试跑中用于触发队列、抢占与超时 */
  atMs?: number;
}

export interface SimulationCandidateResult {
  candidate: PerformanceCandidate;
  eligible: boolean;
  excludedReason?: 'level' | 'mood' | 'asset';
  weight: number;
  effectiveWeight: number;
  inCooldown: boolean;
  cooldownKey: string;
  assetAvailable: boolean;
  actionKey?: string;
  emotionKey?: string;
  effectKeys?: string[];
  droppedEffects?: string[];
  /** 候选 action 对应的模型 Motion id 列表（由角色模型 Motion 提供时存在） */
  modelMotionIds?: string[];
}

export interface SimulationSegment {
  key: 'line' | 'action' | 'effect' | 'hold';
  label: string;
  startMs: number;
  endMs: number;
  detail?: string;
}

export type SimulationAssetKind = 'action' | 'emotion' | 'effect';

export interface SimulationAssetResolution {
  kind: SimulationAssetKind;
  name: string;
  label: string;
  resolvedKey?: string;
  directMapped: boolean;
  usedFallback: boolean;
  resolved: boolean;
  /** 动作由模型 Motion 提供时的 Motion id 列表 */
  modelMotionIds?: string[];
}

export interface SimulationMoodTransition {
  event: MoodEvent | null;
  before: MoodState;
  after: MoodState;
  changed: boolean;
}

export interface SimulationBondTransition {
  before: BondState;
  after: BondState;
  update?: BondUpdate;
}

export interface SimulationResult {
  input: SimulationInput;
  candidates: SimulationCandidateResult[];
  /** 实际生效脚本的候选；整段回退时为 core 合成的 fallback-<event> 候选 */
  picked?: PerformanceCandidate;
  /** core PerformanceDirector 生成的增强脚本（含 actionKey/emotionKey/effectKeys/beats） */
  script?: DirectedPerformanceScript;
  /** core PerformanceDirector 对本次请求的决策（接受 / 抢占 / 入队 / 拒绝） */
  decision: DirectorDecision;
  lineText?: string;
  lineRendered?: string;
  lineMissing?: boolean;
  lineTemplate?: LineTemplate;
  /** 与 core script.fallback 一致：仅回退脚本或台词未命中时为 true */
  fallbackUsed: boolean;
  /** 本次是否使用了 core 的整段回退脚本（candidateId=fallback-<event>） */
  fallbackScript: boolean;
  fallbackReason?: SimulationFallbackReason;
  /** 动作/情绪/特效经回退链解析（不改变 script.fallback 语义） */
  assetFallbackUsed: boolean;
  /** 生效脚本动作对应的模型 Motion id 列表（由角色模型 Motion 提供时存在） */
  modelMotionIds?: string[];
  assets: SimulationAssetResolution[];
  segments: SimulationSegment[];
  priority: number;
  interruptible: boolean;
  durationMs: number;
  mood: SimulationMoodTransition;
  bond: SimulationBondTransition;
  notes: string[];
}

/** 试跑台词变量示例（与 UI 预览/文档约定一致；值统一为 string 以匹配 core renderLineTemplate） */
const SIMULATION_LINE_VARS: Record<string, string> = {
  name: 'Sylvie',
  query: '示例查询',
  fileName: '示例文档.pdf',
  count: '3',
  reason: '网络波动',
  time: '',
};

const FALLBACK_DURATION_CAP_MS = 1000;
const DIRECTOR_DRAIN_GUARD = 64;

/** 小型确定性 PRNG：相同 seed 产出相同序列（mulberry32） */
export function mulberry32(seed: number): () => number {
  let state = (Number.isFinite(seed) ? Math.floor(seed) : 0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 事件优先级：直接取 core PERFORMANCE_EVENT_PRIORITY（数值越大越优先） */
export function performancePriority(event: PerformanceEvent): number {
  return PERFORMANCE_EVENT_PRIORITY[event] ?? 0;
}

// ─────────────────────────────────────────────────────────────
// 素材映射与 core AssetFallback 适配
// ─────────────────────────────────────────────────────────────

function mappingTable(
  kind: SimulationAssetKind,
  mapping: AssetMappingConfig | undefined,
): Record<string, string> {
  if (!mapping) return {};
  if (kind === 'action') return mapping.actions ?? {};
  if (kind === 'emotion') return mapping.emotions ?? {};
  return mapping.effects ?? {};
}

function hasMappingEntry(table: Record<string, string> | undefined, key: string): boolean {
  if (!table || !Object.prototype.hasOwnProperty.call(table, key)) return false;
  const value = table[key];
  return typeof value === 'string' && value.trim().length > 0;
}

function mappingHasRenderedKey(table: Record<string, string>, rendered: string): boolean {
  if (hasMappingEntry(table, rendered)) return true;
  // 容错：映射值恰好等于资源键时也认为命中（兼容 value 写作资源键的配置）
  return Object.entries(table).some(
    ([, value]) => typeof value === 'string' && value.trim().length > 0 && value.trim() === rendered,
  );
}

function cleanChain(chain: readonly string[] | undefined): string[] {
  if (!Array.isArray(chain)) return [];
  return chain
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/**
 * 有效素材回退链：
 * - tuningOverride 显式给出 assetFallbackChain 时优先（与导出 tuning 一致）；
 * - 否则使用工程 assetMapping.fallbackChain（与导出 assetMapping/预览一致）；
 * - 空链回退 core 默认链。
 */
function resolveEffectiveAssetChain(project: EditorProject, tuning: PerformanceTuning): string[] {
  const overrideChain = project.tuningOverride?.assetFallbackChain;
  if (Array.isArray(overrideChain)) {
    const cleaned = cleanChain(overrideChain);
    return cleaned.length > 0 ? cleaned : [...tuning.assetFallbackChain];
  }
  const mappingChain = project.assetMapping?.fallbackChain;
  if (Array.isArray(mappingChain)) {
    const cleaned = cleanChain(mappingChain);
    if (cleaned.length > 0) return cleaned;
  }
  return [...tuning.assetFallbackChain];
}

/**
 * 编辑器映射表既支持运行时风格的链键（action:happy:wave），也支持直接逻辑键（idle / sparkle）。
 * core AssetFallback 负责按链解析；在配置链之后追加 `{name}` 与 `idle` 兼容直接键映射。
 */
function buildSimulationAssetChain(configuredChain: readonly string[]): string[] {
  const base = configuredChain.length > 0 ? configuredChain : [...ASSET_FALLBACK_CHAIN];
  return uniqueStrings([...base, '{name}', 'idle']);
}

function assetLabel(kind: SimulationAssetKind, name: string): string {
  if (kind === 'action') {
    return (ACTION_LABEL_TEXT as Readonly<Record<string, string>>)[name] ?? name;
  }
  if (kind === 'emotion') {
    return (EMOTION_LABEL_TEXT as Readonly<Record<string, string>>)[name] ?? name;
  }
  return name;
}

function assetKindLabel(kind: SimulationAssetKind): string {
  if (kind === 'action') return '动作';
  if (kind === 'emotion') return '情绪';
  return '特效';
}

interface CandidateAssetResolution {
  rows: SimulationAssetResolution[];
  actionKey?: string;
  emotionKey?: string;
  effectKeys: string[];
  droppedEffects: string[];
  available: boolean;
  modelMotionIds?: string[];
}

interface AssetResolver {
  fallbackChain: string[];
  resolveCandidate(candidate: PerformanceCandidate, mood: MoodLabel): CandidateAssetResolution;
  resolveKeys(candidate: PerformanceCandidate, mood: MoodLabel): ResolvedAssetKeys | null;
}

function createAssetResolver(project: EditorProject, configuredChain: readonly string[]): AssetResolver {
  const mapping = project.assetMapping;
  const chain = buildSimulationAssetChain(configuredChain);
  const tables: Record<SimulationAssetKind, Record<string, string>> = {
    action: mappingTable('action', mapping),
    emotion: mappingTable('emotion', mapping),
    effect: mappingTable('effect', mapping),
  };

  const fallbacks: Record<SimulationAssetKind, AssetFallback> = {
    action: new AssetFallback((key) => mappingHasRenderedKey(tables.action, key), { chain }),
    emotion: new AssetFallback((key) => mappingHasRenderedKey(tables.emotion, key), { chain }),
    effect: new AssetFallback((key) => mappingHasRenderedKey(tables.effect, key), { chain }),
  };

  // 模型 Motion 提供的动作：无需素材映射即可解析为模型动作，并记录 Motion id 供模拟器展示
  const modelActionMotions = new Map<string, string[]>();
  for (const entry of getEditorActionCatalog(project.characterModel?.document).modelEntries) {
    if (!modelActionMotions.has(entry.action)) {
      modelActionMotions.set(entry.action, [...(entry.motionIds ?? [])]);
    }
  }

  const resolveRow = (kind: SimulationAssetKind, name: string, mood: MoodLabel): SimulationAssetResolution => {
    const rawResolvedKey = fallbacks[kind].resolve(kind, name, mood);
    const modelMotionIds = kind === 'action' ? modelActionMotions.get(name) : undefined;
    const modelProvided = modelMotionIds !== undefined;
    const resolvedKey = rawResolvedKey === null && modelProvided ? name : rawResolvedKey;
    const directMapped = resolvedKey !== null && (resolvedKey === name || modelProvided);
    const primaryMoodKey = `${kind}:${mood}:${name}`;
    const primaryHit = directMapped || (resolvedKey !== null && resolvedKey === primaryMoodKey);
    const row: SimulationAssetResolution = {
      kind,
      name,
      label: assetLabel(kind, name),
      directMapped,
      usedFallback: resolvedKey === null ? true : !primaryHit,
      resolved: resolvedKey !== null,
    };
    if (resolvedKey !== null) row.resolvedKey = resolvedKey;
    if (modelMotionIds && modelMotionIds.length > 0) row.modelMotionIds = [...modelMotionIds];
    return row;
  };

  const resolveCandidate = (candidate: PerformanceCandidate, mood: MoodLabel): CandidateAssetResolution => {
    const actionRow = resolveRow('action', candidate.action, mood);
    const emotionRow = resolveRow('emotion', candidate.emotion, mood);
    const rawEffects = Array.isArray(candidate.effects) ? candidate.effects : [];
    const effectRows: SimulationAssetResolution[] = [];
    for (const effect of rawEffects) {
      if (typeof effect !== 'string' || effect.length === 0) continue;
      effectRows.push(resolveRow('effect', effect, mood));
    }

    const seenEffects = new Set<string>();
    const effectKeys: string[] = [];
    const droppedSeen = new Set<string>();
    const droppedEffects: string[] = [];
    for (const row of effectRows) {
      if (row.resolvedKey) {
        if (!seenEffects.has(row.resolvedKey)) {
          seenEffects.add(row.resolvedKey);
          effectKeys.push(row.resolvedKey);
        }
      } else if (!droppedSeen.has(row.name)) {
        droppedSeen.add(row.name);
        droppedEffects.push(row.name);
      }
    }

    const resolution: CandidateAssetResolution = {
      rows: [actionRow, emotionRow, ...effectRows],
      effectKeys,
      droppedEffects,
      available: actionRow.resolved && emotionRow.resolved,
    };
    if (actionRow.resolvedKey) resolution.actionKey = actionRow.resolvedKey;
    if (emotionRow.resolvedKey) resolution.emotionKey = emotionRow.resolvedKey;
    if (actionRow.modelMotionIds && actionRow.modelMotionIds.length > 0) {
      resolution.modelMotionIds = [...actionRow.modelMotionIds];
    }
    return resolution;
  };

  const resolveKeys = (candidate: PerformanceCandidate, mood: MoodLabel): ResolvedAssetKeys | null => {
    const resolution = resolveCandidate(candidate, mood);
    if (!resolution.available || !resolution.actionKey || !resolution.emotionKey) return null;
    return {
      actionKey: resolution.actionKey,
      emotionKey: resolution.emotionKey,
      effectKeys: resolution.effectKeys,
    };
  };

  return { fallbackChain: chain, resolveCandidate, resolveKeys };
}

/**
 * 兼容导出：按旧编辑器口径解析素材键（心情链模式 → 直接逻辑键 → 基础 idle → 直接 idle），
 * 供 performanceHelpers / 映射面板抽样使用。模拟取候选与可用性判定统一走 core AssetFallback。
 */
export function resolveAssetKey(
  kind: SimulationAssetKind,
  name: string,
  mood: MoodLabel,
  mapping: AssetMappingConfig,
): string | undefined {
  const table = mappingTable(kind, mapping);
  const rawChain =
    Array.isArray(mapping?.fallbackChain) && mapping.fallbackChain.length > 0
      ? mapping.fallbackChain
      : [...ASSET_FALLBACK_CHAIN];
  const chain = cleanChain(rawChain);
  const namePatterns = chain.filter((pattern) => pattern.includes('{name}'));
  const basePatterns = chain.filter((pattern) => !pattern.includes('{name}'));
  // 旧口径顺序：链中带 {name} 模式 → 直接键 → 基础模式 → {kind}:idle → 直接 idle
  const legacyChain = uniqueStrings([
    ...namePatterns,
    '{name}',
    ...basePatterns,
    `${kind}:idle`,
    'idle',
  ]);
  const fallback = new AssetFallback((key) => mappingHasRenderedKey(table, key), { chain: legacyChain });
  return fallback.resolve(kind, name, mood) ?? undefined;
}

// ─────────────────────────────────────────────────────────────
// 台词、节拍与分段
// ─────────────────────────────────────────────────────────────

function normalizeVars(vars: SimulationInput['vars']): Record<string, string> {
  const result: Record<string, string> = { ...SIMULATION_LINE_VARS };
  if (!vars || typeof vars !== 'object') return result;
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value === 'string') {
      result[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = String(value);
    } else if (value === undefined) {
      result[key] = '';
    }
  }
  return result;
}

type ExplicitTemplateStatus = 'none' | 'used' | 'missing' | 'event_mismatch' | 'level_insufficient';

interface ExplicitTemplateAnalysis {
  status: ExplicitTemplateStatus;
  explicitId: string;
  bound?: LineTemplate;
}

function analyzeExplicitTemplate(
  project: EditorProject,
  candidate: PerformanceCandidate,
  input: SimulationInput,
): ExplicitTemplateAnalysis {
  const explicitId = typeof candidate.lineTemplateId === 'string' ? candidate.lineTemplateId.trim() : '';
  if (explicitId.length === 0) return { status: 'none', explicitId };
  const templates = Array.isArray(project.lineTemplates) ? project.lineTemplates : [];
  const bound = templates.find((template) => template.id === explicitId);
  if (!bound) return { status: 'missing', explicitId };
  if (bound.eventType !== input.event) return { status: 'event_mismatch', explicitId, bound };
  if (!meetsAffinityLevel(input.level, bound.minLevel)) {
    return { status: 'level_insufficient', explicitId, bound };
  }
  return { status: 'used', explicitId, bound };
}

function buildSegments(script: DirectedPerformanceScript, bubbleDurationMs: number): SimulationSegment[] {
  const duration = Number.isFinite(script.durationMs) ? Math.max(0, script.durationMs) : 0;
  if (duration <= 0) return [];
  const clampToDuration = (value: number): number =>
    Number.isFinite(value) ? Math.min(duration, Math.max(0, value)) : 0;
  const bubble = Number.isFinite(bubbleDurationMs) ? Math.max(0, bubbleDurationMs) : 0;
  const beat: PerformanceBeat = script.beat;

  const lineStart = clampToDuration(beat.lineDelayMs);
  const lineEnd = Math.min(duration, Math.max(lineStart, lineStart + bubble));
  const rows: SimulationSegment[] = [
    {
      key: 'line',
      label: '台词',
      startMs: lineStart,
      endMs: lineEnd,
      detail: script.lineText,
    },
    {
      key: 'action',
      label: '动作',
      startMs: clampToDuration(beat.actionStartMs),
      endMs: duration,
      detail: `${script.action}（${assetLabel('action', script.action)}）`,
    },
  ];

  if (script.effectKeys.length > 0) {
    rows.push({
      key: 'effect',
      label: '特效',
      startMs: clampToDuration(beat.effectStartMs),
      endMs: duration,
      detail: script.effectKeys.join('、'),
    });
  }

  rows.sort((a, b) => a.startMs - b.startMs);
  const holdLen = Math.min(duration, Math.max(0, Number.isFinite(beat.holdMs) ? beat.holdMs : 0));
  const holdStart = Math.max(0, duration - holdLen);
  rows.push({
    key: 'hold',
    label: '停留',
    startMs: holdStart,
    endMs: duration,
    detail: `收尾停留 ${beat.holdMs}ms`,
  });
  return rows;
}

// ─────────────────────────────────────────────────────────────
// MoodModel / BondModel 状态迁移
// ─────────────────────────────────────────────────────────────

/** 演出事件 → 主项目心情事件（对齐 mapping.moodEventForState 的语义） */
function moodEventForPerformanceEvent(event: PerformanceEvent): MoodEvent | null {
  switch (event) {
    case 'error':
      return 'failure';
    case 'success':
      return 'success';
    case 'waiting':
      return 'confirm';
    case 'idle':
      return 'idle';
    case 'thinking':
    case 'search':
    case 'speaking':
      return 'chat';
    case 'receive':
    default:
      return null;
  }
}

function bondStateForLevel(level: AffinityLevel, now: number, tuning: PerformanceTuning): BondState {
  const thresholds = tuning.bond.thresholds;
  let score = 0;
  if (level === 'familiar') score = thresholds.familiar;
  else if (level === 'trusted') score = thresholds.trusted;
  else if (level === 'close') score = thresholds.close;
  return {
    score,
    level,
    metAt: now,
    lastActiveAt: now,
    lastPromotedAt: 0,
    interactions: 0,
    romanceEnabled: false,
  };
}

function initialMoodState(mood: MoodLabel, tuning: PerformanceTuning, now: number): MoodState {
  return {
    label: mood,
    intensity: tuning.mood.baselineIntensity,
    baseline: 'neutral',
    updatedAt: now,
  };
}

// ─────────────────────────────────────────────────────────────
// 有状态模拟会话：组合 core Pool / LineBank / Director / MoodModel / BondModel
// ─────────────────────────────────────────────────────────────

function stripCooldownTuning(tuning: PerformanceTuning): Partial<PerformanceTuning> {
  const copy: Partial<PerformanceTuning> = { ...tuning };
  delete copy.candidateCooldownWindow;
  delete copy.cooldownWeightFactor;
  return copy;
}

interface SimulationClock {
  current: number;
}

interface SimulationSession {
  project: EditorProject;
  baseTuning: PerformanceTuning;
  assetResolver: AssetResolver;
  pool: PerformancePool;
  lineBank: LineBank;
  director: PerformanceDirector;
  moodModel: MoodModel;
  bondModel: BondModel;
  clock: SimulationClock;
  random: () => number;
  reseed: (seed: number) => void;
  now: () => number;
  consecutiveFailures: number;
}

interface SessionCreateOptions {
  project: EditorProject;
  baseTuning: PerformanceTuning;
  initialMood: MoodLabel;
  initialLevel: AffinityLevel;
  initialSeed?: number;
  initialNow: number;
}

function createSession(options: SessionCreateOptions): SimulationSession {
  const { project, baseTuning, initialMood, initialLevel, initialNow } = options;
  const clock: SimulationClock = { current: initialNow };
  const now = (): number => clock.current;
  let rng = mulberry32(options.initialSeed ?? (Date.now() >>> 0));
  const random = (): number => rng();
  const reseed = (seed: number): void => {
    rng = mulberry32(seed);
  };

  const candidates = Array.isArray(project.candidates) ? project.candidates : [];
  const templates = Array.isArray(project.lineTemplates) ? project.lineTemplates : [];
  const pool = new PerformancePool(candidates, {
    cooldownWindow: baseTuning.candidateCooldownWindow,
    cooldownWeightFactor: baseTuning.cooldownWeightFactor,
    random,
    now,
    history: [],
  });
  const lineBank = new LineBank(templates, { random });
  const configuredChain = resolveEffectiveAssetChain(project, baseTuning);
  const assetResolver = createAssetResolver(project, configuredChain);
  // 可用动作集合：内置动作 + 角色模型 Motion 动作 + 工程 assetMapping / 候选中声明的自定义动作
  const availableActions = new Set<string>(PET_ACTIONS);
  for (const action of getEditorActionCatalog(project.characterModel?.document).actions) {
    availableActions.add(action);
  }
  for (const key of Object.keys(project.assetMapping?.actions ?? {})) availableActions.add(key);
  for (const candidate of candidates) {
    if (isActionName(candidate.action)) availableActions.add(candidate.action);
  }
  const director = new PerformanceDirector({
    pool,
    lineBank,
    tuning: stripCooldownTuning(baseTuning),
    now,
    random,
    availableActions,
    resolveAssetKeys: (candidate, mood) => assetResolver.resolveKeys(candidate, mood),
  });

  const moodModel = new MoodModel({
    tuning: baseTuning.mood,
    failureEscalation: baseTuning.failureEscalation,
    now,
  });
  moodModel.reset(initialMoodState(initialMood, baseTuning, initialNow));

  const bondModel = new BondModel(bondStateForLevel(initialLevel, initialNow, baseTuning), {
    tuning: baseTuning.bond,
    now,
  });

  return {
    project,
    baseTuning,
    assetResolver,
    pool,
    lineBank,
    director,
    moodModel,
    bondModel,
    clock,
    random,
    reseed,
    now,
    consecutiveFailures: 0,
  };
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function createHistoryRecordsFromIds(
  project: EditorProject,
  ids: readonly string[],
  fallbackEvent: PerformanceEvent,
  playedAt: number,
): PerformanceHistoryRecord[] {
  const candidates = Array.isArray(project.candidates) ? project.candidates : [];
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const records: PerformanceHistoryRecord[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || id.length === 0) continue;
    const candidate = byId.get(id);
    const record: PerformanceHistoryRecord = {
      candidateId: id,
      cooldownKey: candidate ? candidate.cooldownKey : id,
      event: candidate ? candidate.event : fallbackEvent,
      playedAt,
    };
    if (candidate?.lineTemplateId !== undefined) record.lineTemplateId = candidate.lineTemplateId;
    records.push(record);
  }
  return records;
}

function replacePoolHistory(
  session: SimulationSession,
  ids: readonly string[],
  fallbackEvent: PerformanceEvent,
  at: number,
): void {
  const candidates = Array.isArray(session.project.candidates) ? session.project.candidates : [];
  const history = createHistoryRecordsFromIds(session.project, ids, fallbackEvent, at);
  session.pool = new PerformancePool(candidates, {
    cooldownWindow: session.baseTuning.candidateCooldownWindow,
    cooldownWeightFactor: session.baseTuning.cooldownWeightFactor,
    random: session.random,
    now: session.now,
    history,
  });
  session.director.updateConfig({ pool: session.pool });
}

function drainDirector(session: SimulationSession): void {
  for (let guard = 0; guard < DIRECTOR_DRAIN_GUARD; guard += 1) {
    if (!session.director.isBusy) return;
    const current = session.director.current;
    const startedAt = session.director.startedAt ?? session.clock.current;
    const duration = current && Number.isFinite(current.durationMs) ? Math.max(0, current.durationMs) : 0;
    const end = Math.max(session.clock.current, startedAt + duration);
    session.clock.current = end;
    const decision = session.director.complete(end);
    if (!decision.script || decision.reason === 'idle') return;
  }
}

interface CandidateDetailBuild {
  candidates: SimulationCandidateResult[];
  levelMoodEligibleCount: number;
  assetAvailableEligibleCount: number;
  skippedAssetNotes: string[];
}

function buildCandidateDetails(session: SimulationSession, input: SimulationInput): CandidateDetailBuild {
  const allCandidates = Array.isArray(session.project.candidates) ? session.project.candidates : [];
  const eventCandidates = allCandidates.filter((candidate) => candidate.event === input.event);
  const windowSize = Math.max(0, Math.floor(session.baseTuning.candidateCooldownWindow));
  const history = session.pool.history;
  const recentKeys = new Set<string>();
  if (windowSize > 0) {
    for (const record of history.slice(-windowSize)) {
      if (typeof record.cooldownKey === 'string' && record.cooldownKey.length > 0) {
        recentKeys.add(record.cooldownKey);
      }
    }
  }
  const cooldownFactor = session.baseTuning.cooldownWeightFactor;

  const rows: SimulationCandidateResult[] = [];
  let levelMoodEligibleCount = 0;
  let assetAvailableEligibleCount = 0;
  const skippedAssetNotes: string[] = [];

  for (const candidate of eventCandidates) {
    const levelOk = meetsAffinityLevel(input.level, candidate.minLevel);
    const moods = candidate.moods;
    const moodOk =
      !Array.isArray(moods) || moods.length === 0 || moods.includes(input.mood);
    const resolution = session.assetResolver.resolveCandidate(candidate, input.mood);
    const assetOk = resolution.available;

    let excludedReason: SimulationCandidateResult['excludedReason'];
    if (!levelOk) excludedReason = 'level';
    else if (!moodOk) excludedReason = 'mood';
    else if (!assetOk) excludedReason = 'asset';
    const eligible = excludedReason === undefined;

    if (levelOk && moodOk) {
      levelMoodEligibleCount += 1;
      if (assetOk) {
        assetAvailableEligibleCount += 1;
      } else {
        const reasons: string[] = [];
        if (!resolution.actionKey) reasons.push(`动作「${candidate.action}」无法解析`);
        if (!resolution.emotionKey) reasons.push(`情绪「${candidate.emotion}」无法解析`);
        skippedAssetNotes.push(`候选「${candidate.id}」被跳过：${reasons.join('、')}`);
      }
    }

    const weight =
      typeof candidate.weight === 'number' && Number.isFinite(candidate.weight) ? candidate.weight : 0;
    const cooldownKey = typeof candidate.cooldownKey === 'string' ? candidate.cooldownKey : '';
    const inCooldown = cooldownKey.length > 0 && recentKeys.has(cooldownKey);
    const baseWeight = weight > 0 ? weight : 0;
    const effectiveWeight = eligible ? baseWeight * (inCooldown ? cooldownFactor : 1) : 0;

    const row: SimulationCandidateResult = {
      candidate,
      eligible,
      weight,
      effectiveWeight,
      inCooldown,
      cooldownKey,
      assetAvailable: assetOk,
    };
    if (excludedReason !== undefined) row.excludedReason = excludedReason;
    if (resolution.actionKey !== undefined) row.actionKey = resolution.actionKey;
    if (resolution.emotionKey !== undefined) row.emotionKey = resolution.emotionKey;
    if (resolution.effectKeys.length > 0) row.effectKeys = [...resolution.effectKeys];
    if (resolution.droppedEffects.length > 0) row.droppedEffects = [...resolution.droppedEffects];
    if (resolution.modelMotionIds && resolution.modelMotionIds.length > 0) {
      row.modelMotionIds = [...resolution.modelMotionIds];
    }
    rows.push(row);
  }

  return {
    candidates: rows,
    levelMoodEligibleCount,
    assetAvailableEligibleCount,
    skippedAssetNotes,
  };
}

function fallbackScriptAssets(script: DirectedPerformanceScript): SimulationAssetResolution[] {
  const rows: SimulationAssetResolution[] = [
    {
      kind: 'action',
      name: script.action,
      label: assetLabel('action', script.action),
      resolvedKey: script.actionKey,
      directMapped: false,
      usedFallback: false,
      resolved: true,
    },
    {
      kind: 'emotion',
      name: script.emotion,
      label: assetLabel('emotion', script.emotion),
      resolvedKey: script.emotionKey,
      directMapped: false,
      usedFallback: false,
      resolved: true,
    },
  ];
  return rows;
}

function pushUnique(target: string[], note: string): void {
  if (note.length > 0 && !target.includes(note)) target.push(note);
}

function collectAssetNotes(
  assets: readonly SimulationAssetResolution[],
  notes: string[],
): void {
  for (const row of assets) {
    if (!row.usedFallback) continue;
    if (row.resolvedKey) {
      pushUnique(
        notes,
        `${assetKindLabel(row.kind)}「${row.name}」未直接命中，按回退链解析为「${row.resolvedKey}」`,
      );
    } else if (row.kind === 'effect') {
      pushUnique(notes, `特效「${row.name}」无法解析，已从演出中过滤`);
    } else {
      pushUnique(notes, `${assetKindLabel(row.kind)}「${row.name}」无法解析（回退链未命中）`);
    }
  }
}

function collectTemplateNotes(
  project: EditorProject,
  input: SimulationInput,
  script: DirectedPerformanceScript,
  lineTemplate: LineTemplate | undefined,
  fallbackScript: boolean,
  fallbackReason: SimulationFallbackReason | undefined,
  notes: string[],
): void {
  if (fallbackScript) {
    if (fallbackReason === 'asset_missing') {
      pushUnique(notes, `门槛内候选因素材不可解析被跳过，生成 core 回退脚本 fallback-${script.event}`);
    } else {
      pushUnique(notes, `没有满足事件/心情/关系阶段门槛的候选，生成 core 回退脚本 fallback-${script.event}`);
    }
    pushUnique(
      notes,
      `回退脚本固定 action=idle、emotion=neutral、candidateId=fallback-${script.event}，时长 ${script.durationMs}ms，台词使用 tuning.fallbackLine`,
    );
    return;
  }

  const explicit = analyzeExplicitTemplate(project, script.candidate, input);
  if (explicit.status === 'missing') {
    pushUnique(
      notes,
      `绑定台词模板「${explicit.explicitId}」不存在，已按事件/心情/阶段回退匹配`,
    );
  } else if (explicit.status === 'event_mismatch' && explicit.bound) {
    pushUnique(
      notes,
      `绑定台词模板「${explicit.explicitId}」的事件为「${explicit.bound.eventType}」，与当前事件「${input.event}」不一致，已忽略`,
    );
  } else if (explicit.status === 'level_insufficient' && explicit.bound) {
    pushUnique(
      notes,
      `绑定台词模板「${explicit.explicitId}」的阶段门槛为「${explicit.bound.minLevel}」，高于当前阶段「${input.level}」，已忽略`,
    );
  }

  if (lineTemplate) {
    const explicitUsed = explicit.status === 'used' && explicit.bound?.id === lineTemplate.id;
    if (!explicitUsed && lineTemplate.mood !== input.mood) {
      if (lineTemplate.mood === 'neutral' && input.mood !== 'neutral') {
        pushUnique(notes, `未找到心情「${input.mood}」的台词模板，回退到 neutral 模板`);
      } else {
        pushUnique(
          notes,
          `未找到心情「${input.mood}」的台词模板，回退到事件「${input.event}」的任意心情模板`,
        );
      }
    }
  } else {
    pushUnique(notes, '未找到可用台词模板，使用 tuning.fallbackLine 渲染通用气泡');
  }
}

function didRecordCandidate(
  before: readonly PerformanceHistoryRecord[],
  after: readonly PerformanceHistoryRecord[],
  candidateId: string,
  at: number,
): boolean {
  const last = after[after.length - 1];
  if (!last || last.candidateId !== candidateId || last.playedAt !== at) return false;
  if (after.length > before.length) return true;
  if (before.length < 200) return false;
  const beforeLast = before[before.length - 1];
  if (!beforeLast) return true;
  return (
    beforeLast.candidateId !== last.candidateId ||
    beforeLast.playedAt !== last.playedAt ||
    beforeLast.event !== last.event ||
    beforeLast.lineTemplateId !== last.lineTemplateId ||
    beforeLast.cooldownKey !== last.cooldownKey
  );
}

function buildDecisionNotes(
  decision: DirectorDecision,
  input: SimulationInput,
  notes: string[],
): void {
  const priority = performancePriority(input.event);
  if (!decision.accepted) {
    if (decision.reason === 'rejected_locked') {
      if (decision.queued !== undefined) {
        pushUnique(
          notes,
          `当前演出不可打断（interruptible=false）且未指定 force，请求已按最高优先级入队：等待事件「${decision.queued}」`,
        );
      } else {
        pushUnique(notes, '当前演出不可打断（interruptible=false）且未指定 force，idle 请求被拒绝');
      }
    } else if (decision.reason === 'rejected_lower_priority') {
      pushUnique(
        notes,
        `请求优先级 ${priority} 未高于当前演出（或同优先级下双方不满足可打断条件），已拒绝`,
      );
    } else {
      pushUnique(notes, `导演未接受请求：${decision.reason}`);
    }
    return;
  }
  if (decision.preempted) {
    pushUnique(notes, `新请求抢占当前演出（被抢占候选「${decision.preempted.candidateId}」）`);
    if (input.force === true) {
      pushUnique(notes, 'force=true 跳过锁定与优先级比较，并清空旧队列');
    }
  }
}

function runSessionStep(
  session: SimulationSession,
  input: SimulationInput,
  options: { drainBefore: boolean },
): SimulationResult {
  const explicitAt = readFiniteNumber(input.atMs);
  if (explicitAt === undefined && options.drainBefore) {
    drainDirector(session);
  }
  if (typeof input.seed === 'number' && Number.isFinite(input.seed)) {
    session.reseed(input.seed);
  }
  const at = explicitAt !== undefined ? Math.max(0, explicitAt) : session.clock.current;
  session.clock.current = at;

  if (Array.isArray(input.recentCandidateIds)) {
    replacePoolHistory(session, input.recentCandidateIds, input.event, at);
  }

  const requestedMax = readFiniteNumber(input.maxSegmentMs);
  const effectiveMaxOverride =
    requestedMax !== undefined ? requestedMax : session.baseTuning.maxSegmentDurationMs;
  const stepTuning = mergePerformanceTuning(session.baseTuning, {
    maxSegmentDurationMs: effectiveMaxOverride,
  });
  session.director.updateConfig({ tuning: { maxSegmentDurationMs: stepTuning.maxSegmentDurationMs } });

  const details = buildCandidateDetails(session, input);
  const moodBefore = session.moodModel.state;
  const bondBefore = session.bondModel.state;
  const requestMood: MoodState = {
    ...moodBefore,
    label: input.mood,
    updatedAt: at,
  };
  const requestBond: BondState = {
    ...bondBefore,
    level: input.level,
    lastActiveAt: at,
  };

  const vars = normalizeVars(input.vars);
  const request: DirectorRequest = {
    event: input.event,
    mood: requestMood,
    bond: requestBond,
    vars,
    force: input.force === true,
    longRunning: input.longRunning === true,
  };
  if (typeof input.interruptible === 'boolean') request.interruptible = input.interruptible;

  const historyBefore = session.pool.history;
  const decision = session.director.request(request, at);
  const script = decision.script;
  const picked = script?.candidate;
  const recorded = script !== undefined
    ? didRecordCandidate(historyBefore, session.pool.history, script.candidateId, at)
    : false;
  // core 回退脚本不会写入候选历史；真实候选（含台词回退）会写入一条历史记录
  const fallbackScript = script !== undefined && picked !== undefined && !recorded;

  // ── mood 迁移（与主项目 applyPhase 同一 MoodModel 规则） ──
  const moodEvent = moodEventForPerformanceEvent(input.event);
  const isError = input.event === 'error';
  if (isError) session.consecutiveFailures += 1;
  const failureCount =
    typeof input.failureCount === 'number' && Number.isFinite(input.failureCount)
      ? input.failureCount
      : session.consecutiveFailures;
  if (moodEvent !== null) {
    session.moodModel.applyEvent(moodEvent, { failureCount, now: at });
  }
  if (input.event === 'success') session.consecutiveFailures = 0;
  const moodAfter = session.moodModel.state;
  const moodChanged =
    moodBefore.label !== moodAfter.label || moodBefore.intensity !== moodAfter.intensity;

  // ── bond 迁移：仅接受的成功演出累计正向互动 ──
  let bondUpdate: BondUpdate | undefined;
  if (decision.accepted && script && script.event === 'success') {
    bondUpdate = session.bondModel.recordInteraction({ positive: true, now: at });
  }
  const bondAfter = session.bondModel.state;

  const notes: string[] = [];

  if (script) {
    const lineTemplate = script.lineTemplateId
      ? (Array.isArray(session.project.lineTemplates) ? session.project.lineTemplates : []).find(
          (template) => template.id === script.lineTemplateId,
        )
      : undefined;
    const lineMissing = lineTemplate === undefined;
    const assets = fallbackScript
      ? fallbackScriptAssets(script)
      : session.assetResolver.resolveCandidate(script.candidate, input.mood).rows;
    const assetFallbackUsed = fallbackScript ? false : assets.some((row) => row.usedFallback);
    const fallbackReason: SimulationFallbackReason | undefined = fallbackScript
      ? details.levelMoodEligibleCount === 0
        ? 'no_candidate'
        : 'asset_missing'
      : script.fallback
        ? 'no_line'
        : undefined;

    collectTemplateNotes(
      session.project,
      input,
      script,
      lineTemplate,
      fallbackScript,
      fallbackReason,
      notes,
    );
    if (!fallbackScript) {
      collectAssetNotes(assets, notes);
    }
    for (const note of details.skippedAssetNotes) pushUnique(notes, note);

    if (!fallbackScript && picked) {
      const rawDuration =
        typeof picked.durationMs === 'number' && Number.isFinite(picked.durationMs)
          ? picked.durationMs
          : 0;
      if (rawDuration > script.durationMs) {
        pushUnique(
          notes,
          `候选时长 ${rawDuration}ms 超过单段上限 ${stepTuning.maxSegmentDurationMs}ms，已截断为 ${script.durationMs}ms`,
        );
      }
      const eligibleRows = details.candidates.filter((row) => row.eligible);
      if (eligibleRows.length > 0 && eligibleRows.every((row) => row.effectiveWeight <= 0)) {
        pushUnique(
          notes,
          '所有可演出候选有效权重均为 0（权重为 0 或冷却降权后为 0），按 core 池规则改为等概率抽取',
        );
      }
    }

    buildDecisionNotes(decision, input, notes);

    const result: SimulationResult = {
      input,
      candidates: details.candidates,
      picked,
      script,
      decision,
      lineText: script.lineText,
      lineRendered: script.lineText,
      fallbackUsed: script.fallback,
      fallbackScript,
      assetFallbackUsed,
      assets,
      segments: buildSegments(script, stepTuning.bubbleDurationMs),
      priority: performancePriority(script.event),
      interruptible: script.interruptible,
      durationMs: script.durationMs,
      mood: {
        event: moodEvent,
        before: moodBefore,
        after: moodAfter,
        changed: moodChanged,
      },
      bond: {
        before: bondBefore,
        after: bondAfter,
        ...(bondUpdate !== undefined ? { update: bondUpdate } : {}),
      },
      notes,
    };
    if (lineMissing) result.lineMissing = true;
    if (lineTemplate) result.lineTemplate = lineTemplate;
    if (fallbackReason !== undefined) result.fallbackReason = fallbackReason;
    if (!fallbackScript && picked) {
      const pickedModelMotions = details.candidates.find(
        (row) => row.candidate.id === picked.id,
      )?.modelMotionIds;
      if (pickedModelMotions && pickedModelMotions.length > 0) {
        result.modelMotionIds = [...pickedModelMotions];
        pushUnique(
          notes,
          `动作「${script.action}」由角色模型 Motion 提供：${pickedModelMotions.join('、')}`,
        );
      }
    }
    return result;
  }

  // 未接受（入队 / 低优先级拒绝 / 锁定拒绝 / idle 拒绝）：不产生新脚本
  buildDecisionNotes(decision, input, notes);
  return {
    input,
    candidates: details.candidates,
    decision,
    fallbackUsed: false,
    fallbackScript: false,
    assetFallbackUsed: false,
    assets: [],
    segments: [],
    priority: performancePriority(input.event),
    interruptible: input.interruptible === false ? false : true,
    durationMs: 0,
    mood: {
      event: moodEvent,
      before: moodBefore,
      after: moodAfter,
      changed: moodChanged,
    },
    bond: {
      before: bondBefore,
      after: bondAfter,
      ...(bondUpdate !== undefined ? { update: bondUpdate } : {}),
    },
    notes,
  };
}

/**
 * 单次演出模拟：完全复用 @deskbuddy/core 的 PerformancePool / LineBank / AssetFallback /
 * PerformanceDirector / MoodModel / BondModel 纯逻辑，输出候选抽取明细、导演脚本、
 * 台词回退、素材回退、节拍分段与状态迁移，供编辑器预览与规则对照。
 *
 * 说明：输入 mood / level 作为本次请求视角（保持事件 × 心情 × 阶段组合试跑）；
 * MoodModel / BondModel 按 core 规则结算本次事件后的状态迁移。
 */
export function simulatePerformance(project: EditorProject, input: SimulationInput): SimulationResult {
  const baseTuning = mergePerformanceTuning(project.tuningOverride);
  const initialAt = readFiniteNumber(input.atMs);
  const initialNow = initialAt !== undefined ? Math.max(0, initialAt) : 0;
  const session = createSession({
    project,
    baseTuning,
    initialMood: input.mood,
    initialLevel: input.level,
    ...(input.seed !== undefined ? { initialSeed: input.seed } : {}),
    initialNow,
  });
  return runSessionStep(session, input, { drainBefore: false });
}

/**
 * 连续模拟多步演出：共享同一个 core 会话（Pool / LineBank / Director / MoodModel / BondModel），
 * - 默认每步开始前自动收尾上一段演出（冷却历史与台词防重记忆保留）；
 * - 若步骤提供 atMs，则按逻辑时间重叠请求，交给 PerformanceDirector 处理抢占、队列与拒绝；
 * - 若步骤提供 recentCandidateIds，则按该列表替换 Pool 历史起点（后续继续累积）。
 */
export function simulateSequence(project: EditorProject, steps: readonly SimulationInput[]): SimulationResult[] {
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const first = steps[0];
  if (!first) return [];
  const baseTuning = mergePerformanceTuning(project.tuningOverride);
  const firstAt = readFiniteNumber(first.atMs);
  const initialNow = firstAt !== undefined ? Math.max(0, firstAt) : 0;
  const session = createSession({
    project,
    baseTuning,
    initialMood: first.mood,
    initialLevel: first.level,
    ...(first.seed !== undefined ? { initialSeed: first.seed } : {}),
    initialNow,
  });
  const results: SimulationResult[] = [];
  for (const step of steps) {
    results.push(runSessionStep(session, step, { drainBefore: true }));
  }
  return results;
}

function candidateMoodMatches(candidate: PerformanceCandidate, mood: MoodLabel): boolean {
  const moods = candidate.moods;
  if (!Array.isArray(moods) || moods.length === 0) return true;
  return moods.includes(mood);
}

/**
 * 比较不同关系阶段对某事件（及心情）的可选候选开放度：
 * 返回每个阶段的可见候选 id（minLevel <= level）与被隐藏 id（minLevel > level）。
 * 与当前心情不兼容（moods 非空且不含 mood）的候选不计入任一列表。
 */
export function compareLevelOpenness(
  project: EditorProject,
  event: PerformanceEvent,
  mood: MoodLabel,
  levels: readonly AffinityLevel[],
): Array<{ level: AffinityLevel; visibleIds: string[]; hiddenIds: string[] }> {
  const candidates = (Array.isArray(project.candidates) ? project.candidates : []).filter(
    (candidate) => candidate.event === event && candidateMoodMatches(candidate, mood),
  );
  return levels.map((level) => {
    const visibleIds: string[] = [];
    const hiddenIds: string[] = [];
    for (const candidate of candidates) {
      if (meetsAffinityLevel(level, candidate.minLevel)) visibleIds.push(candidate.id);
      else hiddenIds.push(candidate.id);
    }
    return { level, visibleIds, hiddenIds };
  });
}

/** 供 UI 展示的 core 回退脚本时长上限说明（min(maxSegment, 1000)） */
export function fallbackScriptDurationMs(project: EditorProject): number {
  const tuning = mergePerformanceTuning(project.tuningOverride);
  return Math.max(1, Math.min(FALLBACK_DURATION_CAP_MS, tuning.maxSegmentDurationMs));
}

/** 保留导出以便 UI/测试读取当前工程有效回退链（含 core 直接键兼容项） */
export function simulationAssetChain(project: EditorProject): string[] {
  const baseTuning = mergePerformanceTuning(project.tuningOverride);
  const configured = resolveEffectiveAssetChain(project, baseTuning);
  return buildSimulationAssetChain(configured);
}

/** 导出内部辅助便于测试对照：core 映射解析器构造 */
export function createSimulationAssetResolver(project: EditorProject): AssetResolver {
  const baseTuning = mergePerformanceTuning(project.tuningOverride);
  const configured = resolveEffectiveAssetChain(project, baseTuning);
  return createAssetResolver(project, configured);
}

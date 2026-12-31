import type {
  AffinityLevel,
  MoodLabel,
  PerformanceBeat,
  PerformanceEvent,
  PerformanceTuning,
  PerformanceTuningOverride,
  PetAction,
  PetEmotion,
  PetState,
} from '@deskbuddy/types';

/** 编辑器工程与导出 JSON 的当前格式版本（与主项目配置格式版本保持一致） */
export const EDITOR_FORMAT_VERSION = '1.0.0';

/** 角色模型 model.json 当前写出的格式版本（1.1 引入遮罩 isMask/mask，向后兼容 1.0） */
export const CHARACTER_MODEL_FORMAT_VERSION = '1.2.0';

/** 图集位图文件名（与 EXPORT_PATHS.atlasJson 同目录同名基础前缀） */
export const ATLAS_IMAGE_NAME = 'atlas.png';

/**
 * 导出物在桌面主应用中的落地路径（相对于 apps/desktop 根目录）。
 * 编辑器自身不写文件系统，仅以这些路径作为导出包内的逻辑路径。
 */
export const EXPORT_PATHS = {
  pool: 'config/performance-pool.json',
  lines: 'config/line-templates.json',
  tuning: 'config/performance/tuning.json',
  assetMapping: 'config/performance/asset-mapping.json',
  performanceContent: 'config/performance/content.json',
  atlasJson: 'src/renderer/phaser/assets/atlases/atlas.json',
  atlasImage: 'src/renderer/phaser/assets/atlases/atlas.png',
} as const;

export type ExportPathKey = keyof typeof EXPORT_PATHS;

// ─────────────────────────────────────────────────────────────
// 枚举常量（与 @deskbuddy/types 契约严格一致）
// ─────────────────────────────────────────────────────────────

export const MOOD_LABELS: readonly MoodLabel[] = [
  'neutral',
  'calm',
  'happy',
  'excited',
  'confused',
  'surprised',
  'shy',
  'annoyed',
  'sad',
];

export const PERFORMANCE_EVENTS: readonly PerformanceEvent[] = [
  'receive',
  'thinking',
  'search',
  'success',
  'error',
  'waiting',
  'idle',
  'speaking',
];

export const PET_ACTIONS: readonly PetAction[] = [
  'idle',
  'blink',
  'nod',
  'wave',
  'point',
  'search',
  'celebrate',
  'wait_confirm',
  'dance',
  'jump',
  'spin',
  'heart',
  'sleep',
  'stretch',
  'bow',
  'sing',
  'clap',
  'think',
  'shy',
  'angry',
  'cry',
  'eat',
  'salute',
  'sneeze',
  'pose',
  'backflip',
];

export const PET_EMOTIONS: readonly PetEmotion[] = [
  'neutral',
  'calm',
  'happy',
  'excited',
  'thinking',
  'focused',
  'confused',
  'surprised',
  'shy',
  'annoyed',
  'sad',
];

export const AFFINITY_LEVELS: readonly AffinityLevel[] = ['stranger', 'familiar', 'trusted', 'close'];

export const PET_STATES: readonly PetState[] = [
  'idle',
  'listening',
  'thinking',
  'searching',
  'success',
  'error',
  'waiting_confirm',
  'speaking',
];

/** 关系阶段顺序：stranger < familiar < trusted < close */
export const AFFINITY_LEVEL_ORDER: Readonly<Record<AffinityLevel, number>> = {
  stranger: 0,
  familiar: 1,
  trusted: 2,
  close: 3,
};

/** 比较两个关系阶段：a 低于 b 返回负数，相等返回 0，高于返回正数 */
export function compareAffinityLevels(a: AffinityLevel, b: AffinityLevel): number {
  return affinityLevelIndex(a) - affinityLevelIndex(b);
}

/** 关系阶段在顺序表中的下标，非法值按 0（stranger）处理 */
export function affinityLevelIndex(level: AffinityLevel): number {
  const index = AFFINITY_LEVELS.indexOf(level);
  return index >= 0 ? index : 0;
}

/** 判断关系阶段 a 是否达到阶段 b 的门槛（a >= b） */
export function meetsAffinityLevel(level: AffinityLevel, minLevel: AffinityLevel): boolean {
  return affinityLevelIndex(level) >= affinityLevelIndex(minLevel);
}

/** 编辑器可识别的常见特效名（与主项目默认候选池及编辑器预设保持一致，映射表仍可自定义） */
export const KNOWN_EFFECT_NAMES: readonly string[] = [
  'sparkle',
  'stars',
  'heart',
  'hearts',
  'confetti',
  'question',
  'exclamation',
  'exclaim',
  'sweat',
  'music',
  'dots',
  'shock',
  'anger',
  'note',
  'zzz',
];

// ─────────────────────────────────────────────────────────────
// 中文展示文案
// ─────────────────────────────────────────────────────────────

export const MOOD_LABEL_TEXT: Record<MoodLabel, string> = {
  neutral: '平静',
  calm: '冷静',
  happy: '开心',
  excited: '兴奋',
  confused: '困惑',
  surprised: '惊讶',
  shy: '害羞',
  annoyed: '烦恼',
  sad: '难过',
};

export const EVENT_LABEL_TEXT: Record<PerformanceEvent, string> = {
  receive: '收到反馈',
  thinking: '思考中',
  search: '搜索中',
  success: '成功',
  error: '出错',
  waiting: '等待确认',
  idle: '待机',
  speaking: '说话中',
};

export const LEVEL_LABEL_TEXT: Record<AffinityLevel, string> = {
  stranger: '陌生',
  familiar: '熟悉',
  trusted: '信任',
  close: '亲密',
};

export const ACTION_LABEL_TEXT: Record<string, string> = {
  idle: '待机',
  blink: '眨眼',
  nod: '点头',
  wave: '挥手',
  point: '指向',
  search: '搜索',
  celebrate: '庆祝',
  wait_confirm: '等待确认',
  dance: '跳舞',
  jump: '跳跃',
  spin: '转圈',
  heart: '比心',
  sleep: '睡觉',
  stretch: '伸懒腰',
  bow: '鞠躬',
  sing: '唱歌',
  clap: '拍手',
  think: '思考',
  shy: '害羞',
  angry: '生气',
  cry: '哭哭',
  eat: '吃东西',
  salute: '敬礼',
  sneeze: '打喷嚏',
  pose: '摆造型',
  backflip: '翻跟头',
};

export const EMOTION_LABEL_TEXT: Record<PetEmotion, string> = {
  neutral: '平静',
  calm: '冷静',
  happy: '开心',
  excited: '兴奋',
  thinking: '思索',
  focused: '专注',
  confused: '困惑',
  surprised: '惊讶',
  shy: '害羞',
  annoyed: '烦恼',
  sad: '难过',
};

export const STATE_LABEL_TEXT: Record<PetState, string> = {
  idle: '待机',
  listening: '聆听',
  thinking: '思考',
  searching: '搜索',
  success: '成功',
  error: '出错',
  waiting_confirm: '等待确认',
  speaking: '说话',
};

// ─────────────────────────────────────────────────────────────
// 台词占位符
// ─────────────────────────────────────────────────────────────

/**
 * 台词占位符白名单（与 @deskbuddy/core 的 KNOWN_PLACEHOLDERS 严格一致：name/count/query/fileName）。
 * 宿主按 core 契约注入这些变量；编辑器不得额外放行 {reason}/{time}/{emotion}/{action} 等占位符，
 * 否则会产生「编辑器合法、core 判为未知占位符」的契约偏差。编辑器校验对未知占位符按 error 处理。
 */
export const ALLOWED_PLACEHOLDERS = ['name', 'count', 'query', 'fileName'] as const;

export type AllowedPlaceholder = (typeof ALLOWED_PLACEHOLDERS)[number];

export const PLACEHOLDER_DESCRIPTIONS: Record<AllowedPlaceholder, string> = {
  name: '角色名，例如 Sylvie',
  count: '结果数量或计数',
  query: '用户查询或搜索关键词',
  fileName: '当前处理的文件名',
};

/** 匹配台词占位符（使用前请重置 lastIndex 或创建新正则，避免全局状态污染） */
export const PLACEHOLDER_PATTERN = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

// ─────────────────────────────────────────────────────────────
// 演出默认参数（与主项目 5.7 默认值严格一致，不另设口径）
// ─────────────────────────────────────────────────────────────

const DEFAULT_BEATS: Record<PerformanceEvent, PerformanceBeat> = {
  receive: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 120, holdMs: 1200 },
  thinking: { lineDelayMs: 250, actionStartMs: 0, effectStartMs: 500, holdMs: 1600 },
  search: { lineDelayMs: 250, actionStartMs: 0, effectStartMs: 500, holdMs: 1600 },
  speaking: { lineDelayMs: 0, actionStartMs: 80, effectStartMs: 150, holdMs: 1400 },
  success: { lineDelayMs: 0, actionStartMs: 160, effectStartMs: 0, holdMs: 1500 },
  error: { lineDelayMs: 100, actionStartMs: 0, effectStartMs: 160, holdMs: 1800 },
  waiting: { lineDelayMs: 100, actionStartMs: 180, effectStartMs: 300, holdMs: 3000 },
  idle: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 2000 },
};

/**
 * 素材缺失回退链：指定心情资源 → neutral → 基础 idle。
 * 与 @deskbuddy/core 的 ASSET_FALLBACK_CHAIN（packages/core/src/constants.ts）逐项一致；
 * 为避免编辑器新增 core 运行时依赖，这里保持本地镜像常量，修改时需同步两处。
 */
export const DEFAULT_ASSET_FALLBACK_CHAIN: readonly string[] = [
  '{kind}:{mood}:{name}',
  '{kind}:neutral:{name}',
  '{kind}:idle',
];

export const DEFAULT_FALLBACK_LINE = '嗯…我在这里陪着你。';

function buildDefaultBeats(): Record<PerformanceEvent, PerformanceBeat> {
  const result = {} as Record<PerformanceEvent, PerformanceBeat>;
  for (const event of PERFORMANCE_EVENTS) {
    result[event] = { ...DEFAULT_BEATS[event] };
  }
  return result;
}

/** 演出默认调优参数（镜像主项目 DEFAULT_PERFORMANCE_TUNING） */
export const DEFAULT_TUNING: PerformanceTuning = {
  mood: {
    step: 0.15,
    inertia: 0.6,
    decayPerMinute: 0.2,
    baselineIntensity: 0.3,
  },
  bond: {
    interactionGain: 2,
    thresholds: { familiar: 26, trusted: 51, close: 76 },
    promoteCooldownMs: 86400000,
  },
  candidateCooldownWindow: 3,
  cooldownWeightFactor: 0.3,
  maxSegmentDurationMs: 6000,
  progressIntervalMs: 8000,
  idleLowFrequencyAfterMs: 30000,
  failureEscalation: ['confused', 'sad', 'annoyed'],
  defaultBeats: buildDefaultBeats(),
  assetFallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
  fallbackLine: DEFAULT_FALLBACK_LINE,
  bubbleDurationMs: 4000,
};

/** 深拷贝一份演出参数，避免调用方共享 DEFAULT_TUNING 的可变嵌套对象 */
export function clonePerformanceTuning(tuning: PerformanceTuning): PerformanceTuning {
  const defaultBeats = {} as Record<PerformanceEvent, PerformanceBeat>;
  for (const event of PERFORMANCE_EVENTS) {
    const beat = tuning.defaultBeats[event] ?? DEFAULT_BEATS[event];
    defaultBeats[event] = { ...beat };
  }
  return {
    mood: { ...tuning.mood },
    bond: { ...tuning.bond, thresholds: { ...tuning.bond.thresholds } },
    candidateCooldownWindow: tuning.candidateCooldownWindow,
    cooldownWeightFactor: tuning.cooldownWeightFactor,
    maxSegmentDurationMs: tuning.maxSegmentDurationMs,
    progressIntervalMs: tuning.progressIntervalMs,
    idleLowFrequencyAfterMs: tuning.idleLowFrequencyAfterMs,
    failureEscalation: [
      tuning.failureEscalation[0],
      tuning.failureEscalation[1],
      tuning.failureEscalation[2],
    ] as [MoodLabel, MoodLabel, MoodLabel],
    defaultBeats,
    assetFallbackChain: [...tuning.assetFallbackChain],
    fallbackLine: tuning.fallbackLine,
    bubbleDurationMs: tuning.bubbleDurationMs,
  };
}

/** 返回一份全新的默认演出参数副本 */
export function createDefaultTuning(): PerformanceTuning {
  return clonePerformanceTuning(DEFAULT_TUNING);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value: unknown, min: number, max: number): number | undefined {
  if (!isFiniteNumber(value)) return undefined;
  return Math.min(max, Math.max(min, value));
}

function isMoodLabelValue(value: unknown): value is MoodLabel {
  return typeof value === 'string' && (MOOD_LABELS as readonly string[]).includes(value);
}

function isPerformanceEventValue(value: unknown): value is PerformanceEvent {
  return typeof value === 'string' && (PERFORMANCE_EVENTS as readonly string[]).includes(value);
}

/**
 * 将工程内的 PerformanceTuningOverride 深合并到默认参数上。
 * 只接受合法数值/枚举，非法值忽略并保留默认值（与主项目 mergePerformanceTuning 口径一致），
 * 供模拟试跑与演出参数导出复用。
 */
export function resolvePerformanceTuning(override?: PerformanceTuningOverride | null): PerformanceTuning {
  const result = clonePerformanceTuning(DEFAULT_TUNING);
  if (!isRecord(override)) return result;

  // 心情参数
  if (isRecord(override.mood)) {
    const step = clampNumber(override.mood.step, 0, 1);
    if (step !== undefined) result.mood.step = step;
    const inertia = clampNumber(override.mood.inertia, 0, 1);
    if (inertia !== undefined) result.mood.inertia = inertia;
    const decay = clampNumber(override.mood.decayPerMinute, 0, 5);
    if (decay !== undefined) result.mood.decayPerMinute = decay;
    const baseline = clampNumber(override.mood.baselineIntensity, 0, 1);
    if (baseline !== undefined) result.mood.baselineIntensity = baseline;
  }

  // 关系参数
  if (isRecord(override.bond)) {
    const gain = clampNumber(override.bond.interactionGain, 0, 50);
    if (gain !== undefined && gain > 0) result.bond.interactionGain = gain;
    const cooldown = clampNumber(override.bond.promoteCooldownMs, 0, Number.MAX_SAFE_INTEGER);
    if (cooldown !== undefined) result.bond.promoteCooldownMs = cooldown;
    if (isRecord(override.bond.thresholds)) {
      const familiar = clampNumber(override.bond.thresholds.familiar, 0, 100);
      const trusted = clampNumber(override.bond.thresholds.trusted, 0, 100);
      const close = clampNumber(override.bond.thresholds.close, 0, 100);
      if (
        familiar !== undefined &&
        trusted !== undefined &&
        close !== undefined &&
        familiar < trusted &&
        trusted < close
      ) {
        result.bond.thresholds = { familiar, trusted, close };
      }
    }
  }

  const cooldownWindow = clampNumber(override.candidateCooldownWindow, 0, 200);
  if (cooldownWindow !== undefined) result.candidateCooldownWindow = Math.floor(cooldownWindow);
  const cooldownFactor = clampNumber(override.cooldownWeightFactor, 0, 1);
  if (cooldownFactor !== undefined) result.cooldownWeightFactor = cooldownFactor;
  const maxSegment = clampNumber(override.maxSegmentDurationMs, 1, 600000);
  if (maxSegment !== undefined) result.maxSegmentDurationMs = maxSegment;
  const progressInterval = clampNumber(override.progressIntervalMs, 1, 600000);
  if (progressInterval !== undefined) result.progressIntervalMs = progressInterval;
  const idleLowFrequency = clampNumber(override.idleLowFrequencyAfterMs, 1000, 600000);
  if (idleLowFrequency !== undefined) result.idleLowFrequencyAfterMs = idleLowFrequency;
  const bubbleDuration = clampNumber(override.bubbleDurationMs, 1, 600000);
  if (bubbleDuration !== undefined) result.bubbleDurationMs = bubbleDuration;

  if (
    Array.isArray(override.failureEscalation) &&
    override.failureEscalation.length === 3 &&
    override.failureEscalation.every(isMoodLabelValue)
  ) {
    const [first, second, third] = override.failureEscalation as [MoodLabel, MoodLabel, MoodLabel];
    result.failureEscalation = [first, second, third];
  }

  // 各事件默认节拍：只覆盖显式提供的字段
  if (isRecord(override.defaultBeats)) {
    for (const [eventKey, rawBeat] of Object.entries(override.defaultBeats)) {
      if (!isPerformanceEventValue(eventKey) || !isRecord(rawBeat)) continue;
      const beat = result.defaultBeats[eventKey];
      const lineDelayMs = clampNumber(rawBeat.lineDelayMs, 0, 600000);
      if (lineDelayMs !== undefined) beat.lineDelayMs = lineDelayMs;
      const actionStartMs = clampNumber(rawBeat.actionStartMs, 0, 600000);
      if (actionStartMs !== undefined) beat.actionStartMs = actionStartMs;
      const effectStartMs = clampNumber(rawBeat.effectStartMs, 0, 600000);
      if (effectStartMs !== undefined) beat.effectStartMs = effectStartMs;
      const holdMs = clampNumber(rawBeat.holdMs, 0, 600000);
      if (holdMs !== undefined) beat.holdMs = holdMs;
    }
  }

  if (Array.isArray(override.assetFallbackChain)) {
    const chain = override.assetFallbackChain
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    if (chain.length > 0) result.assetFallbackChain = chain;
  }

  if (typeof override.fallbackLine === 'string' && override.fallbackLine.trim().length > 0) {
    result.fallbackLine = override.fallbackLine.trim();
  }

  return result;
}

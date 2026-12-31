import type { PetEmotion } from './pet';

/** 内在心情标签：短期波动、带惯性、会随时间平复 */
export type MoodLabel =
  | 'neutral'
  | 'calm'
  | 'happy'
  | 'excited'
  | 'confused'
  | 'surprised'
  | 'shy'
  | 'annoyed'
  | 'sad';

/** 演出事件类型（台词模板与候选池分组维度之一） */
export type PerformanceEvent =
  | 'receive'
  | 'thinking'
  | 'search'
  | 'success'
  | 'error'
  | 'waiting'
  | 'idle'
  | 'speaking';

export interface MoodState {
  label: MoodLabel;
  /** 0~1 */
  intensity: number;
  /** 人格/记忆倾向的基线心情，不易被单次事件改写 */
  baseline: MoodLabel;
  updatedAt: number;
}

/** 心情调节参数（默认值见技术规范 5.7，可在设置中调整） */
export interface MoodTuning {
  /** 单次事件强度增减步长 0~1 */
  step: number;
  /** 相邻消息心情保留比例 0~1，越大越不易横跳 */
  inertia: number;
  /** 每分钟向基线强度衰减的比例 0~1 */
  decayPerMinute: number;
  /** 基线心情强度 0~1 */
  baselineIntensity: number;
}

/** 心情事件：按倾向更新心情，不直接替换标签 */
export type MoodEvent =
  | 'success'
  | 'praise'
  | 'failure'
  | 'blocked'
  | 'interrupted'
  | 'idle'
  | 'chat'
  | 'confirm'
  | 'progress';

/** 关系熟悉度阶段（长期陪伴积累，跨会话保留） */
export type AffinityLevel = 'stranger' | 'familiar' | 'trusted' | 'close';

export interface BondState {
  /** 0~100 熟悉度累计值 */
  score: number;
  level: AffinityLevel;
  /** 首次交互时间 */
  metAt: number;
  /** 最近活跃时间 */
  lastActiveAt: number;
  /** 最近一次晋升时间，用于晋升冷却 */
  lastPromotedAt: number;
  /** 累计正向互动次数 */
  interactions: number;
  /** 恋爱向附加表达开关，默认关闭 */
  romanceEnabled: boolean;
}

export interface BondTuning {
  /** 熟悉度单次正向互动加分 */
  interactionGain: number;
  /** 晋升最短间隔（毫秒） */
  promoteCooldownMs: number;
  /** 各阶段分数下限 */
  thresholds: {
    familiar: number;
    trusted: number;
    close: number;
  };
}

/** 演出候选：编排器从「事件 × 心情 × 关系阶段」候选池中随机抽取的一项 */
export interface PerformanceCandidate {
  id: string;
  event: PerformanceEvent;
  /** 动作名：内置动作或角色模型 Motion 的自定义 action */
  action: string;
  emotion: PetEmotion;
  effects?: string[];
  /** 台词模板 ID，可空表示无台词 */
  lineTemplateId?: string;
  durationMs: number;
  /** 抽取权重，越大越易被选中 */
  weight: number;
  /** 达到该关系阶段才进入候选池 */
  minLevel: AffinityLevel;
  /** 冷却去重键，近期重复时降权 */
  cooldownKey: string;
  /** 是否可被高优先级状态打断 */
  interruptible: boolean;
  /**
   * 候选适用的心情标签集合（可选）。
   * 缺省或为空数组表示适用于任意心情；编辑器按事件 × 心情 × 关系阶段分组时写入。
   */
  moods?: MoodLabel[];
  /** 可选标签，用于编辑器筛选与统计 */
  tags?: string[];
}

/** 候选池：按事件/心情/关系阶段索引的候选集合 */
export interface PerformancePool {
  formatVersion?: string;
  candidates: PerformanceCandidate[];
}

export interface PerformanceBeat {
  /** 气泡台词出现延迟 */
  lineDelayMs: number;
  /** 动作起始延迟 */
  actionStartMs: number;
  /** 特效起始延迟 */
  effectStartMs: number;
  /** 收尾停留后回落待机 */
  holdMs: number;
}

/** 一段演出指令：编排器输出，描述动作、台词、特效与节拍 */
export interface PerformanceScript {
  event: PerformanceEvent;
  candidate: PerformanceCandidate;
  /** 填充变量后的最终台词，与 TTS 一致 */
  lineText?: string;
  beat: PerformanceBeat;
  interruptible: boolean;
  /** 是否因素材缺失走了回退链 */
  fallback?: boolean;
}

/** 台词模板（事件 × 心情 × 最低关系阶段分组，含变量占位） */
export interface LineTemplate {
  id: string;
  eventType: PerformanceEvent;
  mood: MoodLabel;
  minLevel: AffinityLevel;
  /** 含 {name}、{count}、{fileName} 等占位 */
  text: string;
  tags?: string[];
}

export interface LineTemplateFile {
  formatVersion: string;
  templates: LineTemplate[];
}

export interface PerformancePoolFile {
  formatVersion: string;
  candidates: PerformanceCandidate[];
}

/** 演出参数调节项（技术规范 5.7 默认值 + 可调范围） */
export interface PerformanceTuning {
  mood: MoodTuning;
  bond: BondTuning;
  /** 最近 N 次演出内重复 cooldownKey 降权 */
  candidateCooldownWindow: number;
  /** 冷却期内重复候选权重系数 */
  cooldownWeightFactor: number;
  /** 单段演出最长时长（毫秒），超时自动回落待机 */
  maxSegmentDurationMs: number;
  /** 长任务进度反馈间隔（毫秒） */
  progressIntervalMs: number;
  /** 闲置多久后降频（毫秒） */
  idleLowFrequencyAfterMs: number;
  /** 连续失败档位（1/2/3+ 次）对应的心情标签 */
  failureEscalation: [MoodLabel, MoodLabel, MoodLabel];
  /** 各事件默认节拍 */
  defaultBeats: Record<PerformanceEvent, PerformanceBeat>;
  /** 素材缺失回退链（心情资源 → neutral → 基础 idle） */
  assetFallbackChain: string[];
  /** 默认通用台词（模板池全缺时使用） */
  fallbackLine: string;
  /** 单条演出气泡默认停留时长 */
  bubbleDurationMs: number;
}

/** settings.performance 用户微调覆盖结构 */
export interface PerformanceTuningOverride {
  mood?: Partial<MoodTuning>;
  bond?: Partial<BondTuning>;
  candidateCooldownWindow?: number;
  cooldownWeightFactor?: number;
  maxSegmentDurationMs?: number;
  progressIntervalMs?: number;
  idleLowFrequencyAfterMs?: number;
  failureEscalation?: [MoodLabel, MoodLabel, MoodLabel];
  defaultBeats?: Partial<Record<PerformanceEvent, Partial<PerformanceBeat>>>;
  assetFallbackChain?: string[];
  fallbackLine?: string;
  bubbleDurationMs?: number;
}

export interface PerformanceTuningFile {
  formatVersion: string;
  tuning: Omit<PerformanceTuning, 'mood' | 'bond'> & {
    mood?: Partial<MoodTuning>;
    bond?: Partial<BondTuning>;
  };
}

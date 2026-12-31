import type { MoodLabel, AffinityLevel } from './mood';
import type { PetAction, PetEmotion } from './pet';

/** 一天中的时段，用于待机主动演出挑选更应景的台词 */
export type PerformanceTimeOfDay = 'morning' | 'noon' | 'afternoon' | 'evening' | 'night';

/** 待机时角色主动表演的一段内容：台词 + 动作 + 情绪 + 特效 */
export interface PerformanceAmbientEntry {
  id: string;
  text: string;
  action: PetAction;
  emotion: PetEmotion;
  effect?: string;
  /** 最低关系阶段要求，缺省对所有阶段开放 */
  minLevel?: AffinityLevel;
  /** 限定心情（缺省不限） */
  moods?: MoodLabel[];
  /** 限定时段（缺省不限） */
  times?: PerformanceTimeOfDay[];
  /** 抽取权重，缺省 1 */
  weight?: number;
}

/** 点击角色时的回应：一句短台词，可附带小动作与特效 */
export interface PerformanceClickEntry {
  id: string;
  text: string;
  action?: PetAction;
  emotion?: PetEmotion;
  effect?: string;
  minLevel?: AffinityLevel;
}

/** 表演短指令规则（可编辑形态：正则以源码字符串存储，运行时按 i 标志编译） */
export interface PerformanceCommandRule {
  id: string;
  /** 中文动作名（日志 / 调试 / 快捷指令展示） */
  label: string;
  action: PetAction;
  emotion: PetEmotion;
  effect?: string;
  intensity?: number;
  /** 演出时气泡展示与语音朗读的台词 */
  line: string;
  /** 命中任意一条即触发（按规则顺序优先匹配） */
  patterns: string[];
}

/** 表演短指令识别的可配置项 */
export interface PerformanceCommandContent {
  rules: PerformanceCommandRule[];
  /** 泛化「表演 / 露一手」时随机抽取的候选动作 */
  genericActions: PetAction[];
  /** 命中即视为任务需求、不按表演指令处理的关键词 */
  taskDistractorPatterns: string[];
  /** 否定 / 中止表达 */
  negationPatterns: string[];
  /** 明确指向角色表演的请求标记（短句可直接触发） */
  requestMarkerPatterns: string[];
  /** 泛化「表演 / 露一手」请求 */
  genericPerformPatterns: string[];
  maxShortCommandLength: number;
  maxGenericLength: number;
  maxCommandLength: number;
}

/** 聊天快捷指令（标签 + 发送内容） */
export interface PerformanceQuickAction {
  id: string;
  label: string;
  prompt: string;
}

/** 演出全外置内容配置：待机主动演出、点击回应、表演指令与快捷指令 */
export interface PerformanceContentConfig {
  ambient: PerformanceAmbientEntry[];
  clicks: PerformanceClickEntry[];
  commands: PerformanceCommandContent;
  quickActions: PerformanceQuickAction[];
}

/** 导出到 config/performance/content.json 的文件结构 */
export interface PerformanceContentFile {
  formatVersion: string;
  content: PerformanceContentConfig;
}

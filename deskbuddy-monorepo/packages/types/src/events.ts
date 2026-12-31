import type { AffinityLevel, BondState, MoodLabel, MoodState, PerformanceEvent, PerformanceScript } from './mood';
import type { PetEmotion, PetState } from './pet';

export type BubbleKind = 'line' | 'process' | 'confirm' | 'error' | 'system';

export interface BubbleMessage {
  id: string;
  text: string;
  kind: BubbleKind;
  at: number;
  durationMs?: number;
  event?: PerformanceEvent;
  streaming?: boolean;
  /** 正在语音播报时置为 true：气泡在此期间不自动过期，播完后重新开始计时 */
  pinned?: boolean;
  /** 正在跟随语音逐字显示：为 true 时只展示前 revealChars 个字符，不自动过期 */
  revealing?: boolean;
  /** 逐字显示进度（已显示字符数），仅 revealing 为 true 时生效 */
  revealChars?: number;
}

export interface PetStateChangePayload {
  state: PetState;
  emotion?: PetEmotion;
  /** 角色动作名：内置动作或角色模型 Motion 的自定义 action */
  action?: string;
  intensity?: number;
  source?: string;
}

export interface PetPerformancePayload {
  script: PerformanceScript;
  source?: 'agent' | 'user' | 'system';
  /** 是否触发 TTS 播报 */
  speak?: boolean;
}

export interface PetEffectPayload {
  effect: string;
  intensity?: number;
  mood?: MoodLabel;
}

export interface PetPositionPayload {
  x: number;
  y: number;
  scale?: number;
}

export interface PetDragPayload {
  x: number;
  y: number;
  at: number;
}

export interface PetReadyPayload {
  width: number;
  height: number;
}

export interface PetMoodChangePayload {
  mood: MoodState;
  previous?: MoodState;
}

export interface PetBondChangePayload {
  bond: BondState;
  previousLevel?: AffinityLevel;
  promoted: boolean;
}

export interface PetSpeakingPayload {
  speaking: boolean;
  text?: string;
}

/** 直接演出指令：不经过演出导演，立即播放指定动作/情绪/特效（用于点击回应、待机小动作与表演指令） */
export interface PetPerformPayload {
  /** 动作名：内置动作或角色模型 Motion 的自定义 action */
  action: string;
  emotion?: PetEmotion;
  effect?: string;
  intensity?: number;
  durationMs?: number;
  source?: 'agent' | 'user' | 'system' | 'ambient';
}

/** React 与 Phaser 之间的 petBus 事件契约（技术规范 9.2） */
export interface PetBusEventMap {
  'pet:state-change': PetStateChangePayload;
  'pet:performance': PetPerformancePayload;
  'pet:play-effect': PetEffectPayload;
  'pet:position-change': PetPositionPayload;
  'pet:clicked': { at: number };
  'pet:drag-start': { at: number };
  'pet:drag-end': PetDragPayload;
  'pet:ready': PetReadyPayload;
  'pet:bubble': BubbleMessage;
  'pet:mood-change': PetMoodChangePayload;
  'pet:bond-change': PetBondChangePayload;
  'pet:speaking': PetSpeakingPayload;
  'pet:perform': PetPerformPayload;
}

export type PetBusEventName = keyof PetBusEventMap;

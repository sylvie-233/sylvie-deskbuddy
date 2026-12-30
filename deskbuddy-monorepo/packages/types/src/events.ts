import type { AffinityLevel, BondState, MoodLabel, MoodState, PerformanceEvent, PerformanceScript } from './mood';
import type { PetAction, PetEmotion, PetState } from './pet';

export type BubbleKind = 'line' | 'process' | 'confirm' | 'error' | 'system';

export interface BubbleMessage {
  id: string;
  text: string;
  kind: BubbleKind;
  at: number;
  durationMs?: number;
  event?: PerformanceEvent;
  streaming?: boolean;
}

export interface PetStateChangePayload {
  state: PetState;
  emotion?: PetEmotion;
  action?: PetAction;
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
}

export type PetBusEventName = keyof PetBusEventMap;

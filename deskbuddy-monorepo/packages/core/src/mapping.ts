import type {
  MoodEvent,
  MoodLabel,
  PerformanceEvent,
  PetEmotion,
  PetState,
} from '@deskbuddy/types';
import { DEFAULT_FAILURE_ESCALATION } from './constants';

/** 外在阶段 → 演出事件 */
const STATE_TO_PERFORMANCE_EVENT: Record<PetState, PerformanceEvent> = {
  idle: 'idle',
  listening: 'receive',
  thinking: 'thinking',
  searching: 'search',
  speaking: 'speaking',
  success: 'success',
  error: 'error',
  waiting_confirm: 'waiting',
};

export function performanceEventForState(state: PetState): PerformanceEvent {
  return STATE_TO_PERFORMANCE_EVENT[state] ?? 'idle';
}

/** 外在阶段 → 心情事件（listening 不直接改变心情，返回 null） */
const STATE_TO_MOOD_EVENT: Record<PetState, MoodEvent | null> = {
  idle: 'idle',
  listening: null,
  thinking: 'chat',
  searching: 'chat',
  speaking: 'chat',
  success: 'success',
  error: 'failure',
  waiting_confirm: 'confirm',
};

export function moodEventForState(
  state: PetState,
  _opts?: { failureCount?: number },
): MoodEvent | null {
  // failureCount 仅用于选择失败档位（由 MoodModel 的 failureEscalation 处理），事件本身始终是 failure
  return STATE_TO_MOOD_EVENT[state] ?? null;
}

/** 内在心情标签 → 表现层情绪（当前 MoodLabel 集合均有一一对应情绪） */
const MOOD_TO_EMOTION: Record<MoodLabel, PetEmotion> = {
  neutral: 'neutral',
  calm: 'calm',
  happy: 'happy',
  excited: 'excited',
  confused: 'confused',
  surprised: 'surprised',
  shy: 'shy',
  annoyed: 'annoyed',
  sad: 'sad',
};

export function moodToEmotion(mood: MoodLabel): PetEmotion {
  return MOOD_TO_EMOTION[mood] ?? 'neutral';
}

/** 连续失败档位：1 次 → confused，2 次 → sad，3 次及以上 → annoyed（可配置覆盖） */
export function failureEscalationMood(
  failureCount: number,
  escalation: [MoodLabel, MoodLabel, MoodLabel] = DEFAULT_FAILURE_ESCALATION,
): MoodLabel {
  const count = Number.isFinite(failureCount) ? Math.floor(failureCount) : 1;
  if (count >= 3) return escalation[2] ?? 'annoyed';
  if (count === 2) return escalation[1] ?? 'sad';
  return escalation[0] ?? 'confused';
}

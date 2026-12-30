import type {
  SpeechRecognitionConstructor,
  SpeechSynthesisLike,
  SpeechSynthesisUtteranceConstructor,
} from './browserTypes';
import type { SpeechAvailability, SpeechAvailabilityEnvironment } from './types';

export const TTS_UNSUPPORTED_MESSAGE = '当前环境不支持系统语音';
export const ASR_UNSUPPORTED_MESSAGE = '当前环境不支持语音识别';

export interface SpeechSynthesisEngine {
  readonly synth: SpeechSynthesisLike;
  readonly Utterance: SpeechSynthesisUtteranceConstructor;
}

function resolveWindowSource(env?: SpeechAvailabilityEnvironment): unknown {
  if (env && 'window' in env) return env.window;
  return typeof window === 'undefined' ? undefined : window;
}

function resolveGlobalSource(env?: SpeechAvailabilityEnvironment): unknown {
  if (env && 'globalThis' in env) return env.globalThis;
  return globalThis;
}

/**
 * 收集用于能力探测的环境对象（window 优先，其次 globalThis）。
 * 渲染进程中两者通常是同一个对象，Node 测试环境可显式注入模拟对象。
 */
export function getEnvironmentSources(env?: SpeechAvailabilityEnvironment): unknown[] {
  const sources: unknown[] = [];
  const win = resolveWindowSource(env);
  if (win !== undefined && win !== null) sources.push(win);
  const glob = resolveGlobalSource(env);
  if (glob !== undefined && glob !== null && glob !== win) sources.push(glob);
  return sources;
}

/** 安全读取任意环境对象的属性（访问器抛错时视为不存在） */
export function readEnvironmentProperty(source: unknown, key: string): unknown {
  if (source === null || (typeof source !== 'object' && typeof source !== 'function')) {
    return undefined;
  }
  try {
    return (source as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

export function isSpeechSynthesisLike(value: unknown): value is SpeechSynthesisLike {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  return (
    typeof readEnvironmentProperty(value, 'speak') === 'function' &&
    typeof readEnvironmentProperty(value, 'cancel') === 'function'
  );
}

export function isSpeechSynthesisUtteranceConstructor(
  value: unknown,
): value is SpeechSynthesisUtteranceConstructor {
  return typeof value === 'function';
}

export function isSpeechRecognitionConstructor(
  value: unknown,
): value is SpeechRecognitionConstructor {
  return typeof value === 'function';
}

/** 从环境中解析可用的 SpeechSynthesis 引擎（synth + Utterance 构造器） */
export function getSpeechSynthesisEngine(
  env?: SpeechAvailabilityEnvironment,
): SpeechSynthesisEngine | null {
  let synth: SpeechSynthesisLike | null = null;
  let Utterance: SpeechSynthesisUtteranceConstructor | null = null;
  for (const source of getEnvironmentSources(env)) {
    if (!synth) {
      const candidate = readEnvironmentProperty(source, 'speechSynthesis');
      if (isSpeechSynthesisLike(candidate)) synth = candidate;
    }
    if (!Utterance) {
      const candidate = readEnvironmentProperty(source, 'SpeechSynthesisUtterance');
      if (isSpeechSynthesisUtteranceConstructor(candidate)) Utterance = candidate;
    }
    if (synth && Utterance) break;
  }
  if (!synth || !Utterance) return null;
  return { synth, Utterance };
}

/** 从环境中解析语音识别构造器（优先标准 SpeechRecognition，其次 webkit 前缀） */
export function getSpeechRecognitionConstructor(
  env?: SpeechAvailabilityEnvironment,
): SpeechRecognitionConstructor | null {
  for (const source of getEnvironmentSources(env)) {
    const standard = readEnvironmentProperty(source, 'SpeechRecognition');
    if (isSpeechRecognitionConstructor(standard)) return standard;
    const webkit = readEnvironmentProperty(source, 'webkitSpeechRecognition');
    if (isSpeechRecognitionConstructor(webkit)) return webkit;
  }
  return null;
}

export function getTtsAvailability(env?: SpeechAvailabilityEnvironment): SpeechAvailability {
  return getSpeechSynthesisEngine(env) !== null
    ? { available: true }
    : { available: false, reason: TTS_UNSUPPORTED_MESSAGE };
}

export function getAsrAvailability(env?: SpeechAvailabilityEnvironment): SpeechAvailability {
  return getSpeechRecognitionConstructor(env) !== null
    ? { available: true }
    : { available: false, reason: ASR_UNSUPPORTED_MESSAGE };
}

/** 纯环境检测：返回 TTS 与 ASR 的可用性，不产生副作用，也不创建任何实例 */
export function getSpeechAvailability(env?: SpeechAvailabilityEnvironment): {
  tts: SpeechAvailability;
  asr: SpeechAvailability;
} {
  return {
    tts: getTtsAvailability(env),
    asr: getAsrAvailability(env),
  };
}

import type { AppError, SynthesizeOptions } from '@deskbuddy/types';
import type {
  SpeechSynthesisBoundaryEventLike,
  SpeechSynthesisErrorEventLike,
  SpeechSynthesisLike,
  SpeechSynthesisUtteranceConstructor,
  SpeechSynthesisUtteranceLike,
  SpeechSynthesisVoiceLike,
} from './browserTypes';
import {
  getSpeechSynthesisEngine,
  isSpeechSynthesisLike,
  isSpeechSynthesisUtteranceConstructor,
  readEnvironmentProperty,
  TTS_UNSUPPORTED_MESSAGE,
} from './environment';
import type { SpeechSynthesisEngine } from './environment';
import { createAppError } from './errors';
import type {
  SpeechAvailabilityEnvironment,
  TtsPlaybackEvent,
  TtsPlaybackHandle,
  TtsProvider,
} from './types';

const DEFAULT_ID = 'web-speech-tts';
const DEFAULT_LANG = 'zh-CN';
const DEFAULT_RATE = 1;
const DEFAULT_PITCH = 1;
const DEFAULT_VOLUME = 0.9;
const MIN_RATE = 0.1;
const MAX_RATE = 10;
const MIN_PITCH = 0;
const MAX_PITCH = 2;
const MIN_VOLUME = 0;
const MAX_VOLUME = 1;

/** Web Speech 合成错误码 → 中文提示（统一映射为 INTERNAL_ERROR 且可重试） */
const SYNTHESIS_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  'not-allowed': '系统语音播报被拒绝，请检查音频播放权限',
  'synthesis-failed': '系统语音合成失败',
  'synthesis-unavailable': '系统语音合成服务不可用',
  'voice-unavailable': '所选语音不可用',
  'language-unavailable': '所选语言不可用',
  'audio-busy': '音频输出设备正忙，请稍后重试',
  'audio-hardware': '未检测到可用的音频输出设备',
  network: '系统语音合成网络异常',
  canceled: '语音播报已取消',
  interrupted: '语音播报被中断',
};

export interface WebSpeechTtsProviderOptions {
  readonly id?: string;
  /** 注入 SpeechSynthesis（测试或自定义宿主环境） */
  readonly speechSynthesis?: SpeechSynthesisLike;
  /** 注入 SpeechSynthesisUtterance 构造器 */
  readonly SpeechSynthesisUtterance?: SpeechSynthesisUtteranceConstructor;
  /** 环境覆盖；缺省读取 window / globalThis */
  readonly environment?: SpeechAvailabilityEnvironment;
  /** 默认播报语言，默认 zh-CN */
  readonly lang?: string;
  /** 默认语速，默认 1（范围 0.1~10） */
  readonly defaultRate?: number;
  /** 默认音调，默认 1（范围 0~2） */
  readonly defaultPitch?: number;
  /** 默认音量，默认 0.9（范围 0~1） */
  readonly defaultVolume?: number;
}

function clampNumber(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function normalizeLang(lang: string | undefined): string {
  return (lang ?? '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
}

function isVoiceLike(value: unknown): value is SpeechSynthesisVoiceLike {
  if (typeof value !== 'object' || value === null) return false;
  return (
    typeof readEnvironmentProperty(value, 'name') === 'string' &&
    typeof readEnvironmentProperty(value, 'lang') === 'string'
  );
}

/**
 * 选择播报音色：
 * 1. options.voice 精确匹配 name / voiceURI（先区分大小写，再忽略大小写）
 * 2. 优先 zh-CN 音色，其次任意 zh 音色；同类中优先 default、再优先本地音色
 * 3. 无中文音色时使用系统默认音色或首个音色
 */
export function pickSpeechVoice(
  voices: readonly SpeechSynthesisVoiceLike[],
  requested?: string,
): SpeechSynthesisVoiceLike | null {
  const wanted = requested?.trim();
  if (wanted) {
    const exact = voices.find((voice) => voice.name === wanted || voice.voiceURI === wanted);
    if (exact) return exact;
    const lower = wanted.toLowerCase();
    const insensitive = voices.find(
      (voice) =>
        voice.name.toLowerCase() === lower || (voice.voiceURI ?? '').toLowerCase() === lower,
    );
    if (insensitive) return insensitive;
  }
  const zhCn = voices.filter((voice) => normalizeLang(voice.lang) === 'zh-cn');
  const zh = voices.filter((voice) => normalizeLang(voice.lang).startsWith('zh'));
  const pool = zhCn.length > 0 ? zhCn : zh;
  if (pool.length > 0) {
    return (
      pool.find((voice) => voice.default === true) ??
      pool.find((voice) => voice.localService === true) ??
      pool[0] ??
      null
    );
  }
  return voices.find((voice) => voice.default === true) ?? voices[0] ?? null;
}

/** 将 Web Speech 合成错误映射为统一 AppError（INTERNAL_ERROR，可重试） */
export function mapSynthesisError(
  input: SpeechSynthesisErrorEventLike | string | undefined,
): AppError {
  const code = typeof input === 'string' ? input : input?.error;
  const rawMessage = typeof input === 'string' ? undefined : input?.message;
  const normalized = (code ?? '').trim().toLowerCase();
  const mapped = normalized ? SYNTHESIS_ERROR_MESSAGES[normalized] : undefined;
  const detail = rawMessage?.trim();
  const message =
    mapped ??
    (detail && detail.length > 0
      ? detail
      : normalized
        ? `系统语音播报失败（${normalized}）`
        : '系统语音播报失败');
  return createAppError('INTERNAL_ERROR', message, true);
}

function describeThrown(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  if (typeof error === 'object' && error !== null) {
    const message = readEnvironmentProperty(error, 'message');
    if (typeof message === 'string' && message.trim().length > 0) return message.trim();
  }
  return '';
}

function toTtsFailure(error: unknown): AppError {
  const detail = describeThrown(error);
  return createAppError('INTERNAL_ERROR', detail || '系统语音播报失败', true);
}

function safeCall<Args extends unknown[]>(
  fn: ((...args: Args) => void) | undefined,
  ...args: Args
): void {
  if (!fn) return;
  try {
    fn(...args);
  } catch {
    // 外部回调异常不应影响播报状态机
  }
}

function createInertPlaybackHandle(): TtsPlaybackHandle {
  return {
    playing: false,
    isPlaying: false,
    finished: Promise.resolve(),
    stop() {},
    pause() {},
    resume() {},
  };
}

interface PlaybackCallbacks {
  readonly onEvent?: ((event: TtsPlaybackEvent) => void) | undefined;
  readonly onStart?: (() => void) | undefined;
  readonly onEnd?: (() => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
  readonly onSettled: (playback: WebSpeechPlayback) => void;
}

/**
 * 单条播报的状态机：保证 start/boundary/end/error 各事件按约定触发，
 * 且 stop()/cancel()/错误发生后旧事件不会再次影响状态。
 */
class WebSpeechPlayback implements TtsPlaybackHandle {
  readonly finished: Promise<void>;
  private resolveFinished: () => void = () => {};
  private settled = false;
  private started = false;
  private pausedState = false;
  private readonly synth: SpeechSynthesisLike;
  private readonly callbacks: PlaybackCallbacks;

  constructor(
    synth: SpeechSynthesisLike,
    utterance: SpeechSynthesisUtteranceLike,
    callbacks: PlaybackCallbacks,
  ) {
    this.synth = synth;
    this.callbacks = callbacks;
    this.finished = new Promise<void>((resolve) => {
      this.resolveFinished = resolve;
    });
    this.bindUtterance(utterance);
  }

  get playing(): boolean {
    return !this.settled && !this.pausedState;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  private bindUtterance(utterance: SpeechSynthesisUtteranceLike): void {
    utterance.onstart = () => this.handleStart();
    utterance.onboundary = (event) => this.handleBoundary(event);
    utterance.onend = () => this.handleEnd();
    utterance.onerror = (event) => this.handleError(event);
  }

  private handleStart(): void {
    if (this.settled || this.started) return;
    this.started = true;
    safeCall(this.callbacks.onEvent, { type: 'start' });
    safeCall(this.callbacks.onStart);
  }

  private handleBoundary(event: SpeechSynthesisBoundaryEventLike): void {
    if (this.settled) return;
    // 仅处理单词/边界事件，忽略 sentence 等其它粒度
    if (event.name !== 'boundary' && event.name !== 'word') return;
    const rawIndex = event.charIndex;
    const charIndex =
      typeof rawIndex === 'number' && Number.isFinite(rawIndex) && rawIndex >= 0
        ? Math.floor(rawIndex)
        : 0;
    const rawLength = event.charLength;
    if (typeof rawLength === 'number' && Number.isFinite(rawLength) && rawLength >= 0) {
      safeCall(this.callbacks.onEvent, {
        type: 'boundary',
        charIndex,
        charLength: Math.floor(rawLength),
      });
    } else {
      safeCall(this.callbacks.onEvent, { type: 'boundary', charIndex });
    }
  }

  private handleEnd(): void {
    this.finishAsEnd();
  }

  private handleError(event: SpeechSynthesisErrorEventLike): void {
    if (this.settled) return;
    this.settleWithError(mapSynthesisError(event));
  }

  private markSettled(): boolean {
    if (this.settled) return false;
    this.settled = true;
    this.pausedState = false;
    this.callbacks.onSettled(this);
    return true;
  }

  private finishAsEnd(): void {
    if (!this.markSettled()) return;
    safeCall(this.callbacks.onEvent, { type: 'end' });
    safeCall(this.callbacks.onEnd);
    this.resolveFinished();
  }

  private settleWithError(error: AppError): void {
    if (!this.markSettled()) return;
    safeCall(this.callbacks.onEvent, { type: 'error', error });
    safeCall(this.callbacks.onError, error.message);
    this.resolveFinished();
  }

  /** 供 speak() 同步启动失败时复用同一收尾流程 */
  fail(error: AppError): void {
    this.settleWithError(error);
  }

  stop(): void {
    if (!this.markSettled()) return;
    // 先取消底层合成，再通知监听方：
    // 若监听方在 end 回调中发起新播报，不会被本次 cancel 误杀
    try {
      this.synth.cancel();
    } catch {
      // 忽略底层取消失败
    }
    safeCall(this.callbacks.onEvent, { type: 'end' });
    safeCall(this.callbacks.onEnd);
    this.resolveFinished();
  }

  pause(): void {
    if (this.settled || this.pausedState) return;
    const pauseFn = this.synth.pause;
    if (typeof pauseFn !== 'function') return;
    try {
      pauseFn.call(this.synth);
      this.pausedState = true;
    } catch {
      // 忽略暂停失败，保持原状态
    }
  }

  resume(): void {
    if (this.settled || !this.pausedState) return;
    const resumeFn = this.synth.resume;
    if (typeof resumeFn !== 'function') return;
    try {
      resumeFn.call(this.synth);
      this.pausedState = false;
    } catch {
      // 忽略恢复失败，保持暂停状态
    }
  }
}

/**
 * 基于浏览器/Electron 渲染进程 Web Speech API 的 TTS 提供方。
 * 不依赖 Node，可在渲染进程直接使用；测试可注入 speechSynthesis 与 Utterance 构造器。
 */
export class WebSpeechTtsProvider implements TtsProvider {
  readonly id: string;
  private readonly options: WebSpeechTtsProviderOptions;
  private readonly lang: string;
  private readonly defaultRate: number;
  private readonly defaultPitch: number;
  private readonly defaultVolume: number;
  private current: WebSpeechPlayback | null = null;

  constructor(options: WebSpeechTtsProviderOptions = {}) {
    this.options = options;
    this.id = options.id?.trim() || DEFAULT_ID;
    this.lang = options.lang?.trim() || DEFAULT_LANG;
    this.defaultRate = clampNumber(options.defaultRate, DEFAULT_RATE, MIN_RATE, MAX_RATE);
    this.defaultPitch = clampNumber(options.defaultPitch, DEFAULT_PITCH, MIN_PITCH, MAX_PITCH);
    this.defaultVolume = clampNumber(options.defaultVolume, DEFAULT_VOLUME, MIN_VOLUME, MAX_VOLUME);
  }

  isAvailable(): boolean {
    return this.resolveEngine() !== null;
  }

  private resolveEngine(): SpeechSynthesisEngine | null {
    const { speechSynthesis, SpeechSynthesisUtterance, environment } = this.options;
    const bothInjected = speechSynthesis !== undefined && SpeechSynthesisUtterance !== undefined;
    const detected = bothInjected ? null : getSpeechSynthesisEngine(environment);

    let synth: SpeechSynthesisLike | null = null;
    if (speechSynthesis !== undefined) {
      if (isSpeechSynthesisLike(speechSynthesis)) synth = speechSynthesis;
    } else {
      synth = detected?.synth ?? null;
    }

    let Utterance: SpeechSynthesisUtteranceConstructor | null = null;
    if (SpeechSynthesisUtterance !== undefined) {
      if (isSpeechSynthesisUtteranceConstructor(SpeechSynthesisUtterance)) {
        Utterance = SpeechSynthesisUtterance;
      }
    } else {
      Utterance = detected?.Utterance ?? null;
    }

    if (!synth || !Utterance) return null;
    return { synth, Utterance };
  }

  private safeGetVoices(synth: SpeechSynthesisLike): SpeechSynthesisVoiceLike[] {
    if (typeof synth.getVoices !== 'function') return [];
    try {
      const voices = synth.getVoices();
      return Array.isArray(voices) ? voices.filter((voice): voice is SpeechSynthesisVoiceLike => isVoiceLike(voice)) : [];
    } catch {
      return [];
    }
  }

  async speak(
    text: string,
    options: SynthesizeOptions = {},
    onEvent?: (event: TtsPlaybackEvent) => void,
  ): Promise<TtsPlaybackHandle> {
    const engine = this.resolveEngine();
    if (!engine) {
      throw createAppError('INTERNAL_ERROR', TTS_UNSUPPORTED_MESSAGE, true);
    }
    if (typeof text !== 'string' || text.trim().length === 0) {
      return createInertPlaybackHandle();
    }

    // 同设备互斥：先停止上一条播报
    this.cancel();

    const utterance = new engine.Utterance(text);
    utterance.text = text;
    utterance.lang = this.lang;
    utterance.rate = clampNumber(options.rate, this.defaultRate, MIN_RATE, MAX_RATE);
    utterance.pitch = clampNumber(options.pitch, this.defaultPitch, MIN_PITCH, MAX_PITCH);
    utterance.volume = clampNumber(options.volume, this.defaultVolume, MIN_VOLUME, MAX_VOLUME);
    utterance.voice = pickSpeechVoice(this.safeGetVoices(engine.synth), options.voice);

    const playback = new WebSpeechPlayback(engine.synth, utterance, {
      onEvent,
      onStart: options.onStart,
      onEnd: options.onEnd,
      onError: options.onError,
      onSettled: (settled) => {
        if (this.current === settled) this.current = null;
      },
    });
    this.current = playback;

    try {
      engine.synth.speak(utterance);
    } catch (error) {
      const appError = toTtsFailure(error);
      playback.fail(appError);
      throw appError;
    }
    return playback;
  }

  cancel(): void {
    const current = this.current;
    if (!current) return;
    // 先置空，避免 end 回调中重新 speak 产生的新句柄被误清理
    this.current = null;
    current.stop();
  }
}

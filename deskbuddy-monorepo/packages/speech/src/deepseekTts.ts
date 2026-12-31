import type { AppError, DeepSeekTtsVoiceId, SynthesizeOptions } from '@deskbuddy/types';
import { normalizeDeepSeekTtsVoice } from './deepseek';
import { createAppError, mapSpeechError } from './errors';
import type {
  TtsPlaybackEvent,
  TtsPlaybackHandle,
  TtsProvider,
} from './types';

const DEFAULT_ID = 'deepseek-tts';
const DEFAULT_VOLUME = 0.9;
const MIN_VOLUME = 0;
const MAX_VOLUME = 1;

export const DEEPSEEK_TTS_UNAVAILABLE_MESSAGE = 'DeepSeek 语音合成不可用，请检查 API Key 与语音设置';
export const DEEPSEEK_TTS_PLAYBACK_ERROR_MESSAGE = '语音播放失败，请检查音频输出设备或系统音量';

/** 待合成的文本与解析后的配置（由提供方按当前设置读取后传入） */
export interface DeepSeekSynthesizeInput {
  text: string;
  voiceId: DeepSeekTtsVoiceId;
  filterMarkdown: boolean;
}

export interface DeepSeekSynthesizeOutput {
  audio: Uint8Array;
  mimeType?: string;
}

/** HTMLAudioElement 的最小结构化接口（便于测试注入） */
export interface DeepSeekTtsAudioElement {
  volume: number;
  src?: string;
  /** 当前播放位置（秒），可选；用于按播放进度推进气泡逐字显示 */
  currentTime?: number;
  /** 音频总时长（秒），可选；用于按播放进度推进气泡逐字显示 */
  duration?: number;
  onended: ((event: Event) => void) | null;
  onerror: ((event: Event | string) => void) | null;
  play(): Promise<void> | void;
  pause(): void;
  /** 可选：订阅播放进度事件（timeupdate），缺失时退化为按估算时长推进 */
  addEventListener?: (type: string, listener: (event: Event) => void) => void;
  /** 可选：取消订阅播放进度事件 */
  removeEventListener?: (type: string, listener: (event: Event) => void) => void;
}

export interface DeepSeekTtsAudioBinding {
  audio: DeepSeekTtsAudioElement;
  /** 释放 Blob URL 等资源 */
  revoke(): void;
}

export type DeepSeekTtsAudioFactory = (blob: Blob) => DeepSeekTtsAudioBinding;

export interface DeepSeekTtsProviderOptions {
  readonly id?: string;
  /** 合成传输实现：渲染层经 IPC 由主进程调用 DeepSeek，测试可直接注入 */
  readonly synthesize: (input: DeepSeekSynthesizeInput) => Promise<DeepSeekSynthesizeOutput>;
  /** 读取当前 DeepSeek 音色，默认 stella */
  readonly resolveVoiceId?: () => DeepSeekTtsVoiceId | undefined;
  /** 读取当前是否过滤 Markdown，默认 true */
  readonly resolveFilterMarkdown?: () => boolean | undefined;
  /** 环境可用性（例如已配置 API Key 且 IPC 可用），默认 true */
  readonly isAvailable?: () => boolean;
  /** 音频工厂，默认使用 URL.createObjectURL + HTMLAudioElement */
  readonly createAudio?: DeepSeekTtsAudioFactory;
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

function clampVolume(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_VOLUME;
  return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, value));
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

function playbackError(detail?: string): AppError {
  const text = detail?.trim();
  return createAppError(
    'INTERNAL_ERROR',
    text ? `${DEEPSEEK_TTS_PLAYBACK_ERROR_MESSAGE}：${text}` : DEEPSEEK_TTS_PLAYBACK_ERROR_MESSAGE,
    true,
  );
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim().length > 0) return message.trim();
  }
  return '';
}

function createDefaultAudioBinding(blob: Blob): DeepSeekTtsAudioBinding {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw createAppError('INTERNAL_ERROR', '当前环境不支持音频对象 URL', false);
  }
  if (typeof Audio === 'undefined') {
    throw createAppError('INTERNAL_ERROR', '当前环境不支持音频播放', false);
  }
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  return {
    audio,
    revoke: () => {
      URL.revokeObjectURL(url);
    },
  };
}

interface PlaybackCallbacks {
  readonly onEvent?: ((event: TtsPlaybackEvent) => void) | undefined;
  readonly onStart?: (() => void) | undefined;
  readonly onEnd?: (() => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
  /** 播放进度 0~1（由 timeupdate 的 currentTime/duration 换算） */
  readonly onProgress?: ((ratio: number) => void) | undefined;
  readonly onSettled: (playback: DeepSeekTtsPlayback) => void;
}

/**
 * 单条 DeepSeek 播报句柄的状态机：封装 HTMLAudioElement 的 play/ended/error/pause。
 * 保证 start/end/error 事件按约定触发，stop/pause/resume 语义与 WebSpeechPlayback 对齐。
 */
export class DeepSeekTtsPlayback implements TtsPlaybackHandle {
  readonly finished: Promise<void>;
  private resolveFinished: () => void = () => {};
  private settled = false;
  private started = false;
  private pausedState = false;
  private readonly binding: DeepSeekTtsAudioBinding;
  private readonly callbacks: PlaybackCallbacks;
  private readonly handleTimeUpdate = (): void => {
    if (this.settled || !this.started) return;
    const { currentTime, duration } = this.binding.audio;
    if (typeof currentTime !== 'number' || typeof duration !== 'number') return;
    if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return;
    const ratio = Math.min(1, Math.max(0, currentTime / duration));
    safeCall(this.callbacks.onProgress, ratio);
  };

  constructor(binding: DeepSeekTtsAudioBinding, callbacks: PlaybackCallbacks) {
    this.binding = binding;
    this.callbacks = callbacks;
    this.finished = new Promise<void>((resolve) => {
      this.resolveFinished = resolve;
    });
    binding.audio.onended = () => this.finishAsEnd();
    binding.audio.onerror = () => this.settleWithError(playbackError());
    if (typeof binding.audio.addEventListener === 'function') {
      try {
        binding.audio.addEventListener('timeupdate', this.handleTimeUpdate);
      } catch {
        // 忽略进度订阅失败，退化为按估算时长推进
      }
    }
  }

  get playing(): boolean {
    return !this.settled && !this.pausedState;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  private markSettled(): boolean {
    if (this.settled) return false;
    this.settled = true;
    this.pausedState = false;
    this.binding.audio.onended = null;
    this.binding.audio.onerror = null;
    if (typeof this.binding.audio.removeEventListener === 'function') {
      try {
        this.binding.audio.removeEventListener('timeupdate', this.handleTimeUpdate);
      } catch {
        // 忽略进度取消订阅失败
      }
    }
    try {
      this.binding.audio.pause();
    } catch {
      // 忽略暂停失败
    }
    try {
      this.binding.revoke();
    } catch {
      // 忽略资源释放失败
    }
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

  /** 播放启动阶段（play() 同步抛错或 Promise 拒绝）失败 */
  fail(error: AppError): void {
    this.settleWithError(error);
  }

  /** 音频开始播放（play() resolve 或同步启动成功）时调用 */
  start(): void {
    if (this.settled || this.started) return;
    this.started = true;
    safeCall(this.callbacks.onEvent, { type: 'start' });
    safeCall(this.callbacks.onStart);
  }

  stop(): void {
    if (!this.markSettled()) return;
    safeCall(this.callbacks.onEvent, { type: 'end' });
    safeCall(this.callbacks.onEnd);
    this.resolveFinished();
  }

  pause(): void {
    if (this.settled || this.pausedState) return;
    try {
      this.binding.audio.pause();
      this.pausedState = true;
    } catch {
      // 忽略暂停失败，保持原状态
    }
  }

  resume(): void {
    if (this.settled || !this.pausedState) return;
    try {
      const played = this.binding.audio.play();
      this.pausedState = false;
      if (played && typeof played.then === 'function') {
        void Promise.resolve(played).catch((error: unknown) => {
          this.settleWithError(playbackError(errorDetail(error)));
        });
      }
    } catch (error) {
      this.settleWithError(playbackError(errorDetail(error)));
    }
  }
}

/**
 * 基于 DeepSeek TTS 的语音合成提供方：
 * - 文本经注入的 synthesize（渲染层通过主进程 IPC 调用 DeepSeek）整段合成 WAV；
 * - 返回的音频以 Blob URL + HTMLAudioElement 播放；
 * - 支持音量（客户端），不支持语速/音调（DeepSeek 无对应参数）。
 */
export class DeepSeekTtsProvider implements TtsProvider {
  readonly id: string;
  private readonly synthesize: (input: DeepSeekSynthesizeInput) => Promise<DeepSeekSynthesizeOutput>;
  private readonly resolveVoiceId: () => DeepSeekTtsVoiceId | undefined;
  private readonly resolveFilterMarkdown: () => boolean | undefined;
  private readonly isAvailableFn: (() => boolean) | undefined;
  private readonly createAudio: DeepSeekTtsAudioFactory;
  private current: DeepSeekTtsPlayback | null = null;
  /** 每次 speak/cancel 递增；用于丢弃等待合成期间的过期结果 */
  private token = 0;

  constructor(options: DeepSeekTtsProviderOptions) {
    this.id = options.id?.trim() || DEFAULT_ID;
    this.synthesize = options.synthesize;
    this.resolveVoiceId = options.resolveVoiceId ?? (() => undefined);
    this.resolveFilterMarkdown = options.resolveFilterMarkdown ?? (() => undefined);
    this.isAvailableFn = options.isAvailable;
    this.createAudio = options.createAudio ?? createDefaultAudioBinding;
  }

  isAvailable(): boolean {
    if (!this.isAvailableFn) return true;
    try {
      return this.isAvailableFn() === true;
    } catch {
      return false;
    }
  }

  private readVoiceId(): DeepSeekTtsVoiceId {
    try {
      return normalizeDeepSeekTtsVoice(this.resolveVoiceId());
    } catch {
      return 'stella';
    }
  }

  private readFilterMarkdown(): boolean {
    try {
      return this.resolveFilterMarkdown() !== false;
    } catch {
      return true;
    }
  }

  async speak(
    text: string,
    options: SynthesizeOptions = {},
    onEvent?: (event: TtsPlaybackEvent) => void,
  ): Promise<TtsPlaybackHandle> {
    if (typeof text !== 'string' || text.trim().length === 0) {
      return createInertPlaybackHandle();
    }
    if (!this.isAvailable()) {
      throw createAppError('INTERNAL_ERROR', DEEPSEEK_TTS_UNAVAILABLE_MESSAGE, true);
    }

    // 同设备互斥：先停止上一条播报，并使等待中的旧合成失效
    this.cancel();
    const token = ++this.token;

    let output: DeepSeekSynthesizeOutput;
    try {
      output = await this.synthesize({
        text: text.trim(),
        voiceId: this.readVoiceId(),
        filterMarkdown: this.readFilterMarkdown(),
      });
    } catch (error) {
      throw mapSpeechError(error);
    }
    // 等待合成期间被停止/抢占：直接返回已结束句柄，不产生幽灵播报
    if (token !== this.token) return createInertPlaybackHandle();

    if (!output || !(output.audio instanceof Uint8Array) || output.audio.byteLength === 0) {
      throw createAppError('INTERNAL_ERROR', 'DeepSeek 语音合成未返回音频', true);
    }
    const mimeType =
      typeof output.mimeType === 'string' && output.mimeType.trim().length > 0
        ? output.mimeType.trim()
        : 'audio/wav';
    let binding: DeepSeekTtsAudioBinding;
    try {
      const blob = new Blob([output.audio as BlobPart], { type: mimeType });
      binding = this.createAudio(blob);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error) {
        throw mapSpeechError(error);
      }
      throw playbackError(errorDetail(error));
    }
    if (token !== this.token) {
      try {
        binding.revoke();
      } catch {
        // 忽略
      }
      return createInertPlaybackHandle();
    }

    const charCount = text.trim().length;
    // 合成使用 trim 后的文本，但 boundary 的 charIndex 需与原 text 下标对齐
    const leadingOffset = text.length - text.trimStart().length;
    const playback = new DeepSeekTtsPlayback(binding, {
      onEvent,
      onStart: options.onStart,
      onEnd: options.onEnd,
      onError: options.onError,
      onProgress: (ratio) => {
        if (charCount <= 0 || !onEvent) return;
        const charIndex =
          leadingOffset + Math.min(charCount - 1, Math.max(0, Math.floor(ratio * charCount)));
        safeCall(onEvent, { type: 'boundary', charIndex, charLength: 1 });
      },
      onSettled: (settled) => {
        if (this.current === settled) this.current = null;
      },
    });
    this.current = playback;
    binding.audio.volume = clampVolume(options.volume);

    try {
      const played = binding.audio.play();
      if (played && typeof played.then === 'function') {
        void Promise.resolve(played).then(
          () => playback.start(),
          (error: unknown) => playback.fail(playbackError(errorDetail(error))),
        );
      } else {
        playback.start();
      }
    } catch (error) {
      const appError = playbackError(errorDetail(error));
      playback.fail(appError);
      throw appError;
    }
    return playback;
  }

  cancel(): void {
    this.token += 1;
    const current = this.current;
    if (!current) return;
    this.current = null;
    current.stop();
  }
}

import { DEFAULT_SPEECH } from '@deskbuddy/core';
import {
  BrowserSpeechRecognitionAsrProvider,
  DeepSeekAsrProvider,
  DeepSeekTtsProvider,
  MockAsrProvider,
  WebSpeechTtsProvider,
  createAppError,
  getSpeechAvailability,
  mapSpeechError,
} from '@deskbuddy/speech';
import type {
  AsrProvider,
  AsrStartOptions,
  DeepSeekSynthesizeInput,
  DeepSeekSynthesizeOutput,
  DeepSeekTranscribeInput,
  DeepSeekTranscribeOutput,
  SpeechControllerSettings,
  SpeechRecognitionConstructor,
  SpeechRecognitionErrorEventLike,
  SpeechRecognitionLike,
  SpeechTranscriptResult,
  SpeechAvailability as ProviderAvailability,
  TtsPlaybackEvent,
  TtsPlaybackHandle,
  TtsProvider,
} from '@deskbuddy/speech';
import type { SpeechAvailability as UiSpeechAvailability } from '@deskbuddy/react';
import type { AppError, SpeechSettings, SynthesizeOptions } from '@deskbuddy/types';
import { PcmWavRecorder, hasAudioCaptureSupport } from './audioRecorder';

export { hasAudioCaptureSupport };

/** 将语音设置裁剪为 SpeechController 关心的字段，供 getSettings 回调每次读取 */
export function speechSettingsFrom(settings: SpeechSettings | undefined | null): SpeechControllerSettings {
  const source = settings ?? DEFAULT_SPEECH;
  return {
    asrEnabled: source.asrEnabled,
    ttsEnabled: source.ttsEnabled,
    rate: source.rate,
    pitch: source.pitch,
    volume: source.volume,
    voice: source.voice,
  };
}

/** 渲染进程是否具备主进程云端语音桥（preload 暴露的 speech API） */
export function supportsSpeechBridge(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const speech = window.deskBuddy?.speech;
    return typeof speech?.synthesize === 'function' && typeof speech?.transcribe === 'function';
  } catch {
    return false;
  }
}

/** 读取浏览器环境语音能力（Web Speech 与 DeepSeek 云端所需环境）；探测异常时按不可用处理 */
export function readSpeechAvailability(): {
  provider: { tts: ProviderAvailability; asr: ProviderAvailability };
  ui: UiSpeechAvailability;
} {
  try {
    const provider = getSpeechAvailability();
    const deepseek = {
      asr: hasAudioCaptureSupport() && supportsSpeechBridge(),
      tts: supportsSpeechBridge(),
    };
    return {
      provider,
      ui: {
        asr: provider.asr.available === true,
        tts: provider.tts.available === true,
        deepseek,
      },
    };
  } catch {
    return {
      provider: {
        tts: { available: false, reason: '语音合成不可用' },
        asr: { available: false, reason: '语音识别不可用' },
      },
      ui: { asr: false, tts: false, deepseek: { asr: false, tts: false } },
    };
  }
}

function requireSpeechApi(): NonNullable<NonNullable<Window['deskBuddy']>['speech']> {
  if (!supportsSpeechBridge()) {
    throw createAppError('INTERNAL_ERROR', '当前环境不支持 DeepSeek 云端语音', false);
  }
  const api = window.deskBuddy?.speech;
  if (!api) {
    throw createAppError('INTERNAL_ERROR', '当前环境不支持 DeepSeek 云端语音', false);
  }
  return api;
}

/** 经主进程调用 DeepSeek TTS；主进程返回的错误保留原始错误码 */
export async function requestDeepSeekSynthesis(
  input: DeepSeekSynthesizeInput,
): Promise<DeepSeekSynthesizeOutput> {
  const api = requireSpeechApi();
  let result: Awaited<ReturnType<typeof api.synthesize>>;
  try {
    result = await api.synthesize({
      text: input.text,
      voiceId: input.voiceId,
      filterMarkdown: input.filterMarkdown,
    });
  } catch (error) {
    throw createAppError('INTERNAL_ERROR', `调用 DeepSeek 语音合成失败：${errorMessage(error)}`, true);
  }
  if (!result?.ok) {
    throw result?.error ?? createAppError('INTERNAL_ERROR', 'DeepSeek 语音合成失败', true);
  }
  const rawAudio = result.data?.audio;
  const audio = rawAudio instanceof Uint8Array ? rawAudio : new Uint8Array(rawAudio ?? []);
  return { audio, mimeType: result.data?.mimeType || 'audio/wav' };
}

/** 经主进程调用 DeepSeek ASR；主进程返回的错误保留原始错误码 */
export async function requestDeepSeekTranscription(
  input: DeepSeekTranscribeInput,
): Promise<DeepSeekTranscribeOutput> {
  const api = requireSpeechApi();
  let result: Awaited<ReturnType<typeof api.transcribe>>;
  try {
    result = await api.transcribe({
      audio: input.audio,
      mimeType: input.mimeType,
      fileName: input.fileName,
    });
  } catch (error) {
    throw createAppError('INTERNAL_ERROR', `调用 DeepSeek 语音识别失败：${errorMessage(error)}`, true);
  }
  if (!result?.ok) {
    throw result?.error ?? createAppError('INTERNAL_ERROR', 'DeepSeek 语音识别失败', true);
  }
  const output: DeepSeekTranscribeOutput = { text: result.data?.text ?? '' };
  if (typeof result.data?.durationMs === 'number') output.durationMs = result.data.durationMs;
  if (typeof result.data?.requestId === 'string') output.requestId = result.data.requestId;
  return output;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  return '未知错误';
}

/** 解析渲染环境中的 Web Speech 识别构造器（标准名优先，其次 webkit 前缀） */
function resolveBrowserRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  try {
    const source = window as unknown as {
      SpeechRecognition?: unknown;
      webkitSpeechRecognition?: unknown;
    };
    for (const candidate of [source.SpeechRecognition, source.webkitSpeechRecognition]) {
      if (typeof candidate === 'function') {
        return candidate as SpeechRecognitionConstructor;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export interface ObservedAsrCallbacks {
  /** 识别会话进行中（异步）发生的错误，例如权限被拒、未检测到麦克风 */
  onRuntimeError?: (error: AppError) => void;
  /** 识别会话在未被主动取消/停止时自然结束（例如静音自动收尾） */
  onRecognitionEnd?: () => void;
}

/**
 * 可观测的浏览器 ASR 提供方：
 * BrowserSpeechRecognitionAsrProvider 只在 start/stop 的 Promise 上暴露错误，
 * 麦克风权限被拒等异步 onerror 事件会被暂存到 stop() 才抛出。
 * 本包装层通过 recognitionFactory 拦截 onerror/onend，让对话窗能在错误发生时即时 toast，
 * 并在浏览器自然结束识别时自动停止会话取回最终转写；环境不可用时保持与原生检测一致。
 */
export class ObservedAsrProvider implements AsrProvider {
  readonly id: string;
  private readonly inner: BrowserSpeechRecognitionAsrProvider;
  private readonly callbacks: ObservedAsrCallbacks;
  private observing = false;

  constructor(callbacks: ObservedAsrCallbacks = {}) {
    this.callbacks = callbacks;
    const ctor = resolveBrowserRecognitionConstructor();
    this.inner = new BrowserSpeechRecognitionAsrProvider(
      ctor ? { recognitionFactory: () => this.createRecognition(ctor) } : {},
    );
    this.id = this.inner.id;
  }

  isAvailable(): boolean {
    return this.inner.isAvailable();
  }

  onPartial(listener: (text: string) => void): () => void {
    return this.inner.onPartial(listener);
  }

  private createRecognition(ctor: SpeechRecognitionConstructor): SpeechRecognitionLike {
    const recognition = new ctor();
    let providerOnError: SpeechRecognitionLike['onerror'] = null;
    let providerOnEnd: SpeechRecognitionLike['onend'] = null;

    const wrappedError: NonNullable<SpeechRecognitionLike['onerror']> = (
      event: SpeechRecognitionErrorEventLike,
    ) => {
      const shouldNotify = this.observing;
      if (shouldNotify) this.observing = false;
      const handler = providerOnError;
      if (typeof handler === 'function') {
        try {
          handler(event);
        } catch {
          // 忽略提供方处理器异常
        }
      }
      if (shouldNotify) {
        const error = mapSpeechError(event);
        queueMicrotask(() => {
          this.callbacks.onRuntimeError?.(error);
        });
      }
    };

    const wrappedEnd: NonNullable<SpeechRecognitionLike['onend']> = (event) => {
      const shouldNotify = this.observing;
      if (shouldNotify) this.observing = false;
      const handler = providerOnEnd;
      if (typeof handler === 'function') {
        try {
          handler(event);
        } catch {
          // 忽略提供方处理器异常
        }
      }
      if (shouldNotify) {
        queueMicrotask(() => {
          this.callbacks.onRecognitionEnd?.();
        });
      }
    };

    // 通过 Proxy 转写 onerror/onend：必须把包装后的处理器真正赋给原生实例，
    // 否则原生事件分发不会触达（直接覆盖实例属性会绕过底层的 IDL setter）。
    return new Proxy(recognition, {
      get: (target, property) => {
        if (property === 'onerror') return providerOnError ? wrappedError : null;
        if (property === 'onend') return providerOnEnd ? wrappedEnd : null;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set: (target, property, value: unknown) => {
        if (property === 'onerror') {
          providerOnError =
            typeof value === 'function'
              ? (value as NonNullable<SpeechRecognitionLike['onerror']>)
              : null;
          recognition.onerror = providerOnError ? wrappedError : null;
          return true;
        }
        if (property === 'onend') {
          providerOnEnd =
            typeof value === 'function'
              ? (value as NonNullable<SpeechRecognitionLike['onend']>)
              : null;
          recognition.onend = providerOnEnd ? wrappedEnd : null;
          return true;
        }
        return Reflect.set(target, property, value, target);
      },
    });
  }

  async start(options?: AsrStartOptions): Promise<void> {
    this.observing = true;
    try {
      await this.inner.start(options);
    } catch (error) {
      this.observing = false;
      throw error;
    }
  }

  async stop(): Promise<SpeechTranscriptResult | null> {
    this.observing = false;
    return this.inner.stop();
  }

  async cancel(): Promise<void> {
    this.observing = false;
    await this.inner.cancel();
  }
}

export interface SettingsAwareTtsProviderOptions {
  /** 每次操作时读取最新语音设置，支持设置页运行时切换提供方 */
  readonly getSettings: () => SpeechSettings | null | undefined;
  /** DeepSeek TTS 环境可用性（缺省判断 preload 语音桥是否存在） */
  readonly isDeepSeekAvailable?: () => boolean;
  readonly isWebAvailable?: () => boolean;
}

/**
 * 按 speech.ttsProvider 路由的 TTS 提供方：
 * - web-speech：浏览器 Web Speech API；
 * - deepseek：经主进程 IPC 调用 DeepSeek TTS 并以 HTMLAudioElement 播放。
 */
export class SettingsAwareTtsProvider implements TtsProvider {
  readonly id = 'settings-aware-tts';
  private readonly web: WebSpeechTtsProvider;
  private readonly deepseek: DeepSeekTtsProvider;
  private readonly getSettings: () => SpeechSettings | null | undefined;
  private readonly isWebAvailableFn: (() => boolean) | undefined;

  constructor(options: SettingsAwareTtsProviderOptions) {
    this.getSettings = options.getSettings;
    this.isWebAvailableFn = options.isWebAvailable;
    this.web = new WebSpeechTtsProvider();
    this.deepseek = new DeepSeekTtsProvider({
      synthesize: requestDeepSeekSynthesis,
      resolveVoiceId: () => this.currentSettings()?.ttsVoiceId,
      resolveFilterMarkdown: () => this.currentSettings()?.ttsFilterMarkdown,
      isAvailable: options.isDeepSeekAvailable ?? supportsSpeechBridge,
    });
  }

  private currentSettings(): SpeechSettings | null | undefined {
    try {
      return this.getSettings();
    } catch {
      return null;
    }
  }

  private selected(): TtsProvider {
    return this.currentSettings()?.ttsProvider === 'deepseek' ? this.deepseek : this.web;
  }

  isAvailable(): boolean {
    const provider = this.selected();
    if (provider === this.web && this.isWebAvailableFn) {
      try {
        return this.isWebAvailableFn() === true && this.web.isAvailable();
      } catch {
        return false;
      }
    }
    return provider.isAvailable();
  }

  async speak(
    text: string,
    options?: SynthesizeOptions,
    onEvent?: (event: TtsPlaybackEvent) => void,
  ): Promise<TtsPlaybackHandle> {
    const provider = this.selected();
    return provider.speak(text, options, onEvent);
  }

  cancel(): void {
    try {
      this.web.cancel();
    } catch {
      // 忽略
    }
    try {
      this.deepseek.cancel();
    } catch {
      // 忽略
    }
  }
}

export interface SettingsAwareAsrProviderOptions {
  readonly getSettings: () => SpeechSettings | null | undefined;
  /** API Key 是否已配置（DeepSeek ASR 可用性依赖） */
  readonly isApiKeyConfigured?: () => boolean;
  /** Web Speech 运行时回调 */
  readonly callbacks?: ObservedAsrCallbacks;
  /** 覆盖录音器（测试注入） */
  readonly recorder?: PcmWavRecorder;
}

/**
 * 按 speech.asrProvider 路由的 ASR 提供方：
 * - web-speech：浏览器 Web Speech Recognition（带运行时错误观测）；
 * - deepseek：Web Audio 录音 → 主进程上传 DeepSeek ASR；
 * - mock：确定性模拟输入（调试用）。
 * 监听会话期间切换设置不会打断当前会话，stop/cancel 始终作用于发起该会话的提供方。
 */
export class SettingsAwareAsrProvider implements AsrProvider {
  readonly id = 'settings-aware-asr';
  private readonly web: ObservedAsrProvider;
  private readonly deepseek: DeepSeekAsrProvider;
  private readonly mock: MockAsrProvider;
  private readonly getSettings: () => SpeechSettings | null | undefined;
  private active: AsrProvider | null = null;

  constructor(options: SettingsAwareAsrProviderOptions) {
    this.getSettings = options.getSettings;
    this.web = new ObservedAsrProvider(options.callbacks);
    this.mock = new MockAsrProvider();
    const isKeyConfigured = options.isApiKeyConfigured ?? (() => false);
    this.deepseek = new DeepSeekAsrProvider({
      recorder: options.recorder ?? new PcmWavRecorder(),
      transcribe: requestDeepSeekTranscription,
      isAvailable: () =>
        hasAudioCaptureSupport() && supportsSpeechBridge() && isKeyConfigured() === true,
    });
  }

  private currentProvider(): SpeechSettings['asrProvider'] {
    try {
      return this.getSettings()?.asrProvider ?? 'web-speech';
    } catch {
      return 'web-speech';
    }
  }

  private selected(): AsrProvider {
    const provider = this.currentProvider();
    if (provider === 'deepseek') return this.deepseek;
    if (provider === 'mock') return this.mock;
    return this.web;
  }

  isAvailable(): boolean {
    return this.selected().isAvailable();
  }

  onPartial(listener: (text: string) => void): () => void {
    const unsubscribers: (() => void)[] = [];
    const providers: AsrProvider[] = [this.web, this.mock, this.deepseek];
    for (const provider of providers) {
      if (typeof provider.onPartial !== 'function') continue;
      try {
        const unsubscribe = provider.onPartial(listener);
        if (typeof unsubscribe === 'function') unsubscribers.push(unsubscribe);
      } catch {
        // 单个提供方订阅失败不影响其他提供方
      }
    }
    return () => {
      for (const unsubscribe of unsubscribers) {
        try {
          unsubscribe();
        } catch {
          // 忽略
        }
      }
    };
  }

  async start(options?: AsrStartOptions): Promise<void> {
    const target = this.selected();
    if (this.active && this.active !== target) {
      try {
        await this.active.cancel();
      } catch {
        // 忽略旧会话清理异常
      }
    }
    this.active = target;
    await target.start(options);
  }

  async stop(): Promise<SpeechTranscriptResult | null> {
    const target = this.active ?? this.selected();
    try {
      return await target.stop();
    } finally {
      if (this.active === target) this.active = null;
    }
  }

  async cancel(): Promise<void> {
    const target = this.active ?? this.selected();
    this.active = null;
    await target.cancel();
  }
}

/** 将语音识别最终结果追加到输入框已有文本后面 */
export function appendTranscript(existing: string, transcript: string): string {
  const base = typeof existing === 'string' ? existing.replace(/\s+$/, '') : '';
  const addition = typeof transcript === 'string' ? transcript.trim() : '';
  if (addition.length === 0) return existing;
  if (base.length === 0) return addition;
  const needsSpace = /[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(addition);
  return `${base}${needsSpace ? ' ' : ''}${addition}`;
}

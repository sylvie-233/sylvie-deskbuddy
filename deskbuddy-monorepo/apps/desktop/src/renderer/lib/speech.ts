import { DEFAULT_SPEECH } from '@deskbuddy/core';
import {
  BrowserSpeechRecognitionAsrProvider,
  getSpeechAvailability,
  mapSpeechError,
} from '@deskbuddy/speech';
import type {
  AsrProvider,
  AsrStartOptions,
  SpeechControllerSettings,
  SpeechRecognitionConstructor,
  SpeechRecognitionErrorEventLike,
  SpeechRecognitionLike,
  SpeechTranscriptResult,
  SpeechAvailability as ProviderAvailability,
} from '@deskbuddy/speech';
import type { SpeechAvailability as UiSpeechAvailability } from '@deskbuddy/react';
import type { AppError, SpeechSettings } from '@deskbuddy/types';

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

/** 读取浏览器环境语音能力；环境探测异常时按不可用处理 */
export function readSpeechAvailability(): {
  provider: { tts: ProviderAvailability; asr: ProviderAvailability };
  ui: UiSpeechAvailability;
} {
  try {
    const provider = getSpeechAvailability();
    return {
      provider,
      ui: {
        asr: provider.asr.available === true,
        tts: provider.tts.available === true,
      },
    };
  } catch {
    return {
      provider: {
        tts: { available: false, reason: '语音合成不可用' },
        asr: { available: false, reason: '语音识别不可用' },
      },
      ui: { asr: false, tts: false },
    };
  }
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

/** 将语音识别最终结果追加到输入框已有文本后面 */
export function appendTranscript(existing: string, transcript: string): string {
  const base = typeof existing === 'string' ? existing.replace(/\s+$/, '') : '';
  const addition = typeof transcript === 'string' ? transcript.trim() : '';
  if (addition.length === 0) return existing;
  if (base.length === 0) return addition;
  const needsSpace = /[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(addition);
  return `${base}${needsSpace ? ' ' : ''}${addition}`;
}

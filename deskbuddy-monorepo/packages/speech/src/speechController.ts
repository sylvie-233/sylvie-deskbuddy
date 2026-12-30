import type { AppError, SynthesizeOptions } from '@deskbuddy/types';
import { TTS_UNSUPPORTED_MESSAGE } from './environment';
import { createAppError, mapSpeechError } from './errors';
import type {
  AsrProvider,
  AsrStartOptions,
  SpeechControllerOptions,
  SpeechControllerSettings,
  SpeechSpeakOptions,
  SpeechTranscriptResult,
  TtsPlaybackEvent,
  TtsPlaybackHandle,
  TtsProvider,
} from './types';

function safeCall<Args extends unknown[]>(
  fn: ((...args: Args) => void) | undefined,
  ...args: Args
): void {
  if (!fn) return;
  try {
    fn(...args);
  } catch {
    // 外部回调异常不影响控制器状态机
  }
}

/**
 * 渲染进程可用的语音编排器：
 * - 统一读取 SpeechSettings 开关与语速/音调/音量/音色；
 * - 同一设备互斥：新播报先停止上一条，开始监听前停止当前播报；
 * - 将 provider 事件/错误收敛为 speaking 状态与 AppError 回调。
 */
export class SpeechController {
  private asr: AsrProvider | undefined;
  private tts: TtsProvider | undefined;
  private readonly getSettings: () => SpeechControllerSettings;
  private readonly onStateChange: ((speaking: boolean) => void) | undefined;
  private readonly onError: ((error: AppError) => void) | undefined;
  private readonly onPartialTranscript: ((text: string) => void) | undefined;

  private unsubscribePartial: (() => void) | null = null;
  private currentHandle: TtsPlaybackHandle | null = null;
  /** 每次播报/停止递增；用于丢弃被抢占或已停止播报的迟到事件 */
  private generation = 0;
  private speakingState = false;
  private listeningState = false;
  private disposedState = false;

  constructor(options: SpeechControllerOptions) {
    this.asr = options.asr;
    this.tts = options.tts;
    this.getSettings = options.getSettings;
    this.onStateChange = options.onStateChange;
    this.onError = options.onError;
    this.onPartialTranscript = options.onPartialTranscript;
  }

  /** 当前是否处于播报状态 */
  get speaking(): boolean {
    return this.speakingState;
  }

  /** 当前是否处于监听/识别状态 */
  get listening(): boolean {
    return this.listeningState;
  }

  /** 是否已释放 */
  get disposed(): boolean {
    return this.disposedState;
  }

  isAsrAvailable(): boolean {
    return !this.disposedState && this.asr !== undefined && this.asr.isAvailable();
  }

  isTtsAvailable(): boolean {
    return !this.disposedState && this.tts !== undefined && this.tts.isAvailable();
  }

  private setSpeaking(next: boolean): void {
    if (this.speakingState === next) return;
    this.speakingState = next;
    safeCall(this.onStateChange, next);
  }

  /**
   * 中止当前播报：递增 generation 使旧事件失效并停止句柄。
   * 不直接改变 speakingState，由调用方决定是否置 false（新播报抢占时避免 true→false→true 抖动）。
   * @param cancelProvider 是否同时调用提供方级 cancel()（空闲时可跳过，避免无意义调用）
   */
  private interruptPlayback(cancelProvider = true): number {
    const handle = this.currentHandle;
    this.currentHandle = null;
    const generation = ++this.generation;
    if (handle) {
      try {
        handle.stop();
      } catch {
        // 忽略句柄停止异常
      }
    }
    if (cancelProvider && this.tts) {
      try {
        this.tts.cancel();
      } catch {
        // 忽略提供方取消失败
      }
    }
    return generation;
  }

  private ensurePartialSubscription(asr: AsrProvider): void {
    if (this.unsubscribePartial || typeof asr.onPartial !== 'function') return;
    try {
      const unsubscribe = asr.onPartial((text: string) => {
        if (this.disposedState || !this.listeningState) return;
        safeCall(this.onPartialTranscript, text);
      });
      this.unsubscribePartial = typeof unsubscribe === 'function' ? unsubscribe : null;
    } catch {
      this.unsubscribePartial = null;
    }
  }

  /** 开始一次语音识别；设置关闭、提供方缺失/不可用或启动失败时返回 false */
  async startListening(options?: AsrStartOptions): Promise<boolean> {
    if (this.disposedState) return false;
    const asr = this.asr;
    if (!asr || !asr.isAvailable()) return false;
    const settings = this.getSettings();
    if (!settings.asrEnabled) return false;

    // 再次点击麦克风/开始录音时停止当前 TTS 播报
    if (this.speakingState) {
      this.stopSpeaking();
    }

    // 重复 start：先取消旧会话，保证同一时间只有一个识别会话
    if (this.listeningState) {
      await this.cancelListening();
    }
    if (this.disposedState || this.asr !== asr) return false;

    this.ensurePartialSubscription(asr);
    // 先进入监听态，确保 start() 内同步触发的中间结果可被转发
    this.listeningState = true;
    try {
      await asr.start(options);
    } catch (error) {
      this.listeningState = false;
      safeCall(this.onError, mapSpeechError(error));
      return false;
    }
    if (this.disposedState) {
      this.listeningState = false;
      try {
        await asr.cancel();
      } catch {
        // 已释放，忽略取消失败
      }
      return false;
    }
    return true;
  }

  /**
   * 结束识别并返回最终转写；无结果或失败时返回 null（失败经 onError 上报）。
   */
  async stopListening(): Promise<SpeechTranscriptResult | null> {
    if (this.disposedState) return null;
    const asr = this.asr;
    if (!asr || !this.listeningState) return null;
    this.listeningState = false;

    let raw: SpeechTranscriptResult | null;
    try {
      raw = await asr.stop();
    } catch (error) {
      safeCall(this.onError, mapSpeechError(error));
      return null;
    }
    if (this.disposedState || !raw) return null;

    const text = typeof raw.text === 'string' ? raw.text.trim() : '';
    if (text.length === 0) return null;

    return {
      ...raw,
      text,
      isFinal: true,
    };
  }

  /** 取消识别并丢弃结果 */
  async cancelListening(): Promise<void> {
    if (this.disposedState) return;
    const asr = this.asr;
    if (!asr) return;
    this.listeningState = false;
    try {
      await asr.cancel();
    } catch (error) {
      safeCall(this.onError, mapSpeechError(error));
    }
  }

  /**
   * 播报文本。
   * - 设置关闭、文本为空、未配置 TTS 时返回 null；
   * - 环境不支持 TTS 时上报 INTERNAL_ERROR 并返回 null；
   * - 新播报会先停止上一条（同设备互斥）；
   * - 提供方异常被捕获并经 onError 上报，返回 null。
   */
  async speak(
    text: string,
    opts: SpeechSpeakOptions = {},
  ): Promise<TtsPlaybackHandle | null> {
    if (this.disposedState) return null;
    if (typeof text !== 'string' || text.trim().length === 0) return null;

    const settings = this.getSettings();
    if (!settings.ttsEnabled) return null;
    const tts = this.tts;
    if (!tts) return null;

    if (!tts.isAvailable()) {
      const error = createAppError('INTERNAL_ERROR', TTS_UNSUPPORTED_MESSAGE, true);
      safeCall(opts.onError, error);
      safeCall(this.onError, error);
      return null;
    }

    // 同设备互斥：先停掉上一条播报（保持 speaking 状态不抖动）
    const generation = this.interruptPlayback(this.currentHandle !== null || this.speakingState);
    this.setSpeaking(true);
    if (this.disposedState || generation !== this.generation) return null;

    let settled = false;
    let started = false;
    let handleRef: TtsPlaybackHandle | null = null;

    const isActive = (): boolean =>
      !this.disposedState && generation === this.generation && !settled;

    const clearIfCurrent = (): void => {
      if (handleRef !== null && this.currentHandle === handleRef) {
        this.currentHandle = null;
      }
    };

    const emitStart = (): void => {
      if (!isActive() || started) return;
      started = true;
      safeCall(opts.onStart);
    };

    const emitBoundary = (charIndex: number, charLength?: number): void => {
      if (!isActive()) return;
      safeCall<[number, number | undefined]>(opts.onBoundary, charIndex, charLength);
    };

    const emitEnd = (): void => {
      if (!isActive()) return;
      settled = true;
      clearIfCurrent();
      this.setSpeaking(false);
      safeCall(opts.onEnd);
    };

    const emitError = (error: AppError): void => {
      if (!isActive()) return;
      settled = true;
      clearIfCurrent();
      this.setSpeaking(false);
      safeCall(opts.onError, error);
      safeCall(this.onError, error);
    };

    const handleEvent = (event: TtsPlaybackEvent): void => {
      switch (event.type) {
        case 'start':
          emitStart();
          break;
        case 'boundary':
          emitBoundary(event.charIndex, event.charLength);
          break;
        case 'end':
          emitEnd();
          break;
        case 'error':
          emitError(event.error);
          break;
      }
    };

    const synthesizeOptions: SynthesizeOptions = {
      onStart: emitStart,
      onEnd: emitEnd,
      onError: (message: string) => emitError(mapSpeechError(message)),
    };
    if (settings.rate !== undefined) synthesizeOptions.rate = settings.rate;
    if (settings.pitch !== undefined) synthesizeOptions.pitch = settings.pitch;
    if (settings.volume !== undefined) synthesizeOptions.volume = settings.volume;
    if (settings.voice !== undefined) synthesizeOptions.voice = settings.voice;

    let handle: TtsPlaybackHandle;
    try {
      handle = await tts.speak(text, synthesizeOptions, handleEvent);
    } catch (error) {
      if (!this.disposedState && generation === this.generation) {
        emitError(mapSpeechError(error));
      }
      return null;
    }

    if (this.disposedState || generation !== this.generation) {
      // 等待期间被停止/抢占：立即回收该句柄，避免幽灵播报
      try {
        handle.stop();
      } catch {
        // 忽略
      }
      return null;
    }

    handleRef = handle;
    if (settled) {
      // 播报在 speak() resolve 前已结束（例如同步 mock），直接返回已结束句柄
      return handle;
    }
    this.currentHandle = handle;

    // 兜底：部分提供方只通过 finished 结算而漏发 end/error 事件
    void handle.finished.then(
      () => {
        if (!isActive()) return;
        emitEnd();
      },
      (error: unknown) => {
        if (!isActive()) return;
        emitError(mapSpeechError(error));
      },
    );
    return handle;
  }

  /** 立即停止当前播报；speaking 状态在停止后置为 false */
  stopSpeaking(): void {
    if (this.disposedState) return;
    this.interruptPlayback(this.currentHandle !== null || this.speakingState);
    this.setSpeaking(false);
  }

  /** 播报中再次触发则停止；否则开始播报（可用于“再次点击打断”） */
  async toggleSpeaking(
    text: string,
    opts: SpeechSpeakOptions = {},
  ): Promise<TtsPlaybackHandle | null> {
    if (this.disposedState) return null;
    if (this.speakingState) {
      this.stopSpeaking();
      return null;
    }
    return this.speak(text, opts);
  }

  /** 释放全部资源：停止播报、取消识别、解除订阅；可重复调用 */
  dispose(): void {
    if (this.disposedState) return;
    this.disposedState = true;
    this.listeningState = false;

    // 停止播报（disposed 已置位，旧事件一律忽略）
    this.interruptPlayback();
    this.setSpeaking(false);

    // 取消识别（不等待）
    const asr = this.asr;
    if (asr) {
      try {
        void asr.cancel().catch(() => {
          // 已释放，忽略取消失败
        });
      } catch {
        // 忽略同步取消失败
      }
    }

    const unsubscribe = this.unsubscribePartial;
    this.unsubscribePartial = null;
    if (unsubscribe) safeCall(unsubscribe);

    this.asr = undefined;
    this.tts = undefined;
  }
}

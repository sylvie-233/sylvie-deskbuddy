import type { AppError, SynthesizeOptions } from '@deskbuddy/types';
import { mapSpeechError } from './errors';
import type {
  AsrProvider,
  AsrStartOptions,
  SpeechTranscriptResult,
  TtsPlaybackEvent,
  TtsPlaybackHandle,
  TtsProvider,
} from './types';

const DEFAULT_MOCK_ASR_ID = 'mock-asr';
const DEFAULT_MOCK_TTS_ID = 'mock-tts';
const DEFAULT_MOCK_TRANSCRIPT = '模拟语音输入';

function safeCall<Args extends unknown[]>(
  fn: ((...args: Args) => void) | undefined,
  ...args: Args
): void {
  if (!fn) return;
  try {
    fn(...args);
  } catch {
    // 外部回调异常不影响模拟状态机
  }
}

function normalizeDelay(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function waitDelay(delayMs: number): Promise<void> {
  if (delayMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function clampConfidence(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(1, Math.max(0, value));
}

// ---------------------------------------------------------------------------
// MockAsrProvider
// ---------------------------------------------------------------------------

export interface MockAsrScriptItem {
  readonly text: string;
  readonly confidence?: number;
  /** 非 undefined 时，stop() 以该错误拒绝（经 mapSpeechError 映射） */
  readonly error?: unknown;
}

export type MockAsrScriptEntry = string | MockAsrScriptItem;

export interface MockAsrProviderOptions {
  readonly id?: string;
  /**
   * 预置转写脚本，按 stop() 次数依次返回；
   * 缺省为 ['模拟语音输入']，传入空数组则始终返回 null。
   */
  readonly transcripts?: readonly MockAsrScriptEntry[];
  /** 脚本用完后是否循环，默认 true；设为 false 时用尽后 stop() 返回 null */
  readonly loop?: boolean;
  /** stop() 返回前的模拟延迟（毫秒），默认 0 */
  readonly delayMs?: number;
}

interface NormalizedScriptItem {
  readonly text: string;
  readonly confidence: number | undefined;
  readonly hasError: boolean;
  readonly error: unknown;
}

function normalizeScript(
  transcripts: readonly MockAsrScriptEntry[] | undefined,
): NormalizedScriptItem[] {
  const source: readonly MockAsrScriptEntry[] = transcripts ?? [DEFAULT_MOCK_TRANSCRIPT];
  return source.map((entry) => {
    const item: MockAsrScriptItem = typeof entry === 'string' ? { text: entry } : entry;
    return {
      text: typeof item.text === 'string' ? item.text : '',
      confidence: clampConfidence(item.confidence),
      hasError: item.error !== undefined,
      error: item.error,
    };
  });
}

/**
 * 确定性模拟 ASR：用于单元测试、E2E 冒烟与无麦克风环境的降级占位。
 *
 * 行为约定：
 * - start() 会以即将返回的脚本文本触发一次 onPartial（模拟中间结果）；
 * - stop() 按脚本顺序返回最终转写，空文本返回 null，带 error 的脚本项以 AppError 拒绝；
 * - cancel() 丢弃本次识别且不消耗脚本项。
 */
export class MockAsrProvider implements AsrProvider {
  readonly id: string;
  private readonly script: readonly NormalizedScriptItem[];
  private readonly loop: boolean;
  private readonly delayMs: number;
  private readonly partialListeners = new Set<(text: string) => void>();
  private cursor = 0;
  private active = false;

  constructor(options: MockAsrProviderOptions = {}) {
    this.id = options.id?.trim() || DEFAULT_MOCK_ASR_ID;
    this.script = normalizeScript(options.transcripts);
    this.loop = options.loop ?? true;
    this.delayMs = normalizeDelay(options.delayMs);
  }

  isAvailable(): boolean {
    return true;
  }

  onPartial(listener: (text: string) => void): () => void {
    this.partialListeners.add(listener);
    return () => {
      this.partialListeners.delete(listener);
    };
  }

  private peekItem(): NormalizedScriptItem | null {
    if (this.script.length === 0) return null;
    if (!this.loop && this.cursor >= this.script.length) return null;
    const index = this.loop ? this.cursor % this.script.length : this.cursor;
    return this.script[index] ?? null;
  }

  private emitPartial(text: string): void {
    if (text.length === 0) return;
    for (const listener of [...this.partialListeners]) {
      safeCall(listener, text);
    }
  }

  async start(_options?: AsrStartOptions): Promise<void> {
    this.active = true;
    const item = this.peekItem();
    if (item && !item.hasError) {
      const preview = item.text.trim();
      if (preview.length > 0) this.emitPartial(preview);
    }
  }

  async stop(): Promise<SpeechTranscriptResult | null> {
    if (!this.active) return null;
    this.active = false;
    const item = this.peekItem();
    if (!item) return null;
    this.cursor += 1;

    if (this.delayMs > 0) {
      await waitDelay(this.delayMs);
    }
    if (item.hasError) {
      throw mapSpeechError(item.error);
    }

    const text = item.text.trim();
    if (text.length === 0) return null;

    const result: SpeechTranscriptResult = { text, isFinal: true };
    if (item.confidence !== undefined) {
      result.confidence = item.confidence;
    }
    return result;
  }

  async cancel(): Promise<void> {
    this.active = false;
  }
}

// ---------------------------------------------------------------------------
// MockTtsProvider
// ---------------------------------------------------------------------------

export interface MockTtsProviderOptions {
  readonly id?: string;
  /** 每个事件步骤之间的延迟（毫秒），默认 0（通过定时器异步立即触发） */
  readonly delayMs?: number;
  /** 边界事件的字符步长，默认 1 */
  readonly boundarySize?: number;
  /** 非 undefined 时，每次 speak() 都以该错误失败（经 mapSpeechError 映射） */
  readonly failWith?: unknown;
}

function createInertMockHandle(): TtsPlaybackHandle {
  return {
    playing: false,
    isPlaying: false,
    finished: Promise.resolve(),
    stop() {},
    pause() {},
    resume() {},
  };
}

interface MockPlaybackConfig {
  readonly text: string;
  readonly delayMs: number;
  readonly boundarySize: number;
  readonly options: SynthesizeOptions;
  readonly onEvent?: ((event: TtsPlaybackEvent) => void) | undefined;
  readonly onSettled: (playback: MockTtsPlayback) => void;
}

class MockTtsPlayback implements TtsPlaybackHandle {
  readonly finished: Promise<void>;
  private resolveFinished: () => void = () => {};
  private settled = false;
  private paused = false;
  private stepIndex = 0;
  private timerScheduled = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly steps: Array<() => void>;
  private readonly config: MockPlaybackConfig;

  constructor(config: MockPlaybackConfig) {
    this.config = config;
    this.finished = new Promise<void>((resolve) => {
      this.resolveFinished = resolve;
    });
    this.steps = this.buildSteps();
    this.scheduleNext();
  }

  get playing(): boolean {
    return !this.settled && !this.paused;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  private buildSteps(): Array<() => void> {
    const { text, boundarySize, options } = this.config;
    const steps: Array<() => void> = [];

    steps.push(() => {
      safeCall(this.config.onEvent, { type: 'start' });
      if (this.settled) return;
      safeCall(options.onStart);
    });

    const boundaries: TtsPlaybackEvent[] = [];
    for (let index = 0; index < text.length; index += boundarySize) {
      boundaries.push({
        type: 'boundary',
        charIndex: index,
        charLength: Math.min(boundarySize, text.length - index),
      });
    }
    if (boundaries.length > 0) {
      steps.push(() => {
        for (const boundary of boundaries) {
          if (this.settled) return;
          safeCall(this.config.onEvent, boundary);
        }
      });
    }

    steps.push(() => {
      this.finishAsEnd();
    });
    return steps;
  }

  private scheduleNext(): void {
    if (this.settled || this.paused || this.timerScheduled) return;
    this.timerScheduled = true;
    this.timer = setTimeout(() => {
      this.timerScheduled = false;
      this.timer = undefined;
      this.runNext();
    }, this.config.delayMs);
  }

  private runNext(): void {
    if (this.settled || this.paused) return;
    const step = this.steps[this.stepIndex];
    if (!step) return;
    this.stepIndex += 1;
    step();
    if (!this.settled && !this.paused) {
      this.scheduleNext();
    }
  }

  private markSettled(): boolean {
    if (this.settled) return false;
    this.settled = true;
    this.paused = false;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.timerScheduled = false;
    this.config.onSettled(this);
    return true;
  }

  private finishAsEnd(): void {
    if (!this.markSettled()) return;
    safeCall(this.config.onEvent, { type: 'end' });
    safeCall(this.config.options.onEnd);
    this.resolveFinished();
  }

  stop(): void {
    if (!this.markSettled()) return;
    safeCall(this.config.onEvent, { type: 'end' });
    safeCall(this.config.options.onEnd);
    this.resolveFinished();
  }

  pause(): void {
    if (this.settled || this.paused) return;
    this.paused = true;
  }

  resume(): void {
    if (this.settled || !this.paused) return;
    this.paused = false;
    this.scheduleNext();
  }
}

/**
 * 确定性模拟 TTS：用于单元测试、E2E 冒烟与无系统语音环境的降级占位。
 *
 * 行为约定：
 * - 非空文本按「start → 若干 boundary → end」顺序异步触发事件（默认延迟 0）；
 * - 每次 speak() 开始前会停止上一条播报（同设备互斥）；
 * - 空文本返回已结束句柄，不触发事件；
 * - failWith 非空时逐出 error 事件并以 AppError 拒绝；
 * - pause()/resume() 可暂停/恢复后续事件推进，stop()/cancel() 立即以 end 收尾。
 */
export class MockTtsProvider implements TtsProvider {
  readonly id: string;
  private readonly delayMs: number;
  private readonly boundarySize: number;
  private readonly failWith: unknown;
  private readonly hasFailure: boolean;
  private current: MockTtsPlayback | null = null;

  constructor(options: MockTtsProviderOptions = {}) {
    this.id = options.id?.trim() || DEFAULT_MOCK_TTS_ID;
    this.delayMs = normalizeDelay(options.delayMs);
    const rawBoundarySize = options.boundarySize;
    this.boundarySize =
      typeof rawBoundarySize === 'number' && Number.isFinite(rawBoundarySize) && rawBoundarySize >= 1
        ? Math.floor(rawBoundarySize)
        : 1;
    this.hasFailure = options.failWith !== undefined;
    this.failWith = options.failWith;
  }

  isAvailable(): boolean {
    return true;
  }

  async speak(
    text: string,
    options: SynthesizeOptions = {},
    onEvent?: (event: TtsPlaybackEvent) => void,
  ): Promise<TtsPlaybackHandle> {
    if (typeof text !== 'string' || text.trim().length === 0) {
      return createInertMockHandle();
    }

    // 同设备互斥：先停止上一条
    this.cancel();

    if (this.hasFailure) {
      const error: AppError = mapSpeechError(this.failWith);
      safeCall(onEvent, { type: 'error', error });
      safeCall(options.onError, error.message);
      throw error;
    }

    const playback = new MockTtsPlayback({
      text,
      delayMs: this.delayMs,
      boundarySize: this.boundarySize,
      options,
      onEvent,
      onSettled: (settled) => {
        if (this.current === settled) this.current = null;
      },
    });
    this.current = playback;
    return playback;
  }

  cancel(): void {
    const current = this.current;
    if (!current) return;
    this.current = null;
    current.stop();
  }
}

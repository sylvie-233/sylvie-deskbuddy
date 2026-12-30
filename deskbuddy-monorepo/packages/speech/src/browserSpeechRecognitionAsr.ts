import type { AppError } from '@deskbuddy/types';
import type {
  SpeechRecognitionAlternativeLike,
  SpeechRecognitionConstructor,
  SpeechRecognitionErrorEventLike,
  SpeechRecognitionEventLike,
  SpeechRecognitionLike,
  SpeechRecognitionResultLike,
  SpeechRecognitionResultListLike,
} from './browserTypes';
import {
  ASR_UNSUPPORTED_MESSAGE,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionConstructor,
} from './environment';
import { createAppError, mapSpeechError } from './errors';
import type {
  AsrProvider,
  AsrStartOptions,
  SpeechAvailabilityEnvironment,
  SpeechTranscriptResult,
} from './types';

const DEFAULT_ID = 'browser-speech-recognition';
const DEFAULT_LANGUAGE = 'zh-CN';

export interface BrowserSpeechRecognitionAsrProviderOptions {
  readonly id?: string;
  /** 注入识别实例工厂（优先级高于构造器注入），便于测试与自定义宿主 */
  readonly recognitionFactory?: () => SpeechRecognitionLike;
  /** 注入标准 SpeechRecognition 构造器 */
  readonly SpeechRecognition?: SpeechRecognitionConstructor;
  /** 注入 webkitSpeechRecognition 构造器 */
  readonly webkitSpeechRecognition?: SpeechRecognitionConstructor;
  /** 环境覆盖；缺省读取 window / globalThis */
  readonly environment?: SpeechAvailabilityEnvironment;
  /** 默认识别语言，默认 zh-CN */
  readonly language?: string;
}

interface RecognitionSession {
  readonly recognition: SpeechRecognitionLike;
  /** 结果下标 → 最终文本片段（按真实 API 累积语义去重） */
  readonly finalByIndex: Map<number, string>;
  /** 结果下标 → 临时文本片段 */
  readonly interimByIndex: Map<number, string>;
  confidence: number | undefined;
  lastEmittedText: string;
  error: AppError | null;
  finished: boolean;
  stopRequested: boolean;
  cancelRequested: boolean;
  readonly ended: Promise<void>;
  readonly resolveEnded: () => void;
}

function createSession(recognition: SpeechRecognitionLike): RecognitionSession {
  let resolveEnded: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  return {
    recognition,
    finalByIndex: new Map(),
    interimByIndex: new Map(),
    confidence: undefined,
    lastEmittedText: '',
    error: null,
    finished: false,
    stopRequested: false,
    cancelRequested: false,
    ended,
    resolveEnded,
  };
}

function getResultAt(
  list: SpeechRecognitionResultListLike,
  index: number,
): SpeechRecognitionResultLike | null {
  try {
    let result = list[index];
    if (!result && typeof list.item === 'function') {
      result = list.item(index) ?? undefined;
    }
    return result ?? null;
  } catch {
    return null;
  }
}

function getAlternativeAt(
  result: SpeechRecognitionResultLike,
  index: number,
): SpeechRecognitionAlternativeLike | null {
  try {
    let alternative = result[index];
    if (!alternative && typeof result.item === 'function') {
      alternative = result.item(index) ?? undefined;
    }
    return alternative ?? null;
  } catch {
    return null;
  }
}

/** 按结果下标排序拼接最终片段与未提交的临时片段 */
function joinTranscriptParts(session: RecognitionSession): string {
  const parts: Array<{ index: number; text: string }> = [];
  for (const [index, text] of session.finalByIndex) {
    parts.push({ index, text });
  }
  for (const [index, text] of session.interimByIndex) {
    if (!session.finalByIndex.has(index)) {
      parts.push({ index, text });
    }
  }
  parts.sort((a, b) => a.index - b.index);
  return parts.map((part) => part.text).join('');
}

/**
 * 基于 Web Speech API（SpeechRecognition / webkitSpeechRecognition）的实时 ASR 适配层。
 * 不依赖 Node，可在 Electron 渲染进程直接使用；测试可注入识别工厂或构造器。
 */
export class BrowserSpeechRecognitionAsrProvider implements AsrProvider {
  readonly id: string;
  private readonly options: BrowserSpeechRecognitionAsrProviderOptions;
  private readonly language: string;
  private readonly partialListeners = new Set<(text: string) => void>();
  private session: RecognitionSession | null = null;

  constructor(options: BrowserSpeechRecognitionAsrProviderOptions = {}) {
    this.options = options;
    this.id = options.id?.trim() || DEFAULT_ID;
    this.language = options.language?.trim() || DEFAULT_LANGUAGE;
  }

  isAvailable(): boolean {
    if (typeof this.options.recognitionFactory === 'function') return true;
    return this.resolveRecognitionConstructor() !== null;
  }

  private resolveRecognitionConstructor(): SpeechRecognitionConstructor | null {
    const { SpeechRecognition, webkitSpeechRecognition, environment } = this.options;
    if (SpeechRecognition !== undefined) {
      return isSpeechRecognitionConstructor(SpeechRecognition) ? SpeechRecognition : null;
    }
    if (webkitSpeechRecognition !== undefined) {
      return isSpeechRecognitionConstructor(webkitSpeechRecognition) ? webkitSpeechRecognition : null;
    }
    return getSpeechRecognitionConstructor(environment);
  }

  private createRecognition(): SpeechRecognitionLike | null {
    const factory = this.options.recognitionFactory;
    if (typeof factory === 'function') {
      return factory();
    }
    const Constructor = this.resolveRecognitionConstructor();
    if (!Constructor) return null;
    return new Constructor();
  }

  onPartial(listener: (text: string) => void): () => void {
    this.partialListeners.add(listener);
    return () => {
      this.partialListeners.delete(listener);
    };
  }

  private emitPartial(text: string): void {
    if (text.length === 0) return;
    for (const listener of [...this.partialListeners]) {
      try {
        listener(text);
      } catch {
        // 监听方异常不影响识别状态机
      }
    }
  }

  private detachHandlers(session: RecognitionSession): void {
    const recognition = session.recognition;
    try {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
    } catch {
      // 个别宿主实现可能禁止写回事件属性，忽略
    }
  }

  async start(options?: AsrStartOptions): Promise<void> {
    if (!this.isAvailable()) {
      throw createAppError('INTERNAL_ERROR', ASR_UNSUPPORTED_MESSAGE, false);
    }

    // 同设备互斥：已有会话先取消
    if (this.session) {
      await this.cancel();
    }

    let recognition: SpeechRecognitionLike | null = null;
    try {
      recognition = this.createRecognition();
    } catch (error) {
      throw mapSpeechError(error);
    }
    if (!recognition || typeof recognition.start !== 'function') {
      throw createAppError('INTERNAL_ERROR', ASR_UNSUPPORTED_MESSAGE, false);
    }

    const language = options?.language?.trim() || this.language;
    recognition.lang = language;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    const session = createSession(recognition);
    recognition.onresult = (event) => this.handleResult(session, event);
    recognition.onerror = (event) => this.handleRecognitionError(session, event);
    recognition.onend = () => this.handleEnd(session);
    this.session = session;

    try {
      recognition.start();
    } catch (error) {
      this.session = null;
      session.finished = true;
      this.detachHandlers(session);
      session.resolveEnded();
      throw mapSpeechError(error);
    }
  }

  async stop(): Promise<SpeechTranscriptResult | null> {
    const session = this.session;
    if (!session || session.cancelRequested) return null;

    if (!session.finished && !session.stopRequested) {
      session.stopRequested = true;
      try {
        session.recognition.stop();
      } catch (error) {
        // stop 调用失败：记录错误并立即收尾，避免等待永不触发的 onend
        session.error = mapSpeechError(error);
        session.finished = true;
        this.detachHandlers(session);
        try {
          session.recognition.abort();
        } catch {
          // 忽略复位失败
        }
        session.resolveEnded();
      }
    }

    await session.ended;
    if (this.session === session) {
      this.session = null;
    }
    if (session.cancelRequested) return null;
    if (session.error) throw session.error;

    const text = joinTranscriptParts(session).trim();
    if (text.length === 0) return null;

    const result: SpeechTranscriptResult = { text, isFinal: true };
    if (session.confidence !== undefined) {
      result.confidence = session.confidence;
    }
    return result;
  }

  async cancel(): Promise<void> {
    const session = this.session;
    if (!session) return;
    // 先移除引用并标记，确保 abort 触发的 onerror/onend 全部被忽略
    this.session = null;
    const wasFinished = session.finished;
    session.cancelRequested = true;
    session.finished = true;
    this.detachHandlers(session);
    if (!wasFinished) {
      try {
        session.recognition.abort();
      } catch {
        // 忽略取消失败
      }
    }
    session.resolveEnded();
  }

  private handleResult(session: RecognitionSession, event: SpeechRecognitionEventLike): void {
    if (this.session !== session || session.finished || session.cancelRequested) return;
    const results = event?.results;
    if (!results) return;

    const rawLength = results.length;
    const total =
      typeof rawLength === 'number' && Number.isFinite(rawLength)
        ? Math.max(0, Math.floor(rawLength))
        : 0;
    const rawStart = event.resultIndex;
    let startIndex =
      typeof rawStart === 'number' && Number.isFinite(rawStart) && rawStart >= 0
        ? Math.floor(rawStart)
        : 0;
    if (startIndex > total) startIndex = total;

    let changed = false;
    for (let index = startIndex; index < total; index++) {
      const result = getResultAt(results, index);
      if (!result) continue;
      const alternative = getAlternativeAt(result, 0);
      if (!alternative) continue;
      const transcript = typeof alternative.transcript === 'string' ? alternative.transcript : '';

      if (typeof alternative.confidence === 'number' && Number.isFinite(alternative.confidence)) {
        session.confidence = Math.min(1, Math.max(0, alternative.confidence));
      }

      if (result.isFinal) {
        if (session.finalByIndex.get(index) !== transcript) {
          session.finalByIndex.set(index, transcript);
          changed = true;
        }
        if (session.interimByIndex.delete(index)) {
          changed = true;
        }
      } else if (session.interimByIndex.get(index) !== transcript) {
        session.interimByIndex.set(index, transcript);
        changed = true;
      }
    }

    if (!changed) return;
    const text = joinTranscriptParts(session);
    if (text !== session.lastEmittedText) {
      session.lastEmittedText = text;
      if (text.length > 0) this.emitPartial(text);
    }
  }

  private handleRecognitionError(
    session: RecognitionSession,
    event: SpeechRecognitionErrorEventLike,
  ): void {
    if (this.session !== session || session.finished) return;
    if (session.cancelRequested) {
      session.finished = true;
      this.detachHandlers(session);
      session.resolveEnded();
      return;
    }
    session.error = mapSpeechError(event);
    session.finished = true;
    this.detachHandlers(session);
    // 尽量复位底层实例，避免后续 start() 因旧会话仍在运行而抛 InvalidStateError
    try {
      session.recognition.abort();
    } catch {
      // 忽略复位失败
    }
    session.resolveEnded();
  }

  private handleEnd(session: RecognitionSession): void {
    if (this.session !== session || session.finished) return;
    session.finished = true;
    this.detachHandlers(session);
    session.resolveEnded();
  }
}

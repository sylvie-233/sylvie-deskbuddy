/**
 * 浏览器/Electron 渲染进程 Web Speech API 的最小结构化类型。
 * 仅声明适配层实际使用到的成员，便于在测试中注入轻量 mock，
 * 同时避免直接依赖 DOM 实现的细节差异。
 */

// ---------------------------------------------------------------------------
// TTS：window.speechSynthesis + SpeechSynthesisUtterance
// ---------------------------------------------------------------------------

export interface SpeechSynthesisVoiceLike {
  readonly name: string;
  readonly lang: string;
  readonly default?: boolean;
  readonly localService?: boolean;
  readonly voiceURI?: string;
}

export interface SpeechSynthesisBoundaryEventLike {
  /** 'word' | 'sentence' | 'boundary' 等，部分实现可能缺省 */
  readonly name?: string;
  readonly charIndex?: number;
  readonly charLength?: number;
}

export interface SpeechSynthesisErrorEventLike {
  /** 'not-allowed' | 'synthesis-failed' | 'canceled' | 'interrupted' 等 */
  readonly error?: string;
  readonly message?: string;
}

export interface SpeechSynthesisUtteranceLike {
  text: string;
  lang: string;
  voice: SpeechSynthesisVoiceLike | null;
  rate: number;
  pitch: number;
  volume: number;
  onstart: ((event?: unknown) => void) | null;
  onend: ((event?: unknown) => void) | null;
  onerror: ((event: SpeechSynthesisErrorEventLike) => void) | null;
  onboundary: ((event: SpeechSynthesisBoundaryEventLike) => void) | null;
  onpause?: ((event?: unknown) => void) | null;
  onresume?: ((event?: unknown) => void) | null;
}

export interface SpeechSynthesisUtteranceConstructor {
  new (text?: string): SpeechSynthesisUtteranceLike;
}

export interface SpeechSynthesisLike {
  readonly speaking?: boolean;
  readonly pending?: boolean;
  readonly paused?: boolean;
  speak(utterance: SpeechSynthesisUtteranceLike): void;
  cancel(): void;
  pause?(): void;
  resume?(): void;
  getVoices?(): SpeechSynthesisVoiceLike[];
}

// ---------------------------------------------------------------------------
// ASR：SpeechRecognition / webkitSpeechRecognition
// ---------------------------------------------------------------------------

export interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
  readonly confidence?: number;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length?: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
  item?(index: number): SpeechRecognitionAlternativeLike | undefined;
}

export interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike | undefined;
  item?(index: number): SpeechRecognitionResultLike | undefined;
}

export interface SpeechRecognitionEventLike {
  /** 本次变化的首个结果下标；缺省时按从头扫描处理 */
  readonly resultIndex?: number;
  readonly results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike {
  /** 'not-allowed' | 'service-not-allowed' | 'no-speech' | 'aborted' | 'network' 等 */
  readonly error?: string;
  readonly message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: ((event?: unknown) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: ((event?: unknown) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionLike;
}

import type {
  AppError,
  AudioPlaybackHandle,
  SpeechSettings,
  SynthesizeOptions,
  TranscriptResult,
} from '@deskbuddy/types';

/** 语音能力可用性（环境检测结果） */
export interface SpeechAvailability {
  available: boolean;
  /** 不可用原因，便于 UI 提示 */
  reason?: string;
}

/** ASR 启动参数 */
export interface AsrStartOptions {
  /** BCP-47 语言标签，默认 zh-CN */
  language?: string;
}

/**
 * 语音识别结果。
 * 在 @deskbuddy/types 的 TranscriptResult 基础上补充 isFinal 标记：
 * 实时识别流中 stop() 返回的结果一律视为最终结果。
 */
export interface SpeechTranscriptResult extends TranscriptResult {
  isFinal: boolean;
}

/**
 * 实时语音识别（ASR）抽象。
 *
 * 说明：@deskbuddy/types 的 SpeechProvider 以「传入音频 → 转写」为模型，
 * 而桌面端 v1 使用麦克风实时采集，因此这里以 start/stop/cancel 生命周期建模，
 * 并通过 createSpeechProvider 适配到 SpeechProvider。
 */
export interface AsrProvider {
  readonly id: string;
  isAvailable(): boolean;
  /** 开始一次识别会话；失败时以 AppError 拒绝 */
  start(options?: AsrStartOptions): Promise<void>;
  /** 结束会话并返回最终转写；无有效结果返回 null；识别异常以 AppError 拒绝 */
  stop(): Promise<SpeechTranscriptResult | null>;
  /** 取消会话并丢弃结果（不抛出错误） */
  cancel(): Promise<void>;
  /** 订阅中间转写（可选）；返回取消订阅函数 */
  onPartial?(listener: (text: string) => void): () => void;
}

/** TTS 播放生命周期事件 */
export type TtsPlaybackEvent =
  | { type: 'start' }
  | { type: 'boundary'; charIndex: number; charLength?: number }
  | { type: 'end' }
  | { type: 'error'; error: AppError };

/**
 * TTS 播放句柄。
 * 在 @deskbuddy/types 的 AudioPlaybackHandle 基础上增加暂停/恢复与结束通知。
 * 约定：finished 在正常结束、停止、取消或失败时都会 resolve（不会 reject），
 * 失败信息通过 onEvent('error') 与 SynthesizeOptions.onError 传递。
 */
export interface TtsPlaybackHandle extends AudioPlaybackHandle {
  readonly playing: boolean;
  readonly isPlaying: boolean;
  readonly finished: Promise<void>;
  stop(): void;
  pause(): void;
  resume(): void;
}

/** 语音合成（TTS）抽象 */
export interface TtsProvider {
  readonly id: string;
  isAvailable(): boolean;
  /**
   * 开始播报。调用即抢占同设备上一条播报；空文本返回已结束的句柄。
   * 播放事件通过 onEvent 输出，同时兼容 SynthesizeOptions 的 onStart/onEnd/onError。
   */
  speak(
    text: string,
    options?: SynthesizeOptions,
    onEvent?: (event: TtsPlaybackEvent) => void,
  ): Promise<TtsPlaybackHandle>;
  /** 立即停止当前播报并清理状态 */
  cancel(): void;
}

/** SpeechController 关心的设置子集 */
export type SpeechControllerSettings = Pick<
  SpeechSettings,
  'asrEnabled' | 'ttsEnabled' | 'rate' | 'pitch' | 'volume' | 'voice'
>;

/** SpeechController.speak 的回调选项 */
export interface SpeechSpeakOptions {
  onStart?: () => void;
  onBoundary?: (charIndex: number, charLength?: number) => void;
  onEnd?: () => void;
  onError?: (error: AppError) => void;
}

/** SpeechController 构造参数 */
export interface SpeechControllerOptions {
  /** ASR 提供方；缺省表示未配置语音识别 */
  asr?: AsrProvider;
  /** TTS 提供方；缺省表示未配置语音合成 */
  tts?: TtsProvider;
  /** 每次操作时读取最新设置，保证设置页改动即时生效 */
  getSettings: () => SpeechControllerSettings;
  /** 播报状态变化：开始播报前触发 true，结束/出错/停止时触发 false */
  onStateChange?: (speaking: boolean) => void;
  /** 播报、识别或取消过程中的 AppError 统一出口 */
  onError?: (error: AppError) => void;
  /** ASR 中间转写输出 */
  onPartialTranscript?: (text: string) => void;
}

/** 环境检测可注入视图（便于测试） */
export interface SpeechAvailabilityEnvironment {
  /** 模拟 window；传入 undefined 表示不存在 window */
  window?: unknown;
  /** 模拟 globalThis；缺省使用真实 globalThis */
  globalThis?: unknown;
}

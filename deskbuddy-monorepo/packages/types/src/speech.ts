import type { AppError } from './errors';
import type { DeepSeekTtsVoiceId } from './settings';

export type SpeechAudioInput = Blob | ArrayBuffer | Uint8Array;

export interface TranscriptResult {
  text: string;
  confidence?: number;
  durationMs?: number;
}

export interface SynthesizeOptions {
  rate?: number;
  pitch?: number;
  volume?: number;
  voice?: string;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (error: string) => void;
}

export interface AudioPlaybackHandle {
  readonly playing: boolean;
  stop(): void;
}

/** ASR/TTS 抽象接口：厂商适配可替换，主流程只依赖该契约 */
export interface SpeechProvider {
  transcribe(audio: SpeechAudioInput, signal?: AbortSignal): Promise<TranscriptResult>;
  synthesize(text: string, options?: SynthesizeOptions): Promise<AudioPlaybackHandle>;
}

/** 主进程语音合成请求（DeepSeek TTS） */
export interface SpeechSynthesizeRequest {
  text: string;
  voiceId?: DeepSeekTtsVoiceId;
  filterMarkdown?: boolean;
}

export interface SpeechSynthesizeResultData {
  /** 音频字节（DeepSeek TTS 固定返回 WAV） */
  audio: Uint8Array;
  mimeType: string;
}

/** 主进程语音识别请求（DeepSeek ASR）：整段音频上传转写 */
export interface SpeechTranscribeRequest {
  audio: Uint8Array;
  mimeType?: string;
  fileName?: string;
}

export interface SpeechTranscribeResultData {
  text: string;
  durationMs?: number;
  requestId?: string;
}

/** IPC 结果信封：invoke 无法保留自定义错误码，因此统一以 ok/error 返回 AppError */
export type SpeechServiceResult<T> = { ok: true; data: T } | { ok: false; error: AppError };

export interface SpeechApi {
  synthesize(request: SpeechSynthesizeRequest): Promise<SpeechServiceResult<SpeechSynthesizeResultData>>;
  transcribe(request: SpeechTranscribeRequest): Promise<SpeechServiceResult<SpeechTranscribeResultData>>;
}

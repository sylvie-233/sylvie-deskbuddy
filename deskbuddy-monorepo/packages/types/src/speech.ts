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

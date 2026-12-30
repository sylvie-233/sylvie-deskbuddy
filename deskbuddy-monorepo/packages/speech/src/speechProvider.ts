import type { AudioPlaybackHandle, SpeechProvider, SynthesizeOptions } from '@deskbuddy/types';
import type { TtsProvider } from './types';

export interface SpeechProviderParts {
  /** 音频转写实现，与 @deskbuddy/types SpeechProvider.transcribe 一致 */
  readonly transcribe: SpeechProvider['transcribe'];
  /** 语音合成提供方 */
  readonly tts: TtsProvider;
}

/**
 * 将包内 TtsProvider 与转写实现适配为 @deskbuddy/types 的 SpeechProvider。
 *
 * 说明：types 契约以「音频输入 → 转写」为核心，而桌面端 v1 的实时麦克风识别
 * 由 AsrProvider 的 start/stop/cancel 生命周期建模；此适配器供需要统一
 * SpeechProvider 形状的调用方使用（传入自定义 transcribe 即可）。
 */
export function createSpeechProvider(parts: SpeechProviderParts): SpeechProvider {
  return {
    transcribe: parts.transcribe,
    async synthesize(text: string, options?: SynthesizeOptions): Promise<AudioPlaybackHandle> {
      const handle = await parts.tts.speak(text, options ?? {});
      return handle;
    },
  };
}

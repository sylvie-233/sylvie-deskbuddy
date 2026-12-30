// 重新导出 @deskbuddy/types 中的语音契约，便于渲染进程统一从 @deskbuddy/speech 引用
export type {
  AudioPlaybackHandle,
  SpeechAudioInput,
  SpeechProvider,
  SynthesizeOptions,
  TranscriptResult,
} from '@deskbuddy/types';

// 抽象接口与控制器类型
export type * from './types';

// 浏览器 Web Speech API 最小结构化类型（供适配器注入与测试使用）
export type * from './browserTypes';

// 错误映射
export { createAppError, mapSpeechError } from './errors';

// 纯环境可用性检测
export {
  ASR_UNSUPPORTED_MESSAGE,
  TTS_UNSUPPORTED_MESSAGE,
  getAsrAvailability,
  getSpeechAvailability,
  getTtsAvailability,
} from './environment';

// TTS 适配器：Web Speech API
export {
  WebSpeechTtsProvider,
  mapSynthesisError,
  pickSpeechVoice,
} from './webSpeechTts';
export type { WebSpeechTtsProviderOptions } from './webSpeechTts';

// ASR 适配器：Web Speech Recognition
export { BrowserSpeechRecognitionAsrProvider } from './browserSpeechRecognitionAsr';
export type { BrowserSpeechRecognitionAsrProviderOptions } from './browserSpeechRecognitionAsr';

// 确定性 mock（测试 / E2E / 无麦克风降级）
export { MockAsrProvider, MockTtsProvider } from './mockProviders';
export type {
  MockAsrProviderOptions,
  MockAsrScriptEntry,
  MockAsrScriptItem,
  MockTtsProviderOptions,
} from './mockProviders';

// 编排器
export { SpeechController } from './speechController';

// 适配 @deskbuddy/types 的 SpeechProvider
export { createSpeechProvider } from './speechProvider';
export type { SpeechProviderParts } from './speechProvider';

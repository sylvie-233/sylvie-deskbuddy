import { describe, expect, it } from 'vitest';
import {
  ASR_UNSUPPORTED_MESSAGE,
  TTS_UNSUPPORTED_MESSAGE,
  createAppError,
  getAsrAvailability,
  getSpeechAvailability,
  getTtsAvailability,
  mapSpeechError,
} from '../src/index';

describe('createAppError', () => {
  it('未提供 message/retriable 时使用错误码默认值', () => {
    expect(createAppError('AUTH_NETWORK')).toEqual({
      code: 'AUTH_NETWORK',
      message: '网络连接失败，请检查网络后重试',
      retriable: true,
    });
    expect(createAppError('PERMISSION_DENIED')).toEqual({
      code: 'PERMISSION_DENIED',
      message: '权限不足',
      retriable: false,
    });
    expect(createAppError('INTERNAL_ERROR')).toEqual({
      code: 'INTERNAL_ERROR',
      message: '语音服务发生内部错误',
      retriable: true,
    });
  });

  it('自定义文案与可重试标记优先，空白文案回退默认值', () => {
    expect(createAppError('INTERNAL_ERROR', '  自定义错误  ', false)).toEqual({
      code: 'INTERNAL_ERROR',
      message: '自定义错误',
      retriable: false,
    });
    expect(createAppError('AUTH_NETWORK', '   ')).toEqual({
      code: 'AUTH_NETWORK',
      message: '网络连接失败，请检查网络后重试',
      retriable: true,
    });
    expect(createAppError('CHAT_CANCELLED', undefined, false)).toEqual({
      code: 'CHAT_CANCELLED',
      message: '操作已取消',
      retriable: false,
    });
  });
});

describe('mapSpeechError', () => {
  it('已是 AppError 时保留语义并补全缺省字段', () => {
    const existing = { code: 'AUTH_NETWORK' as const, message: '断网了', retriable: false };
    expect(mapSpeechError(existing)).toEqual(existing);

    expect(mapSpeechError({ code: 'PERMISSION_DENIED' })).toEqual({
      code: 'PERMISSION_DENIED',
      message: '权限不足',
      retriable: false,
    });
    expect(mapSpeechError({ code: 'INTERNAL_ERROR', message: '  ', retriable: false })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '语音服务发生内部错误',
      retriable: false,
    });
  });

  it('识别错误事件对象按错误码映射（大小写/空白不敏感）', () => {
    expect(mapSpeechError({ error: 'not-allowed' })).toEqual({
      code: 'PERMISSION_DENIED',
      message: '麦克风权限被拒绝，请在系统设置中允许访问',
      retriable: false,
    });
    expect(mapSpeechError({ error: 'service-not-allowed' })).toEqual({
      code: 'PERMISSION_DENIED',
      message: '系统未允许使用语音识别服务',
      retriable: false,
    });
    expect(mapSpeechError({ error: 'no-speech', message: '原始信息' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '未检测到语音，请重试',
      retriable: true,
    });
    expect(mapSpeechError({ error: 'aborted' })).toEqual({
      code: 'CHAT_CANCELLED',
      message: '语音识别已取消',
      retriable: true,
    });
    expect(mapSpeechError({ error: 'NETWORK' })).toEqual({
      code: 'AUTH_NETWORK',
      message: '语音识别网络异常，请检查网络后重试',
      retriable: true,
    });
    expect(mapSpeechError({ error: 'audio-capture' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '未检测到可用的麦克风设备',
      retriable: true,
    });
    expect(mapSpeechError({ error: 'language-not-supported' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '当前语言暂不支持语音识别',
      retriable: false,
    });
  });

  it('未知识别错误码优先使用事件 message，缺失时拼接错误码', () => {
    expect(mapSpeechError({ error: 'weird', message: ' 设备异常 ' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '设备异常',
      retriable: true,
    });
    expect(mapSpeechError({ error: '  weird  ' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '语音识别失败（weird）',
      retriable: true,
    });
    expect(mapSpeechError({ error: '   ' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '语音识别失败',
      retriable: true,
    });
  });

  it('支持识别错误码字符串与统一错误码字符串', () => {
    expect(mapSpeechError('not-allowed')).toEqual({
      code: 'PERMISSION_DENIED',
      message: '麦克风权限被拒绝，请在系统设置中允许访问',
      retriable: false,
    });
    expect(mapSpeechError('  NO-SPEECH  ')).toEqual({
      code: 'INTERNAL_ERROR',
      message: '未检测到语音，请重试',
      retriable: true,
    });
    expect(mapSpeechError('network')).toEqual({
      code: 'AUTH_NETWORK',
      message: '语音识别网络异常，请检查网络后重试',
      retriable: true,
    });
    expect(mapSpeechError('AUTH_QUOTA')).toEqual({
      code: 'AUTH_QUOTA',
      message: '额度不足',
      retriable: false,
    });
    expect(mapSpeechError('  CHAT_CANCELLED ')).toEqual({
      code: 'CHAT_CANCELLED',
      message: '操作已取消',
      retriable: true,
    });
    expect(mapSpeechError('未知故障')).toEqual({
      code: 'INTERNAL_ERROR',
      message: '未知故障',
      retriable: true,
    });
    expect(mapSpeechError('   ')).toEqual({
      code: 'INTERNAL_ERROR',
      message: '语音服务发生未知错误',
      retriable: true,
    });
  });

  it('支持 Error 实例与带 code/message 的对象', () => {
    expect(mapSpeechError(new Error('合成失败'))).toEqual({
      code: 'INTERNAL_ERROR',
      message: '合成失败',
      retriable: true,
    });

    const networkError = Object.assign(new Error('断网'), { code: 'AUTH_NETWORK' });
    expect(mapSpeechError(networkError)).toEqual({
      code: 'AUTH_NETWORK',
      message: '断网',
      retriable: true,
    });

    const customCodeError = Object.assign(new Error('未知错误码'), { code: 'E_CUSTOM' });
    expect(mapSpeechError(customCodeError)).toEqual({
      code: 'INTERNAL_ERROR',
      message: '未知错误码',
      retriable: true,
    });

    expect(mapSpeechError({ code: 'E_CUSTOM', message: '自定义异常' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '自定义异常',
      retriable: true,
    });
    expect(mapSpeechError({ code: 'E_CUSTOM' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '语音服务异常（E_CUSTOM）',
      retriable: true,
    });
    expect(mapSpeechError({ message: '只有消息' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '只有消息',
      retriable: true,
    });
  });

  it('null/undefined/数字等未知值统一映射为可重试 INTERNAL_ERROR', () => {
    for (const value of [null, undefined, 42, true, [], new Error('')]) {
      expect(mapSpeechError(value)).toEqual({
        code: 'INTERNAL_ERROR',
        message: '语音服务发生未知错误',
        retriable: true,
      });
    }
  });
});

describe('getSpeechAvailability 纯环境检测', () => {
  const fakeSynth = { speak: () => {}, cancel: () => {} };
  class FakeUtterance {}
  class FakeRecognition {}

  it('无 window 且 globalThis 无相关能力时 tts/asr 均不可用并给出原因', () => {
    const result = getSpeechAvailability({ window: undefined, globalThis: {} });
    expect(result).toEqual({
      tts: { available: false, reason: TTS_UNSUPPORTED_MESSAGE },
      asr: { available: false, reason: ASR_UNSUPPORTED_MESSAGE },
    });
    expect(TTS_UNSUPPORTED_MESSAGE).toBe('当前环境不支持系统语音');
    expect(ASR_UNSUPPORTED_MESSAGE).toBe('当前环境不支持语音识别');

    // Node 环境（未注入）同样不可用
    const real = getSpeechAvailability();
    expect(real.tts.available).toBe(false);
    expect(real.asr.available).toBe(false);
  });

  it('window 同时具备系统语音与语音识别能力时均可用', () => {
    const env = {
      window: {
        speechSynthesis: fakeSynth,
        SpeechSynthesisUtterance: FakeUtterance,
        SpeechRecognition: FakeRecognition,
      },
      globalThis: {},
    };
    expect(getSpeechAvailability(env)).toEqual({
      tts: { available: true },
      asr: { available: true },
    });
    expect(getTtsAvailability(env)).toEqual({ available: true });
    expect(getAsrAvailability(env)).toEqual({ available: true });
  });

  it('webkitSpeechRecognition 可作为 ASR 能力来源', () => {
    const env = {
      window: { webkitSpeechRecognition: FakeRecognition },
      globalThis: {},
    };
    expect(getAsrAvailability(env)).toEqual({ available: true });
    expect(getTtsAvailability(env)).toEqual({
      available: false,
      reason: TTS_UNSUPPORTED_MESSAGE,
    });
  });

  it('缺少 Utterance 构造器或 SpeechSynthesis 接口不完整时 TTS 不可用', () => {
    expect(getTtsAvailability({ window: { speechSynthesis: fakeSynth }, globalThis: {} })).toEqual({
      available: false,
      reason: TTS_UNSUPPORTED_MESSAGE,
    });
    expect(
      getTtsAvailability({
        window: { SpeechSynthesisUtterance: FakeUtterance },
        globalThis: {},
      }),
    ).toEqual({ available: false, reason: TTS_UNSUPPORTED_MESSAGE });
    expect(
      getTtsAvailability({
        window: {
          speechSynthesis: { speak: () => {} },
          SpeechSynthesisUtterance: FakeUtterance,
        },
        globalThis: {},
      }),
    ).toEqual({ available: false, reason: TTS_UNSUPPORTED_MESSAGE });
    expect(
      getTtsAvailability({
        window: {
          speechSynthesis: fakeSynth,
          SpeechSynthesisUtterance: 'not-a-constructor',
        },
        globalThis: {},
      }),
    ).toEqual({ available: false, reason: TTS_UNSUPPORTED_MESSAGE });
  });

  it('window 缺失时回退检查 globalThis，并容忍抛错的环境访问器', () => {
    const env = {
      window: undefined,
      globalThis: {
        speechSynthesis: fakeSynth,
        SpeechSynthesisUtterance: FakeUtterance,
        webkitSpeechRecognition: FakeRecognition,
      },
    };
    expect(getSpeechAvailability(env)).toEqual({
      tts: { available: true },
      asr: { available: true },
    });

    const throwingWindow = {};
    Object.defineProperty(throwingWindow, 'speechSynthesis', {
      get() {
        throw new Error('访问被拒绝');
      },
    });
    expect(
      getTtsAvailability({
        window: throwingWindow,
        globalThis: {
          speechSynthesis: fakeSynth,
          SpeechSynthesisUtterance: FakeUtterance,
        },
      }),
    ).toEqual({ available: true });

    expect(getTtsAvailability({ window: throwingWindow, globalThis: {} })).toEqual({
      available: false,
      reason: TTS_UNSUPPORTED_MESSAGE,
    });
  });
});

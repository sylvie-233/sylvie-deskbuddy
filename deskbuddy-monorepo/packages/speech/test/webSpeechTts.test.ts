import { describe, it, expect, vi } from 'vitest';
import {
  WebSpeechTtsProvider,
  mapSynthesisError,
  pickSpeechVoice,
} from '../src/index';
import type {
  SpeechSynthesisBoundaryEventLike,
  SpeechSynthesisErrorEventLike,
  SpeechSynthesisLike,
  SpeechSynthesisUtteranceLike,
  SpeechSynthesisVoiceLike,
  TtsPlaybackEvent,
} from '../src/index';

class FakeUtterance implements SpeechSynthesisUtteranceLike {
  text: string;
  lang = '';
  voice: SpeechSynthesisVoiceLike | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onstart: ((event?: unknown) => void) | null = null;
  onend: ((event?: unknown) => void) | null = null;
  onerror: ((event: SpeechSynthesisErrorEventLike) => void) | null = null;
  onboundary: ((event: SpeechSynthesisBoundaryEventLike) => void) | null = null;

  constructor(text = '') {
    this.text = text;
  }
}

class FakeSpeechSynthesis implements SpeechSynthesisLike {
  speaking = false;
  pending = false;
  paused = false;
  voices: SpeechSynthesisVoiceLike[] = [];
  spoken: FakeUtterance[] = [];
  cancelCount = 0;
  pauseCount = 0;
  resumeCount = 0;
  throwOnSpeak: unknown = null;

  speak(utterance: SpeechSynthesisUtteranceLike): void {
    if (this.throwOnSpeak !== null) throw this.throwOnSpeak;
    this.spoken.push(utterance as FakeUtterance);
    this.speaking = true;
  }

  cancel(): void {
    this.cancelCount += 1;
    this.speaking = false;
    this.paused = false;
  }

  pause(): void {
    this.pauseCount += 1;
    this.paused = true;
  }

  resume(): void {
    this.resumeCount += 1;
    this.paused = false;
  }

  getVoices(): SpeechSynthesisVoiceLike[] {
    return this.voices;
  }

  lastUtterance(): FakeUtterance {
    const last = this.spoken[this.spoken.length - 1];
    if (!last) throw new Error('尚未调用 speak');
    return last;
  }
}

const VOICES: SpeechSynthesisVoiceLike[] = [
  { name: 'English US', lang: 'en-US', voiceURI: 'en-US-1', default: true, localService: true },
  { name: 'Chinese Local', lang: 'zh-CN', voiceURI: 'zh-CN-local', localService: true },
  {
    name: 'Chinese Remote',
    lang: 'zh_CN',
    voiceURI: 'zh-CN-remote',
    default: true,
    localService: false,
  },
];

function createProvider(
  overrides: {
    voices?: SpeechSynthesisVoiceLike[];
    environment?: { window?: unknown; globalThis?: unknown };
    defaultRate?: number;
    defaultPitch?: number;
    defaultVolume?: number;
    lang?: string;
  } = {},
): { synth: FakeSpeechSynthesis; provider: WebSpeechTtsProvider } {
  const synth = new FakeSpeechSynthesis();
  synth.voices = overrides.voices ?? VOICES.map((voice) => ({ ...voice }));
  const provider = new WebSpeechTtsProvider({
    speechSynthesis: synth,
    SpeechSynthesisUtterance: FakeUtterance,
    environment: overrides.environment,
    defaultRate: overrides.defaultRate,
    defaultPitch: overrides.defaultPitch,
    defaultVolume: overrides.defaultVolume,
    lang: overrides.lang,
  });
  return { synth, provider };
}

describe('pickSpeechVoice', () => {
  it('按 options.voice 精确匹配 name 或 voiceURI，并支持忽略大小写', () => {
    expect(pickSpeechVoice(VOICES, 'Chinese Local')?.voiceURI).toBe('zh-CN-local');
    expect(pickSpeechVoice(VOICES, 'zh-CN-local')?.name).toBe('Chinese Local');
    expect(pickSpeechVoice(VOICES, 'chinese remote')?.voiceURI).toBe('zh-CN-remote');
  });

  it('未指定或未找到时优先 zh-CN，其次 zh，再按 default/local 偏好', () => {
    expect(pickSpeechVoice(VOICES)?.name).toBe('Chinese Remote');
    expect(pickSpeechVoice(VOICES, '不存在的音色')?.name).toBe('Chinese Remote');

    const localFirst: SpeechSynthesisVoiceLike[] = [
      { name: 'Remote', lang: 'zh-CN', localService: false },
      { name: 'Local', lang: 'zh-CN', localService: true },
    ];
    expect(pickSpeechVoice(localFirst)?.name).toBe('Local');

    const anyZh: SpeechSynthesisVoiceLike[] = [
      { name: 'TW', lang: 'zh-TW' },
      { name: 'US', lang: 'en-US' },
    ];
    expect(pickSpeechVoice(anyZh)?.name).toBe('TW');
  });

  it('无中文音色时回退系统默认音色或首个音色', () => {
    const noZh: SpeechSynthesisVoiceLike[] = [
      { name: 'GB', lang: 'en-GB' },
      { name: 'US', lang: 'en-US', default: true },
    ];
    expect(pickSpeechVoice(noZh)?.name).toBe('US');
    expect(pickSpeechVoice([{ name: 'JP', lang: 'ja-JP' }])?.name).toBe('JP');
    expect(pickSpeechVoice([])).toBeNull();
  });
});

describe('mapSynthesisError', () => {
  it('统一映射为 INTERNAL_ERROR 且可重试', () => {
    expect(mapSynthesisError({ error: 'not-allowed' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '系统语音播报被拒绝，请检查音频播放权限',
      retriable: true,
    });
    expect(mapSynthesisError({ error: 'synthesis-failed' })).toMatchObject({
      code: 'INTERNAL_ERROR',
      retriable: true,
    });
    expect(mapSynthesisError('network')).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: '系统语音合成网络异常',
      retriable: true,
    });
    expect(mapSynthesisError({ error: 'custom-code', message: '设备异常' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '设备异常',
      retriable: true,
    });
    expect(mapSynthesisError({ error: 'unknown-code' })).toEqual({
      code: 'INTERNAL_ERROR',
      message: '系统语音播报失败（unknown-code）',
      retriable: true,
    });
    expect(mapSynthesisError(undefined)).toEqual({
      code: 'INTERNAL_ERROR',
      message: '系统语音播报失败',
      retriable: true,
    });
  });
});

describe('WebSpeechTtsProvider 可用性', () => {
  it('注入依赖或环境存在 speechSynthesis + Utterance 时可用', () => {
    const { provider } = createProvider();
    expect(provider.isAvailable()).toBe(true);
    expect(provider.id).toBe('web-speech-tts');

    const synth = new FakeSpeechSynthesis();
    const fromWindow = new WebSpeechTtsProvider({
      environment: {
        window: { speechSynthesis: synth, SpeechSynthesisUtterance: FakeUtterance },
        globalThis: {},
      },
    });
    expect(fromWindow.isAvailable()).toBe(true);

    const fromGlobal = new WebSpeechTtsProvider({
      environment: {
        window: undefined,
        globalThis: { speechSynthesis: synth, SpeechSynthesisUtterance: FakeUtterance },
      },
    });
    expect(fromGlobal.isAvailable()).toBe(true);
  });

  it('无 window / 无 speechSynthesis 时不可用，speak 以扩展错误拒绝', async () => {
    const unavailable = new WebSpeechTtsProvider({
      environment: { window: undefined, globalThis: {} },
    });
    expect(unavailable.isAvailable()).toBe(false);

    const onEvent = vi.fn();
    await expect(unavailable.speak('你好', {}, onEvent)).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: '当前环境不支持系统语音',
      retriable: true,
    });
    expect(onEvent).not.toHaveBeenCalled();

    // 仅有 speechSynthesis 缺少构造器同样不可用
    const partial = new WebSpeechTtsProvider({
      speechSynthesis: new FakeSpeechSynthesis(),
      environment: { window: undefined, globalThis: {} },
    });
    expect(partial.isAvailable()).toBe(false);
  });
});

describe('WebSpeechTtsProvider.speak', () => {
  it('空文本立即返回已结束的无操作句柄，不创建 utterance、不触发事件', async () => {
    const { synth, provider } = createProvider();
    const onEvent = vi.fn();
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const handle = await provider.speak('   ', { onStart, onEnd }, onEvent);

    expect(handle.playing).toBe(false);
    expect(handle.isPlaying).toBe(false);
    await expect(handle.finished).resolves.toBeUndefined();
    expect(synth.spoken).toHaveLength(0);
    expect(onEvent).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();

    handle.stop();
    handle.pause();
    handle.resume();
    expect(synth.cancelCount).toBe(0);
    expect(synth.pauseCount).toBe(0);
  });

  it('设置默认参数：lang zh-CN、rate 1、pitch 1、volume 0.9、zh-CN 默认音色', async () => {
    const { synth, provider } = createProvider();
    const handle = await provider.speak('你好世界');

    const utterance = synth.lastUtterance();
    expect(utterance.text).toBe('你好世界');
    expect(utterance.lang).toBe('zh-CN');
    expect(utterance.rate).toBe(1);
    expect(utterance.pitch).toBe(1);
    expect(utterance.volume).toBe(0.9);
    expect(utterance.voice?.name).toBe('Chinese Remote');
    expect(handle.playing).toBe(true);
    expect(handle.isPlaying).toBe(true);
  });

  it('应用 options 中的 rate/pitch/volume/voice，并钳制越界值', async () => {
    const { synth, provider } = createProvider();
    await provider.speak('hi', { rate: 1.5, pitch: 1.2, volume: 0.5, voice: 'Chinese Local' });
    const first = synth.lastUtterance();
    expect(first.rate).toBe(1.5);
    expect(first.pitch).toBe(1.2);
    expect(first.volume).toBe(0.5);
    expect(first.voice?.name).toBe('Chinese Local');

    await provider.speak('hi', { rate: 100, pitch: -3, volume: 9 });
    const clamped = synth.lastUtterance();
    expect(clamped.rate).toBe(10);
    expect(clamped.pitch).toBe(0);
    expect(clamped.volume).toBe(1);

    await provider.speak('hi', { rate: Number.NaN, pitch: 0, volume: 0 });
    const nan = synth.lastUtterance();
    expect(nan.rate).toBe(1);
    expect(nan.pitch).toBe(0);
    expect(nan.volume).toBe(0);
  });

  it('按 start → boundary → end 顺序触发事件与 SynthesizeOptions 回调', async () => {
    const { synth, provider } = createProvider();
    const events: TtsPlaybackEvent[] = [];
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onEvent = vi.fn((event: TtsPlaybackEvent) => events.push(event));

    const handle = await provider.speak(
      '你好世界',
      { onStart, onEnd },
      onEvent,
    );
    expect(handle.playing).toBe(true);
    const utterance = synth.lastUtterance();

    utterance.onstart?.();
    expect(handle.playing).toBe(true);
    utterance.onboundary?.({ name: 'word', charIndex: 2, charLength: 2 });
    utterance.onboundary?.({ name: 'boundary', charIndex: 0 });
    // sentence 粒度与重复 start 被忽略
    utterance.onboundary?.({ name: 'sentence', charIndex: 4 });
    utterance.onstart?.();
    utterance.onboundary?.({ name: 'word', charIndex: -1, charLength: Number.NaN });

    expect(handle.playing).toBe(true);
    utterance.onend?.();
    expect(handle.playing).toBe(false);
    expect(handle.isPlaying).toBe(false);
    await expect(handle.finished).resolves.toBeUndefined();

    expect(events).toEqual([
      { type: 'start' },
      { type: 'boundary', charIndex: 2, charLength: 2 },
      { type: 'boundary', charIndex: 0 },
      { type: 'boundary', charIndex: 0 },
      { type: 'end' },
    ]);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledTimes(5);

    // 结束后迟到事件不再触发
    utterance.onstart?.();
    utterance.onboundary?.({ name: 'word', charIndex: 1 });
    utterance.onend?.();
    utterance.onerror?.({ error: 'synthesis-failed' });
    expect(events).toHaveLength(5);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('onerror 映射为 AppError 并通知 onEvent/onError，随后忽略 onend', async () => {
    const { synth, provider } = createProvider();
    const events: TtsPlaybackEvent[] = [];
    const onError = vi.fn();
    const handle = await provider.speak('你好', { onError }, (event) => events.push(event));
    const utterance = synth.lastUtterance();

    utterance.onstart?.();
    utterance.onerror?.({ error: 'not-allowed' });
    expect(handle.playing).toBe(false);
    await expect(handle.finished).resolves.toBeUndefined();

    expect(events).toEqual([
      { type: 'start' },
      {
        type: 'error',
        error: {
          code: 'INTERNAL_ERROR',
          message: '系统语音播报被拒绝，请检查音频播放权限',
          retriable: true,
        },
      },
    ]);
    expect(onError).toHaveBeenCalledWith('系统语音播报被拒绝，请检查音频播放权限');

    utterance.onend?.();
    utterance.onerror?.({ error: 'synthesis-failed' });
    expect(events).toHaveLength(2);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('stop() 取消底层合成、触发 end 事件并清理当前播报', async () => {
    const { synth, provider } = createProvider();
    const events: TtsPlaybackEvent[] = [];
    const onEnd = vi.fn();
    const handle = await provider.speak('你好', { onEnd }, (event) => events.push(event));
    const utterance = synth.lastUtterance();

    handle.stop();
    expect(handle.playing).toBe(false);
    expect(synth.cancelCount).toBe(1);
    await expect(handle.finished).resolves.toBeUndefined();
    expect(events).toEqual([{ type: 'end' }]);
    expect(onEnd).toHaveBeenCalledTimes(1);

    // 再次 stop 幂等；浏览器随后补发的 onend/onerror 被忽略
    handle.stop();
    utterance.onend?.();
    utterance.onerror?.({ error: 'interrupted' });
    expect(synth.cancelCount).toBe(1);
    expect(events).toHaveLength(1);

    // 当前播报已清理：provider.cancel() 不再触发 cancel
    provider.cancel();
    expect(synth.cancelCount).toBe(1);
  });

  it('pause()/resume() 切换 playing 并转调底层', async () => {
    const { synth, provider } = createProvider();
    const handle = await provider.speak('你好');

    handle.pause();
    expect(synth.pauseCount).toBe(1);
    expect(handle.playing).toBe(false);
    expect(handle.isPlaying).toBe(false);
    // 重复 pause 不重复调用
    handle.pause();
    expect(synth.pauseCount).toBe(1);

    handle.resume();
    expect(synth.resumeCount).toBe(1);
    expect(handle.playing).toBe(true);
    handle.resume();
    expect(synth.resumeCount).toBe(1);

    handle.stop();
    handle.pause();
    handle.resume();
    expect(synth.pauseCount).toBe(1);
    expect(synth.resumeCount).toBe(1);
  });

  it('cancel() 停止当前播报；再次 cancel 为空操作', async () => {
    const { synth, provider } = createProvider();
    const events: TtsPlaybackEvent[] = [];
    const handle = await provider.speak('你好', {}, (event) => events.push(event));

    provider.cancel();
    expect(handle.playing).toBe(false);
    expect(synth.cancelCount).toBe(1);
    await expect(handle.finished).resolves.toBeUndefined();
    expect(events).toEqual([{ type: 'end' }]);

    provider.cancel();
    expect(synth.cancelCount).toBe(1);
    expect(events).toHaveLength(1);
  });

  it('新播报先结束旧播报（同设备互斥）', async () => {
    const { synth, provider } = createProvider();
    const firstEvents: TtsPlaybackEvent[] = [];
    const secondEvents: TtsPlaybackEvent[] = [];
    const first = await provider.speak('第一句', {}, (event) => firstEvents.push(event));
    const firstUtterance = synth.lastUtterance();

    const second = await provider.speak('第二句', {}, (event) => secondEvents.push(event));
    expect(first.playing).toBe(false);
    expect(second.playing).toBe(true);
    await expect(first.finished).resolves.toBeUndefined();
    expect(firstEvents).toEqual([{ type: 'end' }]);
    expect(synth.cancelCount).toBe(1);
    expect(synth.spoken).toHaveLength(2);

    // 旧 utterance 的迟到事件不会影响新播报
    firstUtterance.onend?.();
    firstUtterance.onerror?.({ error: 'interrupted' });
    expect(second.playing).toBe(true);
    expect(firstEvents).toHaveLength(1);
  });

  it('end 回调中发起新播报不会被旧 cancel 误杀', async () => {
    const { synth, provider } = createProvider();
    let cancelCountInOnEnd = -1;
    let followUpPromise: Promise<unknown> | null = null;
    const first = await provider.speak('第一句', {
      onEnd: () => {
        cancelCountInOnEnd = synth.cancelCount;
        followUpPromise = provider.speak('第二句');
      },
    });

    first.stop();
    // 旧 cancel 先于回调执行，再通知监听方
    expect(cancelCountInOnEnd).toBe(1);
    expect(synth.spoken).toHaveLength(2);
    const secondUtterance = synth.lastUtterance();
    expect(secondUtterance.text).toBe('第二句');
    await (followUpPromise as Promise<unknown> | null);
    // 新播报未被旧 cancel 影响，仍处于播放中
    expect(synth.cancelCount).toBe(1);
    expect(secondUtterance.onend).not.toBeNull();
  });

  it('底层 speak 同步抛错时以 AppError 拒绝并发出 error 事件', async () => {
    const { synth, provider } = createProvider();
    synth.throwOnSpeak = new Error('audio device busy');
    const events: TtsPlaybackEvent[] = [];
    const onError = vi.fn();

    await expect(
      provider.speak('你好', { onError }, (event) => events.push(event)),
    ).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: 'audio device busy',
      retriable: true,
    });
    expect(events).toEqual([
      {
        type: 'error',
        error: { code: 'INTERNAL_ERROR', message: 'audio device busy', retriable: true },
      },
    ]);
    expect(onError).toHaveBeenCalledWith('audio device busy');

    // 异常后 current 已清理
    provider.cancel();
    expect(synth.cancelCount).toBe(0);

    synth.throwOnSpeak = 'boom';
    await expect(provider.speak('你好')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'boom',
      retriable: true,
    });

    synth.throwOnSpeak = { other: true };
    await expect(provider.speak('你好')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: '系统语音播报失败',
      retriable: true,
    });
  });

  it('外部回调抛错不会破坏播报状态机', async () => {
    const { synth, provider } = createProvider();
    const handle = await provider.speak(
      '你好',
      {
        onStart: () => {
          throw new Error('onStart 异常');
        },
        onEnd: () => {
          throw new Error('onEnd 异常');
        },
      },
      () => {
        throw new Error('onEvent 异常');
      },
    );
    const utterance = synth.lastUtterance();
    expect(() => utterance.onstart?.()).not.toThrow();
    expect(handle.playing).toBe(true);
    expect(() => utterance.onend?.()).not.toThrow();
    expect(handle.playing).toBe(false);
    await expect(handle.finished).resolves.toBeUndefined();
  });

  it('自定义默认参数与语言生效，getVoices 缺省/抛错时回退 null 音色', async () => {
    const synth = new FakeSpeechSynthesis();
    const explicit = new WebSpeechTtsProvider({
      speechSynthesis: synth,
      SpeechSynthesisUtterance: FakeUtterance,
      lang: 'en-US',
      defaultRate: 2,
      defaultPitch: 1.5,
      defaultVolume: 0.3,
    });
    await explicit.speak('hello');
    const utterance = synth.lastUtterance();
    expect(utterance.lang).toBe('en-US');
    expect(utterance.rate).toBe(2);
    expect(utterance.pitch).toBe(1.5);
    expect(utterance.volume).toBe(0.3);
    expect(utterance.voice).toBeNull();

    const brokenSynth = {
      speak: vi.fn(),
      cancel: vi.fn(),
      getVoices: () => {
        throw new Error('voices unavailable');
      },
    };
    const broken = new WebSpeechTtsProvider({
      speechSynthesis: brokenSynth,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    await broken.speak('你好');
    expect(broken.isAvailable()).toBe(true);
    expect(brokenSynth.speak).toHaveBeenCalledTimes(1);
  });
});

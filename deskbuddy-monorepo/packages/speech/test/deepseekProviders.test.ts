import { describe, expect, it, vi } from 'vitest';
import {
  DEEPSEEK_ASR_UNAVAILABLE_MESSAGE,
  DEEPSEEK_TTS_UNAVAILABLE_MESSAGE,
  DeepSeekAsrProvider,
  DeepSeekTtsProvider,
  mapRecorderError,
} from '../src/index';
import type {
  DeepSeekAudioRecorder,
  DeepSeekRecordedAudio,
  DeepSeekSynthesizeInput,
  DeepSeekTtsAudioBinding,
  DeepSeekTtsAudioElement,
  TtsPlaybackEvent,
} from '../src/index';

function makeAudio() {
  const state = {
    volume: 1,
    playCalls: 0,
    pauseCalls: 0,
    revoked: 0,
    resolvePlay: null as (() => void) | null,
    rejectPlay: null as ((error: unknown) => void) | null,
    syncPlayError: null as unknown,
    playResult: 'promise' as 'promise' | 'void',
  };
  const audio: DeepSeekTtsAudioElement = {
    volume: 1,
    onended: null,
    onerror: null,
    play: vi.fn(() => {
      state.playCalls += 1;
      if (state.syncPlayError !== null) throw state.syncPlayError;
      if (state.playResult === 'void') return undefined;
      return new Promise<void>((resolve, reject) => {
        state.resolvePlay = resolve;
        state.rejectPlay = reject;
      });
    }),
    pause: vi.fn(() => {
      state.pauseCalls += 1;
    }),
  };
  const factory = vi.fn((_blob: Blob): DeepSeekTtsAudioBinding => ({
    audio,
    revoke: () => {
      state.revoked += 1;
    },
  }));
  return { state, audio, factory };
}

const WAV = new Uint8Array(64);

describe('DeepSeekTtsProvider', () => {
  it('合成后播放音频并触发 start/end 事件', async () => {
    const { state, audio, factory } = makeAudio();
    const synthesize = vi.fn(async (_input: DeepSeekSynthesizeInput) => ({
      audio: WAV,
      mimeType: 'audio/wav',
    }));
    const provider = new DeepSeekTtsProvider({
      synthesize,
      resolveVoiceId: () => 'tide',
      resolveFilterMarkdown: () => false,
      createAudio: factory,
    });
    const events: TtsPlaybackEvent[] = [];
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const handle = await provider.speak(
      '  你好呀  ',
      { volume: 0.5, onStart, onEnd },
      (event) => events.push(event),
    );

    expect(synthesize).toHaveBeenCalledWith({ text: '你好呀', voiceId: 'tide', filterMarkdown: false });
    expect(factory).toHaveBeenCalledTimes(1);
    const blob = factory.mock.calls[0]?.[0];
    expect(blob?.type).toBe('audio/wav');
    expect(audio.volume).toBe(0.5);
    expect(events).toEqual([]);
    expect(handle.playing).toBe(true);

    state.resolvePlay?.();
    await Promise.resolve();
    expect(events).toEqual([{ type: 'start' }]);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(handle.playing).toBe(true);

    audio.onended?.(new Event('ended'));
    expect(events).toEqual([{ type: 'start' }, { type: 'end' }]);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(handle.playing).toBe(false);
    await handle.finished;
    expect(state.revoked).toBe(1);
  });

  it('播放进度 timeupdate 映射为 boundary 事件，停止后移除监听', async () => {
    const listeners = new Set<(event: Event) => void>();
    let currentTime = 0;
    let duration = 10;
    const playControl: { resolve: (() => void) | null } = { resolve: null };
    const audio: DeepSeekTtsAudioElement = {
      volume: 1,
      get currentTime() {
        return currentTime;
      },
      get duration() {
        return duration;
      },
      onended: null,
      onerror: null,
      play: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            playControl.resolve = resolve;
          }),
      ),
      pause: vi.fn(),
      addEventListener: vi.fn((_type: string, listener: (event: Event) => void) => {
        listeners.add(listener);
      }),
      removeEventListener: vi.fn((_type: string, listener: (event: Event) => void) => {
        listeners.delete(listener);
      }),
    };
    const binding: DeepSeekTtsAudioBinding = { audio, revoke: vi.fn() };
    const provider = new DeepSeekTtsProvider({
      synthesize: async () => ({ audio: WAV }),
      createAudio: () => binding,
    });
    const events: TtsPlaybackEvent[] = [];
    const handle = await provider.speak('  一二三四五六七八九十', {}, (event) =>
      events.push(event),
    );
    expect(audio.addEventListener).toHaveBeenCalledWith('timeupdate', expect.any(Function));
    expect(events).toEqual([]);

    const fireTimeUpdate = () => {
      for (const listener of [...listeners]) listener({} as Event);
    };
    // 尚未开始播放时不触发进度事件
    currentTime = 5;
    fireTimeUpdate();
    expect(events).toEqual([]);

    playControl.resolve?.();
    await Promise.resolve();
    expect(events).toEqual([{ type: 'start' }]);
    currentTime = 5;
    fireTimeUpdate();
    expect(events).toEqual([
      { type: 'start' },
      { type: 'boundary', charIndex: 7, charLength: 1 },
    ]);

    currentTime = 20;
    fireTimeUpdate();
    expect(events.at(-1)).toEqual({ type: 'boundary', charIndex: 11, charLength: 1 });

    // 非法时长/位置不触发
    duration = Number.NaN;
    fireTimeUpdate();
    duration = 10;
    currentTime = Number.NEGATIVE_INFINITY;
    fireTimeUpdate();
    expect(events).toHaveLength(3);

    handle.stop();
    expect(audio.removeEventListener).toHaveBeenCalledWith('timeupdate', expect.any(Function));
    currentTime = 7;
    fireTimeUpdate();
    expect(events.at(-1)).toEqual({ type: 'end' });
  });

  it('空文本返回已结束句柄且不发起合成', async () => {
    const { factory } = makeAudio();
    const synthesize = vi.fn(async () => ({ audio: WAV }));
    const provider = new DeepSeekTtsProvider({ synthesize, createAudio: factory });
    const handle = await provider.speak('   ');
    expect(synthesize).not.toHaveBeenCalled();
    expect(handle.playing).toBe(false);
    await handle.finished;
  });

  it('不可用时抛出明确错误', async () => {
    const { factory } = makeAudio();
    const synthesize = vi.fn(async () => ({ audio: WAV }));
    const provider = new DeepSeekTtsProvider({
      synthesize,
      isAvailable: () => false,
      createAudio: factory,
    });
    expect(provider.isAvailable()).toBe(false);
    await expect(provider.speak('你好')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: DEEPSEEK_TTS_UNAVAILABLE_MESSAGE,
    });
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('合成失败时透传 AppError', async () => {
    const { factory } = makeAudio();
    const provider = new DeepSeekTtsProvider({
      synthesize: async () => {
        throw { code: 'AUTH_INVALID_KEY', message: 'API Key 无效', retriable: false };
      },
      createAudio: factory,
    });
    await expect(provider.speak('你好')).rejects.toMatchObject({
      code: 'AUTH_INVALID_KEY',
      message: 'API Key 无效',
    });
  });

  it('等待合成期间 cancel 会丢弃迟到音频', async () => {
    const { factory } = makeAudio();
    const synth: { resolve?: (value: { audio: Uint8Array }) => void } = {};
    const provider = new DeepSeekTtsProvider({
      synthesize: () =>
        new Promise((resolve) => {
          synth.resolve = resolve;
        }),
      createAudio: factory,
    });
    const pending = provider.speak('你好');
    provider.cancel();
    synth.resolve?.({ audio: WAV });
    const handle = await pending;
    expect(handle.playing).toBe(false);
    expect(factory).not.toHaveBeenCalled();
  });

  it('新播报抢占旧播报并停止播放', async () => {
    const { state, factory } = makeAudio();
    let call = 0;
    const provider = new DeepSeekTtsProvider({
      synthesize: async () => {
        call += 1;
        return { audio: WAV, mimeType: 'audio/wav' };
      },
      createAudio: factory,
    });
    const first = await provider.speak('第一条');
    state.resolvePlay?.();
    await Promise.resolve();
    expect(first.playing).toBe(true);

    const second = await provider.speak('第二条');
    expect(first.playing).toBe(false);
    expect(state.revoked).toBe(1);
    expect(call).toBe(2);
    expect(second.playing).toBe(true);
  });

  it('停止、暂停、恢复与播放失败事件', async () => {
    const { state, audio, factory } = makeAudio();
    const provider = new DeepSeekTtsProvider({
      synthesize: async () => ({ audio: WAV }),
      createAudio: factory,
    });
    const events: TtsPlaybackEvent[] = [];
    const handle = await provider.speak('测试', {}, (event) => events.push(event));
    state.resolvePlay?.();
    await Promise.resolve();

    handle.pause();
    expect(audio.pause).toHaveBeenCalled();
    expect(handle.playing).toBe(false);
    handle.resume();
    expect(state.playCalls).toBe(2);
    expect(handle.playing).toBe(true);
    handle.stop();
    expect(handle.playing).toBe(false);
    expect(events).toEqual([{ type: 'start' }, { type: 'end' }]);
    await handle.finished;

    // 播放 Promise 拒绝：触发 error 事件而非抛出
    const second = makeAudio();
    const secondProvider = new DeepSeekTtsProvider({
      synthesize: async () => ({ audio: WAV }),
      createAudio: second.factory,
    });
    const errorEvents: TtsPlaybackEvent[] = [];
    const onError = vi.fn();
    const failed = await secondProvider.speak(
      '测试',
      { onError },
      (event) => errorEvents.push(event),
    );
    second.state.rejectPlay?.(new Error('autoplay blocked'));
    await Promise.resolve();
    await Promise.resolve();
    expect(failed.playing).toBe(false);
    expect(errorEvents[0]?.type).toBe('error');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toContain('语音播放失败');
    await failed.finished;
  });

  it('取消时停止当前播报', async () => {
    const { state, factory } = makeAudio();
    const provider = new DeepSeekTtsProvider({
      synthesize: async () => ({ audio: WAV }),
      createAudio: factory,
    });
    const handle = await provider.speak('测试');
    state.resolvePlay?.();
    await Promise.resolve();
    provider.cancel();
    expect(handle.playing).toBe(false);
    expect(state.revoked).toBe(1);
  });
});

function createRecorder(overrides: Partial<DeepSeekAudioRecorder> = {}) {
  const started = vi.fn(async () => undefined);
  const stopped = vi.fn(async (): Promise<DeepSeekRecordedAudio | null> => ({
    data: new Uint8Array([1, 2, 3, 4]),
    mimeType: 'audio/wav',
    fileName: 'speech.wav',
    durationMs: 800,
  }));
  const cancelled = vi.fn(async () => undefined);
  const recorder: DeepSeekAudioRecorder = {
    start: overrides.start ?? started,
    stop: overrides.stop ?? stopped,
    cancel: overrides.cancel ?? cancelled,
  };
  return { recorder, started, stopped, cancelled };
}

describe('DeepSeekAsrProvider', () => {
  it('start 录音，stop 上传并返回最终转写', async () => {
    const { recorder, started, stopped } = createRecorder();
    const transcribe = vi.fn(async () => ({ text: ' 你好世界 ', durationMs: 900, requestId: 'r1' }));
    const provider = new DeepSeekAsrProvider({ recorder, transcribe });

    await provider.start({ language: 'zh-CN' });
    expect(started).toHaveBeenCalledTimes(1);
    const result = await provider.stop();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(transcribe).toHaveBeenCalledWith({
      audio: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'audio/wav',
      fileName: 'speech.wav',
    });
    expect(result).toEqual({ text: '你好世界', isFinal: true, durationMs: 800 });
  });

  it('未开始录音时 stop 返回 null', async () => {
    const { recorder } = createRecorder();
    const provider = new DeepSeekAsrProvider({ recorder, transcribe: vi.fn() });
    await expect(provider.stop()).resolves.toBeNull();
  });

  it('不可用时拒绝 start', async () => {
    const { recorder, started } = createRecorder();
    const provider = new DeepSeekAsrProvider({
      recorder,
      transcribe: vi.fn(async () => ({ text: 'x' })),
      isAvailable: () => false,
    });
    expect(provider.isAvailable()).toBe(false);
    await expect(provider.start()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: DEEPSEEK_ASR_UNAVAILABLE_MESSAGE,
    });
    expect(started).not.toHaveBeenCalled();
  });

  it('将麦克风权限与设备异常映射为 AppError', async () => {
    const denied = createRecorder({
      start: async () => {
        throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      },
    });
    const providerDenied = new DeepSeekAsrProvider({
      recorder: denied.recorder,
      transcribe: vi.fn(async () => ({ text: 'x' })),
    });
    await expect(providerDenied.start()).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      retriable: false,
    });

    const missing = createRecorder({
      start: async () => {
        throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
      },
    });
    const providerMissing = new DeepSeekAsrProvider({
      recorder: missing.recorder,
      transcribe: vi.fn(async () => ({ text: 'x' })),
    });
    await expect(providerMissing.start()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: expect.stringContaining('麦克风'),
    });

    const busy = createRecorder({
      start: async () => {
        throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
      },
    });
    const providerBusy = new DeepSeekAsrProvider({
      recorder: busy.recorder,
      transcribe: vi.fn(async () => ({ text: 'x' })),
    });
    await expect(providerBusy.start()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: expect.stringContaining('占用'),
    });

    expect(mapRecorderError({ code: 'PERMISSION_DENIED', message: '自定义', retriable: false })).toEqual({
      code: 'PERMISSION_DENIED',
      message: '自定义',
      retriable: false,
    });
  });

  it('空录音、空白转写与转写失败分别报错', async () => {
    const empty = createRecorder({ stop: async () => null });
    const providerEmpty = new DeepSeekAsrProvider({
      recorder: empty.recorder,
      transcribe: vi.fn(async () => ({ text: 'ok' })),
    });
    await providerEmpty.start();
    await expect(providerEmpty.stop()).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    const normal = createRecorder();
    const blank = new DeepSeekAsrProvider({
      recorder: normal.recorder,
      transcribe: async () => ({ text: '   ' }),
    });
    await blank.start();
    await expect(blank.stop()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: expect.stringContaining('未检测到语音'),
    });

    const failing = new DeepSeekAsrProvider({
      recorder: normal.recorder,
      transcribe: async () => {
        throw { code: 'AUTH_NETWORK', message: '网络失败', retriable: true };
      },
    });
    await failing.start();
    await expect(failing.stop()).rejects.toMatchObject({ code: 'AUTH_NETWORK', message: '网络失败' });
  });

  it('cancel 丢弃录音与等待中的转写结果', async () => {
    const { recorder, cancelled } = createRecorder();
    const provider = new DeepSeekAsrProvider({
      recorder,
      transcribe: vi.fn(async () => ({ text: '不应返回' })),
    });
    await provider.start();
    await provider.cancel();
    expect(cancelled).toHaveBeenCalledTimes(1);
    await expect(provider.stop()).resolves.toBeNull();

    // 转写等待期间取消：stop 返回 null
    const pendingTranscribe: { resolve?: (value: { text: string }) => void } = {};
    const pendingProvider = new DeepSeekAsrProvider({
      recorder,
      transcribe: () =>
        new Promise((resolve) => {
          pendingTranscribe.resolve = resolve;
        }),
    });
    await pendingProvider.start();
    const pending = pendingProvider.stop();
    await pendingProvider.cancel();
    pendingTranscribe.resolve?.({ text: '迟到结果' });
    await expect(pending).resolves.toBeNull();
  });

  it('重复 start 会取消旧会话', async () => {
    const { recorder, started, cancelled } = createRecorder();
    const provider = new DeepSeekAsrProvider({
      recorder,
      transcribe: vi.fn(async () => ({ text: 'x' })),
    });
    await provider.start();
    await provider.start();
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledTimes(2);
  });
});

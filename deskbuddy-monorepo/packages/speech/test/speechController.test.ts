import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppError } from '@deskbuddy/types';
import {
  MockAsrProvider,
  MockTtsProvider,
  SpeechController,
  WebSpeechTtsProvider,
} from '../src/index';
import type {
  AsrProvider,
  SpeechControllerSettings,
  SpeechTranscriptResult,
  TtsPlaybackHandle,
  TtsProvider,
} from '../src/index';

afterEach(() => {
  vi.useRealTimers();
});

class ManualAsrProvider implements AsrProvider {
  readonly id = 'manual-asr';
  available = true;
  startCalls = 0;
  stopCalls = 0;
  cancelCalls = 0;
  startError: unknown = null;
  stopError: unknown = null;
  cancelError: unknown = null;
  stopResult: SpeechTranscriptResult | null = null;
  private listener: ((text: string) => void) | null = null;

  isAvailable(): boolean {
    return this.available;
  }

  async start(): Promise<void> {
    this.startCalls += 1;
    if (this.startError !== null) throw this.startError;
  }

  async stop(): Promise<SpeechTranscriptResult | null> {
    this.stopCalls += 1;
    if (this.stopError !== null) throw this.stopError;
    return this.stopResult;
  }

  async cancel(): Promise<void> {
    this.cancelCalls += 1;
    if (this.cancelError !== null) throw this.cancelError;
  }

  onPartial(listener: (text: string) => void): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  emitPartial(text: string): void {
    this.listener?.(text);
  }

  hasListener(): boolean {
    return this.listener !== null;
  }
}

function makeSettings(overrides: Partial<SpeechControllerSettings> = {}): SpeechControllerSettings {
  return {
    asrEnabled: true,
    ttsEnabled: true,
    ...overrides,
  };
}

function createNoopHandle(): TtsPlaybackHandle {
  return {
    playing: false,
    isPlaying: false,
    finished: Promise.resolve(),
    stop() {},
    pause() {},
    resume() {},
  };
}

describe('SpeechController 能力检测与设置开关', () => {
  it('isAsrAvailable/isTtsAvailable 反映提供方可用性', () => {
    const asr = new MockAsrProvider();
    const tts = new MockTtsProvider();
    const controller = new SpeechController({ asr, tts, getSettings: () => makeSettings() });
    expect(controller.isAsrAvailable()).toBe(true);
    expect(controller.isTtsAvailable()).toBe(true);
    expect(controller.speaking).toBe(false);
    expect(controller.listening).toBe(false);
    expect(controller.disposed).toBe(false);

    const empty = new SpeechController({ getSettings: () => makeSettings() });
    expect(empty.isAsrAvailable()).toBe(false);
    expect(empty.isTtsAvailable()).toBe(false);

    const unavailableTts = new WebSpeechTtsProvider({
      environment: { window: undefined, globalThis: {} },
    });
    const unavailableAsr = new ManualAsrProvider();
    unavailableAsr.available = false;
    const partial = new SpeechController({
      asr: unavailableAsr,
      tts: unavailableTts,
      getSettings: () => makeSettings(),
    });
    expect(partial.isAsrAvailable()).toBe(false);
    expect(partial.isTtsAvailable()).toBe(false);
  });

  it('asrEnabled=false 时 startListening 返回 false 且不调用提供方', async () => {
    const asr = new ManualAsrProvider();
    const startSpy = vi.spyOn(asr, 'start');
    const controller = new SpeechController({
      asr,
      getSettings: () => makeSettings({ asrEnabled: false }),
    });
    await expect(controller.startListening()).resolves.toBe(false);
    expect(startSpy).not.toHaveBeenCalled();
    expect(controller.listening).toBe(false);

    // 设置即时生效：打开开关后可正常开始
    const dynamicAsr = new ManualAsrProvider();
    let settings = makeSettings({ asrEnabled: false });
    const dynamic = new SpeechController({ asr: dynamicAsr, getSettings: () => settings });
    await expect(dynamic.startListening()).resolves.toBe(false);
    settings = makeSettings({ asrEnabled: true });
    await expect(dynamic.startListening()).resolves.toBe(true);
    expect(dynamicAsr.startCalls).toBe(1);
    await dynamic.cancelListening();
  });

  it('asr 缺失或不可用时 startListening 返回 false', async () => {
    const noAsr = new SpeechController({ getSettings: () => makeSettings() });
    await expect(noAsr.startListening()).resolves.toBe(false);

    const unavailable = new ManualAsrProvider();
    unavailable.available = false;
    const controller = new SpeechController({
      asr: unavailable,
      getSettings: () => makeSettings(),
    });
    await expect(controller.startListening()).resolves.toBe(false);
    expect(unavailable.startCalls).toBe(0);
  });

  it('ttsEnabled=false、空文本或未配置 TTS 时 speak 返回 null 且不调用提供方', async () => {
    const tts = new MockTtsProvider();
    const speakSpy = vi.spyOn(tts, 'speak');
    let settings = makeSettings({ ttsEnabled: false });
    const controller = new SpeechController({ tts, getSettings: () => settings });

    await expect(controller.speak('你好')).resolves.toBeNull();
    expect(speakSpy).not.toHaveBeenCalled();

    settings = makeSettings({ ttsEnabled: true });
    await expect(controller.speak('')).resolves.toBeNull();
    await expect(controller.speak('   ')).resolves.toBeNull();
    expect(speakSpy).not.toHaveBeenCalled();

    const noTts = new SpeechController({ getSettings: () => makeSettings() });
    await expect(noTts.speak('你好')).resolves.toBeNull();
  });

  it('TTS 提供方不可用时报 INTERNAL_ERROR 并返回 null', async () => {
    const tts = new WebSpeechTtsProvider({ environment: { window: undefined, globalThis: {} } });
    const states: boolean[] = [];
    const onError = vi.fn();
    const controller = new SpeechController({
      tts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
      onError,
    });
    const optsError = vi.fn();
    const expected: AppError = {
      code: 'INTERNAL_ERROR',
      message: '当前环境不支持系统语音',
      retriable: true,
    };

    await expect(controller.speak('你好', { onError: optsError })).resolves.toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expected);
    expect(optsError).toHaveBeenCalledTimes(1);
    expect(optsError).toHaveBeenCalledWith(expected);
    expect(states).toEqual([]);
    expect(controller.speaking).toBe(false);
  });
});

describe('SpeechController.speak 播报流程', () => {
  it('按设置传参，触发 start/boundary/end 事件与 speaking 状态变化', async () => {
    const tts = new MockTtsProvider();
    const speakSpy = vi.spyOn(tts, 'speak');
    const states: boolean[] = [];
    const onError = vi.fn();
    const sequence: string[] = [];
    const controller = new SpeechController({
      tts,
      getSettings: () =>
        makeSettings({ rate: 1.25, pitch: 0.8, volume: 0.5, voice: 'Chinese Local' }),
      onStateChange: (speaking) => {
        states.push(speaking);
        sequence.push(`state:${speaking}`);
      },
      onError,
    });

    const onStart = vi.fn(() => sequence.push('start'));
    const onBoundary = vi.fn((charIndex: number, charLength?: number) => {
      sequence.push(`boundary:${charIndex}:${charLength ?? 'none'}`);
    });
    const onEnd = vi.fn(() => sequence.push('end'));
    const onSpeechError = vi.fn();

    const handle = await controller.speak('你好', {
      onStart,
      onBoundary,
      onEnd,
      onError: onSpeechError,
    });
    expect(handle).not.toBeNull();
    if (!handle) throw new Error('speak 应返回句柄');

    // 播报开始前已同步进入 speaking 状态
    expect(controller.speaking).toBe(true);
    expect(states).toEqual([true]);
    expect(sequence).toEqual(['state:true']);

    const call = speakSpy.mock.calls[0];
    expect(call).toBeDefined();
    if (!call) throw new Error('未调用 tts.speak');
    expect(call[0]).toBe('你好');
    const passedOptions = call[1];
    expect(passedOptions?.rate).toBe(1.25);
    expect(passedOptions?.pitch).toBe(0.8);
    expect(passedOptions?.volume).toBe(0.5);
    expect(passedOptions?.voice).toBe('Chinese Local');
    expect(typeof passedOptions?.onStart).toBe('function');
    expect(typeof passedOptions?.onEnd).toBe('function');
    expect(typeof passedOptions?.onError).toBe('function');
    expect(typeof call[2]).toBe('function');

    await handle.finished;
    expect(controller.speaking).toBe(false);
    expect(states).toEqual([true, false]);
    expect(sequence).toEqual([
      'state:true',
      'start',
      'boundary:0:1',
      'boundary:1:1',
      'state:false',
      'end',
    ]);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onBoundary).toHaveBeenCalledTimes(2);
    expect(onBoundary).toHaveBeenNthCalledWith(1, 0, 1);
    expect(onBoundary).toHaveBeenNthCalledWith(2, 1, 1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onSpeechError).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('设置未提供音色/语速等可选字段时不向下传递 undefined', async () => {
    const tts = new MockTtsProvider();
    const speakSpy = vi.spyOn(tts, 'speak');
    const controller = new SpeechController({
      tts,
      getSettings: () => ({ asrEnabled: true, ttsEnabled: true }),
    });

    const handle = await controller.speak('hi');
    expect(handle).not.toBeNull();
    await handle?.finished;

    const passed = speakSpy.mock.calls[0]?.[1];
    expect(passed).toBeDefined();
    expect(passed?.rate).toBeUndefined();
    expect(passed?.pitch).toBeUndefined();
    expect(passed?.volume).toBeUndefined();
    expect(passed?.voice).toBeUndefined();
    expect('rate' in (passed ?? {})).toBe(false);
    expect(typeof passed?.onStart).toBe('function');
  });

  it('新播报先停止上一条（同设备互斥）且 speaking 状态不抖动', async () => {
    vi.useFakeTimers();
    const tts = new MockTtsProvider({ delayMs: 20 });
    const states: boolean[] = [];
    const controller = new SpeechController({
      tts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
    });

    const firstOnStart = vi.fn();
    const firstOnEnd = vi.fn();
    const first = await controller.speak('第一句', { onStart: firstOnStart, onEnd: firstOnEnd });
    expect(first).not.toBeNull();
    if (!first) throw new Error('缺少首个句柄');
    await vi.advanceTimersByTimeAsync(20);
    expect(firstOnStart).toHaveBeenCalledTimes(1);
    expect(states).toEqual([true]);
    expect(first.playing).toBe(true);

    const secondOnStart = vi.fn();
    const secondOnEnd = vi.fn();
    const second = await controller.speak('第二句', {
      onStart: secondOnStart,
      onEnd: secondOnEnd,
    });
    expect(second).not.toBeNull();
    if (!second) throw new Error('缺少第二个句柄');

    // 上一条被停止，新播报仍在进行，speaking 保持 true 不重复回调
    expect(first.playing).toBe(false);
    await expect(first.finished).resolves.toBeUndefined();
    expect(second.playing).toBe(true);
    expect(states).toEqual([true]);
    expect(firstOnEnd).not.toHaveBeenCalled();
    expect(secondOnStart).not.toHaveBeenCalled();
    expect(controller.speaking).toBe(true);

    await vi.runAllTimersAsync();
    await second.finished;
    expect(states).toEqual([true, false]);
    expect(secondOnStart).toHaveBeenCalledTimes(1);
    expect(secondOnEnd).toHaveBeenCalledTimes(1);
    expect(firstOnEnd).not.toHaveBeenCalled();
  });

  it('stopSpeaking 立即停止播报并触发状态 false；空闲时为无操作', async () => {
    vi.useFakeTimers();
    const tts = new MockTtsProvider({ delayMs: 20 });
    const states: boolean[] = [];
    const onError = vi.fn();
    const controller = new SpeechController({
      tts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
      onError,
    });

    controller.stopSpeaking();
    expect(states).toEqual([]);
    expect(controller.speaking).toBe(false);

    const onStart = vi.fn();
    const onEnd = vi.fn();
    const handle = await controller.speak('播报', { onStart, onEnd });
    expect(handle).not.toBeNull();
    if (!handle) throw new Error('缺少句柄');
    await vi.advanceTimersByTimeAsync(20);
    expect(onStart).toHaveBeenCalledTimes(1);

    controller.stopSpeaking();
    expect(controller.speaking).toBe(false);
    expect(handle.playing).toBe(false);
    expect(states).toEqual([true, false]);
    await expect(handle.finished).resolves.toBeUndefined();
    expect(onEnd).not.toHaveBeenCalled();

    // 后续定时器不再产生事件
    await vi.advanceTimersByTimeAsync(200);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();
    expect(states).toEqual([true, false]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('toggleSpeaking 在播报中停止、空闲时播报', async () => {
    vi.useFakeTimers();
    const tts = new MockTtsProvider({ delayMs: 20 });
    const states: boolean[] = [];
    const controller = new SpeechController({
      tts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
    });

    const first = await controller.toggleSpeaking('第一句');
    expect(first).not.toBeNull();
    if (!first) throw new Error('缺少句柄');
    expect(controller.speaking).toBe(true);

    await vi.advanceTimersByTimeAsync(20);
    const interrupted = await controller.toggleSpeaking('第二句');
    expect(interrupted).toBeNull();
    expect(controller.speaking).toBe(false);
    expect(first.playing).toBe(false);
    await expect(first.finished).resolves.toBeUndefined();

    const third = await controller.toggleSpeaking('第三句');
    expect(third).not.toBeNull();
    expect(controller.speaking).toBe(true);
    if (!third) throw new Error('缺少句柄');
    await vi.runAllTimersAsync();
    await third.finished;
    expect(states).toEqual([true, false, true, false]);
  });

  it('提供方同步发出 error 并拒绝时只上报一次错误并回收状态', async () => {
    const tts = new MockTtsProvider({ failWith: 'network' });
    const states: boolean[] = [];
    const onError = vi.fn();
    const controller = new SpeechController({
      tts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
      onError,
    });
    const optsError = vi.fn();
    const expected: AppError = {
      code: 'AUTH_NETWORK',
      message: '语音识别网络异常，请检查网络后重试',
      retriable: true,
    };

    await expect(controller.speak('你好', { onError: optsError })).resolves.toBeNull();
    expect(states).toEqual([true, false]);
    expect(controller.speaking).toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expected);
    expect(optsError).toHaveBeenCalledTimes(1);
    expect(optsError).toHaveBeenCalledWith(expected);
  });

  it('提供方未发事件但 finished 已结算时兜底收尾', async () => {
    const silentTts: TtsProvider = {
      id: 'silent',
      isAvailable: () => true,
      async speak() {
        return createNoopHandle();
      },
      cancel() {},
    };
    const states: boolean[] = [];
    const onError = vi.fn();
    const controller = new SpeechController({
      tts: silentTts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
      onError,
    });
    const onEnd = vi.fn();
    const handle = await controller.speak('静音', { onEnd });
    expect(handle).not.toBeNull();
    await handle?.finished;
    await Promise.resolve();
    expect(states).toEqual([true, false]);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    const deferredReject: { reject: ((error: Error) => void) | null } = { reject: null };
    const failingTts: TtsProvider = {
      id: 'failing',
      isAvailable: () => true,
      async speak() {
        const finished = new Promise<void>((_resolve, reject) => {
          deferredReject.reject = reject;
        });
        return {
          ...createNoopHandle(),
          playing: true,
          isPlaying: true,
          finished,
        };
      },
      cancel() {},
    };
    const failStates: boolean[] = [];
    const failError = vi.fn();
    const failing = new SpeechController({
      tts: failingTts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => failStates.push(speaking),
      onError: failError,
    });
    const failed = await failing.speak('失败');
    expect(failed).not.toBeNull();
    if (!failed) throw new Error('缺少句柄');
    expect(failStates).toEqual([true]);
    const rejectionCheck = expect(failed.finished).rejects.toThrow('播放失败');
    deferredReject.reject?.(new Error('播放失败'));
    await rejectionCheck;
    await Promise.resolve();
    expect(failStates).toEqual([true, false]);
    expect(failing.speaking).toBe(false);
    expect(failError).toHaveBeenCalledTimes(1);
    expect(failError).toHaveBeenCalledWith({
      code: 'INTERNAL_ERROR',
      message: '播放失败',
      retriable: true,
    });
  });

  it('speak 等待期间被 stopSpeaking 打断时回收延迟返回的句柄', async () => {
    const stopSpy = vi.fn();
    const deferredResolve: { resolve: ((handle: TtsPlaybackHandle) => void) | null } = {
      resolve: null,
    };
    const pendingTts: TtsProvider = {
      id: 'pending',
      isAvailable: () => true,
      speak() {
        return new Promise<TtsPlaybackHandle>((resolve) => {
          deferredResolve.resolve = resolve;
        });
      },
      cancel: vi.fn(),
    };
    const states: boolean[] = [];
    const controller = new SpeechController({
      tts: pendingTts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
    });

    const speakPromise = controller.speak('延迟播报');
    expect(states).toEqual([true]);
    controller.stopSpeaking();
    expect(states).toEqual([true, false]);
    expect(pendingTts.cancel).toHaveBeenCalledTimes(1);

    const lateHandle: TtsPlaybackHandle = {
      ...createNoopHandle(),
      playing: true,
      isPlaying: true,
      stop: stopSpy,
    };
    deferredResolve.resolve?.(lateHandle);
    await expect(speakPromise).resolves.toBeNull();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(controller.speaking).toBe(false);
  });

  it('外部状态回调抛错不影响播报流程', async () => {
    const tts = new MockTtsProvider();
    const controller = new SpeechController({
      tts,
      getSettings: () => makeSettings(),
      onStateChange: () => {
        throw new Error('UI 回调异常');
      },
    });
    const handle = await controller.speak('你好');
    expect(handle).not.toBeNull();
    expect(controller.speaking).toBe(true);
    await handle?.finished;
    expect(controller.speaking).toBe(false);
  });
});

describe('SpeechController 语音识别流程', () => {
  it('startListening/stopListening 转发语言选项、中间结果与最终转写', async () => {
    const asr = new MockAsrProvider({ transcripts: ['你好世界'] });
    const startSpy = vi.spyOn(asr, 'start');
    const stopSpy = vi.spyOn(asr, 'stop');
    const partials: string[] = [];
    const states: boolean[] = [];
    const controller = new SpeechController({
      asr,
      getSettings: () => makeSettings(),
      onPartialTranscript: (text) => partials.push(text),
      onStateChange: (speaking) => states.push(speaking),
    });

    await expect(controller.startListening({ language: 'en-US' })).resolves.toBe(true);
    expect(controller.listening).toBe(true);
    expect(startSpy).toHaveBeenCalledWith({ language: 'en-US' });
    expect(partials).toEqual(['你好世界']);
    expect(states).toEqual([]);

    await expect(controller.stopListening()).resolves.toEqual({
      text: '你好世界',
      isFinal: true,
    });
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(controller.listening).toBe(false);

    // 未在监听时再次 stop 返回 null
    await expect(controller.stopListening()).resolves.toBeNull();
    // 识别失败项通过 onError 上报并返回 null
    const failing = new MockAsrProvider({ transcripts: [{ text: 'x', error: 'not-allowed' }] });
    const errors: AppError[] = [];
    const failController = new SpeechController({
      asr: failing,
      getSettings: () => makeSettings(),
      onError: (error) => errors.push(error),
    });
    await expect(failController.startListening()).resolves.toBe(true);
    await expect(failController.stopListening()).resolves.toBeNull();
    expect(errors).toEqual([
      { code: 'PERMISSION_DENIED', message: '麦克风权限被拒绝，请在系统设置中允许访问', retriable: false },
    ]);
    expect(failController.listening).toBe(false);
  });

  it('中间结果仅在监听期间转发；最终结果做 trim 并强制 isFinal', async () => {
    const asr = new ManualAsrProvider();
    asr.stopResult = { text: '  最终结果  ', isFinal: false, confidence: 0.7, durationMs: 120 };
    const partials: string[] = [];
    const controller = new SpeechController({
      asr,
      getSettings: () => makeSettings(),
      onPartialTranscript: (text) => partials.push(text),
    });

    // 未开始监听时的中间结果被忽略
    asr.emitPartial('空闲');
    expect(partials).toEqual([]);

    await expect(controller.startListening()).resolves.toBe(true);
    asr.emitPartial('中间');
    expect(partials).toEqual(['中间']);

    await expect(controller.stopListening()).resolves.toEqual({
      text: '最终结果',
      isFinal: true,
      confidence: 0.7,
      durationMs: 120,
    });
    // 监听结束后的迟到中间结果被忽略
    asr.emitPartial('迟到');
    expect(partials).toEqual(['中间']);

    // 空白结果视为无结果
    asr.stopResult = { text: '   ', isFinal: true };
    await expect(controller.startListening()).resolves.toBe(true);
    await expect(controller.stopListening()).resolves.toBeNull();
  });

  it('start/stop/cancel 异常经 onError 上报且不抛出', async () => {
    const asr = new ManualAsrProvider();
    const errors: AppError[] = [];
    const controller = new SpeechController({
      asr,
      getSettings: () => makeSettings(),
      onError: (error) => errors.push(error),
    });

    asr.startError = 'not-allowed';
    await expect(controller.startListening()).resolves.toBe(false);
    expect(controller.listening).toBe(false);
    expect(errors[0]).toMatchObject({ code: 'PERMISSION_DENIED', retriable: false });

    asr.startError = null;
    asr.stopError = 'network';
    await expect(controller.startListening()).resolves.toBe(true);
    await expect(controller.stopListening()).resolves.toBeNull();
    expect(controller.listening).toBe(false);
    expect(errors[1]).toMatchObject({ code: 'AUTH_NETWORK', retriable: true });

    asr.stopError = null;
    await expect(controller.startListening()).resolves.toBe(true);
    asr.cancelError = new Error('取消失败');
    await expect(controller.cancelListening()).resolves.toBeUndefined();
    expect(controller.listening).toBe(false);
    expect(errors[2]).toEqual({
      code: 'INTERNAL_ERROR',
      message: '取消失败',
      retriable: true,
    });

    // 停止状态下 cancel 仍调用提供方（保证清理会话）
    const before = asr.cancelCalls;
    asr.cancelError = null;
    await controller.cancelListening();
    expect(asr.cancelCalls).toBe(before + 1);
  });

  it('cancelListening 丢弃本次识别且不消耗脚本项', async () => {
    const asr = new MockAsrProvider({ transcripts: ['第一句'] });
    const controller = new SpeechController({ asr, getSettings: () => makeSettings() });

    await expect(controller.startListening()).resolves.toBe(true);
    await controller.cancelListening();
    expect(controller.listening).toBe(false);
    await expect(controller.stopListening()).resolves.toBeNull();

    await expect(controller.startListening()).resolves.toBe(true);
    await expect(controller.stopListening()).resolves.toEqual({ text: '第一句', isFinal: true });
  });

  it('重复 startListening 先取消旧会话再建立新会话', async () => {
    const asr = new MockAsrProvider({ transcripts: ['同一句'] });
    const cancelSpy = vi.spyOn(asr, 'cancel');
    const startSpy = vi.spyOn(asr, 'start');
    const controller = new SpeechController({ asr, getSettings: () => makeSettings() });

    await expect(controller.startListening()).resolves.toBe(true);
    expect(startSpy).toHaveBeenCalledTimes(1);
    await expect(controller.startListening()).resolves.toBe(true);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(controller.listening).toBe(true);
    await controller.cancelListening();
  });

  it('开始录音前停止当前 TTS 播报', async () => {
    vi.useFakeTimers();
    const tts = new MockTtsProvider({ delayMs: 20 });
    const asr = new MockAsrProvider({ transcripts: ['听完啦'] });
    const states: boolean[] = [];
    const onEnd = vi.fn();
    const partials: string[] = [];
    const controller = new SpeechController({
      asr,
      tts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
      onPartialTranscript: (text) => partials.push(text),
    });

    const handle = await controller.speak('正在播报', { onEnd });
    expect(handle).not.toBeNull();
    if (!handle) throw new Error('缺少句柄');
    await vi.advanceTimersByTimeAsync(20);
    expect(controller.speaking).toBe(true);
    expect(states).toEqual([true]);

    await expect(controller.startListening()).resolves.toBe(true);
    expect(controller.speaking).toBe(false);
    expect(handle.playing).toBe(false);
    await expect(handle.finished).resolves.toBeUndefined();
    expect(states).toEqual([true, false]);
    expect(onEnd).not.toHaveBeenCalled();
    expect(controller.listening).toBe(true);
    expect(partials).toEqual(['听完啦']);

    await expect(controller.stopListening()).resolves.toEqual({ text: '听完啦', isFinal: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(states).toEqual([true, false]);
  });
});

describe('SpeechController.dispose', () => {
  it('释放时停止播报、取消识别、解除订阅，并使后续操作成为无操作', async () => {
    vi.useFakeTimers();
    const asr = new ManualAsrProvider();
    const tts = new MockTtsProvider({ delayMs: 20 });
    const states: boolean[] = [];
    const errors: AppError[] = [];
    const partials: string[] = [];
    const controller = new SpeechController({
      asr,
      tts,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
      onError: (error) => errors.push(error),
      onPartialTranscript: (text) => partials.push(text),
    });

    await expect(controller.startListening()).resolves.toBe(true);
    expect(asr.hasListener()).toBe(true);
    asr.emitPartial('进行中');
    expect(partials).toEqual(['进行中']);

    const handle = await controller.speak('播报中');
    expect(handle).not.toBeNull();
    if (!handle) throw new Error('缺少句柄');
    await vi.advanceTimersByTimeAsync(20);
    expect(controller.speaking).toBe(true);
    expect(states).toEqual([true]);

    controller.dispose();
    expect(controller.disposed).toBe(true);
    expect(controller.speaking).toBe(false);
    expect(controller.listening).toBe(false);
    expect(states).toEqual([true, false]);
    expect(asr.cancelCalls).toBe(1);
    expect(asr.hasListener()).toBe(false);
    expect(handle.playing).toBe(false);
    await expect(handle.finished).resolves.toBeUndefined();
    expect(errors).toEqual([]);

    expect(controller.isAsrAvailable()).toBe(false);
    expect(controller.isTtsAvailable()).toBe(false);
    await expect(controller.startListening()).resolves.toBe(false);
    await expect(controller.stopListening()).resolves.toBeNull();
    await controller.cancelListening();
    await expect(controller.speak('再次')).resolves.toBeNull();
    await expect(controller.toggleSpeaking('再次')).resolves.toBeNull();
    controller.stopSpeaking();
    expect(asr.startCalls).toBe(1);
    expect(asr.cancelCalls).toBe(1);
    expect(partials).toEqual(['进行中']);
    expect(states).toEqual([true, false]);

    // 幂等释放
    controller.dispose();
    expect(asr.cancelCalls).toBe(1);
    expect(states).toEqual([true, false]);
  });

  it('未播报时 dispose 不触发状态回调', () => {
    const asr = new ManualAsrProvider();
    const states: boolean[] = [];
    const controller = new SpeechController({
      asr,
      getSettings: () => makeSettings(),
      onStateChange: (speaking) => states.push(speaking),
    });
    controller.dispose();
    expect(states).toEqual([]);
    expect(asr.cancelCalls).toBe(1);
    expect(controller.disposed).toBe(true);
  });
});

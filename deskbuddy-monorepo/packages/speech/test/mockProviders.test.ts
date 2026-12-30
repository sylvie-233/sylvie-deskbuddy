import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockAsrProvider, MockTtsProvider } from '../src/index';
import type { TtsPlaybackEvent } from '../src/index';

afterEach(() => {
  vi.useRealTimers();
});

describe('MockAsrProvider', () => {
  it('默认可用，start 预览中间结果，stop 返回脚本转写', async () => {
    const provider = new MockAsrProvider();
    expect(provider.isAvailable()).toBe(true);
    expect(provider.id).toBe('mock-asr');

    const partials: string[] = [];
    provider.onPartial((text) => partials.push(text));
    await provider.start();
    expect(partials).toEqual(['模拟语音输入']);

    await expect(provider.stop()).resolves.toEqual({
      text: '模拟语音输入',
      isFinal: true,
    });
    await expect(provider.stop()).resolves.toBeNull();
  });

  it('按脚本顺序返回转写并循环，支持 confidence 与错误项', async () => {
    const provider = new MockAsrProvider({
      id: 'scripted-asr',
      transcripts: [
        '第一句',
        { text: '第二句', confidence: 0.8 },
        { text: '第三句', error: 'no-speech' },
        { text: '第四句', confidence: 2 },
      ],
    });
    expect(provider.id).toBe('scripted-asr');
    const partials: string[] = [];
    provider.onPartial((text) => partials.push(text));

    await provider.start();
    await expect(provider.stop()).resolves.toEqual({ text: '第一句', isFinal: true });

    await provider.start();
    await expect(provider.stop()).resolves.toEqual({
      text: '第二句',
      isFinal: true,
      confidence: 0.8,
    });

    await provider.start();
    await expect(provider.stop()).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: '未检测到语音，请重试',
      retriable: true,
    });

    await provider.start();
    await expect(provider.stop()).resolves.toEqual({
      text: '第四句',
      isFinal: true,
      confidence: 1,
    });

    // 循环回第一句
    await provider.start();
    await expect(provider.stop()).resolves.toEqual({ text: '第一句', isFinal: true });

    // 错误项不产生中间结果预览
    expect(partials).toEqual(['第一句', '第二句', '第四句', '第一句']);
  });

  it('loop=false 时脚本用尽后返回 null；空脚本始终返回 null', async () => {
    const provider = new MockAsrProvider({ transcripts: ['仅一次'], loop: false });
    await provider.start();
    await expect(provider.stop()).resolves.toEqual({ text: '仅一次', isFinal: true });

    await provider.start();
    await expect(provider.stop()).resolves.toBeNull();
    await provider.start();
    await expect(provider.stop()).resolves.toBeNull();

    const empty = new MockAsrProvider({ transcripts: [] });
    const partials: string[] = [];
    empty.onPartial((text) => partials.push(text));
    await empty.start();
    await expect(empty.stop()).resolves.toBeNull();
    expect(partials).toEqual([]);
  });

  it('取消不消耗脚本项，未 start 时 stop 返回 null', async () => {
    const provider = new MockAsrProvider({ transcripts: ['保留这一句', '下一句'] });
    await expect(provider.stop()).resolves.toBeNull();

    await provider.start();
    await provider.cancel();
    await expect(provider.stop()).resolves.toBeNull();

    await provider.start();
    await expect(provider.stop()).resolves.toEqual({ text: '保留这一句', isFinal: true });
  });

  it('支持自定义 AppError 与空白文本脚本', async () => {
    const appError = { code: 'AUTH_NETWORK' as const, message: '自定义网络错误', retriable: false };
    const provider = new MockAsrProvider({
      transcripts: [{ text: '失败', error: appError }, '   '],
    });
    await provider.start();
    await expect(provider.stop()).rejects.toEqual(appError);

    await provider.start();
    await expect(provider.stop()).resolves.toBeNull();
  });

  it('delayMs 生效：延迟到期后才返回结果', async () => {
    vi.useFakeTimers();
    const provider = new MockAsrProvider({ transcripts: ['延迟结果'], delayMs: 20 });
    const partials: string[] = [];
    provider.onPartial((text) => partials.push(text));
    await provider.start();
    // start 的中间结果预览不等待延迟
    expect(partials).toEqual(['延迟结果']);

    let resolved = false;
    const stopPromise = provider.stop().then((result) => {
      resolved = true;
      return result;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    vi.advanceTimersByTime(19);
    await Promise.resolve();
    expect(resolved).toBe(false);

    vi.advanceTimersByTime(1);
    await expect(stopPromise).resolves.toEqual({ text: '延迟结果', isFinal: true });
    expect(resolved).toBe(true);
  });

  it('取消订阅后不再收到中间结果，监听方异常不影响其它监听方', async () => {
    const provider = new MockAsrProvider({ transcripts: ['一', '二', '三'] });
    const received: string[] = [];
    const throwing = vi.fn(() => {
      throw new Error('监听异常');
    });
    provider.onPartial(throwing);
    const unsubscribe = provider.onPartial((text) => received.push(text));

    await provider.start();
    expect(received).toEqual(['一']);
    expect(throwing).toHaveBeenCalledWith('一');

    unsubscribe();
    await provider.stop();
    await provider.start();
    expect(received).toEqual(['一']);
    expect(throwing).toHaveBeenCalledTimes(2);

    await provider.stop();
  });
});

describe('MockTtsProvider', () => {
  it('默认可用，空文本立即返回已结束句柄且不触发事件', async () => {
    const provider = new MockTtsProvider();
    expect(provider.isAvailable()).toBe(true);
    expect(provider.id).toBe('mock-tts');

    const events: TtsPlaybackEvent[] = [];
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onError = vi.fn();
    const handle = await provider.speak(
      '   ',
      { onStart, onEnd, onError },
      (event) => events.push(event),
    );

    expect(handle.playing).toBe(false);
    expect(handle.isPlaying).toBe(false);
    await expect(handle.finished).resolves.toBeUndefined();
    expect(events).toEqual([]);
    expect(onStart).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('默认按 start → 逐字 boundary → end 顺序异步触发事件与回调', async () => {
    const provider = new MockTtsProvider({ id: 'e2e-tts' });
    expect(provider.id).toBe('e2e-tts');
    const events: TtsPlaybackEvent[] = [];
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onError = vi.fn();
    const handle = await provider.speak(
      '你好',
      { onStart, onEnd, onError },
      (event) => events.push(event),
    );

    // 事件异步触发，speak 返回时仍处于播放中
    expect(handle.playing).toBe(true);
    expect(handle.isPlaying).toBe(true);
    expect(events).toEqual([]);

    await handle.finished;
    expect(handle.playing).toBe(false);
    expect(handle.isPlaying).toBe(false);
    expect(events).toEqual([
      { type: 'start' },
      { type: 'boundary', charIndex: 0, charLength: 1 },
      { type: 'boundary', charIndex: 1, charLength: 1 },
      { type: 'end' },
    ]);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('boundarySize 控制边界步长，末段按剩余长度截断', async () => {
    const provider = new MockTtsProvider({ boundarySize: 2 });
    const events: TtsPlaybackEvent[] = [];
    const handle = await provider.speak('abcde', {}, (event) => events.push(event));
    await handle.finished;

    expect(events).toEqual([
      { type: 'start' },
      { type: 'boundary', charIndex: 0, charLength: 2 },
      { type: 'boundary', charIndex: 2, charLength: 2 },
      { type: 'boundary', charIndex: 4, charLength: 1 },
      { type: 'end' },
    ]);
  });

  it('stop() 立即以 end 收尾，取消当前播报并清理引用', async () => {
    vi.useFakeTimers();
    const provider = new MockTtsProvider({ delayMs: 10 });
    const events: TtsPlaybackEvent[] = [];
    const onEnd = vi.fn();
    const handle = await provider.speak('你好', { onEnd }, (event) => events.push(event));

    vi.advanceTimersByTime(10);
    await Promise.resolve();
    expect(events).toEqual([{ type: 'start' }]);

    handle.stop();
    expect(handle.playing).toBe(false);
    expect(events).toEqual([{ type: 'start' }, { type: 'end' }]);
    expect(onEnd).toHaveBeenCalledTimes(1);
    await expect(handle.finished).resolves.toBeUndefined();

    // 再次 stop 幂等，不再触发事件
    handle.stop();
    expect(events).toHaveLength(2);
    expect(onEnd).toHaveBeenCalledTimes(1);

    // 推进后续定时器不会补发边界或 end
    vi.advanceTimersByTime(100);
    await Promise.resolve();
    expect(events).toHaveLength(2);

    // 当前播报已清理：provider.cancel 无副作用
    provider.cancel();
    expect(events).toHaveLength(2);
  });

  it('cancel() 停止当前播报；新播报先结束旧播报（同设备互斥）', async () => {
    vi.useFakeTimers();
    const provider = new MockTtsProvider({ delayMs: 10, boundarySize: 10 });

    const firstEvents: TtsPlaybackEvent[] = [];
    const first = await provider.speak('旧句子', {}, (event) => firstEvents.push(event));
    vi.advanceTimersByTime(10);
    await Promise.resolve();
    expect(firstEvents).toEqual([{ type: 'start' }]);

    const secondEvents: TtsPlaybackEvent[] = [];
    const second = await provider.speak('新句子', {}, (event) => secondEvents.push(event));
    expect(first.playing).toBe(false);
    expect(second.playing).toBe(true);
    await expect(first.finished).resolves.toBeUndefined();
    expect(firstEvents).toEqual([{ type: 'start' }, { type: 'end' }]);

    provider.cancel();
    expect(second.playing).toBe(false);
    expect(secondEvents).toEqual([{ type: 'end' }]);
    await expect(second.finished).resolves.toBeUndefined();
    provider.cancel();
    expect(secondEvents).toHaveLength(1);
  });

  it('pause()/resume() 暂停并恢复事件推进', async () => {
    vi.useFakeTimers();
    const provider = new MockTtsProvider({ delayMs: 0 });
    const events: TtsPlaybackEvent[] = [];
    const handle = await provider.speak('ab', {}, (event) => events.push(event));

    handle.pause();
    expect(handle.playing).toBe(false);
    expect(handle.isPlaying).toBe(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(events).toEqual([]);
    // 暂停期间不受事件影响
    expect(handle.playing).toBe(false);

    handle.resume();
    expect(handle.playing).toBe(true);
    await vi.runAllTimersAsync();
    await handle.finished;
    expect(handle.playing).toBe(false);
    expect(events).toEqual([
      { type: 'start' },
      { type: 'boundary', charIndex: 0, charLength: 1 },
      { type: 'boundary', charIndex: 1, charLength: 1 },
      { type: 'end' },
    ]);

    // 结束后 pause/resume 无操作
    handle.pause();
    handle.resume();
    expect(handle.playing).toBe(false);
  });

  it('failWith 触发 error 事件并以 AppError 拒绝', async () => {
    const provider = new MockTtsProvider({ failWith: 'no-speech' });
    const events: TtsPlaybackEvent[] = [];
    const onError = vi.fn();

    await expect(
      provider.speak('你好', { onError }, (event) => events.push(event)),
    ).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: '未检测到语音，请重试',
      retriable: true,
    });
    expect(events).toEqual([
      {
        type: 'error',
        error: { code: 'INTERNAL_ERROR', message: '未检测到语音，请重试', retriable: true },
      },
    ]);
    expect(onError).toHaveBeenCalledWith('未检测到语音，请重试');

    // 已是 AppError 的自定义错误原样保留
    const customError = { code: 'PERMISSION_DENIED' as const, message: '无音频权限', retriable: false };
    const custom = new MockTtsProvider({ failWith: customError });
    await expect(custom.speak('你好')).rejects.toEqual(customError);

    // 空文本优先返回空句柄，不触发失败
    await expect(custom.speak('  ')).resolves.toMatchObject({ playing: false });
  });

  it('外部回调抛错不会中断事件链与 finished 结算', async () => {
    const provider = new MockTtsProvider();
    const events: TtsPlaybackEvent[] = [];
    const handle = await provider.speak(
      'ab',
      {
        onStart: () => {
          throw new Error('onStart 异常');
        },
        onEnd: () => {
          throw new Error('onEnd 异常');
        },
      },
      (event) => {
        events.push(event);
        if (event.type === 'start') throw new Error('onEvent 异常');
      },
    );
    await expect(handle.finished).resolves.toBeUndefined();
    expect(events.map((event) => event.type)).toEqual(['start', 'boundary', 'boundary', 'end']);
  });

  it('delayMs 控制事件节奏，stop 可中断等待中的延迟', async () => {
    vi.useFakeTimers();
    const provider = new MockTtsProvider({ delayMs: 15 });
    const events: TtsPlaybackEvent[] = [];
    const handle = await provider.speak('x', {}, (event) => events.push(event));

    await vi.advanceTimersByTimeAsync(14);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual([{ type: 'start' }]);
    await vi.advanceTimersByTimeAsync(15);
    // boundary 与 end 分属两个步骤，各占一个延迟
    expect(events).toEqual([{ type: 'start' }, { type: 'boundary', charIndex: 0, charLength: 1 }]);

    const secondEvents: TtsPlaybackEvent[] = [];
    const second = await provider.speak('y', {}, (event) => secondEvents.push(event));
    // 上一条已被结束
    expect(handle.playing).toBe(false);
    expect(events[events.length - 1]).toEqual({ type: 'end' });
    second.stop();
    await expect(second.finished).resolves.toBeUndefined();
    expect(secondEvents).toEqual([{ type: 'end' }]);
  });
});

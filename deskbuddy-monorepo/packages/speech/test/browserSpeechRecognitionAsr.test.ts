import { describe, it, expect, vi } from 'vitest';
import { BrowserSpeechRecognitionAsrProvider } from '../src/index';
import type {
  SpeechRecognitionAlternativeLike,
  SpeechRecognitionErrorEventLike,
  SpeechRecognitionEventLike,
  SpeechRecognitionLike,
  SpeechRecognitionResultLike,
  SpeechRecognitionResultListLike,
} from '../src/index';

class FakeRecognition implements SpeechRecognitionLike {
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onstart: ((event?: unknown) => void) | null = null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null = null;
  onend: ((event?: unknown) => void) | null = null;
  startCalls = 0;
  stopCalls = 0;
  abortCalls = 0;
  throwOnStart: unknown = null;
  throwOnStop: unknown = null;
  onAbort: (() => void) | null = null;

  start(): void {
    this.startCalls += 1;
    if (this.throwOnStart !== null) throw this.throwOnStart;
  }

  stop(): void {
    this.stopCalls += 1;
    if (this.throwOnStop !== null) throw this.throwOnStop;
  }

  abort(): void {
    this.abortCalls += 1;
    this.onAbort?.();
  }
}

function fakeResult(
  transcript: string,
  isFinal: boolean,
  confidence?: number,
): SpeechRecognitionResultLike {
  const alternative: SpeechRecognitionAlternativeLike =
    confidence === undefined ? { transcript } : { transcript, confidence };
  return { isFinal, 0: alternative, length: 1 };
}

function fakeResults(...items: SpeechRecognitionResultLike[]): SpeechRecognitionResultListLike {
  return Object.assign({ length: items.length }, items) as unknown as SpeechRecognitionResultListLike;
}

function fakeEvent(
  results: SpeechRecognitionResultLike[],
  resultIndex?: number,
): SpeechRecognitionEventLike {
  const event: { results: SpeechRecognitionResultListLike; resultIndex?: number } = {
    results: fakeResults(...results),
  };
  if (resultIndex !== undefined) event.resultIndex = resultIndex;
  return event;
}

function setup(
  options: Parameters<typeof createFactoryProvider>[0] = {},
): ReturnType<typeof createFactoryProvider> {
  return createFactoryProvider(options);
}

function createFactoryProvider(
  options: {
    language?: string;
    id?: string;
    onStartThrow?: unknown;
  } = {},
) {
  const recognitions: FakeRecognition[] = [];
  const provider = new BrowserSpeechRecognitionAsrProvider({
    id: options.id,
    language: options.language,
    recognitionFactory: () => {
      const recognition = new FakeRecognition();
      if (options.onStartThrow !== undefined) recognition.throwOnStart = options.onStartThrow;
      recognitions.push(recognition);
      return recognition;
    },
  });
  const lastRecognition = (): FakeRecognition => {
    const recognition = recognitions[recognitions.length - 1];
    if (!recognition) throw new Error('尚未创建识别实例');
    return recognition;
  };
  return { provider, recognitions, lastRecognition };
}

describe('BrowserSpeechRecognitionAsrProvider 可用性', () => {
  it('工厂、构造器注入或环境存在 SpeechRecognition/webkitSpeechRecognition 时可用', () => {
    const { provider } = setup();
    expect(provider.isAvailable()).toBe(true);
    expect(provider.id).toBe('browser-speech-recognition');

    const withFactory = new BrowserSpeechRecognitionAsrProvider({
      id: 'custom-asr',
      recognitionFactory: () => new FakeRecognition(),
    });
    expect(withFactory.id).toBe('custom-asr');
    expect(withFactory.isAvailable()).toBe(true);

    const standard = new BrowserSpeechRecognitionAsrProvider({ SpeechRecognition: FakeRecognition });
    expect(standard.isAvailable()).toBe(true);

    const webkit = new BrowserSpeechRecognitionAsrProvider({
      webkitSpeechRecognition: FakeRecognition,
    });
    expect(webkit.isAvailable()).toBe(true);

    const fromWindow = new BrowserSpeechRecognitionAsrProvider({
      environment: {
        window: { webkitSpeechRecognition: FakeRecognition },
        globalThis: {},
      },
    });
    expect(fromWindow.isAvailable()).toBe(true);
  });

  it('无识别能力时不可用，start 以 AppError 拒绝', async () => {
    const provider = new BrowserSpeechRecognitionAsrProvider({
      environment: { window: undefined, globalThis: {} },
    });
    expect(provider.isAvailable()).toBe(false);
    await expect(provider.start()).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: '当前环境不支持语音识别',
      retriable: false,
    });
  });
});

describe('BrowserSpeechRecognitionAsrProvider.start', () => {
  it('配置识别参数（默认 zh-CN、continuous、interimResults、maxAlternatives=1）', async () => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();
    expect(recognition.lang).toBe('zh-CN');
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(true);
    expect(recognition.maxAlternatives).toBe(1);
    expect(recognition.startCalls).toBe(1);
    expect(recognition.onresult).not.toBeNull();
    expect(recognition.onerror).not.toBeNull();
    expect(recognition.onend).not.toBeNull();
  });

  it('支持语言选项与默认语言配置', async () => {
    const { provider, lastRecognition } = setup({ language: 'ja-JP' });
    await provider.start();
    expect(lastRecognition().lang).toBe('ja-JP');

    await provider.start({ language: 'en-US' });
    expect(lastRecognition().lang).toBe('en-US');

    await provider.start({ language: '   ' });
    expect(lastRecognition().lang).toBe('ja-JP');
  });

  it('重复 start 先取消旧会话再创建新实例', async () => {
    const { provider, recognitions, lastRecognition } = setup();
    await provider.start();
    const first = lastRecognition();
    await provider.start();
    expect(recognitions).toHaveLength(2);
    expect(first.abortCalls).toBe(1);
    expect(first.onresult).toBeNull();
    expect(lastRecognition().startCalls).toBe(1);
  });

  it('工厂或底层 start 抛错时以 AppError 拒绝并清理会话', async () => {
    const factoryError = new BrowserSpeechRecognitionAsrProvider({
      recognitionFactory: () => {
        throw new Error('init failed');
      },
    });
    await expect(factoryError.start()).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: 'init failed',
      retriable: true,
    });

    const { provider, lastRecognition } = setup({ onStartThrow: new Error('already started') });
    await expect(provider.start()).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: 'already started',
      retriable: true,
    });
    const recognition = lastRecognition();
    expect(recognition.onresult).toBeNull();
    expect(recognition.onerror).toBeNull();
    expect(recognition.onend).toBeNull();
    await expect(provider.stop()).resolves.toBeNull();
  });
});

describe('BrowserSpeechRecognitionAsrProvider 转写累积', () => {
  it('合并 interim/final 累积结果、转发 onPartial 并在 stop 返回最终结果', async () => {
    const { provider, lastRecognition } = setup();
    const partials: string[] = [];
    const unsubscribe = provider.onPartial((text) => partials.push(text));
    await provider.start();
    const recognition = lastRecognition();

    recognition.onresult?.(fakeEvent([fakeResult('你', false, 0.4)], 0));
    recognition.onresult?.(fakeEvent([fakeResult('你好', false, 0.6)], 0));
    // 相同临时结果重复上报不重复触发 onPartial
    recognition.onresult?.(fakeEvent([fakeResult('你好', false, 0.6)], 0));
    // 最终结果替换同下标临时结果
    recognition.onresult?.(fakeEvent([fakeResult('你好', true, 0.8)], 0));
    // 追加第二条临时结果
    recognition.onresult?.(fakeEvent([fakeResult('你好', true, 0.8), fakeResult('世界', false, 0.5)], 1));
    // 第二条也转正：结果列表整体上报（无 resultIndex）
    recognition.onresult?.(
      fakeEvent([fakeResult('你好', true, 0.8), fakeResult('世界', true, 0.9)]),
    );
    // 完整重复上报不重复触发
    recognition.onresult?.(
      fakeEvent([fakeResult('你好', true, 0.8), fakeResult('世界', true, 0.9)]),
    );

    expect(partials).toEqual(['你', '你好', '你好世界']);
    unsubscribe();

    const stopPromise = provider.stop();
    expect(recognition.stopCalls).toBe(1);
    recognition.onend?.();
    await expect(stopPromise).resolves.toEqual({
      text: '你好世界',
      isFinal: true,
      confidence: 0.9,
    });
    // stop 后已清理：再次 stop 返回 null
    await expect(provider.stop()).resolves.toBeNull();
  });

  it('stop 时未转正的临时文本一并作为最终结果返回', async () => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();
    recognition.onresult?.(fakeEvent([fakeResult('临时内容', false, 0.55)], 0));

    const stopPromise = provider.stop();
    recognition.onend?.();
    await expect(stopPromise).resolves.toEqual({
      text: '临时内容',
      isFinal: true,
      confidence: 0.55,
    });
  });

  it('无识别结果时 onend 后 stop 返回 null', async () => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();
    const stopPromise = provider.stop();
    recognition.onend?.();
    await expect(stopPromise).resolves.toBeNull();

    // 仅空白的转写同样视为无结果
    await provider.start();
    const second = lastRecognition();
    second.onresult?.(fakeEvent([fakeResult('   ', true)], 0));
    const secondStop = provider.stop();
    second.onend?.();
    await expect(secondStop).resolves.toBeNull();
  });

  it('空结果不触发 onPartial，confidence 会被钳制到 0~1', async () => {
    const { provider, lastRecognition } = setup();
    const partials: string[] = [];
    provider.onPartial((text) => partials.push(text));
    await provider.start();
    const recognition = lastRecognition();

    recognition.onresult?.(fakeEvent([fakeResult('', false)], 0));
    expect(partials).toEqual([]);
    recognition.onresult?.(fakeEvent([fakeResult('hi', true, 2)], 0));
    expect(partials).toEqual(['hi']);

    const stopPromise = provider.stop();
    recognition.onend?.();
    const result = await stopPromise;
    expect(result).toEqual({ text: 'hi', isFinal: true, confidence: 1 });
  });

  it('兼容仅提供 item() 访问器的结果列表', async () => {
    const { provider, lastRecognition } = setup();
    const partials: string[] = [];
    provider.onPartial((text) => partials.push(text));
    await provider.start();
    const recognition = lastRecognition();

    const alternative: SpeechRecognitionAlternativeLike = { transcript: '兼容' };
    const result = {
      isFinal: true,
      item: (index: number) => (index === 0 ? alternative : undefined),
    } as unknown as SpeechRecognitionResultLike;
    const list = {
      length: 1,
      item: (index: number) => (index === 0 ? result : undefined),
    } as unknown as SpeechRecognitionResultListLike;
    recognition.onresult?.({ resultIndex: 0, results: list });
    expect(partials).toEqual(['兼容']);

    const stopPromise = provider.stop();
    recognition.onend?.();
    await expect(stopPromise).resolves.toEqual({ text: '兼容', isFinal: true });
  });
});

describe('BrowserSpeechRecognitionAsrProvider stop/cancel/onend', () => {
  it('自动 onend 后调用 stop 直接返回已有结果且不重复调用 stop', async () => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();
    recognition.onresult?.(fakeEvent([fakeResult('已结束', true)], 0));
    recognition.onend?.();

    expect(recognition.onresult).toBeNull();
    const result = await provider.stop();
    expect(result).toEqual({ text: '已结束', isFinal: true });
    expect(recognition.stopCalls).toBe(0);
    await expect(provider.stop()).resolves.toBeNull();
  });

  it('底层 stop 抛错时清理会话并以 AppError 拒绝（等待 onend 不悬挂）', async () => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();
    recognition.throwOnStop = new Error('recognition not started');

    await expect(provider.stop()).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: 'recognition not started',
      retriable: true,
    });
    expect(recognition.abortCalls).toBe(1);
    expect(recognition.onresult).toBeNull();
    await expect(provider.stop()).resolves.toBeNull();
  });

  it('cancel() abort 当前识别、丢弃结果并忽略 abort 触发的事件', async () => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();
    recognition.onAbort = () => {
      recognition.onerror?.({ error: 'aborted' });
      recognition.onend?.();
    };
    recognition.onresult?.(fakeEvent([fakeResult('不要了', false)], 0));

    await provider.cancel();
    expect(recognition.abortCalls).toBe(1);
    expect(recognition.onresult).toBeNull();
    expect(recognition.onerror).toBeNull();
    expect(recognition.onend).toBeNull();
    await expect(provider.stop()).resolves.toBeNull();

    // 空闲时 cancel 为无操作
    await expect(provider.cancel()).resolves.toBeUndefined();
  });

  it('多次调用 stop 并发时共享同一结果，cancel 后 stop 返回 null', async () => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();
    recognition.onresult?.(fakeEvent([fakeResult('并发', true)], 0));

    const firstStop = provider.stop();
    const secondStop = provider.stop();
    expect(recognition.stopCalls).toBe(1);
    recognition.onend?.();
    await expect(firstStop).resolves.toEqual({ text: '并发', isFinal: true });
    await expect(secondStop).resolves.toEqual({ text: '并发', isFinal: true });
  });

  it('stop 等待 onend 期间被 cancel 时返回 null', async () => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();
    recognition.onresult?.(fakeEvent([fakeResult('将被取消', true)], 0));

    const stopPromise = provider.stop();
    await provider.cancel();
    await expect(stopPromise).resolves.toBeNull();
    expect(recognition.abortCalls).toBe(1);
  });
});

describe('BrowserSpeechRecognitionAsrProvider 错误映射', () => {
  it.each([
    [
      'not-allowed',
      { code: 'PERMISSION_DENIED', message: '麦克风权限被拒绝，请在系统设置中允许访问', retriable: false },
    ],
    [
      'service-not-allowed',
      { code: 'PERMISSION_DENIED', message: '系统未允许使用语音识别服务', retriable: false },
    ],
    ['no-speech', { code: 'INTERNAL_ERROR', message: '未检测到语音，请重试', retriable: true }],
    ['aborted', { code: 'CHAT_CANCELLED', message: '语音识别已取消', retriable: true }],
    [
      'network',
      { code: 'AUTH_NETWORK', message: '语音识别网络异常，请检查网络后重试', retriable: true },
    ],
    [
      'audio-capture',
      { code: 'INTERNAL_ERROR', message: '未检测到可用的麦克风设备', retriable: true },
    ],
    [
      'language-not-supported',
      { code: 'INTERNAL_ERROR', message: '当前语言暂不支持语音识别', retriable: false },
    ],
  ])('识别错误 %s 映射为预期 AppError', async (code, expected) => {
    const { provider, lastRecognition } = setup();
    await provider.start();
    const recognition = lastRecognition();

    recognition.onerror?.({ error: code });
    expect(recognition.abortCalls).toBe(1);
    expect(recognition.onerror).toBeNull();
    // 浏览器随后补发的 onend 已被忽略
    recognition.onend?.();
    await expect(provider.stop()).rejects.toEqual(expected);
    expect(recognition.stopCalls).toBe(0);
  });

  it('未知错误码优先使用事件 message，缺省时拼接错误码', async () => {
    const first = setup();
    await first.provider.start();
    first.lastRecognition().onerror?.({ error: 'bad-thing', message: '设备异常' });
    await expect(first.provider.stop()).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: '设备异常',
      retriable: true,
    });

    const second = setup();
    await second.provider.start();
    second.lastRecognition().onerror?.({ error: 'bad-thing' });
    await expect(second.provider.stop()).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: '语音识别失败（bad-thing）',
      retriable: true,
    });

    const third = setup();
    await third.provider.start();
    third.lastRecognition().onerror?.({});
    await expect(third.provider.stop()).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: '语音服务发生未知错误',
      retriable: true,
    });
  });

  it('错误后再次 start 可正常建立新会话', async () => {
    const { provider, recognitions, lastRecognition } = setup();
    await provider.start();
    lastRecognition().onerror?.({ error: 'no-speech' });
    await expect(provider.stop()).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    await provider.start();
    expect(recognitions).toHaveLength(2);
    const second = lastRecognition();
    second.onresult?.(fakeEvent([fakeResult('重试成功', true)], 0));
    const stopPromise = provider.stop();
    second.onend?.();
    await expect(stopPromise).resolves.toEqual({ text: '重试成功', isFinal: true });
  });
});

describe('BrowserSpeechRecognitionAsrProvider onPartial 订阅', () => {
  it('支持取消订阅，且单个监听方抛错不影响其它监听方', async () => {
    const { provider, lastRecognition } = setup();
    const received: string[] = [];
    const throwing = vi.fn(() => {
      throw new Error('监听异常');
    });
    provider.onPartial(throwing);
    const unsubscribe = provider.onPartial((text) => received.push(text));
    await provider.start();
    const recognition = lastRecognition();

    recognition.onresult?.(fakeEvent([fakeResult('一', false)], 0));
    expect(throwing).toHaveBeenCalledWith('一');
    expect(received).toEqual(['一']);

    unsubscribe();
    recognition.onresult?.(fakeEvent([fakeResult('二', false)], 0));
    expect(received).toEqual(['一']);
    expect(throwing).toHaveBeenCalledTimes(2);
  });
});

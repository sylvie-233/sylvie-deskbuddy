import { describe, expect, it, vi } from 'vitest';
import { MockTtsProvider, createSpeechProvider } from '../src/index';
import type { SpeechProvider } from '../src/index';

describe('createSpeechProvider 适配 @deskbuddy/types SpeechProvider', () => {
  it('透传 transcribe，并把 synthesize 适配到 TtsProvider.speak', async () => {
    const tts = new MockTtsProvider();
    const speakSpy = vi.spyOn(tts, 'speak');
    const transcribe = vi.fn(async () => ({ text: '转写结果', confidence: 0.9 }));

    const provider: SpeechProvider = createSpeechProvider({ transcribe, tts });

    await expect(provider.transcribe(new Uint8Array([1, 2, 3]))).resolves.toEqual({
      text: '转写结果',
      confidence: 0.9,
    });
    expect(transcribe).toHaveBeenCalledTimes(1);

    let resolveEnded: (() => void) | undefined;
    const ended = new Promise<void>((resolve) => {
      resolveEnded = resolve;
    });
    const onStart = vi.fn();
    const onEnd = vi.fn(() => resolveEnded?.());
    const onError = vi.fn();
    const handle = await provider.synthesize('你好', { onStart, onEnd, onError });
    expect(handle.playing).toBe(true);
    await ended;

    expect(speakSpy).toHaveBeenCalledTimes(1);
    const call = speakSpy.mock.calls[0];
    expect(call?.[0]).toBe('你好');
    expect(call?.[1]).toMatchObject({ onStart, onEnd, onError });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(handle.playing).toBe(false);
  });

  it('未传 options 时以空对象调用，空文本返回不播放句柄', async () => {
    const tts = new MockTtsProvider();
    const speakSpy = vi.spyOn(tts, 'speak');
    const provider = createSpeechProvider({
      transcribe: async () => ({ text: '' }),
      tts,
    });

    const handle = await provider.synthesize('hi');
    expect(speakSpy.mock.calls[0]?.[1]).toEqual({});
    expect(handle.playing).toBe(true);
    handle.stop();
    expect(handle.playing).toBe(false);

    const empty = await provider.synthesize('   ');
    expect(empty.playing).toBe(false);
    expect(() => empty.stop()).not.toThrow();
  });

  it('TTS 失败时 synthesize 以 AppError 拒绝', async () => {
    const tts = new MockTtsProvider({ failWith: 'no-speech' });
    const provider = createSpeechProvider({
      transcribe: async () => ({ text: '' }),
      tts,
    });
    await expect(provider.synthesize('你好')).rejects.toEqual({
      code: 'INTERNAL_ERROR',
      message: '未检测到语音，请重试',
      retriable: true,
    });
  });
});

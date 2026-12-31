import { describe, expect, it, vi } from 'vitest';
import {
  DEEPSEEK_ASR_MAX_BYTES,
  DEEPSEEK_TTS_MAX_CHARS,
  buildDeepSeekToolsUrl,
  classifyDeepSeekSpeechHttpError,
  extractDeepSeekErrorDetail,
  normalizeDeepSeekTtsVoice,
  synthesizeDeepSeekSpeech,
  transcribeDeepSeekSpeech,
} from '../src/index';

function makeWav(length = 64): Uint8Array {
  const bytes = new Uint8Array(Math.max(44, length));
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  return bytes;
}

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function wavResponse(): Response {
  return new Response(new Blob([makeWav() as BlobPart]), {
    status: 200,
    headers: { 'content-type': 'audio/wav' },
  });
}

describe('DeepSeek 语音地址与参数助手', () => {
  it('拼接工具接口地址并兼容多种 Base URL 写法', () => {
    expect(buildDeepSeekToolsUrl(undefined, 'tts')).toBe('https://api.deepseek.com/v1/tools/tts');
    expect(buildDeepSeekToolsUrl('', 'asr')).toBe('https://api.deepseek.com/v1/tools/asr');
    expect(buildDeepSeekToolsUrl('https://api.deepseek.com', 'tts')).toBe(
      'https://api.deepseek.com/v1/tools/tts',
    );
    expect(buildDeepSeekToolsUrl('https://api.deepseek.com/', 'asr')).toBe(
      'https://api.deepseek.com/v1/tools/asr',
    );
    expect(buildDeepSeekToolsUrl('https://api.deepseek.com/v1', 'tts')).toBe(
      'https://api.deepseek.com/v1/tools/tts',
    );
    expect(buildDeepSeekToolsUrl('https://api.deepseek.com/v1/', 'asr')).toBe(
      'https://api.deepseek.com/v1/tools/asr',
    );
    expect(buildDeepSeekToolsUrl('https://api.deepseek.com/v1/tools', 'tts')).toBe(
      'https://api.deepseek.com/v1/tools/tts',
    );
    expect(buildDeepSeekToolsUrl('https://api.deepseek.com/v1/tools/asr', 'tts')).toBe(
      'https://api.deepseek.com/v1/tools/tts',
    );
    expect(buildDeepSeekToolsUrl('https://proxy.example.com/deepseek/v1', 'asr')).toBe(
      'https://proxy.example.com/deepseek/v1/tools/asr',
    );
  });

  it('归一化音色与提取错误详情', () => {
    expect(normalizeDeepSeekTtsVoice('tide')).toBe('tide');
    expect(normalizeDeepSeekTtsVoice(' TIDE ')).toBe('tide');
    expect(normalizeDeepSeekTtsVoice('stella')).toBe('stella');
    expect(normalizeDeepSeekTtsVoice('unknown')).toBe('stella');
    expect(normalizeDeepSeekTtsVoice(undefined)).toBe('stella');

    expect(extractDeepSeekErrorDetail('{"error":{"message":"Content Exists Risk"}}')).toBe(
      'Content Exists Risk',
    );
    expect(extractDeepSeekErrorDetail('{"message":"bad"}')).toBe('bad');
    expect(extractDeepSeekErrorDetail('plain error')).toBe('plain error');
    expect(extractDeepSeekErrorDetail('   ')).toBe('（无响应内容）');
  });

  it('将 HTTP 状态码映射为统一错误语义', () => {
    expect(classifyDeepSeekSpeechHttpError(400, '{"error":{"message":"Content Exists Risk"}}')).toMatchObject({
      code: 'INTERNAL_ERROR',
      retriable: false,
    });
    expect(classifyDeepSeekSpeechHttpError(401, 'invalid key')).toMatchObject({
      code: 'AUTH_INVALID_KEY',
      retriable: false,
    });
    expect(classifyDeepSeekSpeechHttpError(402, 'insufficient balance')).toMatchObject({
      code: 'AUTH_QUOTA',
      retriable: false,
    });
    expect(classifyDeepSeekSpeechHttpError(429, 'too many requests')).toMatchObject({
      code: 'AUTH_RATE_LIMIT',
      retriable: true,
    });
    expect(classifyDeepSeekSpeechHttpError(413, 'too large')).toMatchObject({
      code: 'INTERNAL_ERROR',
      retriable: false,
    });
    expect(classifyDeepSeekSpeechHttpError(404, 'not found')).toMatchObject({
      code: 'INTERNAL_ERROR',
      retriable: false,
    });
    expect(classifyDeepSeekSpeechHttpError(503, 'busy')).toMatchObject({
      code: 'AUTH_NETWORK',
      retriable: true,
    });
    expect(classifyDeepSeekSpeechHttpError(504, 'timeout')).toMatchObject({
      code: 'AUTH_NETWORK',
      retriable: true,
    });
  });
});

describe('synthesizeDeepSeekSpeech', () => {
  it('发送整段文本到 /v1/tools/tts 并返回 WAV 音频', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => wavResponse());
    const result = await synthesizeDeepSeekSpeech('  你好呀  ', {
      apiKey: ' sk-test ',
      baseUrl: 'https://api.deepseek.com',
      voiceId: 'tide',
      filterMarkdown: false,
      fetchImpl,
    });

    expect(result.mimeType).toBe('audio/wav');
    expect(result.audio.byteLength).toBe(64);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('https://api.deepseek.com/v1/tools/tts');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer sk-test',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      text: '你好呀',
      voice_id: 'tide',
      format: 'wav',
      filter_markdown: false,
    });
  });

  it('缺省参数使用 stella、过滤 Markdown 与 wav', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => wavResponse());
    await synthesizeDeepSeekSpeech('测试', { apiKey: 'sk-test', fetchImpl });
    const [, init] = fetchImpl.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      text: '测试',
      voice_id: 'stella',
      format: 'wav',
      filter_markdown: true,
    });
  });

  it('校验 API Key、文本长度与请求体大小', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => wavResponse());
    await expect(synthesizeDeepSeekSpeech('你好', { apiKey: '  ', fetchImpl })).rejects.toMatchObject({
      code: 'AUTH_INVALID_KEY',
    });
    await expect(synthesizeDeepSeekSpeech('   ', { apiKey: 'sk-test', fetchImpl })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    await expect(
      synthesizeDeepSeekSpeech('a'.repeat(DEEPSEEK_TTS_MAX_CHARS + 1), { apiKey: 'sk-test', fetchImpl }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('将非 WAV 响应与空响应视为失败', async () => {
    const textFetch = vi.fn<typeof fetch>(async () =>
      new Response('{"error":"oops"}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    await expect(synthesizeDeepSeekSpeech('你好', { apiKey: 'sk-test', fetchImpl: textFetch })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      retriable: false,
    });
    const emptyFetch = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(0), { status: 200 }));
    await expect(synthesizeDeepSeekSpeech('你好', { apiKey: 'sk-test', fetchImpl: emptyFetch })).rejects.toMatchObject({
      code: 'AUTH_NETWORK',
      retriable: true,
    });
  });

  it('映射 HTTP、网络与超时错误', async () => {
    const errorFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(400, { error: { message: 'Content Exists Risk' } }),
    );
    await expect(
      synthesizeDeepSeekSpeech('你好', { apiKey: 'sk-test', fetchImpl: errorFetch }),
    ).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      retriable: false,
      message: expect.stringContaining('Content Exists Risk'),
    });

    const networkFetch = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      synthesizeDeepSeekSpeech('你好', { apiKey: 'sk-test', fetchImpl: networkFetch }),
    ).rejects.toMatchObject({ code: 'AUTH_NETWORK', retriable: true });

    const timeoutFetch = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        }),
    );
    await expect(
      synthesizeDeepSeekSpeech('你好', { apiKey: 'sk-test', fetchImpl: timeoutFetch, timeoutMs: 20 }),
    ).rejects.toMatchObject({ code: 'AUTH_NETWORK', retriable: true });
  });

  it('外部取消映射为 CHAT_CANCELLED', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.signal?.aborted) {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      }
      return wavResponse();
    });
    await expect(
      synthesizeDeepSeekSpeech('你好', {
        apiKey: 'sk-test',
        fetchImpl,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'CHAT_CANCELLED' });
  });
});

describe('transcribeDeepSeekSpeech', () => {
  it('以 multipart 上传音频并解析转写结果', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, { request_id: 'req-1', text: ' 你好世界 ', duration_ms: 1234.6 }),
    );
    const audio = makeWav(128);
    const result = await transcribeDeepSeekSpeech(
      { data: audio, mimeType: 'audio/wav', fileName: 'voice.wav' },
      { apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1', fetchImpl },
    );

    expect(result).toEqual({ text: '你好世界', durationMs: 1235, requestId: 'req-1' });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('https://api.deepseek.com/v1/tools/asr');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer sk-test' });
    expect(init?.headers).not.toHaveProperty('Content-Type');
    expect(init?.body).toBeInstanceOf(FormData);
    const file = (init?.body as FormData).get('file');
    expect(file).toBeInstanceOf(Blob);
    const blob = file as File;
    expect(blob.name).toBe('voice.wav');
    expect(blob.type).toBe('audio/wav');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(audio);
  });

  it('缺省文件名按音频类型推断', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { text: 'ok' }));
    await transcribeDeepSeekSpeech(
      { data: makeWav(), mimeType: 'audio/ogg' },
      { apiKey: 'sk-test', fetchImpl },
    );
    const file = (fetchImpl.mock.calls[0]?.[1]?.body as FormData).get('file') as File;
    expect(file.name).toBe('speech.ogg');
    expect(file.type).toBe('audio/ogg');
  });

  it('校验空音频、API Key 与 8 MiB 上限', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { text: 'ok' }));
    await expect(
      transcribeDeepSeekSpeech({ data: new Uint8Array(0) }, { apiKey: 'sk-test', fetchImpl }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    await expect(
      transcribeDeepSeekSpeech({ data: makeWav() }, { apiKey: '', fetchImpl }),
    ).rejects.toMatchObject({ code: 'AUTH_INVALID_KEY' });
    const oversized = { data: new Uint8Array(DEEPSEEK_ASR_MAX_BYTES + 1) };
    await expect(transcribeDeepSeekSpeech(oversized, { apiKey: 'sk-test', fetchImpl })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      retriable: false,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('响应格式异常时返回明确错误', async () => {
    const invalidJson = vi.fn<typeof fetch>(async () => new Response('not-json', { status: 200 }));
    await expect(
      transcribeDeepSeekSpeech({ data: makeWav() }, { apiKey: 'sk-test', fetchImpl: invalidJson }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });

    const missingText = vi.fn<typeof fetch>(async () => jsonResponse(200, { request_id: 'x' }));
    await expect(
      transcribeDeepSeekSpeech({ data: makeWav() }, { apiKey: 'sk-test', fetchImpl: missingText }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
  });

  it('映射 429 与 413 错误', async () => {
    const rateLimited = vi.fn<typeof fetch>(async () =>
      jsonResponse(429, { error: { message: 'concurrency limit' } }),
    );
    await expect(
      transcribeDeepSeekSpeech({ data: makeWav() }, { apiKey: 'sk-test', fetchImpl: rateLimited }),
    ).rejects.toMatchObject({ code: 'AUTH_RATE_LIMIT', retriable: true });

    const tooLarge = vi.fn<typeof fetch>(async () => jsonResponse(413, { error: { message: 'too large' } }));
    await expect(
      transcribeDeepSeekSpeech({ data: makeWav() }, { apiKey: 'sk-test', fetchImpl: tooLarge }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
  });
});

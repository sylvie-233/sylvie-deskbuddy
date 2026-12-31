import type { AppSettings } from '@deskbuddy/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cloneAppSettings,
  createDefaultAppSettings,
  normalizeAppSettings,
  toPublicSettings,
} from '../src';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('normalizeAppSettings', () => {
  it('returns defaults for empty or invalid input without throwing', () => {
    const defaults = createDefaultAppSettings();
    expect(normalizeAppSettings({})).toEqual(defaults);
    expect(normalizeAppSettings(undefined)).toEqual(defaults);
    expect(normalizeAppSettings(null)).toEqual(defaults);
    expect(normalizeAppSettings('oops')).toEqual(defaults);
    expect(normalizeAppSettings(42)).toEqual(defaults);
    expect(normalizeAppSettings([])).toEqual(defaults);
  });

  it('merges valid fields over defaults and trims strings', () => {
    const result = normalizeAppSettings({
      model: {
        provider: 'openai-compatible',
        baseUrl: '  https://example.com/v1  ',
        apiKey: 'sk-secret',
        model: '  deepseek-chat  ',
        temperature: 1.25,
        maxOutputTokens: 2048,
      },
      speech: {
        asrEnabled: false,
        ttsEnabled: false,
        rate: 1.5,
        pitch: 0.8,
        volume: 0.5,
        voice: '  zh-CN-XiaoxiaoNeural  ',
        asrProvider: 'openai-compatible',
      },
      personality: { name: '  小助手  ', persona: ' 温柔 ', greeting: ' 你好 ' },
      privacy: { privacyMode: true, uploadDocumentConfirmed: false },
      authorizedDirs: [' C:/Docs ', 'C:/Docs', '', '  ', 'D:/Work'],
      pet: {
        alwaysOnTop: false,
        scale: 1.5,
        opacity: 0.7,
        idleLowFrequencyMs: 45000,
        bubblesEnabled: false,
        bubbleOpacity: 0.5,
        shortcut: '  Ctrl+Shift+K  ',
        autoLaunch: true,
      },
    });

    expect(result.model).toEqual({
      provider: 'openai-compatible',
      baseUrl: 'https://example.com/v1',
      apiKey: 'sk-secret',
      model: 'deepseek-chat',
      temperature: 1.25,
      maxOutputTokens: 2048,
    });
    expect(result.speech).toEqual({
      asrEnabled: false,
      ttsEnabled: false,
      rate: 1.5,
      pitch: 0.8,
      volume: 0.5,
      voice: 'zh-CN-XiaoxiaoNeural',
      asrProvider: 'openai-compatible',
      ttsProvider: 'web-speech',
      ttsVoiceId: 'stella',
      ttsFilterMarkdown: true,
      speechBaseUrl: '',
      speakChatReplies: true,
      idleChatterEnabled: true,
      voiceShortcut: 'Alt+V',
    });
    expect(result.personality).toEqual({ name: '小助手', persona: '温柔', greeting: '你好' });
    expect(result.privacy).toEqual({ privacyMode: true, uploadDocumentConfirmed: false, logSavingEnabled: true });
    expect(result.authorizedDirs).toEqual(['C:/Docs', 'D:/Work']);
    expect(result.pet).toEqual({
      alwaysOnTop: false,
      scale: 1.5,
      opacity: 0.7,
      idleLowFrequencyMs: 45000,
      bubblesEnabled: false,
      bubbleOpacity: 0.5,
      shortcut: 'Ctrl+Shift+K',
      autoLaunch: true,
    });
  });

  it('keeps explicit privacy.logSavingEnabled=false and defaults it to true', () => {
    expect(normalizeAppSettings({ privacy: { privacyMode: false, uploadDocumentConfirmed: false, logSavingEnabled: false } }).privacy?.logSavingEnabled).toBe(false);
    expect(normalizeAppSettings({ privacy: { privacyMode: false, uploadDocumentConfirmed: false } }).privacy?.logSavingEnabled).toBe(true);
    expect(normalizeAppSettings({ privacy: { logSavingEnabled: 'no' } }).privacy?.logSavingEnabled).toBe(true);
  });

  it('clamps numeric ranges and falls back for invalid values', () => {
    const result = normalizeAppSettings({
      model: { temperature: 9, maxOutputTokens: 99999, baseUrl: '   ', model: '   ', provider: 'anthropic' },
      speech: { rate: 9, pitch: -1, volume: 5, voice: 123, asrProvider: 'whisper' },
      pet: {
        scale: 9,
        opacity: 0,
        bubbleOpacity: 9,
        idleLowFrequencyMs: 10,
        shortcut: '   ',
        alwaysOnTop: 'yes',
        bubblesEnabled: 1,
      },
    });
    const defaults = createDefaultAppSettings();
    expect(result.model.provider).toBe(defaults.model.provider);
    expect(result.model.baseUrl).toBe(defaults.model.baseUrl);
    expect(result.model.model).toBe(defaults.model.model);
    expect(result.model.temperature).toBe(2);
    expect(result.model.maxOutputTokens).toBe(32768);
    expect(result.speech.rate).toBe(2);
    expect(result.speech.pitch).toBe(0);
    expect(result.speech.volume).toBe(1);
    expect(result.speech.voice).toBe('');
    expect(result.speech.asrProvider).toBe('web-speech');
    expect(result.speech.ttsProvider).toBe('web-speech');
    expect(result.speech.ttsVoiceId).toBe('stella');
    expect(result.speech.ttsFilterMarkdown).toBe(true);
    expect(result.speech.speechBaseUrl).toBe('');
    expect(result.speech.speakChatReplies).toBe(true);
    expect(result.speech.idleChatterEnabled).toBe(true);
    expect(result.pet?.scale).toBe(2);
    expect(result.pet?.opacity).toBe(0.2);
    expect(result.pet?.bubbleOpacity).toBe(1);
    expect(result.pet?.idleLowFrequencyMs).toBe(1000);
    expect(result.pet?.shortcut).toBe(defaults.pet?.shortcut);
    expect(result.pet?.alwaysOnTop).toBe(defaults.pet?.alwaysOnTop);
    expect(result.pet?.bubblesEnabled).toBe(defaults.pet?.bubblesEnabled);

    const low = normalizeAppSettings({
      model: { temperature: -1, maxOutputTokens: 0 },
      speech: { rate: -1, pitch: 9 },
      pet: { scale: 0, opacity: 9, bubbleOpacity: -1, idleLowFrequencyMs: 30000 },
    });
    expect(low.model.temperature).toBe(0);
    expect(low.model.maxOutputTokens).toBe(1);
    expect(low.speech.rate).toBe(0.5);
    expect(low.speech.pitch).toBe(2);
    expect(low.pet?.scale).toBe(0.5);
    expect(low.pet?.opacity).toBe(1);
    expect(low.pet?.bubbleOpacity).toBe(0);
    expect(low.pet?.idleLowFrequencyMs).toBe(30000);

    const rounded = normalizeAppSettings({ model: { maxOutputTokens: 100.6 } });
    expect(rounded.model.maxOutputTokens).toBe(101);
    expect(normalizeAppSettings({ model: { temperature: Number.NaN } }).model.temperature).toBe(
      defaults.model.temperature,
    );
  });

  it('preserves apiKey only when given a string and normalizes provider fields', () => {
    expect(normalizeAppSettings({ model: { apiKey: 123 } }).model.apiKey).toBe('');
    expect(normalizeAppSettings({ model: { apiKey: 'sk-keep' } }).model.apiKey).toBe('sk-keep');
    expect(normalizeAppSettings({ speech: { asrProvider: 'mock' } }).speech.asrProvider).toBe('mock');
    expect(normalizeAppSettings({ speech: { asrProvider: 'deepseek' } }).speech.asrProvider).toBe('deepseek');
    expect(normalizeAppSettings({ speech: { asrProvider: 'web-speech' } }).speech.asrProvider).toBe('web-speech');
    expect(normalizeAppSettings({ speech: { speakChatReplies: false } }).speech.speakChatReplies).toBe(false);
    expect(normalizeAppSettings({ speech: { idleChatterEnabled: false } }).speech.idleChatterEnabled).toBe(false);
    expect(normalizeAppSettings({ speech: { speakChatReplies: 'yes' } }).speech.speakChatReplies).toBe(true);
    expect(normalizeAppSettings({ speech: { idleChatterEnabled: 0 } }).speech.idleChatterEnabled).toBe(true);
    expect(normalizeAppSettings({ speech: { asrProvider: 'cloud' } }).speech.asrProvider).toBe('web-speech');
    expect(normalizeAppSettings({ speech: { voiceShortcut: '  Alt+Q  ' } }).speech.voiceShortcut).toBe('Alt+Q');
    expect(normalizeAppSettings({ speech: { voiceShortcut: '' } }).speech.voiceShortcut).toBe('');
    expect(normalizeAppSettings({ speech: { voiceShortcut: 123 } }).speech.voiceShortcut).toBe('Alt+V');
    expect(normalizeAppSettings({}).speech.voiceShortcut).toBe('Alt+V');
  });

  it('normalizes DeepSeek speech settings', () => {
    const deepseek = normalizeAppSettings({
      speech: {
        asrProvider: 'deepseek',
        ttsProvider: 'deepseek',
        ttsVoiceId: 'tide',
        ttsFilterMarkdown: false,
        speechBaseUrl: '  https://api.deepseek.com  ',
      },
    }).speech;
    expect(deepseek.asrProvider).toBe('deepseek');
    expect(deepseek.ttsProvider).toBe('deepseek');
    expect(deepseek.ttsVoiceId).toBe('tide');
    expect(deepseek.ttsFilterMarkdown).toBe(false);
    expect(deepseek.speechBaseUrl).toBe('https://api.deepseek.com');

    const invalid = normalizeAppSettings({
      speech: {
        ttsProvider: 'openai',
        ttsVoiceId: 'nova',
        ttsFilterMarkdown: 'yes',
        speechBaseUrl: 123,
      },
    }).speech;
    expect(invalid.ttsProvider).toBe('web-speech');
    expect(invalid.ttsVoiceId).toBe('stella');
    expect(invalid.ttsFilterMarkdown).toBe(true);
    expect(invalid.speechBaseUrl).toBe('');
    expect('ttsProvider' in invalid).toBe(true);
    expect('ttsVoiceId' in invalid).toBe(true);
  });

  it('normalizes plugins from booleans and runtime objects', () => {
    const result = normalizeAppSettings({
      plugins: {
        weather: true,
        notes: { enabled: false },
        calc: { enabled: true, extra: 'ignored' },
        bad: 'yes',
        empty: { enabled: 'no' },
        '  ': true,
        '  spaced  ': false,
      },
    });
    expect(result.plugins).toEqual({
      weather: { enabled: true },
      notes: { enabled: false },
      calc: { enabled: true },
      spaced: { enabled: false },
    });
    expect(normalizeAppSettings({ plugins: 'nope' }).plugins).toEqual({});
    expect(normalizeAppSettings({ plugins: [] }).plugins).toEqual({});
  });

  it('keeps plain pluginSettings and performance as isolated copies', () => {
    const raw = {
      pluginSettings: {
        weather: { unit: 'c', nested: { days: 3 }, list: [1, 'x', null] },
        empty: {},
        badArray: [1, 2],
        badString: 'nope',
        '  ': { a: 1 },
        '  calc  ': { precision: 2 },
      },
      performance: {
        maxSegmentDurationMs: 3000,
        mood: { step: 0.2 },
        defaultBeats: { success: { holdMs: 900 } },
        extra: 'kept',
      },
    };
    const result = normalizeAppSettings(raw);
    expect(result.pluginSettings).toEqual({
      weather: { unit: 'c', nested: { days: 3 }, list: [1, 'x', null] },
      empty: {},
      calc: { precision: 2 },
    });
    expect(result.performance).toEqual(raw.performance);

    // 深拷贝隔离
    raw.pluginSettings.weather.nested.days = 99;
    raw.pluginSettings.weather.list.push(42);
    raw.performance.mood.step = 0.9;
    expect(result.pluginSettings?.weather).toEqual({ unit: 'c', nested: { days: 3 }, list: [1, 'x', null] });
    expect(result.performance?.mood?.step).toBe(0.2);
  });

  it('drops non-plain performance/plugin settings and non-finite numbers', () => {
    expect(normalizeAppSettings({ performance: [1, 2] }).performance).toEqual({});
    expect(normalizeAppSettings({ performance: 'x' }).performance).toEqual({});
    expect(normalizeAppSettings({ performance: null }).performance).toEqual({});
    const cleaned = normalizeAppSettings({
      performance: { bad: () => 1, inf: Number.POSITIVE_INFINITY, nan: Number.NaN, arr: [1, Number.NaN, 'x', null] },
      pluginSettings: { p: { fn: () => 2, ok: true } },
    });
    expect(cleaned.performance).toEqual({ arr: [1, 'x', null] });
    expect(cleaned.pluginSettings).toEqual({ p: { ok: true } });
  });

  it('handles hostile getters by falling back to defaults', () => {
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, 'model', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    expect(normalizeAppSettings(hostile)).toEqual(createDefaultAppSettings());
  });
});

describe('cloneAppSettings / toPublicSettings', () => {
  function sample(): AppSettings {
    const settings = createDefaultAppSettings();
    settings.model.apiKey = 'sk-super-secret';
    settings.authorizedDirs = ['C:/Docs'];
    settings.performance = { mood: { step: 0.3 }, defaultBeats: { success: { holdMs: 1234 } } };
    settings.plugins = { weather: { enabled: true } };
    settings.pluginSettings = { weather: { nested: { days: 3 }, list: [1, 2] } };
    return settings;
  }

  it('cloneAppSettings produces a deep independent copy', () => {
    const original = sample();
    const clone = cloneAppSettings(original);
    expect(clone).toEqual(original);
    expect(clone).not.toBe(original);
    expect(clone.model).not.toBe(original.model);
    expect(clone.authorizedDirs).not.toBe(original.authorizedDirs);
    expect(clone.performance?.defaultBeats?.success).not.toBe(original.performance?.defaultBeats?.success);
    expect(clone.pluginSettings?.weather?.list).not.toBe(original.pluginSettings?.weather?.list);

    clone.authorizedDirs.push('D:/Other');
    clone.model.model = 'changed';
    clone.performance = { mood: { step: 0.99 } };
    (clone.pluginSettings?.weather?.nested as Record<string, unknown>).days = 99;
    expect(original.authorizedDirs).toEqual(['C:/Docs']);
    expect(original.model.model).not.toBe('changed');
    expect(original.performance?.mood?.step).toBe(0.3);
    expect(original.pluginSettings?.weather?.nested).toEqual({ days: 3 });
  });

  it('cloneAppSettings falls back to JSON cloning when structuredClone is unavailable', () => {
    const original = sample();
    vi.stubGlobal('structuredClone', undefined);
    const clone = cloneAppSettings(original);
    expect(clone).toEqual(original);
    expect(clone).not.toBe(original);
    clone.authorizedDirs.push('E:/X');
    expect(original.authorizedDirs).toEqual(['C:/Docs']);
  });

  it('toPublicSettings strips apiKey and deep-clones', () => {
    const original = sample();
    const snapshot = cloneAppSettings(original);
    const publicView = toPublicSettings(original);
    expect('apiKey' in publicView.model).toBe(false);
    expect(JSON.stringify(publicView)).not.toContain('sk-super-secret');
    expect(publicView.model).toEqual({
      provider: original.model.provider,
      baseUrl: original.model.baseUrl,
      model: original.model.model,
      temperature: original.model.temperature,
      maxOutputTokens: original.model.maxOutputTokens,
    });
    expect(publicView.authorizedDirs).toEqual(original.authorizedDirs);
    expect(publicView.plugins).toEqual(original.plugins);

    publicView.authorizedDirs.push('Z:/Hack');
    publicView.plugins = {};
    expect(original.authorizedDirs).toEqual(['C:/Docs']);
    expect(original.plugins).toEqual({ weather: { enabled: true } });
    expect(original).toEqual(snapshot);
    expect(original.model.apiKey).toBe('sk-super-secret');
  });
});

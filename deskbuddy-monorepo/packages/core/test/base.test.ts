import { describe, expect, it, vi } from 'vitest';
import {
  BuddyError,
  CONFIG_FORMAT_VERSION,
  DEFAULT_BEATS,
  DEFAULT_FAILURE_ESCALATION,
  DEFAULT_PERFORMANCE_TUNING,
  ERROR_CODES,
  ERROR_RETRIABLE,
  PERFORMANCE_EVENT_PRIORITY,
  PERFORMANCE_EVENTS,
  PET_ACTIONS,
  PET_EMOTIONS,
  PET_STATES,
  createAppError,
  createDefaultAppSettings,
  createEventBus,
  createId,
  defaultErrorMessage,
  isErrorCode,
  mergePerformanceTuning,
  petBus,
  toAppError,
} from '../src';
import {
  clamp,
  clampInt,
  cleanStringList,
  isAffinityLevel,
  isFiniteNumber,
  isMoodEvent,
  isMoodLabel,
  isNonEmptyString,
  isPerformanceEvent,
  isPetAction,
  isPetEmotion,
  isPetState,
  isPlainObject,
  isRecord,
  isStringArray,
} from '../src';

describe('constants & defaults', () => {
  it('exposes coherent format version and enum tables', () => {
    expect(CONFIG_FORMAT_VERSION.startsWith('1.')).toBe(true);
    expect(PERFORMANCE_EVENTS).toHaveLength(8);
    expect(PET_STATES).toContain('waiting_confirm');
    expect(PET_ACTIONS).toContain('celebrate');
    expect(PET_EMOTIONS).toContain('focused');
    expect(PERFORMANCE_EVENT_PRIORITY.error).toBeGreaterThan(PERFORMANCE_EVENT_PRIORITY.success);
    expect(PERFORMANCE_EVENT_PRIORITY.success).toBeGreaterThan(PERFORMANCE_EVENT_PRIORITY.receive);
    expect(PERFORMANCE_EVENT_PRIORITY.idle).toBe(0);
    expect(DEFAULT_FAILURE_ESCALATION).toEqual(['confused', 'sad', 'annoyed']);
  });

  it('provides finite non-negative default beats for every performance event', () => {
    for (const event of PERFORMANCE_EVENTS) {
      const beat = DEFAULT_BEATS[event];
      expect(beat).toBeDefined();
      for (const value of [beat.lineDelayMs, beat.actionStartMs, beat.effectStartMs, beat.holdMs]) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('createDefaultAppSettings returns isolated copies', () => {
    const a = createDefaultAppSettings();
    const b = createDefaultAppSettings();
    expect(a.model.provider).toBe('openai-compatible');
    expect(a.model.apiKey).toBe('');
    expect(a.privacy.privacyMode).toBe(false);
    a.authorizedDirs.push('C:/docs');
    expect(b.authorizedDirs).toEqual([]);
    if (a.pet) a.pet.scale = 2;
    expect(b.pet?.scale).toBe(1);
  });

  it('mergePerformanceTuning applies overrides, clamps ranges, ignores invalid values', () => {
    const merged = mergePerformanceTuning({
      mood: { step: 5, inertia: -1 },
      candidateCooldownWindow: -3,
      cooldownWeightFactor: 9,
      maxSegmentDurationMs: 2500,
      failureEscalation: ['happy', 'shy', 'sad'],
      defaultBeats: { success: { holdMs: 900 } },
      fallbackLine: '  新台词  ',
      bubbleDurationMs: 0,
    });
    expect(merged.mood.step).toBe(1);
    expect(merged.mood.inertia).toBe(0);
    expect(merged.mood.decayPerMinute).toBe(DEFAULT_PERFORMANCE_TUNING.mood.decayPerMinute);
    expect(merged.candidateCooldownWindow).toBe(0);
    expect(merged.cooldownWeightFactor).toBe(1);
    expect(merged.maxSegmentDurationMs).toBe(2500);
    expect(merged.failureEscalation).toEqual(['happy', 'shy', 'sad']);
    expect(merged.defaultBeats.success.holdMs).toBe(900);
    expect(merged.defaultBeats.success.lineDelayMs).toBe(DEFAULT_BEATS.success.lineDelayMs);
    expect(merged.fallbackLine).toBe('新台词');
    expect(merged.bubbleDurationMs).toBeGreaterThan(0);
    // 不污染默认值
    expect(DEFAULT_PERFORMANCE_TUNING.maxSegmentDurationMs).not.toBe(2500);
    expect(DEFAULT_PERFORMANCE_TUNING.defaultBeats.success.holdMs).toBe(DEFAULT_BEATS.success.holdMs);
  });

  it('mergePerformanceTuning accepts tuning-file wrapper and malformed input without throwing', () => {
    const wrapped = mergePerformanceTuning(undefined, {
      tuning: { maxSegmentDurationMs: 4200, failureEscalation: ['bad', 'sad', 'annoyed'] },
    } as unknown as Parameters<typeof mergePerformanceTuning>[1]);
    expect(wrapped.maxSegmentDurationMs).toBe(4200);
    expect(wrapped.failureEscalation).toEqual(DEFAULT_FAILURE_ESCALATION);
    const bad = mergePerformanceTuning('oops' as unknown as Record<string, unknown>, null as unknown as undefined);
    expect(bad.maxSegmentDurationMs).toBe(DEFAULT_PERFORMANCE_TUNING.maxSegmentDurationMs);
  });
});

describe('errors', () => {
  it('covers every error code with a retriable flag and default message', () => {
    for (const code of ERROR_CODES) {
      expect(isErrorCode(code)).toBe(true);
      expect(typeof ERROR_RETRIABLE[code]).toBe('boolean');
      expect(defaultErrorMessage(code).length).toBeGreaterThan(0);
    }
    expect(ERROR_RETRIABLE.AUTH_NETWORK).toBe(true);
    expect(ERROR_RETRIABLE.AUTH_INVALID_KEY).toBe(false);
    expect(ERROR_RETRIABLE.CHAT_CANCELLED).toBe(false);
    expect(isErrorCode('NOT_A_CODE')).toBe(false);
    expect(isErrorCode(123)).toBe(false);
  });

  it('BuddyError carries code, retriable, details and is an Error', () => {
    const err = new BuddyError('AUTH_RATE_LIMIT', '', { details: { retryAfter: 3 }, cause: new Error('429') });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(BuddyError);
    expect(err.name).toBe('BuddyError');
    expect(err.code).toBe('AUTH_RATE_LIMIT');
    expect(err.retriable).toBe(true);
    expect(err.message).toBe(defaultErrorMessage('AUTH_RATE_LIMIT'));
    expect(err.details).toEqual({ retryAfter: 3 });
    const custom = new BuddyError('INTERNAL_ERROR', 'boom', { retriable: true });
    expect(custom.retriable).toBe(true);
    expect(custom.message).toBe('boom');
  });

  it('createAppError builds serializable errors', () => {
    expect(createAppError('AUTH_NETWORK')).toEqual({
      code: 'AUTH_NETWORK',
      message: defaultErrorMessage('AUTH_NETWORK'),
      retriable: true,
    });
    expect(createAppError('PERMISSION_DENIED', '无权限', true)).toEqual({
      code: 'PERMISSION_DENIED',
      message: '无权限',
      retriable: true,
    });
  });

  it('toAppError normalizes diverse thrown values', () => {
    expect(toAppError(new BuddyError('PLUGIN_FAILED', '插件崩了'))).toEqual({
      code: 'PLUGIN_FAILED',
      message: '插件崩了',
      retriable: true,
    });
    expect(toAppError({ code: 'AUTH_QUOTA', message: '额度用尽', retriable: false })).toEqual({
      code: 'AUTH_QUOTA',
      message: '额度用尽',
      retriable: false,
    });
    expect(toAppError({ code: 'DOC_UNSUPPORTED' })).toEqual({
      code: 'DOC_UNSUPPORTED',
      message: defaultErrorMessage('DOC_UNSUPPORTED'),
      retriable: false,
    });
    const abort = new Error('用户中止');
    abort.name = 'AbortError';
    expect(toAppError(abort)).toEqual({ code: 'CHAT_CANCELLED', message: '用户中止', retriable: false });
    expect(toAppError(new Error('未知失败'))).toEqual({
      code: 'INTERNAL_ERROR',
      message: '未知失败',
      retriable: false,
    });
    expect(toAppError('plain text')).toEqual({ code: 'INTERNAL_ERROR', message: 'plain text', retriable: false });
    expect(toAppError(null, 'DOC_PARSE_FAILED')).toEqual({
      code: 'DOC_PARSE_FAILED',
      message: defaultErrorMessage('DOC_PARSE_FAILED'),
      retriable: true,
    });
  });
});

describe('id', () => {
  it('creates unique ids with optional trimmed prefix', () => {
    const a = createId();
    const b = createId();
    expect(a.length).toBeGreaterThan(0);
    expect(a).not.toBe(b);
    const prefixed = createId('  session ');
    expect(prefixed.startsWith('session-')).toBe(true);
    expect(createId('   ')).not.toContain(' ');
    const loop = new Set<string>();
    for (let i = 0; i < 50; i += 1) loop.add(createId('x'));
    expect(loop.size).toBe(50);
  });
});

describe('guards', () => {
  it('validates records, plain objects and primitives', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isFiniteNumber(1.5)).toBe(true);
    expect(isFiniteNumber(Number.NaN)).toBe(false);
    expect(isFiniteNumber('1')).toBe(false);
    expect(isNonEmptyString(' x ')).toBe(true);
    expect(isNonEmptyString('   ')).toBe(false);
    expect(isStringArray(['a', 'b'])).toBe(true);
    expect(isStringArray(['a', 1])).toBe(false);
  });

  it('checks literal unions', () => {
    expect(isMoodLabel('happy')).toBe(true);
    expect(isMoodLabel('focused')).toBe(false);
    expect(isMoodEvent('progress')).toBe(true);
    expect(isMoodEvent('success ')).toBe(false);
    expect(isPerformanceEvent('search')).toBe(true);
    expect(isPerformanceEvent('idle')).toBe(true);
    expect(isPerformanceEvent('praise')).toBe(false);
    expect(isPetState('waiting_confirm')).toBe(true);
    expect(isPetState('running')).toBe(false);
    expect(isPetEmotion('focused')).toBe(true);
    expect(isPetEmotion('calm')).toBe(true);
    expect(isPetAction('try_again' as string)).toBe(false);
    expect(isAffinityLevel('close')).toBe(true);
    expect(isAffinityLevel('best')).toBe(false);
  });

  it('clamps numbers and cleans string lists', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-2, 0, 1)).toBe(0);
    expect(clamp(0.4, 0, 1)).toBe(0.4);
    expect(clampInt(2.6, 1, 10)).toBe(3);
    expect(clampInt(0, 1, 10)).toBe(1);
    expect(cleanStringList([' C:/Docs ', 'C:/Docs', '', '   ', 42, 'D:/Work'])).toEqual([
      'C:/Docs',
      'D:/Work',
    ]);
    expect(cleanStringList('not-array')).toEqual([]);
  });
});

describe('eventBus', () => {
  it('delivers typed payloads and manages subscriptions', () => {
    const bus = createEventBus<{ ping: { n: number }; pong: string }>();
    const seen: number[] = [];
    const handler = (payload: { n: number }): void => {
      seen.push(payload.n);
    };
    const off = bus.on('ping', handler);
    expect(bus.listenerCount('ping')).toBe(1);
    bus.emit('ping', { n: 1 });
    expect(bus.listenerCount('pong')).toBe(0);

    const onceSeen: string[] = [];
    bus.once('pong', (value) => {
      onceSeen.push(value);
    });
    bus.emit('pong', 'a');
    bus.emit('pong', 'b');
    expect(onceSeen).toEqual(['a']);
    expect(bus.listenerCount('pong')).toBe(0);

    off();
    bus.emit('ping', { n: 2 });
    expect(seen).toEqual([1]);
    expect(bus.listenerCount('ping')).toBe(0);

    bus.on('ping', handler);
    bus.off('ping', handler);
    bus.emit('ping', { n: 3 });
    expect(seen).toEqual([1]);

    const order: string[] = [];
    let unsubSecond: (() => void) | null = null;
    bus.on('ping', (payload) => {
      order.push(`first:${payload.n}`);
      if (unsubSecond) unsubSecond();
    });
    unsubSecond = bus.on('ping', () => {
      order.push('second');
    });
    bus.emit('ping', { n: 9 });
    expect(order).toEqual(['first:9']);
    bus.clear();
    expect(bus.listenerCount('ping')).toBe(0);
  });

  it('supports the shared petBus contract', () => {
    const received: number[] = [];
    const unsubscribe = petBus.on('pet:clicked', (payload) => {
      received.push(payload.at);
    });
    expect(petBus.listenerCount('pet:clicked')).toBeGreaterThanOrEqual(1);
    petBus.emit('pet:clicked', { at: 123 });
    unsubscribe();
    petBus.emit('pet:clicked', { at: 456 });
    expect(received).toEqual([123]);
  });

  it('isolates listener exceptions? keeps synchronous semantics', () => {
    const bus = createEventBus<{ tick: number }>();
    const spy = vi.fn();
    bus.on('tick', spy);
    bus.emit('tick', 1);
    expect(spy).toHaveBeenCalledWith(1);
  });
});

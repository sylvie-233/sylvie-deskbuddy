import type {
  AffinityLevel,
  BondState,
  LineTemplate,
  MoodLabel,
  MoodState,
  PerformanceCandidate,
  PerformanceEvent,
  PerformanceTuning,
} from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  AssetFallback,
  DEFAULT_BEATS,
  DEFAULT_FALLBACK_LINE,
  LineBank,
  PERFORMANCE_PRIORITY,
  PerformanceDirector,
  PerformancePool,
  createActionCatalog,
  type DirectorDecision,
  type DirectorRequest,
  type DirectedPerformanceScript,
  type PerformanceDirectorOptions,
  type ResolvedAssetKeys,
} from '../src';

const T0 = 1000;

function makeMood(label: MoodLabel = 'neutral'): MoodState {
  return { label, intensity: 0.5, baseline: 'neutral', updatedAt: 0 };
}

function makeBond(level: AffinityLevel = 'stranger'): BondState {
  return {
    score: 0,
    level,
    metAt: 0,
    lastActiveAt: 0,
    lastPromotedAt: 0,
    interactions: 0,
    romanceEnabled: false,
  };
}

function makeReq(event: PerformanceEvent, extra: Partial<DirectorRequest> = {}): DirectorRequest {
  return { event, mood: makeMood(), bond: makeBond(), ...extra };
}

function scriptOf(decision: DirectorDecision): DirectedPerformanceScript {
  if (!decision.script) throw new Error(`expected script, got reason=${decision.reason}`);
  return decision.script;
}

const RECEIVE_CAND: PerformanceCandidate = {
  id: 'receive-1',
  event: 'receive',
  action: 'nod',
  emotion: 'happy',
  effects: ['sparkle'],
  lineTemplateId: 'tpl-receive',
  durationMs: 2000,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-receive',
  interruptible: true,
};

const THINKING_CAND: PerformanceCandidate = {
  id: 'thinking-1',
  event: 'thinking',
  action: 'idle',
  emotion: 'thinking',
  durationMs: 3000,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-thinking',
  interruptible: true,
};

const SEARCH_CAND: PerformanceCandidate = {
  id: 'search-1',
  event: 'search',
  action: 'search',
  emotion: 'focused',
  durationMs: 8000,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-search',
  interruptible: true,
};

const SPEAKING_CAND: PerformanceCandidate = {
  id: 'speaking-1',
  event: 'speaking',
  action: 'wave',
  emotion: 'happy',
  durationMs: 1400,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-speaking',
  interruptible: true,
  lineTemplateId: 'tpl-speaking',
};

const SUCCESS_CAND: PerformanceCandidate = {
  id: 'success-1',
  event: 'success',
  action: 'celebrate',
  emotion: 'happy',
  effects: ['confetti'],
  lineTemplateId: 'tpl-success',
  durationMs: 1500,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-success',
  interruptible: true,
};

const ERROR_CAND: PerformanceCandidate = {
  id: 'error-1',
  event: 'error',
  action: 'point',
  emotion: 'confused',
  lineTemplateId: 'tpl-error',
  durationMs: 1500,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-error',
  interruptible: false,
};

const WAITING_CAND: PerformanceCandidate = {
  id: 'waiting-1',
  event: 'waiting',
  action: 'wait_confirm',
  emotion: 'neutral',
  lineTemplateId: 'tpl-waiting',
  durationMs: 2500,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-waiting',
  interruptible: false,
};

const IDLE_CAND: PerformanceCandidate = {
  id: 'idle-1',
  event: 'idle',
  action: 'blink',
  emotion: 'calm',
  lineTemplateId: 'tpl-idle',
  durationMs: 1200,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-idle',
  interruptible: true,
};

const CANDIDATES: PerformanceCandidate[] = [
  RECEIVE_CAND,
  THINKING_CAND,
  SEARCH_CAND,
  SPEAKING_CAND,
  SUCCESS_CAND,
  ERROR_CAND,
  WAITING_CAND,
  IDLE_CAND,
];

const TPL_RECEIVE: LineTemplate = {
  id: 'tpl-receive',
  eventType: 'receive',
  mood: 'neutral',
  minLevel: 'stranger',
  text: '收到 {name}',
};

const TEMPLATES: LineTemplate[] = [
  TPL_RECEIVE,
  { id: 'tpl-thinking', eventType: 'thinking', mood: 'neutral', minLevel: 'stranger', text: '思考 {query}' },
  { id: 'tpl-search', eventType: 'search', mood: 'neutral', minLevel: 'stranger', text: '搜索 {query}' },
  { id: 'tpl-speaking', eventType: 'speaking', mood: 'neutral', minLevel: 'stranger', text: '开始说 {count}' },
  { id: 'tpl-success', eventType: 'success', mood: 'neutral', minLevel: 'stranger', text: '完成 {count}' },
  { id: 'tpl-error', eventType: 'error', mood: 'neutral', minLevel: 'stranger', text: '出错了 {name}' },
  { id: 'tpl-waiting', eventType: 'waiting', mood: 'neutral', minLevel: 'stranger', text: '确认 {name}' },
  { id: 'tpl-idle', eventType: 'idle', mood: 'neutral', minLevel: 'stranger', text: '待机中' },
];

interface Harness {
  director: PerformanceDirector;
  pool: PerformancePool;
  lineBank: LineBank;
}

function setup(overrides: Partial<PerformanceDirectorOptions> = {}): Harness {
  const pool = overrides.pool ?? new PerformancePool(CANDIDATES);
  const lineBank = overrides.lineBank ?? new LineBank(TEMPLATES);
  const tuning = { maxSegmentDurationMs: 5000, progressIntervalMs: 1000, ...(overrides.tuning ?? {}) };
  const director = new PerformanceDirector({
    ...overrides,
    pool,
    lineBank,
    tuning,
    now: overrides.now ?? (() => T0),
  });
  return { director, pool, lineBank };
}

function historyIds(pool: PerformancePool): string[] {
  return pool.history.map((item) => item.candidateId);
}

describe('PerformanceDirector - initial state and basic requests', () => {
  it('starts idle and exposes all script fields for an accepted request', () => {
    const { director, pool } = setup();
    expect(director.current).toBeNull();
    expect(director.startedAt).toBeNull();
    expect(director.queuedEvent).toBeNull();
    expect(director.isBusy).toBe(false);

    const decision = director.request(makeReq('receive', { vars: { name: '小樱' } }), 1000);
    expect(decision.accepted).toBe(true);
    expect(decision.reason).toBe('accepted');
    expect(decision.preempted).toBeUndefined();
    expect(decision.queued).toBeUndefined();
    expect(decision.progressDue).toBeUndefined();

    const script = scriptOf(decision);
    expect(script.event).toBe('receive');
    expect(script.candidateId).toBe('receive-1');
    expect(script.candidate.id).toBe('receive-1');
    expect(script.lineText).toBe('收到 小樱');
    expect(script.lineTemplateId).toBe('tpl-receive');
    expect(script.fallback).toBe(false);
    expect(script.action).toBe('nod');
    expect(script.emotion).toBe('happy');
    expect(script.effects).toEqual(['sparkle']);
    expect(script.actionKey).toBe('nod');
    expect(script.emotionKey).toBe('happy');
    expect(script.effectKeys).toEqual(['sparkle']);
    expect(script.vars).toEqual({ name: '小樱' });
    expect(script.durationMs).toBe(2000);
    expect(script.beats).toEqual(DEFAULT_BEATS.receive);
    expect(script.beat).toEqual(DEFAULT_BEATS.receive);
    expect(script.beat).not.toBe(script.beats);
    expect(script.interruptible).toBe(true);
    expect(script.startedAt).toBe(1000);
    expect(script.longRunning).toBe(false);

    expect(director.current).toBe(script);
    expect(director.startedAt).toBe(1000);
    expect(director.isBusy).toBe(true);
    expect(director.queuedEvent).toBeNull();

    expect(historyIds(pool)).toEqual(['receive-1']);
    expect(pool.history[0]?.cooldownKey).toBe('k-receive');
    expect(pool.history[0]?.event).toBe('receive');
    expect(pool.history[0]?.playedAt).toBe(1000);
  });

  it('handles idle requests directly and treats a current idle script as not busy', () => {
    const { director, pool } = setup();
    const idle = director.request(makeReq('idle'), 1000);
    expect(idle.accepted).toBe(true);
    expect(idle.reason).toBe('accepted');
    const script = scriptOf(idle);
    expect(script.event).toBe('idle');
    expect(script.candidateId).toBe('idle-1');
    expect(script.action).toBe('blink');
    expect(script.lineText).toBe('待机中');
    expect(director.isBusy).toBe(false);
    expect(director.startedAt).toBe(1000);
    expect(historyIds(pool)).toEqual(['idle-1']);

    const receive = director.request(makeReq('receive', { vars: { name: 'A' } }), 1200);
    expect(receive.accepted).toBe(true);
    expect(receive.preempted).toBeUndefined();
    expect(scriptOf(receive).candidateId).toBe('receive-1');
    expect(director.isBusy).toBe(true);
    expect(director.startedAt).toBe(1200);

    const idleWhileBusy = director.request(makeReq('idle'), 1300);
    expect(idleWhileBusy.accepted).toBe(false);
    expect(idleWhileBusy.reason).toBe('rejected_lower_priority');
    expect(idleWhileBusy.script).toBeUndefined();
    expect(director.current?.candidateId).toBe('receive-1');
  });

  it('normalizes unknown events to idle and fills missing mood/bond defensively', () => {
    const { director } = setup();
    const bogus = director.request(makeReq('bogus' as PerformanceEvent), 1000);
    expect(bogus.accepted).toBe(true);
    expect(scriptOf(bogus).event).toBe('idle');
    expect(scriptOf(bogus).candidateId).toBe('idle-1');
    expect(director.isBusy).toBe(false);

    director.cancel(1100);
    const bare = director.request({ event: 'receive' } as DirectorRequest, 1200);
    expect(bare.accepted).toBe(true);
    const script = scriptOf(bare);
    expect(script.event).toBe('receive');
    expect(script.candidateId).toBe('receive-1');
    expect(script.lineText).toBe('收到 ');
    expect(script.vars).toEqual({});

    director.cancel(1250);
    const nullRequest = director.request(null as unknown as DirectorRequest, 1300);
    expect(nullRequest.accepted).toBe(true);
    expect(scriptOf(nullRequest).event).toBe('idle');
  });

  it('uses the injected now() when no explicit timestamp is given', () => {
    const { director } = setup({ now: () => 4321 });
    const decision = director.request(makeReq('receive'));
    expect(scriptOf(decision).startedAt).toBe(4321);
    expect(director.startedAt).toBe(4321);
    expect(director.tick()).toEqual({ accepted: false, reason: 'idle', progressDue: false });
    const done = director.complete();
    expect(done.reason).toBe('idle');
    expect(director.startedAt).toBeNull();
  });
});

describe('PerformanceDirector - priorities, locks and queues', () => {
  it('exposes the documented priority ordering', () => {
    expect(PERFORMANCE_PRIORITY).toEqual({
      idle: 0,
      receive: 60,
      thinking: 50,
      search: 55,
      speaking: 58,
      success: 75,
      error: 100,
      waiting: 90,
    });
  });

  it('preempts lower priority work with higher priority events and rejects lower ones', () => {
    const { director, pool } = setup();
    director.request(makeReq('receive', { vars: { name: 'A' } }), 1000);

    for (const [event, at] of [
      ['thinking', 1100],
      ['search', 1110],
      ['speaking', 1120],
      ['idle', 1130],
    ] as const) {
      const rejected = director.request(makeReq(event), at);
      expect(rejected.accepted).toBe(false);
      expect(rejected.reason).toBe('rejected_lower_priority');
      expect(rejected.script).toBeUndefined();
      expect(rejected.preempted).toBeUndefined();
    }
    expect(director.current?.candidateId).toBe('receive-1');
    expect(director.startedAt).toBe(1000);
    expect(historyIds(pool)).toEqual(['receive-1']);

    const success = director.request(makeReq('success', { vars: { count: '2' } }), 1200);
    expect(success.accepted).toBe(true);
    expect(success.reason).toBe('accepted');
    expect(success.preempted?.candidateId).toBe('receive-1');
    expect(scriptOf(success).candidateId).toBe('success-1');
    expect(scriptOf(success).lineText).toBe('完成 2');
    expect(director.startedAt).toBe(1200);

    const error = director.request(makeReq('error', { vars: { name: 'X' } }), 1300);
    expect(error.accepted).toBe(true);
    expect(error.preempted?.candidateId).toBe('success-1');
    expect(scriptOf(error).candidateId).toBe('error-1');
    expect(scriptOf(error).lineText).toBe('出错了 X');
    expect(scriptOf(error).interruptible).toBe(false);
    expect(director.startedAt).toBe(1300);
    expect(historyIds(pool)).toEqual(['receive-1', 'success-1', 'error-1']);
  });

  it('allows same-priority preemption only when both sides are interruptible', () => {
    const { director, pool } = setup();
    director.request(makeReq('search', { vars: { query: '预算' } }), 1000);

    const same = director.request(makeReq('search', { vars: { query: '日程' } }), 1200);
    expect(same.accepted).toBe(true);
    expect(same.preempted?.candidateId).toBe('search-1');
    expect(scriptOf(same).lineText).toBe('搜索 日程');
    expect(scriptOf(same).lineTemplateId).toBe('tpl-search');
    expect(director.startedAt).toBe(1200);
    expect(historyIds(pool)).toEqual(['search-1', 'search-1']);

    const nonInterruptibleRequest = director.request(makeReq('search', { interruptible: false }), 1300);
    expect(nonInterruptibleRequest.accepted).toBe(false);
    expect(nonInterruptibleRequest.reason).toBe('rejected_lower_priority');
    expect(director.startedAt).toBe(1200);
    expect(director.current?.candidateId).toBe('search-1');
  });

  it('locks non-interruptible segments, queues highest priority and applies the queue on complete', () => {
    const { director, pool } = setup();
    const waiting = director.request(makeReq('waiting', { vars: { name: '小樱' } }), 1000);
    expect(waiting.accepted).toBe(true);
    expect(scriptOf(waiting).interruptible).toBe(false);
    expect(scriptOf(waiting).candidateId).toBe('waiting-1');

    const lockThinking = director.request(makeReq('thinking'), 1050);
    expect(lockThinking).toMatchObject({ accepted: false, reason: 'rejected_locked', queued: 'thinking' });
    expect(lockThinking.script).toBeUndefined();
    expect(director.queuedEvent).toBe('thinking');
    expect(director.current?.event).toBe('waiting');
    expect(historyIds(pool)).toEqual(['waiting-1']);

    const lockSearch = director.request(makeReq('search'), 1100);
    expect(lockSearch).toMatchObject({ accepted: false, reason: 'rejected_locked', queued: 'search' });
    expect(director.queuedEvent).toBe('search');

    const lockReceive = director.request(makeReq('receive'), 1150);
    expect(lockReceive).toMatchObject({ accepted: false, reason: 'rejected_locked', queued: 'receive' });

    const lockError = director.request(makeReq('error'), 1160);
    expect(lockError).toMatchObject({ accepted: false, reason: 'rejected_locked', queued: 'error' });
    expect(director.queuedEvent).toBe('error');

    const lockSuccess = director.request(makeReq('success'), 1170);
    expect(lockSuccess).toMatchObject({ accepted: false, reason: 'rejected_locked', queued: 'error' });

    const lockIdle = director.request(makeReq('idle'), 1180);
    expect(lockIdle.accepted).toBe(false);
    expect(lockIdle.reason).toBe('rejected_locked');
    expect(lockIdle.queued).toBeUndefined();
    expect(director.queuedEvent).toBe('error');

    const applied = director.complete(2000);
    expect(applied.accepted).toBe(true);
    expect(applied.reason).toBe('queued_applied');
    expect(applied.preempted).toBeUndefined();
    expect(scriptOf(applied).event).toBe('error');
    expect(scriptOf(applied).candidateId).toBe('error-1');
    expect(director.startedAt).toBe(2000);
    expect(director.isBusy).toBe(true);
    expect(director.queuedEvent).toBeNull();
    expect(historyIds(pool)).toEqual(['waiting-1', 'error-1']);

    // 队列里的 thinking 已被更高优先级的 error 取代，不会因后续 complete 再次播放
    const lockAgain = director.request(makeReq('thinking'), 2100);
    expect(lockAgain).toMatchObject({ accepted: false, reason: 'rejected_locked', queued: 'thinking' });
    expect(director.queuedEvent).toBe('thinking');

    const appliedThinking = director.complete(2500);
    expect(appliedThinking.reason).toBe('queued_applied');
    expect(scriptOf(appliedThinking).candidateId).toBe('thinking-1');
    expect(scriptOf(appliedThinking).lineText).toBe('思考 ');
    expect(director.startedAt).toBe(2500);
    expect(historyIds(pool)).toEqual(['waiting-1', 'error-1', 'thinking-1']);

    const idle = director.complete(3000);
    expect(idle.accepted).toBe(true);
    expect(idle.reason).toBe('idle');
    expect(idle.preempted).toBeUndefined();
    const idleScript = scriptOf(idle);
    expect(idleScript.event).toBe('idle');
    expect(idleScript.candidateId).toBe('idle-1');
    expect(idleScript.startedAt).toBeNull();
    expect(idleScript.lineText).toBe('待机中');
    expect(director.startedAt).toBeNull();
    expect(director.isBusy).toBe(false);
    expect(director.current).toBe(idleScript);
    expect(director.queuedEvent).toBeNull();
    expect(historyIds(pool)).toEqual(['waiting-1', 'error-1', 'thinking-1']);
  });

  it('keeps the latest request when queued requests share the highest priority', () => {
    const { director } = setup();
    director.request(makeReq('waiting'), 1000);
    expect(director.request(makeReq('receive', { vars: { name: '旧' } }), 1100).queued).toBe('receive');
    expect(director.request(makeReq('receive', { vars: { name: '新' } }), 1200).queued).toBe('receive');
    expect(director.queuedEvent).toBe('receive');

    const applied = director.complete(2000);
    expect(applied.reason).toBe('queued_applied');
    expect(scriptOf(applied).candidateId).toBe('receive-1');
    expect(scriptOf(applied).lineText).toBe('收到 新');
  });

  it('force preempts locked segments, clears stale queues and resets to idle when forced', () => {
    const { director, pool } = setup();
    director.request(makeReq('waiting'), 1000);
    director.request(makeReq('error'), 1100);
    expect(director.queuedEvent).toBe('error');

    const forced = director.request(makeReq('success', { force: true, vars: { count: '3' } }), 1500);
    expect(forced.accepted).toBe(true);
    expect(forced.reason).toBe('accepted');
    expect(forced.preempted?.candidateId).toBe('waiting-1');
    expect(scriptOf(forced).candidateId).toBe('success-1');
    expect(scriptOf(forced).lineText).toBe('完成 3');
    expect(director.queuedEvent).toBeNull();
    expect(director.startedAt).toBe(1500);

    // 旧队列已被强制抢占清空 → 结束后落回 idle 而不是补播 error
    const done = director.complete(2000);
    expect(done.reason).toBe('idle');
    expect(scriptOf(done).event).toBe('idle');
    expect(director.isBusy).toBe(false);
    expect(historyIds(pool)).toEqual(['waiting-1', 'success-1']);

    director.request(makeReq('waiting'), 2100);
    director.request(makeReq('error'), 2200);
    const forcedLower = director.request(makeReq('receive', { force: true, vars: { name: '强行' } }), 2300);
    expect(forcedLower.accepted).toBe(true);
    expect(forcedLower.preempted?.candidateId).toBe('waiting-1');
    expect(scriptOf(forcedLower).candidateId).toBe('receive-1');
    expect(director.queuedEvent).toBeNull();

    const forcedIdle = director.request(makeReq('idle', { force: true }), 2400);
    expect(forcedIdle.accepted).toBe(true);
    expect(forcedIdle.preempted?.candidateId).toBe('receive-1');
    expect(scriptOf(forcedIdle).event).toBe('idle');
    expect(director.isBusy).toBe(false);
    expect(director.startedAt).toBe(2400);

    const afterIdle = director.request(makeReq('error'), 2500);
    expect(afterIdle.accepted).toBe(true);
    expect(afterIdle.preempted).toBeUndefined();
    expect(scriptOf(afterIdle).candidateId).toBe('error-1');
    expect(director.startedAt).toBe(2500);

    // 锁定期间强制 idle 也可打断
    const { director: d2 } = setup();
    d2.request(makeReq('waiting'), 1000);
    d2.request(makeReq('error'), 1100);
    const forceIdleLocked = d2.request(makeReq('idle', { force: true }), 1200);
    expect(forceIdleLocked.accepted).toBe(true);
    expect(forceIdleLocked.preempted?.candidateId).toBe('waiting-1');
    expect(scriptOf(forceIdleLocked).event).toBe('idle');
    expect(d2.isBusy).toBe(false);
    expect(d2.queuedEvent).toBeNull();
  });
});

describe('PerformanceDirector - timeout and progress', () => {
  it('auto-completes timed-out segments before evaluating a new request', () => {
    const { director, pool } = setup();
    director.request(makeReq('receive', { vars: { name: 'A' } }), 1000);

    const before = director.request(makeReq('thinking'), 5999);
    expect(before.accepted).toBe(false);
    expect(before.reason).toBe('rejected_lower_priority');
    expect(director.current?.candidateId).toBe('receive-1');
    expect(director.startedAt).toBe(1000);

    const atTimeout = director.request(makeReq('thinking', { vars: { query: '预算' } }), 6000);
    expect(atTimeout.accepted).toBe(true);
    expect(atTimeout.reason).toBe('accepted');
    expect(atTimeout.preempted).toBeUndefined();
    const script = scriptOf(atTimeout);
    expect(script.event).toBe('thinking');
    expect(script.candidateId).toBe('thinking-1');
    expect(script.lineText).toBe('思考 预算');
    expect(director.startedAt).toBe(6000);
    expect(director.isBusy).toBe(true);
    // 超时自动生成的 idle 不进入候选池历史
    expect(historyIds(pool)).toEqual(['receive-1', 'thinking-1']);
  });

  it('applies a queued request during a timeout triggered by a new request', () => {
    const { director, pool } = setup();
    director.request(makeReq('waiting'), 1000);
    director.request(makeReq('error'), 1100);

    // 超时先消化队列中的 error（不可打断），随后到来的 success 被锁定并入队
    const result = director.request(makeReq('success'), 6000);
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe('rejected_locked');
    expect(result.queued).toBe('success');
    expect(director.current?.candidateId).toBe('error-1');
    expect(director.startedAt).toBe(6000);
    expect(director.isBusy).toBe(true);
    expect(director.queuedEvent).toBe('success');
    expect(historyIds(pool)).toEqual(['waiting-1', 'error-1']);

    const applied = director.complete(7000);
    expect(applied.reason).toBe('queued_applied');
    expect(scriptOf(applied).candidateId).toBe('success-1');
    expect(director.queuedEvent).toBeNull();
    expect(historyIds(pool)).toEqual(['waiting-1', 'error-1', 'success-1']);
  });

  it('tick times out to idle without recording the idle script', () => {
    const { director, pool } = setup();
    director.request(makeReq('receive'), 1000);
    expect(director.tick(5999)).toEqual({ accepted: false, reason: 'idle', progressDue: false });

    const timedOut = director.tick(6000);
    expect(timedOut.accepted).toBe(true);
    expect(timedOut.reason).toBe('timeout');
    expect(timedOut.progressDue).toBe(false);
    const script = scriptOf(timedOut);
    expect(script.event).toBe('idle');
    expect(script.candidateId).toBe('idle-1');
    expect(script.startedAt).toBeNull();
    expect(director.startedAt).toBeNull();
    expect(director.isBusy).toBe(false);
    expect(director.current).toBe(script);
    expect(historyIds(pool)).toEqual(['receive-1']);

    expect(director.tick(9000)).toEqual({ accepted: false, reason: 'idle', progressDue: false });
  });

  it('tick timeout applies a queued request and reports timeout', () => {
    const { director, pool } = setup();
    director.request(makeReq('waiting'), 1000);
    director.request(makeReq('error'), 1200);

    const timedOut = director.tick(6000);
    expect(timedOut.accepted).toBe(true);
    expect(timedOut.reason).toBe('timeout');
    expect(timedOut.progressDue).toBe(false);
    expect(timedOut.preempted).toBeUndefined();
    expect(scriptOf(timedOut).event).toBe('error');
    expect(scriptOf(timedOut).candidateId).toBe('error-1');
    expect(director.current?.candidateId).toBe('error-1');
    expect(director.startedAt).toBe(6000);
    expect(director.isBusy).toBe(true);
    expect(director.queuedEvent).toBeNull();
    expect(historyIds(pool)).toEqual(['waiting-1', 'error-1']);
  });

  it('emits progress ticks for long-running work and lets timeout win at the deadline', () => {
    const { director, pool } = setup();
    const started = director.request(makeReq('search', { longRunning: true, vars: { query: '预算' } }), 1000);
    expect(started.accepted).toBe(true);
    expect(scriptOf(started).durationMs).toBe(5000);
    expect(scriptOf(started).longRunning).toBe(false);
    expect(scriptOf(started).lineText).toBe('搜索 预算');

    expect(director.tick(1500)).toEqual({ accepted: false, reason: 'idle', progressDue: false });
    expect(director.tick(2000)).toEqual({ accepted: false, reason: 'progress', progressDue: true });
    expect(director.tick(2500)).toEqual({ accepted: false, reason: 'idle', progressDue: false });
    expect(director.tick(3000)).toEqual({ accepted: false, reason: 'progress', progressDue: true });

    const timeout = director.tick(6000);
    expect(timeout.accepted).toBe(true);
    expect(timeout.reason).toBe('timeout');
    expect(timeout.progressDue).toBe(false);
    expect(scriptOf(timeout).event).toBe('idle');
    expect(historyIds(pool)).toEqual(['search-1']);
  });

  it('setLongRunning toggles progress reporting and resets the progress clock', () => {
    const { director } = setup();
    director.request(makeReq('receive'), 1000);
    expect(director.tick(3000)).toEqual({ accepted: false, reason: 'idle', progressDue: false });

    director.setLongRunning(true, 3000);
    expect(director.tick(3500)).toEqual({ accepted: false, reason: 'idle', progressDue: false });
    expect(director.tick(4000)).toEqual({ accepted: false, reason: 'progress', progressDue: true });

    director.setLongRunning(false, 4000);
    expect(director.tick(5999)).toEqual({ accepted: false, reason: 'idle', progressDue: false });

    const timeout = director.tick(6000);
    expect(timeout.reason).toBe('timeout');
    expect(timeout.progressDue).toBe(false);

    // 已回落 idle 后即使标记 longRunning 也不会产生进度提示
    director.setLongRunning(true, 6000);
    expect(director.tick(7500)).toEqual({ accepted: false, reason: 'idle', progressDue: false });
  });
});

describe('PerformanceDirector - cancel, fallback and assets', () => {
  it('cancel clears script, queue and long-running flags', () => {
    const { director, pool } = setup();
    director.request(makeReq('waiting'), 1000);
    director.setLongRunning(true, 1050);
    director.request(makeReq('error'), 1100);

    director.cancel(1200);
    expect(director.current).toBeNull();
    expect(director.startedAt).toBeNull();
    expect(director.queuedEvent).toBeNull();
    expect(director.isBusy).toBe(false);
    expect(director.tick(1300)).toEqual({ accepted: false, reason: 'idle', progressDue: false });

    const done = director.complete(1400);
    expect(done.reason).toBe('idle');
    expect(scriptOf(done).event).toBe('idle');
    expect(director.startedAt).toBeNull();
    expect(historyIds(pool)).toEqual(['waiting-1']);

    director.cancel();
    expect(director.current).toBeNull();
    const afterCancel = director.request(makeReq('success', { vars: { count: '1' } }), 2000);
    expect(afterCancel.accepted).toBe(true);
    expect(afterCancel.preempted).toBeUndefined();
    expect(scriptOf(afterCancel).candidateId).toBe('success-1');
  });

  it('builds a fallback script when the pool is empty', () => {
    const { director, pool } = setup({ pool: new PerformancePool([]) });
    const decision = director.request(makeReq('receive', { vars: { name: '小樱' } }), 1000);
    expect(decision.accepted).toBe(true);
    expect(decision.reason).toBe('accepted');
    const script = scriptOf(decision);
    expect(script.fallback).toBe(true);
    expect(script.candidateId).toBe('fallback-receive');
    expect(script.candidate.id).toBe('fallback-receive');
    expect(script.action).toBe('idle');
    expect(script.emotion).toBe('neutral');
    expect(script.effects).toEqual([]);
    expect(script.actionKey).toBe('idle');
    expect(script.emotionKey).toBe('neutral');
    expect(script.effectKeys).toEqual([]);
    expect(script.lineText).toBe(DEFAULT_FALLBACK_LINE);
    expect(script.lineTemplateId).toBeUndefined();
    expect(script.durationMs).toBe(1000);
    expect(script.interruptible).toBe(true);
    expect(script.startedAt).toBe(1000);
    expect(script.beats).toEqual(DEFAULT_BEATS.receive);
    expect(director.isBusy).toBe(true);
    expect(pool.history).toEqual([]);

    const done = director.complete(1500);
    expect(done.reason).toBe('idle');
    const idleScript = scriptOf(done);
    expect(idleScript.fallback).toBe(true);
    expect(idleScript.event).toBe('idle');
    expect(idleScript.candidateId).toBe('fallback-idle');
    expect(idleScript.startedAt).toBeNull();
    expect(director.startedAt).toBeNull();
    expect(director.isBusy).toBe(false);
    expect(pool.history).toEqual([]);
  });

  it('renders the fallback line with variables and clamps its duration', () => {
    const custom = setup({
      pool: new PerformancePool([]),
      tuning: { fallbackLine: '{name} 我来啦，{missing}' },
    });
    const script = scriptOf(custom.director.request(makeReq('receive', { vars: { name: '小樱' } }), 1000));
    expect(script.lineText).toBe('小樱 我来啦，');
    expect(script.durationMs).toBe(1000);

    const short = setup({
      pool: new PerformancePool([]),
      tuning: { maxSegmentDurationMs: 500 },
    });
    const fallbackShort = scriptOf(short.director.request(makeReq('receive'), 1000));
    expect(fallbackShort.durationMs).toBe(500);
    const timedOut = short.director.tick(1500);
    expect(timedOut.reason).toBe('timeout');
    expect(scriptOf(timedOut).event).toBe('idle');
    expect(scriptOf(timedOut).candidateId).toBe('fallback-idle');
    expect(short.director.startedAt).toBeNull();
  });

  it('fallback scripts honor explicit non-interruptible requests and still queue', () => {
    const { director } = setup({ pool: new PerformancePool([]) });
    const first = director.request(makeReq('receive', { interruptible: false }), 1000);
    expect(scriptOf(first).fallback).toBe(true);
    expect(scriptOf(first).interruptible).toBe(false);

    const locked = director.request(makeReq('error'), 1100);
    expect(locked).toMatchObject({ accepted: false, reason: 'rejected_locked', queued: 'error' });

    const applied = director.complete(2000);
    expect(applied.reason).toBe('queued_applied');
    expect(scriptOf(applied).event).toBe('error');
    expect(scriptOf(applied).fallback).toBe(true);
    expect(scriptOf(applied).candidateId).toBe('fallback-error');
    expect(director.startedAt).toBe(2000);
    expect(director.isBusy).toBe(true);
  });

  it('uses the fallback line when the line bank has no matching template', () => {
    const { director, pool } = setup({
      lineBank: new LineBank([]),
      tuning: { fallbackLine: '{name} 备用台词' },
    });
    const script = scriptOf(director.request(makeReq('receive', { vars: { name: '小樱' } }), 1000));
    expect(script.candidateId).toBe('receive-1');
    expect(script.fallback).toBe(true);
    expect(script.lineText).toBe('小樱 备用台词');
    expect(script.lineTemplateId).toBeUndefined();
    expect(script.action).toBe('nod');
    expect(historyIds(pool)).toEqual(['receive-1']);
  });

  it('survives a throwing line bank or candidate pool without throwing', () => {
    const throwingLineBank = {
      select() {
        throw new Error('line boom');
      },
    } as unknown as LineBank;
    const lineCase = setup({ lineBank: throwingLineBank, tuning: { fallbackLine: '备用' } });
    const lineScript = scriptOf(lineCase.director.request(makeReq('receive', { vars: { name: 'A' } }), 1000));
    expect(lineScript.candidateId).toBe('receive-1');
    expect(lineScript.lineText).toBe('备用');
    expect(lineScript.fallback).toBe(true);
    expect(lineScript.lineTemplateId).toBeUndefined();

    const throwingPool = {
      select() {
        throw new Error('pool boom');
      },
      getCandidates() {
        return [];
      },
      history: [],
    } as unknown as PerformancePool;
    const poolCase = setup({ pool: throwingPool });
    const poolDecision = poolCase.director.request(makeReq('receive'), 1000);
    expect(poolDecision.accepted).toBe(true);
    const poolScript = scriptOf(poolDecision);
    expect(poolScript.fallback).toBe(true);
    expect(poolScript.candidateId).toBe('fallback-receive');
    expect(poolScript.lineText).toBe(DEFAULT_FALLBACK_LINE);
  });

  it('filters unavailable candidates through AssetFallback and resolves chain keys', () => {
    const fallback = AssetFallback.forKeys([
      'action:neutral:nod',
      'emotion:neutral:happy',
      'effect:neutral:sparkle',
    ]);
    const { director, pool } = setup({ fallback });
    const accepted = director.request(makeReq('receive', { vars: { name: '小樱' } }), 1000);
    expect(accepted.accepted).toBe(true);
    const script = scriptOf(accepted);
    expect(script.fallback).toBe(false);
    expect(script.candidateId).toBe('receive-1');
    expect(script.actionKey).toBe('action:neutral:nod');
    expect(script.emotionKey).toBe('emotion:neutral:happy');
    expect(script.effectKeys).toEqual(['effect:neutral:sparkle']);
    expect(script.action).toBe('nod');
    expect(script.emotion).toBe('happy');
    expect(script.effects).toEqual(['sparkle']);

    const done = director.complete(1100);
    expect(done.reason).toBe('idle');
    // thinking 候选的 idle/thinking 资源不存在 → 不可用 → 回退脚本
    const blocked = director.request(makeReq('thinking'), 1200);
    expect(blocked.accepted).toBe(true);
    const fallbackScript = scriptOf(blocked);
    expect(fallbackScript.fallback).toBe(true);
    expect(fallbackScript.candidateId).toBe('fallback-thinking');
    expect(fallbackScript.event).toBe('thinking');
    expect(fallbackScript.action).toBe('idle');
    expect(fallbackScript.emotion).toBe('neutral');
    expect(fallbackScript.actionKey).toBe('idle');
    expect(fallbackScript.emotionKey).toBe('neutral');
    expect(historyIds(pool)).toEqual(['receive-1']);

    // 仅存在基础回退资源：走链回退并过滤缺失特效
    const chain = AssetFallback.forKeys(['action:idle', 'emotion:idle']);
    const chainCase = setup({ fallback: chain });
    const chainScript = scriptOf(chainCase.director.request(makeReq('receive'), 1000));
    expect(chainScript.fallback).toBe(false);
    expect(chainScript.candidateId).toBe('receive-1');
    expect(chainScript.actionKey).toBe('action:idle');
    expect(chainScript.emotionKey).toBe('emotion:idle');
    expect(chainScript.effectKeys).toEqual([]);
    expect(chainScript.action).toBe('nod');
    expect(chainScript.emotion).toBe('happy');
    expect(chainScript.effects).toEqual(['sparkle']);
  });

  it('supports custom resolveAssetKeys and treats null/invalid/throwing results as unavailable', () => {
    const calls: Array<[string, MoodLabel]> = [];
    const resolveAssetKeys = (candidate: PerformanceCandidate, mood: MoodLabel): ResolvedAssetKeys | null => {
      calls.push([candidate.id, mood]);
      if (candidate.id === 'receive-1') {
        return {
          actionKey: 'a:nod',
          emotionKey: 'e:happy',
          effectKeys: ['fx:1', 2, 'fx:2'] as unknown as string[],
        };
      }
      return null;
    };
    const { director, pool } = setup({
      resolveAssetKeys,
      fallback: AssetFallback.forKeys([]),
      tuning: { fallbackLine: '自定义回退' },
    });
    const decision = director.request(makeReq('receive', { mood: makeMood('happy'), vars: { name: 'A' } }), 1000);
    const script = scriptOf(decision);
    expect(script.fallback).toBe(false);
    expect(script.candidateId).toBe('receive-1');
    expect(script.actionKey).toBe('a:nod');
    expect(script.emotionKey).toBe('e:happy');
    expect(script.effectKeys).toEqual(['fx:1', 'fx:2']);
    expect(calls).toContainEqual(['receive-1', 'happy']);

    director.complete(1100);
    const thinking = director.request(makeReq('thinking'), 1200);
    expect(scriptOf(thinking).fallback).toBe(true);
    expect(scriptOf(thinking).candidateId).toBe('fallback-thinking');
    expect(scriptOf(thinking).lineText).toBe('自定义回退');
    expect(calls).toContainEqual(['thinking-1', 'neutral']);
    expect(historyIds(pool)).toEqual(['receive-1']);

    const invalidShape = setup({
      resolveAssetKeys: () => ({ actionKey: 'a' }) as unknown as ResolvedAssetKeys,
    });
    expect(scriptOf(invalidShape.director.request(makeReq('receive'), 1000)).fallback).toBe(true);

    const throwing = setup({
      resolveAssetKeys: () => {
        throw new Error('resolver boom');
      },
    });
    const throwingDecision = throwing.director.request(makeReq('receive'), 1000);
    expect(throwingDecision.accepted).toBe(true);
    expect(scriptOf(throwingDecision).fallback).toBe(true);
    expect(scriptOf(throwingDecision).candidateId).toBe('fallback-receive');
  });
});

describe('PerformanceDirector - 动态可用动作集合', () => {
  const LOOK_CAND: PerformanceCandidate = {
    ...RECEIVE_CAND,
    id: 'look-1',
    action: 'look_around',
    effects: [],
    cooldownKey: 'k-look',
  };

  it('只接受 availableActions 内的动作，其余候选被跳过并走回退脚本', () => {
    const fallback = AssetFallback.forKeys([
      'action:neutral:nod',
      'action:neutral:look_around',
      'emotion:neutral:happy',
    ]);
    const lookPool = new PerformancePool([LOOK_CAND]);
    const lookCase = setup({ pool: lookPool, fallback, availableActions: ['look_around'] });
    const script = scriptOf(lookCase.director.request(makeReq('receive'), 1000));
    expect(script.fallback).toBe(false);
    expect(script.candidateId).toBe('look-1');
    expect(script.action).toBe('look_around');
    expect(historyIds(lookPool)).toEqual(['look-1']);

    // nod 候选因动作不在可用集合而被跳过；池中无其它候选 → 回退脚本
    const nodPool = new PerformancePool([RECEIVE_CAND]);
    const nodCase = setup({ pool: nodPool, fallback, availableActions: ['look_around'] });
    const fallbackDecision = nodCase.director.request(makeReq('receive'), 1000);
    expect(scriptOf(fallbackDecision).candidateId).toBe('fallback-receive');
    expect(nodPool.history).toEqual([]);
  });

  it('接受 ActionCatalog 作为依赖：无模型用内置动作，有模型仅用模型动作', () => {
    const fallback = AssetFallback.forKeys([
      'action:neutral:nod',
      'action:neutral:look_around',
      'emotion:neutral:happy',
    ]);
    const noModel = setup({
      pool: new PerformancePool([RECEIVE_CAND, LOOK_CAND]),
      fallback,
      availableActions: createActionCatalog(),
    });
    const builtinScript = scriptOf(noModel.director.request(makeReq('receive'), 1000));
    expect(builtinScript.candidateId).toBe('receive-1');
    expect(builtinScript.action).toBe('nod');

    const catalog = createActionCatalog({
      motions: [{ id: 'm-look', action: 'look_around' }],
    } as never);
    const withModel = setup({
      pool: new PerformancePool([RECEIVE_CAND, LOOK_CAND]),
      fallback,
      availableActions: catalog,
    });
    const modelScript = scriptOf(withModel.director.request(makeReq('receive'), 1000));
    expect(modelScript.candidateId).toBe('look-1');
    expect(modelScript.action).toBe('look_around');
  });

  it('updateConfig 可切换 availableActions 并立即影响后续候选筛选', () => {
    const fallback = AssetFallback.forKeys([
      'action:neutral:nod',
      'action:neutral:look_around',
      'emotion:neutral:happy',
    ]);
    const pool = new PerformancePool([RECEIVE_CAND, LOOK_CAND]);
    const { director } = setup({ pool, fallback, availableActions: ['look_around'] });

    director.updateConfig({ availableActions: ['nod'] });
    const nodScript = scriptOf(director.request(makeReq('receive'), 1000));
    expect(nodScript.candidateId).toBe('receive-1');
    expect(nodScript.action).toBe('nod');

    director.cancel(1100);
    director.updateConfig({ availableActions: null });
    // 重置回默认内置动作集合后 nod 仍可播
    const afterReset = scriptOf(director.request(makeReq('receive'), 1200));
    expect(afterReset.candidateId).toBe('receive-1');
  });
});

describe('PerformanceDirector - durations, beats, line selection and preview', () => {
  it('caps durations at maxSegmentDurationMs and applies receive beat overrides', () => {
    const { director } = setup({
      tuning: {
        maxSegmentDurationMs: 3000,
        defaultBeats: { receive: { holdMs: 777 } },
      } as unknown as Partial<PerformanceTuning>,
    });
    const search = director.request(makeReq('search', { vars: { query: '预算' } }), 1000);
    expect(scriptOf(search).durationMs).toBe(3000);
    expect(scriptOf(search).beats).toEqual(DEFAULT_BEATS.search);

    const receive = director.request(makeReq('receive'), 1500);
    const script = scriptOf(receive);
    expect(receive.preempted?.candidateId).toBe('search-1');
    expect(script.durationMs).toBe(2000);
    expect(script.beats).toEqual({ ...DEFAULT_BEATS.receive, holdMs: 777 });
    expect(script.beat).toEqual({ ...DEFAULT_BEATS.receive, holdMs: 777 });
  });

  it('falls back to a 1000ms duration for invalid candidate durations', () => {
    const weird: PerformanceCandidate = { ...RECEIVE_CAND, durationMs: 0 };
    const { director } = setup({ pool: new PerformancePool([weird]), tuning: { maxSegmentDurationMs: 3000 } });
    const script = scriptOf(director.request(makeReq('receive'), 1000));
    expect(script.candidateId).toBe('receive-1');
    expect(script.durationMs).toBe(1000);
  });

  it('propagates the injected random source to the line bank and handles anti-repeat', () => {
    const templates: LineTemplate[] = [
      { id: 't-a', eventType: 'success', mood: 'neutral', minLevel: 'stranger', text: '甲 {count}' },
      { id: 't-b', eventType: 'success', mood: 'neutral', minLevel: 'stranger', text: '乙 {count}' },
    ];
    const pool = new PerformancePool([{ ...SUCCESS_CAND, lineTemplateId: undefined }]);
    const { director } = setup({
      pool,
      lineBank: new LineBank(templates, { random: () => 0 }),
      random: () => 0.99,
    });
    const first = director.request(makeReq('success', { vars: { count: '1' } }), 1000);
    expect(scriptOf(first).lineText).toBe('乙 1');
    expect(scriptOf(first).lineTemplateId).toBe('t-b');

    const done = director.complete(1500);
    expect(done.reason).toBe('idle');
    const second = director.request(makeReq('success', { vars: { count: '2' } }), 2000);
    expect(scriptOf(second).lineText).toBe('甲 2');
    expect(scriptOf(second).lineTemplateId).toBe('t-a');
  });

  it('buildScript previews scripts without touching director state and supports record/fallback options', () => {
    const { director, pool } = setup();
    const preview = director.buildScript(makeReq('receive', { vars: { name: '预览' } }), 1000, { record: false });
    expect(preview.event).toBe('receive');
    expect(preview.candidateId).toBe('receive-1');
    expect(preview.lineText).toBe('收到 预览');
    expect(preview.startedAt).toBe(1000);
    expect(preview.fallback).toBe(false);
    expect(director.current).toBeNull();
    expect(director.isBusy).toBe(false);
    expect(pool.history).toEqual([]);

    const recorded = director.buildScript(makeReq('success', { vars: { count: '1' } }), 1100);
    expect(recorded.candidateId).toBe('success-1');
    expect(recorded.lineText).toBe('完成 1');
    expect(historyIds(pool)).toEqual(['success-1']);
    expect(director.current).toBeNull();

    const forcedFallback = director.buildScript(makeReq('receive'), 1200, {
      fallbackScript: true,
      record: false,
    });
    expect(forcedFallback.fallback).toBe(true);
    expect(forcedFallback.candidateId).toBe('fallback-receive');
    expect(forcedFallback.lineText).toBe(DEFAULT_FALLBACK_LINE);
    expect(historyIds(pool)).toEqual(['success-1']);

    const bogus = director.buildScript({ event: 'bogus' as PerformanceEvent } as DirectorRequest, 1300, {
      record: false,
    });
    expect(bogus.event).toBe('idle');
    expect(bogus.candidateId).toBe('idle-1');
    expect(bogus.startedAt).toBe(1300);

    const nullReq = director.buildScript(null as unknown as DirectorRequest, 1400, { record: false });
    expect(nullReq.event).toBe('idle');
    expect(nullReq.lineText).toBe('待机中');

    const mixedVars = director.buildScript(
      makeReq('receive', { vars: { name: 'A', count: 5, query: 'q' } as unknown as Record<string, string> }),
      1500,
      { record: false },
    );
    expect(mixedVars.vars).toEqual({ name: 'A', query: 'q' });
  });
});

describe('PerformanceDirector - updateConfig', () => {
  it('merges and clamps tuning overrides without resetting untouched fields', () => {
    const { director } = setup({
      tuning: { defaultBeats: { success: { holdMs: 999 } } } as unknown as Partial<PerformanceTuning>,
    });
    director.updateConfig({ tuning: { maxSegmentDurationMs: 2000 } });

    const search = director.request(makeReq('search'), 1000);
    expect(scriptOf(search).durationMs).toBe(2000);
    expect(director.tick(2999)).toEqual({ accepted: false, reason: 'idle', progressDue: false });
    const timedOut = director.tick(3000);
    expect(timedOut.reason).toBe('timeout');
    expect(scriptOf(timedOut).event).toBe('idle');

    const success = director.request(makeReq('success'), 4000);
    expect(scriptOf(success).beats.holdMs).toBe(999);
  });

  it('replaces the pool and line bank while preserving independent state', () => {
    const { director, pool: oldPool } = setup();
    const newPool = new PerformancePool([
      { ...SUCCESS_CAND, id: 'success-v2', lineTemplateId: 'tpl-v2', action: 'wave' },
    ]);
    const newBank = new LineBank([
      { id: 'tpl-v2', eventType: 'success', mood: 'neutral', minLevel: 'stranger', text: '新版 {count}' },
    ]);
    director.updateConfig({ pool: newPool, lineBank: newBank });

    const decision = director.request(makeReq('success', { vars: { count: '1' } }), 1000);
    const script = scriptOf(decision);
    expect(script.candidateId).toBe('success-v2');
    expect(script.action).toBe('wave');
    expect(script.lineText).toBe('新版 1');
    expect(script.lineTemplateId).toBe('tpl-v2');
    expect(historyIds(newPool)).toEqual(['success-v2']);
    expect(oldPool.history).toEqual([]);

    const done = director.complete(1500);
    expect(done.reason).toBe('idle');
    expect(scriptOf(done).fallback).toBe(true);
    expect(scriptOf(done).event).toBe('idle');
    expect(director.isBusy).toBe(false);
  });

  it('replaces and clears the asset fallback resolver', () => {
    const { director, pool } = setup();
    director.updateConfig({ fallback: AssetFallback.forKeys([]) });
    const blocked = director.request(makeReq('receive'), 1000);
    expect(blocked.accepted).toBe(true);
    expect(scriptOf(blocked).fallback).toBe(true);
    expect(scriptOf(blocked).candidateId).toBe('fallback-receive');
    expect(pool.history).toEqual([]);

    director.cancel(1100);
    director.updateConfig({ fallback: undefined });
    const restored = director.request(makeReq('receive', { vars: { name: '小樱' } }), 1200);
    const script = scriptOf(restored);
    expect(script.fallback).toBe(false);
    expect(script.candidateId).toBe('receive-1');
    expect(script.lineText).toBe('收到 小樱');
    expect(historyIds(pool)).toEqual(['receive-1']);
  });

  it('rebuilds the pool with cooldown tuning while keeping history', () => {
    const candA: PerformanceCandidate = {
      ...RECEIVE_CAND,
      id: 'rec-a',
      action: 'nod',
      weight: 3,
      cooldownKey: 'shared',
    };
    const candB: PerformanceCandidate = {
      ...RECEIVE_CAND,
      id: 'rec-b',
      action: 'wave',
      weight: 2,
      cooldownKey: 'other',
    };
    const { director, pool } = setup({
      pool: new PerformancePool([candA, candB], { random: () => 0.5 }),
      random: () => 0.5,
    });
    const first = director.request(makeReq('receive', { vars: { name: 'A' } }), 1000);
    expect(scriptOf(first).candidateId).toBe('rec-a');
    expect(historyIds(pool)).toEqual(['rec-a']);

    director.complete(2000);
    director.updateConfig({ tuning: { candidateCooldownWindow: 1, cooldownWeightFactor: 0.5 } });

    const second = director.request(makeReq('receive', { vars: { name: 'B' } }), 3000);
    expect(second.accepted).toBe(true);
    expect(scriptOf(second).candidateId).toBe('rec-b');
  });

  it('ignores malformed update patches and keeps current state', () => {
    const { director } = setup();
    director.request(makeReq('waiting'), 1000);
    director.updateConfig(null as never);
    director.updateConfig({ pool: null as never, lineBank: 'nope' as never });
    expect(director.current?.candidateId).toBe('waiting-1');
    expect(director.queuedEvent).toBeNull();

    const locked = director.request(makeReq('thinking'), 1100);
    expect(locked).toMatchObject({ accepted: false, reason: 'rejected_locked', queued: 'thinking' });
    const applied = director.complete(2000);
    expect(applied.reason).toBe('queued_applied');
    expect(scriptOf(applied).candidateId).toBe('thinking-1');
  });
});

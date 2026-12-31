import { describe, expect, it, vi } from 'vitest';
import type {
  BondState,
  LineTemplate,
  PerformanceCandidate,
  PetBusEventMap,
  PetState,
} from '@deskbuddy/types';
import {
  AssetFallback,
  PerformancePool,
  createEventBus,
  createInitialBond,
  isFiniteNumber,
} from '@deskbuddy/core';
import type { EventMapShape } from '@deskbuddy/core';
import {
  PLACEHOLDER_ASSET_KEYS,
  PROGRESS_BUBBLE_TEXT,
  PerformanceRuntime,
  createPlaceholderAssetKeys,
  parseAssetKey,
  petStateForPerformanceEvent,
} from '../src/performanceRuntime';
import type { PerformanceRuntimeOptions, PetBus } from '../src/performanceRuntime';

type RecordedEvent = { [K in keyof PetBusEventMap]: { name: K; payload: PetBusEventMap[K] } }[keyof PetBusEventMap];

function createTestBus(): PetBus {
  return createEventBus<EventMapShape<PetBusEventMap>>();
}

function recordBus(bus: PetBus): RecordedEvent[] {
  const log: RecordedEvent[] = [];
  const names: Array<keyof PetBusEventMap> = [
    'pet:state-change',
    'pet:performance',
    'pet:mood-change',
    'pet:bond-change',
    'pet:bubble',
    'pet:play-effect',
    'pet:speaking',
    'pet:clicked',
    'pet:ready',
    'pet:position-change',
    'pet:drag-start',
    'pet:drag-end',
  ];
  for (const name of names) {
    bus.on(name, (payload) => {
      log.push({ name, payload } as RecordedEvent);
    });
  }
  return log;
}

function payloadsOf<K extends keyof PetBusEventMap>(
  log: RecordedEvent[],
  name: K,
): Array<PetBusEventMap[K]> {
  const result: Array<PetBusEventMap[K]> = [];
  for (const entry of log) {
    if (entry.name === name) result.push(entry.payload as PetBusEventMap[K]);
  }
  return result;
}

function eventNames(log: RecordedEvent[]): string[] {
  return log.map((entry) => entry.name);
}

function makeRuntime(overrides: Partial<PerformanceRuntimeOptions> = {}) {
  const bus = overrides.bus === undefined ? createTestBus() : overrides.bus;
  const log = bus ? recordBus(bus) : [];
  let currentNow = 1000;
  const onBondChange = vi.fn<(bond: BondState, promoted: boolean) => void>();
  const onMoodChange = vi.fn();
  const runtime = new PerformanceRuntime({
    bus,
    now: () => currentNow,
    random: () => 0,
    onBondChange,
    onMoodChange,
    ...overrides,
  });
  return {
    runtime,
    bus,
    log,
    onBondChange,
    onMoodChange,
    setNow: (value: number) => {
      currentNow = value;
    },
  };
}

const RECEIVE_CUSTOM_TEMPLATE: LineTemplate = {
  id: 'custom_receive_line',
  eventType: 'receive',
  mood: 'neutral',
  minLevel: 'stranger',
  text: '自定义台词：{name}',
};

const LOCKED_RECEIVE_CANDIDATE: PerformanceCandidate = {
  id: 'receive_lock',
  event: 'receive',
  action: 'wave',
  emotion: 'happy',
  effects: ['sparkle'],
  lineTemplateId: 't_receive',
  durationMs: 4000,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'receive-lock',
  interruptible: false,
};

describe('createPlaceholderAssetKeys / parseAssetKey', () => {
  it('默认占位键覆盖动作、表情、特效与全部心情，并可被 AssetFallback 解析', () => {
    const keys = PLACEHOLDER_ASSET_KEYS;
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of [
      'action:idle',
      'action:neutral:nod',
      'action:happy:wave',
      'action:excited:dance',
      'action:shy:heart',
      'action:calm:sleep',
      'action:excited:jump',
      'action:happy:spin',
      'action:calm:stretch',
      'action:happy:bow',
      'emotion:idle',
      'emotion:neutral',
      'emotion:neutral:happy',
      'effect:happy:sparkle',
      'effect:neutral:hearts',
      'effect:neutral:exclaim',
    ]) {
      expect(keys).toContain(key);
    }

    const fallback = AssetFallback.forKeys(keys);
    expect(fallback.resolveAction('wave', 'happy')).toBe('action:happy:wave');
    expect(fallback.resolveAction('wave', 'neutral')).toBe('action:neutral:wave');
    expect(fallback.resolveAction('nod', 'sad')).toBe('action:sad:nod');
    expect(fallback.resolveEmotion('happy', 'sad')).toBe('emotion:sad:happy');
    expect(fallback.resolveEffect('sparkle', 'happy')).toBe('effect:happy:sparkle');
    expect(fallback.resolveEffect('hearts', 'happy')).toBe('effect:happy:hearts');
    expect(fallback.resolveEffect('exclaim', 'neutral')).toBe('effect:neutral:exclaim');
    // 回退链末端：未知名字回落到基础 idle / neutral 资源
    expect(fallback.resolveAction('not-an-action', 'neutral')).toBe('action:idle');
    expect(fallback.resolveEmotion('not-an-emotion', 'neutral')).toBe('emotion:idle');
    expect(fallback.resolveEffect('not-an-effect', 'neutral')).toBe('effect:idle');
  });

  it('自定义参数只生成指定名字，并补全 idle 基础键、去重、支持 extra', () => {
    const keys = createPlaceholderAssetKeys({
      moods: ['happy'],
      actions: ['nod'],
      emotions: ['happy'],
      effects: ['sparkle'],
      extra: [' custom:key ', 'action:happy:nod', '', 'custom:key'],
    });
    expect(keys).toContain('action:nod');
    expect(keys).toContain('action:neutral:nod');
    expect(keys).toContain('action:happy:nod');
    expect(keys).toContain('action:idle');
    expect(keys).toContain('action:neutral:idle');
    expect(keys).toContain('emotion:idle');
    expect(keys).toContain('emotion:neutral:idle');
    expect(keys).toContain('emotion:neutral:happy');
    expect(keys).toContain('emotion:happy:happy');
    expect(keys).toContain('effect:neutral:sparkle');
    expect(keys).toContain('effect:happy:sparkle');
    expect(keys).toContain('effect:idle');
    expect(keys).toContain('custom:key');
    expect(keys).not.toContain('action:calm:nod');
    expect(keys).not.toContain('action:wave');
    expect(keys.filter((key) => key === 'action:happy:nod')).toHaveLength(1);
    expect(keys.filter((key) => key === 'custom:key')).toHaveLength(1);
    expect(new Set(keys).size).toBe(keys.length);

    // 空选项生成空集合 + 基础 idle 键
    const minimal = createPlaceholderAssetKeys({ actions: [], emotions: [], effects: [], moods: [] });
    expect(minimal).toEqual(
      expect.arrayContaining(['action:idle', 'action:neutral:idle', 'emotion:idle', 'emotion:neutral:idle', 'effect:idle']),
    );
    expect(minimal).not.toContain('action:wave');
  });

  it('parseAssetKey 解析 kind[:mood]:name 并拒绝非法键', () => {
    expect(parseAssetKey('action:happy:wave')).toEqual({ kind: 'action', mood: 'happy', name: 'wave' });
    expect(parseAssetKey('emotion:neutral:happy')).toEqual({
      kind: 'emotion',
      mood: 'neutral',
      name: 'happy',
    });
    expect(parseAssetKey('effect:sad:hearts')).toEqual({ kind: 'effect', mood: 'sad', name: 'hearts' });
    expect(parseAssetKey('action:idle')).toEqual({ kind: 'action', name: 'idle' });
    expect(parseAssetKey(' emotion:neutral:shy ')).toEqual({
      kind: 'emotion',
      mood: 'neutral',
      name: 'shy',
    });
    // 空 mood 段视为未指定心情
    expect(parseAssetKey('action::wave')).toEqual({ kind: 'action', name: 'wave' });
    // 名称里含冒号时保留剩余部分
    expect(parseAssetKey('effect:happy:sparkle:alt')).toEqual({
      kind: 'effect',
      mood: 'happy',
      name: 'sparkle:alt',
    });
    expect(parseAssetKey('action:')).toBeNull();
    expect(parseAssetKey('action:happy:')).toBeNull();
    expect(parseAssetKey(':wave')).toBeNull();
    expect(parseAssetKey('::wave')).toBeNull();
    expect(parseAssetKey('')).toBeNull();
    expect(parseAssetKey('   ')).toBeNull();
    expect(parseAssetKey('nod')).toBeNull();
    expect(parseAssetKey(123 as unknown as string)).toBeNull();
    expect(parseAssetKey(null as unknown as string)).toBeNull();
  });

  it('petStateForPerformanceEvent 覆盖全部演出事件的反向映射', () => {
    const mapping: Record<string, PetState> = {
      receive: 'listening',
      thinking: 'thinking',
      search: 'searching',
      success: 'success',
      error: 'error',
      waiting: 'waiting_confirm',
      idle: 'idle',
      speaking: 'speaking',
    };
    for (const [event, state] of Object.entries(mapping)) {
      expect(petStateForPerformanceEvent(event as Parameters<typeof petStateForPerformanceEvent>[0])).toBe(
        state,
      );
    }
  });
});

describe('PerformanceRuntime 默认行为', () => {
  it('默认心情/关系/调优与只读副本符合 core 默认值', () => {
    const { runtime } = makeRuntime();
    expect(runtime.mood).toMatchObject({ label: 'neutral', intensity: 0.3, baseline: 'neutral' });
    expect(runtime.bond).toMatchObject({ score: 0, level: 'stranger', interactions: 0 });
    expect(runtime.failureCount).toBe(0);
    expect(runtime.isBusy).toBe(false);
    expect(runtime.currentScript).toBeNull();
    expect(runtime.tuning.maxSegmentDurationMs).toBe(6000);
    expect(runtime.tuning.idleLowFrequencyAfterMs).toBe(30000);
    expect(runtime.tuning.failureEscalation).toEqual(['confused', 'sad', 'annoyed']);
    expect(runtime.tuning.defaultBeats.success).toEqual({
      lineDelayMs: 0,
      actionStartMs: 160,
      effectStartMs: 0,
      holdMs: 1500,
    });

    // getter 返回副本，外部修改不影响内部
    const copy = runtime.tuning;
    copy.maxSegmentDurationMs = 1;
    copy.failureEscalation[0] = 'sad';
    expect(runtime.tuning.maxSegmentDurationMs).toBe(6000);
    expect(runtime.tuning.failureEscalation[0]).toBe('confused');
  });

  it('applyPhase(listening)：更新心情、按顺序广播状态/演出/心情事件并选择默认候选', () => {
    const { runtime, log, onMoodChange, onBondChange } = makeRuntime();
    const result = runtime.applyPhase(
      { state: 'listening', vars: { name: '小王' } },
      { now: 1000, source: 'user', speak: false },
    );

    expect(result.event).toBe('receive');
    expect(result.phase.state).toBe('listening');
    expect(result.decision.accepted).toBe(true);
    expect(result.decision.reason).toBe('accepted');
    expect(result.queued).toBeUndefined();
    expect(result.bondUpdate).toBeUndefined();

    // listening → chat：neutral 0.3 + 0.15 * 0.5 = 0.375
    expect(result.mood).toMatchObject({ label: 'neutral', intensity: 0.375 });
    expect(result.moodChanged).toBe(true);
    expect(onMoodChange).toHaveBeenCalledTimes(1);
    expect(onMoodChange.mock.calls[0]?.[0]).toMatchObject({ label: 'neutral', intensity: 0.375 });
    expect(onMoodChange.mock.calls[0]?.[1]).toMatchObject({ label: 'neutral', intensity: 0.3 });

    // 默认候选池：receive_nod（随机源固定为 0 时取第一个加权候选）
    const script = result.script;
    expect(script).toBeDefined();
    expect(script?.event).toBe('receive');
    expect(script?.candidate.id).toBe('receive_nod');
    expect(script?.action).toBe('nod');
    expect(script?.emotion).toBe('neutral');
    expect(script?.actionKey).toBe('action:neutral:nod');
    expect(script?.emotionKey).toBe('emotion:neutral:neutral');
    expect(script?.effectKeys).toEqual(['effect:neutral:dots']);
    expect(script?.lineText).toBe('收到，我来看看。');
    expect(script?.fallback).toBe(false);
    expect(script?.interruptible).toBe(true);
    expect(runtime.currentScript).toBe(script ?? null);
    expect(runtime.isBusy).toBe(true);
    expect(runtime.bond.score).toBe(0);
    expect(onBondChange).not.toHaveBeenCalled();

    // 事件顺序：心情变化 → 状态变化 → 演出
    expect(eventNames(log)).toEqual(['pet:mood-change', 'pet:state-change', 'pet:performance']);

    const moodPayload = payloadsOf(log, 'pet:mood-change')[0];
    expect(moodPayload?.mood).toMatchObject({ label: 'neutral', intensity: 0.375 });
    expect(moodPayload?.previous).toMatchObject({ label: 'neutral', intensity: 0.3 });

    const statePayload = payloadsOf(log, 'pet:state-change')[0];
    expect(statePayload).toEqual({
      state: 'listening',
      emotion: 'neutral',
      action: 'nod',
      intensity: 0.375,
      source: 'user',
    });
    const perfPayload = payloadsOf(log, 'pet:performance')[0];
    expect(perfPayload?.script).toBe(script);
    expect(perfPayload?.source).toBe('user');
    expect(perfPayload?.speak).toBe(false);
  });

  it('idle 初始阶段不改变心情、不触发 bond，成功演出累计 +2 并可晋升', () => {
    const { runtime, log, onMoodChange } = makeRuntime();
    const idleResult = runtime.applyPhase({ state: 'idle' }, { now: 1000 });
    expect(idleResult.event).toBe('idle');
    expect(idleResult.moodChanged).toBe(false);
    expect(idleResult.mood).toMatchObject({ label: 'neutral', intensity: 0.3 });
    expect(idleResult.script?.event).toBe('idle');
    expect(idleResult.bond.score).toBe(0);
    expect(idleResult.bondUpdate).toBeUndefined();
    expect(onMoodChange).not.toHaveBeenCalled();
    expect(payloadsOf(log, 'pet:mood-change')).toHaveLength(0);
    // idle 演出同样广播 state-change 与 performance（状态保持 idle）
    expect(payloadsOf(log, 'pet:state-change')[0]).toMatchObject({ state: 'idle', source: 'agent' });
    expect(payloadsOf(log, 'pet:performance')[0]?.script?.event).toBe('idle');

    // 初始关系 24 分：success 后 +2 = 26 → familiar（首次晋升不受冷却限制）
    const initialBond: BondState = {
      ...createInitialBond(1000),
      score: 24,
      level: 'stranger',
      interactions: 5,
      lastActiveAt: 1000,
    };
    const successRuntime = makeRuntime({ bond: initialBond });
    const result = successRuntime.runtime.applyPhase({ state: 'success' }, { now: 5000 });
    expect(result.event).toBe('success');
    expect(result.script?.event).toBe('success');
    expect(result.script?.candidate.id).toBe('success_smile');
    expect(result.script?.action).toBe('nod');
    expect(result.script?.emotion).toBe('happy');
    expect(result.script?.effectKeys).toEqual(['effect:neutral:sparkle']);
    expect(result.script?.lineText).toBe('完成啦！');
    expect(result.moodChanged).toBe(false);

    expect(result.bondUpdate).toBeDefined();
    expect(result.bondUpdate).toMatchObject({
      gained: 2,
      promoted: true,
      previousLevel: 'stranger',
    });
    expect(result.bondUpdate?.state).toMatchObject({
      score: 26,
      level: 'familiar',
      interactions: 6,
      lastActiveAt: 5000,
    });
    expect(result.bond).toMatchObject({ score: 26, level: 'familiar', interactions: 6 });
    expect(successRuntime.onBondChange).toHaveBeenCalledTimes(1);
    expect(successRuntime.onBondChange.mock.calls[0]?.[0]).toMatchObject({ score: 26, level: 'familiar' });
    expect(successRuntime.onBondChange.mock.calls[0]?.[1]).toBe(true);

    // 顺序：state-change → performance → bond-change（无 mood-change，因为未切标签/强度）
    expect(eventNames(successRuntime.log)).toEqual([
      'pet:state-change',
      'pet:performance',
      'pet:bond-change',
    ]);
    const bondPayload = payloadsOf(successRuntime.log, 'pet:bond-change')[0];
    expect(bondPayload?.bond).toMatchObject({ score: 26, level: 'familiar' });
    expect(bondPayload?.previousLevel).toBe('stranger');
    expect(bondPayload?.promoted).toBe(true);
  });

  it('error/waiting/idle 演出不增加关系分；success 结束连续失败计数', () => {
    const { runtime } = makeRuntime();
    runtime.applyPhase({ state: 'error' }, { now: 1000 });
    expect(runtime.failureCount).toBe(1);
    expect(runtime.bond).toMatchObject({ score: 0, interactions: 0 });

    runtime.applyPhase({ state: 'waiting_confirm' }, { now: 2000 });
    expect(runtime.failureCount).toBe(1);
    expect(runtime.bond).toMatchObject({ score: 0, interactions: 0 });

    runtime.applyPhase({ state: 'error' }, { now: 3000 });
    expect(runtime.failureCount).toBe(2);
    // 错误演出进行中，idle 阶段优先级更低会被导演拒绝，不影响失败计数
    const idle = runtime.applyPhase({ state: 'idle' }, { now: 3500 });
    expect(idle.decision.accepted).toBe(false);
    expect(idle.decision.reason).toBe('rejected_lower_priority');
    expect(idle.script).toBeUndefined();
    expect(runtime.failureCount).toBe(2);
    expect(runtime.bond).toMatchObject({ score: 0, interactions: 0 });

    // complete 回落 idle 不清空失败计数，直到下一次 success 阶段才重置
    const completed = runtime.complete(3600);
    expect(completed.script?.event).toBe('idle');
    expect(runtime.failureCount).toBe(2);

    const success = runtime.applyPhase({ state: 'success' }, { now: 4000 });
    expect(runtime.failureCount).toBe(0);
    expect(success.bondUpdate?.gained).toBe(2);
    expect(success.bond).toMatchObject({ score: 2, interactions: 1 });
  });
});

describe('PerformanceRuntime 失败升级', () => {
  it('连续错误默认需累积到第 5 次才切到 annoyed，计数持续累加', () => {
    const { runtime } = makeRuntime();
    let lastResult = runtime.applyPhase({ state: 'error' }, { now: 1000 });
    expect(lastResult.mood.label).toBe('neutral');
    expect(lastResult.script?.event).toBe('error');
    expect(runtime.failureCount).toBe(1);
    for (let i = 2; i <= 5; i += 1) {
      lastResult = runtime.applyPhase({ state: 'error' }, { now: 1000 + i * 1000 });
      expect(runtime.failureCount).toBe(i);
      expect(lastResult.script?.event).toBe('error');
      expect(lastResult.script?.candidate.id).toBe('error_generic');
      expect(lastResult.script?.lineText).toBe('出了点问题，请稍后再试。');
      expect(lastResult.bondUpdate).toBeUndefined();
    }
    expect(lastResult.mood.label).toBe('annoyed');
    expect(lastResult.mood.intensity).toBeCloseTo(0.45, 10);
    expect(lastResult.moodChanged).toBe(true);
    expect(runtime.isBusy).toBe(true);
  });

  it('failureCount 覆盖档位：1→confused，2→sad，3→annoyed，且不污染内部计数', () => {
    const tuning = { mood: { step: 0.5, inertia: 0 } };
    const cases: Array<{ failureCount: number; mood: 'confused' | 'sad' | 'annoyed' }> = [
      { failureCount: 1, mood: 'confused' },
      { failureCount: 2, mood: 'sad' },
      { failureCount: 3, mood: 'annoyed' },
    ];
    for (const item of cases) {
      const { runtime, log } = makeRuntime({ tuning });
      const result = runtime.applyPhase(
        { state: 'error' },
        { now: 1000, failureCount: item.failureCount },
      );
      expect(result.mood.label).toBe(item.mood);
      expect(result.mood.intensity).toBe(0.5);
      expect(result.moodChanged).toBe(true);
      expect(runtime.failureCount).toBe(1);
      expect(result.script).toBeDefined();
      expect(result.script?.event).toBe('error');
      expect(result.script?.candidate.id).toBe('error_generic');
      expect(result.script?.lineText).toBe('出了点问题，请稍后再试。');
      expect(result.bond.score).toBe(0);
      expect(result.bondUpdate).toBeUndefined();
      const statePayload = payloadsOf(log, 'pet:state-change')[0];
      expect(statePayload).toMatchObject({ state: 'error', intensity: 0.5, source: 'agent' });
      expect(payloadsOf(log, 'pet:performance')[0]?.script?.event).toBe('error');
    }
  });

  it('错误阶段 force 抢占当前演出并清空旧队列', () => {
    const { runtime, log } = makeRuntime();
    runtime.applyPhase({ state: 'thinking' }, { now: 0 });
    const waiting = runtime.applyPhase({ state: 'waiting_confirm' }, { now: 100 });
    expect(waiting.script?.event).toBe('waiting');
    const queued = runtime.applyPhase({ state: 'listening' }, { now: 200 });
    expect(queued.queued).toBe('receive');
    const error = runtime.applyPhase({ state: 'error' }, { now: 300 });
    expect(error.decision.accepted).toBe(true);
    expect(error.script?.event).toBe('error');
    expect(error.queued).toBeUndefined();
    expect(runtime.director.queuedEvent).toBeNull();
    // 错误强制抢占后 complete 直接回落 idle，不会补播被清掉的 receive
    const completed = runtime.complete(400);
    expect(completed.script?.event).toBe('idle');
    expect(payloadsOf(log, 'pet:performance').map((payload) => payload.script.event)).toEqual([
      'thinking',
      'waiting',
      'error',
      'idle',
    ]);
  });
});

describe('PerformanceRuntime 等待确认、排队与 complete', () => {
  it('waiting 不可打断：后续请求排队，complete 先应用排队再回落 idle，且排队 success 不加关系分', () => {
    const { runtime, log } = makeRuntime();
    const waiting = runtime.applyPhase({ state: 'waiting_confirm' }, { now: 1000 });
    expect(waiting.event).toBe('waiting');
    expect(waiting.script?.event).toBe('waiting');
    expect(waiting.script?.candidate.id).toBe('waiting_wait');
    expect(waiting.script?.action).toBe('wait_confirm');
    expect(waiting.script?.emotion).toBe('neutral');
    expect(waiting.script?.effectKeys).toEqual(['effect:neutral:question']);
    expect(waiting.script?.interruptible).toBe(false);
    expect(waiting.script?.lineText).toBe('需要你确认一下哦。');
    expect(waiting.mood).toMatchObject({ label: 'neutral', intensity: 0.36 });
    expect(payloadsOf(log, 'pet:state-change')[0]).toMatchObject({
      state: 'waiting_confirm',
      action: 'wait_confirm',
      emotion: 'neutral',
      intensity: 0.36,
    });
    expect(runtime.isBusy).toBe(true);

    // waiting 锁定期间到达 success（非 force）：入队等待，不广播演出，不加关系分
    const queued = runtime.applyPhase({ state: 'success' }, { now: 1500 });
    expect(queued.decision.accepted).toBe(false);
    expect(queued.decision.reason).toBe('rejected_locked');
    expect(queued.decision.queued).toBe('success');
    expect(queued.queued).toBe('success');
    expect(queued.script).toBeUndefined();
    expect(queued.bondUpdate).toBeUndefined();
    expect(queued.bond).toMatchObject({ score: 0, interactions: 0 });
    expect(runtime.failureCount).toBe(0);
    expect(payloadsOf(log, 'pet:performance')).toHaveLength(1);
    expect(payloadsOf(log, 'pet:state-change')).toHaveLength(1);

    // complete 应用排队请求：success 脚本 → 只广播演出/状态，不增加关系分
    const applied = runtime.complete(2000);
    expect(applied.decision.accepted).toBe(true);
    expect(applied.decision.reason).toBe('queued_applied');
    expect(applied.script?.event).toBe('success');
    expect(applied.script?.candidate.id).toBe('success_smile');
    expect(applied.event).toBe('success');
    expect(applied.state).toBe('success');
    expect(applied.bond).toMatchObject({ score: 0, interactions: 0 });
    expect(runtime.isBusy).toBe(true);

    const afterApply = payloadsOf(log, 'pet:performance');
    const afterState = payloadsOf(log, 'pet:state-change');
    expect(afterApply).toHaveLength(2);
    expect(afterApply[1]?.source).toBe('system');
    expect(afterApply[1]?.speak).toBe(true);
    expect(afterState).toHaveLength(2);
    expect(afterState[1]).toMatchObject({
      state: 'success',
      emotion: 'happy',
      action: 'nod',
      source: 'system',
    });
    // complete 的事件顺序：先 performance 后 state-change
    expect(eventNames(log).slice(-2)).toEqual(['pet:performance', 'pet:state-change']);

    // 无排队时 complete 回落 idle 脚本并广播
    const idle = runtime.complete(3000);
    expect(idle.decision.reason).toBe('idle');
    expect(idle.script?.event).toBe('idle');
    expect(idle.event).toBe('idle');
    expect(idle.state).toBe('idle');
    expect(runtime.isBusy).toBe(false);
    expect(runtime.currentScript?.event).toBe('idle');
    expect(payloadsOf(log, 'pet:performance')).toHaveLength(3);
    expect(payloadsOf(log, 'pet:state-change').at(-1)).toMatchObject({ state: 'idle', source: 'system' });
    expect(runtime.bond).toMatchObject({ score: 0, interactions: 0 });
  });

  it('空闲状态下直接 complete 生成 idle 脚本；未开始时 tick 为 idle', () => {
    const { runtime, log } = makeRuntime();
    const tick = runtime.tick(500);
    expect(tick.progressDue).toBe(false);
    expect(tick.emitted).toBe(false);
    expect(tick.script).toBeUndefined();
    expect(tick.decision).toMatchObject({ accepted: false, reason: 'idle', progressDue: false });
    expect(log).toHaveLength(0);

    const completed = runtime.complete(1000);
    expect(completed.decision.reason).toBe('idle');
    expect(completed.script?.event).toBe('idle');
    expect(completed.event).toBe('idle');
    expect(completed.state).toBe('idle');
    expect(runtime.isBusy).toBe(false);
    expect(eventNames(log)).toEqual(['pet:performance', 'pet:state-change']);
    expect(payloadsOf(log, 'pet:performance')[0]?.source).toBe('system');
  });

  it('自定义不可打断候选：锁定期间入队，complete 应用排队事件（缺失候选走回退）', () => {
    const pool = new PerformancePool([LOCKED_RECEIVE_CANDIDATE]);
    const templates: LineTemplate[] = [
      { id: 't_receive', eventType: 'receive', mood: 'neutral', minLevel: 'stranger', text: '收到 {name}' },
    ];
    const { runtime, log } = makeRuntime({ pool, templates });
    const first = runtime.applyPhase(
      { state: 'listening', vars: { name: 'Sylvie' } },
      { now: 0 },
    );
    expect(first.script?.candidate.id).toBe('receive_lock');
    expect(first.script?.action).toBe('wave');
    expect(first.script?.emotion).toBe('happy');
    expect(first.script?.interruptible).toBe(false);
    expect(first.script?.lineText).toBe('收到 Sylvie');
    expect(first.script?.effectKeys).toEqual(['effect:neutral:sparkle']);

    const queued = runtime.applyPhase({ state: 'thinking' }, { now: 100 });
    expect(queued.decision.accepted).toBe(false);
    expect(queued.decision.reason).toBe('rejected_locked');
    expect(queued.queued).toBe('thinking');
    expect(queued.script).toBeUndefined();

    const applied = runtime.complete(200);
    expect(applied.decision.reason).toBe('queued_applied');
    expect(applied.script?.event).toBe('thinking');
    // 自定义池没有 thinking 候选：走回退脚本
    expect(applied.script?.fallback).toBe(true);
    expect(applied.script?.actionKey).toBe('idle');
    expect(applied.script?.emotionKey).toBe('neutral');
    expect(applied.event).toBe('thinking');
    expect(applied.state).toBe('thinking');
    expect(applied.bond).toMatchObject({ score: 0, interactions: 0 });
    expect(payloadsOf(log, 'pet:performance').at(-1)?.script).toBe(applied.script);
    expect(payloadsOf(log, 'pet:state-change').at(-1)).toMatchObject({
      state: 'thinking',
      emotion: 'neutral',
      action: 'idle',
      source: 'system',
    });
  });
});

describe('PerformanceRuntime 资产回退', () => {
  it('placeholderAssets=false 且无资源时候选全部不可用，回退到 idle/neutral 且不抛错', () => {
    const { runtime, log } = makeRuntime({ placeholderAssets: false });
    const result = runtime.applyPhase({ state: 'listening', vars: { name: '小王' } }, { now: 1000 });
    expect(result.decision.accepted).toBe(true);
    expect(result.script).toBeDefined();
    expect(result.script?.event).toBe('receive');
    expect(result.script?.fallback).toBe(true);
    expect(result.script?.candidate.id).toBe('fallback-receive');
    expect(result.script?.action).toBe('idle');
    expect(result.script?.emotion).toBe('neutral');
    expect(result.script?.actionKey).toBe('idle');
    expect(result.script?.emotionKey).toBe('neutral');
    expect(result.script?.effectKeys).toEqual([]);
    expect(result.script?.lineText).toBe('嗯…我在这里陪着你。');
    // 心情照常更新、演出事件照常广播
    expect(result.mood).toMatchObject({ label: 'neutral', intensity: 0.375 });
    expect(payloadsOf(log, 'pet:state-change')[0]).toMatchObject({ state: 'listening', emotion: 'neutral' });
    expect(payloadsOf(log, 'pet:performance')[0]?.script).toBe(result.script);
  });

  it('availableActions 决定动态动作候选是否可播，updateConfig 切换后立即生效', () => {
    const lookCandidate: PerformanceCandidate = {
      id: 'look-1',
      event: 'receive',
      action: 'look_around',
      emotion: 'happy',
      effects: [],
      durationMs: 1000,
      weight: 1,
      minLevel: 'stranger',
      cooldownKey: 'look',
      interruptible: true,
    };
    const { runtime, log } = makeRuntime({
      pool: new PerformancePool([lookCandidate]),
      availableActions: ['look_around'],
    });
    const result = runtime.applyPhase({ state: 'listening' }, { now: 1000 });
    expect(result.script?.fallback).toBe(false);
    expect(result.script?.candidate.id).toBe('look-1');
    expect(result.script?.action).toBe('look_around');
    expect(result.script?.actionKey).toBe('action:neutral:look_around');
    expect(payloadsOf(log, 'pet:performance')[0]?.script.candidate.action).toBe('look_around');

    runtime.complete(1100);
    runtime.updateConfig({ availableActions: ['wave'] });
    const afterSwitch = runtime.applyPhase({ state: 'listening' }, { now: 2000 });
    // look_around 不在新动作集合中 → 跳过候选并回退
    expect(afterSwitch.script?.fallback).toBe(true);
    expect(afterSwitch.script?.candidate.id).toBe('fallback-receive');
  });

  it('显式 availableAssets 不会被 availableActions 变更覆盖', () => {
    const lookCandidate: PerformanceCandidate = {
      id: 'look-1',
      event: 'receive',
      action: 'look_around',
      emotion: 'happy',
      effects: [],
      durationMs: 1000,
      weight: 1,
      minLevel: 'stranger',
      cooldownKey: 'look-explicit',
      interruptible: true,
    };
    const { runtime } = makeRuntime({
      pool: new PerformancePool([lookCandidate]),
      availableAssets: ['action:neutral:look_around', 'emotion:neutral:happy'],
      availableActions: ['look_around'],
    });
    runtime.updateConfig({ availableActions: ['wave'] });
    const result = runtime.applyPhase({ state: 'listening' }, { now: 1000 });
    // 显式资源仍存在，但候选动作不在可用动作集合中 → 仍回退
    expect(result.script?.fallback).toBe(true);
    runtime.updateConfig({ availableActions: ['look_around'] });
    runtime.complete(1100);
    const restored = runtime.applyPhase({ state: 'listening' }, { now: 2000 });
    expect(restored.script?.fallback).toBe(false);
    expect(restored.script?.actionKey).toBe('action:neutral:look_around');
  });

  it('有限 availableAssets 无法解析动作/表情时跳过候选并回退', () => {
    const { runtime } = makeRuntime({ availableAssets: ['action:wave', 'emotion:happy'] });
    const result = runtime.applyPhase({ state: 'listening' }, { now: 1000 });
    expect(result.script?.fallback).toBe(true);
    expect(result.script?.candidate.id).toBe('fallback-receive');
    expect(result.script?.actionKey).toBe('idle');
    expect(result.script?.emotionKey).toBe('neutral');
    expect(result.script?.lineText).toBe('嗯…我在这里陪着你。');

    // 空集合同样回退
    const empty = makeRuntime({ availableAssets: [] });
    const emptyResult = empty.runtime.applyPhase({ state: 'listening' }, { now: 1000 });
    expect(emptyResult.script?.fallback).toBe(true);
    expect(emptyResult.script?.actionKey).toBe('idle');
  });

  it('仅提供基础 idle 资源时，回退链末端解析为 idle 动作/表情（候选仍可用）', () => {
    const { runtime } = makeRuntime({ availableAssets: ['action:idle', 'emotion:idle'] });
    const result = runtime.applyPhase({ state: 'listening' }, { now: 1000 });
    expect(result.script?.fallback).toBe(false);
    expect(result.script?.candidate.id).toBe('receive_nod');
    expect(result.script?.actionKey).toBe('action:idle');
    expect(result.script?.emotionKey).toBe('emotion:idle');
    expect(result.script?.effectKeys).toEqual([]);
  });
});

describe('PerformanceRuntime 长任务进度与超时', () => {
  it('thinking 默认长任务：到间隔广播进度气泡，超时回落 idle', () => {
    const { runtime, log } = makeRuntime({
      tuning: { progressIntervalMs: 1000, maxSegmentDurationMs: 5000 },
    });
    const started = runtime.applyPhase({ state: 'thinking' }, { now: 0 });
    expect(started.script?.event).toBe('thinking');
    expect(started.decision.accepted).toBe(true);
    expect(runtime.isBusy).toBe(true);

    const early = runtime.tick(500);
    expect(early.progressDue).toBe(false);
    expect(early.emitted).toBe(false);
    expect(early.script).toBeUndefined();
    expect(payloadsOf(log, 'pet:bubble')).toHaveLength(0);

    const progress = runtime.tick(1000);
    expect(progress.progressDue).toBe(true);
    expect(progress.emitted).toBe(false);
    expect(progress.script).toBeUndefined();
    expect(progress.decision).toMatchObject({ accepted: false, reason: 'progress', progressDue: true });
    const bubbles = payloadsOf(log, 'pet:bubble');
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]?.text).toBe(PROGRESS_BUBBLE_TEXT);
    expect(PROGRESS_BUBBLE_TEXT).toBe('还在处理中，稍等我一下下～');
    expect(bubbles[0]?.kind).toBe('process');
    expect(bubbles[0]?.at).toBe(1000);
    expect(bubbles[0]?.durationMs).toBe(4000);
    expect(bubbles[0]?.id).toMatch(/^bubble-/);

    // 下一次间隔未到不重复提示
    expect(runtime.tick(1500).progressDue).toBe(false);
    const secondProgress = runtime.tick(2000);
    expect(secondProgress.progressDue).toBe(true);
    expect(payloadsOf(log, 'pet:bubble')).toHaveLength(2);

    // 达到 maxSegmentDurationMs 自动结束并回落 idle
    const timedOut = runtime.tick(5000);
    expect(timedOut.progressDue).toBe(false);
    expect(timedOut.emitted).toBe(true);
    expect(timedOut.decision.reason).toBe('timeout');
    expect(timedOut.script?.event).toBe('idle');
    expect(timedOut.event).toBe('idle');
    expect(timedOut.state).toBe('idle');
    expect(runtime.isBusy).toBe(false);
    expect(eventNames(log).slice(-2)).toEqual(['pet:performance', 'pet:state-change']);
    expect(payloadsOf(log, 'pet:state-change').at(-1)).toMatchObject({
      state: 'idle',
      intensity: 0.375,
      source: 'system',
    });
  });

  it('非长任务不广播进度；setLongRunning 可动态开启/关闭；options.longRunning 覆盖默认', () => {
    const { runtime, log } = makeRuntime({
      tuning: { progressIntervalMs: 1000, maxSegmentDurationMs: 6000 },
    });
    // listening 默认非长任务
    runtime.applyPhase({ state: 'listening' }, { now: 0 });
    expect(runtime.tick(1000).progressDue).toBe(false);
    expect(payloadsOf(log, 'pet:bubble')).toHaveLength(0);

    // 动态开启长任务：lastProgressAt 重置为 1500
    runtime.setLongRunning(true, 1500);
    expect(runtime.tick(2400).progressDue).toBe(false);
    const due = runtime.tick(2500);
    expect(due.progressDue).toBe(true);
    expect(payloadsOf(log, 'pet:bubble')).toHaveLength(1);
    expect(payloadsOf(log, 'pet:bubble')[0]?.at).toBe(2500);

    // 动态关闭后不再提示
    runtime.setLongRunning(false, 2600);
    expect(runtime.tick(5000).progressDue).toBe(false);
    expect(payloadsOf(log, 'pet:bubble')).toHaveLength(1);

    // options.longRunning=false 显式覆盖 thinking 的默认长任务
    const nonLong = makeRuntime({
      tuning: { progressIntervalMs: 1000, maxSegmentDurationMs: 6000 },
    });
    nonLong.runtime.applyPhase({ state: 'thinking' }, { now: 0, longRunning: false });
    expect(nonLong.runtime.tick(1000).progressDue).toBe(false);
    expect(payloadsOf(nonLong.log, 'pet:bubble')).toHaveLength(0);
    nonLong.runtime.setLongRunning(true, 1200);
    expect(nonLong.runtime.tick(2200).progressDue).toBe(true);
    // 超时优先于进度：到 maxSegmentDurationMs 直接回落 idle
    const timeout = nonLong.runtime.tick(6000);
    expect(timeout.progressDue).toBe(false);
    expect(timeout.emitted).toBe(true);
    expect(timeout.script?.event).toBe('idle');
  });
});

describe('PerformanceRuntime 配置更新与重置', () => {
  it('updateConfig 更新模板、重建池并保留历史、更新调优并同步模型', () => {
    const { runtime } = makeRuntime();
    const first = runtime.applyPhase({ state: 'listening' }, { now: 1000 });
    expect(first.script?.candidate.id).toBe('receive_nod');
    expect(first.script?.lineText).toBe('收到，我来看看。');
    expect(runtime.pool.history).toHaveLength(1);
    runtime.complete(2000);
    expect(runtime.pool.history).toHaveLength(1);

    // 1) 只更新模板：LineBank 重建，池与历史保持
    const poolBeforeTemplates = runtime.pool;
    runtime.updateConfig({ templates: [RECEIVE_CUSTOM_TEMPLATE] });
    expect(runtime.lineBank.size).toBe(1);
    expect(runtime.pool).toBe(poolBeforeTemplates);
    expect(runtime.pool.history).toHaveLength(1);

    const second = runtime.applyPhase(
      { state: 'listening', vars: { name: '小王' } },
      { now: 3000 },
    );
    expect(second.script?.candidate.id).toBe('receive_nod');
    expect(second.script?.lineTemplateId).toBe('custom_receive_line');
    expect(second.script?.lineText).toBe('自定义台词：小王');
    expect(runtime.pool.history).toHaveLength(2);

    // 2) 替换候选池与模板：重建池（继承旧历史）、LineBank 重建、导演替换
    const customCandidate: PerformanceCandidate = {
      id: 'custom_receive_wave',
      event: 'receive',
      action: 'wave',
      emotion: 'happy',
      effects: ['sparkle'],
      lineTemplateId: 'custom_wave_line',
      durationMs: 800,
      weight: 1,
      minLevel: 'stranger',
      cooldownKey: 'custom-wave',
      interruptible: true,
    };
    const incomingPool = new PerformancePool([customCandidate], { random: () => 0, now: () => 3000 });
    runtime.updateConfig({
      pool: incomingPool,
      templates: [
        {
          id: 'custom_wave_line',
          eventType: 'receive',
          mood: 'neutral',
          minLevel: 'stranger',
          text: '嗨 {name}',
        },
      ],
    });
    expect(runtime.pool).not.toBe(incomingPool);
    expect(runtime.pool.getCandidates().map((candidate) => candidate.id)).toEqual(['custom_receive_wave']);
    expect(runtime.pool.history).toHaveLength(2);
    expect(runtime.pool.history.map((record) => record.candidateId)).toEqual(['receive_nod', 'receive_nod']);

    const third = runtime.applyPhase(
      { state: 'listening', vars: { name: '小李' } },
      { now: 4000 },
    );
    expect(third.script?.candidate.id).toBe('custom_receive_wave');
    expect(third.script?.action).toBe('wave');
    expect(third.script?.emotion).toBe('happy');
    expect(third.script?.effectKeys).toEqual(['effect:neutral:sparkle']);
    expect(third.script?.lineText).toBe('嗨 小李');
    expect(runtime.pool.history.map((record) => record.candidateId)).toEqual([
      'receive_nod',
      'receive_nod',
      'custom_receive_wave',
    ]);
    expect(runtime.director.current).toBe(third.script ?? null);

    // 3) 更新 tuning：合并、重建池（保留历史）、同步 Mood/Bond 参数、更新失败档位
    const poolBeforeTuning = runtime.pool;
    runtime.updateConfig({
      tuning: {
        candidateCooldownWindow: 0,
        cooldownWeightFactor: 0.5,
        maxSegmentDurationMs: 3000,
        progressIntervalMs: 1500,
        fallbackLine: '自定义兜底',
        failureEscalation: ['sad', 'annoyed', 'confused'],
        mood: { step: 0.5, inertia: 0 },
      },
    });
    expect(runtime.tuning).toMatchObject({
      candidateCooldownWindow: 0,
      cooldownWeightFactor: 0.5,
      maxSegmentDurationMs: 3000,
      progressIntervalMs: 1500,
      fallbackLine: '自定义兜底',
      failureEscalation: ['sad', 'annoyed', 'confused'],
    });
    expect(runtime.tuning.mood.step).toBe(0.5);
    expect(runtime.tuning.mood.inertia).toBe(0);
    expect(runtime.pool).not.toBe(poolBeforeTuning);
    expect(runtime.pool.history).toHaveLength(3);
    expect(runtime.pool.getCandidates().map((candidate) => candidate.id)).toEqual(['custom_receive_wave']);

    // reset 后使用新失败档位与调优：failureCount=1 → sad
    runtime.reset();
    expect(runtime.pool.history).toHaveLength(0);
    const errorAfterUpdate = runtime.applyPhase({ state: 'error' }, { now: 5000 });
    expect(errorAfterUpdate.mood.label).toBe('sad');
    expect(errorAfterUpdate.script?.fallback).toBe(true);
    expect(errorAfterUpdate.script?.lineText).toBe('自定义兜底');
  });

  it('updateConfig 支持可用资源切换与传入池自带历史', () => {
    const { runtime } = makeRuntime();
    const available = runtime.applyPhase({ state: 'listening' }, { now: 1000 });
    expect(available.script?.fallback).toBe(false);
    expect(available.script?.candidate.id).toBe('receive_nod');

    // 仅剩无法解析的资源 → 回退
    runtime.updateConfig({ availableAssets: ['action:wave'] });
    const fallbackResult = runtime.applyPhase({ state: 'listening' }, { now: 2000 });
    expect(fallbackResult.script?.fallback).toBe(true);
    expect(fallbackResult.script?.candidate.id).toBe('fallback-receive');
    expect(fallbackResult.script?.actionKey).toBe('idle');

    // 恢复占位资源 → 候选重新可用
    runtime.updateConfig({ availableAssets: PLACEHOLDER_ASSET_KEYS });
    const restored = runtime.applyPhase({ state: 'listening' }, { now: 3000 });
    expect(restored.script?.fallback).toBe(false);
    expect(restored.script?.candidate.id).toBe('receive_nod');

    // 传入自带历史的池：优先保留传入池的历史
    const customCandidate: PerformanceCandidate = {
      id: 'history_candidate',
      event: 'receive',
      action: 'nod',
      emotion: 'neutral',
      durationMs: 600,
      weight: 1,
      minLevel: 'stranger',
      cooldownKey: 'history',
      interruptible: true,
    };
    const poolWithHistory = new PerformancePool([customCandidate], {
      history: [{ candidateId: 'preexisting', cooldownKey: 'old', event: 'receive', playedAt: 10 }],
      random: () => 0,
      now: () => 4000,
    });
    runtime.updateConfig({ pool: poolWithHistory });
    expect(runtime.pool.getCandidates().map((candidate) => candidate.id)).toEqual(['history_candidate']);
    expect(runtime.pool.history.map((record) => record.candidateId)).toEqual(['preexisting']);
  });

  it('recordPositiveInteraction / setRomanceEnabled 广播关系事件；reset 恢复初始并清空历史', () => {
    const initialBond: BondState = {
      ...createInitialBond(1000),
      score: 10,
      level: 'stranger',
      interactions: 2,
      lastActiveAt: 1000,
    };
    const { runtime, log, onBondChange, onMoodChange } = makeRuntime({
      bond: initialBond,
      tuning: { mood: { step: 0.5, inertia: 0 } },
    });

    const romanceOn = runtime.setRomanceEnabled(true);
    expect(romanceOn.romanceEnabled).toBe(true);
    expect(payloadsOf(log, 'pet:bond-change')).toHaveLength(1);
    expect(payloadsOf(log, 'pet:bond-change')[0]).toMatchObject({
      bond: { score: 10, romanceEnabled: true },
      previousLevel: 'stranger',
      promoted: false,
    });
    expect(onBondChange).toHaveBeenCalledTimes(1);
    // 重复设置相同值不重复广播
    runtime.setRomanceEnabled(true);
    expect(payloadsOf(log, 'pet:bond-change')).toHaveLength(1);

    const update = runtime.recordPositiveInteraction(5000);
    expect(update.gained).toBe(2);
    expect(update.state).toMatchObject({ score: 12, interactions: 3, lastActiveAt: 5000, romanceEnabled: true });
    expect(update.promoted).toBe(false);
    expect(update.previousLevel).toBe('stranger');
    expect(payloadsOf(log, 'pet:bond-change')).toHaveLength(2);
    expect(onBondChange).toHaveBeenCalledTimes(2);
    expect(runtime.bond).toMatchObject({ score: 12, interactions: 3 });

    runtime.setRomanceEnabled(false);
    expect(runtime.bond.romanceEnabled).toBe(false);
    expect(payloadsOf(log, 'pet:bond-change')).toHaveLength(3);

    // 制造心情/关系/失败/历史变化后 reset
    const error = runtime.applyPhase({ state: 'error' }, { now: 6000 });
    expect(error.moodChanged).toBe(true);
    expect(runtime.failureCount).toBe(1);
    expect(runtime.isBusy).toBe(true);
    expect(runtime.pool.history.length).toBeGreaterThan(0);
    const eventsBeforeReset = log.length;

    runtime.reset();
    expect(runtime.mood).toMatchObject({ label: 'neutral', baseline: 'neutral' });
    expect(runtime.mood.intensity).toBe(0.3);
    expect(runtime.bond).toMatchObject({
      score: 10,
      level: 'stranger',
      interactions: 2,
      romanceEnabled: false,
      lastActiveAt: 1000,
    });
    expect(runtime.failureCount).toBe(0);
    expect(runtime.isBusy).toBe(false);
    expect(runtime.currentScript).toBeNull();
    expect(runtime.pool.history).toHaveLength(0);
    expect(runtime.lineBank.size).toBeGreaterThan(0);

    const resetEvents = log.slice(eventsBeforeReset).map((entry) => entry.name);
    expect(resetEvents).toEqual(['pet:mood-change', 'pet:bond-change']);
    expect(onMoodChange).toHaveBeenCalledTimes(2);
    expect(onBondChange).toHaveBeenCalledTimes(4);

    // reset 后可继续正常演出
    const next = runtime.applyPhase({ state: 'listening' }, { now: 7000 });
    expect(next.decision.accepted).toBe(true);
    expect(next.script?.event).toBe('receive');
    expect(next.bond.score).toBe(10);
  });
});

describe('PerformanceRuntime.createRuntimeFromFiles', () => {
  const files = {
    templates: [
      {
        id: 'receive_neutral_stranger',
        eventType: 'receive',
        mood: 'neutral',
        minLevel: 'stranger',
        text: '文件台词：{name}',
      },
    ],
    pool: {
      formatVersion: '1.0.0',
      candidates: [
        {
          id: 'receive_nod',
          event: 'receive',
          action: 'wave',
          emotion: 'happy',
          effects: ['sparkle'],
          lineTemplateId: 'receive_neutral_stranger',
          durationMs: 700,
          weight: 10,
          minLevel: 'stranger',
          cooldownKey: 'file-receive',
          interruptible: true,
        },
      ],
    },
    tuning: {
      formatVersion: '1.0.0',
      tuning: {
        mood: { step: 0.2 },
        fallbackLine: '文件兜底',
      },
    },
  };

  it('加载导出文件、按 id 覆盖默认项并合并用户 tuning', () => {
    const runtime = PerformanceRuntime.createRuntimeFromFiles(files, {
      bus: null,
      now: () => 1000,
      random: () => 0,
    });
    expect(runtime.tuning.mood.step).toBe(0.2);
    expect(runtime.tuning.fallbackLine).toBe('文件兜底');
    expect(runtime.lineBank.size).toBeGreaterThan(1);

    const result = runtime.applyPhase(
      { state: 'listening', vars: { name: 'Sylvie' } },
      { now: 1000 },
    );
    expect(result.decision.accepted).toBe(true);
    expect(result.script?.event).toBe('receive');
    expect(result.script?.candidate.id).toBe('receive_nod');
    expect(result.script?.action).toBe('wave');
    expect(result.script?.emotion).toBe('happy');
    expect(result.script?.lineText).toBe('文件台词：Sylvie');
    expect(result.script?.fallback).toBe(false);
    expect(result.script?.actionKey).toBe('action:neutral:wave');
    expect(result.script?.effectKeys).toEqual(['effect:neutral:sparkle']);

    // 用户 tuning 叠加在文件导出之上
    const overridden = PerformanceRuntime.createRuntimeFromFiles(files, {
      bus: null,
      now: () => 2000,
      random: () => 0,
      tuning: { mood: { step: 0.3 } },
    });
    expect(overridden.tuning.mood.step).toBe(0.3);
    expect(overridden.tuning.fallbackLine).toBe('文件兜底');
  });

  it('非法导出文件回退默认值且不抛错', () => {
    const runtime = PerformanceRuntime.createRuntimeFromFiles(
      {
        pool: { formatVersion: '9.0.0', candidates: 'invalid' },
        templates: 'invalid',
        tuning: { formatVersion: '1.0.0', tuning: { fallbackLine: '', mood: { step: 99 } } },
      },
      { bus: null, now: () => 1000, random: () => 0 },
    );
    expect(runtime.tuning.fallbackLine).toBe('嗯…我在这里陪着你。');
    // 越界的 step 被校验拒绝，整份 tuning 回退默认值
    expect(runtime.tuning.mood.step).toBe(0.15);
    expect(isFiniteNumber(runtime.tuning.mood.step)).toBe(true);

    const result = runtime.applyPhase({ state: 'listening' }, { now: 1000 });
    expect(result.decision.accepted).toBe(true);
    expect(result.script?.event).toBe('receive');
    expect(result.script?.candidate.id).toBe('receive_nod');
    expect(result.script?.fallback).toBe(false);
  });
});

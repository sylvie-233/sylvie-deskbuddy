import { describe, expect, it, vi } from 'vitest';
import type {
  PerformanceBeat,
  PerformanceCandidate,
  PerformanceScript,
  PetBusEventMap,
  PetEmotion,
  PetState,
} from '@deskbuddy/types';
import { PetStateMachine, createEventBus } from '@deskbuddy/core';
import type { DirectedPerformanceScript, EventMapShape } from '@deskbuddy/core';
import {
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_STATE_ACTION,
  PetController,
  computeIdleInterval,
} from '../src/petController';
import type {
  PetActionPlaybackOptions,
  PetControllerOptions,
  PetEffectPlaybackOptions,
  PetSceneAdapter,
} from '../src/petController';
import { PerformanceRuntime } from '../src/performanceRuntime';
import type { PetBus } from '../src/performanceRuntime';

// ── 测试工具 ────────────────────────────────────────────────

interface ScheduledTask {
  id: number;
  at: number;
  seq: number;
  fn: () => void;
}

/** 手动时钟 + 定时器：advance 时按到期时间与创建顺序执行回调 */
class ManualScheduler {
  now = 0;
  private nextId = 1;
  private readonly tasks = new Map<number, ScheduledTask>();

  readonly setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    const delay = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
    this.tasks.set(id, { id, at: this.now + delay, seq: id, fn });
    return id;
  };

  readonly clearTimer = (handle: unknown): void => {
    if (typeof handle === 'number') this.tasks.delete(handle);
  };

  get pendingCount(): number {
    return this.tasks.size;
  }

  pendingDelays(): number[] {
    return [...this.tasks.values()].map((task) => Math.max(0, task.at - this.now)).sort((a, b) => a - b);
  }

  advance(ms: number): void {
    const target = this.now + Math.max(0, ms);
    for (let guard = 0; guard < 10000; guard += 1) {
      let next: ScheduledTask | undefined;
      for (const task of this.tasks.values()) {
        if (task.at > target) continue;
        if (!next || task.at < next.at || (task.at === next.at && task.seq < next.seq)) {
          next = task;
        }
      }
      if (!next) break;
      this.tasks.delete(next.id);
      this.now = next.at;
      next.fn();
    }
    this.now = target;
  }
}

type AdapterCall =
  | { type: 'action'; action: string; opts?: PetActionPlaybackOptions }
  | { type: 'effect'; effect: string; opts?: PetEffectPlaybackOptions }
  | { type: 'emotion'; emotion: PetEmotion }
  | { type: 'speaking'; speaking: boolean }
  | { type: 'idle' }
  | { type: 'interaction'; enabled: boolean }
  | { type: 'lowFrequency'; enabled: boolean };

type ActionCall = Extract<AdapterCall, { type: 'action' }>;
type EffectCall = Extract<AdapterCall, { type: 'effect' }>;

function makeAdapter() {
  const calls: AdapterCall[] = [];
  const playAction = vi.fn((action: string, opts?: PetActionPlaybackOptions) => {
    calls.push(opts === undefined ? { type: 'action', action } : { type: 'action', action, opts });
  });
  const playEffect = vi.fn((effect: string, opts?: PetEffectPlaybackOptions) => {
    calls.push(opts === undefined ? { type: 'effect', effect } : { type: 'effect', effect, opts });
  });
  const adapter: PetSceneAdapter = {
    playAction,
    playEffect,
    setEmotion(emotion) {
      calls.push({ type: 'emotion', emotion });
    },
    setSpeaking(speaking) {
      calls.push({ type: 'speaking', speaking });
    },
    resetToIdle() {
      calls.push({ type: 'idle' });
    },
    setInteractionEnabled(enabled) {
      calls.push({ type: 'interaction', enabled });
    },
    setIdleLowFrequency(enabled) {
      calls.push({ type: 'lowFrequency', enabled });
    },
  };
  return { adapter, calls, playAction, playEffect };
}

function actionCalls(calls: AdapterCall[]): ActionCall[] {
  return calls.filter((call): call is ActionCall => call.type === 'action');
}

function effectCalls(calls: AdapterCall[]): EffectCall[] {
  return calls.filter((call): call is EffectCall => call.type === 'effect');
}

function emotions(calls: AdapterCall[]): PetEmotion[] {
  return calls.flatMap((call) => (call.type === 'emotion' ? [call.emotion] : []));
}

function speakingFlags(calls: AdapterCall[]): boolean[] {
  return calls.flatMap((call) => (call.type === 'speaking' ? [call.speaking] : []));
}

function lowFrequencyFlags(calls: AdapterCall[]): boolean[] {
  return calls.flatMap((call) => (call.type === 'lowFrequency' ? [call.enabled] : []));
}

function idleCount(calls: AdapterCall[]): number {
  return calls.filter((call) => call.type === 'idle').length;
}

function createTestBus(): PetBus {
  return createEventBus<EventMapShape<PetBusEventMap>>();
}

function makeCandidate(overrides: Partial<PerformanceCandidate> = {}): PerformanceCandidate {
  return {
    id: 'cand_receive',
    event: 'receive',
    action: 'nod',
    emotion: 'neutral',
    effects: ['sparkle'],
    durationMs: 900,
    weight: 1,
    minLevel: 'stranger',
    cooldownKey: 'cand',
    interruptible: true,
    ...overrides,
  };
}

const DEFAULT_TEST_BEAT: PerformanceBeat = {
  lineDelayMs: 0,
  actionStartMs: 120,
  effectStartMs: 40,
  holdMs: 200,
};

/** 构造带导演派生字段的脚本（模拟 PerformanceRuntime 输出） */
function makeDirected(overrides: Partial<DirectedPerformanceScript> = {}): DirectedPerformanceScript {
  const candidate = overrides.candidate ?? makeCandidate();
  const beat = overrides.beat ?? DEFAULT_TEST_BEAT;
  const effects = candidate.effects ?? [];
  return {
    event: candidate.event,
    candidate,
    candidateId: candidate.id,
    lineText: '测试台词',
    beat,
    beats: beat,
    interruptible: true,
    action: candidate.action,
    emotion: candidate.emotion,
    effects: [...effects],
    actionKey: `action:neutral:${candidate.action}`,
    emotionKey: `emotion:neutral:${candidate.emotion}`,
    effectKeys: effects.map((effect) => `effect:neutral:${effect}`),
    vars: {},
    durationMs: candidate.durationMs,
    fallback: false,
    startedAt: null,
    longRunning: false,
    ...overrides,
  };
}

function setup(
  options: {
    idleLowFrequencyMs?: number;
    debounceMs?: number;
    bus?: PetBus;
    scheduler?: ManualScheduler;
    now?: () => number;
    stateMachine?: PetStateMachine;
  } = {},
) {
  const scheduler = options.scheduler ?? new ManualScheduler();
  const bus = options.bus ?? createTestBus();
  const { adapter, calls, playAction, playEffect } = makeAdapter();
  const controllerOptions: PetControllerOptions = {
    adapter,
    bus,
    now: options.now ?? (() => scheduler.now),
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
  };
  if (options.idleLowFrequencyMs !== undefined) {
    controllerOptions.idleLowFrequencyMs = options.idleLowFrequencyMs;
  }
  if (options.debounceMs !== undefined) {
    controllerOptions.debounceMs = options.debounceMs;
  }
  if (options.stateMachine) {
    controllerOptions.stateMachine = options.stateMachine;
  }
  const controller = new PetController(controllerOptions);
  return { controller, adapter, calls, bus, scheduler, playAction, playEffect };
}

// ── 纯函数与常量 ────────────────────────────────────────────

describe('DEFAULT_STATE_ACTION / computeIdleInterval', () => {
  it('默认状态动作映射覆盖全部阶段', () => {
    expect(DEFAULT_STATE_ACTION).toEqual({
      idle: 'idle',
      listening: 'nod',
      thinking: 'blink',
      searching: 'search',
      speaking: 'nod',
      success: 'celebrate',
      error: 'blink',
      waiting_confirm: 'wait_confirm',
    });
    expect(DEFAULT_DEBOUNCE_MS).toBe(250);
  });

  it('闲置未达阈值保持基础间隔，达到阈值后放慢为 3 倍且封顶 15000ms', () => {
    expect(computeIdleInterval(1000, 0, 30000)).toBe(1000);
    expect(computeIdleInterval(1000, 29999, 30000)).toBe(1000);
    expect(computeIdleInterval(1000, 30000, 30000)).toBe(3000);
    expect(computeIdleInterval(1000, 100000, 30000)).toBe(3000);
    expect(computeIdleInterval(6000, 0, 0)).toBe(15000);
    expect(computeIdleInterval(6000, 30000, 30000)).toBe(15000);
    expect(computeIdleInterval(4000, 5000, 1000)).toBe(12000);
    expect(computeIdleInterval(10000, 5000, 1000)).toBe(15000);
  });

  it('computeIdleInterval 对非法输入防御：非正基础间隔返回 0，NaN/负数钳制', () => {
    expect(computeIdleInterval(0, 100, 10)).toBe(0);
    expect(computeIdleInterval(-500, 100, 10)).toBe(0);
    expect(computeIdleInterval(Number.NaN, 100, 10)).toBe(0);
    expect(computeIdleInterval(Number.POSITIVE_INFINITY, 100, 10)).toBe(0);
    // idleFor NaN 视为 0；threshold NaN 视为 0 → 立即进入降频
    expect(computeIdleInterval(1000, Number.NaN, 30000)).toBe(1000);
    expect(computeIdleInterval(1000, 0, Number.NaN)).toBe(3000);
    expect(computeIdleInterval(1000, -50, 30000)).toBe(1000);
    expect(computeIdleInterval(1000, 500, -10)).toBe(3000);
  });
});

// ── 演出脚本调度 ────────────────────────────────────────────

describe('PetController.handleScript', () => {
  it('立即切换表情，按节拍调度特效/动作并维护 activeScript 生命周期', () => {
    const { controller, calls, scheduler } = setup();
    const script = makeDirected({
      event: 'receive',
      candidate: makeCandidate({ event: 'receive', action: 'wave', emotion: 'happy', durationMs: 800 }),
      action: 'wave',
      actionKey: 'action:happy:wave',
      emotion: 'happy',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:happy:sparkle', 'effect:neutral:hearts'],
      durationMs: 800,
      beat: { lineDelayMs: 0, actionStartMs: 100, effectStartMs: 50, holdMs: 200 },
    });

    controller.handleScript(script, { source: 'agent', speak: true });

    // 表情立即生效；动作/特效尚未触发
    expect(emotions(calls)).toEqual(['happy']);
    expect(actionCalls(calls)).toHaveLength(0);
    expect(effectCalls(calls)).toHaveLength(0);
    expect(controller.activeScript).toBe(script);
    expect(controller.state).toBe('listening');
    // 定时器：2 个特效(50)、动作(100)、收尾(100+800+200=1100)、闲置降频(30000)
    expect(scheduler.pendingDelays()).toEqual([50, 50, 100, 1100, 30000]);

    scheduler.advance(49);
    expect(effectCalls(calls)).toHaveLength(0);
    scheduler.advance(1);
    expect(effectCalls(calls)).toEqual([
      { type: 'effect', effect: 'sparkle' },
      { type: 'effect', effect: 'hearts' },
    ]);
    expect(actionCalls(calls)).toHaveLength(0);
    expect(controller.activeScript).toBe(script);

    scheduler.advance(50);
    expect(actionCalls(calls)).toEqual([
      {
        type: 'action',
        action: 'wave',
        opts: { durationMs: 800, emotion: 'happy', effectKeys: ['sparkle', 'hearts'] },
      },
    ]);
    expect(controller.activeScript).toBe(script);

    // 收尾时刻之前仍保持 activeScript
    scheduler.advance(999);
    expect(controller.activeScript).toBe(script);
    scheduler.advance(1);
    expect(controller.activeScript).toBeNull();

    const callsAtEnd = calls.length;
    scheduler.advance(1000);
    expect(calls.length).toBe(callsAtEnd);
  });

  it('新演出会取消上一演出尚未触发的动作、特效与收尾定时器', () => {
    const { controller, calls, scheduler } = setup();

    const first = makeDirected({
      event: 'receive',
      action: 'wave',
      actionKey: 'action:happy:wave',
      emotion: 'happy',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:happy:sparkle'],
      durationMs: 900,
      beat: { lineDelayMs: 0, actionStartMs: 200, effectStartMs: 100, holdMs: 200 },
    });
    controller.handleScript(first);
    scheduler.advance(50);
    expect(emotions(calls)).toEqual(['happy']);
    expect(actionCalls(calls)).toHaveLength(0);
    expect(effectCalls(calls)).toHaveLength(0);

    const second = makeDirected({
      event: 'success',
      candidate: makeCandidate({
        id: 'cand_success',
        event: 'success',
        action: 'celebrate',
        emotion: 'happy',
        effects: ['confetti'],
        durationMs: 500,
      }),
      action: 'celebrate',
      actionKey: 'action:happy:celebrate',
      emotion: 'happy',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:neutral:confetti'],
      durationMs: 500,
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 80, holdMs: 0 },
    });
    controller.handleScript(second);

    // 第二个动作 actionStartMs=0 立即播放
    expect(actionCalls(calls)).toEqual([
      {
        type: 'action',
        action: 'celebrate',
        opts: { durationMs: 500, emotion: 'happy', effectKeys: ['confetti'] },
      },
    ]);
    expect(controller.activeScript).toBe(second);
    expect(controller.state).toBe('success');

    // 第一个脚本的 100ms 特效 / 200ms 动作与第二个脚本的 80ms 特效
    scheduler.advance(100);
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'confetti' }]);
    expect(actionCalls(calls)).toHaveLength(1);

    // 收尾后 activeScript 释放，旧脚本不会补播动作
    scheduler.advance(500);
    expect(controller.activeScript).toBeNull();
    expect(actionCalls(calls)).toHaveLength(1);
    expect(effectCalls(calls)).toHaveLength(1);
  });

  it('idle 演出按 actionStartMs 回落待机，立即回落时保持后续特效调度', () => {
    const { controller, calls, scheduler } = setup();
    const idle = makeDirected({
      event: 'idle',
      candidate: makeCandidate({
        id: 'cand_idle',
        event: 'idle',
        action: 'idle',
        emotion: 'calm',
        effects: ['sparkle'],
        durationMs: 1000,
      }),
      action: 'idle',
      actionKey: 'action:idle',
      emotion: 'calm',
      emotionKey: 'emotion:calm:idle',
      effectKeys: ['effect:neutral:sparkle'],
      durationMs: 1000,
      beat: { lineDelayMs: 0, actionStartMs: 120, effectStartMs: 20, holdMs: 200 },
    });

    controller.handleScript(idle);
    expect(emotions(calls)).toEqual(['calm']);
    expect(idleCount(calls)).toBe(0);
    expect(controller.activeScript).toBe(idle);
    expect(controller.state).toBe('idle');

    scheduler.advance(20);
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'sparkle' }]);
    expect(idleCount(calls)).toBe(0);

    scheduler.advance(100);
    expect(idleCount(calls)).toBe(1);
    expect(controller.activeScript).toBeNull();

    // 后续不会重复回落
    scheduler.advance(5000);
    expect(idleCount(calls)).toBe(1);

    // actionStartMs=0：立即回落，但特效仍按 effectStartMs 调度
    const immediate = makeDirected({
      event: 'idle',
      action: 'idle',
      actionKey: 'action:idle',
      emotion: 'calm',
      emotionKey: 'emotion:calm:idle',
      effectKeys: ['effect:neutral:hearts'],
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 300, holdMs: 0 },
    });
    const before = idleCount(calls);
    controller.handleScript(immediate);
    expect(idleCount(calls)).toBe(before + 1);
    expect(controller.activeScript).toBeNull();
    expect(effectCalls(calls)).toHaveLength(1);
    scheduler.advance(300);
    expect(effectCalls(calls)).toEqual([
      { type: 'effect', effect: 'sparkle' },
      { type: 'effect', effect: 'hearts' },
    ]);
  });

  it('解析资源键优先于候选字段，兼容普通 PerformanceScript 与非法输入', () => {
    // 1) 普通 PerformanceScript：回退到 candidate 字段，缺省 duration 用 1000
    const script: PerformanceScript = {
      event: 'receive',
      candidate: makeCandidate({ action: 'wave', emotion: 'happy', effects: ['hearts'], durationMs: 750 }),
      lineText: '你好',
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 },
      interruptible: true,
    };
    const first = setup();
    first.controller.handleScript(script);
    expect(emotions(first.calls)).toEqual(['happy']);
    expect(actionCalls(first.calls)).toEqual([
      {
        type: 'action',
        action: 'wave',
        opts: { durationMs: 750, emotion: 'happy', effectKeys: ['hearts'] },
      },
    ]);
    first.scheduler.advance(0);
    expect(effectCalls(first.calls)).toEqual([{ type: 'effect', effect: 'hearts' }]);
    first.controller.dispose();

    // 2) 导演派生键优先覆盖 candidate 字段
    const directed = makeDirected({
      action: 'nod',
      actionKey: 'action:calm:point',
      emotion: 'happy',
      emotionKey: 'emotion:neutral:shy',
      effectKeys: ['effect:happy:music', 'effect:neutral:sparkle', 'bad:', 'music'],
      durationMs: 600,
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 },
    });
    const second = setup({ idleLowFrequencyMs: 60000 });
    second.controller.handleScript(directed);
    expect(emotions(second.calls)).toEqual(['shy']);
    expect(actionCalls(second.calls)).toEqual([
      {
        type: 'action',
        action: 'point',
        opts: { durationMs: 600, emotion: 'shy', effectKeys: ['music', 'sparkle'] },
      },
    ]);
    second.scheduler.advance(0);
    expect(effectCalls(second.calls)).toEqual([
      { type: 'effect', effect: 'music' },
      { type: 'effect', effect: 'sparkle' },
    ]);
    second.controller.dispose();

    // 3) 缺失/负数节拍按 0 处理；候选 duration 非法回退 1000
    const defensive = setup({ idleLowFrequencyMs: 60000 });
    const negativeBeat = makeDirected({
      action: 'nod',
      actionKey: '',
      emotion: 'neutral',
      emotionKey: '',
      effectKeys: [],
      durationMs: 0,
      beat: { lineDelayMs: 0, actionStartMs: -50, effectStartMs: -10, holdMs: -5 },
    });
    defensive.controller.handleScript(negativeBeat);
    expect(actionCalls(defensive.calls)).toEqual([
      { type: 'action', action: 'nod', opts: { durationMs: 1000, emotion: 'neutral', effectKeys: [] } },
    ]);
    expect(defensive.scheduler.pendingDelays()).toEqual([1000, 60000]);
    defensive.controller.dispose();

    // 4) 空/非法脚本被忽略
    const ignored = setup();
    ignored.controller.handleScript(null as unknown as PerformanceScript);
    ignored.controller.handleScript(undefined as unknown as PerformanceScript);
    ignored.controller.handleScript('bad' as unknown as PerformanceScript);
    expect(ignored.calls).toHaveLength(0);
    expect(ignored.controller.activeScript).toBeNull();
    ignored.controller.dispose();
  });

  it('speaking 演出按 payload.speak 切换说话状态；非 speaking 演出不触发', () => {
    const { controller, calls, scheduler } = setup({ idleLowFrequencyMs: 60000 });
    const script = makeDirected({
      event: 'speaking',
      candidate: makeCandidate({
        id: 'cand_speak',
        event: 'speaking',
        action: 'nod',
        emotion: 'neutral',
        effects: ['dots'],
        durationMs: 1200,
      }),
      action: 'nod',
      actionKey: 'action:neutral:nod',
      emotion: 'neutral',
      emotionKey: 'emotion:neutral:neutral',
      effectKeys: ['effect:neutral:dots'],
      durationMs: 1200,
      beat: { lineDelayMs: 0, actionStartMs: 80, effectStartMs: 150, holdMs: 1400 },
    });

    controller.handleScript(script, { source: 'agent', speak: true });
    expect(speakingFlags(calls)).toEqual([true]);
    expect(controller.isSpeaking).toBe(true);
    expect(emotions(calls)).toEqual(['neutral']);
    expect(actionCalls(calls)).toHaveLength(0);

    scheduler.advance(80);
    expect(actionCalls(calls)).toEqual([
      {
        type: 'action',
        action: 'nod',
        opts: { durationMs: 1200, emotion: 'neutral', effectKeys: ['dots'] },
      },
    ]);
    scheduler.advance(70);
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'dots' }]);

    // speak=false 显式关闭
    controller.handleScript(script, { source: 'agent', speak: false });
    expect(speakingFlags(calls)).toEqual([true, false]);
    expect(controller.isSpeaking).toBe(false);
    // 新脚本已清除旧定时器
    scheduler.advance(80);
    expect(actionCalls(calls)).toHaveLength(2);

    // 非 speaking 演出不改变说话状态
    const receive = makeDirected({
      event: 'receive',
      action: 'nod',
      actionKey: 'action:neutral:nod',
      emotion: 'neutral',
      emotionKey: 'emotion:neutral:neutral',
      effectKeys: [],
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 },
    });
    controller.handleScript(receive);
    expect(speakingFlags(calls)).toEqual([true, false]);
    expect(controller.isSpeaking).toBe(false);
    controller.dispose();
  });
});

// ── 状态事件与默认动作 ──────────────────────────────────────

describe('PetController.handleStateChange', () => {
  it('按阶段映射默认表情/动作，0ms 延迟播放并同步状态机', () => {
    const scheduler = new ManualScheduler();
    const stateMachine = new PetStateMachine({ now: () => scheduler.now });
    const { controller, calls, bus } = setup({ scheduler, stateMachine });

    bus.emit('pet:state-change', { state: 'success' });
    expect(emotions(calls)).toEqual(['happy']);
    expect(actionCalls(calls)).toHaveLength(0);
    expect(controller.state).toBe('success');
    expect(stateMachine.state).toBe('success');

    scheduler.advance(0);
    expect(actionCalls(calls)).toEqual([
      { type: 'action', action: 'celebrate', opts: { durationMs: 600, emotion: 'happy' } },
    ]);

    // 每个阶段随机器使用新的状态/动作键，不会被 250ms 防抖拦截
    scheduler.advance(10);
    bus.emit('pet:state-change', { state: 'searching' });
    expect(controller.state).toBe('searching');
    expect(emotions(calls).at(-1)).toBe('focused');
    scheduler.advance(0);
    expect(actionCalls(calls).at(-1)).toEqual({
      type: 'action',
      action: 'search',
      opts: { durationMs: 600, emotion: 'focused' },
    });

    // payload 显式 action/emotion 覆盖默认值
    scheduler.advance(10);
    bus.emit('pet:state-change', { state: 'thinking', action: 'nod', emotion: 'focused' });
    expect(controller.state).toBe('thinking');
    expect(emotions(calls).at(-1)).toBe('focused');
    scheduler.advance(0);
    expect(actionCalls(calls).at(-1)).toEqual({
      type: 'action',
      action: 'nod',
      opts: { durationMs: 600, emotion: 'focused' },
    });

    // waiting_confirm 默认动作 wait_confirm / confused
    scheduler.advance(10);
    bus.emit('pet:state-change', { state: 'waiting_confirm' });
    expect(emotions(calls).at(-1)).toBe('confused');
    scheduler.advance(0);
    expect(actionCalls(calls).at(-1)).toEqual({
      type: 'action',
      action: 'wait_confirm',
      opts: { durationMs: 600, emotion: 'confused' },
    });

    // idle 回落待机
    scheduler.advance(10);
    const idleBefore = idleCount(calls);
    bus.emit('pet:state-change', { state: 'idle' });
    expect(emotions(calls).at(-1)).toBe('neutral');
    expect(idleCount(calls)).toBe(idleBefore);
    scheduler.advance(0);
    expect(idleCount(calls)).toBe(idleBefore + 1);
    expect(controller.state).toBe('idle');
    expect(actionCalls(calls).at(-1)?.action).toBe('wait_confirm');

    // 非法状态被忽略
    const callCount = calls.length;
    bus.emit('pet:state-change', { state: 'bogus' as unknown as PetState });
    expect(calls).toHaveLength(callCount);
    expect(controller.state).toBe('idle');
    controller.dispose();
  });

  it('250ms 内重复相同状态+动作被防抖；超过窗口或动作不同则执行', () => {
    const { controller, calls, bus, scheduler } = setup({ idleLowFrequencyMs: 60000 });

    bus.emit('pet:state-change', { state: 'listening' });
    scheduler.advance(0);
    expect(actionCalls(calls).map((call) => call.action)).toEqual(['nod']);

    // 同一时刻（0ms 后）重复：忽略
    bus.emit('pet:state-change', { state: 'listening' });
    scheduler.advance(0);
    expect(actionCalls(calls).map((call) => call.action)).toEqual(['nod']);

    // 100ms 后重复：仍在防抖窗口内
    scheduler.advance(100);
    bus.emit('pet:state-change', { state: 'listening' });
    scheduler.advance(0);
    expect(actionCalls(calls).map((call) => call.action)).toEqual(['nod']);

    // 间隔恰好 250ms：允许执行
    scheduler.advance(150);
    bus.emit('pet:state-change', { state: 'listening' });
    scheduler.advance(0);
    expect(actionCalls(calls).map((call) => call.action)).toEqual(['nod', 'nod']);

    // 相同状态但动作不同：使用不同的防抖键，立即允许
    bus.emit('pet:state-change', { state: 'listening', action: 'wave' });
    scheduler.advance(0);
    expect(actionCalls(calls).map((call) => call.action)).toEqual(['nod', 'nod', 'wave']);

    // 相同状态/动作但 payload 指定了不同动作后，默认动作键仍独立
    controller.dispose();

    // debounceMs=0 时不做防抖
    const noDebounce = setup({ debounceMs: 0, idleLowFrequencyMs: 60000 });
    noDebounce.bus.emit('pet:state-change', { state: 'listening' });
    noDebounce.scheduler.advance(0);
    noDebounce.bus.emit('pet:state-change', { state: 'listening' });
    noDebounce.scheduler.advance(0);
    expect(actionCalls(noDebounce.calls).map((call) => call.action)).toEqual(['nod', 'nod']);
    noDebounce.controller.dispose();
  });

  it('state-change 后同步紧跟 performance 时，默认动作被新脚本取消不重复播放', () => {
    const { controller, calls, bus, scheduler } = setup({ idleLowFrequencyMs: 60000 });

    bus.emit('pet:state-change', {
      state: 'listening',
      action: 'nod',
      emotion: 'neutral',
      intensity: 0.375,
    });
    const script = makeDirected({
      event: 'receive',
      action: 'wave',
      actionKey: 'action:happy:wave',
      emotion: 'happy',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:neutral:dots'],
      durationMs: 600,
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 },
    });
    bus.emit('pet:performance', { script, source: 'agent', speak: true });

    // 状态事件先切换表情并排队默认动作；演出到达后立即清掉默认动作
    expect(emotions(calls)).toEqual(['neutral', 'happy']);
    expect(actionCalls(calls)).toEqual([
      {
        type: 'action',
        action: 'wave',
        opts: { durationMs: 600, emotion: 'happy', effectKeys: ['dots'] },
      },
    ]);
    expect(controller.activeScript).toBe(script);
    expect(controller.state).toBe('listening');

    scheduler.advance(0);
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'dots' }]);
    expect(actionCalls(calls)).toHaveLength(1);
    controller.dispose();
  });
});

// ── 点击、特效、说话、就绪与拖拽 ────────────────────────────

describe('PetController 交互与其他总线事件', () => {
  it('点击播放 blink（320ms）并防抖；play-effect/speaking/ready/drag 透传与交互重置', () => {
    const { controller, calls, bus, scheduler } = setup({ idleLowFrequencyMs: 1000 });

    // 闲置 1000ms 触发降频
    scheduler.advance(999);
    expect(lowFrequencyFlags(calls)).toEqual([]);
    scheduler.advance(1);
    expect(lowFrequencyFlags(calls)).toEqual([true]);

    // 点击：立即播放 blink 并恢复低频
    bus.emit('pet:clicked', { at: 1000 });
    expect(lowFrequencyFlags(calls)).toEqual([true, false]);
    expect(actionCalls(calls)).toEqual([{ type: 'action', action: 'blink', opts: { durationMs: 320 } }]);

    // 50ms 后的第二次点击：被防抖忽略（但仍算交互，重置降频计时）
    scheduler.advance(50);
    bus.emit('pet:clicked', { at: 1050 });
    expect(actionCalls(calls)).toHaveLength(1);

    // play-effect：解析键名、透传 intensity、支持裸名字，忽略非法键
    scheduler.advance(50);
    bus.emit('pet:play-effect', { effect: 'effect:happy:hearts', intensity: 0.7 });
    bus.emit('pet:play-effect', { effect: 'confetti' });
    bus.emit('pet:play-effect', { effect: '' });
    bus.emit('pet:play-effect', { effect: 'action:' });
    expect(effectCalls(calls)).toEqual([
      { type: 'effect', effect: 'hearts', opts: { intensity: 0.7 } },
      { type: 'effect', effect: 'confetti' },
    ]);

    // speaking 事件
    bus.emit('pet:speaking', { speaking: true, text: '你好' });
    expect(controller.isSpeaking).toBe(true);
    expect(speakingFlags(calls)).toEqual([true]);
    bus.emit('pet:speaking', { speaking: false });
    expect(controller.isSpeaking).toBe(false);
    expect(speakingFlags(calls)).toEqual([true, false]);

    // ready 事件
    expect(controller.isReady).toBe(false);
    bus.emit('pet:ready', { width: 300, height: 340 });
    expect(controller.isReady).toBe(true);

    // drag-start / drag-end 只刷新交互时间，不产生适配器调用
    const callCountAfterDragReady = calls.length;
    bus.emit('pet:drag-start', { at: 1100 });
    bus.emit('pet:drag-end', { x: 10, y: 20, at: 1100 });
    expect(calls).toHaveLength(callCountAfterDragReady);

    // 最近交互时间为 1100：再过 1000ms（now=2100）重新触发降频
    scheduler.advance(1000);
    expect(lowFrequencyFlags(calls)).toEqual([true, false, true]);

    // 此时点击已超过 250ms 防抖窗口（距 1000ms 点击 1100ms），重新播放
    bus.emit('pet:clicked', { at: 2100 });
    expect(lowFrequencyFlags(calls)).toEqual([true, false, true, false]);
    expect(actionCalls(calls)).toHaveLength(2);
    expect(actionCalls(calls)[1]).toEqual({ type: 'action', action: 'blink', opts: { durationMs: 320 } });

    // 交互开关透传
    controller.setInteractionEnabled(false);
    controller.setInteractionEnabled(true);
    expect(calls.filter((call) => call.type === 'interaction')).toEqual([
      { type: 'interaction', enabled: false },
      { type: 'interaction', enabled: true },
    ]);
    controller.dispose();
  });

  it('闲置降频：状态/演出/交互事件都会重置计时；时间未推进时补排剩余时间', () => {
    const { controller, calls, bus, scheduler } = setup({ idleLowFrequencyMs: 1000 });
    scheduler.advance(1000);
    expect(lowFrequencyFlags(calls)).toEqual([true]);

    // state-change 重置降频并重新计时
    bus.emit('pet:state-change', { state: 'success' });
    expect(lowFrequencyFlags(calls)).toEqual([true, false]);
    scheduler.advance(0);
    expect(actionCalls(calls).map((call) => call.action)).toEqual(['celebrate']);
    scheduler.advance(1000);
    expect(lowFrequencyFlags(calls)).toEqual([true, false, true]);

    // 点击恢复后，演出脚本同样重置计时
    bus.emit('pet:clicked', { at: 2000 });
    expect(lowFrequencyFlags(calls)).toEqual([true, false, true, false]);
    scheduler.advance(999);
    expect(lowFrequencyFlags(calls)).toEqual([true, false, true, false]);

    const script = makeDirected({
      event: 'receive',
      action: 'nod',
      actionKey: 'action:neutral:nod',
      emotion: 'neutral',
      emotionKey: 'emotion:neutral:neutral',
      effectKeys: [],
      durationMs: 100,
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 },
    });
    controller.handleScript(script);
    expect(lowFrequencyFlags(calls)).toEqual([true, false, true, false]);
    // 收尾定时器在 100ms，降频在 1000ms
    scheduler.advance(1000);
    expect(lowFrequencyFlags(calls)).toEqual([true, false, true, false, true]);
    controller.dispose();

    // 注入的 now 未推进时：到点先补排剩余时间，等时间跟上才真正降频
    const scheduler2 = new ManualScheduler();
    let fakeNow = 0;
    const delayed = setup({
      scheduler: scheduler2,
      now: () => fakeNow,
      idleLowFrequencyMs: 1000,
    });
    scheduler2.advance(1000);
    expect(lowFrequencyFlags(delayed.calls)).toEqual([]);
    expect(scheduler2.pendingDelays()).toEqual([1000]);
    fakeNow = 1000;
    scheduler2.advance(1000);
    expect(lowFrequencyFlags(delayed.calls)).toEqual([true]);
    delayed.controller.dispose();
  });

  it('bus 传 null 关闭订阅，但直接调用 handleScript 与闲置降频仍可工作', () => {
    const scheduler = new ManualScheduler();
    const { adapter, calls } = makeAdapter();
    const controller = new PetController({
      adapter,
      bus: null,
      now: () => scheduler.now,
      setTimer: scheduler.setTimer,
      clearTimer: scheduler.clearTimer,
      idleLowFrequencyMs: 1000,
    });
    expect(controller.isReady).toBe(false);
    expect(scheduler.pendingCount).toBe(1);

    scheduler.advance(1000);
    expect(lowFrequencyFlags(calls)).toEqual([true]);

    const script = makeDirected({
      event: 'receive',
      action: 'wave',
      actionKey: 'action:happy:wave',
      emotion: 'happy',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:neutral:sparkle'],
      durationMs: 400,
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 },
    });
    controller.handleScript(script);
    expect(lowFrequencyFlags(calls)).toEqual([true, false]);
    expect(actionCalls(calls)).toHaveLength(1);
    scheduler.advance(0);
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'sparkle' }]);
    controller.dispose();
  });
});

// ── 销毁 ────────────────────────────────────────────────────

describe('PetController pet:perform 直接表演', () => {
  it('播放指定动作、情绪与特效，并透传强度与时长', () => {
    const { controller, calls, bus } = setup();
    bus.emit('pet:perform', {
      action: 'dance',
      emotion: 'excited',
      effect: 'music',
      intensity: 0.9,
      durationMs: 2600,
      source: 'user',
    });
    expect(emotions(calls)).toEqual(['excited']);
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'music', opts: { intensity: 0.9 } }]);
    expect(actionCalls(calls)).toEqual([
      { type: 'action', action: 'dance', opts: { durationMs: 2600, emotion: 'excited' } },
    ]);
    controller.dispose();
  });

  it('支持动作别名与特效资源键，省略可选字段时不传多余参数', () => {
    const { controller, calls, bus } = setup();
    bus.emit('pet:perform', { action: 'dancing' as unknown as 'dance', effect: 'effect:happy:hearts' });
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'hearts' }]);
    expect(actionCalls(calls)).toEqual([{ type: 'action', action: 'dance', opts: {} }]);
    controller.dispose();
  });

  it('自定义模型动作经 pet:perform 与 pet:state-change 原样透传，不折叠为 idle', () => {
    const { controller, calls, bus, scheduler } = setup();
    bus.emit('pet:perform', { action: 'look_around' });
    expect(actionCalls(calls)).toEqual([{ type: 'action', action: 'look_around', opts: {} }]);
    expect(idleCount(calls)).toBe(0);

    bus.emit('pet:state-change', { state: 'thinking', action: 'look_around' });
    scheduler.advance(0);
    expect(actionCalls(calls)).toHaveLength(2);
    expect(actionCalls(calls)[1]).toMatchObject({ type: 'action', action: 'look_around' });
    controller.dispose();
  });

  it('模型自定义动作不会被无候选阶段的 idle 空回落脚本或状态打断', () => {
    const { controller, calls, bus, scheduler } = setup();
    bus.emit('pet:perform', { action: 'look_around' });
    expect(actionCalls(calls)).toHaveLength(1);
    expect(idleCount(calls)).toBe(0);

    const fallbackThinking = makeDirected({
      event: 'thinking',
      candidate: makeCandidate({
        id: 'fallback-thinking',
        event: 'thinking',
        action: 'idle',
        emotion: 'neutral',
        durationMs: 600,
      }),
      candidateId: 'fallback-thinking',
      action: 'idle',
      actionKey: 'idle',
      emotion: 'neutral',
      emotionKey: 'neutral',
      effectKeys: [],
      durationMs: 600,
      fallback: true,
      beat: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 },
    });
    bus.emit('pet:performance', { script: fallbackThinking });
    scheduler.advance(0);
    expect(actionCalls(calls)).toHaveLength(1);
    expect(idleCount(calls)).toBe(0);

    bus.emit('pet:state-change', { state: 'thinking', action: 'idle' });
    scheduler.advance(0);
    expect(actionCalls(calls)).toHaveLength(1);
    expect(idleCount(calls)).toBe(0);
    controller.dispose();
  });

  it('idle 或非法动作回落到待机；非法情绪与空特效被忽略；强度钳制到 0~1', () => {
    const { controller, calls, bus } = setup();
    bus.emit('pet:perform', { action: 'idle' });
    expect(idleCount(calls)).toBe(1);
    expect(actionCalls(calls)).toHaveLength(0);

    bus.emit('pet:perform', {
      action: 'moon walk!' as unknown as 'wave',
      emotion: 'angry' as unknown as PetEmotion,
      effect: '   ',
      intensity: 5,
    });
    expect(idleCount(calls)).toBe(2);
    expect(emotions(calls)).toEqual([]);
    expect(effectCalls(calls)).toHaveLength(0);

    bus.emit('pet:perform', { action: 'heart', effect: 'heart', intensity: 5 });
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'heart', opts: { intensity: 1 } }]);
    controller.dispose();
  });

  it('取消旧演出尚未触发的动作与特效定时器，并重置闲置降频计时', () => {
    const { controller, calls, bus, scheduler } = setup({ idleLowFrequencyMs: 1000 });
    scheduler.advance(1000);
    expect(lowFrequencyFlags(calls)).toEqual([true]);

    const script: PerformanceScript = {
      event: 'thinking',
      beat: { lineDelayMs: 0, actionStartMs: 500, effectStartMs: 400, holdMs: 0 },
      lineText: '思考中',
      candidate: makeCandidate({ action: 'point', effects: ['dots'], durationMs: 1500 }),
      interruptible: true,
    };
    bus.emit('pet:performance', { script });
    const before = actionCalls(calls).length;

    bus.emit('pet:perform', { action: 'spin', emotion: 'happy', effect: 'sparkle' });
    expect(lowFrequencyFlags(calls)).toEqual([true, false]);
    expect(actionCalls(calls).slice(before)).toEqual([
      { type: 'action', action: 'spin', opts: { emotion: 'happy' } },
    ]);
    // 旧脚本的动作/特效定时器已被清除，推进时间不会再触发
    scheduler.advance(600);
    expect(actionCalls(calls).slice(before)).toHaveLength(1);
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'sparkle' }]);
    controller.dispose();
  });
});

describe('PetController.dispose', () => {
  it('清理全部定时器与事件订阅，重复调用安全', () => {
    const { controller, calls, bus, scheduler } = setup({ idleLowFrequencyMs: 60000 });
    const script = makeDirected({
      event: 'receive',
      action: 'wave',
      actionKey: 'action:happy:wave',
      emotion: 'happy',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:neutral:sparkle'],
      durationMs: 800,
      beat: { lineDelayMs: 0, actionStartMs: 100, effectStartMs: 50, holdMs: 200 },
    });
    controller.handleScript(script);
    expect(scheduler.pendingCount).toBeGreaterThan(0);
    const callsBeforeDispose = calls.length;

    controller.dispose();
    expect(controller.isDisposed).toBe(true);
    expect(controller.activeScript).toBeNull();
    expect(scheduler.pendingCount).toBe(0);
    controller.dispose();

    // 销毁后定时器、总线事件、直接调用都不再生效
    scheduler.advance(100000);
    bus.emit('pet:clicked', { at: 100 });
    bus.emit('pet:state-change', { state: 'error' });
    bus.emit('pet:performance', { script });
    bus.emit('pet:play-effect', { effect: 'sparkle' });
    bus.emit('pet:speaking', { speaking: true });
    bus.emit('pet:ready', { width: 300, height: 340 });
    controller.handleScript(script);
    controller.handleStateChange({ state: 'success' });
    controller.handleClicked(100);
    controller.setInteractionEnabled(false);
    expect(calls.length).toBe(callsBeforeDispose);
    expect(controller.isReady).toBe(false);
    expect(controller.isSpeaking).toBe(false);
  });
});

// ── 与 PerformanceRuntime 集成 ──────────────────────────────

describe('PetController 与 PerformanceRuntime 集成', () => {
  it('真实演出脚本按节拍驱动场景，complete/idle/长任务/降频/点击/销毁全链路', () => {
    const scheduler = new ManualScheduler();
    const bus = createTestBus();
    const { adapter, calls } = makeAdapter();
    const runtime = new PerformanceRuntime({
      bus,
      now: () => scheduler.now,
      random: () => 0,
      tuning: { progressIntervalMs: 1000, maxSegmentDurationMs: 6000 },
    });
    const controller = new PetController({
      adapter,
      bus,
      now: () => scheduler.now,
      setTimer: scheduler.setTimer,
      clearTimer: scheduler.clearTimer,
      idleLowFrequencyMs: 5000,
    });

    // 1) listening：receive_nod，动作立即播放、特效延迟 120ms
    const listening = runtime.applyPhase(
      { state: 'listening', vars: { name: '小王' } },
      { now: 0 },
    );
    expect(listening.script?.candidate.id).toBe('receive_nod');
    expect(controller.state).toBe('listening');
    expect(controller.activeScript).toBe(listening.script);
    expect(actionCalls(calls)).toEqual([
      {
        type: 'action',
        action: 'nod',
        opts: { durationMs: 900, emotion: 'neutral', effectKeys: ['dots'] },
      },
    ]);
    expect(effectCalls(calls)).toHaveLength(0);
    // 默认 state-change 动作已被表演脚本取消，不会出现多余 nod
    scheduler.advance(120);
    expect(effectCalls(calls)).toEqual([{ type: 'effect', effect: 'dots' }]);
    expect(actionCalls(calls)).toHaveLength(1);

    // 2) complete 回落 idle（旧脚本收尾定时器被取消）
    scheduler.advance(880);
    expect(scheduler.now).toBe(1000);
    const completed = runtime.complete(1000);
    expect(completed.script?.event).toBe('idle');
    expect(runtime.isBusy).toBe(false);
    scheduler.advance(0);
    expect(controller.state).toBe('idle');
    expect(controller.activeScript).toBeNull();
    expect(calls.at(-1)).toEqual({ type: 'idle' });

    // 3) thinking：长任务，动作立即播放、特效延迟 500ms
    scheduler.advance(1000);
    expect(scheduler.now).toBe(2000);
    const thinking = runtime.applyPhase({ state: 'thinking' }, { now: 2000 });
    expect(thinking.script?.candidate.id).toBe('thinking_nod');
    expect(controller.state).toBe('thinking');
    expect(controller.activeScript).toBe(thinking.script);
    expect(emotions(calls).at(-1)).toBe('thinking');
    expect(actionCalls(calls).at(-1)).toEqual({
      type: 'action',
      action: 'nod',
      opts: { durationMs: 1400, emotion: 'thinking', effectKeys: ['dots'] },
    });

    scheduler.advance(500);
    expect(effectCalls(calls)).toEqual([
      { type: 'effect', effect: 'dots' },
      { type: 'effect', effect: 'dots' },
    ]);
    expect(controller.activeScript).toBe(thinking.script);

    // 进度气泡由运行时广播；控制器不受影响（气泡由上层 UI 承载）
    scheduler.advance(500);
    const tick = runtime.tick(3000);
    expect(tick.progressDue).toBe(true);
    expect(controller.activeScript).toBe(thinking.script);
    expect(controller.state).toBe('thinking');

    // 4) complete 回落 idle；闲置 5000ms 后降频；点击恢复
    runtime.complete(3000);
    scheduler.advance(0);
    expect(controller.state).toBe('idle');
    expect(controller.activeScript).toBeNull();

    scheduler.advance(4999);
    expect(lowFrequencyFlags(calls)).toEqual([]);
    scheduler.advance(1);
    expect(lowFrequencyFlags(calls)).toEqual([true]);

    const actionsBeforeClick = actionCalls(calls).length;
    bus.emit('pet:clicked', { at: 8000 });
    expect(lowFrequencyFlags(calls)).toEqual([true, false]);
    expect(actionCalls(calls)).toHaveLength(actionsBeforeClick + 1);
    expect(actionCalls(calls).at(-1)).toEqual({
      type: 'action',
      action: 'blink',
      opts: { durationMs: 320 },
    });

    // 5) 销毁后清理定时器与订阅
    controller.setInteractionEnabled(false);
    expect(calls.at(-1)).toEqual({ type: 'interaction', enabled: false });
    controller.dispose();
    expect(scheduler.pendingCount).toBe(0);
    const callsAfterDispose = calls.length;
    scheduler.advance(20000);
    bus.emit('pet:clicked', { at: 8000 });
    runtime.applyPhase({ state: 'success' }, { now: 28000 });
    expect(calls.length).toBe(callsAfterDispose);
  });
});

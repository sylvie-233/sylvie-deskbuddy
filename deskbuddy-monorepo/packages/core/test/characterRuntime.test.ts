import { describe, expect, it } from 'vitest';
import type {
  CharacterExpression,
  CharacterModelDocument,
  CharacterMotion,
  CharacterParameterDef,
  CharacterPhysicsEntry,
  CharacterTrackKey,
} from '@deskbuddy/types';
import {
  CharacterParameterState,
  ExpressionMixer,
  PhysicsSimulator,
  SPEAKING_MOUTH_CYCLE_MS,
  SPEAKING_MOUTH_FRAMES,
  SpeakingMouthState,
  advanceMotionEvents,
  applyEasing,
  applyExpressionParameters,
  computeMotionFadeWeight,
  createMotionEventCursor,
  evaluateTrackKeys,
  findExpressionForEmotion,
  getMotionTotalDurationMs,
  motionMatchesTags,
  pickMotionForAction,
  speakingMouthOpennessAt,
} from '../src';

function close(actual: number, expected: number, epsilon = 1e-6): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(epsilon);
}

function param(id: string, min: number, max: number, def: number): CharacterParameterDef {
  return { id, label: id, min, max, default: def };
}

const BASE_PARAMETERS: CharacterParameterDef[] = [
  param('headAngleX', -30, 30, 0),
  param('mouthOpen', 0, 1, 0),
  param('mouthForm', -1, 1, 0),
  param('eyeOpenLeft', 0, 1, 1),
  param('eyeOpenRight', 0, 1, 1),
  param('breath', 0, 1, 0),
  param('hairSwayFront', -1, 1, 0),
];

function idleMotion(overrides: Partial<CharacterMotion> = {}): CharacterMotion {
  return {
    id: 'idle',
    name: '待机呼吸',
    action: 'idle',
    durationMs: 1000,
    loop: true,
    loopCount: 0,
    fadeInMs: 200,
    fadeOutMs: 300,
    tracks: [
      {
        parameter: 'breath',
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 500, value: 1, easing: 'linear' },
          { t: 1000, value: 0, easing: 'linear' },
        ],
      },
    ],
    ...overrides,
  };
}

function lookMotion(overrides: Partial<CharacterMotion> = {}): CharacterMotion {
  return {
    id: 'look_around',
    name: '左右张望',
    action: 'look_around',
    durationMs: 1600,
    loop: false,
    fadeInMs: 100,
    fadeOutMs: 100,
    events: [
      { timeMs: 400, type: 'effect', effect: 'question' },
      { timeMs: 800, type: 'expression', expressionId: 'surprised' },
    ],
    tracks: [
      {
        parameter: 'headAngleX',
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 600, value: -30, easing: 'linear' },
          { t: 1100, value: 30, easing: 'linear' },
          { t: 1600, value: 0, easing: 'linear' },
        ],
      },
      {
        parameter: 'mouthOpen',
        mode: 'add',
        keys: [
          { t: 0, value: 0 },
          { t: 300, value: 0.2 },
          { t: 1600, value: 0 },
        ],
      },
    ],
    ...overrides,
  };
}

function happyExpr(overrides: Partial<CharacterExpression> = {}): CharacterExpression {
  return {
    id: 'happy',
    name: '微笑',
    emotion: 'happy',
    parameters: { mouthForm: 0.8, eyeOpenLeft: 0.35, eyeOpenRight: 0.35 },
    fadeInMs: 100,
    fadeOutMs: 200,
    ...overrides,
  };
}

function surprisedExpr(overrides: Partial<CharacterExpression> = {}): CharacterExpression {
  return {
    id: 'surprised',
    name: '惊讶',
    emotion: 'surprised',
    parameters: { mouthOpen: 0.7, mouthForm: 0 },
    fadeInMs: 100,
    fadeOutMs: 100,
    ...overrides,
  };
}

function physicsEntry(overrides: Partial<CharacterPhysicsEntry> = {}): CharacterPhysicsEntry {
  return {
    id: 'hair_sway',
    inputs: [{ parameter: 'headAngleX', weight: 1 }],
    output: 'hairSwayFront',
    stiffness: 6,
    damping: 2.2,
    gravity: 0,
    wind: 0,
    maxSpeed: 4,
    ...overrides,
  };
}

interface DocOptions {
  autoBlink?: boolean;
  blinkMin?: number;
  blinkMax?: number;
  blinkDuration?: number;
  motions?: CharacterMotion[];
  expressions?: CharacterExpression[];
  physics?: CharacterPhysicsEntry[];
  parameters?: CharacterParameterDef[];
  idleMotionId?: string | null;
}

function makeDoc(options: DocOptions = {}): CharacterModelDocument {
  const parameters = options.parameters ?? BASE_PARAMETERS;
  return {
    formatVersion: '1.0',
    modelId: 'runtime_test',
    name: '运行时测试',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 256, height: 256 }],
    parameters,
    deformers: [],
    artMeshes: [
      {
        id: 'm1',
        image: 'face',
        zIndex: 0,
        opacity: 1,
        blendMode: 'normal',
        parent: null,
        vertices: [-10, 0, 10, 0, 10, 20, -10, 20],
        uv: [0, 0, 1, 0, 1, 1, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        bindings: [{ parameter: 'headAngleX', keys: [-30, 30] }],
        keyforms: [
          { values: { headAngleX: -30 }, vertices: [-20, 0, 0, 0, 0, 20, -20, 20] },
          { values: { headAngleX: 30 }, vertices: [0, 0, 20, 0, 20, 20, 0, 20] },
        ],
      },
    ],
    expressions: options.expressions ?? [happyExpr(), surprisedExpr()],
    motions: options.motions ?? [idleMotion(), lookMotion()],
    physics: options.physics ?? [physicsEntry()],
    defaults: {
      idleMotionId: options.idleMotionId === undefined ? 'idle' : options.idleMotionId,
      autoBlink: options.autoBlink ?? false,
      blinkMinIntervalMs: options.blinkMin ?? 1000,
      blinkMaxIntervalMs: options.blinkMax ?? 1000,
      blinkDurationMs: options.blinkDuration ?? 100,
    },
  };
}

describe('缓动与轨道求值', () => {
  it('五种缓动端点与中点', () => {
    for (const easing of ['linear', 'easeIn', 'easeOut', 'easeInOut'] as const) {
      close(applyEasing(easing, 0), 0);
      close(applyEasing(easing, 1), 1);
    }
    close(applyEasing('linear', 0.25), 0.25);
    close(applyEasing('easeIn', 0.5), 0.25);
    close(applyEasing('easeOut', 0.5), 0.75);
    close(applyEasing('easeInOut', 0.25), 0.125);
    close(applyEasing('easeInOut', 0.75), 0.875);
    expect(applyEasing('step', 0)).toBe(0);
    expect(applyEasing('step', 0.999)).toBe(0);
    expect(applyEasing('step', 1)).toBe(1);
    // 越界夹取
    close(applyEasing('linear', -2), 0);
    close(applyEasing('linear', 5), 1);
  });

  it('evaluateTrackKeys 两端夹持、分段线性/缓动/step', () => {
    const keys: CharacterTrackKey[] = [
      { t: 0, value: 0, easing: 'easeIn' },
      { t: 100, value: 10, easing: 'step' },
      { t: 200, value: -10, easing: 'linear' },
    ];
    expect(evaluateTrackKeys([], 50)).toBeNull();
    expect(evaluateTrackKeys(keys, -10)).toBe(0);
    close(evaluateTrackKeys(keys, 50) ?? NaN, 2.5);
    expect(evaluateTrackKeys(keys, 100)).toBe(10);
    expect(evaluateTrackKeys(keys, 199)).toBe(10);
    expect(evaluateTrackKeys(keys, 200)).toBe(-10);
    expect(evaluateTrackKeys(keys, 999)).toBe(-10);
    expect(evaluateTrackKeys([{ t: 50, value: 7 }], 0)).toBe(7);
  });
});

describe('动作选择与时间/权重', () => {
  it('按 action 加权随机选择，可注入 random', () => {
    const motions: CharacterMotion[] = [
      lookMotion({ id: 'a', weight: 1 }),
      lookMotion({ id: 'b', weight: 3 }),
    ];
    expect(pickMotionForAction(motions, 'look_around', { random: () => 0 })?.id).toBe('a');
    expect(pickMotionForAction(motions, 'look_around', { random: () => 0.24 })?.id).toBe('a');
    expect(pickMotionForAction(motions, 'look_around', { random: () => 0.25 })?.id).toBe('b');
    expect(pickMotionForAction(motions, 'look_around', { random: () => 0.99 })?.id).toBe('b');
    expect(pickMotionForAction(motions, 'missing', { random: () => 0 })).toBeNull();
  });

  it('tags 过滤：未提供上下文维度不参与过滤', () => {
    const motion = lookMotion({
      tags: { moods: ['happy', 'neutral'], events: ['success'], minLevel: 'familiar' },
    });
    expect(motionMatchesTags(motion)).toBe(true);
    expect(motionMatchesTags(motion, { mood: 'happy' })).toBe(true);
    expect(motionMatchesTags(motion, { mood: 'sad' })).toBe(false);
    expect(motionMatchesTags(motion, { event: 'success' })).toBe(true);
    expect(motionMatchesTags(motion, { event: 'idle' })).toBe(false);
    expect(motionMatchesTags(motion, { level: 'stranger' })).toBe(false);
    expect(motionMatchesTags(motion, { level: 'familiar' })).toBe(true);
    expect(motionMatchesTags(motion, { level: 'close' })).toBe(true);
    // context 只给 mood，不因缺少 event/level 被过滤
    expect(motionMatchesTags(motion, { mood: 'neutral' })).toBe(true);
  });

  it('动作总时长与淡入淡出权重', () => {
    const once = lookMotion({ fadeInMs: 100, fadeOutMs: 200, durationMs: 1000 });
    expect(getMotionTotalDurationMs(once)).toBe(1000);
    close(computeMotionFadeWeight(0, once), 0);
    close(computeMotionFadeWeight(50, once), 0.5);
    close(computeMotionFadeWeight(500, once), 1);
    close(computeMotionFadeWeight(900, once), 0.5);
    close(computeMotionFadeWeight(1000, once), 0);

    const looped = lookMotion({ loop: true, loopCount: 3, durationMs: 500, fadeInMs: 0, fadeOutMs: 100 });
    expect(getMotionTotalDurationMs(looped)).toBe(1500);
    close(computeMotionFadeWeight(0, looped), 1);
    close(computeMotionFadeWeight(1450, looped), 0.5);
    close(computeMotionFadeWeight(1500, looped), 0);

    const infinite = lookMotion({ loop: true, loopCount: 0, durationMs: 500, fadeInMs: 0, fadeOutMs: 100 });
    expect(getMotionTotalDurationMs(infinite)).toBe(Number.POSITIVE_INFINITY);
    close(computeMotionFadeWeight(100000, infinite), 1);

    const idle = idleMotion({ fadeInMs: 200, fadeOutMs: 50 });
    close(computeMotionFadeWeight(100, idle, { forceInfiniteLoop: true }), 0.5);
    close(computeMotionFadeWeight(5000, idle, { forceInfiniteLoop: true }), 1);
  });
});

describe('动作事件越界检测', () => {
  const events = [
    { timeMs: 0, type: 'effect' as const, effect: 'zero' },
    { timeMs: 400, type: 'effect' as const, effect: 'mid' },
    { timeMs: 1000, type: 'effect' as const, effect: 'end' },
  ];

  it('非循环：起点、跨过、不重复、末尾事件与溢出 delta 夹取', () => {
    const motion = lookMotion({ durationMs: 1000, events });
    const cursor = createMotionEventCursor();
    // delta=0 首次也触发 timeMs=0
    expect(advanceMotionEvents(motion, cursor, 0, 0).map((e) => e.type === 'effect' && e.effect)).toEqual(['zero']);
    // 再次 0 不重复
    expect(advanceMotionEvents(motion, cursor, 0, 0)).toEqual([]);
    expect(advanceMotionEvents(motion, cursor, 0, 399)).toEqual([]);
    expect(
      advanceMotionEvents(motion, cursor, 0, 400).map((e) => (e.type === 'effect' ? e.effect : '')),
    ).toEqual(['mid']);
    expect(advanceMotionEvents(motion, cursor, 400, 700)).toEqual([]);
    // 一帧跨过 400ms 与末尾 1000ms，并溢出到 5000（不重复）
    expect(
      advanceMotionEvents(motion, cursor, 700, 5000).map((e) => (e.type === 'effect' ? e.effect : '')),
    ).toEqual(['end']);
    expect(advanceMotionEvents(motion, cursor, 5000, 6000)).toEqual([]);
  });

  it('循环：每轮触发、轮起点 timeMs=0 事件、末尾事件', () => {
    const motion = lookMotion({ durationMs: 1000, loop: true, loopCount: 0, events });
    const cursor = createMotionEventCursor();
    expect(
      advanceMotionEvents(motion, cursor, 0, 500, { loop: true }).map((e) => (e.type === 'effect' ? e.effect : '')),
    ).toEqual(['zero', 'mid']);
    // 到达 1000：触发 end，并在新轮起点触发 zero
    expect(
      advanceMotionEvents(motion, cursor, 500, 1000, { loop: true }).map((e) =>
        e.type === 'effect' ? e.effect : '',
      ),
    ).toEqual(['end', 'zero']);
    // 下一轮跨到 1400：mid
    expect(
      advanceMotionEvents(motion, cursor, 1000, 1400, { loop: true }).map((e) =>
        e.type === 'effect' ? e.effect : '',
      ),
    ).toEqual(['mid']);
    // 一次大 delta 跨两整轮（1400 → 3500）：end + (zero, mid, end + zero) + mid + end? 计算窗口
    // 1400→2000: end, zero; 2000→3000: mid, end, zero; 3000→3500: mid
    expect(
      advanceMotionEvents(motion, cursor, 1400, 3500, { loop: true }).map((e) =>
        e.type === 'effect' ? e.effect : '',
      ),
    ).toEqual(['end', 'zero', 'mid', 'end', 'zero', 'mid']);
  });

  it('有限循环次数在总时长耗尽后不再触发下一轮起点事件', () => {
    const motion = lookMotion({ durationMs: 1000, loop: true, loopCount: 2, events });
    const cursor = createMotionEventCursor();
    const fired = advanceMotionEvents(motion, cursor, 0, 1000, {
      loop: true,
      totalDurationMs: 2000,
    });
    expect(fired.map((e) => (e.type === 'effect' ? e.effect : ''))).toEqual(['zero', 'mid', 'end', 'zero']);
    const final = advanceMotionEvents(motion, cursor, 1000, 5000, {
      loop: true,
      totalDurationMs: 2000,
    });
    // 1000→2000: mid, end；总时长已尽，不再触发下一轮 zero；溢出部分忽略
    expect(final.map((e) => (e.type === 'effect' ? e.effect : ''))).toEqual(['mid', 'end']);
    expect(
      advanceMotionEvents(motion, cursor, 2000, 3000, { loop: true, totalDurationMs: 2000 }),
    ).toEqual([]);
  });
});

describe('表情混合', () => {
  it('findExpressionForEmotion 取首个匹配', () => {
    const exprs = [happyExpr(), happyExpr({ id: 'happy2', emotion: 'happy' }), surprisedExpr()];
    expect(findExpressionForEmotion(exprs, 'happy')?.id).toBe('happy');
    expect(findExpressionForEmotion(exprs, 'surprised')?.id).toBe('surprised');
    expect(findExpressionForEmotion(exprs, 'sad')).toBeNull();
  });

  it('applyExpressionParameters 支持 override/add 与跳过未知参数', () => {
    const defs = new Map(BASE_PARAMETERS.map((def) => [def.id, def]));
    const layer: Record<string, number> = { mouthForm: -0.5, eyeOpenLeft: 1, eyeOpenRight: 1 };
    applyExpressionParameters(layer, happyExpr(), 0.5, defs);
    close(layer.mouthForm ?? NaN, 0.15); // -0.5 → 0.8 的一半
    close(layer.eyeOpenLeft ?? NaN, 0.675);
    expect(layer.unknown).toBeUndefined();

    applyExpressionParameters(
      layer,
      happyExpr({ mode: 'add', parameters: { mouthForm: 0.4, eyeOpenLeft: 0.2 } }),
      0.5,
      defs,
    );
    close(layer.mouthForm ?? NaN, 0.35);
    close(layer.eyeOpenLeft ?? NaN, 0.775);

    // 权重 0 不改变；结果夹取到范围
    applyExpressionParameters(layer, happyExpr({ parameters: { mouthForm: 5, eyeOpenLeft: -3 } }), 0, defs);
    close(layer.mouthForm ?? NaN, 0.35);
    applyExpressionParameters(layer, happyExpr({ parameters: { mouthForm: 5, eyeOpenLeft: -3 } }), 1, defs);
    close(layer.mouthForm ?? NaN, 1);
    close(layer.eyeOpenLeft ?? NaN, 0);
  });

  it('ExpressionMixer 淡入、淡出、淡出中恢复与切换重置', () => {
    const mixer = new ExpressionMixer();
    expect(mixer.activeExpression).toBeNull();
    const expr = happyExpr({ fadeInMs: 100, fadeOutMs: 200 });
    mixer.setTarget(expr);
    mixer.update(50);
    close(mixer.activeExpression?.weight ?? NaN, 0.5);
    mixer.setTarget(expr); // 同一目标不重置
    mixer.update(50);
    close(mixer.activeExpression?.weight ?? NaN, 1);
    mixer.update(100);
    close(mixer.activeExpression?.weight ?? NaN, 1);

    // 淡出中恢复同一表情
    mixer.setTarget(null);
    mixer.update(100);
    close(mixer.activeExpression?.weight ?? NaN, 0.5);
    mixer.setTarget(expr);
    mixer.update(25);
    close(mixer.activeExpression?.weight ?? NaN, 0.75);

    // 切到另一表情从 0 淡入
    const other = surprisedExpr({ fadeInMs: 200, fadeOutMs: 50 });
    mixer.setTarget(other);
    close(mixer.activeExpression?.weight ?? NaN, 0);
    mixer.update(100);
    close(mixer.activeExpression?.weight ?? NaN, 0.5);

    // 淡出至清空
    mixer.setTarget(null);
    mixer.update(50);
    expect(mixer.activeExpression).toBeNull();
    expect(mixer.targetId).toBeNull();

    // fade=0 立即到位/清空
    mixer.setTarget(happyExpr({ fadeInMs: 0, fadeOutMs: 0 }));
    mixer.update(0);
    close(mixer.activeExpression?.weight ?? NaN, 1);
    mixer.setTarget(null);
    mixer.update(0);
    expect(mixer.activeExpression).toBeNull();
  });
});

describe('说话口型', () => {
  it('帧序列循环与边界值', () => {
    expect(SPEAKING_MOUTH_FRAMES).toHaveLength(8);
    expect(SPEAKING_MOUTH_CYCLE_MS).toBe(830);
    expect(speakingMouthOpennessAt(0)).toBe(1);
    close(speakingMouthOpennessAt(119), 1);
    close(speakingMouthOpennessAt(120), 0.28);
    close(speakingMouthOpennessAt(120 + 95), 0.78);
    // 完整周期回到第一帧
    close(speakingMouthOpennessAt(SPEAKING_MOUTH_CYCLE_MS), 1);
    close(speakingMouthOpennessAt(SPEAKING_MOUTH_CYCLE_MS + 120), 0.28);
    expect(speakingMouthOpennessAt(-50)).toBe(1);
    expect(speakingMouthOpennessAt(0, [])).toBe(0);
  });

  it('SpeakingMouthState 生命周期', () => {
    const mouth = new SpeakingMouthState();
    expect(mouth.update(100)).toBeNull();
    expect(mouth.openness).toBeNull();
    mouth.setSpeaking(true);
    expect(mouth.openness).toBe(1);
    close(mouth.update(120) ?? NaN, 0.28);
    close(mouth.update(95) ?? NaN, 0.78);
    mouth.setSpeaking(true); // 重复开启不重置
    close(mouth.update(0) ?? NaN, 0.78);
    mouth.setSpeaking(false);
    expect(mouth.update(50)).toBeNull();
    mouth.setSpeaking(true); // 重新从第一帧开始
    close(mouth.update(0) ?? NaN, 1);
    mouth.reset();
    expect(mouth.isSpeaking).toBe(false);
    expect(mouth.update(10)).toBeNull();
  });
});

describe('PhysicsSimulator', () => {
  const defs = BASE_PARAMETERS;

  it('固定步长积分确定性：驱动阶跃后收敛到驱动值并滞后回弹', () => {
    const sim = new PhysicsSimulator(defs, [physicsEntry({ stiffness: 6, damping: 2.2 })]);
    const out: Record<string, number> = {};
    // 输入 headAngleX = 30 → norm=1
    const params = { headAngleX: 30 };
    // 60 步（每秒一帧 1000/60ms）
    const outputs: number[] = [];
    for (let i = 0; i < 60; i += 1) {
      sim.step(1000 / 60, params, out);
      outputs.push(out.hairSwayFront ?? NaN);
    }
    // 首步尚未追上；数值在中间某时刻单调上升
    expect(outputs[0]).toBeGreaterThan(-1);
    expect(outputs[0]).toBeLessThan(0.2);
    expect(outputs[10]).toBeGreaterThan(outputs[0] ?? 0);
    expect(outputs[59]).toBeGreaterThan(0.5);
    const state = sim.getState(0);
    expect(state).not.toBeNull();
    expect(state?.x ?? 0).toBeGreaterThan(0.5);
    expect(state?.x ?? 0).toBeLessThanOrEqual(1);

    // 同样输入重复模拟结果完全一致
    const sim2 = new PhysicsSimulator(defs, [physicsEntry({ stiffness: 6, damping: 2.2 })]);
    for (let i = 0; i < 60; i += 1) {
      sim2.step(1000 / 60, params, out);
      close(out.hairSwayFront ?? NaN, outputs[i] ?? NaN, 1e-9);
    }
  });

  it('输出映射 min+(x+1)/2*(max-min)，驱动为 0 时平衡在中点', () => {
    const sim = new PhysicsSimulator(defs, [physicsEntry({ stiffness: 50, damping: 20, maxSpeed: 20 })]);
    const out: Record<string, number> = {};
    // 充分步进到负极限驱动 -1
    for (let i = 0; i < 2000; i += 1) sim.step(1000 / 60, { headAngleX: -30 }, out);
    close(out.hairSwayFront ?? NaN, -1, 1e-3);
    // 回零驱动收敛到中点 0
    for (let i = 0; i < 3000; i += 1) sim.step(1000 / 60, { headAngleX: 0 }, out);
    close(out.hairSwayFront ?? NaN, 0, 1e-2);
  });

  it('驱动加权求和并 clamp 到 [-1,1]；gravity/wind 偏置生效', () => {
    const sim = new PhysicsSimulator(defs, [
      physicsEntry({
        inputs: [
          { parameter: 'headAngleX', weight: 2 },
          { parameter: 'mouthOpen', weight: 1 },
        ],
        stiffness: 50,
        damping: 20,
        gravity: 1,
        wind: 0,
        maxSpeed: 20,
      }),
    ]);
    const out: Record<string, number> = {};
    for (let i = 0; i < 3000; i += 1) sim.step(1000 / 60, { headAngleX: 0, mouthOpen: 0 }, out);
    close(out.hairSwayFront ?? NaN, 1, 1e-2);
    for (let i = 0; i < 3000; i += 1) sim.step(1000 / 60, { headAngleX: 30, mouthOpen: 1 }, out);
    close(out.hairSwayFront ?? NaN, 1, 1e-2);
  });

  it('单帧最多补 4 步且丢弃积压；小于步长的时间累积到下一帧', () => {
    const entry = physicsEntry({ stiffness: 6, damping: 2.2 });
    const sim = new PhysicsSimulator(defs, [entry]);
    const out: Record<string, number> = {};
    sim.step(1000, { headAngleX: 30 }, out); // 请求 60 步但只补 4 步
    const afterBig = sim.getState(0)?.x ?? 0;
    sim.reset();
    sim.step((1000 / 60) * 4, { headAngleX: 30 }, out);
    close(sim.getState(0)?.x ?? NaN, afterBig, 1e-9);

    // 累积：半帧 + 半帧 = 1 步
    sim.reset();
    sim.step(1000 / 120, { headAngleX: 30 }, out);
    expect(sim.getState(0)?.x).toBe(0);
    close(out.hairSwayFront ?? NaN, 0);
    sim.step(1000 / 120, { headAngleX: 30 }, out);
    expect(sim.getState(0)?.x ?? 0).toBeGreaterThan(0);
  });

  it('snapshot 暴露每项 id/output 与实时 x/v', () => {
    const sim = new PhysicsSimulator(defs, [
      physicsEntry(),
      physicsEntry({
        id: 'tail_sway',
        output: 'hairSwayFront',
        inputs: [{ parameter: 'mouthOpen', weight: 1 }],
      }),
    ]);
    const out: Record<string, number> = {};
    expect(sim.snapshot()).toEqual([
      { id: 'hair_sway', output: 'hairSwayFront', x: 0, v: 0 },
      { id: 'tail_sway', output: 'hairSwayFront', x: 0, v: 0 },
    ]);
    for (let i = 0; i < 10; i += 1) sim.step(1000 / 60, { headAngleX: 30 }, out);
    const snapshot = sim.snapshot();
    const state = sim.getState(0);
    expect(snapshot[0]?.id).toBe('hair_sway');
    expect(snapshot[0]?.x).toBe(state?.x);
    expect(snapshot[0]?.v).toBe(state?.v);
    expect(snapshot[0]?.x ?? 0).toBeGreaterThan(0);
    sim.reset();
    expect(sim.snapshot()[0]).toEqual({ id: 'hair_sway', output: 'hairSwayFront', x: 0, v: 0 });
  });

  it('reset 清零状态与累积时间；step(0) 仍输出当前映射', () => {
    const sim = new PhysicsSimulator(defs, [physicsEntry()]);
    const out: Record<string, number> = {};
    for (let i = 0; i < 20; i += 1) sim.step(1000 / 60, { headAngleX: 30 }, out);
    expect(sim.getState(0)?.x ?? 0).toBeGreaterThan(0);
    sim.reset();
    expect(sim.getState(0)).toEqual({ x: 0, v: 0 });
    sim.step(0, { headAngleX: 30 }, out);
    close(out.hairSwayFront ?? NaN, 0);
    expect(sim.outputParameters).toEqual(['hairSwayFront']);
    expect(sim.entryCount).toBe(1);
  });
});

describe('CharacterParameterState 参数层优先级', () => {
  it('基础值 → 待机 → 表情 → 动作 → 物理 → 口型 → 眨眼 → clamp', () => {
    const state = new CharacterParameterState(makeDoc({ autoBlink: false }), {
      random: () => 0,
    });
    // 初始为默认值：待机权重 0
    expect(state.update(0).parameters.breath).toBe(0);
    close(state.update(100).parameters.breath ?? NaN, 0.5 * 0.2); // fadeIn .5 × idle t=100 值 .2
    close(state.update(100).parameters.breath ?? NaN, 1 * 0.4);

    // 表情淡入：happy mouthForm=0.8, eye=0.35
    expect(state.setEmotion('happy')?.id).toBe('happy');
    let r = state.update(1000);
    close(r.parameters.mouthForm ?? NaN, 0.8);
    close(r.parameters.eyeOpenLeft ?? NaN, 0.35);
    close(r.parameters.eyeOpenRight ?? NaN, 0.35);

    // 动作层覆盖：headAngleX override、mouthOpen add
    expect(state.playAction('look_around', { random: () => 0 })).toBe(true);
    r = state.update(300); // 动作 t=300, fadeIn 100 → 权重 1；head=-15；mouthOpen add 0.2；surprised 尚未触发
    close(r.parameters.headAngleX ?? NaN, -15);
    close(r.parameters.mouthOpen ?? NaN, 0.2);
    close(r.parameters.mouthForm ?? NaN, 0.8);

    // 动作事件 400 effect 与 800 expression 在同一帧跨过（动作 t: 300 → 800）
    r = state.update(500);
    expect(r.events.map((e) => (e.type === 'effect' ? e.effect : `expr:${e.expressionId}`))).toEqual([
      'question',
      'expr:surprised',
    ]);
    expect(state.targetExpressionId).toBe('surprised');
    // 再推进 100ms 淡入完成：surprised mouthOpen=0.7 override 基础
    // 动作 add 在 t=900 为 0.2*(1600-900)/1300 = 0.1076923 → 0.8076923
    r = state.update(100);
    close(r.parameters.mouthOpen ?? NaN, 0.7 + (0.2 * 700) / 1300);
    close(r.parameters.mouthForm ?? NaN, 0);

    // 口型覆盖 mouthOpen（高于表情与动作 add）
    state.setSpeaking(true);
    close(state.update(0).parameters.mouthOpen ?? NaN, 1);
    close(state.update(120).parameters.mouthOpen ?? NaN, 0.28);
    state.setSpeaking(false);
    r = state.update(0);
    // 回到下层值：动作 t=1020，add=0.2*(1600-1020)/1300
    close(r.parameters.mouthOpen ?? NaN, 0.7 + (0.2 * 580) / 1300);

    // 物理输出 hairSwayFront 覆盖默认/层值
    r = state.update(100);
    expect(Math.abs(r.parameters.hairSwayFront ?? 0)).toBeGreaterThan(0.001);

    // 参数始终在范围内
    for (const def of BASE_PARAMETERS) {
      const value = r.parameters[def.id] ?? 0;
      expect(value).toBeGreaterThanOrEqual(def.min);
      expect(value).toBeLessThanOrEqual(def.max);
    }
  });

  it('自动眨眼覆盖 eyeOpenLeft/Right，且不受表情影响；结束恢复表情值', () => {
    let rngCalls = 0;
    const state = new CharacterParameterState(
      makeDoc({ autoBlink: true, blinkMin: 1000, blinkMax: 1000, blinkDuration: 100 }),
      { random: () => { rngCalls += 1; return 0; } },
    );
    expect(rngCalls).toBe(1); // 构造时排期一次
    expect(state.setExpression('happy')).toBe(true);
    // 推进 900ms：表情淡入完成，尚未眨眼
    let r = state.update(900);
    close(r.parameters.eyeOpenLeft ?? NaN, 0.35);
    expect(state.blinkActiveState).toBe(false);
    // 再过 100ms：倒计时归零开始眨眼，返回 1
    r = state.update(100);
    expect(state.blinkActiveState).toBe(true);
    close(r.parameters.eyeOpenLeft ?? NaN, 1);
    // 25ms：t=.25 → closeness=.5 → eye=.5
    close(state.update(25).parameters.eyeOpenLeft ?? NaN, 0.5);
    // 25ms：t=.5 → 全闭 0
    r = state.update(25);
    close(r.parameters.eyeOpenLeft ?? NaN, 0);
    close(r.parameters.eyeOpenRight ?? NaN, 0);
    close(state.update(25).parameters.eyeOpenLeft ?? NaN, 0.5);
    // 25ms：眨眼结束，返回 1，并重新排期
    r = state.update(25);
    close(r.parameters.eyeOpenLeft ?? NaN, 1);
    expect(state.blinkActiveState).toBe(false);
    // 下次眨眼倒计时 1000ms：999ms 后仍未开始
    state.update(999);
    expect(state.blinkActiveState).toBe(false);
    state.update(1);
    expect(state.blinkActiveState).toBe(true);
  });

  it('自动眨眼缺失眼睛参数时不生效；autoBlink=false 不触发', () => {
    const noEyeParams = BASE_PARAMETERS.filter(
      (def) => def.id !== 'eyeOpenLeft' && def.id !== 'eyeOpenRight',
    );
    const noEyes = new CharacterParameterState(
      makeDoc({ autoBlink: true, parameters: noEyeParams }),
      { random: () => 0 },
    );
    noEyes.update(5000);
    expect(noEyes.blinkActiveState).toBe(false);

    const disabled = new CharacterParameterState(makeDoc({ autoBlink: false }), { random: () => 0 });
    disabled.update(5000);
    expect(disabled.blinkActiveState).toBe(false);
  });

  it('物理输入读取外部覆盖之前的层值：说话不驱动物理', () => {
    const doc = makeDoc({
      autoBlink: false,
      motions: [],
      expressions: [],
      physics: [
        physicsEntry({
          inputs: [{ parameter: 'mouthOpen', weight: 1 }],
          output: 'hairSwayFront',
          stiffness: 50,
          damping: 20,
        }),
      ],
      idleMotionId: null,
    });
    const state = new CharacterParameterState(doc, { random: () => 0 });
    state.setSpeaking(true);
    for (let i = 0; i < 120; i += 1) state.update(1000 / 60);
    close(state.parameters.hairSwayFront ?? NaN, 0, 1e-3);
    expect(state.parameters.mouthOpen).toBeGreaterThan(0.1);
  });
});

describe('CharacterParameterState 动作生命周期与事件', () => {
  it('动作播放、事件触发一次、结束回落待机并恢复持久表情', () => {
    const state = new CharacterParameterState(makeDoc({ autoBlink: false }), { random: () => 0 });
    expect(state.setExpression('happy')).toBe(true);
    state.update(200); // 待机淡入完成 + happy 淡入完成
    close(state.parameters.mouthForm ?? NaN, 0.8);

    expect(state.playAction('look_around', { random: () => 0.5 })).toBe(true);
    expect(state.currentAction).toBe('look_around');
    expect(state.currentMotionId).toBe('look_around');

    // 事件 400 effect
    const events: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const result = state.update(10);
      for (const event of result.events) {
        events.push(event.type === 'effect' ? event.effect : `expr:${event.expressionId}`);
      }
    }
    expect(events).toEqual(['question']);
    // 800ms expression 事件
    for (let i = 0; i < 40; i += 1) {
      const result = state.update(10);
      for (const event of result.events) {
        events.push(event.type === 'effect' ? event.effect : `expr:${event.expressionId}`);
      }
    }
    expect(events).toEqual(['question', 'expr:surprised']);
    // 动作中表情切到 surprised，且持续作用
    state.update(100);
    expect(state.targetExpressionId).toBe('surprised');
    close(state.parameters.mouthForm ?? NaN, 0);

    // 推进到动作结束（1600ms 总长，已过约 900ms）
    for (let i = 0; i < 70; i += 1) state.update(10);
    expect(state.currentAction).toBeNull();
    expect(state.currentMotionId).toBeNull();
    // 结束后恢复持久表情 happy（重新淡入）
    state.update(200);
    close(state.parameters.mouthForm ?? NaN, 0.8);
    expect(state.activeExpressionId).toBe('happy');
    // 动作结束后事件不再触发
    for (let i = 0; i < 200; i += 1) expect(state.update(10).events).toEqual([]);
  });

  it('找不到动作返回 false 且不打断当前动作；idle 回到待机', () => {
    const state = new CharacterParameterState(makeDoc(), { random: () => 0 });
    expect(state.playAction('look_around', { random: () => 0 })).toBe(true);
    expect(state.playAction('missing')).toBe(false);
    expect(state.currentAction).toBe('look_around');
    expect(state.playAction('idle')).toBe(true);
    expect(state.currentAction).toBeNull();
    expect(state.playMotion('missing')).toBe(false);
    expect(state.playMotion('look_around')).toBe(true);
    expect(state.currentMotionId).toBe('look_around');
    expect(state.playMotion('idle')).toBe(true);
    expect(state.currentAction).toBeNull();
  });

  it('循环动作每轮重复触发事件，loopCount 到期自动结束', () => {
    const loopMotion = lookMotion({
      id: 'loop_wave',
      action: 'wave',
      durationMs: 500,
      loop: true,
      loopCount: 2,
      fadeInMs: 0,
      fadeOutMs: 100,
      tracks: [],
      events: [
        { timeMs: 0, type: 'effect', effect: 'zero' },
        { timeMs: 250, type: 'effect', effect: 'mid' },
      ],
    });
    const state = new CharacterParameterState(
      makeDoc({ autoBlink: false, motions: [idleMotion(), loopMotion] }),
      { random: () => 0 },
    );
    expect(state.playAction('wave')).toBe(true);
    const all: string[] = [];
    const collect = (ms: number, step = 50): void => {
      let elapsed = 0;
      while (elapsed < ms) {
        const dt = Math.min(step, ms - elapsed);
        for (const event of state.update(dt).events) {
          if (event.type === 'effect') all.push(event.effect);
        }
        elapsed += dt;
      }
    };
    collect(1000);
    // 两轮：每轮 zero + mid
    expect(all).toEqual(['zero', 'mid', 'zero', 'mid']);
    // 到达总时长 1000ms 后已结束
    expect(state.currentAction).toBeNull();
    collect(1000);
    expect(all).toEqual(['zero', 'mid', 'zero', 'mid']);
  });

  it('待机动作事件循环触发并可作为持久表情来源', () => {
    const idleWithEvent = idleMotion({
      events: [{ timeMs: 500, type: 'expression', expressionId: 'happy' }],
    });
    const state = new CharacterParameterState(
      makeDoc({
        autoBlink: false,
        motions: [idleWithEvent, lookMotion()],
      }),
      { random: () => 0 },
    );
    state.update(500);
    expect(state.targetExpressionId).toBe('happy');
    state.update(500);
    expect(state.targetExpressionId).toBe('happy');
  });

  it('setExpression/setEmotion 校验 id 与无匹配时清除', () => {
    const state = new CharacterParameterState(makeDoc(), { random: () => 0 });
    expect(state.setExpression('nope')).toBe(false);
    expect(state.targetExpressionId).toBeNull();
    expect(state.setExpression('surprised')).toBe(true);
    expect(state.targetExpressionId).toBe('surprised');
    expect(state.setEmotion('happy')?.id).toBe('happy');
    expect(state.targetExpressionId).toBe('happy');
    expect(state.setEmotion('sad')).toBeNull();
    expect(state.targetExpressionId).toBeNull();
    state.setExpression('happy');
    state.setEmotion(null);
    expect(state.targetExpressionId).toBeNull();
  });

  it('动作表达式事件在动作被新动作打断时清除；resetToIdle 保留持久表情，reset 全清', () => {
    const state = new CharacterParameterState(makeDoc({ autoBlink: false }), { random: () => 0 });
    state.setExpression('happy');
    state.playAction('look_around');
    state.update(900); // 触发 surprised + 动作中
    expect(state.targetExpressionId).toBe('surprised');

    // 新动作替换：旧动作表达式事件失效
    const other = lookMotion({ id: 'other', action: 'other_action', events: [], durationMs: 500 });
    state.reset();
    expect(state.targetExpressionId).toBeNull();
    expect(state.setExpression('happy')).toBe(true);
    const doc2 = makeDoc({ autoBlink: false, motions: [idleMotion(), lookMotion(), other] });
    const state2 = new CharacterParameterState(doc2, { random: () => 0 });
    state2.setExpression('happy');
    state2.playAction('look_around');
    state2.update(900);
    expect(state2.targetExpressionId).toBe('surprised');
    expect(state2.playAction('other_action')).toBe(true);
    expect(state2.targetExpressionId).toBe('happy');

    // resetToIdle 停动作保留持久表情
    state2.resetToIdle();
    expect(state2.currentAction).toBeNull();
    expect(state2.targetExpressionId).toBe('happy');

    // reset 全清
    state2.setSpeaking(true);
    state2.reset();
    expect(state2.currentAction).toBeNull();
    expect(state2.targetExpressionId).toBeNull();
    expect(state2.activeExpressionId).toBeNull();
    expect(state2.speaking).toBe(false);
    expect(state2.parameters).toEqual(state2.parameterDefaults);
  });

  it('update 首帧 delta=0 触发 action timeMs=0 事件并给出默认融合结果', () => {
    const motion = lookMotion({
      id: 'zero_action',
      action: 'zero_action',
      durationMs: 500,
      fadeInMs: 0,
      fadeOutMs: 0,
      events: [{ timeMs: 0, type: 'effect', effect: 'zero' }],
      tracks: [{ parameter: 'headAngleX', keys: [{ t: 0, value: 12 }] }],
    });
    const state = new CharacterParameterState(
      makeDoc({ autoBlink: false, motions: [idleMotion({ fadeInMs: 0 }), motion] }),
      { random: () => 0 },
    );
    state.playAction('zero_action');
    const result = state.update(0);
    expect(result.events.map((e) => (e.type === 'effect' ? e.effect : ''))).toEqual(['zero']);
    close(result.parameters.headAngleX ?? NaN, 12);
    // 已触发过的不再重复
    expect(state.update(0).events).toEqual([]);
  });

  it('evaluatePose 随参数更新（动作驱动网格变形）', () => {
    const state = new CharacterParameterState(
      makeDoc({ autoBlink: false, motions: [idleMotion({ fadeInMs: 0, tracks: [] }), lookMotion()], physics: [] }),
      { random: () => 0 },
    );
    state.update(0);
    const rest = Array.from(state.evaluatePose().meshVertices[0] ?? []);
    state.playAction('look_around');
    for (let i = 0; i < 60; i += 1) state.update(10); // 600ms → headAngleX=-30
    close(state.parameters.headAngleX ?? NaN, -30);
    const moved = Array.from(state.evaluatePose().meshVertices[0] ?? []);
    close(moved[0] ?? NaN, -20);
    expect(moved[0]).not.toBe(rest[0]);
  });
});

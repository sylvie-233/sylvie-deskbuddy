import { describe, expect, it } from 'vitest';
import type { CharacterModelDocument } from '@deskbuddy/types';
import modelJson from '../../../apps/desktop/config/demo-model/model.json';
import { AutoBlinkState, CharacterParameterState } from '../src';

function cloneDemo(): CharacterModelDocument {
  return JSON.parse(JSON.stringify(modelJson)) as CharacterModelDocument;
}

describe('AutoBlinkState 自动眨眼', () => {
  it('按固定间隔排期并输出闭合-睁开的开合曲线', () => {
    const blink = new AutoBlinkState(
      { autoBlink: true, blinkMinIntervalMs: 1000, blinkMaxIntervalMs: 1000, blinkDurationMs: 100 },
      () => 0,
    );
    expect(blink.update(900)).toBeNull();
    expect(blink.blinkActive).toBe(false);
    expect(blink.update(100)).toBe(1);
    expect(blink.blinkActive).toBe(true);
    expect(blink.update(25)).toBeCloseTo(0.5, 6);
    expect(blink.update(25)).toBe(0);
    expect(blink.update(25)).toBeCloseTo(0.5, 6);
    expect(blink.update(25)).toBe(1);
    expect(blink.blinkActive).toBe(false);
    // 重新排期 1000ms
    expect(blink.update(999)).toBeNull();
    expect(blink.update(1)).toBe(1);
  });

  it('autoBlink=false 或缺少眼睛参数时始终不眨眼', () => {
    const disabled = new AutoBlinkState({ autoBlink: false }, () => 0);
    for (let i = 0; i < 20; i += 1) expect(disabled.update(1000)).toBeNull();
    expect(disabled.blinkActive).toBe(false);

    const noEyes = new AutoBlinkState(
      { autoBlink: true, blinkMinIntervalMs: 100, blinkMaxIntervalMs: 100, blinkDurationMs: 100 },
      () => 0,
      { hasEyeParameter: false },
    );
    for (let i = 0; i < 20; i += 1) expect(noEyes.update(1000)).toBeNull();
    expect(noEyes.blinkActive).toBe(false);
  });

  it('reset 后重新开始排期', () => {
    const blink = new AutoBlinkState(
      { autoBlink: true, blinkMinIntervalMs: 1000, blinkMaxIntervalMs: 1000, blinkDurationMs: 100 },
      () => 0,
    );
    expect(blink.update(1000)).toBe(1);
    expect(blink.blinkActive).toBe(true);
    blink.reset();
    expect(blink.blinkActive).toBe(false);
    expect(blink.update(999)).toBeNull();
  });
});

describe('CharacterParameterState 参数层调试快照', () => {
  it('记录基础/待机/表情/口型各层来源与最终值', () => {
    const doc = cloneDemo();
    doc.defaults = {
      ...(doc.defaults ?? {}),
      autoBlink: false,
      blinkMinIntervalMs: 1000,
      blinkMaxIntervalMs: 1000,
      blinkDurationMs: 100,
    };
    const state = new CharacterParameterState(doc, { random: () => 0 });
    // 构造后快照即为默认值
    expect(state.layerSnapshot.base.breath).toBe(0);
    expect(state.layerSnapshot.final.breath).toBe(0);

    // 待机动作层写入 breath
    const first = state.update(100);
    expect(first.layers.idle.breath).toBeTypeOf('number');
    expect(first.layers.idle.breath).toBeGreaterThan(0);
    expect(first.layers.final.breath).toBe(first.parameters.breath);
    expect(first.layers.expression).toEqual({});
    expect(first.layers.action).toEqual({});
    expect(first.layers.mouth).toEqual({});

    // 表情层写入 mouthForm / eyeOpenLeft / eyeOpenRight
    expect(state.setExpression('happy')).toBe(true);
    const second = state.update(300);
    expect(second.layers.expression.mouthForm).toBeCloseTo(0.8, 6);
    expect(second.layers.expression.eyeOpenLeft).toBeCloseTo(0.35, 6);
    expect(second.layers.expression.eyeOpenRight).toBeCloseTo(0.35, 6);

    // 口型层写入 mouthOpen
    state.setSpeaking(true);
    const third = state.update(0);
    expect(third.layers.mouth.mouthOpen).toBe(1);
    expect(third.parameters.mouthOpen).toBe(1);
    expect(third.layers.final.mouthOpen).toBe(1);

    // 物理层记录输出参数（demo model 含 hair_sway）
    expect(third.layers.physics.hairSwayFront).toBeTypeOf('number');

    // reset 清空各层并回到默认值
    state.reset();
    expect(state.layerSnapshot.idle).toEqual({});
    expect(state.layerSnapshot.mouth).toEqual({});
    expect(state.layerSnapshot.base.breath).toBe(0);
    expect(state.layerSnapshot.final.mouthOpen).toBe(0);
  });

  it('眨眼层覆盖眼睛参数并在结束时恢复下层；被 clamp 的参数会记录', () => {
    const doc = cloneDemo();
    doc.defaults = {
      ...(doc.defaults ?? {}),
      autoBlink: true,
      blinkMinIntervalMs: 1000,
      blinkMaxIntervalMs: 1000,
      blinkDurationMs: 100,
    };
    const state = new CharacterParameterState(doc, { random: () => 0 });
    expect(state.update(1000).layers.blink.eyeOpenLeft).toBe(1);
    expect(state.blinkActiveState).toBe(true);
    const mid = state.update(50);
    expect(mid.layers.blink.eyeOpenLeft).toBe(0);
    expect(mid.layers.blink.eyeOpenRight).toBe(0);
    expect(mid.parameters.eyeOpenLeft).toBe(0);

    // 把 mouthOpen 上限改为 0.5，口型 1 会被 final clamp 并记录
    const clampedDoc = cloneDemo();
    clampedDoc.defaults = { ...(clampedDoc.defaults ?? {}), autoBlink: false };
    const mouthDef = clampedDoc.parameters.find((def) => def.id === 'mouthOpen');
    expect(mouthDef).toBeDefined();
    if (mouthDef) mouthDef.max = 0.5;
    const clampedState = new CharacterParameterState(clampedDoc, { random: () => 0 });
    clampedState.setSpeaking(true);
    const result = clampedState.update(0);
    expect(result.layers.mouth.mouthOpen).toBe(1);
    expect(result.layers.clamped).toContain('mouthOpen');
    expect(result.parameters.mouthOpen).toBe(0.5);
    expect(result.layers.final.mouthOpen).toBe(0.5);
  });
});

describe('CharacterParameterState 口型语速', () => {
  it('语速倍率只缩放口型推进，默认 1 与 core 曲线一致', () => {
    const normal = new CharacterParameterState(cloneDemo(), { random: () => 0 });
    const fast = new CharacterParameterState(cloneDemo(), { random: () => 0 });
    fast.setSpeechSpeed(2);
    normal.setSpeaking(true);
    fast.setSpeaking(true);
    expect(normal.update(0).parameters.mouthOpen).toBe(1);
    expect(fast.update(0).parameters.mouthOpen).toBe(1);
    // normal 推进 120ms 进入第二帧 0.28；fast 推进 120ms（等效 240ms）落在 120+95=215 之后第三帧 0.78
    expect(normal.update(120).parameters.mouthOpen).toBeCloseTo(0.28, 6);
    expect(fast.update(120).parameters.mouthOpen).toBeCloseTo(0.78, 6);

    fast.setSpeechSpeed(0);
    expect(fast.speechSpeedValue).toBe(1);
    fast.setSpeechSpeed(Number.NaN);
    expect(fast.speechSpeedValue).toBe(1);
  });

  it('构造选项可指定语速', () => {
    const state = new CharacterParameterState(cloneDemo(), { random: () => 0, speechSpeed: 2 });
    expect(state.speechSpeedValue).toBe(2);
  });
});

import { describe, expect, it } from 'vitest';
import type { CharacterModelDocument } from '@deskbuddy/types';
import { CharacterParameterState, compileCharacterModel } from '@deskbuddy/core';
import modelJson from '../../../apps/desktop/config/demo-model/model.json';
import {
  BLINK_DURATION_MAX_MS,
  BLINK_MAX_INTERVAL_LIMIT,
  applyBlinkDefaults,
  blinkDefaultsToFields,
  clampPreviewSpeechSpeed,
  composeManualPreview,
  createEmptyCharacterModelProject,
  createPreviewBlinkState,
  createPreviewPlayer,
  detectMissingPreviewParameters,
  resetBlinkDefaults,
  validateBlinkDefaultsFields,
} from '../src/lib';
import type { CharacterModelProject } from '../src/lib';

function cloneDemo(): CharacterModelDocument {
  return JSON.parse(JSON.stringify(modelJson)) as CharacterModelDocument;
}

function demoProject(document: CharacterModelDocument): CharacterModelProject {
  return {
    document,
    images: [],
    meta: { layers: {} },
  };
}

describe('预览设置（defaults 眨眼与缺失参数提示）', () => {
  it('解析生效眨眼字段：缺省使用 core 默认值（autoBlink 开启）', () => {
    const empty = createEmptyCharacterModelProject();
    expect(blinkDefaultsToFields(empty.document)).toEqual({
      autoBlink: true,
      blinkMinIntervalMs: 2200,
      blinkMaxIntervalMs: 5000,
      blinkDurationMs: 130,
    });
    const doc = cloneDemo();
    doc.defaults = {
      idleMotionId: 'idle',
      autoBlink: false,
      blinkMinIntervalMs: 1800,
      blinkMaxIntervalMs: 2400,
      blinkDurationMs: 200,
    };
    expect(blinkDefaultsToFields(doc)).toEqual({
      autoBlink: false,
      blinkMinIntervalMs: 1800,
      blinkMaxIntervalMs: 2400,
      blinkDurationMs: 200,
    });
  });

  it('校验眨眼字段范围、顺序与缺失眼睛参数警告', () => {
    const doc = cloneDemo();
    expect(
      validateBlinkDefaultsFields(
        { autoBlink: true, blinkMinIntervalMs: 1500, blinkMaxIntervalMs: 10000, blinkDurationMs: 60 },
        doc,
      ),
    ).toEqual({ errors: [], warnings: [] });
    const minOverMax = validateBlinkDefaultsFields(
      { autoBlink: true, blinkMinIntervalMs: 4000, blinkMaxIntervalMs: 2000, blinkDurationMs: 130 },
      doc,
    );
    expect(minOverMax.errors.some((item) => item.includes('不能大于'))).toBe(true);
    const outOfRange = validateBlinkDefaultsFields(
      {
        autoBlink: true,
        blinkMinIntervalMs: BLINK_MAX_INTERVAL_LIMIT + 1,
        blinkMaxIntervalMs: BLINK_MAX_INTERVAL_LIMIT + 2,
        blinkDurationMs: BLINK_DURATION_MAX_MS + 1,
      },
      doc,
    );
    expect(outOfRange.errors.length).toBe(3);

    const noEyes = cloneDemo();
    noEyes.parameters = noEyes.parameters.filter(
      (def) => def.id !== 'eyeOpenLeft' && def.id !== 'eyeOpenRight',
    );
    const warning = validateBlinkDefaultsFields(blinkDefaultsToFields(noEyes), noEyes);
    expect(warning.errors).toEqual([]);
    expect(warning.warnings[0]).toContain('eyeOpenLeft/eyeOpenRight');

    const noMouth = cloneDemo();
    noMouth.parameters = noMouth.parameters.filter((def) => def.id !== 'mouthOpen');
    const hints = detectMissingPreviewParameters(noMouth);
    expect(hints.some((item) => item.includes('mouthOpen'))).toBe(true);
    expect(hints.some((item) => item.includes('eyeOpenLeft'))).toBe(false);

    const oneEye = cloneDemo();
    oneEye.parameters = oneEye.parameters.filter((def) => def.id !== 'eyeOpenRight');
    expect(detectMissingPreviewParameters(oneEye).some((item) => item.includes('eyeOpenRight'))).toBe(
      true,
    );
    expect(detectMissingPreviewParameters(cloneDemo())).toEqual([]);
  });

  it('applyBlinkDefaults 保留 idleMotionId 并拦截非法字段；reset 恢复默认', () => {
    const doc = cloneDemo();
    const project = demoProject(doc);
    const applied = applyBlinkDefaults(project, {
      autoBlink: false,
      blinkMinIntervalMs: 1800.6,
      blinkMaxIntervalMs: 3000,
      blinkDurationMs: 200,
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.project.document.defaults).toEqual({
        idleMotionId: 'idle',
        autoBlink: false,
        blinkMinIntervalMs: 1801,
        blinkMaxIntervalMs: 3000,
        blinkDurationMs: 200,
      });
      const reset = resetBlinkDefaults(applied.project);
      expect(reset.ok).toBe(true);
      if (reset.ok) {
        expect(reset.fields).toEqual({
          autoBlink: true,
          blinkMinIntervalMs: 2200,
          blinkMaxIntervalMs: 5000,
          blinkDurationMs: 130,
        });
        expect(reset.project.document.defaults?.blinkMinIntervalMs).toBe(2200);
      }
    }
    const invalid = applyBlinkDefaults(project, {
      autoBlink: true,
      blinkMinIntervalMs: 10,
      blinkMaxIntervalMs: 50,
      blinkDurationMs: 10,
    });
    expect(invalid.ok).toBe(false);
  });

  it('语速倍率夹取在 0.25~3，非法值回退 1', () => {
    expect(clampPreviewSpeechSpeed(1)).toBe(1);
    expect(clampPreviewSpeechSpeed(0.1)).toBe(0.25);
    expect(clampPreviewSpeechSpeed(99)).toBe(3);
    expect(clampPreviewSpeechSpeed(Number.NaN)).toBe(1);
  });
});

describe('自动眨眼预览与手动参数层合成', () => {
  it('createPreviewBlinkState 与 defaults 同源；缺眼睛参数时不眨眼', () => {
    const doc = cloneDemo();
    doc.defaults = {
      ...(doc.defaults ?? {}),
      autoBlink: true,
      blinkMinIntervalMs: 1000,
      blinkMaxIntervalMs: 1000,
      blinkDurationMs: 100,
    };
    const blink = createPreviewBlinkState(doc, () => 0);
    expect(blink.update(900)).toBeNull();
    expect(blink.update(100)).toBe(1);
    expect(blink.blinkActive).toBe(true);
    expect(blink.update(50)).toBe(0);
    expect(blink.update(50)).toBe(1);
    expect(blink.blinkActive).toBe(false);

    const disabledDoc = cloneDemo();
    disabledDoc.defaults = { ...(disabledDoc.defaults ?? {}), autoBlink: false };
    const disabled = createPreviewBlinkState(disabledDoc, () => 0);
    for (let i = 0; i < 10; i += 1) expect(disabled.update(1000)).toBeNull();

    const noEyes = cloneDemo();
    noEyes.parameters = noEyes.parameters.filter(
      (def) => def.id !== 'eyeOpenLeft' && def.id !== 'eyeOpenRight',
    );
    noEyes.defaults = {
      ...(noEyes.defaults ?? {}),
      autoBlink: true,
      blinkMinIntervalMs: 100,
      blinkMaxIntervalMs: 100,
      blinkDurationMs: 100,
    };
    const noEyeBlink = createPreviewBlinkState(noEyes, () => 0);
    for (let i = 0; i < 10; i += 1) expect(noEyeBlink.update(1000)).toBeNull();
  });

  it('基础/滑杆 → 表情 → 暂停动作 → 口型 → 眨眼层合成及来源记录', () => {
    const doc = cloneDemo();
    const compiled = compileCharacterModel(doc);
    const composed = composeManualPreview(
      doc,
      compiled,
      { headAngleX: 12, mouthOpen: 5 },
      {
        expressionId: 'surprised',
        motionId: 'look_around',
        motionTimeMs: 300,
        mouthOpenness: 0.5,
        eyeOpenness: 0.25,
      },
    );
    // 基础层滑杆越界先按参数范围夹取
    expect(composed.layers.base.headAngleX).toBe(12);
    expect(composed.layers.base.mouthOpen).toBe(1);
    // 表情 surprised: mouthOpen 0.7 override、mouthForm 0.9 等
    expect(composed.layers.expression.mouthOpen).toBeCloseTo(0.7, 6);
    // 动作 look_around t=300: headAngleX easeInOut 0→-25 的半程 = -12.5；mouthOpen add 0.2 → 0.9
    expect(composed.layers.action.headAngleX).toBeCloseTo(-12.5, 5);
    expect(composed.layers.action.mouthOpen).toBeCloseTo(0.9, 6);
    expect(composed.parameters.headAngleX).toBeCloseTo(-12.5, 5);
    // 口型层与眨眼层位于动作之上
    expect(composed.layers.mouth.mouthOpen).toBe(0.5);
    expect(composed.layers.blink.eyeOpenLeft).toBe(0.25);
    expect(composed.layers.blink.eyeOpenRight).toBe(0.25);
    expect(composed.parameters.mouthOpen).toBe(0.5);
    expect(composed.parameters.eyeOpenLeft).toBe(0.25);
    expect(composed.layers.final.mouthOpen).toBe(0.5);
    expect(composed.layers.clamped).toEqual([]);
    // 未指定口型/眨眼时恢复下层
    const noOverrides = composeManualPreview(doc, compiled, {}, {
      expressionId: 'surprised',
      motionId: 'look_around',
      motionTimeMs: 300,
    });
    expect(noOverrides.layers.mouth).toEqual({});
    expect(noOverrides.layers.blink).toEqual({});
    expect(noOverrides.parameters.mouthOpen).toBeCloseTo(0.9, 6);
    // surprised 表情把眼睛设为 1（睁大）；未眨眼时恢复表情层值
    expect(noOverrides.parameters.eyeOpenLeft).toBe(1);
  });

  it('手动预览层合成与 core CharacterParameterState 运行时口径一致', () => {
    const doc = cloneDemo();
    doc.defaults = { ...(doc.defaults ?? {}), autoBlink: false };
    doc.motions = doc.motions.filter((motion) => motion.id !== 'idle');
    doc.physics = [];
    if (doc.defaults) delete doc.defaults.idleMotionId;
    const state = new CharacterParameterState(doc, { random: () => 0 });
    expect(state.setExpression('surprised')).toBe(true);
    expect(state.playMotion('look_around')).toBe(true);
    const runtime = state.update(300);
    const composed = composeManualPreview(doc, compileCharacterModel(doc), {}, {
      expressionId: 'surprised',
      motionId: 'look_around',
      motionTimeMs: 300,
    });
    for (const def of doc.parameters) {
      expect(composed.parameters[def.id]).toBeCloseTo(runtime.parameters[def.id] ?? 0, 5);
      expect(composed.layers.final[def.id]).toBeCloseTo(runtime.layers.final[def.id] ?? 0, 5);
    }
    expect(composed.layers.expression.mouthOpen).toBeCloseTo(
      runtime.layers.expression.mouthOpen ?? NaN,
      6,
    );
    expect(composed.layers.action.mouthOpen).toBeCloseTo(runtime.layers.action.mouthOpen ?? NaN, 6);
  });

  it('物理输出层与 clamp 记录；缺省参数时跳过对应层', () => {
    const doc = cloneDemo();
    const compiled = compileCharacterModel(doc);
    const composed = composeManualPreview(doc, compiled, {}, {
      physicsOutput: { hairSwayFront: 5, unknownParam: 1 },
    });
    expect(composed.layers.physics).toEqual({ hairSwayFront: 5 });
    expect(composed.parameters.hairSwayFront).toBe(1);
    expect(composed.layers.final.hairSwayFront).toBe(1);
    expect(composed.layers.clamped).toContain('hairSwayFront');

    const clampedMouth = cloneDemo();
    const mouthDef = clampedMouth.parameters.find((def) => def.id === 'mouthOpen');
    expect(mouthDef).toBeDefined();
    if (mouthDef) mouthDef.max = 0.5;
    const clampedComposed = composeManualPreview(clampedMouth, compileCharacterModel(clampedMouth), {}, {
      mouthOpenness: 1,
    });
    expect(clampedComposed.layers.mouth.mouthOpen).toBe(1);
    expect(clampedComposed.parameters.mouthOpen).toBe(0.5);
    expect(clampedComposed.layers.clamped).toContain('mouthOpen');

    const missing = cloneDemo();
    missing.parameters = missing.parameters.filter(
      (def) => def.id !== 'mouthOpen' && def.id !== 'eyeOpenLeft' && def.id !== 'eyeOpenRight',
    );
    const missingComposed = composeManualPreview(missing, compileCharacterModel(missing), {}, {
      mouthOpenness: 0.5,
      eyeOpenness: 0.5,
    });
    expect(missingComposed.layers.mouth).toEqual({});
    expect(missingComposed.layers.blink).toEqual({});
  });
});

describe('CharacterPreviewPlayer 口型语速、眨眼与层快照', () => {
  it('播放器手动设置语速后口型推进缩放，并暴露 core 层快照', () => {
    const doc = cloneDemo();
    doc.defaults = { ...(doc.defaults ?? {}), autoBlink: false };
    const player = createPreviewPlayer(doc, { random: () => 0 });
    expect(player.layers.base.mouthOpen).toBe(0);
    player.setSpeaking(true);
    const first = player.update(0);
    expect(first.parameters.mouthOpen).toBe(1);
    expect(first.layers.mouth.mouthOpen).toBe(1);
    expect(first.layers.final.mouthOpen).toBe(1);
    player.setSpeechSpeed(2);
    expect(player.speechSpeed).toBe(2);
    const second = player.update(120);
    expect(second.parameters.mouthOpen).toBeCloseTo(0.78, 6);
    expect(second.layers.mouth.mouthOpen).toBeCloseTo(0.78, 6);
    // 待机动作层由 core 记录
    expect(first.layers.idle.breath).toBeTypeOf('number');
  });

  it('播放器自动眨眼层覆盖眼睛参数', () => {
    const doc = cloneDemo();
    doc.defaults = {
      ...(doc.defaults ?? {}),
      autoBlink: true,
      blinkMinIntervalMs: 1000,
      blinkMaxIntervalMs: 1000,
      blinkDurationMs: 100,
    };
    const player = createPreviewPlayer(doc, { random: () => 0 });
    player.update(1000);
    expect(player.blinkActive).toBe(true);
    const closed = player.update(50);
    expect(closed.layers.blink.eyeOpenLeft).toBe(0);
    expect(closed.layers.blink.eyeOpenRight).toBe(0);
    expect(closed.parameters.eyeOpenLeft).toBe(0);
  });
});

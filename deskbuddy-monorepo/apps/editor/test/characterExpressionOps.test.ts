import { describe, expect, it } from 'vitest';
import { ExpressionMixer } from '@deskbuddy/core';
import type { CharacterExpression, CharacterMotion } from '@deskbuddy/types';
import {
  addExpressionParameter,
  captureExpressionParameters,
  computeExpressionLayer,
  createEmptyCharacterModelProject,
  createExpression,
  deleteExpression,
  duplicateExpression,
  expressionToFields,
  fieldsToExpression,
  getExpressionReferences,
  listExpressionParameterRows,
  removeExpressionParameter,
  setExpressionParameter,
  updateExpression,
  validateExpressionFields,
  type CharacterModelProject,
  type ExpressionFields,
} from '../src/lib';

function makeProject(): CharacterModelProject {
  const project = createEmptyCharacterModelProject();
  project.document.parameters = [
    { id: 'mouthOpen', label: '张嘴', min: 0, max: 1, default: 0, standard: true },
    { id: 'mouthForm', label: '嘴型', min: -1, max: 1, default: 0, standard: true },
    { id: 'eyeOpenLeft', label: '左眼开合', min: 0, max: 1, default: 1, standard: true },
  ];
  return project;
}

function withMotionEvent(project: CharacterModelProject, expressionId: string): CharacterModelProject {
  const motion: CharacterMotion = {
    id: 'wave',
    name: '挥手',
    action: 'wave',
    durationMs: 1000,
    loop: false,
    tracks: [],
    events: [
      { timeMs: 200, type: 'effect', effect: 'sparkle' },
      { timeMs: 500, type: 'expression', expressionId },
    ],
  };
  return { ...project, document: { ...project.document, motions: [motion] } };
}

describe('表情编辑纯逻辑 (E-17)', () => {
  it('创建表情：自动 id/名称与默认参数，缺参数模型报错', () => {
    const project = makeProject();
    const created = createExpression(project);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.expression.id).toBe('expr_1');
    expect(created.expression.name).toBe('表情 1');
    expect(created.expression.mode).toBe('override');
    expect(created.expression.parameters).toEqual({ mouthOpen: 0 });
    expect(created.project.document.expressions).toHaveLength(1);

    const second = createExpression(created.project);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.expression.id).toBe('expr_2');

    const empty = createEmptyCharacterModelProject();
    const failed = createExpression(empty);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error).toContain('参数');
  });

  it('创建表情：显式参数校验越界/未声明/非法 id 与重复情绪 warning', () => {
    const project = makeProject();
    const ok = createExpression(project, {
      id: 'happy',
      emotion: 'happy',
      mode: 'add',
      parameters: { mouthForm: 0.8 },
    });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.expression.emotion).toBe('happy');
    expect(ok.expression.mode).toBe('add');

    const duplicateEmotion = createExpression(ok.project, {
      id: 'smile',
      emotion: 'happy',
      parameters: { mouthForm: 0.5 },
    });
    expect(duplicateEmotion.ok).toBe(true);
    if (duplicateEmotion.ok) {
      expect(duplicateEmotion.warnings.some((item) => item.includes('happy'))).toBe(true);
    }

    const outOfRange = createExpression(project, { parameters: { mouthOpen: 2 } });
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) expect(outOfRange.error).toContain('超出范围');

    const unknown = createExpression(project, { parameters: { nope: 1 } });
    expect(unknown.ok).toBe(false);

    const badId = createExpression(project, { id: '1bad', parameters: { mouthOpen: 0.5 } });
    expect(badId.ok).toBe(true);
    if (badId.ok) expect(badId.expression.id).toBe('bad');
  });

  it('字段校验覆盖 id/情绪/参数/淡入淡出/mode', () => {
    const project = makeProject();
    const base: ExpressionFields = {
      id: 'ok',
      name: '微笑',
      emotion: 'happy',
      mode: 'override',
      fadeInMs: 150,
      fadeOutMs: 200,
      parameters: { mouthOpen: 0.5 },
    };
    expect(validateExpressionFields(base, project.document).errors).toEqual([]);
    expect(
      validateExpressionFields({ ...base, emotion: 'angry' as ExpressionFields['emotion'] }, project.document).errors,
    ).toHaveLength(1);
    expect(validateExpressionFields({ ...base, fadeInMs: -1 }, project.document).errors[0]).toContain('淡入');
    expect(validateExpressionFields({ ...base, fadeOutMs: 6000 }, project.document).errors[0]).toContain('淡出');
    expect(validateExpressionFields({ ...base, parameters: {} }, project.document).errors[0]).toContain('至少');
    expect(validateExpressionFields({ ...base, parameters: { mouthForm: -2 } }, project.document).errors[0]).toContain('超出范围');
    expect(validateExpressionFields({ ...base, parameters: { ghost: 0 } }, project.document).errors[0]).toContain('未在模型');
    expect(validateExpressionFields({ ...base, id: '' }, project.document).errors[0]).toContain('不能为空');

    const existing: CharacterExpression = {
      id: 'taken',
      parameters: { mouthOpen: 0 },
    };
    const withExisting = { ...project, document: { ...project.document, expressions: [existing] } };
    expect(validateExpressionFields({ ...base, id: 'taken' }, withExisting.document).errors[0]).toContain('相同 id');
    expect(validateExpressionFields({ ...base, id: 'taken' }, withExisting.document, { ignoreId: 'taken' }).errors).toEqual([]);
  });

  it('字段与表情互转省略空 name/emotion 并保留默认淡入淡出', () => {
    const expression: CharacterExpression = {
      id: 'happy',
      name: '开心',
      emotion: 'happy',
      parameters: { mouthOpen: 0.6 },
    };
    const fields = expressionToFields(expression);
    expect(fields).toMatchObject({ name: '开心', emotion: 'happy', mode: 'override', fadeInMs: 150, fadeOutMs: 200 });
    expect(fieldsToExpression({ ...fields, name: '  ', emotion: '' })).toEqual({
      id: 'happy',
      parameters: { mouthOpen: 0.6 },
      mode: 'override',
      fadeInMs: 150,
      fadeOutMs: 200,
    });
  });

  it('更新表情：校对错误，改名联动动作事件引用', () => {
    let project = makeProject();
    const created = createExpression(project, { id: 'happy', parameters: { mouthOpen: 0.5 } });
    if (!created.ok) throw new Error(created.error);
    project = withMotionEvent(created.project, 'happy');
    const fields = expressionToFields(created.expression);
    const updated = updateExpression(project, 'happy', { ...fields, id: 'joy', name: '喜悦', mode: 'add' });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.updatedEventRefs).toBe(1);
    expect(updated.project.document.expressions[0]?.id).toBe('joy');
    expect(updated.project.document.motions[0]?.events?.[1]).toMatchObject({
      type: 'expression',
      expressionId: 'joy',
    });

    const failed = updateExpression(project, 'happy', { ...fields, parameters: {} });
    expect(failed.ok).toBe(false);
    const missing = updateExpression(project, 'nope', fields);
    expect(missing.ok).toBe(false);
  });

  it('删除表情：被引用需确认并联动清理事件；复制生成唯一 id', () => {
    const project = makeProject();
    const created = createExpression(project, { id: 'happy', parameters: { mouthOpen: 0.5 } });
    if (!created.ok) throw new Error(created.error);
    const referenced = withMotionEvent(created.project, 'happy');
    expect(getExpressionReferences(referenced.document, 'happy').motionEvents).toHaveLength(1);

    const blocked = deleteExpression(referenced, 'happy');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.needsCleanup).toBe(true);

    const cleaned = deleteExpression(referenced, 'happy', { cleanup: true });
    expect(cleaned.ok).toBe(true);
    if (!cleaned.ok) return;
    expect(cleaned.removedEvents).toBe(1);
    expect(cleaned.project.document.expressions).toEqual([]);
    expect(cleaned.project.document.motions[0]?.events).toEqual([
      { timeMs: 200, type: 'effect', effect: 'sparkle' },
    ]);

    const copy = duplicateExpression(created.project, 'happy');
    expect(copy.ok).toBe(true);
    if (copy.ok) {
      expect(copy.expression.id).toBe('happy_copy');
      expect(copy.project.document.expressions).toHaveLength(2);
      expect(copy.expression.parameters).not.toBe(created.expression.parameters);
    }
    expect(duplicateExpression(created.project, 'nope').ok).toBe(false);
  });

  it('参数表增删改与范围校验，至少保留一个参数', () => {
    const project = makeProject();
    const created = createExpression(project, { id: 'happy', parameters: { mouthOpen: 0.5 } });
    if (!created.ok) throw new Error(created.error);
    let current = created.project;

    const added = addExpressionParameter(current, 'happy', 'eyeOpenLeft');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    current = added.project;
    expect(current.document.expressions[0]?.parameters).toEqual({ mouthOpen: 0.5, eyeOpenLeft: 1 });
    expect(addExpressionParameter(current, 'happy', 'eyeOpenLeft').ok).toBe(false);
    expect(addExpressionParameter(current, 'happy', 'ghost').ok).toBe(false);

    const changed = setExpressionParameter(current, 'happy', 'mouthForm', 0.4);
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    current = changed.project;
    expect(current.document.expressions[0]?.parameters.mouthForm).toBe(0.4);
    expect(setExpressionParameter(current, 'happy', 'mouthOpen', 5).ok).toBe(false);
    expect(setExpressionParameter(current, 'happy', 'ghost', 0).ok).toBe(false);

    const rows = listExpressionParameterRows(current.document, current.document.expressions[0]);
    expect(rows.map((row) => row.id)).toEqual(['mouthOpen', 'mouthForm', 'eyeOpenLeft']);
    expect(rows.every((row) => row.inRange)).toBe(true);

    const removed = removeExpressionParameter(current, 'happy', 'mouthForm');
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.project.document.expressions[0]?.parameters).toEqual({ mouthOpen: 0.5, eyeOpenLeft: 1 });

    let last = removeExpressionParameter(removed.project, 'happy', 'eyeOpenLeft');
    if (!last.ok) throw new Error(last.error);
    last = removeExpressionParameter(last.project, 'happy', 'mouthOpen');
    expect(last.ok).toBe(false);
  });

  it('从当前参数滑杆捕获并按范围夹取；无覆盖值报错', () => {
    const project = makeProject();
    expect(captureExpressionParameters(project.document, {})).toMatchObject({ ok: false });
    const captured = captureExpressionParameters(project.document, {
      mouthOpen: 0.55555,
      eyeOpenLeft: 9,
      unknown: 1,
    });
    expect(captured).toEqual({
      ok: true,
      parameters: { mouthOpen: 0.5556, eyeOpenLeft: 1 },
    });
  });

  it('预览混合与 core expressionMixer / applyExpressionParameters 一致（override/add/夹取）', () => {
    const project = makeProject();
    const expression: CharacterExpression = {
      id: 'happy',
      name: '开心',
      mode: 'override',
      parameters: { mouthOpen: 1, mouthForm: 0.8, eyeOpenLeft: 0.35 },
      fadeInMs: 200,
      fadeOutMs: 100,
    };
    const base = { mouthOpen: 0.2, mouthForm: -1, eyeOpenLeft: 1 };
    const atHalf = computeExpressionLayer(project.document, expression, base, 0.5);
    expect(atHalf.mouthOpen).toBeCloseTo(0.6, 6);
    expect(atHalf.mouthForm).toBeCloseTo(-0.1, 6);
    expect(atHalf.eyeOpenLeft).toBeCloseTo(0.675, 6);

    const mixer = new ExpressionMixer();
    mixer.setTarget(expression);
    mixer.update(100);
    expect(mixer.activeExpression?.weight).toBeCloseTo(0.5, 6);
    const mixed = computeExpressionLayer(project.document, expression, base, mixer.activeExpression?.weight ?? 0);
    expect(mixed).toEqual(atHalf);

    const additive = computeExpressionLayer(
      project.document,
      { ...expression, mode: 'add', parameters: { mouthOpen: 0.9, mouthForm: -1.5 } },
      base,
      1,
    );
    expect(additive.mouthOpen).toBe(1);
    expect(additive.mouthForm).toBe(-1);
  });
});

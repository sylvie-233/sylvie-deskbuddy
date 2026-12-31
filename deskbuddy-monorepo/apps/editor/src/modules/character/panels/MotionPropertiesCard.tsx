'use client';

import { useEffect, useState } from 'react';
import type {
  CharacterModelDocument,
  CharacterMotion,
  CharacterMotionEvent,
} from '@deskbuddy/types';
import {
  AFFINITY_LEVELS,
  EVENT_LABEL_TEXT,
  KNOWN_EFFECT_NAMES,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PERFORMANCE_EVENTS,
  addMotionEvent,
  deleteMotion,
  describeMotionEvent,
  getMotionReferences,
  listActionOptions,
  motionToMetadataFields,
  motionToTagFields,
  removeMotionEvent,
  setIdleMotion,
  updateMotionEvent,
  updateMotionMetadata,
  updateMotionTags,
  validateMotionDraft,
  validateMotionMetadataFields,
} from '../../../lib';
import type { MotionMetadataFields, MotionTagFields } from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

interface MotionDraft {
  id: string;
  name: string;
  action: string;
  durationMs: string;
  loop: boolean;
  loopCount: string;
  weight: string;
  fadeInMs: string;
  fadeOutMs: string;
}

function buildDraft(motion: CharacterMotion): MotionDraft {
  const fields = motionToMetadataFields(motion);
  return {
    id: fields.id,
    name: fields.name,
    action: fields.action,
    durationMs: String(fields.durationMs),
    loop: fields.loop,
    loopCount: String(fields.loopCount),
    weight: String(fields.weight),
    fadeInMs: String(fields.fadeInMs),
    fadeOutMs: String(fields.fadeOutMs),
  };
}

function parseDraftNumber(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return Number.NaN;
  return Number(trimmed);
}

function formatTime(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

/** 事件行：时间/类型/目标编辑与删除（修改后自动重排，行按字段重挂载保持草稿同步） */
function MotionEventRow({
  document,
  motionId,
  durationMs,
  index,
  event,
}: {
  document: CharacterModelDocument;
  motionId: string;
  durationMs: number;
  index: number;
  event: CharacterMotionEvent;
}) {
  const updateProject = useEditorStore((state) => state.updateProject);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);
  const [timeText, setTimeText] = useState(String(event.timeMs));
  const [effectText, setEffectText] = useState(event.type === 'effect' ? event.effect : '');
  const [error, setError] = useState<string | null>(null);

  const commitPatch = (patch: Parameters<typeof updateMotionEvent>[3], message: string) => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = updateMotionEvent(latestModel, motionId, index, patch);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setError(null);
    setStatusMessage(result.warnings[0] ?? message);
  };

  const commitTime = () => {
    if (timeText.trim() === String(event.timeMs)) return;
    const value = parseDraftNumber(timeText);
    if (!Number.isFinite(value)) {
      setError('时间必须是有限数字');
      return;
    }
    commitPatch({ timeMs: value }, `事件时间已改为 ${formatTime(Math.round(value))}`);
  };

  const commitEffect = () => {
    if (event.type !== 'effect') return;
    const trimmed = effectText.trim();
    if (trimmed === event.effect) return;
    commitPatch({ effect: trimmed }, `事件特效已改为「${trimmed}」`);
  };

  const handleTypeChange = (nextType: 'effect' | 'expression') => {
    if (nextType === event.type) return;
    if (nextType === 'effect') {
      const defaultEffect = event.type === 'effect' ? event.effect : KNOWN_EFFECT_NAMES[0] ?? 'sparkle';
      commitPatch({ type: 'effect', effect: defaultEffect }, `事件已切换为特效「${defaultEffect}」`);
      return;
    }
    const firstExpression = document.expressions[0];
    if (!firstExpression) {
      setError('模型尚未定义表情，无法添加表情事件');
      return;
    }
    commitPatch(
      { type: 'expression', expressionId: firstExpression.id },
      `事件已切换为表情「${firstExpression.name || firstExpression.id}」`,
    );
  };

  const handleExpressionChange = (expressionId: string) => {
    commitPatch({ expressionId }, '事件表情已更新');
  };

  const handleDelete = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = removeMotionEvent(latestModel, motionId, index);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage(`已删除事件「${describeMotionEvent(document, event)}」`);
  };

  return (
    <li className="char-motion-event">
      <div className="char-motion-event__row">
        <input
          className="input char-motion-event__time"
          type="number"
          min={0}
          max={durationMs}
          step={10}
          value={timeText}
          aria-label="事件时间（毫秒）"
          onChange={(inputEvent) => {
            setTimeText(inputEvent.target.value);
            setError(null);
          }}
          onBlur={commitTime}
          onKeyDown={(keyEvent) => {
            if (keyEvent.key === 'Enter') commitTime();
          }}
        />
        <select
          className="select char-motion-event__type"
          value={event.type}
          aria-label="事件类型"
          onChange={(selectEvent) => handleTypeChange(selectEvent.target.value as 'effect' | 'expression')}
        >
          <option value="effect">特效</option>
          <option value="expression">表情</option>
        </select>
        {event.type === 'effect' ? (
          <>
            <input
              className="input char-motion-event__target"
              list="motion-effect-options"
              value={effectText}
              spellCheck={false}
              aria-label="特效名"
              onChange={(inputEvent) => {
                setEffectText(inputEvent.target.value);
                setError(null);
              }}
              onBlur={commitEffect}
              onKeyDown={(keyEvent) => {
                if (keyEvent.key === 'Enter') commitEffect();
              }}
            />
            {!KNOWN_EFFECT_NAMES.includes(event.effect) ? (
              <span className="char-tag char-tag--warn">未识别</span>
            ) : null}
          </>
        ) : (
          <select
            className="select char-motion-event__target"
            value={event.expressionId}
            aria-label="表情"
            onChange={(selectEvent) => handleExpressionChange(selectEvent.target.value)}
          >
            {document.expressions.some((expression) => expression.id === event.expressionId) ? null : (
              <option value={event.expressionId}>（缺失）{event.expressionId}</option>
            )}
            {document.expressions.map((expression) => (
              <option key={expression.id} value={expression.id}>
                {expression.name || expression.id}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="btn btn-xs btn-danger-text"
          onClick={handleDelete}
          title="删除事件"
        >
          删除
        </button>
      </div>
      <div className="char-motion-event__meta">
        <span>{describeMotionEvent(document, event)}</span>
        {error ? (
          <span className="char-field__error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** 选中动作属性：元数据编辑（时长清理确认）、待机指定、标签、校验与事件编辑 */
export default function MotionPropertiesCard() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const updateProject = useEditorStore((state) => state.updateProject);
  const activeMotionId = useCharacterUiStore((state) => state.activeMotionId);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const document = project.characterModel.document;
  const motionId = selection.kind === 'motion' ? selection.id : activeMotionId;
  const motion = motionId ? document.motions.find((item) => item.id === motionId) : undefined;
  const syncKey = motion ? JSON.stringify(motionToMetadataFields(motion)) : 'missing';

  const [draft, setDraft] = useState<MotionDraft>(() =>
    motion ? buildDraft(motion) : { id: '', name: '', action: '', durationMs: '1000', loop: false, loopCount: '1', weight: '10', fadeInMs: '0', fadeOutMs: '0' },
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [cleanupConfirmed, setCleanupConfirmed] = useState(false);
  const [addTime, setAddTime] = useState('0');
  const [addType, setAddType] = useState<'effect' | 'expression'>('effect');
  const [addEffect, setAddEffect] = useState(KNOWN_EFFECT_NAMES[0] ?? 'sparkle');
  const [addExpression, setAddExpression] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.motions.find((item) => item.id === motionId);
    if (!latest) return;
    setDraft(buildDraft(latest));
    setFormError(null);
    setCleanupConfirmed(false);
  }, [syncKey, motionId]);

  if (!motion) {
    return (
      <section className="char-card" aria-label="动作属性">
        <div className="char-card__head">
          <h3 className="char-card__title">动作属性</h3>
        </div>
        <p className="char-muted">请选择或新建一个动作进行编辑。</p>
      </section>
    );
  }

  const currentDraft = buildDraft(motion);
  const fields: MotionMetadataFields = {
    id: draft.id.trim(),
    name: draft.name.trim(),
    action: draft.action.trim(),
    durationMs: parseDraftNumber(draft.durationMs),
    loop: draft.loop,
    loopCount: parseDraftNumber(draft.loopCount),
    weight: parseDraftNumber(draft.weight),
    fadeInMs: parseDraftNumber(draft.fadeInMs),
    fadeOutMs: parseDraftNumber(draft.fadeOutMs),
  };
  const metadataValidation = validateMotionMetadataFields(fields, document.motions, {
    ignoreId: motion.id,
  });
  const liveErrors = metadataValidation.errors;
  const liveWarnings = metadataValidation.warnings;
  const dirty =
    draft.id !== currentDraft.id ||
    draft.name !== currentDraft.name ||
    draft.action !== currentDraft.action ||
    draft.durationMs !== currentDraft.durationMs ||
    draft.loop !== currentDraft.loop ||
    draft.loopCount !== currentDraft.loopCount ||
    draft.weight !== currentDraft.weight ||
    draft.fadeInMs !== currentDraft.fadeInMs ||
    draft.fadeOutMs !== currentDraft.fadeOutMs;

  const nextDuration = Math.round(fields.durationMs);
  const pendingKeyCount = Number.isFinite(nextDuration)
    ? motion.tracks.reduce(
        (sum, track) => sum + track.keys.filter((key) => key.t > nextDuration).length,
        0,
      )
    : 0;
  const pendingEventCount = Number.isFinite(nextDuration)
    ? (motion.events ?? []).filter((event) => event.timeMs > nextDuration).length
    : 0;
  const needsCleanup = pendingKeyCount > 0 || pendingEventCount > 0;

  const refs = getMotionReferences(document, motion.id);
  const draftValidation = validateMotionDraft(motion, document);
  const actionOptions = listActionOptions(document);
  const tagFields = motionToTagFields(motion);
  const explicitIdle = document.defaults?.idleMotionId === motion.id;
  const effectiveIdleMotion = refs.isEffectiveIdle
    ? motion
    : (() => {
        const configured = document.defaults?.idleMotionId
          ? document.motions.find((item) => item.id === document.defaults?.idleMotionId)
          : undefined;
        return configured ?? document.motions.find((item) => item.action === 'idle');
      })();
  const events = motion.events ?? [];
  const effectiveAddExpression = document.expressions.some((expression) => expression.id === addExpression)
    ? addExpression
    : document.expressions[0]?.id ?? '';

  const resetDraft = () => {
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.motions.find((item) => item.id === motion.id);
    if (latest) setDraft(buildDraft(latest));
    setFormError(null);
    setCleanupConfirmed(false);
  };

  const handleApply = () => {
    if (!dirty || liveErrors.length > 0) return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const current = latestModel.document.motions.find((item) => item.id === motion.id);
    if (!current) {
      setFormError('动作已不存在');
      return;
    }
    const result = updateMotionMetadata(latestModel, current.id, fields, {
      cleanup: cleanupConfirmed,
    });
    if (!result.ok) {
      setFormError(result.error);
      if (result.needsCleanup) setCleanupConfirmed(false);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const ui = useCharacterUiStore.getState();
    const renamed = result.renamedFrom !== undefined;
    if (renamed) {
      select({ kind: 'motion', id: result.motion.id });
      if (ui.activeMotionId === current.id) ui.setActiveMotionId(result.motion.id);
    }
    setFormError(null);
    setCleanupConfirmed(false);
    const warningText = result.warnings.length > 0 ? `：${result.warnings.join('；')}` : '';
    setStatusMessage(
      renamed
        ? `已保存动作并重命名为「${result.motion.id}」${warningText}`
        : `已保存动作「${result.motion.name || result.motion.id}」${warningText}`,
    );
  };

  const handleDelete = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const latestDoc = latestModel.document;
    const current = latestDoc.motions.find((item) => item.id === motion.id);
    if (!current) return;
    const latestRefs = getMotionReferences(latestDoc, current.id);
    const name = current.name || current.id;
    const parts: string[] = [];
    if (latestRefs.isEffectiveIdle) parts.push('当前待机指定');
    if (latestRefs.sameActionMotions.length > 0) parts.push(`同 action 的 ${latestRefs.sameActionMotions.length} 个动作`);
    if (current.tracks.length > 0) parts.push(`${current.tracks.length} 条轨道`);
    const eventCount = current.events?.length ?? 0;
    if (eventCount > 0) parts.push(`${eventCount} 个事件`);
    const message = `删除动作「${name}」(${current.id})？${parts.length > 0 ? `将同时移除 ${parts.join('、')}。` : ''}${
      latestRefs.isEffectiveIdle ? '删除后待机动作会回退到其它 action="idle" 的动作（若有）。' : ''
    }`;
    if (!window.confirm(message)) return;
    const result = deleteMotion(latestModel, current.id);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const ui = useCharacterUiStore.getState();
    if (ui.activeMotionId === current.id) ui.setActiveMotionId(null);
    select({ kind: null, id: null });
    const idleNote = result.wasIdleMotion
      ? result.nextIdleMotionId
        ? `；待机动作回退为「${result.nextIdleMotionId}」`
        : '；当前没有待机动作'
      : '';
    setStatusMessage(`已删除动作「${name}」${idleNote}`);
  };

  const handleToggleIdle = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = setIdleMotion(latestModel, explicitIdle ? null : motion.id);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const warningText = result.warnings.length > 0 ? `：${result.warnings.join('；')}` : '';
    setStatusMessage(
      explicitIdle
        ? `已取消待机指定，当前待机动作：${result.effectiveIdleMotionId ?? '无'}${warningText}`
        : `已将「${motion.name || motion.id}」指定为待机动作${warningText}`,
    );
  };

  const applyTags = (nextTags: MotionTagFields) => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = updateMotionTags(latestModel, motion.id, nextTags);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
  };

  const toggleMood = (mood: (typeof MOOD_LABELS)[number]) => {
    applyTags({
      ...tagFields,
      moods: tagFields.moods.includes(mood)
        ? tagFields.moods.filter((item) => item !== mood)
        : [...tagFields.moods, mood],
    });
  };

  const toggleTagEvent = (event: (typeof PERFORMANCE_EVENTS)[number]) => {
    applyTags({
      ...tagFields,
      events: tagFields.events.includes(event)
        ? tagFields.events.filter((item) => item !== event)
        : [...tagFields.events, event],
    });
  };

  const handleAddEvent = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const timeMs = parseDraftNumber(addTime);
    if (!Number.isFinite(timeMs)) {
      setAddError('事件时间必须是有限数字');
      return;
    }
    const input: CharacterMotionEvent =
      addType === 'effect'
        ? { timeMs, type: 'effect', effect: addEffect.trim() }
        : { timeMs, type: 'expression', expressionId: effectiveAddExpression };
    const result = addMotionEvent(latestModel, motion.id, input);
    if (!result.ok) {
      setAddError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setAddError(null);
    setStatusMessage(
      result.warnings[0] ?? `已添加事件「${describeMotionEvent(latestModel.document, result.event)}」`,
    );
  };

  return (
    <>
      <section className="char-card" aria-label="动作属性">
        <div className="char-card__head">
          <h3 className="char-card__title">动作属性</h3>
          <div className="char-card__actions">
            <button
              type="button"
              className="btn btn-xs"
              onClick={handleToggleIdle}
              title="指定或取消 defaults.idleMotionId（待机动作）"
            >
              {explicitIdle ? '取消待机指定' : '设为待机'}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-danger-text"
              onClick={handleDelete}
              title="删除动作（轨道与事件一并移除）"
            >
              删除
            </button>
          </div>
        </div>

        <div className="char-form">
          <div className="char-field-grid">
            <label className="char-field">
              <span className="char-field__label">动作 ID（唯一）</span>
              <input
                className="input"
                value={draft.id}
                spellCheck={false}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, id: event.target.value }));
                  setFormError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') handleApply();
                  if (event.key === 'Escape') resetDraft();
                }}
              />
            </label>
            <label className="char-field">
              <span className="char-field__label">显示名称</span>
              <input
                className="input"
                value={draft.name}
                placeholder="例如：挥手打招呼"
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, name: event.target.value }));
                  setFormError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') handleApply();
                  if (event.key === 'Escape') resetDraft();
                }}
              />
            </label>
          </div>

          <div className="char-field-grid">
            <label className="char-field">
              <span className="char-field__label">动作类型 action</span>
              <input
                className="input"
                list="motion-action-options"
                value={draft.action}
                spellCheck={false}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, action: event.target.value }));
                  setFormError(null);
                }}
              />
            </label>
            <label className="char-field">
              <span className="char-field__label">时长 durationMs (100~30000)</span>
              <input
                className="input"
                type="number"
                min={100}
                max={30000}
                step={50}
                value={draft.durationMs}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, durationMs: event.target.value }));
                  setFormError(null);
                }}
              />
            </label>
          </div>

          <div className="char-field-grid char-field-grid--3">
            <label className="char-field">
              <span className="char-field__label">权重 weight (1~100)</span>
              <input
                className="input"
                type="number"
                min={1}
                max={100}
                step={1}
                value={draft.weight}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, weight: event.target.value }));
                  setFormError(null);
                }}
              />
            </label>
            <label className="char-field">
              <span className="char-field__label">淡入 fadeInMs</span>
              <input
                className="input"
                type="number"
                min={0}
                max={5000}
                step={10}
                value={draft.fadeInMs}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, fadeInMs: event.target.value }));
                  setFormError(null);
                }}
              />
            </label>
            <label className="char-field">
              <span className="char-field__label">淡出 fadeOutMs</span>
              <input
                className="input"
                type="number"
                min={0}
                max={5000}
                step={10}
                value={draft.fadeOutMs}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, fadeOutMs: event.target.value }));
                  setFormError(null);
                }}
              />
            </label>
          </div>

          <div className="char-field-grid">
            <label className="char-check">
              <input
                type="checkbox"
                checked={draft.loop}
                onChange={(event) => {
                  const loop = event.target.checked;
                  setDraft((prev) => ({
                    ...prev,
                    loop,
                    loopCount: loop
                      ? prev.loopCount === '1'
                        ? '0'
                        : prev.loopCount
                      : '1',
                  }));
                  setFormError(null);
                }}
              />
              循环播放 loop
            </label>
            <label className="char-field">
              <span className="char-field__label">循环次数 loopCount（0=无限）</span>
              <input
                className="input"
                type="number"
                min={0}
                max={99}
                step={1}
                disabled={!draft.loop}
                value={draft.loop ? draft.loopCount : '1'}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, loopCount: event.target.value }));
                  setFormError(null);
                }}
              />
            </label>
          </div>

          {liveErrors.length > 0 ? (
            <ul className="char-issue-list" role="alert">
              {liveErrors.map((message, index) => (
                <li key={`${message}-${index}`} className="char-issue is-error">
                  <span>{message}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {liveWarnings.map((message, index) => (
            <ul key={`${message}-${index}`} className="char-issue-list">
              <li className="char-issue is-warn">
                <span>{message}</span>
              </li>
            </ul>
          ))}

          {needsCleanup && liveErrors.length === 0 ? (
            <div className="char-field">
              <span className="char-field__label">时长缩短影响</span>
              <ul className="char-issue-list">
                <li className="char-issue is-warn">
                  <span>
                    新时长 {formatTime(nextDuration)} 将使 {pendingKeyCount} 个关键帧、{pendingEventCount}{' '}
                    个事件越界
                  </span>
                </li>
              </ul>
              <label className="char-check">
                <input
                  type="checkbox"
                  checked={cleanupConfirmed}
                  onChange={(event) => {
                    setCleanupConfirmed(event.target.checked);
                    setFormError(null);
                  }}
                />
                联动清理越界关键帧/事件（轨道全部越界时首帧夹持到新时长）
              </label>
            </div>
          ) : null}

          {formError ? (
            <p className="char-field__error" role="alert">
              {formError}
            </p>
          ) : null}

          <div className="char-mesh-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={handleApply}
              disabled={!dirty || liveErrors.length > 0}
            >
              保存修改
            </button>
            <button type="button" className="btn btn-sm" onClick={resetDraft} disabled={!dirty}>
              还原
            </button>
            <span className="char-hint">重命名 ID 会联动更新待机指定</span>
          </div>

          <div className="char-field">
            <span className="char-field__label">引用与待机状态</span>
            <ul className="char-ref-list">
              <li>
                待机动作：
                {explicitIdle
                  ? '当前显式指定'
                  : refs.isEffectiveIdle
                    ? '未显式指定，按首个 action="idle" 回退'
                    : `否（当前待机：${effectiveIdleMotion ? effectiveIdleMotion.name || effectiveIdleMotion.id : '无'}）`}
              </li>
              {refs.sameActionMotions.length > 0 ? (
                <li className="is-warn">
                  同 action「{motion.action}」的其它动作：
                  {refs.sameActionMotions
                    .map((item) => `${item.name}（权重 ${item.weight}）`)
                    .join('、')}
                  （运行时按权重加权随机）
                </li>
              ) : null}
              {refs.physicsOutputTracks.length > 0 ? (
                <li className="is-warn">
                  动作轨道驱动了物理输出参数：{refs.physicsOutputTracks.join('、')}（运行时会被物理输出覆盖）
                </li>
              ) : null}
              {refs.eventExpressionIds
                .filter((item) => !item.exists)
                .map((item) => (
                  <li key={`expr-missing-${item.index}`} className="is-error">
                    事件 #{item.index + 1} 引用了不存在的表情「{item.expressionId}」
                  </li>
                ))}
              {refs.unknownEffectEvents.map((item) => (
                <li key={`effect-unknown-${item.index}`} className="is-warn">
                  事件 #{item.index + 1} 使用了未识别的特效「{item.effect}」（运行时忽略）
                </li>
              ))}
            </ul>
          </div>

          <div className="char-field">
            <span className="char-field__label">
              动作校验（错误 {draftValidation.errors.length} / 警告 {draftValidation.warnings.length}）
            </span>
            {draftValidation.errors.length === 0 && draftValidation.warnings.length === 0 ? (
              <p className="char-muted">当前动作通过轨道、事件与元数据校验。</p>
            ) : (
              <ul className="char-issue-list">
                {draftValidation.errors.map((message, index) => (
                  <li key={`err-${message}-${index}`} className="char-issue is-error">
                    <span>{message}</span>
                  </li>
                ))}
                {draftValidation.warnings.map((message, index) => (
                  <li key={`warn-${message}-${index}`} className="char-issue is-warn">
                    <span>{message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <datalist id="motion-action-options">
          {actionOptions.map((action) => (
            <option key={action} value={action} />
          ))}
        </datalist>
      </section>

      <section className="char-card" aria-label="动作标签">
        <div className="char-card__head">
          <h3 className="char-card__title">筛选标签 tags</h3>
        </div>
        <div className="char-form">
          <div className="char-field">
            <span className="char-field__label">心情 moods</span>
            <div className="char-tag-grid">
              {MOOD_LABELS.map((mood) => (
                <label key={mood} className="char-check">
                  <input
                    type="checkbox"
                    checked={tagFields.moods.includes(mood)}
                    onChange={() => toggleMood(mood)}
                  />
                  {MOOD_LABEL_TEXT[mood] ?? mood}
                </label>
              ))}
            </div>
          </div>
          <div className="char-field">
            <span className="char-field__label">演出事件 events</span>
            <div className="char-tag-grid">
              {PERFORMANCE_EVENTS.map((tagEvent) => (
                <label key={tagEvent} className="char-check">
                  <input
                    type="checkbox"
                    checked={tagFields.events.includes(tagEvent)}
                    onChange={() => toggleTagEvent(tagEvent)}
                  />
                  {EVENT_LABEL_TEXT[tagEvent] ?? tagEvent}
                </label>
              ))}
            </div>
          </div>
          <label className="char-field">
            <span className="char-field__label">最低关系阶段 minLevel</span>
            <select
              className="select"
              value={tagFields.minLevel}
              onChange={(event) =>
                applyTags({
                  ...tagFields,
                  minLevel: event.target.value as MotionTagFields['minLevel'],
                })
              }
            >
              <option value="">不限</option>
              {AFFINITY_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {LEVEL_LABEL_TEXT[level] ?? level}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <section className="char-card" aria-label="动作事件">
        <div className="char-card__head">
          <h3 className="char-card__title">事件 ({events.length})</h3>
          <div className="char-card__actions">
            <span className="char-hint">上限 32</span>
          </div>
        </div>
        <div className="char-form">
          {events.length === 0 ? (
            <p className="char-muted">尚无事件。可在动作时间点触发特效（effect）或表情（expression）。</p>
          ) : (
            <ul className="char-motion-events">
              {events.map((event, index) => (
                <MotionEventRow
                  key={`${motion.id}:${index}:${event.timeMs}:${event.type}:${
                    event.type === 'effect' ? event.effect : event.expressionId
                  }`}
                  document={document}
                  motionId={motion.id}
                  durationMs={motion.durationMs}
                  index={index}
                  event={event}
                />
              ))}
            </ul>
          )}

          <div className="char-motion-event-add">
            <div className="char-field-grid char-field-grid--3">
              <label className="char-field">
                <span className="char-field__label">时间 ms</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={motion.durationMs}
                  step={10}
                  value={addTime}
                  onChange={(event) => {
                    setAddTime(event.target.value);
                    setAddError(null);
                  }}
                />
              </label>
              <label className="char-field">
                <span className="char-field__label">类型</span>
                <select
                  className="select"
                  value={addType}
                  onChange={(event) => {
                    setAddType(event.target.value as 'effect' | 'expression');
                    setAddError(null);
                  }}
                >
                  <option value="effect">特效</option>
                  <option value="expression">表情</option>
                </select>
              </label>
              {addType === 'effect' ? (
                <label className="char-field">
                  <span className="char-field__label">特效名</span>
                  <input
                    className="input"
                    list="motion-effect-options"
                    value={addEffect}
                    spellCheck={false}
                    onChange={(event) => {
                      setAddEffect(event.target.value);
                      setAddError(null);
                    }}
                  />
                </label>
              ) : (
                <label className="char-field">
                  <span className="char-field__label">表情</span>
                  <select
                    className="select"
                    value={effectiveAddExpression}
                    disabled={document.expressions.length === 0}
                    onChange={(event) => {
                      setAddExpression(event.target.value);
                      setAddError(null);
                    }}
                  >
                    {document.expressions.length === 0 ? <option value="">（无表情）</option> : null}
                    {document.expressions.map((expression) => (
                      <option key={expression.id} value={expression.id}>
                        {expression.name || expression.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {addError ? (
              <p className="char-field__error" role="alert">
                {addError}
              </p>
            ) : null}
            <div className="char-mesh-actions">
              <button type="button" className="btn btn-xs btn-primary" onClick={handleAddEvent}>
                添加事件
              </button>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  const time = useCharacterUiStore.getState().motionTimeMs;
                  setAddTime(String(Math.round(time)));
                  setAddError(null);
                }}
                title="把新事件时间设为时间轴当前时间"
              >
                使用当前时间
              </button>
              <span className="char-hint">时间范围 [0, {motion.durationMs}] ms</span>
            </div>
          </div>
        </div>
        <datalist id="motion-effect-options">
          {KNOWN_EFFECT_NAMES.map((effect) => (
            <option key={effect} value={effect} />
          ))}
        </datalist>
      </section>
    </>
  );
}

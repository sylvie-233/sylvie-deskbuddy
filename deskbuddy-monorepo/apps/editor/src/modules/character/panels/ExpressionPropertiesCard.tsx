'use client';

import { useEffect, useState } from 'react';
import type { CharacterExpression, CharacterParameterDef, PetEmotion } from '@deskbuddy/types';
import {
  EMOTION_LABEL_TEXT,
  EXPRESSION_FADE_MAX_MS,
  EXPRESSION_FADE_MIN_MS,
  EXPRESSION_MODE_OPTIONS,
  PET_EMOTIONS,
  addExpressionParameter,
  captureExpressionParameters,
  deleteExpression,
  duplicateExpression,
  expressionParameterLabel,
  expressionToFields,
  getExpressionReferences,
  listExpressionParameterRows,
  removeExpressionParameter,
  setExpressionParameter,
  updateExpression,
  validateExpressionFields,
} from '../../../lib';
import type { ExpressionFields, ExpressionMode } from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

interface ExpressionDraft {
  id: string;
  name: string;
  emotion: PetEmotion | '';
  mode: ExpressionMode;
  fadeInMs: string;
  fadeOutMs: string;
}

function buildDraft(expression: CharacterExpression): ExpressionDraft {
  const fields = expressionToFields(expression);
  return {
    id: fields.id,
    name: fields.name,
    emotion: fields.emotion,
    mode: fields.mode,
    fadeInMs: String(fields.fadeInMs),
    fadeOutMs: String(fields.fadeOutMs),
  };
}

function parseDraftNumber(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return Number.NaN;
  return Number(trimmed);
}

/** 单个表情参数行：数值输入（越界即时提示，失焦/回车提交）、恢复默认与移除 */
function ExpressionParameterRowEditor({
  expressionId,
  def,
  value,
  canRemove,
}: {
  expressionId: string;
  def: CharacterParameterDef;
  value: number;
  canRemove: boolean;
}) {
  const updateProject = useEditorStore((state) => state.updateProject);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);
  const [text, setText] = useState(String(value));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setText(String(value));
    setError(null);
  }, [value, def.id]);

  const applyValue = (raw: number): boolean => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = setExpressionParameter(latestModel, expressionId, def.id, raw);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setError(null);
    setStatusMessage(`参数「${def.label || def.id}」已设为 ${raw}`);
    return true;
  };

  const handleChange = (next: string) => {
    setText(next);
    const parsed = parseDraftNumber(next);
    if (!Number.isFinite(parsed)) {
      setError('请输入有限数字');
    } else if (parsed < def.min || parsed > def.max) {
      setError(`超出范围 [${def.min}, ${def.max}]`);
    } else {
      setError(null);
    }
  };

  const commit = () => {
    const parsed = parseDraftNumber(text);
    if (!Number.isFinite(parsed)) {
      setError('请输入有限数字');
      return;
    }
    if (parsed < def.min || parsed > def.max) {
      setError(`超出范围 [${def.min}, ${def.max}]`);
      return;
    }
    if (parsed === value) return;
    applyValue(parsed);
  };

  const handleRemove = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = removeExpressionParameter(latestModel, expressionId, def.id);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage(`已从表情移除参数「${def.label || def.id}」`);
  };

  return (
    <li className="char-expr-param">
      <div className="char-expr-param__row">
        <span className="char-expr-param__label" title={def.id}>
          {expressionParameterLabel(def)}
        </span>
        <input
          className="input char-expr-param__value"
          type="number"
          min={def.min}
          max={def.max}
          step={(def.max - def.min) / 20 || 0.01}
          value={text}
          aria-label={`${def.label || def.id} 取值`}
          onChange={(event) => handleChange(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
            if (event.key === 'Escape') {
              setText(String(value));
              setError(null);
            }
          }}
        />
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          title={`恢复为默认值 ${def.default}`}
          onClick={() => {
            setText(String(def.default));
            setError(null);
            applyValue(def.default);
          }}
        >
          默认
        </button>
        <button
          type="button"
          className="btn btn-xs btn-danger-text"
          disabled={!canRemove}
          title={canRemove ? '从表情中移除该参数' : '表情至少保留一个参数'}
          onClick={handleRemove}
        >
          移除
        </button>
      </div>
      <span className={error ? 'char-field__error' : 'char-muted'}>
        {error ?? `范围 [${def.min}, ${def.max}] · 默认 ${def.default}`}
      </span>
    </li>
  );
}

/** 选中表情属性：字段编辑、参数表、从当前参数捕获、预览/复制/删除 */
export default function ExpressionPropertiesCard() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const updateProject = useEditorStore((state) => state.updateProject);
  const previewExpressionId = useCharacterUiStore((state) => state.previewExpressionId);
  const setPreviewExpressionId = useCharacterUiStore((state) => state.setPreviewExpressionId);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const document = project.characterModel.document;
  const expression =
    selection.kind === 'expression' && selection.id
      ? document.expressions.find((item) => item.id === selection.id)
      : undefined;
  const syncKey = expression ? JSON.stringify(expressionToFields(expression)) : 'missing';

  const [draft, setDraft] = useState<ExpressionDraft>(() =>
    expression
      ? buildDraft(expression)
      : { id: '', name: '', emotion: '', mode: 'override', fadeInMs: '150', fadeOutMs: '200' },
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [addParamId, setAddParamId] = useState('');

  useEffect(() => {
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.expressions.find((item) => item.id === selection.id);
    if (!latest) return;
    setDraft(buildDraft(latest));
    setFormError(null);
    setAddParamId('');
  }, [syncKey, selection.id]);

  if (!expression) {
    return (
      <section className="char-card" aria-label="表情属性">
        <div className="char-card__head">
          <h3 className="char-card__title">表情属性</h3>
        </div>
        <p className="char-muted">请选择一个表情进行编辑。</p>
      </section>
    );
  }

  const currentDraft = buildDraft(expression);
  const fields: ExpressionFields = {
    id: draft.id.trim(),
    name: draft.name.trim(),
    emotion: draft.emotion,
    mode: draft.mode,
    fadeInMs: parseDraftNumber(draft.fadeInMs),
    fadeOutMs: parseDraftNumber(draft.fadeOutMs),
    parameters: { ...expression.parameters },
  };
  const validation = validateExpressionFields(fields, document, { ignoreId: expression.id });
  const liveErrors = validation.errors;
  const liveWarnings = validation.warnings;
  const dirty =
    draft.id !== currentDraft.id ||
    draft.name !== currentDraft.name ||
    draft.emotion !== currentDraft.emotion ||
    draft.mode !== currentDraft.mode ||
    draft.fadeInMs !== currentDraft.fadeInMs ||
    draft.fadeOutMs !== currentDraft.fadeOutMs;

  const rows = listExpressionParameterRows(document, expression);
  const unknownParamIds = Object.keys(expression.parameters).filter(
    (paramId) => !document.parameters.some((def) => def.id === paramId),
  );
  const availableParams = document.parameters.filter(
    (def) => !Object.prototype.hasOwnProperty.call(expression.parameters, def.id),
  );
  const effectiveAddParam = availableParams.some((def) => def.id === addParamId)
    ? addParamId
    : availableParams[0]?.id ?? '';
  const previewing = previewExpressionId === expression.id;
  const refs = getExpressionReferences(document, expression.id);

  const resetDraft = () => {
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.expressions.find((item) => item.id === expression.id);
    if (latest) setDraft(buildDraft(latest));
    setFormError(null);
  };

  const handleApply = () => {
    if (!dirty || liveErrors.length > 0) return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const current = latestModel.document.expressions.find((item) => item.id === expression.id);
    if (!current) {
      setFormError('表情已不存在');
      return;
    }
    const result = updateExpression(
      latestModel,
      current.id,
      { ...fields, parameters: { ...current.parameters } },
    );
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const renamed = result.expression.id !== current.id;
    if (renamed) {
      const ui = useCharacterUiStore.getState();
      if (ui.previewExpressionId === current.id) ui.setPreviewExpressionId(result.expression.id);
      select({ kind: 'expression', id: result.expression.id });
    }
    setFormError(null);
    const refNote =
      renamed && result.updatedEventRefs > 0 ? `，已同步 ${result.updatedEventRefs} 个动作事件引用` : '';
    const warningText = result.warnings.length > 0 ? `：${result.warnings.join('；')}` : '';
    setStatusMessage(
      `已保存表情「${result.expression.name || result.expression.id}」${refNote}${warningText}`,
    );
  };

  const handleCapture = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const current = latestModel.document.expressions.find((item) => item.id === expression.id);
    if (!current) return;
    const captured = captureExpressionParameters(
      latestModel.document,
      useCharacterUiStore.getState().parameterValues,
    );
    if (!captured.ok) {
      setFormError(captured.error);
      return;
    }
    const result = updateExpression(latestModel, current.id, {
      ...expressionToFields(current),
      parameters: captured.parameters,
    });
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setFormError(null);
    setStatusMessage(
      `已从当前参数滑杆捕获 ${Object.keys(captured.parameters).length} 个参数到表情「${current.name || current.id}」`,
    );
  };

  const handleAddParameter = () => {
    if (effectiveAddParam === '') return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = addExpressionParameter(latestModel, expression.id, effectiveAddParam);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setFormError(null);
    setAddParamId('');
    setStatusMessage(`已添加参数「${effectiveAddParam}」`);
  };

  const handleDuplicate = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = duplicateExpression(latestModel, expression.id);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: 'expression', id: result.expression.id });
    setStatusMessage(`已复制为表情「${result.expression.name || result.expression.id}」`);
  };

  const handleDelete = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const current = latestModel.document.expressions.find((item) => item.id === expression.id);
    if (!current) return;
    const latestRefs = getExpressionReferences(latestModel.document, current.id);
    const name = current.name || current.id;
    const parts: string[] = [`${Object.keys(current.parameters).length} 个参数`];
    if (latestRefs.motionEvents.length > 0) {
      parts.push(`${latestRefs.motionEvents.length} 个动作事件（将一并移除）`);
    }
    const message = `删除表情「${name}」(${current.id})？将同时移除 ${parts.join('、')}。`;
    if (!window.confirm(message)) return;
    const result = deleteExpression(latestModel, current.id, { cleanup: true });
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const ui = useCharacterUiStore.getState();
    if (ui.previewExpressionId === current.id) ui.setPreviewExpressionId(null);
    select({ kind: null, id: null });
    setStatusMessage(
      `已删除表情「${name}」${result.removedEvents > 0 ? `，并清理 ${result.removedEvents} 个动作事件` : ''}`,
    );
  };

  return (
    <>
      <section className="char-card" aria-label="表情属性">
      <div className="char-card__head">
        <h3 className="char-card__title">表情属性</h3>
        <div className="char-card__actions">
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => {
              if (previewing) {
                setPreviewExpressionId(null);
                setStatusMessage('已停止表情预览');
              } else {
                useCharacterUiStore.getState().setMotionPlaying(false);
                useCharacterUiStore.getState().setPreviewMode('idle');
                setPreviewExpressionId(expression.id);
                setStatusMessage(`正在预览表情「${expression.name || expression.id}」`);
              }
            }}
          >
            {previewing ? '取消预览' : '预览'}
          </button>
          <button type="button" className="btn btn-xs" onClick={handleDuplicate} title="复制为新表情">
            复制
          </button>
          <button type="button" className="btn btn-xs btn-danger-text" onClick={handleDelete} title="删除表情">
            删除
          </button>
        </div>
      </div>

      <div className="char-form">
        <div className="char-field-grid">
          <label className="char-field">
            <span className="char-field__label">表情 ID（唯一）</span>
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
              placeholder="例如：开心微笑"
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
            <span className="char-field__label">情绪映射 emotion（可选）</span>
            <select
              className="select"
              value={draft.emotion}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  emotion: event.target.value as PetEmotion | '',
                }))
              }
            >
              <option value="">不映射</option>
              {PET_EMOTIONS.map((emotion) => (
                <option key={emotion} value={emotion}>
                  {EMOTION_LABEL_TEXT[emotion]} ({emotion})
                </option>
              ))}
            </select>
          </label>
          <label className="char-field">
            <span className="char-field__label">混合模式 mode</span>
            <select
              className="select"
              value={draft.mode}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, mode: event.target.value as ExpressionMode }))
              }
            >
              {EXPRESSION_MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="char-field-grid">
          <label className="char-field">
            <span className="char-field__label">
              淡入 fadeInMs ({EXPRESSION_FADE_MIN_MS}~{EXPRESSION_FADE_MAX_MS})
            </span>
            <input
              className="input"
              type="number"
              min={EXPRESSION_FADE_MIN_MS}
              max={EXPRESSION_FADE_MAX_MS}
              step={10}
              value={draft.fadeInMs}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, fadeInMs: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">
              淡出 fadeOutMs ({EXPRESSION_FADE_MIN_MS}~{EXPRESSION_FADE_MAX_MS})
            </span>
            <input
              className="input"
              type="number"
              min={EXPRESSION_FADE_MIN_MS}
              max={EXPRESSION_FADE_MAX_MS}
              step={10}
              value={draft.fadeOutMs}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, fadeOutMs: event.target.value }));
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
        {formError ? (
          <p className="char-field__error" role="alert">
            {formError}
          </p>
        ) : null}

        <div className="char-expr-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!dirty || liveErrors.length > 0}
            onClick={handleApply}
          >
            应用字段修改
          </button>
          <button type="button" className="btn btn-sm" disabled={!dirty} onClick={resetDraft}>
            重置
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleCapture}
            title="把当前参数滑杆的覆盖值写入该表情参数表"
          >
            从当前参数滑杆捕获
          </button>
        </div>
      </div>
      </section>

      <section className="char-card" aria-label="表情参数">
        <div className="char-card__head">
          <h3 className="char-card__title">表情参数（{Object.keys(expression.parameters).length}）</h3>
        </div>
        {refs.motionEvents.length > 0 ? (
          <p className="char-muted">
            该表情被 {refs.motionEvents.length} 个动作事件引用：
            {refs.motionEvents
              .slice(0, 4)
              .map((item) => `${item.motionName || item.motionId}@${item.timeMs}ms`)
              .join('、')}
            {refs.motionEvents.length > 4 ? ' 等' : ''}
          </p>
        ) : null}
        {unknownParamIds.length > 0 ? (
          <ul className="char-issue-list" role="alert">
            {unknownParamIds.map((paramId) => (
              <li key={paramId} className="char-issue is-error">
                <span>参数「{paramId}」未在模型参数表中声明，请移除或先声明参数</span>
                <button
                  type="button"
                  className="btn btn-xs btn-danger-text"
                  disabled={Object.keys(expression.parameters).length <= 1}
                  onClick={() => {
                    const latestModel = useEditorStore.getState().project.characterModel;
                    const result = removeExpressionParameter(latestModel, expression.id, paramId);
                    if (!result.ok) {
                      setFormError(result.error);
                      return;
                    }
                    updateProject((state) => ({ ...state, characterModel: result.project }), {
                      history: true,
                    });
                    setFormError(null);
                  }}
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {rows.length === 0 ? (
          <p className="char-muted">该表情尚未设置任何已声明参数，可从下方添加或从当前滑杆捕获。</p>
        ) : (
          <ul className="char-expr-param-list">
            {rows.map((row) => {
              const def = document.parameters.find((item) => item.id === row.id);
              if (!def) return null;
              return (
                <ExpressionParameterRowEditor
                  key={row.id}
                  expressionId={expression.id}
                  def={def}
                  value={row.value}
                  canRemove={rows.length > 1}
                />
              );
            })}
          </ul>
        )}
        {availableParams.length > 0 ? (
          <div className="char-inline-form">
            <select
              className="select"
              aria-label="选择要添加的参数"
              value={effectiveAddParam}
              onChange={(event) => setAddParamId(event.target.value)}
            >
              {availableParams.map((def) => (
                <option key={def.id} value={def.id}>
                  {expressionParameterLabel(def)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleAddParameter}
              disabled={effectiveAddParam === ''}
            >
              添加参数
            </button>
          </div>
        ) : (
          <p className="char-muted">模型声明的参数均已加入该表情。</p>
        )}
        {formError ? (
          <p className="char-field__error" role="alert">
            {formError}
          </p>
        ) : null}
      </section>
    </>
  );
}

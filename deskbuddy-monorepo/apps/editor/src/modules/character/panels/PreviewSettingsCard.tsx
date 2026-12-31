'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  BLINK_DURATION_MAX_MS,
  BLINK_DURATION_MIN_MS,
  BLINK_MAX_INTERVAL_LIMIT,
  BLINK_MIN_INTERVAL_LIMIT,
  DEFAULT_BLINK_FIELDS,
  applyBlinkDefaults,
  blinkDefaultsToFields,
  detectMissingPreviewParameters,
  resetBlinkDefaults,
  validateBlinkDefaultsFields,
} from '../../../lib';
import type { BlinkDefaultsFields } from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

interface BlinkDraft {
  autoBlink: boolean;
  blinkMinIntervalMs: string;
  blinkMaxIntervalMs: string;
  blinkDurationMs: string;
}

function toDraft(fields: BlinkDefaultsFields): BlinkDraft {
  return {
    autoBlink: fields.autoBlink,
    blinkMinIntervalMs: String(fields.blinkMinIntervalMs),
    blinkMaxIntervalMs: String(fields.blinkMaxIntervalMs),
    blinkDurationMs: String(fields.blinkDurationMs),
  };
}

function parseNumber(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return Number.NaN;
  return Number(trimmed);
}

/** 预览设置：自动眨眼 defaults 编辑、恢复默认与缺失参数提示（口型/眨眼） */
export default function PreviewSettingsCard() {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);
  const document = project.characterModel.document;
  const sourceKey = JSON.stringify(blinkDefaultsToFields(document));

  const [draft, setDraft] = useState<BlinkDraft>(() => toDraft(blinkDefaultsToFields(document)));
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const latest = useEditorStore.getState().project.characterModel.document;
    setDraft(toDraft(blinkDefaultsToFields(latest)));
    setFormError(null);
  }, [sourceKey]);

  const fields: BlinkDefaultsFields = {
    autoBlink: draft.autoBlink,
    blinkMinIntervalMs: parseNumber(draft.blinkMinIntervalMs),
    blinkMaxIntervalMs: parseNumber(draft.blinkMaxIntervalMs),
    blinkDurationMs: parseNumber(draft.blinkDurationMs),
  };
  const validation = validateBlinkDefaultsFields(fields, document);
  const dirty = JSON.stringify(toFieldsForCompare(fields)) !== sourceKey;
  const hints = useMemo(() => detectMissingPreviewParameters(document), [document]);

  const handleApply = () => {
    if (validation.errors.length > 0) return;
    const latestProject = useEditorStore.getState().project;
    const result = applyBlinkDefaults(latestProject.characterModel, fields);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setFormError(null);
    const warningText = validation.warnings.length > 0 ? `（${validation.warnings.join('；')}）` : '';
    setStatusMessage(`已应用眨眼设置${warningText}`);
  };

  const handleReset = () => {
    const latestProject = useEditorStore.getState().project;
    const result = resetBlinkDefaults(latestProject.characterModel);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setDraft(toDraft(result.fields));
    setFormError(null);
    setStatusMessage('已恢复默认眨眼设置（2200~5000ms / 130ms）');
  };

  return (
    <section className="char-card" aria-label="预览设置">
      <div className="char-card__head">
        <h3 className="char-card__title">预览与眨眼（defaults）</h3>
        <div className="char-card__actions">
          <button
            type="button"
            className="btn btn-xs"
            onClick={handleReset}
            title={`恢复默认：${DEFAULT_BLINK_FIELDS.blinkMinIntervalMs}~${DEFAULT_BLINK_FIELDS.blinkMaxIntervalMs}ms / ${DEFAULT_BLINK_FIELDS.blinkDurationMs}ms`}
          >
            恢复默认
          </button>
        </div>
      </div>
      <div className="char-form">
        <label className="char-check">
          <input
            type="checkbox"
            checked={draft.autoBlink}
            onChange={(event) => {
              setDraft((prev) => ({ ...prev, autoBlink: event.target.checked }));
              setFormError(null);
            }}
          />
          自动眨眼（autoBlink）
        </label>
        <div className="char-field-grid char-field-grid--3">
          <label className="char-field">
            <span className="char-field__label">
              最短间隔 ({BLINK_MIN_INTERVAL_LIMIT}~{BLINK_MAX_INTERVAL_LIMIT})
            </span>
            <input
              className="input"
              type="number"
              min={BLINK_MIN_INTERVAL_LIMIT}
              max={BLINK_MAX_INTERVAL_LIMIT}
              step={50}
              value={draft.blinkMinIntervalMs}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, blinkMinIntervalMs: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">最长间隔 (ms)</span>
            <input
              className="input"
              type="number"
              min={BLINK_MIN_INTERVAL_LIMIT}
              max={BLINK_MAX_INTERVAL_LIMIT}
              step={50}
              value={draft.blinkMaxIntervalMs}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, blinkMaxIntervalMs: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">
              眨眼时长 ({BLINK_DURATION_MIN_MS}~{BLINK_DURATION_MAX_MS})
            </span>
            <input
              className="input"
              type="number"
              min={BLINK_DURATION_MIN_MS}
              max={BLINK_DURATION_MAX_MS}
              step={10}
              value={draft.blinkDurationMs}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, blinkDurationMs: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
        </div>
        <p className="char-hint">
          与桌面运行时同源（core AutoBlinkState）：修改后立即作用于预览（说话时嘴部按 core 口型曲线张合，语速可在舞台工具栏调整）；导出到 model.json 的 defaults 字段。
        </p>
        {validation.errors.length > 0 ? (
          <ul className="char-issue-list" role="alert">
            {validation.errors.map((message, index) => (
              <li key={`${message}-${index}`} className="char-issue is-error">
                <span>{message}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {validation.warnings.map((message, index) => (
          <ul key={`${message}-${index}`} className="char-issue-list">
            <li className="char-issue is-warn">
              <span>{message}</span>
            </li>
          </ul>
        ))}
        {hints.length > 0 ? (
          <ul className="char-issue-list">
            {hints.map((message, index) => (
              <li key={`${message}-${index}`} className="char-issue is-warn">
                <span>{message}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {formError ? (
          <p className="char-field__error" role="alert">
            {formError}
          </p>
        ) : null}
        <div className="char-expr-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!dirty || validation.errors.length > 0}
            onClick={handleApply}
          >
            应用眨眼设置
          </button>
        </div>
      </div>
    </section>
  );
}

function toFieldsForCompare(fields: BlinkDefaultsFields): BlinkDefaultsFields {
  return {
    autoBlink: fields.autoBlink,
    blinkMinIntervalMs: Number.isFinite(fields.blinkMinIntervalMs)
      ? Math.round(fields.blinkMinIntervalMs)
      : fields.blinkMinIntervalMs,
    blinkMaxIntervalMs: Number.isFinite(fields.blinkMaxIntervalMs)
      ? Math.round(fields.blinkMaxIntervalMs)
      : fields.blinkMaxIntervalMs,
    blinkDurationMs: Number.isFinite(fields.blinkDurationMs)
      ? Math.round(fields.blinkDurationMs)
      : fields.blinkDurationMs,
  };
}

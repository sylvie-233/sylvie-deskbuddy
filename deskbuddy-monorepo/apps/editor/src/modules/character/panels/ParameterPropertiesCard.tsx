'use client';

import { useEffect, useState } from 'react';
import type { CharacterParameterDef } from '@deskbuddy/types';
import {
  analyzeParameterChangeImpact,
  deleteParameter,
  getParameterReferences,
  isStandardParameter,
  updateParameter,
  validateParameterFields,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

interface ParameterDraft {
  id: string;
  label: string;
  min: string;
  max: string;
  default: string;
}

function buildDraft(def: CharacterParameterDef): ParameterDraft {
  return {
    id: def.id,
    label: def.label,
    min: String(def.min),
    max: String(def.max),
    default: String(def.default),
  };
}

function parseDraftNumber(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return Number.NaN;
  return Number(trimmed);
}

/** 选中参数属性：名称/ID/范围/默认值编辑、引用影响分析、联动清理与删除 */
export default function ParameterPropertiesCard() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const updateProject = useEditorStore((state) => state.updateProject);
  const setActiveKeyform = useCharacterUiStore((state) => state.setActiveKeyform);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const document = project.characterModel.document;
  const parameter =
    selection.kind === 'parameter' && selection.id
      ? document.parameters.find((def) => def.id === selection.id)
      : undefined;
  const standard = parameter ? isStandardParameter(parameter) : false;
  const syncKey = parameter
    ? `${parameter.id}|${parameter.label}|${parameter.min}|${parameter.max}|${parameter.default}|${standard ? 'std' : 'custom'}`
    : 'missing';

  const [draft, setDraft] = useState<ParameterDraft>(() =>
    parameter ? buildDraft(parameter) : { id: '', label: '', min: '0', max: '1', default: '0' },
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [cleanupConfirmed, setCleanupConfirmed] = useState(false);

  useEffect(() => {
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.parameters.find((def) => def.id === selection.id);
    if (!latest) return;
    setDraft(buildDraft(latest));
    setFormError(null);
    setCleanupConfirmed(false);
  }, [syncKey, selection.id]);

  if (!parameter) {
    return (
      <section className="char-card" aria-label="参数属性">
        <div className="char-card__head">
          <h3 className="char-card__title">参数属性</h3>
        </div>
        <p className="char-muted">请选择一个参数进行编辑。</p>
      </section>
    );
  }

  const trimmedId = draft.id.trim();
  const trimmedLabel = draft.label.trim();
  const nextMin = parseDraftNumber(draft.min);
  const nextMax = parseDraftNumber(draft.max);
  const nextDefault = parseDraftNumber(draft.default);
  const numbersValid = Number.isFinite(nextMin) && Number.isFinite(nextMax) && Number.isFinite(nextDefault);

  const liveErrors = standard
    ? trimmedLabel.length === 0
      ? ['显示名称不能为空']
      : trimmedLabel.length > 32
        ? ['显示名称长度不能超过 32 个字符']
        : []
    : validateParameterFields(
        { id: trimmedId, label: trimmedLabel, min: nextMin, max: nextMax, default: nextDefault },
        document.parameters,
        { ignoreId: parameter.id, allowStandardId: false },
      );

  const dirty = standard
    ? trimmedLabel !== parameter.label
    : trimmedId !== parameter.id ||
      trimmedLabel !== parameter.label ||
      nextMin !== parameter.min ||
      nextMax !== parameter.max ||
      nextDefault !== parameter.default;

  const impact =
    !standard && dirty && numbersValid && liveErrors.length === 0
      ? analyzeParameterChangeImpact(document, parameter, {
          min: nextMin,
          max: nextMax,
          default: nextDefault,
        })
      : { needsCleanup: false, messages: [] as string[] };

  const refs = getParameterReferences(document, parameter.id);
  const targetLabel = (kind: 'mesh' | 'deformer', id: string): string => {
    if (kind === 'mesh') {
      const mesh = document.artMeshes.find((item) => item.id === id);
      return `ArtMesh「${mesh?.name || id}」`;
    }
    const deformer = document.deformers.find((item) => item.id === id);
    return `变形器「${deformer?.name || id}」`;
  };
  const motionLabel = (id: string): string => {
    const motion = document.motions.find((item) => item.id === id);
    return `动作「${motion?.name || id}」`;
  };
  const expressionLabel = (id: string): string => {
    const expression = document.expressions.find((item) => item.id === id);
    return `表情「${expression?.name || id}」`;
  };

  const resetDraft = () => {
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.parameters.find((def) => def.id === parameter.id);
    if (latest) setDraft(buildDraft(latest));
    setFormError(null);
    setCleanupConfirmed(false);
  };

  const handleApply = () => {
    if (!dirty || liveErrors.length > 0) return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const current = latestModel.document.parameters.find((def) => def.id === parameter.id);
    if (!current) {
      setFormError('参数已不存在');
      return;
    }
    const isStd = isStandardParameter(current);
    const patch = isStd
      ? { label: trimmedLabel }
      : {
          id: trimmedId,
          label: trimmedLabel,
          min: nextMin,
          max: nextMax,
          default: nextDefault,
        };
    const result = updateParameter(latestModel, current.id, patch, {
      cleanup: isStd ? false : cleanupConfirmed,
    });
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    const nextDef = result.parameter;
    const oldId = current.id;
    const newId = nextDef.id;
    const structureChanged =
      oldId !== newId ||
      Math.abs(current.min - nextDef.min) > 1e-9 ||
      Math.abs(current.max - nextDef.max) > 1e-9 ||
      Math.abs(current.default - nextDef.default) > 1e-9;

    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });

    const ui = useCharacterUiStore.getState();
    const overrides = ui.parameterValues;
    const hadOverride = oldId in overrides;
    const overrideValue = overrides[oldId];
    if (oldId !== newId) {
      ui.resetParameterValue(oldId);
      if (hadOverride && overrideValue !== undefined) {
        ui.setParameterValue(
          newId,
          Math.min(nextDef.max, Math.max(nextDef.min, overrideValue)),
        );
      }
      if (ui.lockedParameters.includes(oldId)) {
        ui.removeParameterLock(oldId);
        ui.toggleParameterLock(newId);
      }
      select({ kind: 'parameter', id: newId });
    } else if (hadOverride && overrideValue !== undefined) {
      const clamped = Math.min(nextDef.max, Math.max(nextDef.min, overrideValue));
      if (clamped !== overrideValue) ui.setParameterValue(oldId, clamped);
    }
    if (structureChanged) setActiveKeyform(null);
    setFormError(null);
    setCleanupConfirmed(false);
    const warningText = result.warnings.length > 0 ? `：${result.warnings.join('；')}` : '';
    setStatusMessage(
      oldId !== newId
        ? `已保存参数并重命名为「${newId}」${warningText}`
        : `已保存参数「${nextDef.label || nextDef.id}」${warningText}`,
    );
  };

  const handleDelete = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const latestDoc = latestModel.document;
    const current = latestDoc.parameters.find((def) => def.id === parameter.id);
    if (!current) return;
    const latestRefs = getParameterReferences(latestDoc, current.id);
    const name = current.label || current.id;
    const message =
      latestRefs.total > 0
        ? `删除参数「${name}」(${current.id})？将同时清理 ${latestRefs.total} 处引用（绑定目标将重建关键形、移除动作轨道与表情引用、清理失效物理项）。`
        : `删除参数「${name}」(${current.id})？`;
    if (!window.confirm(message)) return;
    const result = deleteParameter(latestModel, current.id, { cleanup: true });
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const ui = useCharacterUiStore.getState();
    ui.resetParameterValue(current.id);
    ui.removeParameterLock(current.id);
    setActiveKeyform(null);
    select({ kind: null, id: null });
    const warningText = result.warnings.length > 0 ? `：${result.warnings.join('；')}` : '';
    setStatusMessage(`已删除参数「${name}」${warningText}`);
  };

  return (
    <section className="char-card" aria-label="参数属性">
      <div className="char-card__head">
        <h3 className="char-card__title">参数属性</h3>
        <div className="char-card__actions">
          <button
            type="button"
            className="btn btn-xs btn-danger-text"
            onClick={handleDelete}
            title="删除参数并清理引用（绑定/关键形、动作轨道、表情、物理）"
          >
            删除
          </button>
        </div>
      </div>

      <div className="char-form">
        {standard ? (
          <p className="char-hint">
            标准参数：ID、范围与默认值固定不可修改，仅可修改显示名称。
          </p>
        ) : null}

        <div className="char-field-grid">
          <label className="char-field">
            <span className="char-field__label">参数 ID（唯一）</span>
            <input
              className="input"
              value={draft.id}
              spellCheck={false}
              disabled={standard}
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
              value={draft.label}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, label: event.target.value }));
                setFormError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleApply();
                if (event.key === 'Escape') resetDraft();
              }}
            />
          </label>
        </div>

        <div className="char-field-grid char-field-grid--3">
          <label className="char-field">
            <span className="char-field__label">最小值 min</span>
            <input
              className="input"
              type="number"
              value={draft.min}
              disabled={standard}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, min: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">最大值 max</span>
            <input
              className="input"
              type="number"
              value={draft.max}
              disabled={standard}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, max: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">默认值 default</span>
            <input
              className="input"
              type="number"
              value={draft.default}
              disabled={standard}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, default: event.target.value }));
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

        {impact.messages.length > 0 ? (
          <div className="char-field">
            <span className="char-field__label">修改影响</span>
            <ul className="char-issue-list">
              {impact.messages.map((message, index) => (
                <li key={`${message}-${index}`} className="char-issue is-warn">
                  <span>{message}</span>
                </li>
              ))}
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
              联动清理引用（夹持越界 key / 动作关键帧 / 表情值，并重建关键形网格）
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
            title={
              standard
                ? '保存标准参数显示名称'
                : '保存参数；修改 ID 会级联更新绑定、关键形、动作、表情与物理引用'
            }
          >
            保存修改
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={resetDraft}
            disabled={!dirty}
          >
            还原
          </button>
          <span className="char-hint">
            {standard ? '仅名称可改' : '修改范围/默认值前可先查看影响说明'}
          </span>
        </div>

        <div className="char-field">
          <span className="char-field__label">引用（{refs.total}）</span>
          {refs.total === 0 ? (
            <p className="char-muted">尚未被 ArtMesh、变形器、动作、表情或物理项引用。</p>
          ) : (
            <ul className="char-ref-list">
              {refs.bindings.map((ref) => (
                <li key={`bind-${ref.targetKind}-${ref.targetId}`}>
                  绑定：{targetLabel(ref.targetKind, ref.targetId)} ({ref.targetId})
                </li>
              ))}
              {refs.motionTracks.map((id) => (
                <li key={`motion-${id}`}>动作轨道：{motionLabel(id)} ({id})</li>
              ))}
              {refs.expressions.map((id) => (
                <li key={`expression-${id}`}>表情：{expressionLabel(id)} ({id})</li>
              ))}
              {refs.physicsInputs.map((id) => (
                <li key={`physics-in-${id}`}>物理输入：{id}</li>
              ))}
              {refs.physicsOutputs.map((id) => (
                <li key={`physics-out-${id}`}>物理输出：{id}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

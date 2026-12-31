'use client';

import { useMemo, useState } from 'react';
import {
  COMMON_STANDARD_PARAMETER_IDS,
  addAllStandardParameters,
  addCommonStandardParameters,
  createCustomParameter,
  isStandardParameter,
  suggestCustomParameterId,
  validateParameterFields,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

function parseDraftNumber(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return Number.NaN;
  return Number(trimmed);
}

function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

interface CustomDraft {
  id: string;
  label: string;
  min: string;
  max: string;
  default: string;
}

/** 左侧参数面板：标准参数一键添加、自定义参数创建与参数列表（含锁定状态） */
export default function ParameterPanel() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const updateProject = useEditorStore((state) => state.updateProject);
  const lockedParameters = useCharacterUiStore((state) => state.lockedParameters);
  const toggleParameterLock = useCharacterUiStore((state) => state.toggleParameterLock);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const parameters = project.characterModel.document.parameters;
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<CustomDraft>({ id: '', label: '', min: '0', max: '1', default: '0' });
  const [formError, setFormError] = useState<string | null>(null);

  const existingIds = useMemo(() => new Set(parameters.map((def) => def.id)), [parameters]);
  const missingCommonCount = COMMON_STANDARD_PARAMETER_IDS.filter((id) => !existingIds.has(id)).length;

  const addStandard = (mode: 'common' | 'all') => {
    const currentModel = useEditorStore.getState().project.characterModel;
    const result =
      mode === 'common'
        ? addCommonStandardParameters(currentModel)
        : addAllStandardParameters(currentModel);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    if (result.added.length > 0) {
      updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    }
    const skippedText = result.skipped.length > 0 ? `，跳过 ${result.skipped.length} 个已存在` : '';
    setStatusMessage(
      result.added.length > 0
        ? `已添加 ${result.added.length} 个标准参数${skippedText}`
        : `标准参数已全部存在${skippedText}`,
    );
  };

  const openCreateForm = () => {
    const latest = useEditorStore.getState().project.characterModel.document.parameters;
    setDraft({ id: suggestCustomParameterId(latest), label: '', min: '0', max: '1', default: '0' });
    setFormError(null);
    setCreating(true);
  };

  const submitCreate = () => {
    const currentModel = useEditorStore.getState().project.characterModel;
    const fields = {
      id: draft.id.trim(),
      label: draft.label.trim(),
      min: parseDraftNumber(draft.min),
      max: parseDraftNumber(draft.max),
      default: parseDraftNumber(draft.default),
    };
    const liveErrors = validateParameterFields(fields, currentModel.document.parameters);
    if (liveErrors.length > 0) {
      setFormError(liveErrors[0] ?? '参数配置不合法');
      return;
    }
    const result = createCustomParameter(currentModel, fields);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    const created = result.parameter;
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: 'parameter', id: created.id });
    setCreating(false);
    setFormError(null);
    setStatusMessage(`已创建自定义参数「${created.label || created.id}」(${created.id})`);
  };

  return (
    <div className="char-sidebar">
      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">参数 ({parameters.length})</h3>
        </div>
        <div className="char-mesh-actions">
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => addStandard('common')}
            disabled={missingCommonCount === 0}
            title={`一键添加 ${COMMON_STANDARD_PARAMETER_IDS.length} 个常用标准参数（头/眼/嘴/身体/呼吸/头发）`}
          >
            添加常用标准参数
          </button>
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => addStandard('all')}
            title="一键添加全部 18 个标准参数（跳过已存在项）"
          >
            添加全部标准参数
          </button>
          <button
            type="button"
            className={creating ? 'btn btn-xs btn-primary' : 'btn btn-xs'}
            onClick={() => (creating ? setCreating(false) : openCreateForm())}
          >
            {creating ? '取消新建' : '新建自定义参数'}
          </button>
        </div>

        {creating ? (
          <div className="char-param-create" aria-label="新建自定义参数">
            <div className="char-field-grid">
              <label className="char-field">
                <span className="char-field__label">参数 ID（唯一）</span>
                <input
                  className="input"
                  value={draft.id}
                  spellCheck={false}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, id: event.target.value }));
                    setFormError(null);
                  }}
                />
              </label>
              <label className="char-field">
                <span className="char-field__label">显示名称</span>
                <input
                  className="input"
                  value={draft.label}
                  placeholder="例如：耳朵摆动"
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, label: event.target.value }));
                    setFormError(null);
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
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, max: event.target.value }));
                    setFormError(null);
                  }}
                />
              </label>
              <label className="char-field">
                <span className="char-field__label">默认值</span>
                <input
                  className="input"
                  type="number"
                  value={draft.default}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, default: event.target.value }));
                    setFormError(null);
                  }}
                />
              </label>
            </div>
            {formError ? (
              <p className="char-field__error" role="alert">
                {formError}
              </p>
            ) : null}
            <div className="char-mesh-actions">
              <button type="button" className="btn btn-xs btn-primary" onClick={submitCreate}>
                创建参数
              </button>
              <span className="char-hint">min &lt; max，默认值需在范围内；ID 不可与标准参数保留 ID 冲突。</span>
            </div>
          </div>
        ) : null}

        {parameters.length === 0 ? (
          <p className="char-muted">
            尚无参数。可一键添加标准参数，或新建自定义参数后为 ArtMesh / 变形器绑定并生成关键形。
          </p>
        ) : (
          <ul className="char-list">
            {parameters.map((def) => {
              const active = selection.kind === 'parameter' && selection.id === def.id;
              const standard = isStandardParameter(def);
              const locked = lockedParameters.includes(def.id);
              return (
                <li key={def.id} className={active ? 'char-list__item is-active' : 'char-list__item'}>
                  <button
                    type="button"
                    className="char-list__row-btn"
                    onClick={() => select({ kind: 'parameter', id: def.id })}
                  >
                    <span className="char-list__name">
                      {def.label || def.id}
                      <span className="char-tag">{def.id}</span>
                      {standard ? (
                        <span className="char-tag char-tag--ok">标准</span>
                      ) : (
                        <span className="char-tag">自定义</span>
                      )}
                      {locked ? <span className="char-tag char-tag--warn">已锁</span> : null}
                    </span>
                    <span className="char-list__meta">
                      默认 {formatNumber(def.default)} · [{formatNumber(def.min)}, {formatNumber(def.max)}]
                    </span>
                  </button>
                  <button
                    type="button"
                    className={locked ? 'char-icon-btn is-locked' : 'char-icon-btn'}
                    title={locked ? '解锁参数' : '锁定参数'}
                    aria-label={locked ? `解锁参数 ${def.id}` : `锁定参数 ${def.id}`}
                    aria-pressed={locked}
                    onClick={() => toggleParameterLock(def.id)}
                  >
                    {locked ? '锁' : '解'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

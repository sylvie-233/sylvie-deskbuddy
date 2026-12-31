'use client';

import { useEffect, useState } from 'react';
import type { CharacterPhysicsEntry } from '@deskbuddy/types';
import {
  MAX_PHYSICS_INPUTS,
  PHYSICS_DAMPING_MAX,
  PHYSICS_DAMPING_MIN,
  PHYSICS_GRAVITY_MAX,
  PHYSICS_GRAVITY_MIN,
  PHYSICS_MAX_SPEED_MAX,
  PHYSICS_MAX_SPEED_MIN,
  PHYSICS_STIFFNESS_MAX,
  PHYSICS_STIFFNESS_MIN,
  PHYSICS_WEIGHT_MAX,
  PHYSICS_WEIGHT_MIN,
  PHYSICS_WIND_MAX,
  PHYSICS_WIND_MIN,
  deletePhysicsEntry,
  duplicatePhysicsEntry,
  fieldsToPhysics,
  physicsToFields,
  suggestPhysicsInputParameter,
  updatePhysicsEntry,
  validatePhysicsFields,
} from '../../../lib';
import type { PhysicsFields } from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

interface PhysicsInputDraft {
  parameter: string;
  weight: string;
}

interface PhysicsDraft {
  id: string;
  name: string;
  output: string;
  inputs: PhysicsInputDraft[];
  stiffness: string;
  damping: string;
  gravity: string;
  wind: string;
  maxSpeed: string;
}

function buildDraft(entry: CharacterPhysicsEntry): PhysicsDraft {
  const fields = physicsToFields(entry);
  return {
    id: fields.id,
    name: fields.name,
    output: fields.output,
    inputs: fields.inputs.map((input) => ({
      parameter: input.parameter,
      weight: String(input.weight),
    })),
    stiffness: String(fields.stiffness),
    damping: String(fields.damping),
    gravity: String(fields.gravity),
    wind: String(fields.wind),
    maxSpeed: String(fields.maxSpeed),
  };
}

function formatDebugNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function parseDraftNumber(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return Number.NaN;
  return Number(trimmed);
}

function fieldsFromDraft(draft: PhysicsDraft): PhysicsFields {
  return {
    id: draft.id.trim(),
    name: draft.name.trim(),
    output: draft.output.trim(),
    inputs: draft.inputs.map((input) => ({
      parameter: input.parameter.trim(),
      weight: parseDraftNumber(input.weight),
    })),
    stiffness: parseDraftNumber(draft.stiffness),
    damping: parseDraftNumber(draft.damping),
    gravity: parseDraftNumber(draft.gravity),
    wind: parseDraftNumber(draft.wind),
    maxSpeed: parseDraftNumber(draft.maxSpeed),
  };
}

/** 选中物理项属性：输入/输出、刚度/阻尼等参数编辑、实时校验与稳定性警告、复制/删除/重置状态 */
export default function PhysicsPropertiesCard() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const updateProject = useEditorStore((state) => state.updateProject);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);
  const previewDebug = useCharacterUiStore((state) => state.previewDebug);
  const showLayerDebug = useCharacterUiStore((state) => state.showLayerDebug);
  const setShowLayerDebug = useCharacterUiStore((state) => state.setShowLayerDebug);

  const document = project.characterModel.document;
  const entry =
    selection.kind === 'physics' && selection.id
      ? document.physics.find((item) => item.id === selection.id)
      : undefined;
  const syncKey = entry ? JSON.stringify(physicsToFields(entry)) : 'missing';

  const [draft, setDraft] = useState<PhysicsDraft>(() =>
    entry
      ? buildDraft(entry)
      : {
          id: '',
          name: '',
          output: '',
          inputs: [],
          stiffness: '4',
          damping: '1.5',
          gravity: '0',
          wind: '0',
          maxSpeed: '4',
        },
  );
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.physics.find((item) => item.id === selection.id);
    if (!latest) return;
    setDraft(buildDraft(latest));
    setFormError(null);
  }, [syncKey, selection.id]);

  if (!entry) {
    return (
      <section className="char-card" aria-label="物理属性">
        <div className="char-card__head">
          <h3 className="char-card__title">物理属性</h3>
        </div>
        <p className="char-muted">请选择一个物理项进行编辑。</p>
      </section>
    );
  }

  const fields = fieldsFromDraft(draft);
  const validation = validatePhysicsFields(fields, document, { ignoreId: entry.id });
  const liveErrors = validation.errors;
  const liveWarnings = validation.warnings;
  const dirty =
    JSON.stringify(fieldsToPhysics(fields)) !==
    JSON.stringify(fieldsToPhysics(physicsToFields(entry)));
  const usedOutputsByOthers = new Map(
    document.physics
      .filter((item) => item.id !== entry.id)
      .map((item) => [item.output, item.name || item.id] as const),
  );
  const outputSet = new Set(document.physics.map((item) => item.output));
  const suggestInput = suggestPhysicsInputParameter(document, fields, entry.id);
  const canAddInput = draft.inputs.length < MAX_PHYSICS_INPUTS && suggestInput !== '';
  const livePhysicsState = previewDebug?.physicsStates.find((state) => state.id === entry.id);

  const resetDraft = () => {
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.physics.find((item) => item.id === entry.id);
    if (latest) setDraft(buildDraft(latest));
    setFormError(null);
  };

  const updateInput = (index: number, patch: Partial<PhysicsInputDraft>) => {
    setDraft((prev) => ({
      ...prev,
      inputs: prev.inputs.map((input, i) => (i === index ? { ...input, ...patch } : input)),
    }));
    setFormError(null);
  };

  const handleAddInput = () => {
    if (!canAddInput) return;
    const parameter = suggestInput || suggestPhysicsInputParameter(document, fields, entry.id);
    if (parameter === '') return;
    setDraft((prev) => ({
      ...prev,
      inputs: [...prev.inputs, { parameter, weight: '1' }],
    }));
    setFormError(null);
  };

  const handleRemoveInput = (index: number) => {
    if (draft.inputs.length <= 1) return;
    setDraft((prev) => ({
      ...prev,
      inputs: prev.inputs.filter((_, i) => i !== index),
    }));
    setFormError(null);
  };

  const handleApply = () => {
    if (!dirty || liveErrors.length > 0) return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const current = latestModel.document.physics.find((item) => item.id === entry.id);
    if (!current) {
      setFormError('物理项已不存在');
      return;
    }
    const result = updatePhysicsEntry(latestModel, current.id, fields);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    if (result.entry.id !== current.id) {
      select({ kind: 'physics', id: result.entry.id });
    }
    setFormError(null);
    const warningText = result.warnings.length > 0 ? `（${result.warnings.join('；')}）` : '';
    setStatusMessage(`已保存物理项「${result.entry.name || result.entry.id}」${warningText}`);
  };

  const handleDuplicate = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = duplicatePhysicsEntry(latestModel, entry.id);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: 'physics', id: result.entry.id });
    setStatusMessage(`已复制为物理项「${result.entry.name || result.entry.id}」`);
  };

  const handleDelete = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const current = latestModel.document.physics.find((item) => item.id === entry.id);
    if (!current) return;
    const name = current.name || current.id;
    const message = `删除物理项「${name}」(${current.id})？输出参数「${current.output}」将恢复为普通参数。`;
    if (!window.confirm(message)) return;
    const result = deletePhysicsEntry(latestModel, current.id);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: null, id: null });
    setStatusMessage(`已删除物理项「${name}」`);
  };

  const handleResetState = () => {
    useCharacterUiStore.getState().resetPhysicsState();
    setStatusMessage(`已重置物理状态「${entry.name || entry.id}」（x/v 归零）`);
  };

  return (
    <section className="char-card" aria-label="物理属性">
      <div className="char-card__head">
        <h3 className="char-card__title">物理属性</h3>
        <div className="char-card__actions">
          <button type="button" className="btn btn-xs" onClick={handleDuplicate} title="复制为新物理项">
            复制
          </button>
          <button
            type="button"
            className="btn btn-xs btn-danger-text"
            onClick={handleDelete}
            title="删除物理项"
          >
            删除
          </button>
        </div>
      </div>

      <div className="char-form">
        <div className="char-field-grid">
          <label className="char-field">
            <span className="char-field__label">物理 ID（唯一）</span>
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
              placeholder="例如：头发惯性"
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

        <label className="char-field">
          <span className="char-field__label">输出参数 output（唯一，且不能再作为任何物理项的输入）</span>
          <select
            className="select"
            value={draft.output}
            onChange={(event) => {
              setDraft((prev) => ({ ...prev, output: event.target.value }));
              setFormError(null);
            }}
          >
            {!document.parameters.some((def) => def.id === draft.output) ? (
              <option value={draft.output}>{draft.output || '（未选择）'}</option>
            ) : null}
            {document.parameters.map((def) => {
              const owner = usedOutputsByOthers.get(def.id);
              return (
                <option key={def.id} value={def.id}>
                  {def.label || def.id} ({def.id}){owner ? ` · 已被「${owner}」输出` : ''}
                </option>
              );
            })}
          </select>
          <span className="char-muted">
            范围 [{document.parameters.find((def) => def.id === draft.output)?.min ?? '?'},{' '}
            {document.parameters.find((def) => def.id === draft.output)?.max ?? '?'}] · 静止平衡点为区间中点
          </span>
        </label>

        <div className="char-field">
          <span className="char-field__label">
            输入参数 inputs（1~{MAX_PHYSICS_INPUTS} 个，权重范围 [{PHYSICS_WEIGHT_MIN}, {PHYSICS_WEIGHT_MAX}] 且非 0）
          </span>
          <ul className="char-expr-param-list">
            {draft.inputs.map((input, index) => (
              <li key={`${index}-${input.parameter}`} className="char-expr-param">
                <div className="char-expr-param__row">
                  <select
                    className="select char-physics-input__param"
                    aria-label={`输入 ${index + 1} 参数`}
                    value={input.parameter}
                    onChange={(event) => updateInput(index, { parameter: event.target.value })}
                  >
                    {!document.parameters.some((def) => def.id === input.parameter) ? (
                      <option value={input.parameter}>{input.parameter || '（未选择）'}</option>
                    ) : null}
                    {document.parameters.map((def) => (
                      <option key={def.id} value={def.id}>
                        {def.label || def.id} ({def.id})
                        {outputSet.has(def.id) ? ' · 物理输出' : ''}
                      </option>
                    ))}
                  </select>
                  <input
                    className="input char-expr-param__value"
                    type="number"
                    min={PHYSICS_WEIGHT_MIN}
                    max={PHYSICS_WEIGHT_MAX}
                    step={0.1}
                    value={input.weight}
                    aria-label={`输入 ${index + 1} 权重`}
                    onChange={(event) => updateInput(index, { weight: event.target.value })}
                  />
                  <button
                    type="button"
                    className="btn btn-xs btn-danger-text"
                    disabled={draft.inputs.length <= 1}
                    title={draft.inputs.length <= 1 ? '至少保留一个输入参数' : '移除该输入参数'}
                    onClick={() => handleRemoveInput(index)}
                  >
                    移除
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="char-expr-actions">
            <button
              type="button"
              className="btn btn-xs"
              disabled={!canAddInput}
              title={
                draft.inputs.length >= MAX_PHYSICS_INPUTS
                  ? `最多 ${MAX_PHYSICS_INPUTS} 个输入参数`
                  : suggestInput === ''
                    ? '没有可添加的输入参数'
                    : `添加参数「${suggestInput}」`
              }
              onClick={handleAddInput}
            >
              添加输入{suggestInput ? `（${suggestInput}）` : ''}
            </button>
          </div>
        </div>

        <div className="char-field-grid char-field-grid--3">
          <label className="char-field">
            <span className="char-field__label">
              刚度 stiffness ({PHYSICS_STIFFNESS_MIN}~{PHYSICS_STIFFNESS_MAX})
            </span>
            <input
              className="input"
              type="number"
              min={PHYSICS_STIFFNESS_MIN}
              max={PHYSICS_STIFFNESS_MAX}
              step={0.5}
              value={draft.stiffness}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, stiffness: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">
              阻尼 damping ({PHYSICS_DAMPING_MIN}~{PHYSICS_DAMPING_MAX})
            </span>
            <input
              className="input"
              type="number"
              min={PHYSICS_DAMPING_MIN}
              max={PHYSICS_DAMPING_MAX}
              step={0.1}
              value={draft.damping}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, damping: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">
              最大速度 maxSpeed ({PHYSICS_MAX_SPEED_MIN}~{PHYSICS_MAX_SPEED_MAX})
            </span>
            <input
              className="input"
              type="number"
              min={PHYSICS_MAX_SPEED_MIN}
              max={PHYSICS_MAX_SPEED_MAX}
              step={0.5}
              value={draft.maxSpeed}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, maxSpeed: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
        </div>
        <div className="char-field-grid">
          <label className="char-field">
            <span className="char-field__label">
              重力 gravity ({PHYSICS_GRAVITY_MIN}~{PHYSICS_GRAVITY_MAX})
            </span>
            <input
              className="input"
              type="number"
              min={PHYSICS_GRAVITY_MIN}
              max={PHYSICS_GRAVITY_MAX}
              step={0.1}
              value={draft.gravity}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, gravity: event.target.value }));
                setFormError(null);
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">
              风力 wind ({PHYSICS_WIND_MIN}~{PHYSICS_WIND_MAX})
            </span>
            <input
              className="input"
              type="number"
              min={PHYSICS_WIND_MIN}
              max={PHYSICS_WIND_MAX}
              step={0.1}
              value={draft.wind}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, wind: event.target.value }));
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
        {liveWarnings.length > 0 ? (
          <ul className="char-issue-list">
            {liveWarnings.map((message, index) => (
              <li key={`${message}-${index}`} className="char-issue is-warn">
                <span>{message}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="char-physics-live" aria-label="物理实时状态">
          <span className="char-field__label">实时调试 x/v</span>
          {livePhysicsState ? (
            <span className="char-tag char-tag--ok" data-testid="physics-live-state">
              x {formatDebugNumber(livePhysicsState.x)} · v {formatDebugNumber(livePhysicsState.v)}
            </span>
          ) : (
            <span className="char-muted">
              {showLayerDebug
                ? '当前预览模式暂无物理状态（切换待机/动作播放或手动预览）'
                : '开启「层级调试」后在预览中实时刷新 x/v'}
            </span>
          )}
          {!showLayerDebug ? (
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => setShowLayerDebug(true)}
              title="在舞台右上角显示参数层与物理 x/v 调试面板"
            >
              开启层级调试
            </button>
          ) : null}
        </div>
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
            应用修改
          </button>
          <button type="button" className="btn btn-sm" disabled={!dirty} onClick={resetDraft}>
            重置
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleResetState}
            title="将 PhysicsSimulator 的 x/v 归零（不改配置）"
          >
            重置物理状态
          </button>
        </div>
      </div>
    </section>
  );
}

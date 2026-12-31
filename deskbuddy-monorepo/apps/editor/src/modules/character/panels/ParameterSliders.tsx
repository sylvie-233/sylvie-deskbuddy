'use client';

import { useEffect, useState } from 'react';
import type { CharacterParameterDef } from '@deskbuddy/types';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

function formatValue(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function sliderStep(def: CharacterParameterDef): number {
  const span = Math.max(0.0001, def.max - def.min);
  if (span <= 1) return 0.01;
  if (span <= 20) return 0.05;
  return 0.5;
}

interface ParameterSliderRowProps {
  def: CharacterParameterDef;
  value: number;
  overridden: boolean;
  locked: boolean;
  onValueChange: (value: number) => void;
  onReset: () => void;
  onToggleLock: () => void;
}

function ParameterSliderRow({
  def,
  value,
  overridden,
  locked,
  onValueChange,
  onReset,
  onToggleLock,
}: ParameterSliderRowProps) {
  const [draft, setDraft] = useState(() => formatValue(value));

  useEffect(() => {
    setDraft(formatValue(value));
  }, [value]);

  const commitDraft = () => {
    const trimmed = draft.trim();
    const parsed = Number(trimmed);
    if (trimmed.length === 0 || !Number.isFinite(parsed)) {
      setDraft(formatValue(value));
      return;
    }
    const clamped = Math.min(def.max, Math.max(def.min, parsed));
    if (clamped !== value) onValueChange(clamped);
    setDraft(formatValue(clamped));
  };

  return (
    <div className={locked ? 'char-param-row is-locked' : 'char-param-row'} data-param-id={def.id}>
      <div className="char-param-row__head">
        <span className="char-param-row__name" title={`${def.label || def.id} (${def.id})`}>
          {def.label || def.id}
          {def.standard ? <span className="char-tag">标准</span> : null}
        </span>
        <input
          className="input char-param-row__input"
          type="number"
          min={def.min}
          max={def.max}
          step={sliderStep(def)}
          value={draft}
          disabled={locked}
          aria-label={`${def.label || def.id} 数值`}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitDraft}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              setDraft(formatValue(value));
              event.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          className={locked ? 'char-icon-btn is-locked' : 'char-icon-btn'}
          title={locked ? '解锁参数' : '锁定参数（禁止滑杆与数值修改）'}
          aria-label={locked ? `解锁参数 ${def.id}` : `锁定参数 ${def.id}`}
          aria-pressed={locked}
          onClick={onToggleLock}
        >
          {locked ? '锁' : '解'}
        </button>
        <button
          type="button"
          className="char-icon-btn"
          title="重置为默认值"
          aria-label={`重置参数 ${def.id}`}
          disabled={!overridden || locked}
          onClick={onReset}
        >
          ↺
        </button>
      </div>
      <input
        className="char-range"
        type="range"
        min={def.min}
        max={def.max}
        step={sliderStep(def)}
        value={Math.min(def.max, Math.max(def.min, value))}
        disabled={locked}
        aria-label={`${def.label || def.id} 参数`}
        onChange={(event) => onValueChange(Number(event.target.value))}
      />
      <div className="char-param-row__foot">
        <span>{formatValue(def.min)}</span>
        <span className="char-param-row__default">默认 {formatValue(def.default)}</span>
        <span>{formatValue(def.max)}</span>
      </div>
    </div>
  );
}

/** 参数滑杆：驱动手动预览与关键形编辑时的参数值（改动数值会退出关键形、进入手动插值预览） */
export default function ParameterSliders() {
  const parameters = useEditorStore((state) => state.project.characterModel.document.parameters);
  const parameterValues = useCharacterUiStore((state) => state.parameterValues);
  const lockedParameters = useCharacterUiStore((state) => state.lockedParameters);
  const setParameterValue = useCharacterUiStore((state) => state.setParameterValue);
  const resetParameterValue = useCharacterUiStore((state) => state.resetParameterValue);
  const resetParametersExcept = useCharacterUiStore((state) => state.resetParametersExcept);
  const toggleParameterLock = useCharacterUiStore((state) => state.toggleParameterLock);
  const setPreviewMode = useCharacterUiStore((state) => state.setPreviewMode);
  const setMotionPlaying = useCharacterUiStore((state) => state.setMotionPlaying);
  const setActiveKeyform = useCharacterUiStore((state) => state.setActiveKeyform);

  const overriddenCount = parameters.filter(
    (def) => def.id in parameterValues && !lockedParameters.includes(def.id),
  ).length;

  const changeValue = (id: string, value: number) => {
    // 手动调整滑杆 → 退出关键形编辑，预览多线性插值结果
    setMotionPlaying(false);
    setPreviewMode('manual');
    setActiveKeyform(null);
    setParameterValue(id, value);
  };

  return (
    <section className="char-card" aria-label="参数滑杆">
      <div className="char-card__head">
        <h3 className="char-card__title">预览参数</h3>
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick={() => {
            setActiveKeyform(null);
            resetParametersExcept(lockedParameters);
          }}
          disabled={overriddenCount === 0}
          title="将未锁定参数重置为默认值"
        >
          全部重置
        </button>
      </div>
      {parameters.length === 0 ? (
        <p className="char-muted">暂无参数。可在「参数」分区添加标准参数或自定义参数。</p>
      ) : (
        <div className="char-param-list">
          {parameters.map((def) => {
            const overridden = def.id in parameterValues;
            const value = overridden ? (parameterValues[def.id] ?? def.default) : def.default;
            const locked = lockedParameters.includes(def.id);
            return (
              <ParameterSliderRow
                key={def.id}
                def={def}
                value={Math.min(def.max, Math.max(def.min, value))}
                overridden={overridden}
                locked={locked}
                onValueChange={(next) => changeValue(def.id, next)}
                onReset={() => {
                  setActiveKeyform(null);
                  resetParameterValue(def.id);
                }}
                onToggleLock={() => toggleParameterLock(def.id)}
              />
            );
          })}
        </div>
      )}
      <p className="char-hint">
        拖动滑杆或输入数值即进入多线性插值预览；要编辑关键形，请在「参数」分区选择关键形单元格。
      </p>
    </section>
  );
}

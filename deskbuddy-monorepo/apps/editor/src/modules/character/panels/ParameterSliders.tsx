'use client';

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

/** 参数滑杆：驱动手动预览与关键形编辑时的参数值 */
export default function ParameterSliders() {
  const parameters = useEditorStore((state) => state.project.characterModel.document.parameters);
  const parameterValues = useCharacterUiStore((state) => state.parameterValues);
  const setParameterValue = useCharacterUiStore((state) => state.setParameterValue);
  const resetParameterValue = useCharacterUiStore((state) => state.resetParameterValue);
  const resetAllParameters = useCharacterUiStore((state) => state.resetAllParameters);

  const overriddenCount = parameters.filter((def) => def.id in parameterValues).length;

  return (
    <section className="char-card" aria-label="参数滑杆">
      <div className="char-card__head">
        <h3 className="char-card__title">预览参数</h3>
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick={() => resetAllParameters()}
          disabled={overriddenCount === 0}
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
            const clamped = Math.min(def.max, Math.max(def.min, value));
            return (
              <div key={def.id} className="char-param-row">
                <div className="char-param-row__head">
                  <span className="char-param-row__name" title={def.id}>
                    {def.label || def.id}
                  </span>
                  <span className="char-param-row__value">
                    {formatValue(clamped)}
                    <span className="char-param-row__range">
                      {' '}
                      [{formatValue(def.min)}, {formatValue(def.max)}]
                    </span>
                  </span>
                  {overridden ? (
                    <button
                      type="button"
                      className="char-icon-btn"
                      title="重置为默认值"
                      onClick={() => resetParameterValue(def.id)}
                    >
                      ↺
                    </button>
                  ) : null}
                </div>
                <input
                  className="char-range"
                  type="range"
                  min={def.min}
                  max={def.max}
                  step={sliderStep(def)}
                  value={clamped}
                  aria-label={`${def.label || def.id} 参数`}
                  onChange={(event) => setParameterValue(def.id, Number(event.target.value))}
                />
                <div className="char-param-row__foot">
                  <span>{formatValue(def.min)}</span>
                  <span className="char-param-row__default">默认 {formatValue(def.default)}</span>
                  <span>{formatValue(def.max)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

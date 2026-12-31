'use client';

import { useMemo } from 'react';
import type { CharacterParameterLayerSnapshot } from '@deskbuddy/core';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

const LAYER_DEFS: readonly {
  key: keyof Omit<CharacterParameterLayerSnapshot, 'final' | 'clamped'>;
  label: string;
  tone: string;
}[] = [
  { key: 'base', label: '基础/滑杆', tone: 'base' },
  { key: 'idle', label: '待机', tone: 'idle' },
  { key: 'expression', label: '表情', tone: 'expression' },
  { key: 'action', label: '动作', tone: 'action' },
  { key: 'physics', label: '物理', tone: 'physics' },
  { key: 'mouth', label: '口型', tone: 'mouth' },
  { key: 'blink', label: '眨眼', tone: 'blink' },
];

const MODE_LABELS: Record<string, string> = {
  manual: '手动参数',
  idle: '待机播放',
  motion: '动作播放',
  paused: '时间轴暂停',
};

function formatNumber(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * 参数层调试面板（E-18）：显示最终参数及每层来源
 * （基础/滑杆 → 待机 → 表情 → 动作 → 物理 → 口型 → 眨眼 → clamp）。
 */
export default function LayerDebugPanel() {
  const showLayerDebug = useCharacterUiStore((state) => state.showLayerDebug);
  const setShowLayerDebug = useCharacterUiStore((state) => state.setShowLayerDebug);
  const debug = useCharacterUiStore((state) => state.previewDebug);
  const document = useEditorStore((state) => state.project.characterModel.document);
  const parameterLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const def of document.parameters) map.set(def.id, def.label || def.id);
    return map;
  }, [document.parameters]);
  const physicsNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of document.physics) map.set(entry.id, entry.name || entry.id);
    return map;
  }, [document.physics]);

  if (!showLayerDebug) return null;

  const layers = debug?.layers ?? null;
  const clamped = new Set(layers?.clamped ?? []);
  const rows = document.parameters.map((def) => {
    const writers: { label: string; tone: string; value: number }[] = [];
    let lastTone = '';
    if (layers) {
      for (const layer of LAYER_DEFS) {
        const record = layers[layer.key];
        if (Object.prototype.hasOwnProperty.call(record, def.id)) {
          const value = record[def.id] ?? 0;
          writers.push({ label: layer.label, tone: layer.tone, value });
          lastTone = layer.tone;
        }
      }
    }
    return {
      id: def.id,
      label: parameterLabels.get(def.id) ?? def.id,
      final: layers?.final[def.id] ?? debug?.parameters[def.id],
      writers,
      lastTone,
      clamped: clamped.has(def.id),
    };
  });

  return (
    <div className="char-layer-debug" aria-label="参数层调试面板" data-testid="character-layer-debug">
      <div className="char-layer-debug__head">
        <span className="char-layer-debug__title">参数层调试</span>
        {debug ? (
          <span className="char-layer-debug__meta">
            {MODE_LABELS[debug.mode] ?? debug.mode}
            {debug.motionId ? ` · ${debug.motionId}` : ''}
            {debug.mode === 'motion' || debug.mode === 'paused'
              ? ` · ${Math.round(debug.timeMs)}ms`
              : ''}
          </span>
        ) : (
          <span className="char-layer-debug__meta">等待预览帧…</span>
        )}
        <div className="char-layer-debug__badges">
          {debug?.speaking ? (
            <span className="char-tag char-tag--ok">口型 {formatNumber(debug.speechSpeed)}x</span>
          ) : null}
          {debug?.blinkActive ? <span className="char-tag char-tag--ok">眨眼中</span> : null}
        </div>
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick={() => setShowLayerDebug(false)}
          title="关闭调试面板"
        >
          关闭
        </button>
      </div>
      {layers ? (
        <div className="char-layer-debug__body">
          <ul className="char-layer-debug__list">
            {rows.map((row) => (
              <li key={row.id} className="char-layer-debug__row">
                <span className="char-layer-debug__name" title={row.id}>
                  {row.label}
                </span>
                <span className="char-layer-debug__value">{formatNumber(row.final)}</span>
                <span className="char-layer-debug__sources">
                  {row.writers.length === 0 ? (
                    <span className="char-layer-debug__none">未写入</span>
                  ) : (
                    row.writers.map((writer, index) => (
                      <span
                        key={`${row.id}-${writer.tone}-${index}`}
                        className={`char-layer-tag char-layer-tag--${writer.tone}${
                          writer.tone === row.lastTone && index === row.writers.length - 1
                            ? ' is-final'
                            : ''
                        }`}
                        title={`${writer.label}层写入 ${formatNumber(writer.value)}`}
                      >
                        {writer.label} {formatNumber(writer.value)}
                      </span>
                    ))
                  )}
                  {row.clamped ? (
                    <span className="char-layer-tag char-layer-tag--clamp" title="最终值被参数范围 clamp">
                      clamp
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          {debug && debug.physicsStates.length > 0 ? (
            <div className="char-layer-debug__physics">
              <span className="char-layer-debug__title">物理状态 x/v</span>
              <ul className="char-layer-debug__physics-list">
                {debug.physicsStates.map((physicsState) => {
                  const ratio = Math.min(1, Math.max(0, (physicsState.x + 1) / 2));
                  return (
                    <li key={physicsState.id} className="char-layer-debug__physics-row">
                      <span className="char-layer-debug__name" title={physicsState.id}>
                        {physicsNames.get(physicsState.id) ?? physicsState.id} →{' '}
                        {parameterLabels.get(physicsState.output) ?? physicsState.output}
                      </span>
                      <span className="char-layer-debug__value">
                        x {formatNumber(physicsState.x)} · v {formatNumber(physicsState.v)}
                      </span>
                      <span
                        className="char-layer-debug__physics-bar"
                        title={`x = ${formatNumber(physicsState.x)}（归一化范围 -1 ~ 1）`}
                      >
                        <span style={{ width: `${ratio * 100}%` }} />
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          <p className="char-layer-debug__hint">
            优先级：基础/滑杆 → 待机 → 表情 → 动作 → 物理 → 口型 → 眨眼 → clamp（与桌面 core 一致）；加粗标签为最终生效来源。
          </p>
        </div>
      ) : (
        <p className="char-muted">开启预览后将显示各参数层来源。</p>
      )}
    </div>
  );
}

'use client';

import { useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { PerformanceBeat, PerformanceEvent, PerformanceTuningOverride } from '@deskbuddy/types';
import NumberField from '../../components/NumberField';
import {
  ACTION_LABEL_TEXT,
  DEFAULT_TUNING,
  EVENT_LABEL_TEXT,
  PERFORMANCE_EVENTS,
  resolvePerformanceTuning,
  updateTuningOverride,
} from '../../lib';
import { useEditorStore } from '../../store/editorStore';
import {
  BEAT_FIELDS,
  BEAT_ORDER_HINT,
  beatFieldMax,
  beatWarnings,
  candidateBeatDuration,
  clampBeatValue,
  computeBeatRows,
  describeBeatOrder,
  resolveEventBeat,
  truncateText,
} from './performanceHelpers';
import type { BeatClampOptions, BeatRow } from './performanceHelpers';

type EditMode = 'candidate' | 'event';
type BeatFieldKey = keyof PerformanceBeat;

const RULER_STEP_MS = 500;
const MAX_ALL_EVENTS = PERFORMANCE_EVENTS.length;

function buildRulerTicks(totalMs: number): number[] {
  const total = Math.max(0, totalMs);
  const ticks: number[] = [];
  for (let value = 0; value <= total; value += RULER_STEP_MS) ticks.push(value);
  const last = ticks[ticks.length - 1];
  if (last === undefined || last < total) ticks.push(total);
  return ticks;
}

function formatPercent(value: number, total: number): string {
  if (total <= 0) return '0%';
  return `${Math.min(100, Math.max(0, (value / total) * 100))}%`;
}

/**
 * 节拍时间线面板：选择候选（默认首条）或事件默认节拍，
 * 用数值输入、滑杆与可视化拖拽条编辑 lineDelayMs / actionStartMs / effectStartMs / holdMs，
 * 写入 project.tuningOverride.defaultBeats[event]。
 */
export default function BeatTimelinePanel() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const updateProject = useEditorStore((state) => state.updateProject);

  const selectionCandidate =
    selection.kind === 'candidate' && selection.id
      ? project.candidates.find((candidate) => candidate.id === selection.id)
      : undefined;

  const [targetCandidateId, setTargetCandidateId] = useState<string | null>(null);
  const [mode, setMode] = useState<EditMode>('candidate');
  const [eventState, setEventState] = useState<PerformanceEvent>(
    selectionCandidate?.event ?? project.candidates[0]?.event ?? 'success',
  );

  const explicitCandidate =
    targetCandidateId !== null
      ? project.candidates.find((candidate) => candidate.id === targetCandidateId)
      : undefined;
  const effectiveCandidate =
    mode === 'candidate' ? (explicitCandidate ?? selectionCandidate ?? project.candidates[0]) : undefined;
  const activeEvent: PerformanceEvent =
    mode === 'candidate' && effectiveCandidate ? effectiveCandidate.event : eventState;

  const tuning = resolvePerformanceTuning(project.tuningOverride);
  const maxSegmentMs = Math.max(0, Number.isFinite(tuning.maxSegmentDurationMs) ? tuning.maxSegmentDurationMs : 0);
  const bubbleDurationMs = Math.max(0, tuning.bubbleDurationMs);

  const beat = resolveEventBeat(project, activeEvent);

  const candidateHasEffects = (effectiveCandidate?.effects?.length ?? 0) > 0;
  const hasEffects = effectiveCandidate ? candidateHasEffects : true;

  const clampOptions: BeatClampOptions = {
    durationMs: effectiveCandidate ? effectiveCandidate.durationMs : undefined,
    maxSegmentMs,
  };
  const durationMs = effectiveCandidate
    ? candidateBeatDuration(project, effectiveCandidate)
    : maxSegmentMs;

  const rows = computeBeatRows(beat, { durationMs, bubbleDurationMs, hasEffects });
  const warnings = beatWarnings(beat, { durationMs, hasEffects });
  const orderText = describeBeatOrder(beat, hasEffects);
  const ticks = buildRulerTicks(durationMs);

  const overrideExists = project.tuningOverride.defaultBeats?.[activeEvent] !== undefined;

  const writeBeat = (patch: Partial<PerformanceBeat>) => {
    updateProject((current) => {
      const beats: NonNullable<PerformanceTuningOverride['defaultBeats']> = {};
      beats[activeEvent] = patch;
      return updateTuningOverride(current, { defaultBeats: beats });
    });
  };

  const writeBeatValue = (field: BeatFieldKey, raw: number) => {
    const clamped = clampBeatValue(field, raw, clampOptions);
    if (clamped === beat[field]) return;
    writeBeat({ [field]: clamped } as Partial<PerformanceBeat>);
  };

  const handleModeChange = (nextMode: EditMode) => {
    if (nextMode === 'event' && effectiveCandidate) setEventState(effectiveCandidate.event);
    setMode(nextMode);
  };

  const handleResetCurrent = () => {
    const defaults = DEFAULT_TUNING.defaultBeats[activeEvent];
    writeBeat({ ...defaults });
  };

  const handleApplyAll = () => {
    if (typeof window !== 'undefined') {
      const confirmed = window.confirm(
        `将当前「${EVENT_LABEL_TEXT[activeEvent]}」节拍（台词 +${beat.lineDelayMs}ms / 动作 +${beat.actionStartMs}ms / 特效 +${beat.effectStartMs}ms / 停留 ${beat.holdMs}ms）应用到全部 ${MAX_ALL_EVENTS} 个事件？`,
      );
      if (!confirmed) return;
    }
    updateProject((current) => {
      const beats: NonNullable<PerformanceTuningOverride['defaultBeats']> = {};
      for (const event of PERFORMANCE_EVENTS) {
        beats[event] = { ...beat };
      }
      return updateTuningOverride(current, { defaultBeats: beats });
    });
  };

  const selectEventForEdit = (event: PerformanceEvent) => {
    setEventState(event);
    setMode('event');
  };

  const candidateCount = project.candidates.length;

  return (
    <div className="beat-layout">
      <div className="beat-top perf-card">
        <div className="beat-selectors">
          <label className="perf-field">
            <span className="field-label">编辑目标</span>
            <select
              className="select select-sm"
              value={mode}
              onChange={(event) => handleModeChange(event.target.value as EditMode)}
            >
              <option value="candidate" disabled={candidateCount === 0}>
                按候选编辑（默认首条候选）
              </option>
              <option value="event">按事件默认节拍</option>
            </select>
          </label>

          {mode === 'candidate' && effectiveCandidate ? (
            <label className="perf-field beat-candidate-select">
              <span className="field-label">候选（共 {candidateCount} 条）</span>
              <select
                className="select select-sm"
                value={effectiveCandidate.id}
                onChange={(event) => setTargetCandidateId(event.target.value)}
              >
                {project.candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.id} · {EVENT_LABEL_TEXT[candidate.event]} ·{' '}
                    {ACTION_LABEL_TEXT[candidate.action] ?? candidate.action} · {candidate.durationMs}ms
                    {(candidate.effects?.length ?? 0) > 0
                      ? ` · 特效 ${(candidate.effects ?? []).length}`
                      : ' · 无特效'}
                  </option>
                ))}
              </select>
              <span className="hint">
                当前候选 {truncateText(effectiveCandidate.id, 24)} 使用事件「
                {EVENT_LABEL_TEXT[activeEvent]}」的默认节拍；同一事件下的全部候选共享该组节拍。
              </span>
            </label>
          ) : (
            <label className="perf-field">
              <span className="field-label">事件（defaultBeats[event]）</span>
              <select
                className="select select-sm"
                value={eventState}
                onChange={(event) => setEventState(event.target.value as PerformanceEvent)}
              >
                {PERFORMANCE_EVENTS.map((event) => (
                  <option key={event} value={event}>
                    {EVENT_LABEL_TEXT[event]}（{event}）
                  </option>
                ))}
              </select>
              <span className="hint">
                {candidateCount === 0
                  ? '当前工程没有候选，默认按事件编辑通用节拍。'
                  : '未关联候选，按单段上限预览停留上限与时间线刻度。'}
              </span>
            </label>
          )}
        </div>

        <div className="beat-summary">
          <div className="beat-summary-item">
            <span className="field-label">事件</span>
            <span className="beat-summary-value">
              <span className="perf-chip perf-chip-event">{EVENT_LABEL_TEXT[activeEvent]}</span>
              <code className="mono">{activeEvent}</code>
            </span>
          </div>
          <div className="beat-summary-item">
            <span className="field-label">脚本演出时长</span>
            <span className="beat-summary-value mono">{durationMs}ms</span>
          </div>
          <div className="beat-summary-item">
            <span className="field-label">单段上限</span>
            <span className="beat-summary-value mono">{maxSegmentMs}ms</span>
          </div>
          <div className="beat-summary-item">
            <span className="field-label">气泡默认停留</span>
            <span className="beat-summary-value mono">{bubbleDurationMs}ms</span>
          </div>
          <div className="beat-summary-item">
            <span className="field-label">生效来源</span>
            <span className="beat-summary-value">
              {overrideExists ? (
                <span className="badge badge-accent">tuningOverride 覆盖</span>
              ) : (
                <span className="badge badge-muted">默认 5.7 节拍</span>
              )}
            </span>
          </div>
        </div>

        <div className="beat-actions">
          <button type="button" className="btn btn-sm" onClick={handleResetCurrent}>
            恢复当前事件默认节拍
          </button>
          <button type="button" className="btn btn-sm" onClick={handleApplyAll}>
            应用到所有事件
          </button>
          <span className="hint">
            修改实时写入 <code className="mono">tuningOverride.defaultBeats.{activeEvent}</code>，并随导出的 tuning 文件带出。
          </span>
        </div>
      </div>

      <div className="beat-body">
        <section className="beat-visual perf-card" aria-label="节拍可视化时间线">
          <header className="beat-card-head">
            <h3 className="perf-card-title">时间线预览（单位：ms）</h3>
            <span className="hint">
              {effectiveCandidate
                ? `候选时长 ${effectiveCandidate.durationMs}ms${effectiveCandidate.durationMs > maxSegmentMs ? `，超过单段上限，预览截断为 ${durationMs}ms` : ''}`
                : `未选候选，预览总长取单段上限 ${maxSegmentMs}ms`}
            </span>
          </header>

          <div className="beat-ruler" aria-hidden="true">
            {ticks.map((tick, index) => (
              <span
                key={tick}
                className={
                  index === 0
                    ? 'beat-tick beat-tick-first'
                    : index === ticks.length - 1
                      ? 'beat-tick beat-tick-last'
                      : 'beat-tick'
                }
                style={{ left: formatPercent(tick, durationMs) }}
              >
                {tick}
              </span>
            ))}
          </div>

          <div className="beat-rows">
            {rows.map((row) => {
              const fieldDef = BEAT_FIELDS.find((item) => item.key === row.field);
              const barProps = {
                row,
                totalMs: durationMs,
                value: beat[row.field],
                onCommit: writeBeatValue,
              };
              return (
                <div key={row.key} className={`beat-row beat-row-${row.key}${row.inactive ? ' is-inactive' : ''}`}>
                  <div className="beat-row-label">
                    <span className="beat-row-name">{row.label}</span>
                    <code className="mono beat-row-field">{row.field}</code>
                    <span className="beat-row-range mono">
                      {row.inactive ? '未启用' : `${row.startMs} → ${row.endMs}ms`}
                    </span>
                  </div>
                  <div className="beat-track" title={fieldDef?.hint}>
                    {ticks.map((tick) => (
                      <span
                        key={tick}
                        className="beat-grid-line"
                        style={{ left: formatPercent(tick, durationMs) }}
                        aria-hidden="true"
                      />
                    ))}
                    {row.inactive ? null : (
                      <BeatBarView {...barProps} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <p className="hint beat-drag-hint">
            直接拖动彩色条可调整起始时间（「停留」条向左拖增加停留、向右拖减少停留）；数值会被钳制在 0 与上限之间。
            {!hasEffects ? ' 当前候选没有特效，特效行未启用；仍可编辑事件默认特效起始。' : ''}
          </p>

          <div className="beat-order-box">
            <div className="beat-order-hint">{BEAT_ORDER_HINT}</div>
            <div className="beat-order-detail">{orderText}</div>
          </div>

          {warnings.length > 0 ? (
            <div className="beat-warnings" role="status">
              <strong>时序提示</strong>
              <ul>
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="ok-note">当前节拍时序无明显冲突。</p>
          )}

          <div className="beat-idle-note">
            <strong>时长与回落说明</strong>
            <p>
              每段演出最长 {maxSegmentMs}ms：候选时长与各起始时间超出上限会被截断；收尾停留（holdMs）不超过候选时长与单段上限，
              停留结束后按回落逻辑返回待机。长任务每 {tuning.progressIntervalMs}ms 反馈一次进度；闲置超过{' '}
              {Math.round(tuning.idleLowFrequencyAfterMs / 1000)}s 后降低空闲反馈频率。当前脚本时长{' '}
              <strong className="mono">{durationMs}ms</strong>，收尾停留 <strong className="mono">{beat.holdMs}ms</strong> 后回落待机。
            </p>
          </div>
        </section>

        <section className="beat-fields perf-card" aria-label="节拍数值编辑">
          <h3 className="perf-card-title">节拍数值</h3>
          <p className="hint">
            约束：非负整数；所有字段 ≤ 单段上限 {maxSegmentMs}ms；收尾停留 ≤ 当前预览时长 {durationMs}ms。
          </p>
          <div className="beat-field-list">
            {BEAT_FIELDS.map((fieldDef) => {
              const field = fieldDef.key;
              const max = beatFieldMax(field, clampOptions);
              const value = beat[field];
              const currentRow = rows.find((row) => row.field === field);
              return (
                <div key={field} className="beat-field-card">
                  <div className="beat-field-head">
                    <span className="beat-field-label">{fieldDef.label}</span>
                    <code className="mono">{field}</code>
                    <span className="hint">{fieldDef.hint}</span>
                  </div>
                  <div className="beat-field-controls">
                    <div className="perf-number-row">
                      <NumberField
                        value={value}
                        min={0}
                        max={max}
                        step={50}
                        onChange={(next) => {
                          if (next !== null) writeBeatValue(field, next);
                        }}
                        ariaLabel={`${fieldDef.label}（${field}）毫秒`}
                      />
                      <span className="unit">ms</span>
                      <span className="beat-field-max hint">上限 {max}ms</span>
                    </div>
                    <input
                      type="range"
                      className="perf-range"
                      min={0}
                      max={max}
                      step={10}
                      value={Math.min(max, Math.max(0, value))}
                      onChange={(event) => writeBeatValue(field, Number(event.target.value))}
                      aria-label={`${fieldDef.label}滑杆`}
                      disabled={max <= 0}
                    />
                  </div>
                  {currentRow && !currentRow.inactive ? (
                    <div className="beat-field-range hint mono">
                      时间线区间：{currentRow.startMs} → {currentRow.endMs}ms（时长 {currentRow.endMs - currentRow.startMs}ms）
                    </div>
                  ) : currentRow ? (
                    <div className="beat-field-range hint">当前行未启用（无特效或时长为 0）。</div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      </div>

      <section className="beat-overview perf-card" aria-label="各事件生效节拍">
        <h3 className="perf-card-title">各事件当前生效节拍</h3>
        <div className="cand-table-wrap">
          <table className="cand-table beat-overview-table">
            <thead>
              <tr>
                <th>事件</th>
                <th>lineDelayMs</th>
                <th>actionStartMs</th>
                <th>effectStartMs</th>
                <th>holdMs</th>
                <th>来源</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {PERFORMANCE_EVENTS.map((event) => {
                const eventBeat = resolveEventBeat(project, event);
                const active = event === activeEvent;
                return (
                  <tr
                    key={event}
                    className={active ? 'cand-row cand-row-selected' : 'cand-row'}
                    onClick={() => selectEventForEdit(event)}
                  >
                    <td>
                      <span className="perf-chip perf-chip-event">{EVENT_LABEL_TEXT[event]}</span>{' '}
                      <code className="mono">{event}</code>
                    </td>
                    <td className="mono cand-num">{eventBeat.lineDelayMs}</td>
                    <td className="mono cand-num">{eventBeat.actionStartMs}</td>
                    <td className="mono cand-num">{eventBeat.effectStartMs}</td>
                    <td className="mono cand-num">{eventBeat.holdMs}</td>
                    <td>
                      {project.tuningOverride.defaultBeats?.[event] !== undefined ? (
                        <span className="badge badge-accent">已覆盖</span>
                      ) : (
                        <span className="badge badge-muted">默认</span>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={(clickEvent) => {
                          clickEvent.stopPropagation();
                          selectEventForEdit(event);
                        }}
                      >
                        编辑
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

interface BeatBarViewProps {
  row: BeatRow;
  totalMs: number;
  value: number;
  onCommit: (field: BeatFieldKey, raw: number) => void;
}

function BeatBarView({ row, totalMs, value, onCommit }: BeatBarViewProps) {
  const dragRef = useRef<{ startX: number; startValue: number; trackWidth: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const total = totalMs > 0 ? totalMs : 1;
  const left = Math.min(100, Math.max(0, (row.startMs / total) * 100));
  const width = Math.max(0, Math.min(100 - left, ((row.endMs - row.startMs) / total) * 100));

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (row.inactive || event.button !== 0) return;
    event.preventDefault();
    const track = event.currentTarget.parentElement;
    const trackWidth = track ? track.getBoundingClientRect().width : 0;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { startX: event.clientX, startValue: value, trackWidth };
    setDragging(true);
    event.currentTarget.focus();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const deltaPx = event.clientX - drag.startX;
    const deltaMs = drag.trackWidth > 0 ? (deltaPx / drag.trackWidth) * total : 0;
    const raw = row.key === 'hold' ? drag.startValue - deltaMs : drag.startValue + deltaMs;
    onCommit(row.field, raw);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDragging(false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 100 : 10;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onCommit(row.field, value - step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onCommit(row.field, value + step);
    }
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`${row.label}（${row.field}）`}
      aria-valuemin={0}
      aria-valuemax={Math.max(0, totalMs)}
      aria-valuenow={Math.min(Math.max(0, totalMs), Math.max(0, value))}
      className={`beat-bar beat-bar-${row.key}${dragging ? ' is-dragging' : ''}`}
      style={{ left: `${left}%`, width: `${width}%` }}
      title={`${row.label}：${row.field} = ${value}ms（拖动或用 ←/→ 微调）`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={handleKeyDown}
    >
      <span className="beat-bar-grip" aria-hidden="true" />
      <span className="beat-bar-label">
        {row.label} {value}ms
      </span>
    </div>
  );
}

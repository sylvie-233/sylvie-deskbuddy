'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import type { CharacterEasing, CharacterMotionEvent } from '@deskbuddy/types';
import {
  EASING_LABELS,
  EASING_OPTIONS,
  addMotionKey,
  addMotionTrack,
  alignMotionTrackEndpoints,
  deleteMotionKey,
  describeMotionEvent,
  formatActionLabel,
  moveMotionKey,
  removeMotionTrack,
  setMotionTrackMode,
  snapTimelineTime,
  updateMotionKey,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

const SNAP_STEP_OPTIONS: readonly number[] = [50, 100, 200, 500, 1000];
const RULER_FRACTIONS: readonly number[] = [0, 0.25, 0.5, 0.75, 1];

interface KeyDragState {
  trackIndex: number;
  keyIndex: number;
  lane: HTMLElement | null;
}

/**
 * 底部参数时间轴（E-15/E-16）：时间标尺拖动、事件标记、每条参数轨道的关键帧增删/拖动/吸附、
 * 关键帧属性编辑与动作播放控制。求值/移动规则全部复用 lib 的 motionOps。
 */
export default function ParameterTimeline() {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const beginHistoryTransaction = useEditorStore((state) => state.beginHistoryTransaction);
  const endHistoryTransaction = useEditorStore((state) => state.endHistoryTransaction);

  const activeMotionId = useCharacterUiStore((state) => state.activeMotionId);
  const motionTimeMs = useCharacterUiStore((state) => state.motionTimeMs);
  const motionPlaying = useCharacterUiStore((state) => state.motionPlaying);
  const loopPreview = useCharacterUiStore((state) => state.loopPreview);
  const setLoopPreview = useCharacterUiStore((state) => state.setLoopPreview);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);
  const selectedTimelineKey = useCharacterUiStore((state) => state.selectedTimelineKey);
  const snapEnabled = useCharacterUiStore((state) => state.snapEnabled);
  const setSnapEnabled = useCharacterUiStore((state) => state.setSnapEnabled);
  const snapStepMs = useCharacterUiStore((state) => state.snapStepMs);
  const setSnapStepMs = useCharacterUiStore((state) => state.setSnapStepMs);

  const document = project.characterModel.document;
  const motion = activeMotionId
    ? document.motions.find((item) => item.id === activeMotionId)
    : undefined;
  const durationMs = motion?.durationMs ?? 1;

  const usedParameters = useMemo(
    () => new Set((motion?.tracks ?? []).map((track) => track.parameter)),
    [motion?.tracks],
  );
  const availableParameters = useMemo(
    () => document.parameters.filter((def) => !usedParameters.has(def.id)),
    [document.parameters, usedParameters],
  );

  const [pendingParam, setPendingParam] = useState('');
  const [draggingKey, setDraggingKey] = useState<{ trackIndex: number; keyIndex: number } | null>(null);
  const [keyTimeText, setKeyTimeText] = useState('');
  const [keyValueText, setKeyValueText] = useState('');
  const [keyInspectorError, setKeyInspectorError] = useState<string | null>(null);

  const scrubRef = useRef(false);
  const dragRef = useRef<KeyDragState | null>(null);

  const selectedTrackIndex = selectedTimelineKey?.trackIndex ?? -1;
  const selectedKeyIndex = selectedTimelineKey?.keyIndex ?? -1;
  const selectedTrack =
    motion && selectedTrackIndex >= 0 ? motion.tracks[selectedTrackIndex] : undefined;
  const selectedKey =
    selectedTrack && selectedKeyIndex >= 0 ? selectedTrack.keys[selectedKeyIndex] : undefined;
  const selectedKeyExists = selectedKey !== undefined;
  const selectedKeyTime = selectedKey?.t;
  const selectedKeyValue = selectedKey?.value;

  // 待添加轨道参数保持为可用选项之一
  useEffect(() => {
    if (availableParameters.length === 0) {
      if (pendingParam !== '') setPendingParam('');
      return;
    }
    if (!availableParameters.some((def) => def.id === pendingParam)) {
      setPendingParam(availableParameters[0]?.id ?? '');
    }
  }, [availableParameters, pendingParam]);

  // 选中的关键帧失效（删除轨道/时长裁剪/撤销）时清理选择
  useEffect(() => {
    const ui = useCharacterUiStore.getState();
    const selection = ui.selectedTimelineKey;
    if (!selection) return;
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.motions.find((item) => item.id === ui.activeMotionId);
    const key = latest?.tracks[selection.trackIndex]?.keys[selection.keyIndex];
    if (!key) ui.setSelectedTimelineKey(null);
  }, [activeMotionId, motion?.tracks, selectedTimelineKey]);

  // 选中关键帧变化时同步属性输入草稿
  useEffect(() => {
    if (!selectedKeyExists || selectedKeyTime === undefined || selectedKeyValue === undefined) {
      setKeyTimeText('');
      setKeyValueText('');
      setKeyInspectorError(null);
      return;
    }
    setKeyTimeText(String(selectedKeyTime));
    setKeyValueText(String(selectedKeyValue));
    setKeyInspectorError(null);
  }, [
    selectedKeyExists,
    activeMotionId,
    selectedTrackIndex,
    selectedKeyIndex,
    selectedKeyTime,
    selectedKeyValue,
  ]);

  // 拖动关键帧：window 指针事件 + 历史事务
  useEffect(() => {
    if (!draggingKey) return;
    const handleMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const lane = drag.lane;
      const ui = useCharacterUiStore.getState();
      const motionId = ui.activeMotionId;
      if (!lane || !motionId) return;
      const latestModel = useEditorStore.getState().project.characterModel;
      const latestMotion = latestModel.document.motions.find((item) => item.id === motionId);
      if (!latestMotion) return;
      const rect = lane.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      const raw = ratio * latestMotion.durationMs;
      const snapMs = ui.snapEnabled ? ui.snapStepMs : undefined;
      const result = moveMotionKey(
        latestModel,
        motionId,
        drag.trackIndex,
        drag.keyIndex,
        raw,
        snapMs !== undefined ? { snapMs } : {},
      );
      if (!result.ok) return;
      if (result.project !== latestModel) {
        useEditorStore.getState().updateProject((state) => ({
          ...state,
          characterModel: result.project,
        }));
      }
      ui.setMotionTimeMs(result.timeMs);
    };
    const handleUp = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      setDraggingKey(null);
      endHistoryTransaction();
      if (!drag) return;
      const ui = useCharacterUiStore.getState();
      const latest = useEditorStore
        .getState()
        .project.characterModel.document.motions.find((item) => item.id === ui.activeMotionId);
      const key = latest?.tracks[drag.trackIndex]?.keys[drag.keyIndex];
      if (key) ui.setStatusMessage(`关键帧已移动到 ${key.t}ms`);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      if (dragRef.current) {
        dragRef.current = null;
        endHistoryTransaction();
      }
    };
  }, [draggingKey, endHistoryTransaction]);

  if (!motion) return null;

  const tracks = motion.tracks;
  const events = motion.events ?? [];
  const clampDuration = Math.max(1, durationMs);

  const toPercent = (timeMs: number): number =>
    Math.min(100, Math.max(0, (timeMs / clampDuration) * 100));

  const timeFromClientX = (clientX: number, lane: HTMLElement): number => {
    const rect = lane.getBoundingClientRect();
    const ratio = rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0;
    const raw = ratio * clampDuration;
    const ui = useCharacterUiStore.getState();
    return ui.snapEnabled
      ? snapTimelineTime(raw, clampDuration, ui.snapStepMs)
      : Math.round(raw);
  };

  const pauseAtTime = (timeMs: number) => {
    const ui = useCharacterUiStore.getState();
    ui.setMotionPlaying(false);
    ui.setPreviewMode('motion');
    ui.setMotionTimeMs(timeMs);
  };

  const togglePlay = () => {
    const ui = useCharacterUiStore.getState();
    if (ui.motionPlaying) {
      ui.setMotionPlaying(false);
      return;
    }
    if (ui.motionTimeMs >= motion.durationMs - 1) ui.setMotionTimeMs(0);
    ui.setPreviewMode('motion');
    ui.setMotionPlaying(true);
  };

  const stopPlay = () => {
    const ui = useCharacterUiStore.getState();
    ui.setMotionPlaying(false);
    ui.setPreviewMode('motion');
    ui.setMotionTimeMs(0);
  };

  const handleRulerPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubRef.current = true;
    pauseAtTime(timeFromClientX(event.clientX, event.currentTarget));
  };

  const handleRulerPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubRef.current) return;
    pauseAtTime(timeFromClientX(event.clientX, event.currentTarget));
  };

  const handleRulerPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubRef.current) return;
    scrubRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleLaneClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    pauseAtTime(timeFromClientX(event.clientX, event.currentTarget));
  };

  const addKeyAt = (trackIndex: number, rawTimeMs: number) => {
    const ui = useCharacterUiStore.getState();
    const latestModel = useEditorStore.getState().project.characterModel;
    const snapMs = ui.snapEnabled ? ui.snapStepMs : undefined;
    const result = addMotionKey(
      latestModel,
      motion.id,
      trackIndex,
      rawTimeMs,
      snapMs !== undefined ? { snapMs } : {},
    );
    if (!result.ok) {
      ui.setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    ui.setSelectedTimelineKey({ trackIndex, keyIndex: result.keyIndex });
    ui.setMotionPlaying(false);
    ui.setPreviewMode('motion');
    ui.setMotionTimeMs(result.key.t);
    const track = result.project.document.motions
      .find((item) => item.id === motion.id)
      ?.tracks[trackIndex];
    const paramLabel = track
      ? document.parameters.find((def) => def.id === track.parameter)?.label || track.parameter
      : '参数';
    ui.setStatusMessage(
      result.warnings[0] ??
        `已在 ${result.key.t}ms 为「${paramLabel}」添加关键帧（值 ${result.key.value}）`,
    );
  };

  const handleLaneDoubleClick = (trackIndex: number, event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    addKeyAt(trackIndex, timeFromClientX(event.clientX, event.currentTarget));
  };

  const handleAddKeyAtCurrentTime = (trackIndex: number) => {
    const ui = useCharacterUiStore.getState();
    const raw = Math.min(durationMs, Math.max(0, ui.motionTimeMs));
    addKeyAt(trackIndex, raw);
  };

  const handleKeyPointerDown = (
    trackIndex: number,
    keyIndex: number,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const ui = useCharacterUiStore.getState();
    ui.setSelectedTimelineKey({ trackIndex, keyIndex });
    ui.setMotionPlaying(false);
    ui.setPreviewMode('motion');
    const latest = useEditorStore
      .getState()
      .project.characterModel.document.motions.find((item) => item.id === ui.activeMotionId);
    const key = latest?.tracks[trackIndex]?.keys[keyIndex];
    if (key) ui.setMotionTimeMs(key.t);
    beginHistoryTransaction();
    dragRef.current = {
      trackIndex,
      keyIndex,
      lane: event.currentTarget.parentElement,
    };
    setDraggingKey({ trackIndex, keyIndex });
  };

  const handleJumpToEvent = (event: CharacterMotionEvent) => {
    const ui = useCharacterUiStore.getState();
    ui.setMotionPlaying(false);
    ui.setPreviewMode('motion');
    ui.setMotionTimeMs(event.timeMs);
    const detail =
      event.type === 'effect'
        ? `特效 ${event.effect}`
        : `表情 ${
            document.expressions.find((item) => item.id === event.expressionId)?.name ||
            event.expressionId
          }`;
    ui.pushPreviewEventNotice(event.type, detail, event.timeMs);
  };

  const handleAddTrack = () => {
    if (!pendingParam) return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = addMotionTrack(latestModel, motion.id, pendingParam, { mode: 'override' });
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const def = document.parameters.find((item) => item.id === pendingParam);
    setStatusMessage(
      result.warnings[0] ??
        `已添加参数轨道「${def?.label || pendingParam}」（首尾 0 / ${motion.durationMs}ms 两帧）`,
    );
  };

  const handleToggleTrackMode = (trackIndex: number) => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const track = latestModel.document.motions
      .find((item) => item.id === motion.id)
      ?.tracks[trackIndex];
    if (!track) return;
    const nextMode = (track.mode ?? 'override') === 'override' ? 'add' : 'override';
    const result = setMotionTrackMode(latestModel, motion.id, trackIndex, nextMode);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage(`轨道「${track.parameter}」模式 → ${nextMode}`);
  };

  const handleAlignTrack = (trackIndex: number) => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = alignMotionTrackEndpoints(latestModel, motion.id, trackIndex);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    if (!result.changed) {
      setStatusMessage('首尾关键帧已对齐（0ms 与 durationMs）');
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage('已对齐轨道首尾关键帧到 0ms / durationMs');
  };

  const handleRemoveTrack = (trackIndex: number) => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const track = latestModel.document.motions
      .find((item) => item.id === motion.id)
      ?.tracks[trackIndex];
    if (!track) return;
    if (!window.confirm(`删除轨道「${track.parameter}」及其 ${track.keys.length} 个关键帧？`)) return;
    const result = removeMotionTrack(latestModel, motion.id, trackIndex);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage(`已删除轨道「${track.parameter}」`);
  };

  const commitKeyTime = () => {
    if (!selectedKey || selectedKeyIndex < 0 || selectedTrackIndex < 0) return;
    if (keyTimeText.trim() === String(selectedKey.t)) return;
    const value = Number(keyTimeText.trim());
    if (keyTimeText.trim().length === 0 || !Number.isFinite(value)) {
      setKeyInspectorError('时间必须是有限数字');
      return;
    }
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = updateMotionKey(
      latestModel,
      motion.id,
      selectedTrackIndex,
      selectedKeyIndex,
      { timeMs: Math.round(value) },
    );
    if (!result.ok) {
      setKeyInspectorError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setKeyInspectorError(null);
    const ui = useCharacterUiStore.getState();
    ui.setMotionPlaying(false);
    ui.setPreviewMode('motion');
    ui.setMotionTimeMs(result.key.t);
    ui.setStatusMessage(`关键帧时间 → ${result.key.t}ms`);
  };

  const commitKeyValue = () => {
    if (!selectedKey || selectedKeyIndex < 0 || selectedTrackIndex < 0) return;
    if (keyValueText.trim() === String(selectedKey.value)) return;
    const value = Number(keyValueText.trim());
    if (keyValueText.trim().length === 0 || !Number.isFinite(value)) {
      setKeyInspectorError('关键帧值必须是有限数字');
      return;
    }
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = updateMotionKey(
      latestModel,
      motion.id,
      selectedTrackIndex,
      selectedKeyIndex,
      { value },
    );
    if (!result.ok) {
      setKeyInspectorError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setKeyInspectorError(null);
    setStatusMessage(`关键帧值 → ${result.key.value}`);
  };

  const commitKeyEasing = (easing: CharacterEasing) => {
    if (!selectedKey || selectedKeyIndex < 0 || selectedTrackIndex < 0) return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = updateMotionKey(
      latestModel,
      motion.id,
      selectedTrackIndex,
      selectedKeyIndex,
      { easing },
    );
    if (!result.ok) {
      setKeyInspectorError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setKeyInspectorError(null);
    setStatusMessage(`关键帧缓动 → ${EASING_LABELS[easing]}`);
  };

  const deleteSelectedKey = () => {
    if (selectedKeyIndex < 0 || selectedTrackIndex < 0) return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = deleteMotionKey(latestModel, motion.id, selectedTrackIndex, selectedKeyIndex);
    if (!result.ok) {
      setKeyInspectorError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    useCharacterUiStore.getState().setSelectedTimelineKey(null);
    setStatusMessage('已删除关键帧');
  };

  const selectedParamDef = selectedTrack
    ? document.parameters.find((def) => def.id === selectedTrack.parameter)
    : undefined;

  return (
    <section className="char-timeline" aria-label="参数时间轴">
      <div className="char-timeline__toolbar">
        <div className="char-timeline__toolbar-group">
          <button
            type="button"
            className="btn btn-xs btn-primary"
            onClick={togglePlay}
            title="播放 / 暂停（空格）"
          >
            {motionPlaying ? '暂停' : '播放'}
          </button>
          <button type="button" className="btn btn-xs" onClick={stopPlay} title="停止并回到 0ms">
            停止
          </button>
          <label className="char-check" title="循环预览（动作未设置 loop 时也循环播放）">
            <input
              type="checkbox"
              checked={loopPreview || motion.loop === true}
              onChange={(event) => setLoopPreview(event.target.checked)}
            />
            循环
          </label>
          <span className="char-motion-time">
            {(motionTimeMs / 1000).toFixed(2)}s / {(motion.durationMs / 1000).toFixed(2)}s
          </span>
          <input
            className="char-timeline__scrub"
            type="range"
            min={0}
            max={motion.durationMs}
            step={1}
            value={Math.min(motion.durationMs, Math.max(0, Math.round(motionTimeMs)))}
            aria-label="播放进度"
            onChange={(event) => pauseAtTime(Number(event.target.value))}
          />
        </div>

        <div className="char-timeline__toolbar-group">
          <label className="char-check">
            <input
              type="checkbox"
              checked={snapEnabled}
              onChange={(event) => setSnapEnabled(event.target.checked)}
            />
            吸附
          </label>
          <select
            className="select char-timeline__snap"
            value={snapStepMs}
            aria-label="吸附步长"
            disabled={!snapEnabled}
            onChange={(event) => setSnapStepMs(Number(event.target.value))}
          >
            {SNAP_STEP_OPTIONS.map((step) => (
              <option key={step} value={step}>
                {step}ms
              </option>
            ))}
          </select>
        </div>

        <div className="char-timeline__toolbar-group">
          <select
            className="select char-timeline__param-select"
            value={pendingParam}
            aria-label="选择要添加轨道的参数"
            disabled={availableParameters.length === 0}
            onChange={(event) => setPendingParam(event.target.value)}
          >
            {availableParameters.length === 0 ? <option value="">全部参数已有轨道</option> : null}
            {availableParameters.map((def) => (
              <option key={def.id} value={def.id}>
                {def.label || def.id}（{def.id}）
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-xs"
            onClick={handleAddTrack}
            disabled={!pendingParam || availableParameters.length === 0}
            title="添加参数轨道（生成 0ms 与 durationMs 两帧默认值关键帧）"
          >
            添加轨道
          </button>
        </div>

        <span className="char-hint char-timeline__shortcut-hint">
          空格播放/暂停 · Delete 删除选中关键帧 · 双击轨道加帧
        </span>
      </div>

      <div className="char-timeline__body">
        <div className="char-timeline__row char-timeline__row--ruler">
          <div className="char-timeline__label" title={`${motion.id} · ${formatActionLabel(motion.action)}`}>
            {formatActionLabel(motion.action)}
          </div>
          <div
            className="char-timeline__lane char-timeline__lane--ruler"
            onPointerDown={handleRulerPointerDown}
            onPointerMove={handleRulerPointerMove}
            onPointerUp={handleRulerPointerEnd}
            onPointerCancel={handleRulerPointerEnd}
          >
            {RULER_FRACTIONS.map((fraction, index) => (
              <span
                key={fraction}
                className={
                  index === RULER_FRACTIONS.length - 1
                    ? 'char-timeline__tick is-end'
                    : 'char-timeline__tick'
                }
                style={{ left: `${fraction * 100}%` }}
              >
                {(clampDuration * fraction / 1000).toFixed(2)}s
              </span>
            ))}
            <span
              className="char-timeline__playhead"
              style={{ left: `${toPercent(motionTimeMs)}%` }}
              aria-hidden="true"
            />
          </div>
        </div>

        <div className="char-timeline__row char-timeline__row--events">
          <div className="char-timeline__label">事件 ({events.length})</div>
          <div
            className="char-timeline__lane char-timeline__lane--events"
            onClick={handleLaneClick}
          >
            {events.map((event, index) => (
              <button
                key={`${index}-${event.timeMs}-${event.type}-${
                  event.type === 'effect' ? event.effect : event.expressionId
                }`}
                type="button"
                className={`char-timeline__event is-${event.type}`}
                style={{ left: `${toPercent(event.timeMs)}%` }}
                title={describeMotionEvent(document, event)}
                aria-label={describeMotionEvent(document, event)}
                onClick={(clickEvent) => {
                  clickEvent.stopPropagation();
                  handleJumpToEvent(event);
                }}
              >
                {event.type === 'effect' ? '效' : '表'}
              </button>
            ))}
            <span
              className="char-timeline__playhead"
              style={{ left: `${toPercent(motionTimeMs)}%` }}
              aria-hidden="true"
            />
          </div>
        </div>

        {tracks.length === 0 ? (
          <div className="char-timeline__empty">
            尚无参数轨道。在上方选择参数并点击「添加轨道」，即可在时间轴上拖动/双击添加关键帧。
          </div>
        ) : (
          tracks.map((track, trackIndex) => {
            const def = document.parameters.find((item) => item.id === track.parameter);
            const paramLabel = def ? def.label || def.id : `${track.parameter}（缺失）`;
            const mode = track.mode ?? 'override';
            return (
              <div key={`${track.parameter}-${trackIndex}`} className="char-timeline__row char-timeline__row--track">
                <div className="char-timeline__label char-timeline__label--track">
                  <span className="char-timeline__param" title={`${paramLabel} (${track.parameter})`}>
                    {paramLabel}
                  </span>
                  <button
                    type="button"
                    className={mode === 'add' ? 'char-icon-btn is-locked' : 'char-icon-btn'}
                    title={
                      mode === 'add'
                        ? '叠加模式 add（在基础值/待机值上累加），点击切换为 override'
                        : '覆盖模式 override，点击切换为 add'
                    }
                    onClick={() => handleToggleTrackMode(trackIndex)}
                  >
                    {mode === 'add' ? '加' : '覆'}
                  </button>
                  <button
                    type="button"
                    className="char-icon-btn"
                    title="在当前播放时间添加关键帧"
                    onClick={() => handleAddKeyAtCurrentTime(trackIndex)}
                  >
                    +帧
                  </button>
                  <button
                    type="button"
                    className="char-icon-btn"
                    title="首尾对齐：首帧移到 0ms、末帧移到 durationMs（单帧补全为两帧）"
                    onClick={() => handleAlignTrack(trackIndex)}
                  >
                    对齐
                  </button>
                  <button
                    type="button"
                    className="char-icon-btn is-danger"
                    title="删除轨道及其全部关键帧"
                    onClick={() => handleRemoveTrack(trackIndex)}
                  >
                    ×
                  </button>
                </div>
                <div
                  className="char-timeline__lane char-timeline__lane--track"
                  onClick={handleLaneClick}
                  onDoubleClick={(event) => handleLaneDoubleClick(trackIndex, event)}
                >
                  {track.keys.map((key, keyIndex) => {
                    const selected =
                      selectedTrackIndex === trackIndex && selectedKeyIndex === keyIndex;
                    const dragging =
                      draggingKey?.trackIndex === trackIndex && draggingKey.keyIndex === keyIndex;
                    const easing = key.easing ?? 'linear';
                    const className = [
                      'char-timeline__key',
                      selected ? 'is-selected' : '',
                      dragging ? 'is-dragging' : '',
                      keyIndex === 0 ? 'is-first' : '',
                      keyIndex === track.keys.length - 1 ? 'is-last' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <button
                        key={`${keyIndex}-${key.t}-${key.value}`}
                        type="button"
                        className={className}
                        style={{ left: `${toPercent(key.t)}%` }}
                        title={`${key.t}ms · 值 ${key.value} · ${EASING_LABELS[easing]}`}
                        aria-label={`${paramLabel} 关键帧 ${key.t}ms 值 ${key.value}`}
                        onPointerDown={(event) => handleKeyPointerDown(trackIndex, keyIndex, event)}
                        onClick={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => event.stopPropagation()}
                      >
                        <span className="char-timeline__key-dot" aria-hidden="true" />
                      </button>
                    );
                  })}
                  <span
                    className="char-timeline__playhead"
                    style={{ left: `${toPercent(motionTimeMs)}%` }}
                    aria-hidden="true"
                  />
                </div>
              </div>
            );
          })
        )}
      </div>

      {selectedTrack && selectedKey && selectedTimelineKey ? (
        <div className="char-timeline__inspector" aria-label="关键帧属性">
          <span className="char-timeline__inspector-title">
            关键帧：
            {document.parameters.find((def) => def.id === selectedTrack.parameter)?.label ||
              selectedTrack.parameter}
          </span>
          <label className="char-inline-field">
            <span>时间 ms</span>
            <input
              className="input char-timeline__num"
              type="number"
              min={0}
              max={motion.durationMs}
              step={1}
              value={keyTimeText}
              onChange={(event) => {
                setKeyTimeText(event.target.value);
                setKeyInspectorError(null);
              }}
              onBlur={commitKeyTime}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitKeyTime();
                if (event.key === 'Escape') setKeyTimeText(String(selectedKey.t));
              }}
            />
          </label>
          <label className="char-inline-field">
            <span>数值</span>
            <input
              className="input char-timeline__num"
              type="number"
              step={0.01}
              value={keyValueText}
              onChange={(event) => {
                setKeyValueText(event.target.value);
                setKeyInspectorError(null);
              }}
              onBlur={commitKeyValue}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitKeyValue();
                if (event.key === 'Escape') setKeyValueText(String(selectedKey.value));
              }}
            />
          </label>
          <label className="char-inline-field">
            <span>缓动</span>
            <select
              className="select"
              value={selectedKey.easing ?? 'linear'}
              onChange={(event) => commitKeyEasing(event.target.value as CharacterEasing)}
            >
              {EASING_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-xs btn-danger-text"
            onClick={deleteSelectedKey}
            title="删除选中关键帧（Delete）"
          >
            删除关键帧
          </button>
          {selectedParamDef ? (
            <span className="char-hint">
              参数范围 [{selectedParamDef.min}, {selectedParamDef.max}]
            </span>
          ) : (
            <span className="char-hint char-tag char-tag--warn">参数未声明</span>
          )}
          {keyInspectorError ? (
            <span className="char-field__error" role="alert">
              {keyInspectorError}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

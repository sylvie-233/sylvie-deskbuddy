'use client';

import { useState } from 'react';
import type { DragEvent } from 'react';
import {
  addFrameToAnimation,
  moveFrameInAnimation,
  removeFrameFromAnimation,
  updateAnimation,
} from '../../lib';
import NumberField from '../../components/NumberField';
import { useEditorStore } from '../../store/editorStore';
import FrameThumb from './FrameThumb';
import {
  clampFrameIndex,
  defaultFrameDurationMs,
  frameDurationAt,
  setFrameDurationOverride,
  totalAnimationDurationMs,
} from './spriteLogic';

export default function AnimationTimeline() {
  const selection = useEditorStore((state) => state.selection);
  const project = useEditorStore((state) => state.project);
  const preview = useEditorStore((state) => state.preview);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const setPreview = useEditorStore((state) => state.setPreview);

  const [frameToAdd, setFrameToAdd] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const animation =
    selection.kind === 'animation'
      ? project.animations.find((item) => item.id === selection.id)
      : undefined;

  if (!animation) {
    return (
      <section className="timeline-panel" aria-label="帧时间线">
        <div className="timeline-header">
          <div className="timeline-title">
            <h3>帧时间线</h3>
            <span className="hint">选择动画后可编排帧序列、帧率与单帧时长</span>
          </div>
        </div>
        <div className="timeline-empty">
          {project.animations.length > 0 ? (
            <>
              <span className="hint">快速选择动画：</span>
              <div className="timeline-quick-picks">
                {project.animations.map((item, index) => (
                  <button
                    key={`${item.id}-${index}`}
                    type="button"
                    className="chip-button"
                    onClick={() => select({ kind: 'animation', id: item.id })}
                  >
                    {item.name}
                    <span className="chip-meta">{item.frameIds.length} 帧</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <span className="hint">尚未创建动画。请在左侧资源库点击「＋ 新建动画」开始编排。</span>
          )}
        </div>
      </section>
    );
  }

  const frameCount = animation.frameIds.length;
  const frameById = new Map(project.frames.map((frame) => [frame.id, frame]));
  const sourceById = new Map(project.sources.map((source) => [source.id, source]));
  const defaultDuration = defaultFrameDurationMs(animation.fps);
  const currentIndex = clampFrameIndex(preview.frameIndex, frameCount, animation.loop);
  const totalMs = totalAnimationDurationMs(animation);

  const handleAddFrame = () => {
    if (!frameToAdd) return;
    const base = useEditorStore.getState().project;
    const next = addFrameToAnimation(base, animation.id, frameToAdd);
    updateProject(() => next);
    const updated = next.animations.find((item) => item.id === animation.id);
    if (updated) {
      setPreview({ frameIndex: Math.max(0, updated.frameIds.length - 1), playing: false });
    }
    setFrameToAdd('');
  };

  const handleMove = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= frameCount) return;
    updateProject((current) => moveFrameInAnimation(current, animation.id, fromIndex, toIndex));
    setPreview({ frameIndex: toIndex, playing: false });
  };

  const handleRemove = (index: number) => {
    const base = useEditorStore.getState().project;
    const next = removeFrameFromAnimation(base, animation.id, index);
    const updated = next.animations.find((item) => item.id === animation.id);
    updateProject(() => next);
    const nextLength = updated?.frameIds.length ?? 0;
    const current = useEditorStore.getState().preview.frameIndex;
    const adjusted = current > index ? current - 1 : current;
    setPreview({ frameIndex: Math.max(0, Math.min(adjusted, Math.max(0, nextLength - 1))), playing: false });
  };

  const handleDurationChange = (index: number, value: number | null) => {
    updateProject((current) => setFrameDurationOverride(current, animation.id, index, value));
  };

  const handleDragStart = (event: DragEvent<HTMLSpanElement>, index: number) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
    setDragIndex(index);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const handleDragOver = (event: DragEvent<HTMLLIElement>, targetIndex: number) => {
    if (dragIndex === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverIndex !== targetIndex) setDragOverIndex(targetIndex);
  };

  const handleDrop = (event: DragEvent<HTMLLIElement>, targetIndex: number) => {
    event.preventDefault();
    let fromIndex = dragIndex;
    if (fromIndex === null) {
      const raw = event.dataTransfer.getData('text/plain');
      const parsed = Number.parseInt(raw, 10);
      if (Number.isInteger(parsed)) fromIndex = parsed;
    }
    setDragIndex(null);
    setDragOverIndex(null);
    if (fromIndex === null || fromIndex === targetIndex) return;
    if (fromIndex < 0 || fromIndex >= frameCount) return;
    updateProject((current) => moveFrameInAnimation(current, animation.id, fromIndex, targetIndex));
    setPreview({ frameIndex: targetIndex, playing: false });
  };

  const loopHint = !animation.loop
    ? '单次播放'
    : animation.loopCount !== undefined
      ? `循环 ${animation.loopCount} 次`
      : '无限循环';

  return (
    <section className="timeline-panel" aria-label="帧时间线">
      <div className="timeline-header">
        <div className="timeline-title">
          <h3>帧时间线</h3>
          <span className="badge badge-accent">{animation.name}</span>
          <span className="timeline-stats">
            {frameCount} 帧 · 总时长 {totalMs} ms · {loopHint}
          </span>
        </div>
        <div className="timeline-settings">
          <label className="field-inline">
            <span>fps</span>
            <NumberField
              value={animation.fps}
              onChange={(value) => {
                if (value !== null) {
                  updateProject((current) => updateAnimation(current, animation.id, { fps: value }));
                }
              }}
              min={1}
              max={60}
              step={1}
              ariaLabel="动画帧率 fps"
            />
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={animation.loop}
              onChange={(event) =>
                updateProject((current) =>
                  updateAnimation(current, animation.id, { loop: event.target.checked }),
                )
              }
            />
            <span>循环</span>
          </label>
          <label className="field-inline" title="留空表示无限循环；仅在开启循环时生效">
            <span>循环次数</span>
            <NumberField
              value={animation.loopCount ?? null}
              onChange={(value) =>
                updateProject((current) =>
                  updateAnimation(current, animation.id, {
                    loopCount: value === null ? undefined : Math.max(1, Math.round(value)),
                  }),
                )
              }
              allowEmpty
              placeholder="无限"
              min={1}
              max={9999}
              step={1}
              ariaLabel="循环次数"
            />
          </label>
          <label className="checkbox" title="在画布中以 35% 不透明度叠加显示上一帧">
            <input
              type="checkbox"
              checked={preview.onionSkin}
              onChange={(event) => setPreview({ onionSkin: event.target.checked })}
            />
            <span>洋葱皮</span>
          </label>
          <span className="toolbar-divider" aria-hidden="true" />
          <div className="timeline-add">
            <select
              className="select select-sm"
              value={frameToAdd}
              onChange={(event) => setFrameToAdd(event.target.value)}
              aria-label="选择要添加到动画的帧"
              disabled={project.frames.length === 0}
            >
              <option value="">
                {project.frames.length === 0 ? '暂无可用帧' : '选择帧…'}
              </option>
              {project.frames.map((frame, index) => (
                <option key={`${frame.id}-${index}`} value={frame.id}>
                  {frame.name}（{frame.w}×{frame.h}）
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-sm btn-primary" onClick={handleAddFrame} disabled={!frameToAdd}>
              ＋ 添加帧
            </button>
          </div>
        </div>
      </div>

      {frameCount === 0 ? (
        <div className="timeline-empty">
          <span className="hint">
            当前动画还没有帧。{project.frames.length === 0 ? '请先选中原画切帧。' : '从上方下拉选择帧并点击「添加帧」。'}
          </span>
        </div>
      ) : (
        <ol className="timeline-track">
          {animation.frameIds.map((frameId, index) => {
            const frame = frameById.get(frameId);
            const source = frame ? sourceById.get(frame.sourceId) : undefined;
            const isCurrent = index === currentIndex;
            const classes = ['timeline-card'];
            if (isCurrent) classes.push('timeline-card-current');
            if (dragIndex === index) classes.push('timeline-card-dragging');
            if (dragOverIndex === index && dragIndex !== index) classes.push('timeline-card-drag-over');
            return (
              <li
                key={`${frameId}-${index}`}
                className={classes.join(' ')}
                onClick={() => setPreview({ frameIndex: index, playing: false })}
                onDragOver={(event) => handleDragOver(event, index)}
                onDrop={(event) => handleDrop(event, index)}
              >
                <div className="timeline-card-top">
                  <span
                    className="drag-handle"
                    draggable
                    onDragStart={(event) => handleDragStart(event, index)}
                    onDragEnd={handleDragEnd}
                    title="拖拽排序"
                    aria-hidden="true"
                  >
                    ⋮⋮
                  </span>
                  <span className="timeline-index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="timeline-name" title={frame?.name ?? frameId}>
                    {frame?.name ?? `缺失帧（${frameId}）`}
                  </span>
                </div>

                <div className="timeline-thumb-wrap">
                  {frame && source ? (
                    <FrameThumb frame={frame} source={source} className="timeline-thumb" />
                  ) : (
                    <div className="timeline-thumb thumb-missing">?</div>
                  )}
                </div>

                <div className="timeline-duration-row" onClick={(event) => event.stopPropagation()}>
                  <span className="timeline-duration-label">时长</span>
                  <NumberField
                    value={animation.frameDurations?.[index] ?? null}
                    onChange={(value) => handleDurationChange(index, value)}
                    allowEmpty
                    placeholder={String(defaultDuration)}
                    min={1}
                    max={60000}
                    step={10}
                    ariaLabel={`第 ${index + 1} 帧时长（毫秒）`}
                    title={`留空按 fps 默认 ${defaultDuration} ms；实际 ${frameDurationAt(animation, index)} ms`}
                  />
                  <span className="unit">ms</span>
                </div>

                <div className="timeline-card-actions" onClick={(event) => event.stopPropagation()}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => handleMove(index, index - 1)}
                    disabled={index === 0}
                    title="前移一位"
                    aria-label={`第 ${index + 1} 帧前移`}
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => handleMove(index, index + 1)}
                    disabled={index === frameCount - 1}
                    title="后移一位"
                    aria-label={`第 ${index + 1} 帧后移`}
                  >
                    →
                  </button>
                  <span className="timeline-card-spacer" />
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs btn-danger-text"
                    onClick={() => handleRemove(index)}
                    title="从动画移除"
                    aria-label={`从动画移除第 ${index + 1} 帧`}
                  >
                    移除
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

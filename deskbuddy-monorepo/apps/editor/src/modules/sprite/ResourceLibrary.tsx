'use client';

import { useMemo, useState } from 'react';
import type { DragEvent } from 'react';
import type { AnimationAsset, FrameAsset, SpriteSource } from '../../lib';
import {
  ACTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  LEVEL_LABEL_TEXT,
  MOOD_LABEL_TEXT,
  addAnimation,
  removeAnimation,
  removeFrame,
  removeSource,
  renameAnimation,
  renameFrame,
} from '../../lib';
import NameField from '../../components/NameField';
import { NO_SELECTION, useEditorStore } from '../../store/editorStore';
import { errorMessage } from '../../store/editorUtils';
import FrameThumb from './FrameThumb';
import { moveAnimation, reorderFrameGroup } from './spriteLogic';

function formatAnchor(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : '—';
}

export default function ResourceLibrary() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const updateProject = useEditorStore((state) => state.updateProject);
  const setPreview = useEditorStore((state) => state.setPreview);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);

  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null);
  const [editingAnimationId, setEditingAnimationId] = useState<string | null>(null);
  const [dragFrameId, setDragFrameId] = useState<string | null>(null);
  const [dragOverFrameId, setDragOverFrameId] = useState<string | null>(null);

  const framesBySource = useMemo(() => {
    const map = new Map<string, FrameAsset[]>();
    for (const frame of project.frames) {
      const list = map.get(frame.sourceId);
      if (list) list.push(frame);
      else map.set(frame.sourceId, [frame]);
    }
    return map;
  }, [project.frames]);

  const frameIdSet = useMemo(() => new Set(project.frames.map((frame) => frame.id)), [project.frames]);
  const sourceIdSet = useMemo(() => new Set(project.sources.map((source) => source.id)), [project.sources]);
  const orphanFrames = useMemo(
    () => project.frames.filter((frame) => !sourceIdSet.has(frame.sourceId)),
    [project.frames, sourceIdSet],
  );

  const mappingCounts = useMemo(
    () => ({
      actions: Object.keys(project.assetMapping.actions).length,
      emotions: Object.keys(project.assetMapping.emotions).length,
      effects: Object.keys(project.assetMapping.effects).length,
    }),
    [project.assetMapping],
  );

  const toggleSource = (sourceId: string) => {
    setExpandedSources((prev) => ({ ...prev, [sourceId]: !(prev[sourceId] !== false) }));
  };

  const handleAddAnimation = () => {
    const base = useEditorStore.getState().project;
    try {
      const next = addAnimation(base);
      const created = next.animations[next.animations.length - 1];
      updateProject(() => next);
      setActiveTab('sprite');
      if (created) select({ kind: 'animation', id: created.id });
    } catch (error) {
      window.alert(errorMessage(error));
    }
  };

  const handleFrameRename = (frameId: string, next: string): string | null => {
    try {
      updateProject((current) => renameFrame(current, frameId, next));
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  };

  const handleAnimationRename = (animationId: string, next: string): string | null => {
    try {
      updateProject((current) => renameAnimation(current, animationId, next));
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  };

  const handleDeleteSource = (source: SpriteSource, frames: FrameAsset[]) => {
    if (
      !window.confirm(
        `删除原画「${source.name}」及其下 ${frames.length} 个帧？相关动画中的帧引用会一并移除。`,
      )
    ) {
      return;
    }
    const state = useEditorStore.getState();
    const next = removeSource(state.project, source.id);
    updateProject(() => next);
    const removedFrameIds = new Set(frames.map((frame) => frame.id));
    if (
      (state.selection.kind === 'source' && state.selection.id === source.id) ||
      (state.selection.kind === 'frame' &&
        state.selection.id !== null &&
        removedFrameIds.has(state.selection.id))
    ) {
      select(NO_SELECTION);
    }
    if (
      state.preview.sourceId === source.id ||
      (state.preview.baselineFrameId !== null && removedFrameIds.has(state.preview.baselineFrameId))
    ) {
      setPreview({ sourceId: null, baselineFrameId: null });
    }
  };

  const handleDeleteFrame = (frame: FrameAsset) => {
    if (!window.confirm(`删除帧「${frame.name}」？该帧会同时从所有动画中移除。`)) return;
    const state = useEditorStore.getState();
    const next = removeFrame(state.project, frame.id);
    updateProject(() => next);
    if (state.selection.kind === 'frame' && state.selection.id === frame.id) {
      select(NO_SELECTION);
    }
    if (state.preview.baselineFrameId === frame.id) {
      setPreview({ baselineFrameId: null });
    }
  };

  const handleDeleteAnimation = (animation: AnimationAsset) => {
    if (!window.confirm(`删除动画「${animation.name}」？其帧序列与标签配置将一并移除。`)) return;
    const state = useEditorStore.getState();
    const next = removeAnimation(state.project, animation.id);
    updateProject(() => next);
    if (state.selection.kind === 'animation' && state.selection.id === animation.id) {
      select(NO_SELECTION);
    }
  };

  const reorderGroup = (groupFrameIds: string[], fromIndex: number, toIndex: number) => {
    const base = useEditorStore.getState().project;
    const next = reorderFrameGroup(base, groupFrameIds, fromIndex, toIndex);
    if (next !== base) updateProject(() => next);
  };

  const handleMoveFrameInGroup = (group: FrameAsset[], frame: FrameAsset, delta: number) => {
    const groupIds = group.map((item) => item.id);
    const from = groupIds.indexOf(frame.id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= groupIds.length) return;
    reorderGroup(groupIds, from, to);
  };

  const handleMoveAnimation = (fromIndex: number, delta: number) => {
    const base = useEditorStore.getState().project;
    const next = moveAnimation(base, fromIndex, fromIndex + delta);
    if (next !== base) updateProject(() => next);
  };

  const handleFrameDragStart = (frameId: string, event: DragEvent<HTMLSpanElement>) => {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', frameId);
    setDragFrameId(frameId);
    setDragOverFrameId(null);
  };

  const handleFrameDragEnd = () => {
    setDragFrameId(null);
    setDragOverFrameId(null);
  };

  const handleFrameDragOver = (
    event: DragEvent<HTMLLIElement>,
    target: FrameAsset,
    group: FrameAsset[],
  ) => {
    if (!dragFrameId || dragFrameId === target.id) return;
    if (!group.some((item) => item.id === dragFrameId)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverFrameId !== target.id) setDragOverFrameId(target.id);
  };

  const handleFrameDragLeave = (event: DragEvent<HTMLLIElement>, target: FrameAsset) => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    setDragOverFrameId((prev) => (prev === target.id ? null : prev));
  };

  const handleFrameDrop = (
    event: DragEvent<HTMLLIElement>,
    target: FrameAsset,
    group: FrameAsset[],
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const draggedId = dragFrameId ?? event.dataTransfer.getData('text/plain');
    setDragFrameId(null);
    setDragOverFrameId(null);
    if (!draggedId || draggedId === target.id) return;
    const groupIds = group.map((item) => item.id);
    const from = groupIds.indexOf(draggedId);
    const to = groupIds.indexOf(target.id);
    if (from < 0 || to < 0) return;
    reorderGroup(groupIds, from, to);
  };

  const renderFrames = (group: FrameAsset[], source: SpriteSource | undefined) => (
    <>
      {group.map((frame, index) => {
        const selected = selection.kind === 'frame' && selection.id === frame.id;
        const editing = editingFrameId === frame.id;
        const dragging = dragFrameId === frame.id;
        const dragOver = dragOverFrameId === frame.id && dragFrameId !== frame.id;
        const rowClassName = [
          'tree-row',
          'tree-frame-row',
          selected ? 'selected' : '',
          dragging ? 'dragging' : '',
          dragOver ? 'drag-over' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <li
            key={frame.id}
            className={rowClassName}
            onClick={() => select({ kind: 'frame', id: frame.id })}
            onDragOver={(event) => handleFrameDragOver(event, frame, group)}
            onDragLeave={(event) => handleFrameDragLeave(event, frame)}
            onDrop={(event) => handleFrameDrop(event, frame, group)}
          >
            <span
              className="drag-handle"
              draggable
              title="拖动以排序（同组内）"
              aria-hidden="true"
              onClick={(event) => event.stopPropagation()}
              onDragStart={(event) => handleFrameDragStart(frame.id, event)}
              onDragEnd={handleFrameDragEnd}
            >
              ⋮⋮
            </span>
            <FrameThumb frame={frame} source={source} className="tree-thumb" />
            <span className="tree-main">
              {editing ? (
                <NameField
                  value={frame.name}
                  autoFocus
                  ariaLabel={`重命名帧 ${frame.name}`}
                  onCommit={(next) => handleFrameRename(frame.id, next)}
                  onDone={() => setEditingFrameId(null)}
                  onCancel={() => setEditingFrameId(null)}
                  inputClassName="input input-xs"
                />
              ) : (
                <span
                  className="tree-label"
                  title="双击重命名"
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    setEditingFrameId(frame.id);
                  }}
                >
                  {frame.name}
                </span>
              )}
              <span className="tree-meta">
                {frame.w}×{frame.h} · 锚点 {formatAnchor(frame.anchor.x)} , {formatAnchor(frame.anchor.y)}
              </span>
            </span>
            <span className="row-actions" onClick={(event) => event.stopPropagation()}>
              <button
                type="button"
                className="row-action"
                title="上移"
                aria-label={`上移 ${frame.name}`}
                disabled={index === 0}
                onClick={() => handleMoveFrameInGroup(group, frame, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="row-action"
                title="下移"
                aria-label={`下移 ${frame.name}`}
                disabled={index === group.length - 1}
                onClick={() => handleMoveFrameInGroup(group, frame, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="row-action"
                title="重命名"
                aria-label={`重命名 ${frame.name}`}
                onClick={() => setEditingFrameId(frame.id)}
              >
                ✎
              </button>
              <button
                type="button"
                className="row-action row-action-danger"
                title="删除帧"
                aria-label={`删除 ${frame.name}`}
                onClick={() => handleDeleteFrame(frame)}
              >
                ✕
              </button>
            </span>
          </li>
        );
      })}
    </>
  );

  return (
    <aside className="library-panel" aria-label="资源库">
      <div className="panel-header">
        <h2 className="panel-title">资源库</h2>
        <span className="badge badge-muted">
          {project.sources.length} 原画 · {project.frames.length} 帧 · {project.animations.length} 动画
        </span>
      </div>
      <div className="library-scroll">
        <section className="library-section">
          <div className="library-section-head">
            <h3 className="library-section-title">原画与帧</h3>
            <span className="hint">点击原画进入切帧</span>
          </div>
          {project.sources.length === 0 ? (
            <p className="tree-empty">
              还没有原画。点击顶部「导入原画」添加 PNG / WebP / JPEG（支持多选）。
            </p>
          ) : (
            <ul className="tree-list">
              {project.sources.map((source) => {
                const frames = framesBySource.get(source.id) ?? [];
                const expanded = expandedSources[source.id] !== false;
                const sourceSelected = selection.kind === 'source' && selection.id === source.id;
                return (
                  <li key={source.id} className="tree-group">
                    <div
                      className={`tree-row tree-source-row${sourceSelected ? ' selected' : ''}`}
                      onClick={() => select({ kind: 'source', id: source.id })}
                    >
                      <button
                        type="button"
                        className="tree-toggle"
                        aria-label={expanded ? '折叠帧列表' : '展开帧列表'}
                        aria-expanded={expanded}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleSource(source.id);
                        }}
                      >
                        {expanded ? '▾' : '▸'}
                      </button>
                      <span className="tree-icon" aria-hidden="true">
                        原
                      </span>
                      <span className="tree-main">
                        <span className="tree-label" title={source.name}>
                          {source.name}
                        </span>
                        <span className="tree-meta">
                          {source.width}×{source.height} · {frames.length} 帧
                        </span>
                      </span>
                      <span className="row-actions" onClick={(event) => event.stopPropagation()}>
                        <button
                          type="button"
                          className="row-action row-action-danger"
                          title="删除原画"
                          aria-label={`删除原画 ${source.name}`}
                          onClick={() => handleDeleteSource(source, frames)}
                        >
                          ✕
                        </button>
                      </span>
                    </div>
                    {expanded ? (
                      frames.length === 0 ? (
                        <p className="tree-sub tree-empty">
                          尚无帧。选中原画后在中央使用切帧工具按网格切分或手动框选。
                        </p>
                      ) : (
                        <ul className="tree-children">{renderFrames(frames, source)}</ul>
                      )
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {orphanFrames.length > 0 ? (
            <div className="tree-group tree-orphan-group">
              <div className="tree-row tree-source-row">
                <span className="tree-icon tree-icon-warn" aria-hidden="true">
                  !
                </span>
                <span className="tree-main">
                  <span className="tree-label">孤立帧（来源原画缺失）</span>
                  <span className="tree-meta">{orphanFrames.length} 帧</span>
                </span>
              </div>
              <ul className="tree-children">{renderFrames(orphanFrames, undefined)}</ul>
            </div>
          ) : null}
        </section>

        <section className="library-section">
          <div className="library-section-head">
            <h3 className="library-section-title">动画</h3>
            <button type="button" className="btn btn-sm" onClick={handleAddAnimation}>
              ＋ 新建动画
            </button>
          </div>
          {project.animations.length === 0 ? (
            <p className="tree-empty">
              还没有动画。新建动画后，在底部时间线添加帧，并在右侧设置帧率与演出标签。
            </p>
          ) : (
            <ul className="tree-list">
              {project.animations.map((animation, index) => {
                const selected = selection.kind === 'animation' && selection.id === animation.id;
                const editing = editingAnimationId === animation.id;
                const missingCount = animation.frameIds.filter((id) => !frameIdSet.has(id)).length;
                const loopText = animation.loop
                  ? animation.loopCount
                    ? `循环 ${animation.loopCount} 次`
                    : '循环'
                  : '单次';
                return (
                  <li
                    key={animation.id}
                    className={`tree-row tree-animation-row${selected ? ' selected' : ''}`}
                    onClick={() => select({ kind: 'animation', id: animation.id })}
                  >
                    <span className="tree-icon tree-icon-anim" aria-hidden="true">
                      动
                    </span>
                    <span className="tree-main">
                      {editing ? (
                        <NameField
                          value={animation.name}
                          autoFocus
                          ariaLabel={`重命名动画 ${animation.name}`}
                          onCommit={(next) => handleAnimationRename(animation.id, next)}
                          onDone={() => setEditingAnimationId(null)}
                          onCancel={() => setEditingAnimationId(null)}
                          inputClassName="input input-xs"
                        />
                      ) : (
                        <span
                          className="tree-label"
                          title="双击重命名"
                          onDoubleClick={(event) => {
                            event.stopPropagation();
                            setEditingAnimationId(animation.id);
                          }}
                        >
                          {animation.name}
                        </span>
                      )}
                      <span className="tree-meta">
                        {animation.frameIds.length} 帧 · {animation.fps} fps · {loopText}
                        {missingCount > 0 ? (
                          <span className="badge badge-error tree-inline-badge">
                            缺失 {missingCount} 帧引用
                          </span>
                        ) : null}
                      </span>
                      <span className="tree-meta tree-meta-tags">
                        {EVENT_LABEL_TEXT[animation.tags.event]} · {MOOD_LABEL_TEXT[animation.tags.mood]} ·{' '}
                        {LEVEL_LABEL_TEXT[animation.tags.minLevel]}
                        {animation.tags.action ? ` · ${ACTION_LABEL_TEXT[animation.tags.action]}` : ''}
                      </span>
                    </span>
                    <span className="row-actions" onClick={(event) => event.stopPropagation()}>
                      <button
                        type="button"
                        className="row-action"
                        title="上移"
                        aria-label={`上移动画 ${animation.name}`}
                        disabled={index === 0}
                        onClick={() => handleMoveAnimation(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="row-action"
                        title="下移"
                        aria-label={`下移动画 ${animation.name}`}
                        disabled={index === project.animations.length - 1}
                        onClick={() => handleMoveAnimation(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="row-action"
                        title="重命名"
                        aria-label={`重命名动画 ${animation.name}`}
                        onClick={() => setEditingAnimationId(animation.id)}
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        className="row-action row-action-danger"
                        title="删除动画"
                        aria-label={`删除动画 ${animation.name}`}
                        onClick={() => handleDeleteAnimation(animation)}
                      >
                        ✕
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="library-section library-readonly">
          <div className="library-section-head">
            <h3 className="library-section-title">演出资源（只读）</h3>
            <span className="badge badge-muted">只读</span>
          </div>
          <div className="library-summary-grid">
            <button
              type="button"
              className="summary-card"
              title="前往演出编排"
              onClick={() => setActiveTab('performance')}
            >
              <span className="summary-value">{project.candidates.length}</span>
              <span className="summary-label">候选池</span>
            </button>
            <button
              type="button"
              className="summary-card"
              title="前往演出编排"
              onClick={() => setActiveTab('performance')}
            >
              <span className="summary-value">{project.lineTemplates.length}</span>
              <span className="summary-label">台词模板</span>
            </button>
            <button
              type="button"
              className="summary-card"
              title="前往素材映射"
              onClick={() => setActiveTab('mapping')}
            >
              <span className="summary-value">{mappingCounts.actions}</span>
              <span className="summary-label">动作映射</span>
            </button>
            <button
              type="button"
              className="summary-card"
              title="前往素材映射"
              onClick={() => setActiveTab('mapping')}
            >
              <span className="summary-value">{mappingCounts.emotions}</span>
              <span className="summary-label">情绪映射</span>
            </button>
            <button
              type="button"
              className="summary-card summary-card-wide"
              title="前往素材映射"
              onClick={() => setActiveTab('mapping')}
            >
              <span className="summary-value">{mappingCounts.effects}</span>
              <span className="summary-label">特效映射</span>
            </button>
          </div>
          <div className="quick-links">
            <button type="button" className="quick-link" onClick={() => setActiveTab('performance')}>
              演出编排：候选 / 台词 / 调参 / 模拟 →
            </button>
            <button type="button" className="quick-link" onClick={() => setActiveTab('mapping')}>
              素材映射：动作 / 情绪 / 特效 / 回退链 →
            </button>
            <button type="button" className="quick-link" onClick={() => setActiveTab('export')}>
              导出：图集 / JSON / GIF →
            </button>
          </div>
          <div className="quick-list-wrap">
            <div className="quick-list-title">
              台词模板 <span className="tree-meta">{project.lineTemplates.length} 条</span>
            </div>
            {project.lineTemplates.length === 0 ? (
              <p className="tree-empty">暂无台词模板，可在「演出编排」中新增。</p>
            ) : (
              <ul className="quick-list">
                {project.lineTemplates.map((template) => (
                  <li key={template.id}>
                    <button
                      type="button"
                      className="quick-row"
                      title={template.text}
                      onClick={() => {
                        select({ kind: 'template', id: template.id });
                        setActiveTab('performance');
                      }}
                    >
                      <span className="quick-row-text">{template.text}</span>
                      <span className="tree-meta">
                        {EVENT_LABEL_TEXT[template.eventType]} · {MOOD_LABEL_TEXT[template.mood]} ·{' '}
                        {LEVEL_LABEL_TEXT[template.minLevel]}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}

'use client';

import { useMemo, useState } from 'react';
import type {
  AffinityLevel,
  MoodLabel,
  PerformanceEvent,
  PetAction,
  PetEmotion,
} from '@deskbuddy/types';
import type {
  AnimationAsset,
  FrameAsset,
  SpriteSource,
  ValidationIssue,
} from '../../lib';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  EMOTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PERFORMANCE_EVENTS,
  PET_ACTIONS,
  PET_EMOTIONS,
  removeAnimation,
  removeFrame,
  removeSource,
  renameAnimation,
  renameFrame,
  setFrameAnchor,
  trimBounds,
  trimFrameToBounds,
  updateAnimation,
} from '../../lib';
import NameField from '../../components/NameField';
import NumberField from '../../components/NumberField';
import { NO_SELECTION, useEditorStore } from '../../store/editorStore';
import { errorMessage } from '../../store/editorUtils';
import { loadImage } from './imageLoader';
import type { AnimationTagPatch } from './spriteLogic';
import { applyAnimationTagPatch, totalAnimationDurationMs } from './spriteLogic';

const ANIMATION_DEFAULT_MS = (fps: number): number => (fps > 0 ? Math.round(1000 / fps) : 1000);

function issuesForPrefix(issues: readonly ValidationIssue[], prefix: string): ValidationIssue[] {
  return issues.filter((issue) => {
    const path = issue.path;
    if (!path) return false;
    return path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`);
  });
}

function ObjectIssues({ issues }: { issues: readonly ValidationIssue[] }) {
  if (issues.length === 0) {
    return <p className="ok-note">当前对象无校验问题。</p>;
  }
  return (
    <ul className="issue-list issue-list-compact">
      {issues.map((issue, index) => (
        <li key={`${issue.code}-${issue.path ?? ''}-${index}`} className={`issue-item issue-${issue.severity}`}>
          <span className="issue-severity" aria-hidden="true">
            {issue.severity === 'error' ? '错' : '警'}
          </span>
          <span className="issue-content">
            <span className="issue-message">{issue.message}</span>
            <span className="issue-meta">
              <code className="issue-code">{issue.code}</code>
              {issue.path ? <span className="issue-path">{issue.path}</span> : null}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function AssetTagForm({ animation }: { animation: AnimationAsset }) {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);

  const action = animation.tags.action;
  const relatedCandidates = useMemo(
    () => (action ? project.candidates.filter((candidate) => candidate.action === action) : []),
    [project.candidates, action],
  );

  const handleRename = (next: string): string | null => {
    try {
      updateProject((current) => renameAnimation(current, animation.id, next));
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  };

  const updateTags = (patch: AnimationTagPatch) => {
    updateProject((current) =>
      updateAnimation(current, animation.id, {
        tags: applyAnimationTagPatch(animation.tags, patch),
      }),
    );
  };

  return (
    <div className="prop-stack">
      <div className="prop-section">
        <h4 className="prop-section-title">基本信息</h4>
        <div className="field">
          <span className="field-label">动画名称</span>
          <NameField
            value={animation.name}
            onCommit={handleRename}
            ariaLabel="动画名称"
            placeholder="动画名称"
          />
        </div>
        <div className="field-row">
          <label className="field">
            <span className="field-label">帧率 fps</span>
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
          <label className="field">
            <span className="field-label">循环次数（留空无限）</span>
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
        </div>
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
          <span>循环播放</span>
        </label>
        <p className="hint">
          {animation.frameIds.length} 帧 · 总时长 {totalAnimationDurationMs(animation)} ms · 单帧默认{' '}
          {ANIMATION_DEFAULT_MS(animation.fps)} ms（按 fps 换算）
        </p>
      </div>

      <div className="prop-section">
        <h4 className="prop-section-title">资源标签</h4>
        <div className="field-row">
          <label className="field">
            <span className="field-label">事件 event</span>
            <select
              className="select"
              value={animation.tags.event}
              onChange={(event) => updateTags({ event: event.target.value as PerformanceEvent })}
            >
              {PERFORMANCE_EVENTS.map((item) => (
                <option key={item} value={item}>
                  {EVENT_LABEL_TEXT[item]}（{item}）
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">心情 mood</span>
            <select
              className="select"
              value={animation.tags.mood}
              onChange={(event) => updateTags({ mood: event.target.value as MoodLabel })}
            >
              {MOOD_LABELS.map((item) => (
                <option key={item} value={item}>
                  {MOOD_LABEL_TEXT[item]}（{item}）
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span className="field-label">最低关系阶段 minLevel</span>
            <select
              className="select"
              value={animation.tags.minLevel}
              onChange={(event) => updateTags({ minLevel: event.target.value as AffinityLevel })}
            >
              {AFFINITY_LEVELS.map((item) => (
                <option key={item} value={item}>
                  {LEVEL_LABEL_TEXT[item]}（{item}）
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">动作 action</span>
            <select
              className="select"
              value={animation.tags.action ?? ''}
              onChange={(event) => {
                const value = event.target.value;
                updateTags({ action: value === '' ? '' : (value as PetAction) });
              }}
            >
              <option value="">未指定</option>
              {PET_ACTIONS.map((item) => (
                <option key={item} value={item}>
                  {ACTION_LABEL_TEXT[item]}（{item}）
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span className="field-label">情绪 emotion</span>
            <select
              className="select"
              value={animation.tags.emotion ?? ''}
              onChange={(event) => {
                const value = event.target.value;
                updateTags({ emotion: value === '' ? '' : (value as PetEmotion) });
              }}
            >
              <option value="">未指定</option>
              {PET_EMOTIONS.map((item) => (
                <option key={item} value={item}>
                  {EMOTION_LABEL_TEXT[item]}（{item}）
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="hint">
          标签对应候选池的「事件 × 心情 × 关系阶段」分组维度；action / emotion 会写入图集动画标签。
        </p>
      </div>

      <div className="prop-section">
        <h4 className="prop-section-title">关联候选（按动作标签）</h4>
        {!action ? (
          <p className="hint">未指定动作标签，不会与候选自动关联。</p>
        ) : relatedCandidates.length === 0 ? (
          <p className="hint">暂无候选使用动作「{ACTION_LABEL_TEXT[action]}」。</p>
        ) : (
          <>
            <p className="hint">
              有 {relatedCandidates.length} 个候选使用动作「{ACTION_LABEL_TEXT[action]}」：
            </p>
            <div className="chip-list">
              {relatedCandidates.map((candidate) => (
                <button
                  key={candidate.id}
                  type="button"
                  className="chip-button"
                  title="前往演出编排定位该候选"
                  onClick={() => {
                    select({ kind: 'candidate', id: candidate.id });
                    setActiveTab('performance');
                  }}
                >
                  {candidate.id}
                  <span className="chip-meta">
                    {EVENT_LABEL_TEXT[candidate.event] ?? candidate.event} ·{' '}
                    {LEVEL_LABEL_TEXT[candidate.minLevel] ?? candidate.minLevel}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface FramePropertiesProps {
  frame: FrameAsset;
  source?: SpriteSource;
  issues: readonly ValidationIssue[];
}

function FrameProperties({ frame, source, issues }: FramePropertiesProps) {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const setPreview = useEditorStore((state) => state.setPreview);
  const [trimStatus, setTrimStatus] = useState<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(null);

  const anchorX = Number.isFinite(frame.anchor?.x) ? frame.anchor.x : 0;
  const anchorY = Number.isFinite(frame.anchor?.y) ? frame.anchor.y : 0;

  const referencingAnimations = useMemo(
    () => project.animations.filter((animation) => animation.frameIds.includes(frame.id)),
    [project.animations, frame.id],
  );

  const handleRename = (next: string): string | null => {
    try {
      updateProject((current) => renameFrame(current, frame.id, next));
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  };

  const handleAnchor = (axis: 'x' | 'y', value: number | null) => {
    if (value === null || !Number.isFinite(value)) return;
    const clamped = Math.min(1, Math.max(0, value));
    updateProject((current) =>
      setFrameAnchor(current, frame.id, {
        x: axis === 'x' ? clamped : anchorX,
        y: axis === 'y' ? clamped : anchorY,
      }),
    );
  };

  const handleAutoTrim = async () => {
    setTrimStatus(null);
    const base = useEditorStore.getState().project;
    const currentFrame = base.frames.find((item) => item.id === frame.id);
    if (!currentFrame) {
      setTrimStatus({ tone: 'error', text: '帧已不存在' });
      return;
    }
    const currentSource = base.sources.find((item) => item.id === currentFrame.sourceId);
    if (!currentSource) {
      setTrimStatus({ tone: 'error', text: '缺少原画资源，无法读取像素' });
      return;
    }
    if (currentFrame.w <= 0 || currentFrame.h <= 0) {
      setTrimStatus({ tone: 'error', text: '帧宽高无效，无法裁剪' });
      return;
    }
    try {
      const image = await loadImage(currentSource.dataUrl);
      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.round(currentFrame.w));
      offscreen.height = Math.max(1, Math.round(currentFrame.h));
      const ctx = offscreen.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        setTrimStatus({ tone: 'error', text: '无法创建 2D 画布上下文' });
        return;
      }
      ctx.clearRect(0, 0, offscreen.width, offscreen.height);
      ctx.drawImage(
        image,
        currentFrame.x,
        currentFrame.y,
        currentFrame.w,
        currentFrame.h,
        0,
        0,
        offscreen.width,
        offscreen.height,
      );
      const imageData = ctx.getImageData(0, 0, offscreen.width, offscreen.height);
      const bounds = trimBounds(imageData, { threshold: 1 });
      if (!bounds) {
        setTrimStatus({ tone: 'info', text: '未检测到非透明像素，帧保持不变' });
        return;
      }
      const unchanged =
        bounds.x === 0 &&
        bounds.y === 0 &&
        bounds.w === currentFrame.w &&
        bounds.h === currentFrame.h;
      if (unchanged) {
        setTrimStatus({ tone: 'info', text: `已是紧凑边界（${bounds.w}×${bounds.h}）` });
        return;
      }
      const target = {
        x: currentFrame.x + bounds.x,
        y: currentFrame.y + bounds.y,
        w: bounds.w,
        h: bounds.h,
      };
      updateProject((current) => trimFrameToBounds(current, currentFrame.id, target));
      setTrimStatus({
        tone: 'ok',
        text: `已裁剪透明边距：${currentFrame.w}×${currentFrame.h} → ${bounds.w}×${bounds.h}（x=${target.x}，y=${target.y}）`,
      });
    } catch (error) {
      setTrimStatus({ tone: 'error', text: `裁剪失败：${errorMessage(error)}` });
    }
  };

  const handleDelete = () => {
    if (!window.confirm(`删除帧「${frame.name}」？该帧会同时从所有动画中移除。`)) return;
    const base = useEditorStore.getState().project;
    const next = removeFrame(base, frame.id);
    updateProject(() => next);
    select(NO_SELECTION);
    if (useEditorStore.getState().preview.baselineFrameId === frame.id) {
      setPreview({ baselineFrameId: null });
    }
  };

  return (
    <div className="prop-stack">
      <div className="prop-section">
        <h4 className="prop-section-title">帧信息</h4>
        <div className="field">
          <span className="field-label">帧名称（双击资源库帧也可行内重命名）</span>
          <NameField
            value={frame.name}
            onCommit={handleRename}
            ariaLabel="帧名称"
            placeholder="帧名称"
          />
        </div>
        <dl className="kv-grid">
          <div>
            <dt>来源原画</dt>
            <dd>{source ? source.name : '缺失'}</dd>
          </div>
          <div>
            <dt>原画尺寸</dt>
            <dd className="mono">{source ? `${source.width}×${source.height}` : '—'}</dd>
          </div>
          <div>
            <dt>裁剪区域 x, y</dt>
            <dd className="mono">
              {frame.x}, {frame.y}
            </dd>
          </div>
          <div>
            <dt>裁剪尺寸 w×h</dt>
            <dd className="mono">
              {frame.w}×{frame.h}
            </dd>
          </div>
        </dl>
      </div>

      <div className="prop-section">
        <h4 className="prop-section-title">锚点（归一化 0~1）</h4>
        <div className="field-row">
          <label className="field">
            <span className="field-label">锚点 X</span>
            <NumberField
              value={anchorX}
              onChange={(value) => handleAnchor('x', value)}
              min={0}
              max={1}
              step={0.01}
              ariaLabel="锚点 X（0~1）"
            />
          </label>
          <label className="field">
            <span className="field-label">锚点 Y</span>
            <NumberField
              value={anchorY}
              onChange={(value) => handleAnchor('y', value)}
              min={0}
              max={1}
              step={0.01}
              ariaLabel="锚点 Y（0~1）"
            />
          </label>
        </div>
        <p className="hint">默认锚点 (0.5, 1) 表示底部中心；锚点用于主项目定位角色站立点。</p>
      </div>

      <div className="prop-section">
        <h4 className="prop-section-title">透明边距裁剪</h4>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            void handleAutoTrim();
          }}
          disabled={!source}
          title={source ? '读取帧区域像素并收缩到非透明内容边界' : '缺少原画资源'}
        >
          自动裁剪透明边距
        </button>
        {trimStatus ? (
          <p
            className={
              trimStatus.tone === 'error'
                ? 'field-error'
                : trimStatus.tone === 'ok'
                  ? 'ok-note'
                  : 'hint'
            }
          >
            {trimStatus.text}
          </p>
        ) : (
          <p className="hint">保留 alpha &gt; 1 的像素边界，并同步收缩帧裁剪矩形。</p>
        )}
      </div>

      <div className="prop-section">
        <h4 className="prop-section-title">引用该帧的动画</h4>
        {referencingAnimations.length === 0 ? (
          <p className="hint">尚未被任何动画引用（校验会产生告警）。</p>
        ) : (
          <div className="chip-list">
            {referencingAnimations.map((animation) => (
              <button
                key={animation.id}
                type="button"
                className="chip-button"
                onClick={() => select({ kind: 'animation', id: animation.id })}
              >
                {animation.name}
                <span className="chip-meta">{animation.frameIds.filter((id) => id === frame.id).length} 次引用</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="prop-section">
        <h4 className="prop-section-title">对象校验</h4>
        <ObjectIssues issues={issues} />
      </div>

      <div className="danger-zone">
        <button type="button" className="btn btn-danger btn-sm" onClick={handleDelete}>
          删除帧
        </button>
      </div>
    </div>
  );
}

function SourceProperties({ source }: { source: SpriteSource }) {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const setPreview = useEditorStore((state) => state.setPreview);

  const sourceFrames = useMemo(
    () => project.frames.filter((frame) => frame.sourceId === source.id),
    [project.frames, source.id],
  );

  const handleRename = (next: string): string | null => {
    const trimmed = next.trim();
    if (trimmed.length === 0) return '原画名称不能为空';
    updateProject((current) => ({
      ...current,
      sources: current.sources.map((item) =>
        item.id === source.id ? { ...item, name: trimmed } : item,
      ),
    }));
    return null;
  };

  const handleDelete = () => {
    if (
      !window.confirm(
        `删除原画「${source.name}」及其下 ${sourceFrames.length} 个帧？相关动画中的帧引用会一并移除。`,
      )
    ) {
      return;
    }
    const base = useEditorStore.getState().project;
    const next = removeSource(base, source.id);
    updateProject(() => next);
    select(NO_SELECTION);
    const remainingFrameIds = new Set(next.frames.map((frame) => frame.id));
    const preview = useEditorStore.getState().preview;
    if (preview.sourceId === source.id || (preview.baselineFrameId && !remainingFrameIds.has(preview.baselineFrameId))) {
      setPreview({ sourceId: null, baselineFrameId: null });
    }
  };

  return (
    <div className="prop-stack">
      <div className="prop-section">
        <h4 className="prop-section-title">原画信息</h4>
        <div className="field">
          <span className="field-label">原画名称</span>
          <NameField value={source.name} onCommit={handleRename} ariaLabel="原画名称" placeholder="原画名称" />
        </div>
        <dl className="kv-grid">
          <div>
            <dt>自然尺寸</dt>
            <dd className="mono">
              {source.width}×{source.height}
            </dd>
          </div>
          <div>
            <dt>已切帧数</dt>
            <dd className="mono">{sourceFrames.length}</dd>
          </div>
          <div>
            <dt>数据体积</dt>
            <dd className="mono">{Math.round(source.dataUrl.length / 1024)} KB（dataUrl）</dd>
          </div>
        </dl>
        <p className="hint">在中央切帧工具中按网格切分，或在画布上拖拽手动框选后「添加为帧」。</p>
      </div>

      <div className="prop-section">
        <h4 className="prop-section-title">该原画的帧</h4>
        {sourceFrames.length === 0 ? (
          <p className="hint">尚未切出帧。</p>
        ) : (
          <div className="chip-list">
            {sourceFrames.map((frame) => (
              <button
                key={frame.id}
                type="button"
                className="chip-button"
                onClick={() => select({ kind: 'frame', id: frame.id })}
              >
                {frame.name}
                <span className="chip-meta">
                  {frame.w}×{frame.h}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="danger-zone">
        <button type="button" className="btn btn-danger btn-sm" onClick={handleDelete}>
          删除原画及其帧
        </button>
      </div>
    </div>
  );
}

export default function PropertiesPanel() {
  const selection = useEditorStore((state) => state.selection);
  const project = useEditorStore((state) => state.project);
  const issues = useEditorStore((state) => state.validationIssues);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);

  const animationIndex =
    selection.kind === 'animation'
      ? project.animations.findIndex((item) => item.id === selection.id)
      : -1;
  const animation = animationIndex >= 0 ? project.animations[animationIndex] : undefined;

  const frameIndex =
    selection.kind === 'frame' ? project.frames.findIndex((item) => item.id === selection.id) : -1;
  const frame = frameIndex >= 0 ? project.frames[frameIndex] : undefined;
  const frameSource = frame ? project.sources.find((item) => item.id === frame.sourceId) : undefined;

  const source =
    selection.kind === 'source'
      ? project.sources.find((item) => item.id === selection.id)
      : undefined;

  const handleDeleteAnimation = () => {
    if (!animation) return;
    if (!window.confirm(`删除动画「${animation.name}」？其帧序列与标签配置将一并移除。`)) return;
    const base = useEditorStore.getState().project;
    const next = removeAnimation(base, animation.id);
    updateProject(() => next);
    select(NO_SELECTION);
  };

  return (
    <aside className="props-panel" aria-label="属性面板">
      <div className="panel-header">
        <h2 className="panel-title">属性</h2>
        {animation ? (
          <span className="badge badge-accent">动画</span>
        ) : frame ? (
          <span className="badge badge-muted">帧</span>
        ) : source ? (
          <span className="badge badge-muted">原画</span>
        ) : (
          <span className="badge badge-muted">未选中</span>
        )}
      </div>
      <div className="props-body">
        {animation ? (
          <div className="prop-stack">
            <AssetTagForm animation={animation} />
            <div className="prop-section">
              <h4 className="prop-section-title">对象校验</h4>
              <ObjectIssues issues={issuesForPrefix(issues, `animations[${animationIndex}]`)} />
            </div>
            <div className="danger-zone">
              <button type="button" className="btn btn-danger btn-sm" onClick={handleDeleteAnimation}>
                删除动画
              </button>
            </div>
          </div>
        ) : frame ? (
          <FrameProperties
            key={frame.id}
            frame={frame}
            source={frameSource}
            issues={issuesForPrefix(issues, `frames[${frameIndex}]`)}
          />
        ) : source ? (
          <SourceProperties key={source.id} source={source} />
        ) : selection.kind === 'candidate' || selection.kind === 'template' ? (
          <div className="props-empty">
            <strong>{selection.kind === 'candidate' ? '当前选中：演出候选' : '当前选中：台词模板'}</strong>
            <p>该对象属于演出编排模块，请切换到「演出编排」标签页编辑。</p>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setActiveTab('performance')}>
              前往演出编排
            </button>
          </div>
        ) : selection.kind ? (
          <div className="props-empty">
            <strong>选中的对象不存在</strong>
            <p>可能在别处已被删除，请在左侧重新选择。</p>
          </div>
        ) : (
          <div className="props-empty">
            <strong>尚未选中对象</strong>
            <p>在左侧资源库选择原画、帧或动画查看并编辑属性：</p>
            <ul className="props-tips">
              <li>原画：网格切分或手动框选切帧</li>
              <li>帧：重命名、锚点、透明边距裁剪</li>
              <li>动画：帧率、循环、事件 / 心情 / 动作 / 情绪标签</li>
            </ul>
          </div>
        )}
      </div>
    </aside>
  );
}

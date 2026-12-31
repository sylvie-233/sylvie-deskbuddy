'use client';

import { useMemo } from 'react';
import { resolveIdleMotion } from '@deskbuddy/core';
import {
  DEFAULT_MOTION_DURATION_MS,
  MAX_MOTIONS,
  createMotion,
  duplicateMotion,
  formatActionLabel,
  getActionUsage,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

function formatDuration(durationMs: number): string {
  return `${(durationMs / 1000).toFixed(2)}s`;
}

/** 左侧动作面板：动作列表、新建/复制/删除、待机标记与 action 加权选择说明 */
export default function MotionPanel() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const updateProject = useEditorStore((state) => state.updateProject);
  const activeMotionId = useCharacterUiStore((state) => state.activeMotionId);
  const setActiveMotionId = useCharacterUiStore((state) => state.setActiveMotionId);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const document = project.characterModel.document;
  const motions = document.motions;
  const explicitIdleId = document.defaults?.idleMotionId ?? null;
  const effectiveIdleId = useMemo(() => resolveIdleMotion(document)?.id ?? null, [document]);
  const actionUsage = useMemo(() => getActionUsage(document), [document]);
  const selectedMotionId =
    selection.kind === 'motion' && selection.id && motions.some((motion) => motion.id === selection.id)
      ? selection.id
      : activeMotionId;

  const handleCreate = () => {
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = createMotion(latestModel, { durationMs: DEFAULT_MOTION_DURATION_MS });
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const created = result.motion;
    select({ kind: 'motion', id: created.id });
    setActiveMotionId(created.id);
    const warningText = result.warnings.length > 0 ? `（${result.warnings[0]}）` : '';
    setStatusMessage(
      `已新建动作「${created.name || created.id}」(${created.id})${created.action === 'idle' ? '并设为待机动作' : ''}${warningText}`,
    );
  };

  const handleDuplicate = () => {
    if (!selectedMotionId) return;
    const latestModel = useEditorStore.getState().project.characterModel;
    const result = duplicateMotion(latestModel, selectedMotionId);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: 'motion', id: result.motion.id });
    setActiveMotionId(result.motion.id);
    setStatusMessage(
      `已复制为「${result.motion.name || result.motion.id}」(${result.motion.id})：${result.warnings[0] ?? ''}`,
    );
  };

  return (
    <div className="char-sidebar" aria-label="动作列表">
      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">动作 ({motions.length})</h3>
        </div>
        <div className="char-mesh-actions">
          <button
            type="button"
            className="btn btn-xs btn-primary"
            onClick={handleCreate}
            disabled={motions.length >= MAX_MOTIONS}
            title={`新建动作（上限 ${MAX_MOTIONS}）；无待机动作时默认创建待机动作`}
          >
            新建动作
          </button>
          <button
            type="button"
            className="btn btn-xs"
            onClick={handleDuplicate}
            disabled={!selectedMotionId || motions.length >= MAX_MOTIONS}
            title="复制当前动作（轨道与事件深拷贝，共享 action 时运行时按权重随机）"
          >
            复制
          </button>
        </div>

        {motions.length === 0 ? (
          <p className="char-muted">
            尚无动作。点击「新建动作」创建新的待机或自定义动作，再在底部时间轴中添加参数轨道与关键帧。
          </p>
        ) : (
          <ul className="char-list">
            {motions.map((motion) => {
              const active = activeMotionId === motion.id;
              const isExplicitIdle = explicitIdleId === motion.id;
              const isFallbackIdle = !isExplicitIdle && effectiveIdleId === motion.id;
              const keyCount = motion.tracks.reduce((sum, track) => sum + track.keys.length, 0);
              const sameActionCount = actionUsage.find((usage) => usage.action === motion.action)?.motionIds.length ?? 1;
              return (
                <li key={motion.id} className={active ? 'char-list__item is-active' : 'char-list__item'}>
                  <button
                    type="button"
                    className="char-list__row-btn"
                    onClick={() => {
                      select({ kind: 'motion', id: motion.id });
                      setActiveMotionId(motion.id);
                    }}
                    title={`${motion.id} · action=${motion.action} · 权重 ${motion.weight ?? 10}`}
                  >
                    <span className="char-list__name">
                      {motion.name || motion.id}
                      <span className="char-tag">{motion.action}</span>
                      {isExplicitIdle ? <span className="char-tag char-tag--ok">待机</span> : null}
                      {isFallbackIdle ? <span className="char-tag char-tag--warn">待机回退</span> : null}
                      {motion.loop === true ? <span className="char-tag">循环{motion.loopCount === 0 ? '∞' : `×${motion.loopCount ?? 1}`}</span> : null}
                    </span>
                    <span className="char-list__meta">
                      {formatDuration(motion.durationMs)} · {motion.tracks.length} 轨道 / {keyCount} 关键帧 ·{' '}
                      {motion.events?.length ?? 0} 事件 · 权重 {motion.weight ?? 10}
                      {sameActionCount > 1 ? ` · 同 action ${sameActionCount} 个` : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">Action 加权选择</h3>
        </div>
        {actionUsage.length === 0 ? (
          <p className="char-muted">按 action 汇总动作数量与权重，用于提示运行时加权随机选择。</p>
        ) : (
          <>
            <ul className="char-ref-list">
              {actionUsage.map((usage) => {
                const competing = usage.motionIds.length > 1;
                return (
                  <li key={usage.action} className={competing ? 'is-warn' : undefined}>
                    {formatActionLabel(usage.action)}：{usage.motionIds.length} 个动作
                    {competing ? `，总权重 ${usage.totalWeight}（加权随机）` : `，权重 ${usage.totalWeight}`}
                  </li>
                );
              })}
            </ul>
            {actionUsage.some((usage) => usage.motionIds.length > 1) ? (
              <p className="char-hint">
                同名 action 的多个 Motion 运行时按 weight 加权随机抽取；如需确定播放某个变体，可改用独立 action 名或调整权重。
              </p>
            ) : null}
            {effectiveIdleId === null && motions.length > 0 ? (
              <p className="char-hint">尚未指定待机动作（defaults.idleMotionId），且没有 action 为 idle 的动作。</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

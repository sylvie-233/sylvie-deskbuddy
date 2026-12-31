'use client';

import { useEffect, useState } from 'react';
import { CHARACTER_ID_PATTERN, CHARACTER_MODEL_LIMITS, validateCharacterModel } from '@deskbuddy/core';
import type {
  CharacterDeformer,
  CharacterRotationDeformer,
  CharacterRotationTransform,
  CharacterWarpBounds,
  CharacterWarpDeformer,
} from '@deskbuddy/types';
import {
  ROTATION_SCALE_MAX,
  ROTATION_SCALE_MIN,
  WARP_GRID_MAX,
  WARP_GRID_MIN,
  countDeformerReferences,
  deleteDeformer,
  findDefaultDeformerKeyformIndex,
  getDeformerImpactedMeshIds,
  getDeformerParentOptions,
  replaceDeformer,
  resizeWarpDeformer,
  resolveRotationKeyformTransform,
  resolveRotationRest,
  setDeformerParent,
  setRotationPivot,
  setRotationTransform,
  setWarpControlPoint,
  updateDeformerIdentity,
  updateWarpBounds,
} from '../../../lib';
import type { ActiveKeyform } from '../../../store/characterUiStore';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

interface DeformerDraft {
  id: string;
  name: string;
  // warp
  bx: string;
  by: string;
  bw: string;
  bh: string;
  cols: number;
  rows: number;
  // rotation
  px: string;
  py: string;
  tx: string;
  ty: string;
  rotation: string;
  scaleX: string;
  scaleY: string;
}

const GRID_SIZES = Array.from(
  { length: WARP_GRID_MAX - WARP_GRID_MIN + 1 },
  (_, index) => WARP_GRID_MIN + index,
);

function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function parameterDefaultsOf(document: { parameters: { id: string; default: number }[] }): Record<string, number> {
  const defaults: Record<string, number> = {};
  for (const def of document.parameters) defaults[def.id] = def.default;
  return defaults;
}

function activeTargetIndex(
  deformer: CharacterDeformer,
  active: ActiveKeyform | null,
): number | null {
  if (!active) return null;
  if (active.targetKind !== 'deformer' || active.targetId !== deformer.id) return null;
  if (!deformer.keyforms || active.index < 0 || active.index >= deformer.keyforms.length) return null;
  return active.index;
}

function rotationTargetTransform(
  deformer: CharacterRotationDeformer,
  active: ActiveKeyform | null,
): Required<CharacterRotationTransform> {
  const target = activeTargetIndex(deformer, active);
  return target === null ? resolveRotationRest(deformer) : resolveRotationKeyformTransform(deformer, target);
}

function buildDraft(
  deformer: CharacterDeformer,
  active: ActiveKeyform | null,
): DeformerDraft {
  const base: DeformerDraft = {
    id: deformer.id,
    name: deformer.name ?? '',
    bx: '0',
    by: '0',
    bw: '1',
    bh: '1',
    cols: 2,
    rows: 2,
    px: '0',
    py: '0',
    tx: '0',
    ty: '0',
    rotation: '0',
    scaleX: '1',
    scaleY: '1',
  };
  if (deformer.type === 'warp') {
    return {
      ...base,
      bx: formatNumber(deformer.bounds.x),
      by: formatNumber(deformer.bounds.y),
      bw: formatNumber(deformer.bounds.width),
      bh: formatNumber(deformer.bounds.height),
      cols: deformer.cols,
      rows: deformer.rows,
    };
  }
  const transform = rotationTargetTransform(deformer, active);
  return {
    ...base,
    px: formatNumber(deformer.pivot.x),
    py: formatNumber(deformer.pivot.y),
    tx: formatNumber(transform.x),
    ty: formatNumber(transform.y),
    rotation: formatNumber(transform.rotation),
    scaleX: formatNumber(transform.scaleX),
    scaleY: formatNumber(transform.scaleY),
  };
}

type RotationField = 'tx' | 'ty' | 'rotation' | 'scaleX' | 'scaleY';

const ROTATION_FIELD_MAP: Record<RotationField, keyof CharacterRotationTransform> = {
  tx: 'x',
  ty: 'y',
  rotation: 'rotation',
  scaleX: 'scaleX',
  scaleY: 'scaleY',
};

function keyformValuesLabel(values: Record<string, number>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join(', ');
}

/** 选中变形器属性：标识、父子层级、Warp 网格 / bounds、Rotation 枢轴 / 变换、关键形目标与删除 */
export default function DeformerPropertiesCard() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const beginHistoryTransaction = useEditorStore((state) => state.beginHistoryTransaction);
  const endHistoryTransaction = useEditorStore((state) => state.endHistoryTransaction);
  const activeKeyform = useCharacterUiStore((state) => state.activeKeyform);
  const setActiveKeyform = useCharacterUiStore((state) => state.setActiveKeyform);
  const activateKeyform = useCharacterUiStore((state) => state.activateKeyform);
  const setSelectedVertices = useCharacterUiStore((state) => state.setSelectedVertices);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const model = project.characterModel;
  const document = model.document;
  const deformer =
    selection.kind === 'deformer' && selection.id
      ? document.deformers.find((item) => item.id === selection.id)
      : undefined;
  const deformerId = deformer?.id ?? null;
  const deformerName = deformer?.name ?? '';
  const deformerType = deformer?.type ?? '';

  const targetIndexForSync = deformer ? activeTargetIndex(deformer, activeKeyform) : null;
  const rotationTargetForSync =
    deformer && deformer.type === 'rotation'
      ? rotationTargetTransform(deformer, activeKeyform)
      : null;
  const boundsSync =
    deformer && deformer.type === 'warp'
      ? `${deformer.bounds.x},${deformer.bounds.y},${deformer.bounds.width},${deformer.bounds.height},${deformer.cols},${deformer.rows}`
      : '';
  const pivotSync = deformer && deformer.type === 'rotation' ? `${deformer.pivot.x},${deformer.pivot.y}` : '';
  const rotationSync = rotationTargetForSync
    ? `${rotationTargetForSync.x},${rotationTargetForSync.y},${rotationTargetForSync.rotation},${rotationTargetForSync.scaleX},${rotationTargetForSync.scaleY}`
    : '';
  const keyformSync = deformer ? String(deformer.keyforms?.length ?? 0) : '';
  const boundsSyncRef = boundsSync;
  const pivotSyncRef = pivotSync;
  const rotationSyncRef = rotationSync;
  const keyformSyncRef = keyformSync;
  const targetIndexRef = targetIndexForSync;
  const syncKey = `${deformerId ?? ''}|${deformerName}|${deformerType}|${targetIndexRef ?? 'rest'}|${boundsSyncRef}|${pivotSyncRef}|${rotationSyncRef}|${keyformSyncRef}`;

  const [draft, setDraft] = useState<DeformerDraft>(() =>
    deformer ? buildDraft(deformer, activeKeyform) : buildDraft({
      id: '',
      type: 'warp',
      parent: null,
      bounds: { x: 0, y: 0, width: 1, height: 1 },
      cols: 2,
      rows: 2,
    }, activeKeyform),
  );
  const [idError, setIdError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);

  useEffect(() => {
    if (!deformerId) return;
    const editor = useEditorStore.getState();
    const current = editor.project.characterModel.document.deformers.find(
      (item) => item.id === deformerId,
    );
    if (!current) return;
    setDraft(buildDraft(current, useCharacterUiStore.getState().activeKeyform));
    setIdError(null);
    setFieldError(null);
  }, [syncKey, deformerId]);

  if (!deformer) return null;

  const defaults = parameterDefaultsOf(document);
  const activeTarget = activeTargetIndex(deformer, activeKeyform);
  const refs = countDeformerReferences(document, deformer.id);
  const impactedMeshes = getDeformerImpactedMeshIds(document, deformer.id);
  const parentOptions = getDeformerParentOptions(document, deformer.id);
  const bindingsText =
    deformer.bindings && deformer.bindings.length > 0
      ? deformer.bindings.map((binding) => `${binding.parameter}[${binding.keys.join('/')}]`).join('、')
      : '无';

  const deformerIndex = document.deformers.findIndex((item) => item.id === deformer.id);
  const validation = validateCharacterModel(document);
  const prefix = `deformers[${deformerIndex}]`;
  const issues = [...validation.errors, ...validation.warnings]
    .filter((issue) => issue.path === prefix || issue.path.startsWith(`${prefix}.`))
    .map((issue) => ({
      severity: issue.severity === 'error' ? 'error' : 'warn',
      message: issue.message,
      path: issue.path.slice(prefix.length).replace(/^\./, '') || 'deformer',
    }));

  const mutateDeformer = (
    updater: (current: CharacterDeformer) => CharacterDeformer,
    options?: { history?: boolean },
  ) => {
    updateProject(
      (state) => {
        const currentModel = state.characterModel;
        const target = currentModel.document.deformers.find((item) => item.id === deformer.id);
        if (!target) return state;
        const nextDeformer = updater(target);
        if (nextDeformer === target) return state;
        return {
          ...state,
          characterModel: replaceDeformer(currentModel, nextDeformer),
        };
      },
      options,
    );
  };

  const resetDraft = () => {
    const current = useEditorStore
      .getState()
      .project.characterModel.document.deformers.find((item) => item.id === deformer.id);
    if (current) setDraft(buildDraft(current, useCharacterUiStore.getState().activeKeyform));
  };

  const commitIdentity = (patch: { id?: string; name?: string }) => {
    if (patch.id !== undefined && patch.id.trim() === deformer.id && patch.name === undefined) {
      setIdError(null);
      return;
    }
    const currentProject = useEditorStore.getState().project;
    const result = updateDeformerIdentity(currentProject.characterModel, deformer.id, patch);
    if (!result.ok) {
      if (patch.id !== undefined) setIdError(result.error);
      else setFieldError(result.error);
      resetDraft();
      return;
    }
    if (patch.id !== undefined) {
      const nextId = patch.id.trim();
      if (!CHARACTER_ID_PATTERN.test(nextId)) {
        setIdError('ID 需以字母开头，仅含字母、数字、下划线与连字符（1–32 字符）');
        resetDraft();
        return;
      }
      updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
      const ui = useCharacterUiStore.getState();
      const active = ui.activeKeyform;
      if (active && active.targetKind === 'deformer' && active.targetId === deformer.id) {
        ui.setActiveKeyform({ ...active, targetId: nextId });
      }
      select({ kind: 'deformer', id: nextId });
      setIdError(null);
      setStatusMessage(`变形器已重命名为「${nextId}」`);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setIdError(null);
  };

  const commitParent = (value: string) => {
    const parentId = value === '' ? null : value;
    const currentProject = useEditorStore.getState().project;
    const result = setDeformerParent(currentProject.characterModel, deformer.id, parentId);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage(parentId ? `父变形器 → ${parentId}` : '已设为根变形器（parent = null）');
  };

  const commitWarpBounds = () => {
    const current = useEditorStore
      .getState()
      .project.characterModel.document.deformers.find((item) => item.id === deformer.id);
    if (!current || current.type !== 'warp') return;
    const bounds: CharacterWarpBounds = {
      x: Number(draft.bx),
      y: Number(draft.by),
      width: Number(draft.bw),
      height: Number(draft.bh),
    };
    if (
      !Number.isFinite(bounds.x) ||
      !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height)
    ) {
      setFieldError('bounds 字段必须是有限数字');
      resetDraft();
      return;
    }
    const result = updateWarpBounds(current, bounds, defaults);
    if (!result.ok) {
      setFieldError(result.error);
      resetDraft();
      return;
    }
    setFieldError(null);
    mutateDeformer(() => result.deformer, { history: true });
    setStatusMessage(result.warnings[0] ?? 'Warp 变形区域已更新');
  };

  const changeWarpGridSize = (cols: number, rows: number) => {
    const currentProject = useEditorStore.getState().project;
    const current = currentProject.characterModel.document.deformers.find(
      (item) => item.id === deformer.id,
    );
    if (!current || current.type !== 'warp') return;
    const otherControlPoints = currentProject.characterModel.document.deformers.reduce((total, item) => {
      if (item.id === current.id || item.type !== 'warp') return total;
      return total + item.cols * item.rows;
    }, 0);
    if (otherControlPoints + cols * rows > CHARACTER_MODEL_LIMITS.maxTotalControlPoints) {
      setFieldError(
        `变形器控制点总数将超过上限 ${CHARACTER_MODEL_LIMITS.maxTotalControlPoints}`,
      );
      return;
    }
    const result = resizeWarpDeformer(current, cols, rows, defaults);
    if (!result.ok) {
      setFieldError(result.error);
      return;
    }
    setFieldError(null);
    mutateDeformer(() => result.deformer, { history: true });
    setStatusMessage(result.warnings[0] ?? `Warp 控制网格已调整为 ${cols}×${rows}`);
  };

  const commitPivot = () => {
    const current = useEditorStore
      .getState()
      .project.characterModel.document.deformers.find((item) => item.id === deformer.id);
    if (!current || current.type !== 'rotation') return;
    const px = Number(draft.px);
    const py = Number(draft.py);
    if (!Number.isFinite(px) || !Number.isFinite(py)) {
      setFieldError('枢轴坐标必须是有限数字');
      resetDraft();
      return;
    }
    const result = setRotationPivot(current, { x: px, y: py });
    if (!result.ok) {
      setFieldError(result.error);
      resetDraft();
      return;
    }
    setFieldError(null);
    mutateDeformer(() => result.deformer, { history: true });
    setStatusMessage(`Rotation 枢轴 → (${result.deformer.pivot.x}, ${result.deformer.pivot.y})`);
  };

  const applyRotationPatch = (
    patch: CharacterRotationTransform,
    options?: { history?: boolean; quiet?: boolean },
  ): boolean => {
    const current = useEditorStore
      .getState()
      .project.characterModel.document.deformers.find((item) => item.id === deformer.id);
    if (!current || current.type !== 'rotation') return false;
    const keyformIndex = activeTargetIndex(current, useCharacterUiStore.getState().activeKeyform);
    const result = setRotationTransform(current, patch, {
      ...(keyformIndex !== null ? { keyformIndex } : {}),
      parameterDefaults: defaults,
    });
    if (!result.ok) {
      setFieldError(result.error);
      if (!options?.quiet) resetDraft();
      return false;
    }
    setFieldError(null);
    mutateDeformer(() => result.deformer, options?.history ? { history: true } : undefined);
    if (!options?.quiet) {
      setStatusMessage(
        result.warnings[0] ??
          (keyformIndex !== null && keyformIndex !== findDefaultDeformerKeyformIndex(current.bindings, current.keyforms, defaults)
            ? `关键形 #${keyformIndex} 变换已更新`
            : 'restTransform 已更新（默认关键形已同步）'),
      );
    }
    return true;
  };

  const commitRotationField = (field: RotationField) => {
    const value = Number(draft[field]);
    if (!Number.isFinite(value)) {
      setFieldError('变换字段必须是有限数字');
      resetDraft();
      return;
    }
    const patch: CharacterRotationTransform = { [ROTATION_FIELD_MAP[field]]: value };
    if (!applyRotationPatch(patch, { history: true })) resetDraft();
  };

  const handleRotationSlider = (value: number) => {
    if (!Number.isFinite(value)) return;
    setDraft((prev) => ({ ...prev, rotation: formatNumber(value) }));
    if (!useEditorStore.getState().history.transaction) beginHistoryTransaction();
    applyRotationPatch({ rotation: value }, { quiet: true });
  };

  const handleKeyformTargetChange = (value: string) => {
    if (value === '') {
      setActiveKeyform(null);
      setStatusMessage('已取消关键形目标（编辑静止 / restTransform）');
      return;
    }
    const index = Number(value);
    if (!Number.isInteger(index)) return;
    const keyform = deformer.keyforms?.[index];
    if (!keyform) {
      setActiveKeyform({ targetKind: 'deformer', targetId: deformer.id, index });
      setStatusMessage(`正在编辑关键形 #${index}`);
      return;
    }
    activateKeyform({ targetKind: 'deformer', targetId: deformer.id, index }, keyform.values);
    setStatusMessage(`正在编辑关键形 #${index}（${keyformValuesLabel(keyform.values)}）`);
  };

  const handleWarpControlNudge = (controlIndex: number, dx: number, dy: number) => {
    const current = useEditorStore
      .getState()
      .project.characterModel.document.deformers.find((item) => item.id === deformer.id);
    if (!current || current.type !== 'warp') return;
    const keyform = current.keyforms?.[activeTarget ?? -1];
    if (!keyform) {
      setFieldError('请先在「关键形目标」选择非默认关键形');
      return;
    }
    const baseX = keyform.points[controlIndex * 2] ?? 0;
    const baseY = keyform.points[controlIndex * 2 + 1] ?? 0;
    const result = setWarpControlPoint(current, controlIndex, baseX + dx, baseY + dy, {
      keyformIndex: activeTarget ?? undefined,
      parameterDefaults: defaults,
    });
    if (!result.ok) {
      setFieldError(result.error);
      return;
    }
    setFieldError(null);
    mutateDeformer(() => result.deformer, { history: true });
  };

  const handleDelete = (mode: 'reparent' | 'cascade') => {
    const currentProject = useEditorStore.getState().project;
    const current = currentProject.characterModel.document.deformers.find(
      (item) => item.id === deformer.id,
    );
    if (!current) return;
    const currentRefs = countDeformerReferences(currentProject.characterModel.document, current.id);
    const name = current.name || current.id;
    const message =
      mode === 'cascade' && currentRefs.descendantCount > 0
        ? `级联删除变形器「${name}」及其 ${currentRefs.descendantCount} 个子变形器？受影响的 ${currentRefs.impactedMeshCount} 个 ArtMesh 将重挂到父级「${current.parent ?? '无'}」。`
        : currentRefs.descendantCount > 0
          ? `删除变形器「${name}」？其 ${currentRefs.directChildren} 个直接子变形器与 ${currentRefs.directMeshes} 个直接挂接的 ArtMesh 将重挂到父级「${current.parent ?? '无'}」，不会留下悬空引用。`
          : `删除变形器「${name}」？${currentRefs.impactedMeshCount > 0 ? `受其影响的 ${currentRefs.impactedMeshCount} 个 ArtMesh 将重挂到父级「${current.parent ?? '无'}」。` : ''}`;
    if (!window.confirm(message)) return;
    const result = deleteDeformer(currentProject.characterModel, current.id, mode);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const removed = new Set(result.removedDeformerIds);
    const ui = useCharacterUiStore.getState();
    if (ui.activeKeyform?.targetKind === 'deformer' && removed.has(ui.activeKeyform.targetId)) {
      ui.setActiveKeyform(null);
    }
    if (selection.kind === 'deformer' && selection.id && removed.has(selection.id)) {
      select({ kind: null, id: null });
    }
    setSelectedVertices([]);
    const parts = [`已删除变形器 ${result.removedDeformerIds.length} 个`];
    if (result.reparentedMeshIds.length > 0) {
      parts.push(`重挂 ArtMesh ${result.reparentedMeshIds.length} 个`);
    }
    if (result.reparentedDeformerIds.length > 0) {
      parts.push(`重挂子变形器 ${result.reparentedDeformerIds.length} 个`);
    }
    setStatusMessage(parts.join(' · '));
  };

  const warp = deformer.type === 'warp' ? (deformer as CharacterWarpDeformer) : null;
  const rotation = deformer.type === 'rotation' ? (deformer as CharacterRotationDeformer) : null;
  const defaultKeyformIndex = findDefaultDeformerKeyformIndex(
    deformer.bindings,
    deformer.keyforms,
    defaults,
  );
  const keyformTargetValue = activeTarget === null ? '' : String(activeTarget);
  const rotationTargetLabel =
    activeTarget === null
      ? 'restTransform（同步默认关键形）'
      : `关键形 #${activeTarget}${activeTarget === defaultKeyformIndex ? '（默认，同步 restTransform）' : ''}`;
  const warpControlCount = warp ? warp.cols * warp.rows : 0;
  const selectedWarpKeyform =
    warp && activeTarget !== null ? warp.keyforms?.[activeTarget] : undefined;
  const warpEditable = Boolean(
    warp && selectedWarpKeyform && activeTarget !== null && activeTarget !== defaultKeyformIndex,
  );
  const canNudgeControl = warpEditable && warpControlCount > 0;

  return (
    <section className="char-card" aria-label="变形器属性">
      <div className="char-card__head">
        <h3 className="char-card__title">变形器属性</h3>
        <div className="char-card__actions">
          {refs.descendantCount > 0 ? (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => handleDelete('reparent')}
              title="仅删除当前变形器，子项重挂到其父级"
            >
              删除并重挂子项
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-xs btn-danger-text"
            onClick={() => handleDelete(refs.descendantCount > 0 ? 'cascade' : 'reparent')}
            title={
              refs.descendantCount > 0
                ? `级联删除当前变形器与 ${refs.descendantCount} 个子变形器`
                : '删除当前变形器并重挂受影响对象'
            }
          >
            删除
          </button>
        </div>
      </div>

      <div className="char-form">
        <label className="char-field">
          <span className="char-field__label">变形器 ID（模型内唯一）</span>
          <input
            className="input"
            value={draft.id}
            spellCheck={false}
            onFocus={beginHistoryTransaction}
            onBlur={() => {
              endHistoryTransaction();
              commitIdentity({ id: draft.id });
            }}
            onChange={(event) => {
              setDraft((prev) => ({ ...prev, id: event.target.value }));
              setIdError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                setDraft((prev) => ({ ...prev, id: deformer.id }));
                setIdError(null);
                event.currentTarget.blur();
              }
            }}
          />
        </label>
        {idError ? (
          <p className="char-field__error" role="alert">
            {idError}
          </p>
        ) : null}

        <label className="char-field">
          <span className="char-field__label">名称（可选）</span>
          <input
            className="input"
            value={draft.name}
            placeholder={deformer.id}
            onFocus={beginHistoryTransaction}
            onBlur={() => {
              endHistoryTransaction();
              const next = draft.name.trim();
              if (next !== (deformer.name ?? '') && next.length > 0) {
                commitIdentity({ name: next });
              } else if (next.length === 0 && deformer.name) {
                commitIdentity({ name: '' });
              }
            }}
            onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        </label>

        <label className="char-field">
          <span className="char-field__label">父变形器（拖拽/下拉设置层级）</span>
          <select
            className="select"
            value={deformer.parent ?? ''}
            onChange={(event) => commitParent(event.target.value)}
          >
            <option value="">无（根变形器）</option>
            {deformer.parent && !document.deformers.some((item) => item.id === deformer.parent) ? (
              <option value={deformer.parent}>{deformer.parent}（缺失）</option>
            ) : null}
            {parentOptions.map((option) => (
              <option
                key={option.id}
                value={option.id}
                disabled={option.disabled}
                title={option.reason}
              >
                {'　'.repeat(option.depth)}{option.name} ({option.id})
                {option.disabled ? ' — 不可选' : ''}
              </option>
            ))}
          </select>
        </label>
        <p className="char-muted">
          类型：{deformer.type === 'warp' ? 'WarpDeformer（自由网格）' : 'RotationDeformer（旋转/缩放/平移）'}
          {' · '}绑定：{bindingsText}
          {' · '}关键形 {deformer.keyforms?.length ?? 0} 个
        </p>

        {deformer.keyforms && deformer.keyforms.length > 0 ? (
          <label className="char-field">
            <span className="char-field__label">关键形编辑目标</span>
            <select
              className="select"
              value={keyformTargetValue}
              onChange={(event) => handleKeyformTargetChange(event.target.value)}
            >
              <option value="">
                {deformer.type === 'warp' ? '未选择（Warp 默认网格由 bounds 决定）' : '静止（restTransform）'}
              </option>
              {deformer.keyforms.map((keyform, index) => (
                <option key={index} value={String(index)}>
                  #{index} · {keyformValuesLabel(keyform.values)}
                  {index === defaultKeyformIndex ? '（默认）' : ''}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="char-muted">
            尚未创建关键形：当前为静止网格 / restTransform。可在参数分区绑定参数并生成关键形后再编辑变形形态。
          </p>
        )}

        {warp ? (
          <>
            <div className="char-field-grid">
              <label className="char-field">
                <span className="char-field__label">bounds.x</span>
                <input
                  className="input"
                  type="number"
                  step={1}
                  value={draft.bx}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitWarpBounds();
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, bx: event.target.value }))}
                />
              </label>
              <label className="char-field">
                <span className="char-field__label">bounds.y</span>
                <input
                  className="input"
                  type="number"
                  step={1}
                  value={draft.by}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitWarpBounds();
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, by: event.target.value }))}
                />
              </label>
            </div>
            <div className="char-field-grid">
              <label className="char-field">
                <span className="char-field__label">bounds.width</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  step={1}
                  value={draft.bw}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitWarpBounds();
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, bw: event.target.value }))}
                />
              </label>
              <label className="char-field">
                <span className="char-field__label">bounds.height</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  step={1}
                  value={draft.bh}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitWarpBounds();
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, bh: event.target.value }))}
                />
              </label>
            </div>
            <div className="char-field-grid">
              <label className="char-field">
                <span className="char-field__label">列数 cols（2~8）</span>
                <select
                  className="select"
                  value={String(warp.cols)}
                  onChange={(event) => changeWarpGridSize(Number(event.target.value), warp.rows)}
                >
                  {GRID_SIZES.map((size) => (
                    <option key={size} value={String(size)}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
              <label className="char-field">
                <span className="char-field__label">行数 rows（2~8）</span>
                <select
                  className="select"
                  value={String(warp.rows)}
                  onChange={(event) => changeWarpGridSize(warp.cols, Number(event.target.value))}
                >
                  {GRID_SIZES.map((size) => (
                    <option key={size} value={String(size)}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="char-muted">
              控制点 {warpControlCount} 个（row-major，row 0 为底部 y 最小行）；默认关键形严格等于 bounds
              内规则网格{warpEditable ? '。拖动舞台控制点或下方微调当前关键形。' : '。'}
            </p>
            {selectedWarpKeyform ? (
              <div className="char-field-grid">
                <span className="char-field__label">
                  关键形 #{activeTarget} 控制点 #0 微调
                </span>
                <div className="char-mesh-actions">
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={!canNudgeControl}
                    onClick={() => handleWarpControlNudge(0, -1, 0)}
                  >
                    X −1
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={!canNudgeControl}
                    onClick={() => handleWarpControlNudge(0, 1, 0)}
                  >
                    X +1
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={!canNudgeControl}
                    onClick={() => handleWarpControlNudge(0, 0, -1)}
                  >
                    Y −1
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={!canNudgeControl}
                    onClick={() => handleWarpControlNudge(0, 0, 1)}
                  >
                    Y +1
                  </button>
                </div>
              </div>
            ) : null}
            {warp.keyforms && warp.keyforms.length > 0 && !warpEditable ? (
              <p className="char-muted">
                {activeTarget === null
                  ? '拖动控制点前请先在上方选择非默认关键形。'
                  : '默认关键形控制点锁定为规则网格，请调整 bounds 或选择其他关键形。'}
              </p>
            ) : null}
          </>
        ) : null}

        {rotation ? (
          <>
            <div className="char-field-grid">
              <label className="char-field">
                <span className="char-field__label">pivot.x</span>
                <input
                  className="input"
                  type="number"
                  step={1}
                  value={draft.px}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitPivot();
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, px: event.target.value }))}
                />
              </label>
              <label className="char-field">
                <span className="char-field__label">pivot.y</span>
                <input
                  className="input"
                  type="number"
                  step={1}
                  value={draft.py}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitPivot();
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, py: event.target.value }))}
                />
              </label>
            </div>
            <p className="char-muted">
              当前编辑目标：{rotationTargetLabel}。旋转公式 y-up 逆时针为正；可在舞台拖动枢轴或旋转手柄。
            </p>
            <div className="char-field-grid">
              <label className="char-field">
                <span className="char-field__label">平移 x</span>
                <input
                  className="input"
                  type="number"
                  step={1}
                  value={draft.tx}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitRotationField('tx');
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, tx: event.target.value }))}
                />
              </label>
              <label className="char-field">
                <span className="char-field__label">平移 y</span>
                <input
                  className="input"
                  type="number"
                  step={1}
                  value={draft.ty}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitRotationField('ty');
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, ty: event.target.value }))}
                />
              </label>
            </div>
            <label className="char-field">
              <span className="char-field__label">旋转 rotation（度，建议 -180~180）</span>
              <div className="char-slider-row">
                <input
                  className="input"
                  type="number"
                  step={1}
                  value={draft.rotation}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitRotationField('rotation');
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, rotation: event.target.value }))}
                />
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  value={Number.isFinite(Number(draft.rotation)) ? Number(draft.rotation) : 0}
                  onFocus={beginHistoryTransaction}
                  onBlur={endHistoryTransaction}
                  onChange={(event) => handleRotationSlider(Number(event.target.value))}
                  aria-label="旋转角度"
                />
              </div>
            </label>
            <div className="char-field-grid">
              <label className="char-field">
                <span className="char-field__label">缩放 scaleX（0.1~10）</span>
                <input
                  className="input"
                  type="number"
                  min={ROTATION_SCALE_MIN}
                  max={ROTATION_SCALE_MAX}
                  step={0.05}
                  value={draft.scaleX}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitRotationField('scaleX');
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, scaleX: event.target.value }))}
                />
              </label>
              <label className="char-field">
                <span className="char-field__label">缩放 scaleY（0.1~10）</span>
                <input
                  className="input"
                  type="number"
                  min={ROTATION_SCALE_MIN}
                  max={ROTATION_SCALE_MAX}
                  step={0.05}
                  value={draft.scaleY}
                  onFocus={beginHistoryTransaction}
                  onBlur={() => {
                    endHistoryTransaction();
                    commitRotationField('scaleY');
                  }}
                  onChange={(event) => setDraft((prev) => ({ ...prev, scaleY: event.target.value }))}
                />
              </label>
            </div>
            <p className="char-muted">
              scaleX/scaleY 超出 [0.1, 10] 会自动限幅；|rotation| &gt; 180° 会提示，关键形插值不做 ±180
              环绕。
            </p>
          </>
        ) : null}

        {fieldError ? (
          <p className="char-field__error" role="alert">
            {fieldError}
          </p>
        ) : null}

        <div className="char-field">
          <span className="char-field__label">
            影响的 ArtMesh（{impactedMeshes.length}）
          </span>
          {impactedMeshes.length === 0 ? (
            <p className="char-muted">尚无 ArtMesh 挂接到此变形器或其子变形器。</p>
          ) : (
            <ul className="char-list">
              {impactedMeshes.map((meshId) => {
                const mesh = document.artMeshes.find((item) => item.id === meshId);
                if (!mesh) return null;
                return (
                  <li key={meshId} className="char-list__item">
                    <button
                      type="button"
                      className="char-list__row-btn"
                      onClick={() => {
                        select({ kind: 'mesh', id: meshId });
                        setSelectedVertices([]);
                      }}
                    >
                      <span className="char-list__name">
                        {mesh.name || mesh.id}
                        <span className="char-tag">{mesh.image}</span>
                      </span>
                      <span className="char-list__meta">
                        父变形器：{mesh.parent ?? '无'}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {issues.length > 0 ? (
          <div className="char-field">
            <span className="char-field__label">当前变形器校验问题</span>
            <ul className="char-issue-list">
              {issues.slice(0, 6).map((issue, index) => (
                <li
                  key={`${issue.path}-${index}`}
                  className={issue.severity === 'error' ? 'char-issue is-error' : 'char-issue is-warn'}
                >
                  <span className="char-issue__path">{issue.path}</span>
                  <span>{issue.message}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="char-muted">当前变形器未检出契约问题。</p>
        )}
      </div>
    </section>
  );
}

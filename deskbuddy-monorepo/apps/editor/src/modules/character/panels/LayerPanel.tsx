'use client';

import { useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import type { CharacterArtMesh } from '@deskbuddy/types';
import {
  addLayerGroup,
  addLayerWithAutoMesh,
  deleteLayer,
  deleteLayerGroup,
  estimateDataUrlBytes,
  formatImageBytesLabel,
  getLayerDrawOrder,
  getLayerGroups,
  moveLayerInDrawOrder,
  renameLayer,
  updateLayerGroup,
  updateLayerMeta,
  type AutoMeshSettings,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';
import { readLayerImageFile } from '../layerImages';

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

interface ImportSettingsForm {
  threshold: number;
  margin: number;
  cols: number;
  rows: number;
}

/** 多图层导入与图层管理：导入、重命名、显隐/锁定、绘制层级调整、删除与 ArtMesh 列表 */
export default function LayerPanel() {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const beginHistoryTransaction = useEditorStore((state) => state.beginHistoryTransaction);
  const endHistoryTransaction = useEditorStore((state) => state.endHistoryTransaction);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const setSelectedVertices = useCharacterUiStore((state) => state.setSelectedVertices);
  const setActiveKeyform = useCharacterUiStore((state) => state.setActiveKeyform);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const model = project.characterModel;
  const document = model.document;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [form, setForm] = useState<ImportSettingsForm>({
    threshold: 1,
    margin: 2,
    cols: 0,
    rows: 0,
  });
  const [rename, setRename] = useState<{ imageName: string; value: string } | null>(null);

  const order = useMemo(() => getLayerDrawOrder(model), [model]);
  const layerGroups = useMemo(() => getLayerGroups(document), [document]);
  const imageMap = useMemo(
    () => new Map(model.images.map((image) => [image.name, image])),
    [model.images],
  );
  const meshCountByImage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const mesh of document.artMeshes) {
      counts.set(mesh.image, (counts.get(mesh.image) ?? 0) + 1);
    }
    return counts;
  }, [document.artMeshes]);

  const sortedMeshes = useMemo(() => {
    return [...document.artMeshes].sort((left, right) => {
      if (left.zIndex !== right.zIndex) return right.zIndex - left.zIndex;
      return left.id.localeCompare(right.id);
    });
  }, [document.artMeshes]);

  const pickMeshesOfLayer = (imageName: string): CharacterArtMesh[] =>
    document.artMeshes.filter((mesh) => mesh.image === imageName);

  const selectFirstMeshOfLayer = (imageName: string) => {
    const meshes = pickMeshesOfLayer(imageName);
    const first = meshes[0];
    if (!first) {
      setStatusMessage(`图层「${imageName}」暂无 ArtMesh，可按「重新生成网格」或在导入时自动创建`);
      return;
    }
    select({ kind: 'mesh', id: first.id });
    setSelectedVertices([]);
    setActiveKeyform(null);
  };

  const buildSettings = (): AutoMeshSettings => {
    const settings: AutoMeshSettings = {
      threshold: clampInt(form.threshold, 0, 254),
      margin: clampInt(form.margin, 0, 64),
    };
    if (form.cols > 0) settings.cols = clampInt(form.cols, 1, 32);
    if (form.rows > 0) settings.rows = clampInt(form.rows, 1, 32);
    return settings;
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFilesSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0 || importing) return;
    setImporting(true);
    const settings = buildSettings();
    let imported = 0;
    let lastMeshId: string | null = null;
    const errors: string[] = [];
    const warnings: string[] = [];
    beginHistoryTransaction();
    try {
      for (const file of files) {
        try {
          const layer = await readLayerImageFile(file);
          const current = useEditorStore.getState().project.characterModel;
          const result = addLayerWithAutoMesh(current, { ...layer, settings });
          if (!result.ok) {
            errors.push(`${file.name}：${result.error}`);
            continue;
          }
          const nextModel = result.project;
          useEditorStore.getState().updateProject((state) => ({
            ...state,
            characterModel: nextModel,
          }));
          imported += 1;
          lastMeshId = result.mesh?.id ?? lastMeshId;
          for (const warning of result.warnings ?? []) warnings.push(`${file.name}：${warning}`);
        } catch (error) {
          errors.push(`${file.name}：${error instanceof Error ? error.message : '导入失败'}`);
        }
      }
    } finally {
      endHistoryTransaction();
      setImporting(false);
    }
    if (lastMeshId) {
      select({ kind: 'mesh', id: lastMeshId });
      setSelectedVertices([]);
      setActiveKeyform(null);
    }
    const parts: string[] = [];
    if (imported > 0) parts.push(`已导入 ${imported} 个图层并生成自动网格`);
    else parts.push('未导入任何图层');
    if (warnings.length > 0) parts.push(warnings[0] as string);
    if (errors.length > 0) parts.push(`${errors.length} 个失败：${errors[0]}`);
    setStatusMessage(parts.join('；'));
  };

  const toggleMetaFlag = (imageName: string, key: 'hidden' | 'locked') => {
    const current = useEditorStore.getState().project.characterModel;
    const meta = current.meta.layers[imageName] ?? {};
    const next = updateLayerMeta(current, imageName, { [key]: !meta[key] });
    updateProject((state) => ({ ...state, characterModel: next }), { history: true });
    if (key === 'locked' && !meta.locked) {
      // 锁定图层的网格清空顶点选择
      const selected = useEditorStore.getState().selection;
      if (selected.kind === 'mesh') {
        const mesh = current.document.artMeshes.find((item) => item.id === selected.id);
        if (mesh?.image === imageName) setSelectedVertices([]);
      }
    }
  };

  const handleMoveLayer = (imageName: string, direction: 'up' | 'down') => {
    const current = useEditorStore.getState().project.characterModel;
    const currentOrder = getLayerDrawOrder(current);
    const index = currentOrder.indexOf(imageName);
    if (index < 0) return;
    if (direction === 'up' && index >= currentOrder.length - 1) return;
    if (direction === 'down' && index <= 0) return;
    const next = moveLayerInDrawOrder(current, imageName, direction);
    updateProject((state) => ({ ...state, characterModel: next }), { history: true });
    setStatusMessage(`图层「${imageName}」已${direction === 'up' ? '上移' : '下移'}（绘制顺序）`);
  };

  const commitRename = () => {
    const pending = rename;
    if (!pending) return;
    setRename(null);
    const oldName = pending.imageName;
    if (pending.value.trim() === oldName) return;
    const current = useEditorStore.getState().project.characterModel;
    const result = renameLayer(current, oldName, pending.value);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage(`图层已重命名为「${pending.value.trim()}」`);
  };

  const applyGroupPatch = (
    groupId: string,
    patch: Parameters<typeof updateLayerGroup>[2],
    message: string,
    history = true,
  ) => {
    const current = useEditorStore.getState().project.characterModel;
    const result = updateLayerGroup(current, groupId, patch);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    useEditorStore.getState().updateProject((state) => ({ ...state, characterModel: result.project }), {
      history,
    });
    if (history) setStatusMessage(message);
  };

  const handleAddGroup = () => {
    const current = useEditorStore.getState().project.characterModel;
    const result = addLayerGroup(current);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage('已新建图层组：可在 ArtMesh 属性中把网格归入组内，组透明度与层级随后生效');
  };

  const handleDeleteGroup = (groupId: string, name: string) => {
    const current = useEditorStore.getState().project.characterModel;
    const members = current.document.artMeshes.filter((mesh) => mesh.group === groupId).length;
    if (
      !window.confirm(
        `删除图层组「${name}」？组内 ${members} 个 ArtMesh 与子图层组将上移到其父级，不会删除网格。`,
      )
    ) {
      return;
    }
    const result = deleteLayerGroup(current, groupId);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage(`已删除图层组「${name}」并上移子节点`);
  };

  const handleDeleteLayer = (imageName: string) => {
    const current = useEditorStore.getState().project.characterModel;
    const meshCount = current.document.artMeshes.filter((mesh) => mesh.image === imageName).length;
    const confirmed = window.confirm(
      meshCount > 0
        ? `删除图层「${imageName}」？将同时删除其 ${meshCount} 个 ArtMesh 与内嵌图片。`
        : `删除图层「${imageName}」？将同时删除其内嵌图片。`,
    );
    if (!confirmed) return;
    const result = deleteLayer(current, imageName);
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const selected = useEditorStore.getState().selection;
    if (selected.kind === 'mesh' && selected.id && result.removedMeshIds.includes(selected.id)) {
      select({ kind: null, id: null });
      setSelectedVertices([]);
      setActiveKeyform(null);
    }
    setStatusMessage(
      result.removedMeshIds.length > 0
        ? `已删除图层「${imageName}」与 ${result.removedMeshIds.length} 个 ArtMesh`
        : `已删除图层「${imageName}」`,
    );
  };

  return (
    <div className="char-sidebar">
      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">图层 ({model.images.length})</h3>
          <button
            type="button"
            className="btn btn-xs btn-primary"
            onClick={handleImportClick}
            disabled={importing}
          >
            {importing ? '导入中…' : '导入图片'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/webp,image/jpeg,.png,.webp,.jpg,.jpeg"
            multiple
            hidden
            onChange={(event) => {
              void handleFilesSelected(event);
            }}
          />
        </div>

        <div className="char-auto-grid" aria-label="自动网格参数">
          <label className="char-auto-grid__field">
            <span>透明度阈值</span>
            <input
              className="input"
              type="number"
              min={0}
              max={254}
              value={form.threshold}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, threshold: clampInt(Number(event.target.value), 0, 254) }))
              }
              title="alpha 严格大于该值的像素计入有效内容（默认 1，保留半透明边缘）"
            />
          </label>
          <label className="char-auto-grid__field">
            <span>外扩(px)</span>
            <input
              className="input"
              type="number"
              min={0}
              max={64}
              value={form.margin}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, margin: clampInt(Number(event.target.value), 0, 64) }))
              }
              title="非透明边界四周外扩像素，避免半透明边缘被裁切"
            />
          </label>
          <label className="char-auto-grid__field">
            <span>列(0自动)</span>
            <input
              className="input"
              type="number"
              min={0}
              max={32}
              value={form.cols}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, cols: clampInt(Number(event.target.value), 0, 32) }))
              }
              title="网格列单元格数；0 表示按内容尺寸自动估算"
            />
          </label>
          <label className="char-auto-grid__field">
            <span>行(0自动)</span>
            <input
              className="input"
              type="number"
              min={0}
              max={32}
              value={form.rows}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, rows: clampInt(Number(event.target.value), 0, 32) }))
              }
              title="网格行单元格数；0 表示按内容尺寸自动估算"
            />
          </label>
        </div>
        <p className="char-hint">参数用于后续导入与「还原自动网格」；列表由上到下为前景到背景。</p>

        {order.length === 0 ? (
          <p className="char-muted">
            尚未导入图层。点击「导入图片」可一次选择多张 PNG / WebP / JPG，按非透明边界自动生成规则 ArtMesh。
          </p>
        ) : (
          <ul className="char-list">
            {[...order].reverse().map((imageName) => {
              const image = imageMap.get(imageName);
              if (!image) return null;
              const meta = model.meta.layers[imageName] ?? {};
              const meshCount = meshCountByImage.get(imageName) ?? 0;
              const orderIndex = order.indexOf(imageName);
              const isRenaming = rename?.imageName === imageName;
              const activeMesh = pickMeshesOfLayer(imageName).some(
                (mesh) => selection.kind === 'mesh' && selection.id === mesh.id,
              );
              return (
                <li
                  key={imageName}
                  className={`char-list__item char-layer-item${meta.hidden ? ' is-dim' : ''}${activeMesh ? ' is-active' : ''}`}
                >
                  <div className="char-layer-item__main">
                    <button
                      type="button"
                      className="char-icon-btn"
                      title={meta.hidden ? '显示图层' : '隐藏图层'}
                      aria-label={meta.hidden ? '显示图层' : '隐藏图层'}
                      onClick={() => toggleMetaFlag(imageName, 'hidden')}
                    >
                      {meta.hidden ? '○' : '●'}
                    </button>
                    <button
                      type="button"
                      className={`char-icon-btn${meta.locked ? ' is-locked' : ''}`}
                      title={meta.locked ? '解锁图层' : '锁定图层（禁止编辑顶点）'}
                      aria-label={meta.locked ? '解锁图层' : '锁定图层'}
                      onClick={() => toggleMetaFlag(imageName, 'locked')}
                    >
                      {meta.locked ? '🔒' : '🔓'}
                    </button>
                    <button
                      type="button"
                      className="char-thumb-btn"
                      title="选中该图层首个 ArtMesh"
                      onClick={() => selectFirstMeshOfLayer(imageName)}
                    >
                      <img className="char-thumb" src={image.dataUrl} alt="" draggable={false} />
                    </button>
                    <div className="char-list__body">
                      {isRenaming ? (
                        <input
                          className="input char-rename-input"
                          value={rename?.value ?? ''}
                          autoFocus
                          spellCheck={false}
                          onChange={(event) =>
                            setRename((prev) =>
                              prev ? { ...prev, value: event.target.value } : prev,
                            )
                          }
                          onBlur={commitRename}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              commitRename();
                            } else if (event.key === 'Escape') {
                              event.preventDefault();
                              setRename(null);
                            }
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className="char-list__row-btn"
                          onClick={() => selectFirstMeshOfLayer(imageName)}
                          title="选中该图层首个 ArtMesh"
                        >
                          <span className="char-list__name">
                            {imageName}
                            {meta.hidden ? <span className="char-tag">隐藏</span> : null}
                            {meta.locked ? <span className="char-tag">锁定</span> : null}
                          </span>
                          <span className="char-list__meta">
                            {image.width}×{image.height} ·{' '}
                            {formatImageBytesLabel(estimateDataUrlBytes(image.dataUrl))} · {meshCount}{' '}
                            网格
                          </span>
                        </button>
                      )}
                      {isRenaming ? (
                        <span className="char-list__meta">回车确认 · Esc 取消（字母开头，仅字母数字_-）</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="char-layer-item__actions">
                    <span className="char-list__meta">z {orderIndex + 1}</span>
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      title="上移一层（更靠前）"
                      disabled={orderIndex >= order.length - 1}
                      onClick={() => handleMoveLayer(imageName, 'up')}
                    >
                      上移
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      title="下移一层（更靠后）"
                      disabled={orderIndex <= 0}
                      onClick={() => handleMoveLayer(imageName, 'down')}
                    >
                      下移
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      title="重命名图层"
                      onClick={() => setRename({ imageName, value: imageName })}
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-danger-text"
                      title="删除图层及其 ArtMesh"
                      onClick={() => handleDeleteLayer(imageName)}
                    >
                      删除
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="char-card" aria-label="图层组">
        <div className="char-card__head">
          <h3 className="char-card__title">图层组 ({layerGroups.length})</h3>
          <button type="button" className="btn btn-xs" onClick={handleAddGroup}>
            新建图层组
          </button>
        </div>
        <p className="char-hint">
          图层组提供父子渲染层级：同层按 zIndex 排序，组透明度与子组/网格透明度逐级相乘；组可嵌套，删除组不会删除网格。
        </p>
        {layerGroups.length === 0 ? (
          <p className="char-muted">尚未创建图层组。新建后可在 ArtMesh 属性的「图层组」下拉中归入。</p>
        ) : (
          <ul className="char-list">
            {[...layerGroups]
              .sort((left, right) => right.zIndex - left.zIndex || left.id.localeCompare(right.id))
              .map((group) => {
                const displayName = group.name || group.id;
                const parentOptions = layerGroups.filter((item) => item.id !== group.id);
                return (
                  <li key={group.id} className="char-list__item char-layer-item">
                    <div className="char-layer-item__main">
                      <div className="char-list__body">
                        <div className="char-field-grid">
                          <label className="char-field">
                            <span className="char-field__label">名称 / id</span>
                            <input
                              className="input"
                              value={displayName}
                              readOnly
                              title={group.id}
                              onDoubleClick={() => {
                                const next = window.prompt('图层组名称', displayName);
                                if (next === null) return;
                                applyGroupPatch(group.id, { name: next }, `图层组已重命名为「${next.trim() || group.id}」`);
                              }}
                            />
                          </label>
                          <label className="char-field">
                            <span className="char-field__label">父图层组</span>
                            <select
                              className="select"
                              value={group.parent ?? ''}
                              onChange={(event) =>
                                applyGroupPatch(
                                  group.id,
                                  { parent: event.target.value === '' ? null : event.target.value },
                                  `已更新图层组「${displayName}」的父级`,
                                )
                              }
                            >
                              <option value="">无（顶层）</option>
                              {parentOptions.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.name || item.id}
                                </option>
                              ))}
                              {group.parent && !layerGroups.some((item) => item.id === group.parent) ? (
                                <option value={group.parent}>{group.parent}（缺失）</option>
                              ) : null}
                            </select>
                          </label>
                        </div>
                        <div className="char-field-grid">
                          <label className="char-field">
                            <span className="char-field__label">
                              组透明度{' '}
                              <span className="char-field__value">{Math.round(group.opacity * 100)}%</span>
                            </span>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.01}
                              value={group.opacity}
                              onPointerDown={beginHistoryTransaction}
                              onPointerUp={endHistoryTransaction}
                              onBlur={endHistoryTransaction}
                              onChange={(event) =>
                                applyGroupPatch(
                                  group.id,
                                  { opacity: Number(event.target.value) },
                                  '',
                                  false,
                                )
                              }
                            />
                          </label>
                          <label className="char-field">
                            <span className="char-field__label">组排序 zIndex</span>
                            <input
                              className="input"
                              type="number"
                              step={1}
                              value={group.zIndex}
                              onFocus={beginHistoryTransaction}
                              onBlur={endHistoryTransaction}
                              onChange={(event) => {
                                const value = Number(event.target.value);
                                if (!Number.isInteger(value)) return;
                                applyGroupPatch(group.id, { zIndex: value }, '', false);
                              }}
                            />
                          </label>
                        </div>
                      </div>
                      <div className="char-layer-item__actions">
                        <span className="char-tag">
                          {document.artMeshes.filter((mesh) => mesh.group === group.id).length} 网格
                        </span>
                        <button
                          type="button"
                          className="btn btn-xs btn-danger-text"
                          onClick={() => handleDeleteGroup(group.id, displayName)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
          </ul>
        )}
      </div>

      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">ArtMesh ({document.artMeshes.length})</h3>
        </div>
        {sortedMeshes.length === 0 ? (
          <p className="char-muted">尚未创建网格。导入图层后会自动生成规则 ArtMesh。</p>
        ) : (
          <ul className="char-list">
            {sortedMeshes.map((mesh) => {
              const active = selection.kind === 'mesh' && selection.id === mesh.id;
              const hidden = model.meta.layers[mesh.image]?.hidden === true;
              return (
                <li
                  key={mesh.id}
                  className={`char-list__item${hidden ? ' is-dim' : ''}${active ? ' is-active' : ''}`}
                >
                  <button
                    type="button"
                    className="char-list__row-btn"
                    onClick={() => {
                      select({ kind: 'mesh', id: mesh.id });
                      setSelectedVertices([]);
                      setActiveKeyform(null);
                    }}
                  >
                    <span className="char-list__name">
                      {mesh.name || mesh.id}
                      <span className="char-tag">z{mesh.zIndex}</span>
                      {mesh.isMask === true ? (
                        <span className="char-tag char-tag--warn" title="遮罩网格：仅裁剪其他网格，不直接绘制">
                          遮罩
                        </span>
                      ) : null}
                      {mesh.mask ? (
                        <span className="char-tag" title={`使用遮罩 ${mesh.mask.meshId} 裁剪`}>
                          蒙版 {mesh.mask.meshId}
                        </span>
                      ) : null}
                    </span>
                    <span className="char-list__meta">
                      {mesh.vertices.length / 2} 顶点 · {mesh.indices.length / 3} 三角形 · {mesh.image}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

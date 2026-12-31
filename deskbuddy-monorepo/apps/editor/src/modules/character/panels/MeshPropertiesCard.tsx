'use client';

import { useEffect, useState } from 'react';
import { CHARACTER_ID_PATTERN } from '@deskbuddy/core';
import type { CharacterArtMesh, CharacterBlendMode } from '@deskbuddy/types';
import {
  deleteArtMesh,
  duplicateArtMesh,
  findDefaultKeyformIndexForTarget,
  findLayerDataUrl,
  findMaskReferencingMeshes,
  getLayerGroups,
  getMaskMeshes,
  regenerateAutoMesh,
  renameArtMesh,
  setMeshGroup,
  setMeshIsMask,
  setMeshMask,
  validateMeshTopology,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';
import { decodeLayerPixels } from '../layerImages';
import { deleteSelectedMeshVertices } from '../meshActions';

const BLEND_MODES: readonly { value: CharacterBlendMode; label: string }[] = [
  { value: 'normal', label: '正常 (normal)' },
  { value: 'add', label: '叠加 (add)' },
  { value: 'multiply', label: '正片叠底 (multiply)' },
  { value: 'screen', label: '滤色 (screen)' },
];

interface MeshDraft {
  id: string;
  name: string;
  zIndex: string;
}

function toDraft(mesh: CharacterArtMesh): MeshDraft {
  return {
    id: mesh.id,
    name: mesh.name ?? '',
    zIndex: String(mesh.zIndex),
  };
}

/** 选中 ArtMesh 的属性编辑：标识、图层/混合/层级/父变形器、几何重置、复制与删除 */
export default function MeshPropertiesCard() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const beginHistoryTransaction = useEditorStore((state) => state.beginHistoryTransaction);
  const endHistoryTransaction = useEditorStore((state) => state.endHistoryTransaction);
  const selectedVertices = useCharacterUiStore((state) => state.selectedVertices);
  const setSelectedVertices = useCharacterUiStore((state) => state.setSelectedVertices);
  const activeKeyform = useCharacterUiStore((state) => state.activeKeyform);
  const setActiveKeyform = useCharacterUiStore((state) => state.setActiveKeyform);
  const activateKeyform = useCharacterUiStore((state) => state.activateKeyform);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const model = project.characterModel;
  const document = model.document;
  const mesh =
    selection.kind === 'mesh' && selection.id
      ? document.artMeshes.find((item) => item.id === selection.id)
      : undefined;
  const meshId = mesh?.id ?? null;

  const [draft, setDraft] = useState<MeshDraft>(() =>
    mesh ? toDraft(mesh) : { id: '', name: '', zIndex: '0' },
  );
  const [idError, setIdError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const meshName = mesh?.name;
  const meshZIndex = mesh?.zIndex;
  useEffect(() => {
    if (!meshId) return;
    setDraft({ id: meshId, name: meshName ?? '', zIndex: String(meshZIndex ?? 0) });
    setIdError(null);
    // 仅在切换网格或名称/层级被外部修改时同步草稿
  }, [meshId, meshName, meshZIndex]);

  if (!mesh) return null;

  const locked = model.meta.layers[mesh.image]?.locked === true;
  const layerGroups = getLayerGroups(document);
  const maskOwners = mesh.isMask === true ? findMaskReferencingMeshes(document, mesh.id) : [];
  const maskTargets = getMaskMeshes(document).filter((item) => item.id !== mesh.id);
  const maskMissing =
    mesh.mask !== undefined && mesh.mask !== null
      ? !document.artMeshes.some((item) => item.id === mesh.mask?.meshId && item.isMask === true)
      : false;
  const topologyIssues = validateMeshTopology(mesh);
  const keyformCount = mesh.keyforms?.length ?? 0;
  const bindingText =
    mesh.bindings && mesh.bindings.length > 0
      ? mesh.bindings.map((binding) => `${binding.parameter}[${binding.keys.join('/')}]`).join('、')
      : '无';
  const defaultKeyformIndex = findDefaultKeyformIndexForTarget(mesh, document.parameters);
  const activeKeyformIndex =
    activeKeyform &&
    activeKeyform.targetKind === 'mesh' &&
    activeKeyform.targetId === mesh.id &&
    activeKeyform.index >= 0 &&
    activeKeyform.index < keyformCount
      ? activeKeyform.index
      : null;

  const handleGroupChange = (value: string) => {
    const current = useEditorStore.getState().project.characterModel;
    const result = setMeshGroup(current, mesh.id, value === '' ? null : value);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setStatusMessage(
      value === ''
        ? `已将「${mesh.name || mesh.id}」移出图层组`
        : `已归入图层组「${layerGroups.find((group) => group.id === value)?.name || value}」`,
    );
  };

  const handleKeyformTargetChange = (value: string) => {
    if (value === '') {
      setActiveKeyform(null);
      setStatusMessage('已取消关键形目标（编辑静态网格并同步默认关键形）');
      return;
    }
    const index = Number(value);
    if (!Number.isInteger(index)) return;
    const keyform = mesh.keyforms?.[index];
    if (!keyform) return;
    activateKeyform({ targetKind: 'mesh', targetId: mesh.id, index }, keyform.values);
    setSelectedVertices([]);
    setStatusMessage(
      `正在编辑 ArtMesh 关键形 #${index}（${Object.entries(keyform.values)
        .map(([key, val]) => `${key}=${val}`)
        .join(', ')}）`,
    );
  };

  const mutateMesh = (
    updater: (current: CharacterArtMesh) => CharacterArtMesh,
    options?: { history?: boolean },
  ) => {
    updateProject(
      (state) => {
        const currentModel = state.characterModel;
        const target = currentModel.document.artMeshes.find((item) => item.id === mesh.id);
        if (!target) return state;
        return {
          ...state,
          characterModel: {
            ...currentModel,
            document: {
              ...currentModel.document,
              artMeshes: currentModel.document.artMeshes.map((item) =>
                item.id === mesh.id ? updater(item) : item,
              ),
            },
          },
        };
      },
      options,
    );
  };

  const commitId = () => {
    const trimmed = draft.id.trim();
    if (trimmed === mesh.id) {
      setIdError(null);
      return;
    }
    if (!CHARACTER_ID_PATTERN.test(trimmed)) {
      setIdError('ID 需以字母开头，仅含字母、数字、下划线与连字符（1–32 字符）');
      return;
    }
    if (document.artMeshes.some((item) => item.id !== mesh.id && item.id === trimmed)) {
      setIdError(`ArtMesh ID「${trimmed}」已存在`);
      return;
    }
    const currentModel = useEditorStore.getState().project.characterModel;
    const result = renameArtMesh(currentModel, mesh.id, trimmed);
    if (!result.ok) {
      setIdError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    const ui = useCharacterUiStore.getState();
    const active = ui.activeKeyform;
    if (active && active.targetKind === 'mesh' && active.targetId === mesh.id) {
      ui.setActiveKeyform({ ...active, targetId: trimmed });
    }
    select({ kind: 'mesh', id: trimmed });
    setDraft((prev) => ({ ...prev, id: trimmed }));
    setIdError(null);
    const maskUpdated = result.project.document.artMeshes.some(
      (item) => item.mask?.meshId === trimmed && item.id !== trimmed,
    );
    setStatusMessage(
      maskUpdated
        ? `ArtMesh 已重命名为「${trimmed}」，并同步更新遮罩引用`
        : `ArtMesh 已重命名为「${trimmed}」`,
    );
  };

  const commitName = () => {
    const trimmed = draft.name.trim();
    const nextName = trimmed.length > 0 ? trimmed : undefined;
    if (nextName === mesh.name || (trimmed.length === 0 && !mesh.name)) {
      setDraft((prev) => ({ ...prev, name: trimmed }));
      return;
    }
    mutateMesh(
      (current) => {
        const next: CharacterArtMesh = { ...current };
        if (nextName === undefined) delete next.name;
        else next.name = nextName;
        return next;
      },
      { history: true },
    );
    setDraft((prev) => ({ ...prev, name: trimmed }));
  };

  const commitZIndex = () => {
    const raw = Number(draft.zIndex);
    if (!Number.isFinite(raw)) {
      setDraft((prev) => ({ ...prev, zIndex: String(mesh.zIndex) }));
      return;
    }
    const value = Math.round(raw);
    if (value !== mesh.zIndex) {
      mutateMesh((current) => ({ ...current, zIndex: value }), { history: true });
      setStatusMessage(`绘制层级 zIndex → ${value}`);
    }
    setDraft((prev) => ({ ...prev, zIndex: String(value) }));
  };

  const handleOpacityChange = (value: number) => {
    const clamped = Math.min(1, Math.max(0, value));
    beginHistoryTransaction();
    mutateMesh((current) => ({ ...current, opacity: Math.round(clamped * 100) / 100 }));
  };

  const handleImageChange = (imageName: string) => {
    if (!imageName || imageName === mesh.image) return;
    mutateMesh((current) => ({ ...current, image: imageName }), { history: true });
    setStatusMessage(`ArtMesh 已改用图层「${imageName}」的贴图；可点击「还原自动网格」按新图层重算网格`);
  };

  const handleParentChange = (value: string) => {
    const parent = value === '' ? null : value;
    if (parent !== null && parent === mesh.id) return;
    mutateMesh((current) => ({ ...current, parent }), { history: true });
    setStatusMessage(parent ? `父变形器 → ${parent}` : '已移除父变形器（直接使用模型坐标）');
  };

  const handleRegenerate = async () => {
    if (busy || locked) return;
    const currentModel = useEditorStore.getState().project.characterModel;
    const dataUrl = findLayerDataUrl(currentModel, mesh.image);
    if (!dataUrl) {
      setStatusMessage(`图层「${mesh.image}」没有内嵌图片数据，无法自动重算网格`);
      return;
    }
    setBusy(true);
    try {
      const decoded = await decodeLayerPixels(dataUrl);
      const latest = useEditorStore.getState().project.characterModel;
      const result = regenerateAutoMesh(latest, mesh.id, decoded.pixels);
      if (!result.ok) {
        setStatusMessage(result.error);
        return;
      }
      const nextModel = result.project;
      updateProject((state) => ({ ...state, characterModel: nextModel }), { history: true });
      setSelectedVertices([]);
      const warnings = result.warnings ?? [];
      setStatusMessage(
        warnings.length > 0
          ? `已还原自动网格（${warnings[0]}）`
          : `已按图层「${mesh.image}」alpha 边界还原自动网格`,
      );
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : '还原自动网格失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicate = () => {
    const current = useEditorStore.getState().project.characterModel;
    const result = duplicateArtMesh(current, mesh.id);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    const nextMesh = result.mesh;
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    if (nextMesh) select({ kind: 'mesh', id: nextMesh.id });
    setSelectedVertices([]);
    setActiveKeyform(null);
    setStatusMessage(nextMesh ? `已复制为「${nextMesh.id}」` : '已复制 ArtMesh');
  };

  const handleDelete = () => {
    if (locked) {
      setStatusMessage(`图层「${mesh.image}」已锁定，请先解锁再删除 ArtMesh`);
      return;
    }
    const name = mesh.name || mesh.id;
    const maskSuffix =
      maskOwners.length > 0 ? `；另有 ${maskOwners.length} 个网格引用它作为遮罩，将同时解除遮罩` : '';
    const confirmed = window.confirm(
      keyformCount > 0 || (mesh.bindings && mesh.bindings.length > 0)
        ? `删除 ArtMesh「${name}」？其绑定与 ${keyformCount} 个关键形也会一并删除${maskSuffix}。`
        : `删除 ArtMesh「${name}」？${maskSuffix ? maskSuffix.slice(1) : ''}`,
    );
    if (!confirmed) return;
    const currentModel = useEditorStore.getState().project.characterModel;
    const result = deleteArtMesh(currentModel, mesh.id);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: null, id: null });
    setSelectedVertices([]);
    setActiveKeyform(null);
    setStatusMessage(
      maskOwners.length > 0
        ? `已删除 ArtMesh「${name}」并解除 ${maskOwners.length} 个遮罩引用`
        : `已删除 ArtMesh「${name}」`,
    );
  };

  return (
    <section className="char-card" aria-label="ArtMesh 属性">
      <div className="char-card__head">
        <h3 className="char-card__title">ArtMesh 属性</h3>
        <div className="char-card__actions">
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={handleDuplicate}
            title="复制当前 ArtMesh 并置顶"
          >
            复制
          </button>
          <button
            type="button"
            className="btn btn-xs btn-danger-text"
            onClick={handleDelete}
            disabled={locked}
            title={locked ? '图层已锁定，解锁后可删除' : '删除当前 ArtMesh'}
          >
            删除
          </button>
        </div>
      </div>

      {locked ? (
        <p className="char-lock-note">图层「{mesh.image}」已锁定：顶点编辑与网格重置已禁用，可在图层面板解锁。</p>
      ) : null}

      <div className="char-form">
        <label className="char-field">
          <span className="char-field__label">ID（模型内唯一）</span>
          <input
            className="input"
            value={draft.id}
            spellCheck={false}
            onFocus={beginHistoryTransaction}
            onBlur={() => {
              endHistoryTransaction();
              commitId();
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
                setDraft((prev) => ({ ...prev, id: mesh.id }));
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
            placeholder={mesh.id}
            onFocus={beginHistoryTransaction}
            onBlur={() => {
              endHistoryTransaction();
              commitName();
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

        <div className="char-field-grid">
          <label className="char-field">
            <span className="char-field__label">贴图图层</span>
            <select
              className="select"
              value={mesh.image}
              onChange={(event) => handleImageChange(event.target.value)}
            >
              {!document.images.some((image) => image.name === mesh.image) ? (
                <option value={mesh.image}>{mesh.image}（缺失）</option>
              ) : null}
              {document.images.map((image) => (
                <option key={image.name} value={image.name}>
                  {image.name}
                </option>
              ))}
            </select>
          </label>
          <label className="char-field">
            <span className="char-field__label">父变形器</span>
            <select
              className="select"
              value={mesh.parent ?? ''}
              onChange={(event) => handleParentChange(event.target.value)}
            >
              <option value="">无（模型坐标）</option>
              {document.deformers.map((deformer) => (
                <option key={deformer.id} value={deformer.id}>
                  {deformer.name || deformer.id}
                </option>
              ))}
              {mesh.parent && !document.deformers.some((item) => item.id === mesh.parent) ? (
                <option value={mesh.parent}>{mesh.parent}（缺失）</option>
              ) : null}
            </select>
          </label>
        </div>

        <div className="char-field-grid">
          <label className="char-field">
            <span className="char-field__label">绘制层级 zIndex</span>
            <input
              className="input"
              type="number"
              step={1}
              value={draft.zIndex}
              onFocus={beginHistoryTransaction}
              onBlur={() => {
                endHistoryTransaction();
                commitZIndex();
              }}
              onChange={(event) => setDraft((prev) => ({ ...prev, zIndex: event.target.value }))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">混合模式</span>
            <select
              className="select"
              value={mesh.blendMode}
              onChange={(event) =>
                mutateMesh(
                  (current) => ({ ...current, blendMode: event.target.value as CharacterBlendMode }),
                  { history: true },
                )
              }
            >
              {BLEND_MODES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="char-field-grid" aria-label="图层组归属">
          <label className="char-field">
            <span className="char-field__label">图层组</span>
            <select
              className="select"
              value={mesh.group ?? ''}
              onChange={(event) => handleGroupChange(event.target.value)}
            >
              <option value="">无（根层级）</option>
              {layerGroups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name || group.id}（不透明度 {Math.round(group.opacity * 100)}%）
                </option>
              ))}
              {mesh.group && !layerGroups.some((group) => group.id === mesh.group) ? (
                <option value={mesh.group}>{mesh.group}（缺失）</option>
              ) : null}
            </select>
          </label>
        </div>

        <div aria-label="遮挡蒙版设置">
          {mesh.isMask === true ? (
            <>
              <label className="char-check">
                <input
                  type="checkbox"
                  checked
                  disabled={maskOwners.length > 0}
                  onChange={(event) => {
                    const result = setMeshIsMask(
                      useEditorStore.getState().project.characterModel,
                      mesh.id,
                      event.target.checked,
                    );
                    if (!result.ok) {
                      setStatusMessage(result.error);
                      return;
                    }
                    updateProject((state) => ({ ...state, characterModel: result.project }), {
                      history: true,
                    });
                    setStatusMessage(
                      event.target.checked
                        ? `「${mesh.name || mesh.id}」已设为遮罩网格`
                        : `「${mesh.name || mesh.id}」已取消遮罩网格`,
                    );
                  }}
                />
                作为遮罩网格（isMask：仅裁剪其他网格，不直接绘制）
              </label>
              <span className="char-hint">
                舞台以彩色辅助线显示遮罩区域，可像普通网格一样编辑顶点/关键形；当前被{' '}
                {maskOwners.length} 个网格引用
                {maskOwners.length > 0
                  ? `（${maskOwners
                      .slice(0, 3)
                      .map((item) => item.name || item.id)
                      .join('、')}${maskOwners.length > 3 ? ' 等' : ''}）`
                  : ''}
                。{maskOwners.length > 0 ? '需先解除遮罩绑定才能取消遮罩标记。' : ''}
              </span>
            </>
          ) : (
            <>
              <label className="char-field">
                <span className="char-field__label">遮罩蒙版（可选）</span>
                <select
                  className="select"
                  value={mesh.mask?.meshId ?? ''}
                  onChange={(event) => {
                    const result = setMeshMask(
                      useEditorStore.getState().project.characterModel,
                      mesh.id,
                      event.target.value === '' ? null : event.target.value,
                    );
                    if (!result.ok) {
                      setStatusMessage(result.error);
                      return;
                    }
                    updateProject((state) => ({ ...state, characterModel: result.project }), {
                      history: true,
                    });
                    setStatusMessage(
                      event.target.value === ''
                        ? `「${mesh.name || mesh.id}」已取消遮罩`
                        : `「${mesh.name || mesh.id}」使用遮罩「${event.target.value}」裁剪`,
                    );
                  }}
                >
                  <option value="">无（不裁剪）</option>
                  {maskTargets.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name || item.id}（{item.id}）
                    </option>
                  ))}
                  {maskMissing && mesh.mask ? (
                    <option value={mesh.mask.meshId}>{mesh.mask.meshId}（缺失/非遮罩）</option>
                  ) : null}
                </select>
                <span className="char-hint">
                  仅显示遮罩网格几何区域内的部分；遮罩区域随遮罩网格的变形/关键形实时变化。若无可选遮罩，可先复制一个网格并在其属性中勾选「作为遮罩网格」。
                </span>
              </label>
            </>
          )}
        </div>

        <label className="char-field">
          <span className="char-field__label">
            不透明度 <span className="char-field__value">{Math.round(mesh.opacity * 100)}%</span>
          </span>
          <input
            className="char-range"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={mesh.opacity}
            onFocus={beginHistoryTransaction}
            onBlur={endHistoryTransaction}
            onChange={(event) => handleOpacityChange(Number(event.target.value))}
          />
        </label>

        <div className="char-mesh-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              void handleRegenerate();
            }}
            disabled={busy || locked}
            title="按图层内嵌图片的非透明边界与自动网格参数重新生成规则网格（会重置关键形几何）"
          >
            {busy ? '计算中…' : '还原自动网格'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger-text"
            onClick={() => deleteSelectedMeshVertices()}
            disabled={selectedVertices.length === 0 || locked}
            title="删除舞台上选中的顶点（Delete / Backspace）"
          >
            删除选中顶点 ({selectedVertices.length})
          </button>
        </div>

        {keyformCount > 0 ? (
          <label className="char-field">
            <span className="char-field__label">关键形编辑目标</span>
            <select
              className="select"
              value={activeKeyformIndex === null ? '' : String(activeKeyformIndex)}
              onChange={(event) => handleKeyformTargetChange(event.target.value)}
            >
              <option value="">未选择（静态网格，同步默认关键形）</option>
              {mesh.keyforms?.map((keyform, index) => (
                <option key={index} value={String(index)}>
                  #{index} ·{' '}
                  {Object.entries(keyform.values)
                    .map(([key, val]) => `${key}=${val}`)
                    .join(', ')}
                  {index === defaultKeyformIndex ? '（默认）' : ''}
                </option>
              ))}
            </select>
            <span className="char-hint">
              选择关键形后将参数同步为组合值并只编辑该关键形顶点；默认关键形与静止网格同步；绑定与关键形网格在「参数」分区编辑。
            </span>
          </label>
        ) : (
          <p className="char-hint">尚未创建关键形：可在「参数」分区绑定参数并生成关键形网格后编辑非默认形态。</p>
        )}
      </div>

      <dl className="char-stats">
        <div>
          <dt>顶点 / 三角形</dt>
          <dd>
            {mesh.vertices.length / 2} / {mesh.indices.length / 3}
          </dd>
        </div>
        <div>
          <dt>关键形 / 绑定</dt>
          <dd>
            {keyformCount} / {bindingText}
          </dd>
        </div>
        <div>
          <dt>选中顶点</dt>
          <dd>{selectedVertices.length > 0 ? selectedVertices.join('、') : '无'}</dd>
        </div>
      </dl>

      {topologyIssues.length > 0 ? (
        <ul className="char-issue-list">
          {topologyIssues.map((issue, index) => (
            <li
              key={`${issue.code}-${index}`}
              className={issue.severity === 'error' ? 'char-issue is-error' : 'char-issue is-warn'}
            >
              <span>{issue.message}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="char-hint">拓扑检查通过：无退化三角形、越界下标或未引用顶点。</p>
      )}
    </section>
  );
}

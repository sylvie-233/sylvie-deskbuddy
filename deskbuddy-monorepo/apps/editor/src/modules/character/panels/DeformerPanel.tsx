'use client';

import {
  buildDeformerTree,
  countDeformerReferences,
  getDeformerDepth,
  getDeformerImpactedMeshIds,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

/** 左侧变形器面板：树形层级列表 + 创建 Warp / Rotation 工具与网格尺寸 */
export default function DeformerPanel() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const tool = useCharacterUiStore((state) => state.tool);
  const setTool = useCharacterUiStore((state) => state.setTool);
  const warpCols = useCharacterUiStore((state) => state.warpCols);
  const warpRows = useCharacterUiStore((state) => state.warpRows);
  const setWarpGridSize = useCharacterUiStore((state) => state.setWarpGridSize);
  const setSelectedVertices = useCharacterUiStore((state) => state.setSelectedVertices);
  const setActiveKeyform = useCharacterUiStore((state) => state.setActiveKeyform);

  const document = project.characterModel.document;
  const nodes = buildDeformerTree(document);

  const pickTool = (next: 'createWarp' | 'createRotation') => {
    setTool(tool === next ? 'select' : next);
  };

  return (
    <div className="char-sidebar">
      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">变形器 ({document.deformers.length})</h3>
        </div>
        <div className="char-mesh-actions">
          <button
            type="button"
            className={tool === 'createWarp' ? 'btn btn-xs btn-primary' : 'btn btn-xs'}
            onClick={() => pickTool('createWarp')}
            title="在舞台上按住左键框选矩形区域创建 Warp 变形器"
          >
            框选 Warp
          </button>
          <button
            type="button"
            className={tool === 'createRotation' ? 'btn btn-xs btn-primary' : 'btn btn-xs'}
            onClick={() => pickTool('createRotation')}
            title="在舞台上点击放置枢轴创建 Rotation 变形器"
          >
            放置 Rotation
          </button>
        </div>
        <div className="char-auto-grid">
          <label className="char-auto-grid__field">
            <span>Warp 列</span>
            <input
              className="input"
              type="number"
              min={2}
              max={8}
              step={1}
              value={warpCols}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) setWarpGridSize(Math.round(value), warpRows);
              }}
            />
          </label>
          <label className="char-auto-grid__field">
            <span>行</span>
            <input
              className="input"
              type="number"
              min={2}
              max={8}
              step={1}
              value={warpRows}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) setWarpGridSize(warpCols, Math.round(value));
              }}
            />
          </label>
        </div>
        <p className="char-muted">
          选中变形器后可在舞台拖动控制点 / 枢轴 / 旋转手柄；网格控制点按 row-major 排列，第 0 行为 y
          最小（底部）。
        </p>
        {nodes.length === 0 ? (
          <p className="char-muted">
            尚无变形器。选择「框选 Warp」或「放置 Rotation」后在舞台创建，再在右侧设置父子层级。
          </p>
        ) : (
          <ul className="char-tree">
            {nodes.map((node) => {
              const deformer = node.deformer;
              const active = selection.kind === 'deformer' && selection.id === deformer.id;
              const depth = Math.max(0, Math.min(8, node.depth));
              const refs = countDeformerReferences(document, deformer.id);
              const impacted = getDeformerImpactedMeshIds(document, deformer.id).length;
              return (
                <li key={deformer.id} className="char-tree__item">
                  <button
                    type="button"
                    className={active ? 'char-tree__row is-active' : 'char-tree__row'}
                    style={{ paddingLeft: 10 + depth * 16 }}
                    onClick={() => {
                      select({ kind: 'deformer', id: deformer.id });
                      setSelectedVertices([]);
                      setActiveKeyform(null);
                    }}
                    title={
                      node.missingParent
                        ? `父级「${deformer.parent ?? ''}」不存在`
                        : node.inCycle
                          ? '父子关系成环，请修正 parent'
                          : `${deformer.type === 'warp' ? 'Warp' : 'Rotation'} · 深度 ${getDeformerDepth(document, deformer.id)}`
                    }
                  >
                    <span className="char-tree__indent" aria-hidden="true">
                      {depth > 0 ? '└' : ''}
                    </span>
                    <span className="char-tree__body">
                      <span className="char-list__name">
                        {deformer.name || deformer.id}
                        <span className="char-tag">{deformer.type === 'warp' ? 'Warp' : 'Rotation'}</span>
                        {node.missingParent || node.inCycle ? (
                          <span className="char-tag char-tag--warn">层级异常</span>
                        ) : null}
                      </span>
                      <span className="char-list__meta">
                        {deformer.type === 'warp'
                          ? `${deformer.cols}×${deformer.rows} · ${deformer.keyforms?.length ?? 0} 关键形`
                          : `枢轴 (${deformer.pivot.x}, ${deformer.pivot.y}) · ${deformer.keyforms?.length ?? 0} 关键形`}
                        {` · 影响 ${impacted} 网格`}
                        {refs.descendantCount > 0 ? ` · ${refs.descendantCount} 子项` : ''}
                      </span>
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

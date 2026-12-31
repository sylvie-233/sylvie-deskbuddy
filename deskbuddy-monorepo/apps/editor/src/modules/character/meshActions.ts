'use client';

/**
 * 角色模块跨面板复用的编辑动作（直接读写 EditorStore / CharacterUiStore）。
 * 纯几何计算在 lib/character/meshOps.ts，本文件只负责组装历史与状态提示。
 */
import { deleteVerticesFromMesh } from '../../lib';
import { useCharacterUiStore } from '../../store/characterUiStore';
import { useEditorStore } from '../../store/editorStore';

/** 删除当前选中 ArtMesh 的选中顶点；返回是否执行了删除 */
export function deleteSelectedMeshVertices(): boolean {
  const editor = useEditorStore.getState();
  const ui = useCharacterUiStore.getState();
  const selection = editor.selection;
  if (selection.kind !== 'mesh' || !selection.id) return false;
  if (ui.selectedVertices.length === 0) {
    ui.setStatusMessage('请先在舞台上选择要删除的顶点');
    return false;
  }
  const model = editor.project.characterModel;
  const mesh = model.document.artMeshes.find((item) => item.id === selection.id);
  if (!mesh) return false;
  if (model.meta.layers[mesh.image]?.locked) {
    ui.setStatusMessage(`图层「${mesh.image}」已锁定，请先在图层面板解锁`);
    return false;
  }
  const result = deleteVerticesFromMesh(mesh, ui.selectedVertices);
  if (!result.ok) {
    ui.setStatusMessage(result.error);
    return false;
  }
  if (result.removed === 0) return false;
  editor.updateProject(
    (project) => ({
      ...project,
      characterModel: {
        ...project.characterModel,
        document: {
          ...project.characterModel.document,
          artMeshes: project.characterModel.document.artMeshes.map((item) =>
            item.id === mesh.id ? result.mesh : item,
          ),
        },
      },
    }),
    { history: true },
  );
  ui.setSelectedVertices([]);
  ui.setStatusMessage(
    `已删除 ${result.removed} 个顶点（剩余 ${result.mesh.vertices.length / 2} 顶点 / ${result.mesh.indices.length / 3} 三角形）`,
  );
  return true;
}

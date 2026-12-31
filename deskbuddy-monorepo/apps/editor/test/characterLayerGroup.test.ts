import { describe, expect, it } from 'vitest';
import type { CharacterArtMesh, CharacterLayerGroup } from '@deskbuddy/types';
import {
  addLayerGroup,
  cloneCharacterModelProject,
  deleteLayerGroup,
  getLayerGroups,
  normalizeCharacterModelProject,
  setMeshGroup,
  summarizeCharacterModel,
  updateLayerGroup,
  validateCharacterModelProject,
} from '../src/lib';
import type { CharacterModelProject } from '../src/lib';

function rectMesh(id: string, zIndex: number, extra: Partial<CharacterArtMesh> = {}): CharacterArtMesh {
  return {
    id,
    image: 'layer',
    zIndex,
    opacity: 1,
    blendMode: 'normal',
    parent: null,
    vertices: [-10, 10, 10, 10, 10, -10, -10, -10],
    uv: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    ...extra,
  };
}

function makeProject(): CharacterModelProject {
  return {
    document: {
      formatVersion: '1.2.0',
      modelId: 'group_demo',
      name: '图层组测试',
      canvas: { width: 300, height: 340, originX: 150, originY: 177 },
      images: [{ name: 'layer', file: 'textures/layer.png', width: 100, height: 100 }],
      parameters: [],
      deformers: [],
      artMeshes: [rectMesh('body', 1), rectMesh('face', 2), rectMesh('mask', 3, { isMask: true })],
      expressions: [],
      motions: [],
      physics: [],
    },
    images: [
      { name: 'layer', dataUrl: 'data:image/png;base64,layer', width: 100, height: 100 },
    ],
    meta: { layers: {} },
  };
}

function projectOf(result: { ok: boolean; project?: CharacterModelProject; error?: string }): CharacterModelProject {
  if (!result.ok || !result.project) throw new Error(result.error ?? '操作失败');
  return result.project;
}

function groupsOf(project: CharacterModelProject): CharacterLayerGroup[] {
  return getLayerGroups(project.document);
}

describe('图层组操作（E-26）', () => {
  it('新建、更新、成环阻止与删除上移', () => {
    let project = makeProject();
    const added1 = addLayerGroup(project, { name: '头部' });
    expect(added1.ok).toBe(true);
    project = projectOf(added1);
    const rootGroup = groupsOf(project)[0]!;
    expect(rootGroup.name).toBe('头部');
    expect(rootGroup.opacity).toBe(1);
    expect(rootGroup.parent).toBeNull();

    const added2 = addLayerGroup(project, { name: '脸', parent: rootGroup.id, opacity: 0.5 });
    project = projectOf(added2);
    const childGroup = groupsOf(project).find((group) => group.name === '脸')!;
    expect(childGroup.parent).toBe(rootGroup.id);
    expect(childGroup.opacity).toBe(0.5);
    expect(childGroup.zIndex).toBe(rootGroup.zIndex + 1);

    // 父级成环被拒绝
    const cyclic = updateLayerGroup(project, rootGroup.id, { parent: childGroup.id });
    expect(cyclic.ok).toBe(false);
    // 非法透明度 / zIndex / 父组
    expect(updateLayerGroup(project, rootGroup.id, { opacity: 1.5 }).ok).toBe(false);
    expect(updateLayerGroup(project, rootGroup.id, { zIndex: 1.5 }).ok).toBe(false);
    expect(updateLayerGroup(project, rootGroup.id, { parent: 'missing' }).ok).toBe(false);
    // 正常更新（重命名/透明度/排序）
    project = projectOf(
      updateLayerGroup(project, childGroup.id, { name: '脸部组', opacity: 0.25, zIndex: 7 }),
    );
    const updated = groupsOf(project).find((group) => group.id === childGroup.id)!;
    expect(updated).toMatchObject({ name: '脸部组', opacity: 0.25, zIndex: 7 });

    // 网格归入子组
    project = projectOf(setMeshGroup(project, 'face', childGroup.id));
    expect(project.document.artMeshes.find((mesh) => mesh.id === 'face')?.group).toBe(childGroup.id);
    expect(setMeshGroup(project, 'face', 'missing_group').ok).toBe(false);

    // 删除父组：子组与网格上移到顶层
    project = projectOf(deleteLayerGroup(project, rootGroup.id));
    expect(groupsOf(project).map((group) => group.id)).toEqual([childGroup.id]);
    expect(groupsOf(project)[0]?.parent).toBeNull();
    expect(project.document.artMeshes.find((mesh) => mesh.id === 'face')?.group).toBe(childGroup.id);

    // 删除子组：网格清除归属，不删除网格
    project = projectOf(deleteLayerGroup(project, childGroup.id));
    expect(groupsOf(project)).toEqual([]);
    expect(project.document.artMeshes.find((mesh) => mesh.id === 'face')?.group).toBeUndefined();
    expect(project.document.artMeshes).toHaveLength(3);

    // 清除归属
    const readded = projectOf(addLayerGroup(project, { name: '组' }));
    const groupId = groupsOf(readded)[0]!.id;
    const assigned = projectOf(setMeshGroup(readded, 'body', groupId));
    const cleared = projectOf(setMeshGroup(assigned, 'body', null));
    expect(cleared.document.artMeshes.find((mesh) => mesh.id === 'body')?.group).toBeUndefined();
  });

  it('校验问题定位到图层组路径，统计图层组与绘制调用', () => {
    const project = makeProject();
    const withGroup = projectOf(addLayerGroup(project, { name: '组' }));
    const groupId = groupsOf(withGroup)[0]!.id;
    const assigned = projectOf(setMeshGroup(withGroup, 'face', groupId));
    expect(validateCharacterModelProject(assigned).filter((issue) => issue.severity === 'error')).toEqual([]);

    const stats = summarizeCharacterModel(assigned);
    expect(stats.layerGroups).toBe(1);
    // 遮罩网格不直接绘制：3 个 ArtMesh 中只有 2 个绘制调用
    expect(stats.drawCalls).toBe(2);
    expect(stats.clippedMeshes).toBe(0);

    const broken = cloneCharacterModelProject(assigned);
    broken.document.layerGroups = [{ id: 'g1', parent: 'g2', zIndex: 0, opacity: 2 }];
    broken.document.artMeshes[0]!.group = 'g1';
    const issues = validateCharacterModelProject(broken);
    expect(issues.some((issue) => issue.path.endsWith('layerGroups[0].opacity'))).toBe(true);
    expect(issues.some((issue) => issue.path.endsWith('layerGroups[0].parent'))).toBe(true);
  });

  it('工程规范化保留图层组字段并升级到当前格式版本', () => {
    const normalized = normalizeCharacterModelProject({
      document: {
        modelId: 'old_char',
        name: '旧工程',
        formatVersion: '1.0.0',
        layerGroups: [{ id: 'g1', parent: null, zIndex: 3, opacity: 0.6 }],
      },
    });
    expect(normalized.document.formatVersion).toBe('1.2.0');
    expect(normalized.document.layerGroups).toEqual([
      { id: 'g1', parent: null, zIndex: 3, opacity: 0.6 },
    ]);
  });
});

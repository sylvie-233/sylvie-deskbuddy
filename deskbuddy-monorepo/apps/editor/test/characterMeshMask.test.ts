import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildModelPackage,
  cloneCharacterModelProject,
  deleteArtMesh,
  deleteLayer,
  findMaskReferencingMeshes,
  getMaskMeshes,
  parseModelPackageFiles,
  renameArtMesh,
  setMeshIsMask,
  setMeshMask,
  validateCharacterModelProject,
} from '../src/lib';
import type { CharacterModelProject, ModelPackageFile } from '../src/lib';

const DEMO_DIR = fileURLToPath(new URL('../../desktop/config/demo-model/', import.meta.url));

function loadDemoProject(): CharacterModelProject {
  const modelJson = readFileSync(`${DEMO_DIR}model.json`);
  const parsed = JSON.parse(modelJson.toString('utf8')) as { images: { file: string }[] };
  const files: ModelPackageFile[] = [{ path: 'model.json', data: new Uint8Array(modelJson) }];
  for (const image of parsed.images) {
    files.push({ path: image.file, data: new Uint8Array(readFileSync(`${DEMO_DIR}${image.file}`)) });
  }
  const result = parseModelPackageFiles(files);
  if (!result.ok) throw new Error(result.error);
  return result.model;
}

function projectOf(result: {
  ok: boolean;
  project?: CharacterModelProject;
  error?: string;
}): CharacterModelProject {
  if (!result.ok || !result.project) throw new Error(result.error ?? '操作失败');
  return result.project;
}

function errorOf(result: { ok: boolean; error?: string }): string {
  if (result.ok) throw new Error('预期操作失败');
  return result.error ?? '';
}

function withMask(project: CharacterModelProject): CharacterModelProject {
  const marked = setMeshIsMask(project, 'mouth_mesh', true);
  if (!marked.ok) throw new Error(marked.error);
  const masked = setMeshMask(marked.project, 'face_mesh', 'mouth_mesh');
  if (!masked.ok) throw new Error(masked.error);
  return masked.project;
}

describe('遮挡蒙版操作（E-25）', () => {
  it('设置/取消遮罩标记：设为遮罩时清除自身遮罩，被引用时拒绝取消', () => {
    const demo = loadDemoProject();
    expect(demo.document.formatVersion).toBe('1.2.0');
    const marked = setMeshIsMask(demo, 'mouth_mesh', true);
    expect(marked.ok).toBe(true);
    expect(projectOf(marked).document.artMeshes.find((m) => m.id === 'mouth_mesh')?.isMask).toBe(true);
    expect(getMaskMeshes(projectOf(marked).document ?? demo.document).map((m) => m.id)).toEqual(['mouth_mesh']);

    const masked = setMeshMask(projectOf(marked), 'face_mesh', 'mouth_mesh');
    expect(masked.ok).toBe(true);
    const owners = findMaskReferencingMeshes(projectOf(masked).document, 'mouth_mesh');
    expect(owners.map((m) => m.id)).toEqual(['face_mesh']);

    const blocked = setMeshIsMask(projectOf(masked), 'mouth_mesh', false);
    expect(blocked.ok).toBe(false);
    expect(errorOf(blocked)).toContain('仍被 1 个网格引用');

    // 取消一个本身带 mask 引用的网格的遮罩标记时，自身 mask 被清除
    const selfMarked = setMeshIsMask(projectOf(masked), 'face_mesh', true);
    expect(selfMarked.ok).toBe(true);
    const face = projectOf(selfMarked).document.artMeshes.find((m) => m.id === 'face_mesh');
    expect(face?.isMask).toBe(true);
    expect(face?.mask).toBeUndefined();
  });

  it('设置遮罩引用：校验目标存在、必须是遮罩、不能自引用且遮罩网格不能再引用', () => {
    const demo = loadDemoProject();
    const missing = setMeshMask(demo, 'face_mesh', 'no_such_mask');
    expect(missing.ok).toBe(false);
    expect(errorOf(missing)).toContain('不存在');

    const notMask = setMeshMask(demo, 'face_mesh', 'body_mesh');
    expect(notMask.ok).toBe(false);
    expect(errorOf(notMask)).toContain('不是遮罩网格');

    const self = setMeshMask(demo, 'face_mesh', 'face_mesh');
    expect(self.ok).toBe(false);
    expect(errorOf(self)).toContain('自身');

    const marked = setMeshIsMask(demo, 'mouth_mesh', true);
    expect(marked.ok).toBe(true);
    const maskOnMask = setMeshMask(projectOf(marked), 'mouth_mesh', 'mouth_mesh');
    expect(maskOnMask.ok).toBe(false);
    expect(errorOf(maskOnMask)).toContain('不能同时引用');

    const set = setMeshMask(projectOf(marked), 'face_mesh', 'mouth_mesh');
    expect(set.ok).toBe(true);
    if (!set.ok) throw new Error(set.error);
    expect(set.mesh?.mask).toEqual({ meshId: 'mouth_mesh' });

    const cleared = setMeshMask(projectOf(set), 'face_mesh', null);
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) throw new Error(cleared.error);
    expect(cleared.mesh?.mask).toBeUndefined();
  });

  it('重命名遮罩网格会同步更新引用，删除遮罩网格/图层会清理引用', () => {
    const demo = withMask(loadDemoProject());
    const renamed = renameArtMesh(demo, 'mouth_mesh', 'mouth_mask');
    expect(renamed.ok).toBe(true);
    const renamedProject = projectOf(renamed);
    const face = renamedProject.document.artMeshes.find((m) => m.id === 'face_mesh');
    expect(face?.mask).toEqual({ meshId: 'mouth_mask' });
    expect(renamedProject.document.artMeshes.some((m) => m.id === 'mouth_mesh')).toBe(false);

    const deleted = deleteArtMesh(renamedProject, 'mouth_mask');
    expect(deleted.ok).toBe(true);
    expect(
      projectOf(deleted).document.artMeshes.find((m) => m.id === 'face_mesh')?.mask,
    ).toBeUndefined();

    const byLayer = deleteLayer(demo, 'mouth');
    expect(byLayer.ok).toBe(true);
    expect(
      projectOf(byLayer).document.artMeshes.find((m) => m.id === 'face_mesh')?.mask,
    ).toBeUndefined();
  });

  it('校验问题定位到 mask 引用路径，导出/导入保留遮罩并写出版本 1.2.0', () => {
    const demo = withMask(loadDemoProject());
    const valid = validateCharacterModelProject(demo);
    expect(valid.filter((issue) => issue.severity === 'error')).toEqual([]);

    const broken = cloneCharacterModelProject(demo);
    const face = broken.document.artMeshes.find((m) => m.id === 'face_mesh');
    if (face) face.mask = { meshId: 'gone_mask' };
    const issues = validateCharacterModelProject(broken);
    const maskIssue = issues.find(
      (issue) => issue.severity === 'error' && issue.path.endsWith('.mask.meshId'),
    );
    expect(maskIssue).toBeDefined();
    expect(maskIssue?.path).toMatch(/^characterModel\.document\.artMeshes\[\d+\]\.mask\.meshId$/);

    const built = buildModelPackage(demo);
    expect(built.ok).toBe(true);
    const exported = JSON.parse(built.modelJson) as {
      formatVersion: string;
      artMeshes: { id: string; isMask?: boolean; mask?: { meshId: string } | null }[];
    };
    expect(exported.formatVersion).toBe('1.2.0');
    expect(exported.artMeshes.find((m) => m.id === 'mouth_mesh')?.isMask).toBe(true);
    expect(exported.artMeshes.find((m) => m.id === 'face_mesh')?.mask).toEqual({
      meshId: 'mouth_mesh',
    });

    const parsed = parseModelPackageFiles(built.files);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.model.document.artMeshes.find((m) => m.id === 'face_mesh')?.mask).toEqual({
      meshId: 'mouth_mesh',
    });
  });
});

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadCharacterModelFromDirectory } from '../src/main/characterModelLoader';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demoModelDir = path.join(desktopDir, 'config', 'demo-model');

describe('示例模型包 config/demo-model', () => {
  it('可由主进程加载器校验通过并读取全部纹理', async () => {
    const payload = await loadCharacterModelFromDirectory(demoModelDir);
    expect(payload.status).toBe('ready');
    expect(payload.errors).toEqual([]);
    expect(payload.document?.modelId).toBe('demo');
    expect(payload.loadedFrom).toBe(path.join(demoModelDir, 'model.json'));
    expect(Object.keys(payload.images).sort()).toEqual([
      'body',
      'eyes',
      'face',
      'hair',
      'mouth',
    ]);
    for (const dataUrl of Object.values(payload.images)) {
      expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    }
  });

  it('包含自定义动作 look_around、眨眼与待机呼吸配置', async () => {
    const payload = await loadCharacterModelFromDirectory(demoModelDir);
    const document = payload.document;
    expect(document).not.toBeNull();
    if (!document) return;
    const actions = document.motions.map((motion) => motion.action);
    expect(actions).toContain('idle');
    expect(actions).toContain('look_around');
    expect(document.defaults?.autoBlink).toBe(true);
    expect(document.defaults?.idleMotionId).toBe('idle');
    expect(document.physics).toHaveLength(1);
    expect(document.artMeshes.length).toBeGreaterThanOrEqual(6);
  });
});

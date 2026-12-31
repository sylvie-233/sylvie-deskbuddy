import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadCharacterModelFromDirectory,
  resolveCharacterModelDir,
} from '../src/main/characterModelLoader';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function createModelDocument(): Record<string, unknown> {
  return {
    formatVersion: '1.0.0',
    modelId: 'loader_demo',
    name: '加载测试角色',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 16, height: 16 }],
    parameters: [
      { id: 'mouthOpen', label: '张嘴', min: 0, max: 1, default: 0, standard: true },
    ],
    deformers: [],
    artMeshes: [
      {
        id: 'face_mesh',
        name: '脸部',
        image: 'face',
        zIndex: 0,
        opacity: 1,
        blendMode: 'normal',
        parent: null,
        vertices: [-10, 0, 10, 0, 10, 20, -10, 20],
        uv: [0, 0, 1, 0, 1, 1, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
      },
    ],
    expressions: [],
    motions: [],
    physics: [],
  };
}

interface FixtureOptions {
  document?: unknown;
  modelJsonText?: string;
  imageBytes?: Buffer;
  omitModelJson?: boolean;
  omitImage?: boolean;
}

function createModelFixture(options: FixtureOptions = {}): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'deskbuddy-model-'));
  tempDirs.push(root);
  if (!options.omitModelJson) {
    const text =
      options.modelJsonText ?? JSON.stringify(options.document ?? createModelDocument());
    writeFileSync(path.join(root, 'model.json'), text, 'utf8');
  }
  if (!options.omitImage) {
    mkdirSync(path.join(root, 'textures'), { recursive: true });
    writeFileSync(path.join(root, 'textures', 'face.png'), options.imageBytes ?? PNG_MAGIC);
  }
  return root;
}

function createEmptyDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'deskbuddy-empty-'));
  tempDirs.push(dir);
  return dir;
}

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveCharacterModelDir', () => {
  it('DESKBUDDY_MODEL_DIR 存在时优先采用（即使缺少 model.json）', () => {
    const envDir = createEmptyDir();
    const userDataDir = createEmptyDir();
    mkdirSync(path.join(userDataDir, 'models'), { recursive: true });
    writeFileSync(path.join(userDataDir, 'models', 'model.json'), '{}');

    expect(
      resolveCharacterModelDir({
        userDataDir,
        envDir,
        packaged: true,
        resourcesPath: createEmptyDir(),
      }),
    ).toBe(path.resolve(envDir));
  });

  it('DESKBUDDY_MODEL_DIR 目录不存在时忽略并继续按优先级查找', () => {
    const userDataDir = createEmptyDir();
    const userModels = path.join(userDataDir, 'models');
    mkdirSync(userModels, { recursive: true });
    writeFileSync(path.join(userModels, 'model.json'), '{}');

    expect(
      resolveCharacterModelDir({
        userDataDir,
        envDir: path.join(createEmptyDir(), 'not-exist'),
      }),
    ).toBe(path.join(userDataDir, 'models'));
  });

  it('userData/models 含 model.json 时优先于打包目录与开发目录', () => {
    const userDataDir = createEmptyDir();
    const userModels = path.join(userDataDir, 'models');
    mkdirSync(userModels, { recursive: true });
    writeFileSync(path.join(userModels, 'model.json'), '{}');

    const resourcesPath = createEmptyDir();
    const packagedModels = path.join(resourcesPath, 'config', 'models');
    mkdirSync(packagedModels, { recursive: true });
    writeFileSync(path.join(packagedModels, 'model.json'), '{}');

    expect(
      resolveCharacterModelDir({
        userDataDir,
        packaged: true,
        resourcesPath,
        appPath: resourcesPath,
        cwd: resourcesPath,
      }),
    ).toBe(userModels);
  });

  it('userData/models 不含 model.json 时被跳过', () => {
    const userDataDir = createEmptyDir();
    mkdirSync(path.join(userDataDir, 'models'), { recursive: true });
    const resourcesPath = createEmptyDir();
    const packagedModels = path.join(resourcesPath, 'config', 'models');
    mkdirSync(packagedModels, { recursive: true });
    writeFileSync(path.join(packagedModels, 'model.json'), '{}');

    expect(
      resolveCharacterModelDir({ userDataDir, packaged: true, resourcesPath }),
    ).toBe(packagedModels);
  });

  it('打包态优先 resourcesPath/config/models，缺失时返回 null', () => {
    const userDataDir = createEmptyDir();
    const resourcesPath = createEmptyDir();
    const packagedModels = path.join(resourcesPath, 'config', 'models');
    mkdirSync(packagedModels, { recursive: true });
    writeFileSync(path.join(packagedModels, 'model.json'), '{}');
    const appPath = createEmptyDir();
    const devModels = path.join(appPath, 'config', 'models');
    mkdirSync(devModels, { recursive: true });
    writeFileSync(path.join(devModels, 'model.json'), '{}');

    expect(resolveCharacterModelDir({ userDataDir, packaged: true, resourcesPath, appPath })).toBe(
      packagedModels,
    );
    expect(resolveCharacterModelDir({ userDataDir, packaged: true, resourcesPath: createEmptyDir() })).toBeNull();
  });

  it('开发态依次尝试 appPath、cwd、模块目录上溯', () => {
    const userDataDir = createEmptyDir();
    const appPath = createEmptyDir();
    const cwd = createEmptyDir();
    const dirname = path.join(createEmptyDir(), 'a', 'b');
    mkdirSync(dirname, { recursive: true });

    const cwdModels = path.join(cwd, 'config', 'models');
    mkdirSync(cwdModels, { recursive: true });
    writeFileSync(path.join(cwdModels, 'model.json'), '{}');
    expect(resolveCharacterModelDir({ userDataDir, appPath, cwd, dirname })).toBe(cwdModels);

    const appModels = path.join(appPath, 'config', 'models');
    mkdirSync(appModels, { recursive: true });
    writeFileSync(path.join(appModels, 'model.json'), '{}');
    expect(resolveCharacterModelDir({ userDataDir, appPath, cwd, dirname })).toBe(appModels);

    const fromDirname = path.resolve(dirname, '..', '..', 'config', 'models');
    mkdirSync(fromDirname, { recursive: true });
    writeFileSync(path.join(fromDirname, 'model.json'), '{}');
    expect(
      resolveCharacterModelDir({ userDataDir, appPath: createEmptyDir(), cwd: createEmptyDir(), dirname }),
    ).toBe(fromDirname);
  });

  it('所有候选均无可用的 model.json 时返回 null', () => {
    expect(
      resolveCharacterModelDir({
        userDataDir: createEmptyDir(),
        appPath: createEmptyDir(),
        cwd: createEmptyDir(),
      }),
    ).toBeNull();
  });
});

describe('loadCharacterModelFromDirectory', () => {
  it('合法模型包返回 ready、文档与图片 data URL', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const dir = createModelFixture();
    const payload = await loadCharacterModelFromDirectory(dir);

    expect(payload.status).toBe('ready');
    expect(payload.loadedFrom).toBe(path.join(dir, 'model.json'));
    expect(payload.document?.modelId).toBe('loader_demo');
    expect(payload.errors).toEqual([]);
    expect(payload.images.face?.startsWith('data:image/png;base64,')).toBe(true);
    const base64 = payload.images.face?.split(',')[1] ?? '';
    expect(Buffer.from(base64, 'base64').equals(PNG_MAGIC)).toBe(true);
  });

  it('目录不存在返回 invalid 且不抛异常', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const payload = await loadCharacterModelFromDirectory(
      path.join(createEmptyDir(), 'missing'),
    );
    expect(payload.status).toBe('invalid');
    expect(payload.document).toBeNull();
    expect(payload.images).toEqual({});
    expect(payload.errors[0]).toContain('模型目录不存在');
  });

  it('缺少 model.json 返回 invalid', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = createModelFixture({ omitModelJson: true });
    const payload = await loadCharacterModelFromDirectory(dir);
    expect(payload.status).toBe('invalid');
    expect(payload.errors.join('')).toContain('model.json');
  });

  it('model.json 不是合法 JSON 返回 invalid', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = createModelFixture({ modelJsonText: '{ broken json' });
    const payload = await loadCharacterModelFromDirectory(dir);
    expect(payload.status).toBe('invalid');
    expect(payload.errors.join('')).toContain('不是合法 JSON');
  });

  it('文档校验失败返回 invalid 并包含校验错误', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const document = createModelDocument();
    document.parameters = [
      { id: 'mouthOpen', label: '张嘴', min: 0, max: 2, default: 0, standard: true },
    ];
    const dir = createModelFixture({ document });
    const payload = await loadCharacterModelFromDirectory(dir);
    expect(payload.status).toBe('invalid');
    expect(payload.document).toBeNull();
    expect(payload.images).toEqual({});
    expect(payload.errors.length).toBeGreaterThan(0);
  });

  it('引用图片缺失返回 invalid', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = createModelFixture({ omitImage: true });
    const payload = await loadCharacterModelFromDirectory(dir);
    expect(payload.status).toBe('invalid');
    expect(payload.images).toEqual({});
    expect(payload.errors.join('')).toContain('图片不存在');
  });

  it('图片文件头与扩展名不匹配返回 invalid', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = createModelFixture({ imageBytes: Buffer.from('not a png file') });
    const payload = await loadCharacterModelFromDirectory(dir);
    expect(payload.status).toBe('invalid');
    expect(payload.errors.join('')).toContain('文件头与扩展名不匹配');
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8, strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  buildModelPackage,
  buildModelPackageZip,
  cloneCharacterModelProject,
  decodeBase64,
  decodeImageDataUrl,
  detectImageKind,
  encodeBase64,
  imageFileForDataUrl,
  normalizePackagePath,
  parseModelPackageFiles,
  parseModelPackageZip,
  readImageInfo,
  zipModelPackageFiles,
} from '../src/lib';
import type { CharacterModelProject, ModelPackageFile } from '../src/lib';

const DEMO_DIR = fileURLToPath(new URL('../../desktop/config/demo-model/', import.meta.url));

function readDemoFiles(): ModelPackageFile[] {
  const modelJson = readFileSync(`${DEMO_DIR}model.json`);
  const files: ModelPackageFile[] = [{ path: 'model.json', data: new Uint8Array(modelJson) }];
  const parsed = JSON.parse(modelJson.toString('utf8')) as {
    images: { file: string }[];
  };
  for (const image of parsed.images) {
    files.push({ path: image.file, data: new Uint8Array(readFileSync(`${DEMO_DIR}${image.file}`)) });
  }
  return files;
}

function loadDemoProject(): CharacterModelProject {
  const result = parseModelPackageFiles(readDemoFiles());
  if (!result.ok) throw new Error(result.error);
  return result.model;
}

function textOf(files: readonly ModelPackageFile[], path: string): string {
  const found = files.find((file) => file.path === path);
  if (!found) throw new Error(`missing ${path}`);
  return strFromU8(found.data);
}

describe('模型包 base64 编解码', () => {
  it('编码并解码任意字节长度', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 255]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) & 0xff);
      const encoded = encodeBase64(bytes);
      expect(encoded.length % 4).toBe(0);
      expect(decodeBase64(encoded)).toEqual(bytes);
    }
    expect(encodeBase64(Uint8Array.from([0x66, 0x6f, 0x6f]))).toBe('Zm9v');
    expect(encodeBase64(Uint8Array.from([0x66]))).toBe('Zg==');
  });

  it('拒绝非法 base64 字符串', () => {
    expect(decodeBase64('abc')).toBeNull();
    expect(decodeBase64('ab$d')).toBeNull();
    expect(decodeBase64('A===')).toBeNull();
    expect(decodeBase64('AA=A')).toBeNull();
    expect(decodeBase64('====')).toBeNull();
    expect(decodeBase64('AA==\n')).not.toBeNull();
  });

  it('解析图片 dataUrl', () => {
    const decoded = decodeImageDataUrl('data:image/jpg;base64,Zm9v');
    expect(decoded?.mime).toBe('image/jpeg');
    expect(decoded && strFromU8(decoded.bytes)).toBe('foo');
    expect(decodeImageDataUrl('data:text/plain;base64,Zm9v')).toBeNull();
    expect(decodeImageDataUrl('data:image/png;base64,***')).toBeNull();
  });
});

describe('图片魔数与尺寸解析', () => {
  it('识别 PNG / JPEG / WebP', () => {
    const demoFiles = readDemoFiles();
    const bodyPng = demoFiles.find((file) => file.path === 'textures/body.png');
    expect(bodyPng).toBeDefined();
    const pngInfo = readImageInfo(bodyPng?.data ?? new Uint8Array());
    expect(pngInfo).toEqual({ kind: 'png', width: 256, height: 256 });

    // JPEG: SOI + SOF0(height=16,width=32)
    const jpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x20, 0x01, 0x01, 0x11, 0x00,
    ]);
    expect(detectImageKind(jpeg)).toBe('jpg');
    expect(readImageInfo(jpeg)).toEqual({ kind: 'jpg', width: 32, height: 16 });

    // WebP VP8L: width=64, height=32
    const bits = (64 - 1) | ((32 - 1) << 14);
    const webp = new Uint8Array(25);
    webp.set(strToU8('RIFF'), 0);
    webp.set(strToU8('WEBP'), 8);
    webp.set(strToU8('VP8L'), 12);
    webp.set([0x2f, bits & 0xff, (bits >>> 8) & 0xff, (bits >>> 16) & 0xff, (bits >>> 24) & 0xff], 20);
    expect(detectImageKind(webp)).toBe('webp');
    expect(readImageInfo(webp)).toEqual({ kind: 'webp', width: 64, height: 32 });
    expect(detectImageKind(Uint8Array.from([1, 2, 3]))).toBeNull();
    expect(readImageInfo('not an image'.split('').map((char) => char.charCodeAt(0)) as unknown as Uint8Array)).toBeNull();
  });
});

describe('模型包路径规范化', () => {
  it('统一反斜杠并拒绝不安全路径', () => {
    expect(normalizePackagePath('demo\\textures\\body.png')).toBe('demo/textures/body.png');
    expect(normalizePackagePath('./model.json')).toBe('model.json');
    expect(normalizePackagePath('../model.json')).toBeNull();
    expect(normalizePackagePath('C:\\models\\model.json')).toBeNull();
    expect(normalizePackagePath('/etc/passwd')).toBeNull();
    expect(normalizePackagePath('')).toBeNull();
  });
});

describe('模型包导入（与桌面示例模型互导）', () => {
  it('读取桌面示例模型目录所有字段并生成内嵌图片', () => {
    const result = parseModelPackageFiles(readDemoFiles());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.formatVersion).toBe('1.0.0');
    expect(result.model.document.modelId).toBe('demo');
    expect(result.model.images.map((image) => image.name).sort()).toEqual([
      'body',
      'eyes',
      'face',
      'hair',
      'mouth',
    ]);
    for (const image of result.model.images) {
      expect(image.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
      expect(image.width).toBe(256);
    }
    expect(result.model.document.motions.length).toBeGreaterThan(0);
    expect(result.warnings).toEqual([]);
  });

  it('支持顶层文件夹与 Windows 反斜杠路径，中文目录名正常', () => {
    const demo = readDemoFiles();
    const prefixed = demo.map((file) => ({
      path: `中文角色包\\${file.path.replace(/\//g, '\\')}`,
      data: file.data,
    }));
    const result = parseModelPackageFiles(prefixed);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.model.document.name).toContain('示例角色');
    // 多余文件只给 warning，不阻断导入
    const withExtra = [...prefixed, { path: '中文角色包\\说明.txt', data: strToU8('说明') }];
    const extraResult = parseModelPackageFiles(withExtra);
    expect(extraResult.ok).toBe(true);
    if (extraResult.ok) {
      expect(extraResult.warnings.some((warning) => warning.includes('未引用的文件'))).toBe(true);
    }
  });

  it('导出→重新导入→再次导出不丢字段且无多余文件', () => {
    const original = loadDemoProject();
    const first = buildModelPackage(original);
    expect(first.ok).toBe(true);
    expect(first.errors).toEqual([]);
    expect(first.files.map((file) => file.path)).toEqual([
      'model.json',
      ...original.document.images.map((image) => image.file),
    ]);

    const exportedJson = JSON.parse(textOf(first.files, 'model.json')) as CharacterModelProject['document'];
    expect(exportedJson).toEqual(original.document);

    const reimported = parseModelPackageFiles(first.files);
    expect(reimported.ok).toBe(true);
    if (!reimported.ok) return;
    expect(reimported.warnings).toEqual([]);
    expect(reimported.model.document).toEqual(original.document);
    expect(reimported.model.images.map((image) => image.dataUrl)).toEqual(
      original.images.map((image) => image.dataUrl),
    );

    const second = buildModelPackage(reimported.model);
    expect(second.ok).toBe(true);
    expect(second.modelJson).toBe(first.modelJson);
    expect(second.files.map((file) => ({ path: file.path, size: file.data.length }))).toEqual(
      first.files.map((file) => ({ path: file.path, size: file.data.length })),
    );
  });

  it('ZIP 往返与 fflate 压缩包解析正常', () => {
    const original = loadDemoProject();
    const built = buildModelPackageZip(original);
    expect(built.ok).toBe(true);
    expect(built.zip).toBeInstanceOf(Uint8Array);
    const parsed = parseModelPackageZip(built.zip ?? new Uint8Array());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.model.document).toEqual(original.document);

    // 用 fflate 手工构造带中文顶层目录 + 多余文件的 ZIP
    const demo = readDemoFiles();
    const zipEntries: Record<string, Uint8Array> = {};
    for (const file of demo) zipEntries[`角色模型/${file.path}`] = file.data;
    zipEntries['角色模型/说明.txt'] = strToU8('hello');
    const zip = zipSync(zipEntries);
    const unpacked = parseModelPackageZip(zip);
    expect(unpacked.ok).toBe(true);
    if (unpacked.ok) {
      expect(unpacked.model.images).toHaveLength(5);
      expect(unpacked.warnings.some((warning) => warning.includes('未引用的文件'))).toBe(true);
    }
  });

  it('未引用图片导出时跳过，缺失内嵌数据时阻断', () => {
    const model = cloneCharacterModelProject(loadDemoProject());
    const hair = model.images.find((image) => image.name === 'hair');
    if (!hair) throw new Error('missing hair');
    model.document.images.push({ name: 'extra', file: 'textures/extra.png', width: 256, height: 25 });
    model.images.push({ ...hair, name: 'extra' });

    const built = buildModelPackage(model);
    expect(built.ok).toBe(true);
    expect(built.stats.skippedImages).toBe(1);
    expect(built.warnings.some((warning) => warning.includes('已跳过 1 张'))).toBe(true);
    expect(built.files.map((file) => file.path)).toEqual([
      'model.json',
      ...loadDemoProject().document.images.map((image) => image.file),
    ]);
    const exported = JSON.parse(textOf(built.files, 'model.json')) as CharacterModelProject['document'];
    expect(exported.images.some((image) => image.name === 'extra')).toBe(false);

    const broken = cloneCharacterModelProject(loadDemoProject());
    broken.images = broken.images.filter((image) => image.name !== 'body');
    const failed = buildModelPackage(broken);
    expect(failed.ok).toBe(false);
    expect(failed.files).toEqual([]);
    expect(failed.document).toBeNull();
    expect(failed.errors.some((error) => error.includes('body'))).toBe(true);
  });
});

describe('模型包导入错误提示', () => {
  it('缺少 model.json、非法 JSON、不支持的版本', () => {
    expect(parseModelPackageFiles([]).ok).toBe(false);
    const noModel = [{ path: 'textures/body.png', data: new Uint8Array([1, 2, 3]) }];
    const missing = parseModelPackageFiles(noModel);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('model.json');

    const badJson = parseModelPackageFiles([{ path: 'model.json', data: strToU8('{bad') }]);
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error).toContain('JSON');

    const demo = readDemoFiles();
    const demoDoc = JSON.parse(textOf(demo, 'model.json')) as Record<string, unknown>;
    const future = [{ path: 'model.json', data: strToU8(JSON.stringify({ ...demoDoc, formatVersion: '2.0.0' })) }, ...demo.slice(1)];
    const versionResult = parseModelPackageFiles(future);
    expect(versionResult.ok).toBe(false);
    if (!versionResult.ok) expect(versionResult.error).toContain('1.x');
  });

  it('拒绝不安全路径与重复路径', () => {
    const demo = readDemoFiles();
    const unsafe = parseModelPackageFiles([
      ...demo,
      { path: '../escape.png', data: new Uint8Array([1]) },
    ]);
    expect(unsafe.ok).toBe(false);
    if (!unsafe.ok) expect(unsafe.error).toContain('不安全的文件路径');

    const duplicate = parseModelPackageFiles([...demo, { path: 'textures\\body.png', data: demo[1]?.data ?? new Uint8Array() }]);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error).toContain('重复文件路径');
  });

  it('图片缺失、扩展名与内容不一致、core 校验失败给出可读错误', () => {
    const demo = readDemoFiles();
    const missingTexture = parseModelPackageFiles(demo.filter((file) => file.path !== 'textures/body.png'));
    expect(missingTexture.ok).toBe(false);
    if (!missingTexture.ok) {
      expect(missingTexture.errors.some((error) => error.includes('textures/body.png'))).toBe(true);
    }

    const doc = JSON.parse(textOf(demo, 'model.json')) as {
      images: { name: string; file: string }[];
    };
    const bodyImage = doc.images.find((image) => image.name === 'body');
    if (!bodyImage) throw new Error('missing body');
    bodyImage.file = 'textures/body.jpg';
    const mismatched = parseModelPackageFiles([
      { path: 'model.json', data: strToU8(JSON.stringify(doc)) },
      ...demo.slice(1),
      { path: 'textures/body.jpg', data: demo[1]?.data ?? new Uint8Array() },
    ]);
    expect(mismatched.ok).toBe(false);
    if (!mismatched.ok) expect(mismatched.errors.some((error) => error.includes('扩展名与内容格式不一致'))).toBe(true);

    const invalidDoc = { ...doc, modelId: '1bad', images: [] };
    const coreFailed = parseModelPackageFiles([{ path: 'model.json', data: strToU8(JSON.stringify(invalidDoc)) }]);
    expect(coreFailed.ok).toBe(false);
    if (!coreFailed.ok) expect(coreFailed.error).toContain('校验失败');
  });

  it('损坏的 ZIP 返回可读错误', () => {
    const result = parseModelPackageZip(strToU8('not a zip file'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('ZIP');
  });

  it('导出 ZIP 内路径均为 POSIX 且通过 unzip 验证', () => {
    const files = readDemoFiles();
    const zip = zipModelPackageFiles(files);
    const entries = unzipSync(zip);
    expect(Object.keys(entries).sort()).toEqual(files.map((file) => file.path).sort());
    expect(imageFileForDataUrl('body', 'data:image/png;base64,AA==')).toBe('textures/body.png');
  });
});

import { existsSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { CHARACTER_MODEL_LIMITS, isPathInside, validateCharacterModel } from '@deskbuddy/core';
import type { ValidationIssue } from '@deskbuddy/core';
import type { CharacterModelDocument, CharacterModelPayload } from '@deskbuddy/types';

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

const EXPECTED_IMAGE_KIND_BY_EXT: Readonly<Record<string, ImageKind>> = {
  '.png': 'png',
  '.webp': 'webp',
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
};

type ImageKind = 'png' | 'jpeg' | 'webp';

/** 目录解析上下文（纯函数，便于单测注入，不直接依赖 electron） */
export interface CharacterModelPathContext {
  userDataDir: string;
  /** 环境变量 DESKBUDDY_MODEL_DIR 的值 */
  envDir?: string;
  packaged?: boolean;
  resourcesPath?: string;
  appPath?: string;
  cwd?: string;
  dirname?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatIssue(issue: ValidationIssue): string {
  const issuePath = typeof issue.path === 'string' ? issue.path.trim() : '';
  const message = typeof issue.message === 'string' ? issue.message : '';
  if (issuePath && message) return `${issuePath}: ${message}`;
  return message || issuePath;
}

function hasModelJson(dir: string): boolean {
  try {
    return existsSync(path.join(dir, 'model.json'));
  } catch {
    return false;
  }
}

/**
 * 解析角色模型包目录，优先级（与方案 5.1 一致）：
 * 1. DESKBUDDY_MODEL_DIR（设置且目录存在即采用，即使缺少 model.json 也交由加载器返回 invalid）
 * 2. userData/models（含 model.json 时采用）
 * 3. 打包态 resourcesPath/config/models（含 model.json 时采用）
 * 4. 开发态 appPath/config/models → cwd/config/models → 模块目录上溯 config/models
 * 全部未命中返回 null（表示未安装模型包，宠物窗使用图集/程序化占位角色）。
 */
export function resolveCharacterModelDir(context: CharacterModelPathContext): string | null {
  const fromEnv = context.envDir?.trim();
  if (fromEnv) {
    const envDir = path.resolve(fromEnv);
    if (existsSync(envDir)) return envDir;
  }

  if (context.userDataDir) {
    const userModelsDir = path.join(context.userDataDir, 'models');
    if (hasModelJson(userModelsDir)) return userModelsDir;
  }

  if (context.packaged) {
    if (context.resourcesPath) {
      const packagedDir = path.join(context.resourcesPath, 'config', 'models');
      if (hasModelJson(packagedDir)) return packagedDir;
    }
    return null;
  }

  const candidates: string[] = [];
  if (context.appPath) candidates.push(path.join(context.appPath, 'config', 'models'));
  if (context.cwd) candidates.push(path.join(context.cwd, 'config', 'models'));
  if (context.dirname) {
    candidates.push(path.resolve(context.dirname, '..', '..', 'config', 'models'));
  }
  for (const candidate of candidates) {
    if (hasModelJson(candidate)) return candidate;
  }
  return null;
}

function detectImageKind(buffer: Buffer): ImageKind | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

function createInvalidPayload(
  loadedFrom: string,
  errors: string[],
  warnings: string[],
): CharacterModelPayload {
  return {
    loadedFrom,
    status: 'invalid',
    document: null,
    images: {},
    errors: [...errors],
    warnings: [...warnings],
  };
}

async function readModelDocument(
  modelDir: string,
  modelJsonPath: string,
  errors: string[],
  warnings: string[],
): Promise<CharacterModelDocument | null> {
  let realDir: string;
  let realModelJson: string;
  try {
    realDir = await realpath(modelDir);
  } catch (error) {
    errors.push(`模型目录不可访问：${modelDir}（${errorMessage(error)}）`);
    return null;
  }
  try {
    realModelJson = await realpath(modelJsonPath);
  } catch (error) {
    errors.push(`读取 model.json 失败：${modelJsonPath}（${errorMessage(error)}）`);
    return null;
  }
  if (!isPathInside(realDir, realModelJson)) {
    errors.push(`model.json 路径越界：${modelJsonPath}`);
    return null;
  }

  let rawText: string;
  try {
    const info = await stat(realModelJson);
    if (!info.isFile()) {
      errors.push(`model.json 不是普通文件：${modelJsonPath}`);
      return null;
    }
    if (info.size <= 0) {
      errors.push(`model.json 为空文件：${modelJsonPath}`);
      return null;
    }
    if (info.size > CHARACTER_MODEL_LIMITS.modelJsonBytes) {
      errors.push(
        `model.json 超过 ${CHARACTER_MODEL_LIMITS.modelJsonBytes} 字节上限：${modelJsonPath}`,
      );
      return null;
    }
    rawText = await readFile(realModelJson, 'utf8');
  } catch (error) {
    errors.push(`读取 model.json 失败：${errorMessage(error)}`);
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    errors.push(`model.json 不是合法 JSON：${errorMessage(error)}`);
    return null;
  }

  const result = validateCharacterModel(parsed);
  for (const issue of result.errors) errors.push(formatIssue(issue));
  for (const issue of result.warnings) warnings.push(formatIssue(issue));
  if (!result.ok || errors.length > 0 || !result.value) return null;
  return result.value;
}

async function readImageDataUrls(
  modelDir: string,
  document: CharacterModelDocument,
  errors: string[],
): Promise<Record<string, string>> {
  const images: Record<string, string> = {};
  let realDir: string;
  try {
    realDir = await realpath(modelDir);
  } catch (error) {
    errors.push(`模型目录不可访问：${modelDir}（${errorMessage(error)}）`);
    return images;
  }

  let totalBytes = 0;
  for (let index = 0; index < document.images.length; index += 1) {
    const image = document.images[index];
    if (!image) continue;
    const label = `images[${index}](${image.name})`;
    const resolvedPath = path.resolve(realDir, image.file);
    if (!isPathInside(realDir, resolvedPath)) {
      errors.push(`${label}: 图片路径越界：${image.file}`);
      continue;
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    const mime = IMAGE_MIME_BY_EXT[ext];
    const expectedKind = EXPECTED_IMAGE_KIND_BY_EXT[ext];
    if (!mime || !expectedKind) {
      errors.push(`${label}: 不支持的图片类型：${image.file}`);
      continue;
    }

    let realImagePath: string;
    try {
      realImagePath = await realpath(resolvedPath);
    } catch {
      errors.push(`${label}: 图片不存在：${image.file}`);
      continue;
    }
    if (!isPathInside(realDir, realImagePath)) {
      errors.push(`${label}: 图片真实路径越界：${image.file}`);
      continue;
    }

    let buffer: Buffer;
    try {
      const info = await stat(realImagePath);
      if (!info.isFile()) {
        errors.push(`${label}: 图片不是普通文件：${image.file}`);
        continue;
      }
      if (info.size <= 0 || info.size > CHARACTER_MODEL_LIMITS.imageBytes) {
        errors.push(
          `${label}: 图片大小非法（上限 ${CHARACTER_MODEL_LIMITS.imageBytes} 字节）：${image.file}`,
        );
        continue;
      }
      if (totalBytes + info.size > CHARACTER_MODEL_LIMITS.totalImageBytes) {
        errors.push(
          `${label}: 图片总大小超过 ${CHARACTER_MODEL_LIMITS.totalImageBytes} 字节上限：${image.file}`,
        );
        continue;
      }
      buffer = await readFile(realImagePath);
      if (buffer.length <= 0 || buffer.length > CHARACTER_MODEL_LIMITS.imageBytes) {
        errors.push(`${label}: 图片内容大小非法：${image.file}`);
        continue;
      }
      totalBytes += buffer.length;
    } catch (error) {
      errors.push(`${label}: 读取图片失败：${image.file}（${errorMessage(error)}）`);
      continue;
    }

    const detected = detectImageKind(buffer);
    if (detected !== expectedKind) {
      errors.push(`${label}: 图片文件头与扩展名不匹配：${image.file}`);
      continue;
    }
    images[image.name] = `data:${mime};base64,${buffer.toString('base64')}`;
  }
  return images;
}

/**
 * 从指定模型目录加载并校验角色模型包（model.json + textures/* 图片）。
 * 永不抛出异常：任何校验/读取失败都返回 status:'invalid'、document:null、images:{} 并带 errors，
 * 由宠物窗回退到图集或程序化占位角色；同时输出日志便于排查。
 */
export async function loadCharacterModelFromDirectory(
  modelDir: string,
): Promise<CharacterModelPayload> {
  const resolvedDir = path.resolve(modelDir);
  const modelJsonPath = path.join(resolvedDir, 'model.json');
  const errors: string[] = [];
  const warnings: string[] = [];

  try {
    const info = await stat(resolvedDir);
    if (!info.isDirectory()) {
      errors.push(`模型路径不是目录：${resolvedDir}`);
      const payload = createInvalidPayload(modelJsonPath, errors, warnings);
      console.warn('[deskbuddy] 角色模型包加载失败：', errors.join('；'));
      return payload;
    }
  } catch {
    errors.push(`模型目录不存在：${resolvedDir}`);
    const payload = createInvalidPayload(modelJsonPath, errors, warnings);
    console.warn('[deskbuddy] 角色模型包加载失败：', errors.join('；'));
    return payload;
  }

  if (!existsSync(modelJsonPath)) {
    errors.push(`未找到模型包文件 model.json：${modelJsonPath}`);
    const payload = createInvalidPayload(modelJsonPath, errors, warnings);
    console.warn('[deskbuddy] 角色模型包加载失败：', errors.join('；'));
    return payload;
  }

  const document = await readModelDocument(resolvedDir, modelJsonPath, errors, warnings);
  if (!document || errors.length > 0) {
    const payload = createInvalidPayload(modelJsonPath, errors, warnings);
    console.warn('[deskbuddy] 角色模型包校验失败：', errors.join('；'));
    return payload;
  }

  const images = await readImageDataUrls(resolvedDir, document, errors);
  if (errors.length > 0) {
    const payload = createInvalidPayload(modelJsonPath, errors, warnings);
    console.warn('[deskbuddy] 角色模型包图片校验失败：', errors.join('；'));
    return payload;
  }

  if (warnings.length > 0) {
    console.warn('[deskbuddy] 角色模型包提示：', warnings.join('；'));
  }
  console.info(`[deskbuddy] 已加载角色模型包：${document.modelId}（${modelJsonPath}）`);
  return {
    loadedFrom: modelJsonPath,
    status: 'ready',
    document,
    images,
    errors: [],
    warnings,
  };
}

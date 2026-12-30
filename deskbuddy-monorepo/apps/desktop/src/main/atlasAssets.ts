import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { isPathInside, validateAtlasAgainstConfig, validateAtlasDocument } from '@deskbuddy/core';
import type { ValidationIssue } from '@deskbuddy/core';
import type {
  AtlasAssetsPayload,
  AtlasDocument,
  LineTemplate,
  PerformancePool,
} from '@deskbuddy/types';

/** 图集 JSON 大小上限（防御异常大文件） */
const MAX_ATLAS_JSON_BYTES = 5 * 1024 * 1024;
/** 图集位图大小上限 20MB（转 base64 后约 27MB，仍可安全通过 IPC） */
const MAX_ATLAS_IMAGE_BYTES = 20 * 1024 * 1024;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
};

export interface AtlasLoadOptions {
  userDataDir: string;
  pool?: PerformancePool;
  templates?: LineTemplate[];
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

function formatIssues(issues: readonly ValidationIssue[]): string[] {
  return issues.map(formatIssue);
}

function safeIsPackaged(): boolean {
  try {
    return app.isPackaged === true;
  } catch {
    return false;
  }
}

function safeAppPath(): string {
  try {
    return app.getAppPath();
  } catch {
    return '';
  }
}

function safeResourcesPath(): string {
  try {
    return typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
  } catch {
    return '';
  }
}

/**
 * 解析图集目录，优先级：
 * 1. 环境变量 DESKBUDDY_ATLAS_DIR（若设置且目录存在）
 * 2. 用户数据目录 userData/atlases（若存在且包含 atlas.json，作为可选覆盖）
 * 3. 打包态 resourcesPath/atlases
 * 4. 开发态 app.getAppPath()/src/renderer/phaser/assets/atlases，回退 process.cwd() 下同路径
 * 未找到时返回 null。
 */
export function resolveAtlasDir(userDataDir: string): string | null {
  const fromEnv = process.env.DESKBUDDY_ATLAS_DIR?.trim();
  if (fromEnv) {
    const envDir = path.resolve(fromEnv);
    if (existsSync(envDir)) return envDir;
  }

  if (userDataDir) {
    const userAtlasDir = path.join(userDataDir, 'atlases');
    if (existsSync(path.join(userAtlasDir, 'atlas.json'))) return userAtlasDir;
  }

  if (safeIsPackaged()) {
    const resourcesPath = safeResourcesPath();
    if (resourcesPath) {
      const packagedDir = path.join(resourcesPath, 'atlases');
      if (existsSync(packagedDir)) return packagedDir;
    }
    return null;
  }

  const devRelative = path.join('src', 'renderer', 'phaser', 'assets', 'atlases');
  const appPath = safeAppPath();
  const candidates: string[] = [];
  if (appPath) candidates.push(path.join(appPath, devRelative));
  candidates.push(path.join(process.cwd(), devRelative));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

interface AtlasDocumentReadResult {
  document: AtlasDocument;
  warnings: string[];
}

async function readAtlasDocument(atlasJsonPath: string): Promise<AtlasDocumentReadResult | null> {
  let rawText: string;
  try {
    const info = await stat(atlasJsonPath);
    if (!info.isFile()) {
      console.warn('[deskbuddy] 图集文档不是普通文件：', atlasJsonPath);
      return null;
    }
    if (info.size > MAX_ATLAS_JSON_BYTES) {
      console.warn(`[deskbuddy] 图集文档超过 ${MAX_ATLAS_JSON_BYTES} 字节上限：`, atlasJsonPath);
      return null;
    }
    rawText = await readFile(atlasJsonPath, 'utf8');
  } catch (error) {
    console.warn('[deskbuddy] 读取图集文档失败：', errorMessage(error));
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    console.warn('[deskbuddy] 图集文档不是合法 JSON：', errorMessage(error));
    return null;
  }

  const result = validateAtlasDocument(parsed);
  if (!result.ok || result.errors.length > 0 || !result.value) {
    const detail = formatIssues(result.errors).join('；') || '未知校验错误';
    console.warn('[deskbuddy] 图集文档校验失败：', detail);
    return null;
  }
  return { document: result.value, warnings: formatIssues(result.warnings) };
}

async function readAtlasImageDataUrl(
  atlasDir: string,
  document: AtlasDocument,
): Promise<string | null> {
  const imageName = document.meta.image;
  const imagePath = path.resolve(atlasDir, imageName);
  if (!isPathInside(atlasDir, imagePath)) {
    console.warn('[deskbuddy] 图集位图路径越界：', imageName);
    return null;
  }

  const ext = path.extname(imagePath).toLowerCase();
  const mime = IMAGE_MIME_BY_EXT[ext];
  if (!mime) {
    console.warn('[deskbuddy] 不支持的图集位图类型：', imageName);
    return null;
  }

  let imageBuffer: Buffer;
  try {
    const info = await stat(imagePath);
    if (!info.isFile()) {
      console.warn('[deskbuddy] 图集位图不是普通文件：', imagePath);
      return null;
    }
    if (info.size <= 0 || info.size > MAX_ATLAS_IMAGE_BYTES) {
      console.warn(`[deskbuddy] 图集位图大小非法（上限 ${MAX_ATLAS_IMAGE_BYTES} 字节）：`, imagePath);
      return null;
    }
    imageBuffer = await readFile(imagePath);
  } catch (error) {
    console.warn('[deskbuddy] 读取图集位图失败：', errorMessage(error));
    return null;
  }
  if (imageBuffer.length === 0 || imageBuffer.length > MAX_ATLAS_IMAGE_BYTES) {
    console.warn('[deskbuddy] 图集位图内容大小非法：', imagePath);
    return null;
  }

  return `data:${mime};base64,${imageBuffer.toString('base64')}`;
}

/**
 * 加载并校验编辑器导出的图集资源（atlas.json + meta.image 位图）。
 * 目录/文件缺失、JSON 解析失败、文档校验 error、与演出配置校验 error、位图读取失败
 * 均记录日志并返回 null，由渲染进程回退程序化占位角色；不会抛出异常。
 */
export async function loadAtlasAssets(options: AtlasLoadOptions): Promise<AtlasAssetsPayload | null> {
  try {
    const atlasDir = resolveAtlasDir(options.userDataDir);
    if (!atlasDir) {
      console.warn('[deskbuddy] 未找到图集资源目录，回退程序化占位角色');
      return null;
    }

    const atlasJsonPath = path.join(atlasDir, 'atlas.json');
    if (!existsSync(atlasJsonPath)) {
      console.warn('[deskbuddy] 未找到图集文档，回退程序化占位角色：', atlasJsonPath);
      return null;
    }

    const read = await readAtlasDocument(atlasJsonPath);
    if (!read) return null;
    const { document, warnings } = read;

    const configIssues = validateAtlasAgainstConfig(document, options.pool, options.templates);
    const configErrors = configIssues.filter((issue) => issue.severity === 'error');
    if (configErrors.length > 0) {
      console.warn('[deskbuddy] 图集与演出配置校验失败：', formatIssues(configErrors).join('；'));
      return null;
    }
    warnings.push(...formatIssues(configIssues.filter((issue) => issue.severity === 'warning')));

    const imageDataUrl = await readAtlasImageDataUrl(atlasDir, document);
    if (!imageDataUrl) return null;

    return {
      document,
      imageDataUrl,
      loadedFrom: atlasJsonPath,
      errors: [],
      warnings,
    };
  } catch (error) {
    console.warn('[deskbuddy] 加载图集资源异常，回退程序化占位角色：', errorMessage(error));
    return null;
  }
}

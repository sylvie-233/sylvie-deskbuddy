/**
 * 角色模型包导入/导出（纯逻辑）：
 * - 导出：从编辑器工程生成 model.json + 仅被 ArtMesh 引用的 textures/*；
 * - 导入：解析模型 ZIP 或目录文件列表（model.json + 图片），输出可继续编辑的 CharacterModelProject；
 * - 复用 @deskbuddy/core 的 validateCharacterModel 与模型上限常量，与桌面端加载器口径一致。
 * 不依赖 DOM / 文件系统；ZIP 编解码使用 fflate。
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { CharacterImageAsset, CharacterModelDocument } from '@deskbuddy/types';
import {
  CHARACTER_IMAGE_FILE_PATTERN,
  CHARACTER_MODEL_LIMITS,
  validateCharacterModel,
} from '@deskbuddy/core';
import { CHARACTER_MODEL_FORMAT_VERSION } from '../constants';
import {
  cloneCharacterModelDocument,
  estimateDataUrlBytes,
  findProjectImage,
  summarizeCharacterModel,
  validateCharacterModelProject,
} from './projectModel';
import type {
  CharacterModelProject,
  CharacterModelProjectStats,
  CharacterModelValidationIssue,
} from './projectModel';

export type ModelTextureKind = 'png' | 'jpg' | 'webp';

export interface ModelImageInfo {
  kind: ModelTextureKind;
  width: number;
  height: number;
}

/** 模型包内文件：path 为 POSIX 相对路径（model.json / textures/foo.png） */
export interface ModelPackageFile {
  path: string;
  data: Uint8Array;
}

export interface ModelPackageStats extends CharacterModelProjectStats {
  /** model.json 字节数 */
  modelJsonBytes: number;
  /** 打包进包内的纹理字节数 */
  textureBytes: number;
  /** 打包进包内的纹理数量 */
  textureFiles: number;
  /** 未被引用而跳过的图片数量 */
  skippedImages: number;
  /** 模型包总字节数（model.json + 纹理） */
  packageBytes: number;
}

export interface BuildModelPackageResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  files: ModelPackageFile[];
  /** 实际导出的模型文档（images 已裁掉未引用项，file 已按实际格式重命名） */
  document: CharacterModelDocument | null;
  modelJson: string;
  stats: ModelPackageStats;
  totalBytes: number;
}

export interface BuildModelPackageZipResult extends BuildModelPackageResult {
  zip?: Uint8Array;
}

export type ParseModelPackageResult =
  | {
      ok: true;
      model: CharacterModelProject;
      warnings: string[];
      /** 包内文件清单（含被忽略的多余文件） */
      files: string[];
      formatVersion: string;
    }
  | {
      ok: false;
      error: string;
      errors: string[];
    };

export interface ReadModelPackageZipEntriesResult {
  ok: boolean;
  files: ModelPackageFile[];
  error?: string;
}

// ─────────────────────────────────────────────────────────────
// Base64（纯 JS，避免依赖 Buffer / atob）
// ─────────────────────────────────────────────────────────────

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP: Int16Array = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
    table[BASE64_ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk = '';
  const length = bytes.length;
  for (let index = 0; index < length; index += 3) {
    const b0 = bytes[index] ?? 0;
    const b1 = index + 1 < length ? (bytes[index + 1] ?? 0) : -1;
    const b2 = index + 2 < length ? (bytes[index + 2] ?? 0) : -1;
    const triple = (b0 << 16) | ((b1 < 0 ? 0 : b1) << 8) | (b2 < 0 ? 0 : b2);
    chunk +=
      BASE64_ALPHABET.charAt((triple >>> 18) & 63) +
      BASE64_ALPHABET.charAt((triple >>> 12) & 63) +
      (b1 < 0 ? '=' : BASE64_ALPHABET.charAt((triple >>> 6) & 63)) +
      (b2 < 0 ? '=' : BASE64_ALPHABET.charAt(triple & 63));
    if (chunk.length >= 8192) {
      parts.push(chunk);
      chunk = '';
    }
  }
  if (chunk.length > 0) parts.push(chunk);
  return parts.join('');
}

export function decodeBase64(input: string): Uint8Array | null {
  const clean = input.replace(/\s+/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) return null;
  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;
  const dataLength = clean.length - padding;
  const out = new Uint8Array((clean.length / 4) * 3 - padding);
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < dataLength; index += 1) {
    const charCode = clean.charCodeAt(index);
    if (charCode >= 128) return null;
    const value = BASE64_LOOKUP[charCode] ?? -1;
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIndex++] = (buffer >> bits) & 0xff;
    }
  }
  for (let index = dataLength; index < clean.length; index += 1) {
    if (clean.charCodeAt(index) !== 61) return null;
  }
  return out;
}

export interface DecodedDataUrlImage {
  mime: string;
  bytes: Uint8Array;
}

/** 解析 data:image/(png|jpeg|webp);base64,... */
export function decodeImageDataUrl(dataUrl: string): DecodedDataUrlImage | null {
  const match = /^data:(image\/(?:png|jpe?g|webp));base64,([\s\S]+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const rawMime = (match[1] ?? '').toLowerCase();
  const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const bytes = decodeBase64(match[2] ?? '');
  if (!bytes) return null;
  return { mime, bytes };
}

// ─────────────────────────────────────────────────────────────
// 图片格式与尺寸探测（纯字节解析）
// ─────────────────────────────────────────────────────────────

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU24LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) >>> 0) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)
  ) >>> 0;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

export function detectImageKind(bytes: Uint8Array): ModelTextureKind | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }
  if (
    bytes.length >= 12 &&
    matchesAscii(bytes, 0, 'RIFF') &&
    matchesAscii(bytes, 8, 'WEBP')
  ) {
    return 'webp';
  }
  return null;
}

function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || !matchesAscii(bytes, 12, 'IHDR')) return null;
  const width = readU32BE(bytes, 16);
  const height = readU32BE(bytes, 20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function readJpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = bytes[offset + 1] ?? 0;
    while (marker === 0xff && offset + 2 < bytes.length) {
      offset += 1;
      marker = bytes[offset + 1] ?? 0;
    }
    offset += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 2 > bytes.length) break;
    const segmentLength = readU16BE(bytes, offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) break;
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof) {
      if (offset + 7 > bytes.length) break;
      const height = readU16BE(bytes, offset + 3);
      const width = readU16BE(bytes, offset + 5);
      if (width > 0 && height > 0) return { width, height };
      break;
    }
    offset += segmentLength;
  }
  return null;
}

function readWebpSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 16) return null;
  if (matchesAscii(bytes, 12, 'VP8 ')) {
    if (
      bytes.length < 30 ||
      bytes[23] !== 0x9d ||
      bytes[24] !== 0x01 ||
      bytes[25] !== 0x2a
    ) {
      return null;
    }
    const width = readU16LE(bytes, 26) & 0x3fff;
    const height = readU16LE(bytes, 28) & 0x3fff;
    if (width <= 0 || height <= 0) return null;
    return { width, height };
  }
  if (matchesAscii(bytes, 12, 'VP8L')) {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits = readU32LE(bytes, 21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return { width, height };
  }
  if (matchesAscii(bytes, 12, 'VP8X')) {
    if (bytes.length < 30) return null;
    const width = readU24LE(bytes, 24) + 1;
    const height = readU24LE(bytes, 27) + 1;
    return { width, height };
  }
  return null;
}

/** 仅解析魔数与像素尺寸；非受支持格式或头部损坏返回 null */
export function readImageInfo(bytes: Uint8Array): ModelImageInfo | null {
  const kind = detectImageKind(bytes);
  if (!kind) return null;
  if (kind === 'png') {
    const size = readPngSize(bytes);
    return size ? { kind, ...size } : null;
  }
  if (kind === 'jpg') {
    const size = readJpegSize(bytes);
    return size ? { kind, ...size } : null;
  }
  const size = readWebpSize(bytes);
  return size ? { kind, ...size } : null;
}

function mimeForTextureKind(kind: ModelTextureKind): string {
  if (kind === 'png') return 'image/png';
  if (kind === 'webp') return 'image/webp';
  return 'image/jpeg';
}

function extensionKind(ext: string): ModelTextureKind | null {
  const lower = ext.toLowerCase();
  if (lower === 'png') return 'png';
  if (lower === 'webp') return 'webp';
  if (lower === 'jpg' || lower === 'jpeg') return 'jpg';
  return null;
}

function issueText(issue: CharacterModelValidationIssue): string {
  return issue.path ? `${issue.path}：${issue.message}` : issue.message;
}

export interface ModelPackageEstimate {
  modelJsonBytes: number;
  textureBytes: number;
  textureFiles: number;
  skippedImages: number;
  totalBytes: number;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** 轻量估算导出包大小（不解码 base64，供导出面板实时显示） */
export function estimateModelPackage(project: CharacterModelProject): ModelPackageEstimate {
  const doc = project.document;
  const referenced = new Set((doc.artMeshes ?? []).map((mesh) => mesh.image));
  const referencedImages = (doc.images ?? []).filter((image) => referenced.has(image.name));
  const skippedImages = (doc.images ?? []).length - referencedImages.length;
  let textureBytes = 0;
  let textureFiles = 0;
  for (const image of referencedImages) {
    const embedded = findProjectImage(project, image.name);
    if (!embedded) continue;
    textureBytes += estimateDataUrlBytes(embedded.dataUrl);
    textureFiles += 1;
  }
  const modelJsonBytes = utf8ByteLength(JSON.stringify({ ...doc, images: referencedImages }, null, 2)) + 1;
  return {
    modelJsonBytes,
    textureBytes,
    textureFiles,
    skippedImages,
    totalBytes: modelJsonBytes + textureBytes,
  };
}

// ─────────────────────────────────────────────────────────────
// 导出：构建模型包
// ─────────────────────────────────────────────────────────────

/**
 * 构建模型包（不压缩）：只导出被 ArtMesh 引用的图片，
 * images[].file 按实际图片格式重命名为 textures/<name>.<ext>；
 * 校验 error 阻断，warning 随结果返回（由 UI 决定是否继续确认）。
 */
export function buildModelPackage(project: CharacterModelProject): BuildModelPackageResult {
  const originalStats = summarizeCharacterModel(project);
  const doc = project.document;
  const docImages = Array.isArray(doc.images) ? doc.images : [];
  const referenced = new Set((doc.artMeshes ?? []).map((mesh) => mesh.image));

  const referencedImages: CharacterImageAsset[] = [];
  const textures: ModelPackageFile[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  let skippedImages = 0;
  let textureBytes = 0;

  for (const image of docImages) {
    if (!referenced.has(image.name)) {
      skippedImages += 1;
      continue;
    }
    const embedded = findProjectImage(project, image.name);
    let file = `textures/${image.name}.png`;
    if (!embedded) {
      errors.push(`图片「${image.name}」缺少内嵌图片数据，无法导出`);
    } else {
      const decoded = decodeImageDataUrl(embedded.dataUrl);
      if (!decoded) {
        errors.push(`图片「${image.name}」的内嵌数据不是有效的 base64 PNG/JPEG/WebP`);
      } else {
        const kind = detectImageKind(decoded.bytes);
        if (!kind) {
          errors.push(`图片「${image.name}」的内容不是有效的 PNG / JPEG / WebP 图片`);
        } else {
          const ext = kind === 'jpg' ? 'jpg' : kind;
          file = `textures/${image.name}.${ext}`;
          textures.push({ path: file, data: decoded.bytes });
          textureBytes += decoded.bytes.length;
        }
      }
    }
    if (!CHARACTER_IMAGE_FILE_PATTERN.test(file)) {
      errors.push(`图片「${image.name}」的名称无法生成合法的 textures 文件路径：${file}`);
      continue;
    }
    referencedImages.push({ ...image, file });
  }

  if (skippedImages > 0) {
    warnings.push(`已跳过 ${skippedImages} 张未被任何 ArtMesh 引用的图片`);
  }

  const exportedDocument: CharacterModelDocument = {
    ...cloneCharacterModelDocument(doc),
    formatVersion: CHARACTER_MODEL_FORMAT_VERSION,
    images: referencedImages,
  };

  // 用导出后的文档 + 被引用图片重新做完整校验（跳过未引用图片的校验噪音）
  const exportableProject: CharacterModelProject = {
    document: exportedDocument,
    images: project.images.filter((image) => referenced.has(image.name)),
    meta: project.meta,
  };
  const projectIssues = validateCharacterModelProject(exportableProject);
  for (const issue of projectIssues) {
    if (issue.severity === 'error') errors.push(issueText(issue));
    else warnings.push(issueText(issue));
  }

  // 上限校验（与桌面加载器一致）
  if (textures.length > CHARACTER_MODEL_LIMITS.imageCount) {
    errors.push(`纹理数量 ${textures.length} 超过上限 ${CHARACTER_MODEL_LIMITS.imageCount}`);
  }
  for (const texture of textures) {
    if (texture.data.length > CHARACTER_MODEL_LIMITS.imageBytes) {
      errors.push(
        `纹理「${texture.path}」大小超过单图上限 ${CHARACTER_MODEL_LIMITS.imageBytes} 字节`,
      );
    }
  }
  if (textureBytes > CHARACTER_MODEL_LIMITS.totalImageBytes) {
    errors.push(`纹理总大小超过上限 ${CHARACTER_MODEL_LIMITS.totalImageBytes} 字节`);
  }

  const modelJson = `${JSON.stringify(exportedDocument, null, 2)}\n`;
  const modelJsonBytes = strToU8(modelJson).length;
  if (modelJsonBytes > CHARACTER_MODEL_LIMITS.modelJsonBytes) {
    errors.push(`model.json 大小 ${modelJsonBytes} 超过上限 ${CHARACTER_MODEL_LIMITS.modelJsonBytes} 字节`);
  }

  const uniqueErrors = Array.from(new Set(errors));
  const uniqueWarnings = Array.from(new Set(warnings));
  const ok = uniqueErrors.length === 0;
  const files: ModelPackageFile[] = ok
    ? [{ path: 'model.json', data: strToU8(modelJson) }, ...textures]
    : [];
  const totalBytes = modelJsonBytes + textureBytes;

  return {
    ok,
    errors: uniqueErrors,
    warnings: uniqueWarnings,
    files,
    document: ok ? exportedDocument : null,
    modelJson,
    stats: {
      ...originalStats,
      modelJsonBytes,
      textureBytes,
      textureFiles: textures.length,
      skippedImages,
      packageBytes: totalBytes,
    },
    totalBytes,
  };
}

/** 将模型包文件列表压缩为 ZIP（路径使用 POSIX 分隔符，FFlate 原生支持中文文件名） */
export function zipModelPackageFiles(files: readonly ModelPackageFile[]): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) entries[file.path] = file.data;
  return zipSync(entries, { level: 6 });
}

/** 校验并导出模型包 ZIP；存在 error 时 zip 为 undefined */
export function buildModelPackageZip(project: CharacterModelProject): BuildModelPackageZipResult {
  const result = buildModelPackage(project);
  if (!result.ok) return result;
  return { ...result, zip: zipModelPackageFiles(result.files) };
}

// ─────────────────────────────────────────────────────────────
// 导入：解析模型包（ZIP / 目录文件列表）
// ─────────────────────────────────────────────────────────────

/** 规范化包内路径为 POSIX 相对路径；拒绝绝对路径、盘符、.. 与空路径 */
export function normalizePackagePath(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const replaced = raw.replace(/\\/g, '/').trim();
  if (replaced.length === 0) return null;
  if (replaced.startsWith('/') || /^[A-Za-z]:/.test(replaced)) return null;
  const segments: string[] = [];
  for (const segment of replaced.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return null;
    for (let index = 0; index < segment.length; index += 1) {
      if (segment.charCodeAt(index) < 0x20) return null;
    }
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join('/') : null;
}

/** 从 ZIP 字节读取文件条目（过滤目录条目）；失败返回可读错误 */
export function readModelPackageZipEntries(zipBytes: Uint8Array): ReadModelPackageZipEntriesResult {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zipBytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, files: [], error: `无法读取 ZIP 模型包：${message}` };
  }
  const files: ModelPackageFile[] = [];
  const rawPaths = Object.keys(entries);
  if (rawPaths.length > 2000) {
    return { ok: false, files: [], error: 'ZIP 模型包文件数量过多' };
  }
  for (const rawPath of rawPaths) {
    if (rawPath.endsWith('/') || rawPath.endsWith('\\')) continue;
    const data = entries[rawPath];
    if (!data) continue;
    files.push({ path: rawPath, data });
  }
  if (files.length === 0) return { ok: false, files: [], error: 'ZIP 模型包为空' };
  return { ok: true, files };
}

function findModelJsonPath(paths: readonly string[]): { path: string; root: string } | null {
  const rootEntry = paths.find((path) => path === 'model.json');
  if (rootEntry) return { path: rootEntry, root: '' };
  const nested = paths.filter((path) => /^[^/]+\/model\.json$/.test(path));
  if (nested.length === 1 && nested[0]) {
    const prefix = nested[0].slice(0, nested[0].length - 'model.json'.length);
    return { path: nested[0], root: prefix };
  }
  if (nested.length > 1) return null;
  return null;
}

function failure(error: string, errors: string[] = [error]): ParseModelPackageResult {
  return { ok: false, error, errors };
}

/**
 * 从模型包文件列表解析工程：
 * - 支持 model.json 位于根目录或单个顶层文件夹（适配系统压缩/选择目录）；
 * - 校验 formatVersion 1.x、core 契约、图片路径安全与大小上限、格式与扩展名一致；
 * - 图片字节转 dataUrl 写入工程内嵌图片；不丢失文档字段（导出→导入→再导出应稳定）。
 */
export function parseModelPackageFiles(files: readonly ModelPackageFile[]): ParseModelPackageResult {
  const byPath = new Map<string, Uint8Array>();
  const normalizedPaths: string[] = [];
  for (const file of files) {
    const rawPath = file.path;
    if (rawPath.endsWith('/') || rawPath.endsWith('\\')) continue;
    const normalized = normalizePackagePath(rawPath);
    if (!normalized) {
      return failure(`模型包包含不安全的文件路径：${rawPath}`);
    }
    if (byPath.has(normalized)) {
      return failure(`模型包包含重复文件路径：${normalized}`);
    }
    byPath.set(normalized, file.data);
    normalizedPaths.push(normalized);
  }

  const located = findModelJsonPath(normalizedPaths);
  if (!located) {
    return failure('模型包缺少 model.json（需位于压缩包根目录或单个顶层文件夹内）');
  }
  const modelJsonBytes = byPath.get(located.path);
  if (!modelJsonBytes || modelJsonBytes.length === 0) {
    return failure('model.json 为空文件');
  }
  if (modelJsonBytes.length > CHARACTER_MODEL_LIMITS.modelJsonBytes) {
    return failure(`model.json 大小超过上限 ${CHARACTER_MODEL_LIMITS.modelJsonBytes} 字节`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(strFromU8(modelJsonBytes));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return failure(`model.json 不是合法的 JSON：${message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return failure('model.json 顶层必须是对象');
  }
  const formatVersion =
    typeof (raw as Record<string, unknown>).formatVersion === 'string'
      ? ((raw as Record<string, unknown>).formatVersion as string)
      : '';
  if (formatVersion.length > 0 && !formatVersion.startsWith('1.')) {
    return failure(`不支持的模型格式版本 formatVersion=${formatVersion}（当前仅支持 1.x）`);
  }

  const validation = validateCharacterModel(raw);
  if (!validation.ok || !validation.value) {
    const errors = validation.errors.map((issue) =>
      issue.path ? `${issue.path}：${issue.message}` : issue.message,
    );
    return failure(`model.json 校验失败（${errors.length} 项）：${errors.slice(0, 3).join('；')}`, errors);
  }

  const warnings = validation.warnings.map((issue) =>
    issue.path ? `${issue.path}：${issue.message}` : issue.message,
  );

  const document = validation.value;
  const docImages = Array.isArray(document.images) ? document.images : [];
  const images: CharacterModelProject['images'] = [];
  const errors: string[] = [];
  let totalImageBytes = 0;

  if (docImages.length > CHARACTER_MODEL_LIMITS.imageCount) {
    errors.push(`图片数量 ${docImages.length} 超过上限 ${CHARACTER_MODEL_LIMITS.imageCount}`);
  }

  for (const image of docImages) {
    const fullPath = `${located.root}${image.file}`;
    const bytes = byPath.get(fullPath);
    if (!bytes) {
      errors.push(`图片「${image.name}」引用的文件 ${image.file} 不存在于模型包中`);
      continue;
    }
    if (bytes.length === 0) {
      errors.push(`图片文件 ${image.file} 为空文件`);
      continue;
    }
    if (bytes.length > CHARACTER_MODEL_LIMITS.imageBytes) {
      errors.push(
        `图片文件 ${image.file} 大小 ${bytes.length} 超过单图上限 ${CHARACTER_MODEL_LIMITS.imageBytes} 字节`,
      );
      continue;
    }
    totalImageBytes += bytes.length;
    const ext = image.file.slice(image.file.lastIndexOf('.') + 1);
    const expectedKind = extensionKind(ext);
    const actualKind = detectImageKind(bytes);
    if (!actualKind) {
      errors.push(`图片文件 ${image.file} 不是有效的 PNG / JPEG / WebP 图片`);
      continue;
    }
    if (expectedKind !== actualKind) {
      errors.push(
        `图片文件 ${image.file} 的扩展名与内容格式不一致（实际为 ${actualKind.toUpperCase()}）`,
      );
      continue;
    }
    const info = readImageInfo(bytes);
    if (!info) {
      warnings.push(`图片「${image.name}」无法解析像素尺寸，按文档声明尺寸 ${image.width}x${image.height} 记录`);
    } else if (info.width !== image.width || info.height !== image.height) {
      warnings.push(
        `图片「${image.name}」声明尺寸 ${image.width}x${image.height} 与实际 ${info.width}x${info.height} 不一致，已按实际尺寸内嵌`,
      );
    }
    images.push({
      name: image.name,
      dataUrl: `data:${mimeForTextureKind(actualKind)};base64,${encodeBase64(bytes)}`,
      width: info ? info.width : image.width,
      height: info ? info.height : image.height,
    });
  }

  if (totalImageBytes > CHARACTER_MODEL_LIMITS.totalImageBytes) {
    errors.push(`图片总大小 ${totalImageBytes} 超过上限 ${CHARACTER_MODEL_LIMITS.totalImageBytes} 字节`);
  }

  if (errors.length > 0) {
    return failure(`模型包校验失败（${errors.length} 项）：${errors.slice(0, 3).join('；')}`, errors);
  }

  const importedDocument = cloneCharacterModelDocument(document);
  // 1.x 小版本迁移：导入后统一升级到当前写出版本（1.0 → 1.1 仅补版本号，遮罩字段缺省）
  if (/^1\./.test(importedDocument.formatVersion)) {
    importedDocument.formatVersion = CHARACTER_MODEL_FORMAT_VERSION;
  }
  const model: CharacterModelProject = {
    document: importedDocument,
    images,
    meta: { layers: {} },
  };

  const expectedPaths = new Set<string>([located.path]);
  for (const image of docImages) expectedPaths.add(`${located.root}${image.file}`);
  const extras = normalizedPaths.filter(
    (path) =>
      !expectedPaths.has(path) &&
      !path.startsWith('__MACOSX/') &&
      !path.endsWith('/.DS_Store') &&
      path !== '.DS_Store',
  );
  if (extras.length > 0) {
    warnings.push(`模型包包含未引用的文件，已忽略：${extras.slice(0, 5).join('、')}${extras.length > 5 ? ' 等' : ''}`);
  }

  const uniqueWarnings = Array.from(new Set(warnings));
  return {
    ok: true,
    model,
    warnings: uniqueWarnings,
    files: normalizedPaths,
    formatVersion: importedDocument.formatVersion,
  };
}

/** 从 ZIP 字节解析模型包（组合 readModelPackageZipEntries + parseModelPackageFiles） */
export function parseModelPackageZip(zipBytes: Uint8Array): ParseModelPackageResult {
  const entries = readModelPackageZipEntries(zipBytes);
  if (!entries.ok) return failure(entries.error ?? '无法读取 ZIP 模型包');
  return parseModelPackageFiles(entries.files);
}

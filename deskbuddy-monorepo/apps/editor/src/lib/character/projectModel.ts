/**
 * 角色模型工程数据（编辑器扩展）：CharacterModelDocument + 内嵌图片资源 + 编辑器元数据。
 * 纯逻辑，不依赖 DOM；序列化到 .dbproj.json 的 characterModel 字段。
 */
import type {
  CharacterArtMesh,
  CharacterCanvas,
  CharacterDeformer,
  CharacterExpression,
  CharacterImageAsset,
  CharacterLayerGroup,
  CharacterModelDocument,
  CharacterMotion,
  CharacterParameterDef,
  CharacterPhysicsEntry,
} from '@deskbuddy/types';
import {
  CHARACTER_CANVAS_DEFAULT,
  CHARACTER_ID_PATTERN,
  STANDARD_PARAMETERS,
  createStandardParameter,
  validateCharacterModel,
} from '@deskbuddy/core';
import { CHARACTER_MODEL_FORMAT_VERSION } from '../constants';
import { collectEditorPhysicsPanelIssues } from './physicsAnalysis';

/** 工程内嵌的图片（dataUrl 供 Canvas / WebGL 预览与 ZIP 导出使用） */
export interface CharacterProjectImage {
  /** 与文档 images[].name 对应 */
  name: string;
  dataUrl: string;
  /** 图片原始像素尺寸（导出与自动网格使用） */
  width: number;
  height: number;
}

/** 自动网格参数（编辑器元数据，不进入 model.json） */
export interface AutoMeshSettings {
  /** alpha 阈值：alpha 严格大于该值计入内容 */
  threshold?: number;
  /** 有效内容四周外扩像素 */
  margin?: number;
  /** 期望网格列数/行数（单元格数）；缺省按像素尺寸自动估算 */
  cols?: number;
  rows?: number;
}

/** 编辑器图层元数据（不进入 model.json；按图层图片 name 索引） */
export interface CharacterLayerMeta {
  hidden?: boolean;
  locked?: boolean;
  autoMesh?: AutoMeshSettings;
}

export interface CharacterModelProject {
  document: CharacterModelDocument;
  images: CharacterProjectImage[];
  /** 编辑器元数据：按图层图片 name 记录隐藏/锁定与自动网格参数 */
  meta: {
    layers: Record<string, CharacterLayerMeta>;
  };
}

export interface CharacterModelProjectStats {
  images: number;
  referencedImages: number;
  embeddedImages: number;
  parameters: number;
  deformers: number;
  artMeshes: number;
  vertices: number;
  triangles: number;
  keyforms: number;
  motions: number;
  tracks: number;
  expressions: number;
  physics: number;
  layerGroups: number;
  /** 预估绘制调用次数（非遮罩 ArtMesh 数） */
  drawCalls: number;
  /** 使用遮挡蒙版裁剪的 ArtMesh 数 */
  clippedMeshes: number;
  estimatedImageBytes: number;
}

export interface CharacterModelValidationIssue {
  severity: 'error' | 'warn';
  code: string;
  message: string;
  path: string;
}

export type ParseCharacterModelProjectResult =
  | { ok: true; value: CharacterModelProject }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function cloneCharacterCanvas(canvas: CharacterCanvas): CharacterCanvas {
  return { width: canvas.width, height: canvas.height, originX: canvas.originX, originY: canvas.originY };
}

export function createDefaultCanvas(): CharacterCanvas {
  return cloneCharacterCanvas(CHARACTER_CANVAS_DEFAULT);
}

export function createEmptyCharacterDocument(
  modelId = 'character',
  name = '未命名角色',
): CharacterModelDocument {
  return {
    formatVersion: CHARACTER_MODEL_FORMAT_VERSION,
    modelId,
    name,
    canvas: createDefaultCanvas(),
    images: [],
    parameters: [],
    deformers: [],
    artMeshes: [],
    expressions: [],
    motions: [],
    physics: [],
    defaults: {
      idleMotionId: null,
      autoBlink: true,
      blinkMinIntervalMs: 2200,
      blinkMaxIntervalMs: 5000,
      blinkDurationMs: 130,
    },
  };
}

export function createEmptyCharacterModelProject(): CharacterModelProject {
  return {
    document: createEmptyCharacterDocument(),
    images: [],
    meta: { layers: {} },
  };
}

/** 深拷贝模型工程（文档与图片 dataUrl 均为 JSON 兼容数据） */
export function cloneCharacterModelProject(project: CharacterModelProject): CharacterModelProject {
  const document = JSON.parse(JSON.stringify(project.document)) as CharacterModelDocument;
  const images = project.images.map((image) => ({ ...image }));
  const layers: Record<string, CharacterLayerMeta> = {};
  for (const [meshId, meta] of Object.entries(project.meta?.layers ?? {})) {
    layers[meshId] = { ...meta };
  }
  return { document, images, meta: { layers } };
}

export function cloneCharacterModelDocument(document: CharacterModelDocument): CharacterModelDocument {
  return JSON.parse(JSON.stringify(document)) as CharacterModelDocument;
}

/** 根据 dataUrl 的 MIME 推导图片扩展名 */
export function imageExtensionFromDataUrl(dataUrl: string): 'png' | 'jpg' | 'jpeg' | 'webp' {
  const match = /^data:image\/(png|jpe?g|webp);/i.exec(dataUrl);
  const mime = match?.[1]?.toLowerCase();
  if (mime === 'webp') return 'webp';
  if (mime === 'jpeg' || mime === 'jpg') return 'jpg';
  return 'png';
}

/** 生成 model.json 的 images[].file 路径 */
export function imageFileForDataUrl(name: string, dataUrl: string): string {
  return `textures/${name}.${imageExtensionFromDataUrl(dataUrl)}`;
}

/** 从文件名提取合法图片 name（ASCII 标识符）；非法时返回空串 */
export function sanitizeImageName(raw: string, fallback = 'layer'): string {
  const base = raw
    .replace(/\.[A-Za-z0-9]+$/, '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^[^A-Za-z]+/, '');
  const cleaned = base.slice(0, 24);
  return CHARACTER_ID_PATTERN.test(cleaned) ? cleaned : fallback;
}

/** 在已有图片/网格名称中生成唯一名称 */
export function uniqueImageName(rawName: string, used: ReadonlySet<string>): string {
  const base = sanitizeImageName(rawName, 'layer');
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(`${base}_${index}`)) index += 1;
  return `${base}_${index}`;
}

export function findProjectImage(
  project: CharacterModelProject,
  name: string,
): CharacterProjectImage | undefined {
  return project.images.find((image) => image.name === name);
}

export function getImageMap(project: CharacterModelProject): Map<string, CharacterProjectImage> {
  return new Map(project.images.map((image) => [image.name, image]));
}

function readImageList(raw: unknown): CharacterProjectImage[] {
  if (!Array.isArray(raw)) return [];
  const result: CharacterProjectImage[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const dataUrl = typeof item.dataUrl === 'string' ? item.dataUrl : '';
    if (name.length === 0 || !dataUrl.startsWith('data:image/')) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    const width = isFinitePositive(item.width) ? Math.round(item.width) : 1;
    const height = isFinitePositive(item.height) ? Math.round(item.height) : 1;
    result.push({ name, dataUrl, width, height });
  }
  return result;
}

function readLayerMeta(raw: unknown): Record<string, CharacterLayerMeta> {
  const layers: Record<string, CharacterLayerMeta> = {};
  if (!isRecord(raw)) return layers;
  for (const [meshId, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) continue;
    const meta: CharacterLayerMeta = {};
    if (entry.hidden === true) meta.hidden = true;
    if (entry.locked === true) meta.locked = true;
    if (isRecord(entry.autoMesh)) {
      const autoMesh: AutoMeshSettings = {};
      const threshold = entry.autoMesh.threshold;
      if (typeof threshold === 'number' && Number.isFinite(threshold)) {
        autoMesh.threshold = Math.min(254, Math.max(0, threshold));
      }
      const margin = entry.autoMesh.margin;
      if (typeof margin === 'number' && Number.isFinite(margin)) {
        autoMesh.margin = Math.min(256, Math.max(0, Math.round(margin)));
      }
      const cols = entry.autoMesh.cols;
      if (typeof cols === 'number' && Number.isInteger(cols) && cols > 0) autoMesh.cols = cols;
      const rows = entry.autoMesh.rows;
      if (typeof rows === 'number' && Number.isInteger(rows) && rows > 0) autoMesh.rows = rows;
      if (Object.keys(autoMesh).length > 0) meta.autoMesh = autoMesh;
    }
    if (Object.keys(meta).length > 0) layers[meshId] = meta;
  }
  return layers;
}

function readCanvas(raw: unknown): CharacterCanvas {
  if (!isRecord(raw)) return createDefaultCanvas();
  const width = isFinitePositive(raw.width) ? raw.width : CHARACTER_CANVAS_DEFAULT.width;
  const height = isFinitePositive(raw.height) ? raw.height : CHARACTER_CANVAS_DEFAULT.height;
  const originX = isFiniteNonNegative(raw.originX) ? raw.originX : CHARACTER_CANVAS_DEFAULT.originX;
  const originY = isFiniteNonNegative(raw.originY) ? raw.originY : CHARACTER_CANVAS_DEFAULT.originY;
  return { width, height, originX, originY };
}

function readDefaults(raw: unknown): CharacterModelDocument['defaults'] {
  const base = createEmptyCharacterDocument().defaults ?? {};
  if (!isRecord(raw)) return base;
  const result = { ...base };
  if (raw.idleMotionId === null || typeof raw.idleMotionId === 'string') {
    result.idleMotionId = raw.idleMotionId;
  }
  if (typeof raw.autoBlink === 'boolean') result.autoBlink = raw.autoBlink;
  if (isFiniteNonNegative(raw.blinkMinIntervalMs)) result.blinkMinIntervalMs = raw.blinkMinIntervalMs;
  if (isFiniteNonNegative(raw.blinkMaxIntervalMs)) result.blinkMaxIntervalMs = raw.blinkMaxIntervalMs;
  if (isFiniteNonNegative(raw.blinkDurationMs)) result.blinkDurationMs = raw.blinkDurationMs;
  return result;
}

/**
 * 宽容归一化模型工程（用于打开 .dbproj.json）：
 * 缺失/损坏字段补默认，但保留已存在的文档内容交给校验面板报告，避免静默丢数据。
 */
export function normalizeCharacterModelProject(raw: unknown): CharacterModelProject {
  if (!isRecord(raw)) return createEmptyCharacterModelProject();
  const documentRaw = isRecord(raw.document) ? raw.document : {};
  const modelId =
    typeof documentRaw.modelId === 'string' && CHARACTER_ID_PATTERN.test(documentRaw.modelId)
      ? documentRaw.modelId
      : 'character';
  const name =
    typeof documentRaw.name === 'string' && documentRaw.name.trim().length > 0
      ? documentRaw.name
      : '未命名角色';
  // 1.x 小版本向后兼容：编辑器内统一升级到当前写出版本（1.2：遮罩/图层组字段默认缺省）
  const formatVersion = CHARACTER_MODEL_FORMAT_VERSION;

  const document: CharacterModelDocument = {
    formatVersion,
    modelId,
    name,
    canvas: readCanvas(documentRaw.canvas),
    images: Array.isArray(documentRaw.images) ? (documentRaw.images as CharacterImageAsset[]) : [],
    parameters: Array.isArray(documentRaw.parameters)
      ? (documentRaw.parameters as CharacterParameterDef[])
      : [],
    deformers: Array.isArray(documentRaw.deformers) ? (documentRaw.deformers as CharacterDeformer[]) : [],
    artMeshes: Array.isArray(documentRaw.artMeshes) ? (documentRaw.artMeshes as CharacterArtMesh[]) : [],
    ...(Array.isArray(documentRaw.layerGroups)
      ? { layerGroups: documentRaw.layerGroups as CharacterLayerGroup[] }
      : {}),
    expressions: Array.isArray(documentRaw.expressions)
      ? (documentRaw.expressions as CharacterExpression[])
      : [],
    motions: Array.isArray(documentRaw.motions) ? (documentRaw.motions as CharacterMotion[]) : [],
    physics: Array.isArray(documentRaw.physics) ? (documentRaw.physics as CharacterPhysicsEntry[]) : [],
    defaults: readDefaults(documentRaw.defaults),
  };
  if (typeof documentRaw.version === 'string') document.version = documentRaw.version;
  if (typeof documentRaw.author === 'string') document.author = documentRaw.author;
  if (typeof documentRaw.notes === 'string') document.notes = documentRaw.notes;

  const metaRaw = isRecord(raw.meta) ? raw.meta : {};
  return {
    document,
    images: readImageList(raw.images),
    meta: { layers: readLayerMeta(metaRaw.layers) },
  };
}

/** 严格入口：原始对象必须含合法 document 对象，否则返回错误（用于导入模型包） */
export function parseCharacterModelProject(raw: unknown): ParseCharacterModelProjectResult {
  if (!isRecord(raw)) return { ok: false, error: 'characterModel 必须是对象' };
  if (!isRecord(raw.document)) return { ok: false, error: 'characterModel.document 必须是对象' };
  return { ok: true, value: normalizeCharacterModelProject(raw) };
}

export function formatImageBytesLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** 估算 dataUrl base64 解码后的字节数 */
export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const payload = dataUrl.slice(comma + 1);
  if (!dataUrl.slice(0, comma).includes(';base64')) return payload.length;
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

/** 统计模型主要规模指标（供导出面板与校验展示） */
export function summarizeCharacterModel(project: CharacterModelProject): CharacterModelProjectStats {
  const doc = project.document;
  let vertices = 0;
  let triangles = 0;
  let keyforms = 0;
  let tracks = 0;
  const referenced = new Set<string>();
  for (const mesh of doc.artMeshes) {
    referenced.add(mesh.image);
    vertices += Math.floor((mesh.vertices?.length ?? 0) / 2);
    triangles += Math.floor((mesh.indices?.length ?? 0) / 3);
    keyforms += mesh.keyforms?.length ?? 0;
  }
  for (const deformer of doc.deformers) keyforms += deformer.keyforms?.length ?? 0;
  for (const motion of doc.motions) tracks += motion.tracks?.length ?? 0;
  let estimatedImageBytes = 0;
  for (const image of project.images) estimatedImageBytes += estimateDataUrlBytes(image.dataUrl);
  let drawCalls = 0;
  let clippedMeshes = 0;
  for (const mesh of doc.artMeshes) {
    if (mesh.isMask === true) continue;
    drawCalls += 1;
    if (mesh.mask) clippedMeshes += 1;
  }
  return {
    images: doc.images?.length ?? 0,
    referencedImages: referenced.size,
    embeddedImages: project.images.length,
    parameters: doc.parameters.length,
    deformers: doc.deformers.length,
    artMeshes: doc.artMeshes.length,
    vertices,
    triangles,
    keyforms,
    motions: doc.motions.length,
    tracks,
    expressions: doc.expressions.length,
    physics: doc.physics.length,
    layerGroups: doc.layerGroups?.length ?? 0,
    drawCalls,
    clippedMeshes,
    estimatedImageBytes,
  };
}

/**
 * 编辑器级模型校验：
 * - 复用 core validateCharacterModel（字段、引用、上限、关键形完整度、默认一致性）；
 * - 补充编辑器内嵌图片与文档 images 的对应关系检查。
 */
export function validateCharacterModelProject(
  project: CharacterModelProject,
): CharacterModelValidationIssue[] {
  const issues: CharacterModelValidationIssue[] = [];
  const result = validateCharacterModel(project.document);
  for (const issue of result.errors) {
    issues.push({
      severity: 'error',
      code: 'MODEL_INVALID',
      message: issue.message,
      path: issue.path ? `characterModel.document.${issue.path}` : 'characterModel.document',
    });
  }
  for (const issue of result.warnings) {
    issues.push({
      severity: 'warn',
      code: 'MODEL_WARNING',
      message: issue.message,
      path: issue.path ? `characterModel.document.${issue.path}` : 'characterModel.document',
    });
  }

  const embedded = getImageMap(project);
  const docImages = project.document.images ?? [];
  const referenced = new Set((project.document.artMeshes ?? []).map((mesh) => mesh.image));

  docImages.forEach((image, index) => {
    const path = `characterModel.document.images[${index}]`;
    const embeddedImage = embedded.get(image.name);
    if (!embeddedImage) {
      issues.push({
        severity: 'error',
        code: 'IMAGE_DATA_MISSING',
        message: `图片「${image.name}」缺少内嵌图片数据，无法预览与导出`,
        path,
      });
    } else if (embeddedImage.width !== image.width || embeddedImage.height !== image.height) {
      issues.push({
        severity: 'warn',
        code: 'IMAGE_SIZE_MISMATCH',
        message: `图片「${image.name}」声明尺寸 ${image.width}x${image.height} 与实际 ${embeddedImage.width}x${embeddedImage.height} 不一致`,
        path,
      });
    }
    if (!referenced.has(image.name)) {
      issues.push({
        severity: 'warn',
        code: 'IMAGE_UNREFERENCED',
        message: `图片「${image.name}」未被任何 ArtMesh 引用，导出时会跳过`,
        path,
      });
    }
  });

  for (const name of referenced) {
    if (!docImages.some((image) => image.name === name)) {
      issues.push({
        severity: 'error',
        code: 'IMAGE_DECLARATION_MISSING',
        message: `ArtMesh 引用的图片「${name}」未在 images 中声明`,
        path: 'characterModel.document.images',
      });
    }
  }

  for (const image of project.images) {
    if (!docImages.some((item) => item.name === image.name)) {
      issues.push({
        severity: 'warn',
        code: 'IMAGE_ORPHAN',
        message: `工程内嵌图片「${image.name}」未在文档 images 中声明，导出时会跳过`,
        path: 'characterModel.images',
      });
    }
  }

  // 物理冲突补充：core 未覆盖的 Expression 驱动与稳定性警告（路径可定位到物理项）
  for (const issue of collectEditorPhysicsPanelIssues(project.document)) {
    issues.push({
      severity: issue.severity === 'error' ? 'error' : 'warn',
      code: issue.code,
      message: issue.message,
      path: `characterModel.document.${issue.path}`,
    });
  }

  return issues;
}

// ─────────────────────────────────────────────────────────────
// 标准参数与动作辅助
// ─────────────────────────────────────────────────────────────

/** 返回可一键添加的标准参数定义（按标准参数顺序） */
export function getStandardParameterDefs(): CharacterParameterDef[] {
  return STANDARD_PARAMETERS.map((spec) => createStandardParameter(spec.id)).filter(
    (def): def is CharacterParameterDef => def !== null,
  );
}

export function getMissingStandardParameterIds(document: CharacterModelDocument): string[] {
  const existing = new Set(document.parameters.map((param) => param.id));
  return STANDARD_PARAMETERS.filter((spec) => !existing.has(spec.id)).map((spec) => spec.id);
}

/** 模型 Motion 提供的动作名（去重） */
export function getModelActionNames(document: CharacterModelDocument | null | undefined): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const motion of document?.motions ?? []) {
    const action = typeof motion?.action === 'string' ? motion.action.trim() : '';
    if (action.length === 0 || seen.has(action)) continue;
    seen.add(action);
    result.push(action);
  }
  return result;
}

export function isModelAction(document: CharacterModelDocument | null | undefined, action: string): boolean {
  return getModelActionNames(document).includes(action);
}

import type { CharacterModelDocument, CharacterModelPayload } from '@deskbuddy/types';
import { createActionCatalog, findUnavailableCandidateActions } from '@deskbuddy/core';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 校验主进程返回的角色模型载荷是否可交给 Phaser 运行时：
 * 要求 status='ready'、model.json 关键结构存在，且 Document 引用的每张图片都有 data URL。
 * 校验失败返回 false，由调用方回退图集/程序化占位角色。
 */
export function isValidCharacterModelPayload(
  payload: CharacterModelPayload | null | undefined,
): payload is CharacterModelPayload & { document: CharacterModelDocument } {
  if (!payload || typeof payload !== 'object') return false;
  const raw = payload as unknown as Record<string, unknown>;
  if (raw.status !== 'ready') return false;
  const document = raw.document;
  if (!isRecord(document)) return false;
  if (typeof document.modelId !== 'string' || document.modelId.trim().length === 0) return false;

  const canvas = document.canvas;
  if (!isRecord(canvas)) return false;
  for (const key of ['width', 'height', 'originX', 'originY']) {
    if (!isFiniteNumber(canvas[key])) return false;
  }
  if ((canvas.width as number) <= 0 || (canvas.height as number) <= 0) return false;

  const images = raw.images;
  if (!isRecord(images)) return false;
  const documentImages = document.images;
  if (!Array.isArray(documentImages) || documentImages.length === 0) return false;
  for (const image of documentImages) {
    if (!isRecord(image)) return false;
    const name = image.name;
    if (typeof name !== 'string' || name.trim().length === 0) return false;
    const dataUrl = images[name];
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return false;
  }

  const artMeshes = document.artMeshes;
  if (!Array.isArray(artMeshes) || artMeshes.length === 0) return false;
  const imageNames = new Set(
    documentImages.map((image) => (image as { name: string }).name),
  );
  for (const mesh of artMeshes) {
    if (!isRecord(mesh)) return false;
    if (typeof mesh.id !== 'string' || typeof mesh.image !== 'string') return false;
    if (!imageNames.has(mesh.image)) return false;
  }

  if (!Array.isArray(document.parameters)) return false;
  if (!Array.isArray(document.motions)) return false;
  if (!Array.isArray(document.expressions)) return false;
  return true;
}

function fnv1aEat(hash: { value: number }, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    hash.value ^= text.charCodeAt(index);
    hash.value = Math.imul(hash.value, 0x01000193);
  }
}

/**
 * 计算角色模型载荷的内容签名（FNV-1a）：覆盖 model.json 序列化文本与全部图片 data URL，
 * 用于重载后判断内容是否变化，避免无谓重建 Phaser 实例。无效/空载荷返回 'none'。
 * 大字符串哈希只在载荷变化/重载时执行一次。
 */
export function characterModelSignature(
  payload: CharacterModelPayload | null | undefined,
): string {
  if (!isValidCharacterModelPayload(payload)) return 'none';
  const hash = { value: 0x811c9dc5 };
  fnv1aEat(hash, typeof payload.loadedFrom === 'string' ? payload.loadedFrom : '');
  fnv1aEat(hash, '|');
  try {
    fnv1aEat(hash, JSON.stringify(payload.document));
  } catch {
    fnv1aEat(hash, 'unserializable');
  }
  const imageNames = Object.keys(payload.images).sort();
  for (const name of imageNames) {
    const dataUrl = payload.images[name] ?? '';
    fnv1aEat(hash, '|');
    fnv1aEat(hash, name);
    fnv1aEat(hash, `:${dataUrl.length}:`);
    fnv1aEat(hash, dataUrl);
  }
  return `model:${(hash.value >>> 0).toString(16)}`;
}

/** 将模型校验诊断写入控制台（非阻塞），invalid 时输出 errors 便于排查 */
export function logCharacterModelDiagnostics(payload: CharacterModelPayload | null): void {
  if (!payload || typeof payload !== 'object') return;
  const warnings = Array.isArray(payload.warnings) ? payload.warnings : [];
  for (const warning of warnings) {
    console.warn('[PetWindow] 角色模型校验警告：', warning);
  }
  const errors = Array.isArray(payload.errors) ? payload.errors : [];
  if (payload.status === 'invalid') {
    console.warn('[PetWindow] 角色模型不可用，回退图集/程序化占位角色：', payload.loadedFrom);
    for (const error of errors) {
      console.warn('[PetWindow] 角色模型校验错误：', error);
    }
    return;
  }
  if (payload.status === 'ready') {
    const modelId =
      payload.document && typeof payload.document.modelId === 'string'
        ? payload.document.modelId
        : '';
    console.info(`[PetWindow] 角色模型已加载：${modelId || payload.loadedFrom}`);
  }
}


/**
 * 计算当前模型的演出可用动作集合：合法模型使用其 Motion 提供的 action 集合，
 * 无模型/模型无效时回退内置 26 动作（与 core ActionCatalog.playableActions 口径一致）。
 */
export function characterModelAvailableActions(
  payload: CharacterModelPayload | null | undefined,
): readonly string[] {
  const catalog = createActionCatalog(
    isValidCharacterModelPayload(payload) ? payload.document : null,
  );
  return catalog.playableActions;
}

/**
 * 找出候选池中当前模型未定义的动作并输出告警；无模型/模型无效时不做校验。
 * 返回不可用候选列表，便于测试与调用方继续处理。
 */
export function logCharacterModelActionWarnings(
  payload: CharacterModelPayload | null | undefined,
  candidates: ReadonlyArray<{ id: string; action: string }>,
): Array<{ candidateId: string; action: string }> {
  if (!isValidCharacterModelPayload(payload)) return [];
  const catalog = createActionCatalog(payload.document);
  if (!catalog.hasModel) return [];
  const unavailable = findUnavailableCandidateActions(candidates, catalog.playableActions);
  for (const item of unavailable) {
    console.warn(
      `[PetWindow] 当前角色模型未定义动作「${item.action}」（候选「${item.candidateId}」），演出时将被跳过`,
    );
  }
  return unavailable;
}

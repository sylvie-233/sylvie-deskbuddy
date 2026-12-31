/**
 * PetScene / 占位特效层的纯工具函数：不导入 Phaser，可在 Node/Vitest 中直接单测。
 * 覆盖动作名归一化、占位特效名归一化、AtlasDocument → Phaser JSON Hash 转换、
 * 图集图片地址解析以及指针屏幕坐标提取。
 */
import type { AtlasDocument, PetAction } from '@deskbuddy/types';
import { PET_ACTIONS, isActionName } from '@deskbuddy/core';
import { parseAssetKey } from './performanceRuntime';

/** 常见动作别名 → 标准 PetAction */
export const PET_ACTION_ALIASES: Record<string, PetAction> = {
  search_icon: 'search',
  searching: 'search',
  wait: 'wait_confirm',
  waiting: 'wait_confirm',
  confirm: 'wait_confirm',
  hello: 'wave',
  hi: 'wave',
  cheer: 'celebrate',
  cheers: 'celebrate',
  party: 'celebrate',
  blink_eyes: 'blink',
  dancing: 'dance',
  twerk: 'dance',
  jumping: 'jump',
  hop: 'jump',
  spinning: 'spin',
  rotate: 'spin',
  love: 'heart',
  hearts: 'heart',
  kawaii: 'heart',
  sleepy: 'sleep',
  doze: 'sleep',
  yawn: 'stretch',
  yawning: 'stretch',
  bending: 'bow',
  thanks: 'bow',
  singing: 'sing',
  song: 'sing',
  clapping: 'clap',
  applause: 'clap',
  ponder: 'think',
  pondering: 'think',
  blush: 'shy',
  bashful: 'shy',
  mad: 'angry',
  stomp: 'angry',
  stomping: 'angry',
  crying: 'cry',
  sob: 'cry',
  eating: 'eat',
  snack: 'eat',
  sneezing: 'sneeze',
  modeling: 'pose',
  flip: 'backflip',
  somersault: 'backflip',
};

const PET_ACTION_SET = new Set<string>(PET_ACTIONS);

/** 解析资源键/名称：'action:happy:wave' → 'wave'；非法键返回 null */
export function extractAssetName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = parseAssetKey(trimmed);
  if (parsed && parsed.name.length > 0) return parsed.name;
  if (trimmed.includes(':')) return null;
  return trimmed;
}

/**
 * 归一化动作名：支持 'action:happy:wave'、'search_icon'、'waiting' 等写法；
 * 未知名称回退为 'idle'。
 */
export function normalizePetActionName(raw: unknown): PetAction {
  const name = extractAssetName(raw);
  if (!name) return 'idle';
  const normalized = name.toLowerCase();
  if (PET_ACTION_SET.has(normalized)) return normalized as PetAction;
  return PET_ACTION_ALIASES[normalized] ?? 'idle';
}

/**
 * 归一化可播放动作名：内置动作/别名归一化为标准 PetAction，
 * 合法自定义动作名（如模型 Motion 的 look_around）原样保留，非法名称回退为 'idle'。
 */
export function normalizePlayableActionName(raw: unknown): string {
  const name = extractAssetName(raw);
  if (!name) return 'idle';
  const normalized = name.toLowerCase();
  if (PET_ACTION_SET.has(normalized)) return normalized;
  const alias = PET_ACTION_ALIASES[normalized];
  if (alias) return alias;
  return isActionName(name) ? name : 'idle';
}

export type PlaceholderEffectKind =
  | 'sparkle'
  | 'stars'
  | 'heart'
  | 'confetti'
  | 'question'
  | 'exclamation'
  | 'sweat'
  | 'music'
  | 'dots';

/**
 * 把资源键或别名字符串归一化为占位特效类型；未知名称回退为 sparkle。
 * 例如 'effect:happy:hearts'、'stars'、'exclaim' 都能被正确识别。
 */
export function normalizePlaceholderEffectName(raw: unknown): PlaceholderEffectKind {
  if (typeof raw !== 'string') return 'sparkle';
  const parsed = parseAssetKey(raw.trim());
  const name = (parsed && parsed.name ? parsed.name : raw).trim().toLowerCase();
  switch (name) {
    case 'sparkle':
    case 'sparkles':
    case 'shine':
      return 'sparkle';
    case 'star':
    case 'stars':
      return 'stars';
    case 'heart':
    case 'hearts':
    case 'love':
      return 'heart';
    case 'confetti':
    case 'party':
      return 'confetti';
    case 'question':
    case 'questions':
    case 'question_mark':
    case 'question-mark':
      return 'question';
    case 'exclamation':
    case 'exclaim':
    case 'alert':
    case 'exclamation_mark':
    case 'exclamation-mark':
      return 'exclamation';
    case 'sweat':
    case 'sweatdrop':
    case 'sweat_drop':
    case 'sweat-drop':
      return 'sweat';
    case 'music':
    case 'note':
    case 'notes':
      return 'music';
    case 'dots':
    case 'dot':
    case 'ellipsis':
      return 'dots';
    default:
      return 'sparkle';
  }
}

const IDLE_TOKEN_PATTERN = /(?:^|[:_\-\s])idle(?:$|[:_\-\s])/;

/**
 * 判断图集动画是否对应待机动作：
 * - animation.name 去空白后大小写不敏感地等于 'idle'；
 * - 或 tags.action 的 token 中含 'idle'（如 'idle'、'action:idle'、'idle_loop'）。
 * 不把未知名称归一化为 idle，避免把非待机动画误判为待机。
 */
export function isIdleAtlasAnimationName(name: unknown, actionTag?: unknown): boolean {
  if (typeof name === 'string' && name.trim().toLowerCase() === 'idle') return true;
  if (typeof actionTag !== 'string') return false;
  const tag = actionTag.trim().toLowerCase();
  if (tag.length === 0) return false;
  return IDLE_TOKEN_PATTERN.test(tag);
}

export const DEFAULT_ATLAS_KEY = 'deskbuddy-pet-atlas';

/** 归一化图集键 */
export function normalizeAtlasKey(key: unknown): string {
  if (typeof key === 'string' && key.trim().length > 0) return key.trim();
  return DEFAULT_ATLAS_KEY;
}

function isAbsoluteUrl(url: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(url);
}

/**
 * 解析图集图片地址：imageUrl 优先，缺省退回 document.meta.image；
 * 相对地址按 baseUrl 拼接，绝对 URL/data URL 原样返回。
 */
export function resolveAtlasImageUrl(atlas: {
  imageUrl?: string;
  baseUrl?: string;
  document?: Partial<Pick<AtlasDocument, 'meta'>> | null;
}): string {
  const metaImage = atlas.document?.meta?.image;
  const rawImage = (
    (typeof atlas.imageUrl === 'string' && atlas.imageUrl.trim().length > 0
      ? atlas.imageUrl
      : typeof metaImage === 'string'
        ? metaImage
        : '') ?? ''
  ).trim();
  if (!rawImage) return '';
  if (isAbsoluteUrl(rawImage)) return rawImage;
  const base = typeof atlas.baseUrl === 'string' ? atlas.baseUrl.trim() : '';
  if (!base) return rawImage;
  return `${base.replace(/\/+$/, '')}/${rawImage.replace(/^\/+/, '')}`;
}

/**
 * 将 DeskBuddy 的 AtlasDocument 转为 Phaser JSON Hash 图集格式：
 * frames 以帧名为键，动画在 PetScene.create() 中按 frame 名称逐帧注册。
 * 跳过缺少名称或尺寸非正的无效帧；anchor 映射为 Phaser 的 pivot。
 */
export function buildPhaserAtlasData(document: AtlasDocument): Record<string, unknown> {
  const frames: Record<string, unknown> = {};
  const docFrames = Array.isArray(document?.frames) ? document.frames : [];
  for (const frame of docFrames) {
    if (!frame || typeof frame.name !== 'string' || frame.name.length === 0) continue;
    if (!(frame.w > 0) || !(frame.h > 0)) continue;
    const entry: Record<string, unknown> = {
      frame: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      rotated: false,
      trimmed: false,
      sourceSize: { w: frame.w, h: frame.h },
      spriteSourceSize: { x: 0, y: 0, w: frame.w, h: frame.h },
    };
    if (frame.anchor) {
      entry.anchor = { x: frame.anchor.x, y: frame.anchor.y };
    }
    frames[frame.name] = entry;
  }
  return {
    frames,
    meta: {
      app: 'deskbuddy',
      version: document?.meta?.version || '1',
      image: document?.meta?.image || '',
      format: 'RGBA8888',
      size: { w: document?.meta?.width || 0, h: document?.meta?.height || 0 },
      scale: '1',
    },
  };
}

/**
 * 读取指针/鼠标/触摸事件的屏幕坐标：
 * MouseEvent → screenX/screenY；TouchEvent → 首个 touch 的 screenX/screenY；
 * 兜底 PointerEvent → clientX/clientY。无法识别时返回 null。
 */
export function eventScreenPosition(
  event: Event | null | undefined,
): { x: number; y: number } | null {
  if (!event) return null;
  const mouse = event as Partial<MouseEvent>;
  if (
    typeof mouse.screenX === 'number' &&
    typeof mouse.screenY === 'number' &&
    Number.isFinite(mouse.screenX) &&
    Number.isFinite(mouse.screenY)
  ) {
    return { x: mouse.screenX, y: mouse.screenY };
  }
  const touchEvent = event as Partial<TouchEvent>;
  const touch = touchEvent.touches?.[0] ?? touchEvent.changedTouches?.[0];
  if (touch) {
    return { x: touch.screenX, y: touch.screenY };
  }
  const pointerEvent = event as Partial<PointerEvent>;
  if (
    typeof pointerEvent.clientX === 'number' &&
    typeof pointerEvent.clientY === 'number' &&
    Number.isFinite(pointerEvent.clientX) &&
    Number.isFinite(pointerEvent.clientY)
  ) {
    return { x: pointerEvent.clientX, y: pointerEvent.clientY };
  }
  return null;
}

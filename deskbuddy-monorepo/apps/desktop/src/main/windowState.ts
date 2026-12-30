import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { screen } from 'electron';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_VISIBLE_PX = 48;
const DEFAULT_MARGIN = 24;
const SAVE_DEBOUNCE_MS = 180;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function toBounds(value: unknown, fallbackWidth: number, fallbackHeight: number): WindowBounds | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isFiniteNumber(record.x) || !isFiniteNumber(record.y)) return null;
  const width = isFiniteNumber(record.width) && record.width >= 1 ? record.width : fallbackWidth;
  const height = isFiniteNumber(record.height) && record.height >= 1 ? record.height : fallbackHeight;
  return {
    x: Math.round(record.x),
    y: Math.round(record.y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function intersectionSize(a: WindowBounds, b: WindowBounds): { width: number; height: number } {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return { width: Math.max(0, width), height: Math.max(0, height) };
}

/** 计算窗口在给定工作区内的合法位置（超出部分钳制回工作区） */
function clampBoundsToWorkArea(bounds: WindowBounds, area: WindowBounds): WindowBounds {
  const width = Math.max(1, Math.min(bounds.width, area.width));
  const height = Math.max(1, Math.min(bounds.height, area.height));
  const minX = area.x;
  const maxX = area.x + area.width - width;
  const minY = area.y;
  const maxY = area.y + area.height - height;
  return {
    x: Math.round(Math.min(Math.max(bounds.x, minX), Math.max(minX, maxX))),
    y: Math.round(Math.min(Math.max(bounds.y, minY), Math.max(minY, maxY))),
    width,
    height,
  };
}

/**
 * 宠物窗口位置持久化与屏幕工作区校验：
 * - 保存到 userData/window-state.json（{ pet: { x, y, width, height } }）；
 * - 缺失、非法或完全离屏时回退主屏右下角；
 * - 部分可见时钳制到可见工作区内。
 */
export class WindowStateStore {
  private readonly filePath: string;
  private pending: WindowBounds | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, 'window-state.json');
  }

  private readSavedBounds(defaultWidth: number, defaultHeight: number): WindowBounds | null {
    try {
      if (!existsSync(this.filePath)) return null;
      const raw: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (typeof raw !== 'object' || raw === null) return null;
      const record = raw as Record<string, unknown>;
      if ('pet' in record) return toBounds(record.pet, defaultWidth, defaultHeight);
      return toBounds(record, defaultWidth, defaultHeight);
    } catch {
      return null;
    }
  }

  private defaultPetBounds(width: number, height: number): WindowBounds {
    const area = screen.getPrimaryDisplay().workArea;
    const safeWidth = Math.min(Math.round(width), area.width);
    const safeHeight = Math.min(Math.round(height), area.height);
    return clampBoundsToWorkArea(
      {
        x: area.x + area.width - safeWidth - DEFAULT_MARGIN,
        y: area.y + area.height - safeHeight - DEFAULT_MARGIN,
        width: safeWidth,
        height: safeHeight,
      },
      { x: area.x, y: area.y, width: area.width, height: area.height },
    );
  }

  /** 解析宠物窗初始 bounds：校验已保存位置，否则主屏右下角 */
  resolvePetBounds(defaultWidth: number, defaultHeight: number): WindowBounds {
    const saved = this.readSavedBounds(defaultWidth, defaultHeight);
    if (!saved) return this.defaultPetBounds(defaultWidth, defaultHeight);

    const displays = screen.getAllDisplays();
    let bestArea: WindowBounds | null = null;
    let bestScore = 0;
    for (const display of displays) {
      const area = display.workArea;
      const overlap = intersectionSize(saved, { x: area.x, y: area.y, width: area.width, height: area.height });
      const requiredX = Math.min(MIN_VISIBLE_PX, saved.width);
      const requiredY = Math.min(MIN_VISIBLE_PX, saved.height);
      if (overlap.width >= requiredX && overlap.height >= requiredY) {
        const score = overlap.width * overlap.height;
        if (score > bestScore) {
          bestScore = score;
          bestArea = { x: area.x, y: area.y, width: area.width, height: area.height };
        }
      }
    }

    if (!bestArea) return this.defaultPetBounds(defaultWidth, defaultHeight);
    return clampBoundsToWorkArea(saved, bestArea);
  }

  /** 防抖保存（拖动/缩放期间高频调用） */
  scheduleSave(bounds: WindowBounds): void {
    this.pending = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, SAVE_DEBOUNCE_MS);
  }

  /** 立即写入（优先使用传入的当前 bounds，否则写入待保存值） */
  flush(bounds?: WindowBounds): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const next = bounds
      ? {
          x: Math.round(bounds.x),
          y: Math.round(bounds.y),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        }
      : this.pending;
    if (!next) return;
    this.pending = null;
    this.write(next);
  }

  private write(bounds: WindowBounds): void {
    // 同时保留顶层 x/y/width/height 与 pet 分组，便于外部脚本读取与后续扩展
    const payload = JSON.stringify({ ...bounds, pet: bounds }, null, 2);
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.tmp`;
      try {
        writeFileSync(tempPath, payload, 'utf8');
        renameSync(tempPath, this.filePath);
      } catch {
        writeFileSync(this.filePath, payload, 'utf8');
      }
    } catch (error) {
      console.warn(
        '[deskbuddy] 保存窗口位置失败：',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}

import {
  estimateSpeechDurationMs,
  mapSpeechProgressToRevealChars,
  mapSpokenToRevealChars,
} from '@deskbuddy/core';

/** 气泡逐字显示：估算进度刷新间隔（毫秒） */
export const REVEAL_TICK_MS = 50;
/** 依据真实边界校准的每字时长上下限（毫秒），避免异常采样导致进度飞走或停滞 */
const REVEAL_MS_PER_CHAR_MIN = 20;
const REVEAL_MS_PER_CHAR_MAX = 2000;

/**
 * 气泡逐字显示进度状态（纯数据）：
 * - 未收到真实边界时，按估算总时长推进；
 * - 收到真实边界后，记录最近边界位置并按相邻边界实测的每字时长插值。
 */
export interface BubbleRevealPacer {
  displayLength: number;
  speechLength: number;
  durationMs: number;
  /** 每显示 1 个字符的估算/实测时长（毫秒） */
  msPerChar: number;
  /** 最近一次收到真实语音边界的时间与对应进度；未收到时为 null / 0 */
  lastBoundaryAt: number | null;
  lastBoundaryChars: number;
}

export interface CreateBubbleRevealPacerInput {
  displayLength: number;
  speechContent: string;
  /** Web Speech 语速；DeepSeek TTS 不支持语速，由调用方传 1 */
  rate?: number;
}

/** 根据展示字数与朗读文本创建逐字显示进度状态；无有效内容时返回 null */
export function createBubbleRevealPacer(
  input: CreateBubbleRevealPacerInput,
): BubbleRevealPacer | null {
  const displayLength =
    typeof input.displayLength === 'number' && Number.isFinite(input.displayLength)
      ? Math.max(0, Math.floor(input.displayLength))
      : 0;
  const speechContent = typeof input.speechContent === 'string' ? input.speechContent : '';
  if (displayLength === 0 || speechContent.length === 0) return null;
  const durationMs = Math.max(1, estimateSpeechDurationMs(speechContent, { rate: input.rate }));
  return {
    displayLength,
    speechLength: speechContent.length,
    durationMs,
    msPerChar: Math.max(1, durationMs / displayLength),
    lastBoundaryAt: null,
    lastBoundaryChars: 0,
  };
}

/**
 * 计算当前目标显示字符数（未保留末尾字符）。
 * - 未收到真实边界：按估算时长与进度映射；
 * - 已收到真实边界：从最近真实进度按每字时长平滑插值，不早于真实边界位置。
 */
export function resolveBubbleRevealTarget(
  pacer: BubbleRevealPacer,
  now: number,
  startedAt: number,
): number {
  if (pacer.lastBoundaryAt !== null) {
    const elapsedSinceBoundary = Math.max(0, now - pacer.lastBoundaryAt);
    return pacer.lastBoundaryChars + Math.floor(elapsedSinceBoundary / pacer.msPerChar);
  }
  const elapsed = Math.max(0, now - startedAt);
  const progress = pacer.durationMs > 0 ? Math.min(1, elapsed / pacer.durationMs) : 1;
  return mapSpeechProgressToRevealChars(progress, pacer.displayLength);
}

/** 保留最后一个字符等 end/真实边界补全，避免估算偏快时提前显示完整台词 */
export function capBubbleRevealTarget(target: number, displayLength: number): number {
  const total =
    typeof displayLength === 'number' && Number.isFinite(displayLength)
      ? Math.max(0, Math.floor(displayLength))
      : 0;
  if (total <= 1) return total;
  const value = typeof target === 'number' && Number.isFinite(target) ? Math.floor(target) : 0;
  return Math.max(0, Math.min(total - 1, value));
}

/**
 * 记录一次真实语音边界：进度前进时按相邻实际进度的耗时校准每字时长，
 * 重复同一进度的边界不重置计时锚点（否则会低估每字耗时），
 * 返回按比例映射到展示文本后的已读字符数。
 */
export function recordBubbleRevealBoundary(
  pacer: BubbleRevealPacer,
  spokenChars: number,
  now: number,
): number {
  const mapped = mapSpokenToRevealChars(
    spokenChars,
    pacer.speechLength,
    pacer.displayLength,
  );
  const prevAt = pacer.lastBoundaryAt;
  const prevChars = pacer.lastBoundaryChars;
  if (prevAt === null) {
    pacer.lastBoundaryAt = now;
    pacer.lastBoundaryChars = mapped;
    return mapped;
  }
  if (mapped <= prevChars) return mapped;
  const observed = (now - prevAt) / (mapped - prevChars);
  if (Number.isFinite(observed) && observed > 0) {
    pacer.msPerChar = Math.min(
      REVEAL_MS_PER_CHAR_MAX,
      Math.max(REVEAL_MS_PER_CHAR_MIN, observed),
    );
  }
  pacer.lastBoundaryAt = now;
  pacer.lastBoundaryChars = mapped;
  return mapped;
}

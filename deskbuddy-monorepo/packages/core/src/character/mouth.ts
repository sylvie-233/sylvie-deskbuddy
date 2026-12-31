export interface SpeakingMouthFrame {
  openness: number;
  durationMs: number;
}

/**
 * 说话口型多档开合序列（与 Phaser 占位角色 SPEAKING_MOUTH_FRAMES 口径一致）：
 * 每帧不同开合度与停留时长，循环播放形成自然的说话节奏。
 */
export const SPEAKING_MOUTH_FRAMES: ReadonlyArray<SpeakingMouthFrame> = [
  { openness: 1, durationMs: 120 },
  { openness: 0.28, durationMs: 95 },
  { openness: 0.78, durationMs: 115 },
  { openness: 0.12, durationMs: 90 },
  { openness: 0.92, durationMs: 110 },
  { openness: 0.42, durationMs: 100 },
  { openness: 0.68, durationMs: 105 },
  { openness: 0.2, durationMs: 95 },
];

export const SPEAKING_MOUTH_CYCLE_MS = SPEAKING_MOUTH_FRAMES.reduce(
  (sum, frame) => sum + frame.durationMs,
  0,
);

/** 给定说话开始后的经过时间（毫秒），返回当前口型开合度 0..1（按帧序列循环） */
export function speakingMouthOpennessAt(
  elapsedMs: number,
  frames: ReadonlyArray<SpeakingMouthFrame> = SPEAKING_MOUTH_FRAMES,
): number {
  if (frames.length === 0) return 0;
  const cycleMs = frames.reduce((sum, frame) => sum + Math.max(0, frame.durationMs), 0);
  if (!(cycleMs > 0)) return 0;
  let t = elapsedMs > 0 ? elapsedMs % cycleMs : 0;
  for (const frame of frames) {
    const duration = Math.max(0, frame.durationMs);
    if (t < duration) return Math.min(1, Math.max(0, frame.openness));
    t -= duration;
  }
  return Math.min(1, Math.max(0, frames[frames.length - 1]?.openness ?? 0));
}

/**
 * 说话口型状态：setSpeaking(true) 重新从第一帧开始循环，
 * update(deltaMs) 在说话时返回开合度、静默时返回 null；不接触 Phaser 定时器。
 */
export class SpeakingMouthState {
  private speakingFlag = false;
  private elapsedMs = 0;

  get isSpeaking(): boolean {
    return this.speakingFlag;
  }

  setSpeaking(speaking: boolean): void {
    if (this.speakingFlag === speaking) return;
    this.speakingFlag = speaking;
    this.elapsedMs = 0;
  }

  update(deltaMs: number): number | null {
    if (!this.speakingFlag) return null;
    if (Number.isFinite(deltaMs) && deltaMs > 0) this.elapsedMs += deltaMs;
    return speakingMouthOpennessAt(this.elapsedMs);
  }

  /** 当前口型开合度；未说话返回 null */
  get openness(): number | null {
    return this.speakingFlag ? speakingMouthOpennessAt(this.elapsedMs) : null;
  }

  reset(): void {
    this.speakingFlag = false;
    this.elapsedMs = 0;
  }
}

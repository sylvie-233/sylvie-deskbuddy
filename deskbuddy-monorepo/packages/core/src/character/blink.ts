import type { CharacterModelDefaults } from '@deskbuddy/types';
import { clamp } from '../guards';

export const DEFAULT_BLINK_MIN_INTERVAL_MS = 2200;
export const DEFAULT_BLINK_MAX_INTERVAL_MS = 5000;
export const DEFAULT_BLINK_DURATION_MS = 130;

/**
 * 自动眨眼状态机（与 CharacterParameterState 运行时同源）：
 * 按 defaults 的 autoBlink / blinkMinIntervalMs / blinkMaxIntervalMs / blinkDurationMs
 * 排期并执行闭合-睁开曲线，update 返回本帧眼睛开合覆盖值 0..1（未处于眨眼返回 null）。
 * 不接触 Phaser / Electron / DOM，可被编辑器手动预览直接复用。
 */
export interface AutoBlinkOptions {
  /** 模型是否声明了 eyeOpenLeft / eyeOpenRight（缺省视为已声明） */
  hasEyeParameter?: boolean;
}

export class AutoBlinkState {
  private readonly enabled: boolean;
  private readonly hasEyeParameter: boolean;
  private readonly minIntervalMs: number;
  private readonly maxIntervalMs: number;
  private readonly durationMs: number;
  private readonly random: () => number;

  private active = false;
  private elapsedMs = 0;
  private countdownMs = 0;

  constructor(
    defaults?: CharacterModelDefaults | null,
    random: () => number = Math.random,
    options: AutoBlinkOptions = {},
  ) {
    const minInterval = defaults?.blinkMinIntervalMs ?? DEFAULT_BLINK_MIN_INTERVAL_MS;
    const maxInterval = defaults?.blinkMaxIntervalMs ?? DEFAULT_BLINK_MAX_INTERVAL_MS;
    this.minIntervalMs = Math.min(minInterval, maxInterval);
    this.maxIntervalMs = Math.max(minInterval, maxInterval);
    this.durationMs = defaults?.blinkDurationMs ?? DEFAULT_BLINK_DURATION_MS;
    this.enabled = defaults?.autoBlink !== false;
    this.hasEyeParameter = options.hasEyeParameter !== false;
    this.random = random;
    this.resetSchedule();
  }

  get blinkActive(): boolean {
    return this.active;
  }

  get autoBlinkEnabled(): boolean {
    return this.enabled;
  }

  reset(): void {
    this.active = false;
    this.elapsedMs = 0;
    this.resetSchedule();
  }

  /** 推进自动眨眼，返回本帧眼睛开合覆盖值（0..1）；未在眨眼返回 null */
  update(deltaMs: number): number | null {
    if (!this.enabled || !this.hasEyeParameter) return null;
    const duration = this.durationMs;
    if (!(duration > 0)) return null;
    const dt = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    if (this.active) {
      this.elapsedMs += dt;
      if (this.elapsedMs >= duration) {
        this.active = false;
        this.elapsedMs = 0;
        this.resetSchedule();
        return 1;
      }
      const t = clamp(this.elapsedMs / duration, 0, 1);
      const closeness = t < 0.5 ? t * 2 : (1 - t) * 2;
      return clamp(1 - closeness, 0, 1);
    }
    this.countdownMs -= dt;
    if (this.countdownMs <= 0) {
      this.active = true;
      this.elapsedMs = 0;
      return 1;
    }
    return null;
  }

  private resetSchedule(): void {
    this.countdownMs = this.randomBlinkInterval();
  }

  private randomBlinkInterval(): number {
    const raw = this.random();
    const normalized = clamp(Number.isFinite(raw) ? raw : 0, 0, 1);
    return this.minIntervalMs + (this.maxIntervalMs - this.minIntervalMs) * normalized;
  }
}

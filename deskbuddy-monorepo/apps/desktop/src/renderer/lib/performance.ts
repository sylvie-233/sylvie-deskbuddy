import type { PerformanceHistoryRecord } from '@deskbuddy/core';
import { PerformancePool } from '@deskbuddy/phaser';
import type { RuntimeConfigPatch, PerformanceRuntime } from '@deskbuddy/phaser';
import type {
  AtlasAssetsPayload,
  BondState,
  PerformanceCandidate,
  PerformanceConfigPayload,
  PerformanceScript,
} from '@deskbuddy/types';

function isCandidateList(value: unknown): value is PerformanceCandidate[] {
  return Array.isArray(value);
}

function readPoolCandidates(pool: unknown): PerformanceCandidate[] {
  if (isCandidateList(pool)) return pool;
  if (!pool || typeof pool !== 'object') return [];
  const record = pool as Record<string, unknown>;
  // 经 Electron structured clone 后，PerformancePool 实例退化为带 candidates 自身属性的普通对象
  if (isCandidateList(record.candidates)) return record.candidates;
  // 兼容仍保留原型的场景
  const getter = record.getCandidates;
  if (typeof getter === 'function') {
    try {
      const value = (getter as () => unknown).call(pool);
      if (isCandidateList(value)) return value;
    } catch {
      return [];
    }
  }
  return [];
}

/** 从 IPC 返回的候选池对象中安全提取候选列表 */
export function extractPoolCandidates(pool: unknown): PerformanceCandidate[] {
  return readPoolCandidates(pool);
}

export interface BuildPoolOptions {
  history?: PerformanceHistoryRecord[];
}

/**
 * 用 IPC 载荷重建可用的 PerformancePool 实例。
 * 主进程的 PerformancePool 经结构化克隆后不再拥有方法，必须通过候选数组重新构造。
 */
export function buildPoolFromPayload(
  payload: PerformanceConfigPayload | null | undefined,
  options: BuildPoolOptions = {},
): PerformancePool | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = extractPoolCandidates(payload.pool);
  const tuning = payload.tuning;
  const cooldownWindow =
    tuning && typeof tuning.candidateCooldownWindow === 'number'
      ? tuning.candidateCooldownWindow
      : undefined;
  const cooldownWeightFactor =
    tuning && typeof tuning.cooldownWeightFactor === 'number'
      ? tuning.cooldownWeightFactor
      : undefined;
  return new PerformancePool(candidates, {
    ...(cooldownWindow !== undefined ? { cooldownWindow } : {}),
    ...(cooldownWeightFactor !== undefined ? { cooldownWeightFactor } : {}),
    history: Array.isArray(options.history) ? options.history : [],
  });
}

/** 把演出配置载荷应用到运行时（重建 pool 并更新模板与调优） */
export function applyPerformancePayload(
  runtime: PerformanceRuntime,
  payload: PerformanceConfigPayload,
): void {
  if (!runtime || !payload || typeof payload !== 'object') return;
  const pool = buildPoolFromPayload(payload);
  const patch: RuntimeConfigPatch = {};
  if (pool) patch.pool = pool;
  if (Array.isArray(payload.templates)) patch.templates = payload.templates;
  if (payload.tuning && typeof payload.tuning === 'object') patch.tuning = payload.tuning;
  if (patch.pool || patch.templates || patch.tuning) {
    runtime.updateConfig(patch);
  }
}

/**
 * 计算脚本结束回到 idle 前的等待时长：
 * script.durationMs → beats 的 holdMs 之和（兼容单 beat 对象与数组）→ 1800ms。
 */
export function scriptHoldMs(script: PerformanceScript): number {
  const raw = script as unknown as Record<string, unknown>;
  const duration = raw.durationMs;
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
    return duration;
  }
  const beats = raw.beats;
  if (Array.isArray(beats)) {
    let total = 0;
    for (const beat of beats) {
      if (beat && typeof beat === 'object') {
        const hold = (beat as { holdMs?: unknown }).holdMs;
        if (typeof hold === 'number' && Number.isFinite(hold) && hold > 0) total += hold;
      }
    }
    if (total > 0) return total;
  } else if (beats && typeof beats === 'object') {
    const hold = (beats as { holdMs?: unknown }).holdMs;
    if (typeof hold === 'number' && Number.isFinite(hold) && hold > 0) return hold;
  }
  const beat = raw.beat;
  if (beat && typeof beat === 'object') {
    const hold = (beat as { holdMs?: unknown }).holdMs;
    if (typeof hold === 'number' && Number.isFinite(hold) && hold > 0) return hold;
  }
  return 1800;
}

/** 关系状态防回环键：score / level / romanceEnabled 三元组 */
export function bondStateKey(bond: BondState | null | undefined): string {
  if (!bond || typeof bond !== 'object') return '0|stranger|false';
  return `${bond.score ?? 0}|${bond.level ?? 'stranger'}|${bond.romanceEnabled === true}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 校验主进程返回的图集载荷是否可以交给 Phaser 加载：
 * 要求位图 data URL 非空、帧定义合法且动画引用的帧名均存在。
 * 校验失败返回 false，由调用方回退到程序化占位角色。
 */
export function isValidAtlasPayload(
  payload: AtlasAssetsPayload | null | undefined,
): payload is AtlasAssetsPayload {
  if (!payload || typeof payload !== 'object') return false;
  const raw = payload as unknown as Record<string, unknown>;
  if (typeof raw.imageDataUrl !== 'string' || raw.imageDataUrl.trim().length === 0) {
    return false;
  }
  const document = raw.document;
  if (!isRecord(document) || !isRecord(document.meta)) return false;

  const frames = document.frames;
  if (!Array.isArray(frames) || frames.length === 0) return false;
  const frameNames = new Set<string>();
  for (const frame of frames) {
    if (!isRecord(frame)) return false;
    if (typeof frame.name !== 'string' || frame.name.trim().length === 0) return false;
    if (!isFiniteNumber(frame.x) || !isFiniteNumber(frame.y)) return false;
    if (!isFiniteNumber(frame.w) || frame.w <= 0) return false;
    if (!isFiniteNumber(frame.h) || frame.h <= 0) return false;
    frameNames.add(frame.name);
  }

  const animations = document.animations;
  if (!Array.isArray(animations) || animations.length === 0) return false;
  for (const animation of animations) {
    if (!isRecord(animation)) return false;
    if (typeof animation.name !== 'string' || animation.name.trim().length === 0) return false;
    if (!isRecord(animation.tags)) return false;
    const animationFrames = animation.frames;
    if (!Array.isArray(animationFrames) || animationFrames.length === 0) return false;
    for (const frameName of animationFrames) {
      if (typeof frameName !== 'string' || !frameNames.has(frameName)) return false;
    }
  }
  return true;
}

/**
 * 计算图集载荷的内容签名（FNV-1a）：用于重载后判断图集是否发生变化，
 * 避免内容未变时无谓销毁并重建 Phaser 实例。无效/空载荷返回 'placeholder'。
 */
export function atlasPayloadSignature(payload: AtlasAssetsPayload | null | undefined): string {
  if (!isValidAtlasPayload(payload)) return 'placeholder';
  let hash = 0x811c9dc5;
  const eat = (text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
  };
  eat(typeof payload.loadedFrom === 'string' ? payload.loadedFrom : '');
  eat('|');
  eat(payload.imageDataUrl);
  eat('|');
  try {
    eat(JSON.stringify(payload.document));
  } catch {
    eat('unserializable');
  }
  return `atlas:${(hash >>> 0).toString(16)}`;
}

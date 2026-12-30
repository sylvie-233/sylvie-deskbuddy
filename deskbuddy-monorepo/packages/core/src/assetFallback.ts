import type { MoodLabel, PerformanceCandidate } from '@deskbuddy/types';
import { ASSET_FALLBACK_CHAIN } from './constants';

export type AssetKind = 'action' | 'emotion' | 'effect' | 'texture';

export interface AssetFallbackOptions {
  /** 自定义回退链，默认 ASSET_FALLBACK_CHAIN */
  chain?: string[];
}

const PLACEHOLDER_PATTERN = /\{(kind|name|mood)\}/g;

function expandPattern(pattern: string, kind: AssetKind, name: string, mood: string): string {
  return pattern.replace(PLACEHOLDER_PATTERN, (_match, token: string) => {
    if (token === 'kind') return kind;
    if (token === 'name') return name;
    return mood;
  });
}

/**
 * 素材缺失回退解析器。
 * 回退链默认：{kind}:{mood}:{name} → {kind}:neutral:{name} → {kind}:idle。
 * 资源是否存在完全由注入的 has(key) 判断，不触碰文件系统与引擎。
 */
export class AssetFallback {
  private readonly has: (key: string) => boolean;
  private readonly chain: string[];

  constructor(has: (key: string) => boolean, opts: AssetFallbackOptions = {}) {
    this.has = has;
    const providedChain = Array.isArray(opts.chain)
      ? opts.chain.map((item) => (typeof item === 'string' ? item.trim() : '')).filter((item) => item.length > 0)
      : null;
    this.chain = providedChain && providedChain.length > 0 ? providedChain : [...ASSET_FALLBACK_CHAIN];
  }

  get fallbackChain(): readonly string[] {
    return [...this.chain];
  }

  /** 按回退链解析第一个存在的资源键；全部缺失返回 null */
  resolve(kind: AssetKind, name: string, mood?: MoodLabel): string | null {
    if (typeof name !== 'string') return null;
    const moodKey = typeof mood === 'string' && mood.length > 0 ? mood : 'neutral';
    const seen = new Set<string>();
    for (const pattern of this.chain) {
      const key = expandPattern(pattern, kind, name, moodKey);
      if (seen.has(key)) continue;
      seen.add(key);
      if (this.has(key)) return key;
    }
    return null;
  }

  resolveAction(action: string, mood?: MoodLabel): string | null {
    return this.resolve('action', action, mood);
  }

  resolveEmotion(emotion: string, mood?: MoodLabel): string | null {
    return this.resolve('emotion', emotion, mood);
  }

  resolveEffect(effect: string, mood?: MoodLabel): string | null {
    return this.resolve('effect', effect, mood);
  }

  /** 解析特效列表：过滤掉无法解析的特效并去重 */
  resolveEffects(effects: string[], mood?: MoodLabel): string[] {
    if (!Array.isArray(effects)) return [];
    const result: string[] = [];
    const seen = new Set<string>();
    for (const effect of effects) {
      if (typeof effect !== 'string' || effect.length === 0) continue;
      const key = this.resolve('effect', effect, mood);
      if (key && !seen.has(key)) {
        seen.add(key);
        result.push(key);
      }
    }
    return result;
  }

  /** 候选可用性：动作与表情都必须能解析到资源；特效逐项过滤，不影响候选可用性 */
  isCandidateAvailable(candidate: PerformanceCandidate, mood?: MoodLabel): boolean {
    if (!candidate) return false;
    const actionKey = this.resolveAction(candidate.action, mood);
    if (actionKey === null) return false;
    const emotionKey = this.resolveEmotion(candidate.emotion, mood);
    return emotionKey !== null;
  }

  /** 以资源键集合构造回退解析器 */
  static forKeys(keys: Iterable<string>, opts: AssetFallbackOptions = {}): AssetFallback {
    const keySet = new Set<string>(keys);
    return new AssetFallback((key) => keySet.has(key), opts);
  }
}

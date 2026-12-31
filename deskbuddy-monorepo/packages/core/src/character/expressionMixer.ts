import type {
  CharacterExpression,
  CharacterParameterDef,
  PetEmotion,
} from '@deskbuddy/types';
import { clamp } from '../guards';

export const DEFAULT_EXPRESSION_FADE_IN_MS = 150;
export const DEFAULT_EXPRESSION_FADE_OUT_MS = 200;

/** 按情绪映射表情：取 emotion 匹配且顺序第一的表情；没有匹配返回 null */
export function findExpressionForEmotion(
  expressions: readonly CharacterExpression[],
  emotion: PetEmotion,
): CharacterExpression | null {
  return expressions.find((expression) => expression.emotion === emotion) ?? null;
}

/**
 * 把表情按权重混合进参数层（原地修改 layer）：
 * - override：value = lerp(下层, 目标值, weight)
 * - add：value = 下层 + 目标值 * weight
 * 未声明在模型中的参数跳过；结果按参数范围夹取。
 */
export function applyExpressionParameters(
  layer: Record<string, number>,
  expression: CharacterExpression,
  weight: number,
  parameterDefs: ReadonlyMap<string, CharacterParameterDef>,
): void {
  const w = clamp(Number.isFinite(weight) ? weight : 0, 0, 1);
  if (w <= 0) return;
  const mode = expression.mode ?? 'override';
  for (const [parameterId, targetRaw] of Object.entries(expression.parameters)) {
    const def = parameterDefs.get(parameterId);
    if (!def || !Number.isFinite(targetRaw)) continue;
    const target = clamp(targetRaw, def.min, def.max);
    const lower = layer[parameterId] ?? def.default;
    const next = mode === 'add' ? lower + target * w : lower + (target - lower) * w;
    layer[parameterId] = clamp(next, def.min, def.max);
  }
}

export interface ActiveExpression {
  expression: CharacterExpression;
  weight: number;
}

/**
 * 表情层控制器：管理单一激活表情的淡入/淡出，不涉及参数混合细节。
 * - setTarget(expr) 启动/保持淡入（切到另一表情时从 0 淡入，旧表情立即移除）；
 * - setTarget(null) 从当前权重淡出，淡出结束自动清空；
 * - 淡出过程中再次 setTarget 同一表情会从当前权重恢复淡入。
 */
export class ExpressionMixer {
  private active: { expression: CharacterExpression; weight: number; direction: 1 | -1 } | null = null;
  private target: CharacterExpression | null = null;

  get targetId(): string | null {
    return this.target?.id ?? null;
  }

  get activeExpression(): ActiveExpression | null {
    if (!this.active) return null;
    return { expression: this.active.expression, weight: this.active.weight };
  }

  setTarget(expression: CharacterExpression | null): void {
    const sameTarget = (this.target?.id ?? null) === (expression?.id ?? null);
    if (sameTarget) return;
    this.target = expression;
    if (expression) {
      if (this.active && this.active.expression.id === expression.id) {
        this.active.direction = 1;
      } else {
        this.active = { expression, weight: 0, direction: 1 };
      }
      return;
    }
    if (this.active) this.active.direction = -1;
  }

  update(deltaMs: number): void {
    if (!this.active) return;
    const delta = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    if (this.active.direction > 0) {
      const fadeInMs = Math.max(0, this.active.expression.fadeInMs ?? DEFAULT_EXPRESSION_FADE_IN_MS);
      this.active.weight = fadeInMs > 0 ? clamp(this.active.weight + delta / fadeInMs, 0, 1) : 1;
    } else {
      const fadeOutMs = Math.max(0, this.active.expression.fadeOutMs ?? DEFAULT_EXPRESSION_FADE_OUT_MS);
      this.active.weight = fadeOutMs > 0 ? clamp(this.active.weight - delta / fadeOutMs, 0, 1) : 0;
      if (this.active.weight <= 0) {
        this.active = null;
        this.target = null;
      }
    }
  }

  reset(): void {
    this.active = null;
    this.target = null;
  }
}

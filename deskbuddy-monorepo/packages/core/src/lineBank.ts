import type {
  AffinityLevel,
  LineTemplate,
  MoodLabel,
  PerformanceEvent,
} from '@deskbuddy/types';
import { AFFINITY_ORDER } from './constants';

export interface LineSelection {
  template: LineTemplate;
  text: string;
  usedFallback: boolean;
}

export interface LineBankOptions {
  random?: () => number;
  /** 每个事件维度内记忆的最近使用模板数量（用于防连续重复），默认 1 */
  maxHistory?: number;
}

export interface LineSelectOptions {
  eventType: PerformanceEvent;
  mood: MoodLabel;
  level: AffinityLevel;
  vars?: Record<string, string>;
  templateId?: string;
  random?: () => number;
}

const PLACEHOLDER_PATTERN = /\{([a-zA-Z0-9_]+)\}/g;

/**
 * 渲染台词模板：
 * - 已知变量替换为其值（值为 undefined 时替换为空串）；
 * - 未知占位符一并替换为空串，避免把 "{xxx}" 直接展示给用户。
 */
export function renderLineTemplate(text: string, vars?: Record<string, string>): string {
  if (typeof text !== 'string') return '';
  return text.replace(PLACEHOLDER_PATTERN, (_match, key: string) => {
    if (vars && Object.prototype.hasOwnProperty.call(vars, key)) {
      const value = vars[key];
      return typeof value === 'string' ? value : '';
    }
    return '';
  });
}

function levelOrder(level: AffinityLevel): number {
  const index = AFFINITY_ORDER.indexOf(level);
  return index >= 0 ? index : 0;
}

function cloneTemplate(template: LineTemplate): LineTemplate {
  const copy: LineTemplate = { ...template };
  if (Array.isArray(template.tags)) copy.tags = [...template.tags];
  return copy;
}

/**
 * 台词模板池：
 * 1. 先按关系阶段过滤（minLevel 不超过当前 level）；
 * 2. 若显式指定 templateId 且该模板存在、阶段达标、事件匹配，则直接使用；
 * 3. 否则按「事件+心情 → 事件+neutral → 事件任意心情」三级回退，
 *    每级内优先选择当前阶段可用的最高 minLevel 档位，并在同档位内随机且避免连续重复。
 */
export class LineBank {
  private templates: LineTemplate[];
  private readonly randomFn: () => number;
  private readonly maxHistory: number;
  private readonly recentByEvent = new Map<PerformanceEvent, string[]>();

  constructor(templates: LineTemplate[], opts: LineBankOptions = {}) {
    this.templates = Array.isArray(templates) ? templates.map((template) => cloneTemplate(template)) : [];
    this.randomFn = opts.random ?? (() => Math.random());
    const maxHistory = typeof opts.maxHistory === 'number' && Number.isFinite(opts.maxHistory) ? Math.floor(opts.maxHistory) : 1;
    this.maxHistory = Math.max(1, maxHistory);
  }

  get size(): number {
    return this.templates.length;
  }

  getTemplates(): readonly LineTemplate[] {
    return this.templates.map(cloneTemplate);
  }

  setTemplates(templates: LineTemplate[]): void {
    this.templates = Array.isArray(templates) ? templates.map((template) => cloneTemplate(template)) : [];
  }

  resetHistory(): void {
    this.recentByEvent.clear();
  }

  select(opts: LineSelectOptions): LineSelection | null {
    const levelIndex = levelOrder(opts.level);
    const eligible = this.templates.filter((template) => {
      const minIndex = AFFINITY_ORDER.indexOf(template.minLevel);
      return minIndex >= 0 && minIndex <= levelIndex;
    });

    const randomFn = opts.random ?? this.randomFn;
    const vars = opts.vars;

    // 显式指定模板：必须存在、事件匹配且当前阶段可用
    if (typeof opts.templateId === 'string' && opts.templateId.length > 0) {
      const explicit = eligible.find(
        (template) => template.id === opts.templateId && template.eventType === opts.eventType,
      );
      if (explicit) {
        this.remember(opts.eventType, explicit.id);
        return {
          template: cloneTemplate(explicit),
          text: renderLineTemplate(explicit.text, vars),
          usedFallback: false,
        };
      }
    }

    interface Stage {
      match: (template: LineTemplate) => boolean;
      usedFallback: boolean;
    }

    const stages: Stage[] = [
      {
        match: (template) => template.eventType === opts.eventType && template.mood === opts.mood,
        usedFallback: false,
      },
    ];
    if (opts.mood !== 'neutral') {
      stages.push({
        match: (template) => template.eventType === opts.eventType && template.mood === 'neutral',
        usedFallback: true,
      });
    }
    stages.push({
      match: (template) => template.eventType === opts.eventType,
      usedFallback: true,
    });

    for (const stage of stages) {
      const pool = eligible.filter(stage.match);
      if (pool.length === 0) continue;

      // 当前阶段可用的最高 minLevel 档位
      let highest = -1;
      for (const template of pool) {
        const index = AFFINITY_ORDER.indexOf(template.minLevel);
        if (index > highest) highest = index;
      }
      const tier = pool.filter((template) => AFFINITY_ORDER.indexOf(template.minLevel) === highest);

      const recent = this.recentByEvent.get(opts.eventType) ?? [];
      const fresh = tier.filter((template) => !recent.includes(template.id));
      const candidates = fresh.length > 0 ? fresh : tier;
      const index = this.randomIndex(candidates.length, randomFn);
      const chosen = candidates[index] ?? candidates[0];
      if (!chosen) continue;

      this.remember(opts.eventType, chosen.id);
      return {
        template: cloneTemplate(chosen),
        text: renderLineTemplate(chosen.text, vars),
        usedFallback: stage.usedFallback,
      };
    }

    return null;
  }

  private remember(eventType: PerformanceEvent, templateId: string): void {
    const current = this.recentByEvent.get(eventType) ?? [];
    const next = [...current.filter((id) => id !== templateId), templateId];
    while (next.length > this.maxHistory) next.shift();
    this.recentByEvent.set(eventType, next);
  }

  private randomIndex(length: number, randomFn: () => number): number {
    if (length <= 1) return 0;
    let value: number;
    try {
      value = randomFn();
    } catch {
      value = 0;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) value = 0;
    const safe = Math.min(1 - 1e-9, Math.max(0, value));
    return Math.min(length - 1, Math.floor(safe * length));
  }
}

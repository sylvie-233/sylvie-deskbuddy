import type {
  MemoryCategory,
  MemoryEntry,
  MemoryRecallOptions,
  MemoryRecallResult,
} from '@deskbuddy/types';
import {
  DEFAULT_RECALL_CHARS,
  DEFAULT_RECALL_LIMIT,
  MEMORY_KEYWORD_SCORE_CAP,
  PERSONALITY_BASELINE_SCORE,
} from './constants';

/** CJK 字符范围：扩展 A、基本区、兼容表意文字 */
const CJK_CHAR_TEST = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const CJK_RUN_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;

const TAG_EXACT_SCORE = 4;
const TAG_INCLUDES_SCORE = 3;
const CONTENT_INCLUDES_SCORE = 2;
const EMPTY_QUERY_SCORE = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isMemoryCategory(value: unknown): value is MemoryCategory {
  return value === 'personality' || value === 'preference' || value === 'fact';
}

function normalizeCount(value: unknown, fallback: number): number {
  if (!isFiniteNumber(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/**
 * 抽取召回关键词：
 * - 按空白切分并转小写，忽略空 token；
 * - 含 CJK 字符的 token 额外拆出其 CJK 连续段的所有 2-gram，
 *   使「帮我用简洁的回答总结」之类的整句也能命中短记忆；
 * - 结果按首次出现顺序去重。
 */
export function extractRecallTokens(query: string): string[] {
  if (typeof query !== 'string') return [];

  const seen = new Set<string>();
  const tokens: string[] = [];

  const push = (token: string): void => {
    if (token.length === 0 || seen.has(token)) return;
    seen.add(token);
    tokens.push(token);
  };

  for (const raw of query.toLowerCase().split(/\s+/)) {
    if (raw.length === 0) continue;
    push(raw);

    if (!CJK_CHAR_TEST.test(raw)) continue;
    const runs = raw.match(CJK_RUN_PATTERN) ?? [];
    for (const run of runs) {
      for (let i = 0; i + 2 <= run.length; i += 1) {
        push(run.slice(i, i + 2));
      }
    }
  }

  return tokens;
}

/** 将任意值规整为可参与召回的独立副本；结构不完整时返回 null */
function normalizeRecallEntry(value: unknown): MemoryEntry | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.content !== 'string') return null;
  if (!isMemoryCategory(value.category)) return null;

  const tags = Array.isArray(value.tags)
    ? value.tags.filter((tag): tag is string => typeof tag === 'string')
    : [];
  const createdAt = isFiniteNumber(value.createdAt) ? value.createdAt : 0;
  const updatedAt = isFiniteNumber(value.updatedAt) ? value.updatedAt : createdAt;
  const category = value.category;

  const entry: MemoryEntry = {
    id: value.id,
    category,
    content: value.content,
    tags: [...tags],
    createdAt,
    updatedAt,
    writable: typeof value.writable === 'boolean' ? value.writable : category !== 'personality',
  };

  if (typeof value.sourceSessionId === 'string') {
    entry.sourceSessionId = value.sourceSessionId;
  }

  return entry;
}

/**
 * 单条记忆关键词打分：
 * - 标签完全匹配 +4；标签包含 token +3；正文包含 token +2；
 * - 同一 token 在多个标签命中时取最高档，不重复累加；
 * - 按去重后的 token 累加，总分封顶 12。
 */
function scoreEntry(entry: MemoryEntry, tokens: readonly string[]): number {
  const contentLower = entry.content.toLowerCase();
  const tagLowers = entry.tags.map((tag) => tag.trim().toLowerCase());
  let total = 0;

  for (const token of tokens) {
    let bestTagScore = 0;
    for (const tag of tagLowers) {
      if (tag === token) {
        bestTagScore = TAG_EXACT_SCORE;
        break;
      }
      if (tag.includes(token)) {
        bestTagScore = Math.max(bestTagScore, TAG_INCLUDES_SCORE);
      }
    }

    let tokenScore = bestTagScore;
    if (contentLower.includes(token)) {
      tokenScore += CONTENT_INCLUDES_SCORE;
    }

    total += tokenScore;
    if (total >= MEMORY_KEYWORD_SCORE_CAP) {
      return MEMORY_KEYWORD_SCORE_CAP;
    }
  }

  return total;
}

/**
 * 纯规则记忆召回：
 * - 先按分类过滤（默认全部），空查询时所有条目同分 1；
 * - 非空查询时按标签/关键词打分；无得分条目剔除，
 *   但 personality 条目始终以「关键词分 + 0.5」参与召回；
 * - 按 score desc → updatedAt desc → createdAt desc 排序；
 * - 受 limit 与 maxChars 约束，超出时截断并标记 truncated；
 *   maxChars 不足的条目会跳过并继续尝试后续更短条目。
 */
export function recallMemoryEntries(
  entries: readonly MemoryEntry[],
  query: string,
  options?: MemoryRecallOptions,
): MemoryRecallResult {
  const limit = normalizeCount(options?.limit, DEFAULT_RECALL_LIMIT);
  const maxChars = normalizeCount(options?.maxChars, DEFAULT_RECALL_CHARS);
  const categoryFilter = Array.isArray(options?.categories)
    ? new Set<MemoryCategory>(options.categories)
    : null;

  const tokens = extractRecallTokens(query);
  const hasQuery = tokens.length > 0;

  const source: readonly unknown[] = Array.isArray(entries) ? entries : [];
  const scored: Array<{ entry: MemoryEntry; score: number }> = [];

  for (const raw of source) {
    const entry = normalizeRecallEntry(raw);
    if (!entry) continue;
    if (categoryFilter && !categoryFilter.has(entry.category)) continue;

    let score: number;
    if (!hasQuery) {
      score = EMPTY_QUERY_SCORE;
    } else {
      const keywordScore = scoreEntry(entry, tokens);
      if (entry.category === 'personality') {
        // 人格条目即使未命中关键词也保留基础分，确保人格设定始终可注入
        score = keywordScore + PERSONALITY_BASELINE_SCORE;
      } else if (keywordScore > 0) {
        score = keywordScore;
      } else {
        continue;
      }
    }

    scored.push({ entry, score });
  }

  // Array.prototype.sort 在 ES2019+ 为稳定排序：完全同分时保持原输入顺序
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.entry.updatedAt !== a.entry.updatedAt) return b.entry.updatedAt - a.entry.updatedAt;
    return b.entry.createdAt - a.entry.createdAt;
  });

  const selected: MemoryEntry[] = [];
  let totalChars = 0;
  let truncated = false;

  for (const item of scored) {
    if (selected.length >= limit) {
      truncated = true;
      break;
    }

    const contentLength = item.entry.content.length;
    if (totalChars + contentLength > maxChars) {
      truncated = true;
      continue;
    }

    selected.push(item.entry);
    totalChars += contentLength;
  }

  return { entries: selected, truncated, totalChars };
}

import { createId } from '@deskbuddy/core';
import type { LocalStorage } from '@deskbuddy/storage';
import type {
  MemoryCategory,
  MemoryEntry,
  MemoryPort,
  MemoryRecallOptions,
  MemoryRecallResult,
  MemorySaveInput,
  PersonalitySettings,
} from '@deskbuddy/types';
import {
  DEFAULT_MAX_ENTRIES,
  DEFAULT_RECALL_CHARS,
  DEFAULT_RECALL_LIMIT,
  MEMORY_CONTENT_MAX_CHARS,
  MEMORY_ID_PATTERN,
  MEMORY_ID_PREFIX,
  MEMORY_LIMIT_REACHED_MESSAGE,
  PERSONALITY_ENTRY_ID,
  PERSONALITY_READONLY_MESSAGE,
} from './constants';
import { personalityMemoryEntry } from './personality';
import { recallMemoryEntries } from './recall';
import { normalizeTags } from './tags';

export interface LocalMemoryServiceOptions {
  /** 注入时钟（毫秒），默认 Date.now */
  now?: () => number;
  /** 记忆条目总量上限，默认 LIMITS.memoryMaxEntries（200），最小 1 */
  maxEntries?: number;
  /** 未显式传入 limit 时的召回条数上限，默认 5 */
  defaultRecallLimit?: number;
  /** 未显式传入 maxChars 时的召回字符预算，默认 800 */
  defaultRecallChars?: number;
}

interface ParsedSaveInput {
  providedId: string | undefined;
  category: MemoryCategory;
  content: string;
  tags: string[];
  sourceSessionId: string | undefined;
  allowPersonalityWrite: boolean;
}

function systemNow(): number {
  return Date.now();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMemoryCategory(value: unknown): value is MemoryCategory {
  return value === 'personality' || value === 'preference' || value === 'fact';
}

function normalizeIntOption(value: unknown, fallback: number, min: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

function cloneEntry(entry: MemoryEntry): MemoryEntry {
  const copy: MemoryEntry = {
    id: entry.id,
    category: entry.category,
    content: entry.content,
    tags: [...entry.tags],
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    writable: entry.writable,
  };
  if (entry.sourceSessionId !== undefined) {
    copy.sourceSessionId = entry.sourceSessionId;
  }
  return copy;
}

/** 对从磁盘加载的条目做防御性规整：只读标志与分类保持一致、标签规范化 */
function normalizeStoredEntry(entry: MemoryEntry): MemoryEntry {
  const copy = cloneEntry(entry);
  copy.tags = normalizeTags(copy.tags);
  copy.writable = copy.category !== 'personality';
  return copy;
}

/** 去重键：去首尾空白、折叠连续空白、转小写 */
function normalizeContentKey(content: string): string {
  return content.trim().replace(/\s+/g, ' ').toLowerCase();
}

function parseSaveInput(input: MemorySaveInput): ParsedSaveInput {
  if (!isRecord(input)) {
    throw new Error('记忆参数无效');
  }
  const source = input as unknown as Record<string, unknown>;

  if (!isMemoryCategory(source.category)) {
    throw new Error('非法记忆分类');
  }
  const category = source.category;

  if (typeof source.content !== 'string') {
    throw new Error('记忆内容必须为字符串');
  }
  const content = source.content.trim();
  if (content.length === 0) {
    throw new Error('记忆内容不能为空');
  }
  if (content.length > MEMORY_CONTENT_MAX_CHARS) {
    throw new Error(`记忆内容不能超过 ${MEMORY_CONTENT_MAX_CHARS} 个字符`);
  }

  const allowPersonalityWrite = source.allowPersonalityWrite === true;
  if (category === 'personality' && !allowPersonalityWrite) {
    throw new Error(PERSONALITY_READONLY_MESSAGE);
  }

  const rawId = typeof source.id === 'string' ? source.id : undefined;
  const providedId = rawId !== undefined && rawId.length > 0 ? rawId : undefined;

  const rawTags = source.tags;
  const tags = Array.isArray(rawTags) ? normalizeTags(rawTags as string[]) : [];

  const rawSession = typeof source.sourceSessionId === 'string' ? source.sourceSessionId.trim() : '';
  const sourceSessionId = rawSession.length > 0 ? rawSession : undefined;

  return {
    providedId,
    category,
    content,
    tags,
    sourceSessionId,
    allowPersonalityWrite,
  };
}

/** 定位唯一的人格条目：优先固定 ID，其次任意 personality 分类条目 */
function findPersonalityIndex(entries: readonly MemoryEntry[]): number {
  const profileIndex = entries.findIndex((entry) => entry.id === PERSONALITY_ENTRY_ID);
  if (profileIndex >= 0) return profileIndex;
  return entries.findIndex((entry) => entry.category === 'personality');
}

/**
 * 容量控制：在写入新条目前腾出位置。
 * 按 updatedAt 升序（并列时 createdAt 升序）淘汰最旧的非人格条目；
 * 人格条目永不被淘汰，无条目可淘汰时抛出上限错误。
 */
function evictIfNeeded(entries: MemoryEntry[], maxEntries: number): void {
  while (entries.length >= maxEntries) {
    let victimIndex = -1;

    for (let i = 0; i < entries.length; i += 1) {
      const candidate = entries[i];
      if (!candidate || candidate.category === 'personality') continue;

      if (victimIndex < 0) {
        victimIndex = i;
        continue;
      }

      const currentVictim = entries[victimIndex];
      if (!currentVictim) {
        victimIndex = i;
        continue;
      }

      if (
        candidate.updatedAt < currentVictim.updatedAt ||
        (candidate.updatedAt === currentVictim.updatedAt &&
          candidate.createdAt < currentVictim.createdAt)
      ) {
        victimIndex = i;
      }
    }

    if (victimIndex < 0) {
      throw new Error(MEMORY_LIMIT_REACHED_MESSAGE);
    }
    entries.splice(victimIndex, 1);
  }
}

function generateMemoryId(entries: readonly MemoryEntry[]): string {
  const used = new Set(entries.map((entry) => entry.id));
  let suffix = 1;
  let candidate = createId(MEMORY_ID_PREFIX);
  while (used.has(candidate)) {
    candidate = `${createId(MEMORY_ID_PREFIX)}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * 本地长期记忆服务。
 * - 懒加载 memory/entries.json 到内存缓存，所有读写经 Promise 链串行化，避免并发读改写竞态；
 * - personality 条目只读且全局唯一（id=personality-profile），仅 syncPersonality / 设置页路径可写入；
 * - preference / fact 支持去重合并、容量淘汰、遗忘与清空；召回为确定性规则打分。
 */
export class LocalMemoryService implements MemoryPort {
  private readonly storage: LocalStorage;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly defaultRecallLimit: number;
  private readonly defaultRecallChars: number;

  private entries: MemoryEntry[] | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(storage: LocalStorage, options: LocalMemoryServiceOptions = {}) {
    if (!storage || typeof storage !== 'object') {
      throw new Error('本地存储不可用');
    }
    this.storage = storage;

    const opts: Record<string, unknown> = isRecord(options) ? options : {};
    const injectedNow = opts.now;
    this.now = typeof injectedNow === 'function' ? () => (injectedNow as () => number)() : systemNow;
    this.maxEntries = normalizeIntOption(opts.maxEntries, DEFAULT_MAX_ENTRIES, 1);
    this.defaultRecallLimit = normalizeIntOption(opts.defaultRecallLimit, DEFAULT_RECALL_LIMIT, 0);
    this.defaultRecallChars = normalizeIntOption(opts.defaultRecallChars, DEFAULT_RECALL_CHARS, 0);
  }

  /** 将任务追加到串行队列；前序任务失败不影响后续任务执行 */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => task());
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private timestamp(): number {
    try {
      const value = this.now();
      return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;
    } catch (_error) {
      return 0;
    }
  }

  private async loadIfNeeded(): Promise<MemoryEntry[]> {
    if (this.entries !== null) return this.entries;
    const raw: unknown = await this.storage.readMemoryEntries();
    const stored = Array.isArray(raw) ? (raw as MemoryEntry[]) : [];
    const loaded = stored.map(normalizeStoredEntry);
    this.entries = loaded;
    return loaded;
  }

  /** 仅在所有写入成功后才提交到内存缓存，避免落盘失败导致缓存与磁盘不一致 */
  private async persistEntries(entries: MemoryEntry[]): Promise<void> {
    await this.storage.writeMemoryEntries(entries.map(cloneEntry));
    this.entries = entries;
  }

  /** 确保缓存已从本地存储加载（幂等，串行执行） */
  async ensureLoaded(): Promise<void> {
    await this.enqueue(async () => {
      await this.loadIfNeeded();
    });
  }

  /** 清空内存缓存并重新从本地存储加载 */
  async reload(): Promise<void> {
    await this.enqueue(async () => {
      this.entries = null;
      await this.loadIfNeeded();
    });
  }

  async remember(input: MemorySaveInput): Promise<MemoryEntry> {
    const parsed = parseSaveInput(input);
    return this.enqueue(() => this.applyRemember(parsed));
  }

  private async applyRemember(parsed: ParsedSaveInput): Promise<MemoryEntry> {
    const current = await this.loadIfNeeded();
    const entries = current.map(cloneEntry);
    const ts = this.timestamp();

    // 1) 显式 ID 命中已有条目：原地更新，分类与创建时间保持不变
    if (parsed.providedId !== undefined) {
      const index = entries.findIndex((entry) => entry.id === parsed.providedId);
      if (index >= 0) {
        const existing = entries[index];
        if (!existing) {
          throw new Error('记忆条目不存在');
        }
        if (existing.category === 'personality' && !parsed.allowPersonalityWrite) {
          throw new Error(PERSONALITY_READONLY_MESSAGE);
        }
        const updated: MemoryEntry = {
          ...existing,
          content: parsed.content,
          tags: parsed.tags,
          updatedAt: ts,
          writable: existing.category !== 'personality',
        };
        if (parsed.sourceSessionId !== undefined) {
          updated.sourceSessionId = parsed.sourceSessionId;
        }
        entries[index] = updated;
        await this.persistEntries(entries);
        return cloneEntry(updated);
      }
    }

    // 2) 人格条目：全局唯一，始终落到 personality-profile
    if (parsed.category === 'personality') {
      const existingIndex = findPersonalityIndex(entries);
      const existing = existingIndex >= 0 ? entries[existingIndex] : undefined;

      if (existing !== undefined) {
        const updated: MemoryEntry = {
          ...existing,
          id: PERSONALITY_ENTRY_ID,
          category: 'personality',
          content: parsed.content,
          tags: parsed.tags,
          updatedAt: ts,
          writable: false,
        };
        if (parsed.sourceSessionId !== undefined) {
          updated.sourceSessionId = parsed.sourceSessionId;
        }
        entries[existingIndex] = updated;
        await this.persistEntries(entries);
        return cloneEntry(updated);
      }

      const created: MemoryEntry = {
        id: PERSONALITY_ENTRY_ID,
        category: 'personality',
        content: parsed.content,
        tags: parsed.tags,
        ...(parsed.sourceSessionId !== undefined
          ? { sourceSessionId: parsed.sourceSessionId }
          : {}),
        createdAt: ts,
        updatedAt: ts,
        writable: false,
      };
      entries.push(created);
      await this.persistEntries(entries);
      return cloneEntry(created);
    }

    // 3) preference / fact：同分类 + 规范化正文去重，命中则合并标签并刷新时间
    const targetKey = normalizeContentKey(parsed.content);
    const duplicateIndex = entries.findIndex(
      (entry) =>
        entry.category === parsed.category && normalizeContentKey(entry.content) === targetKey,
    );
    if (duplicateIndex >= 0) {
      const existing = entries[duplicateIndex];
      if (!existing) {
        throw new Error('记忆条目不存在');
      }
      const updated: MemoryEntry = {
        ...existing,
        tags: normalizeTags([...existing.tags, ...parsed.tags]),
        updatedAt: ts,
        writable: true,
      };
      if (parsed.sourceSessionId !== undefined) {
        updated.sourceSessionId = parsed.sourceSessionId;
      }
      entries[duplicateIndex] = updated;
      await this.persistEntries(entries);
      return cloneEntry(updated);
    }

    // 4) 新条目：先按容量上限淘汰最旧的非人格条目，再解析 ID
    evictIfNeeded(entries, this.maxEntries);

    const id =
      parsed.providedId !== undefined && MEMORY_ID_PATTERN.test(parsed.providedId)
        ? parsed.providedId
        : generateMemoryId(entries);

    const created: MemoryEntry = {
      id,
      category: parsed.category,
      content: parsed.content,
      tags: parsed.tags,
      ...(parsed.sourceSessionId !== undefined ? { sourceSessionId: parsed.sourceSessionId } : {}),
      createdAt: ts,
      updatedAt: ts,
      writable: true,
    };
    entries.push(created);
    await this.persistEntries(entries);
    return cloneEntry(created);
  }

  async recall(query: string, options?: MemoryRecallOptions): Promise<MemoryEntry[]> {
    const result = await this.recallDetailed(query, options);
    return result.entries;
  }

  async recallDetailed(
    query: string,
    options?: MemoryRecallOptions,
  ): Promise<MemoryRecallResult> {
    const sourceOptions = (isRecord(options) ? options : {}) as MemoryRecallOptions;
    const effectiveOptions: MemoryRecallOptions = {
      ...sourceOptions,
      limit: sourceOptions.limit ?? this.defaultRecallLimit,
      maxChars: sourceOptions.maxChars ?? this.defaultRecallChars,
    };

    return this.enqueue(async () => {
      const current = await this.loadIfNeeded();
      return recallMemoryEntries(current, query, effectiveOptions);
    });
  }

  async forget(memoryId: string): Promise<boolean> {
    if (typeof memoryId !== 'string') return false;

    return this.enqueue(async () => {
      const current = await this.loadIfNeeded();
      const entries = current.map(cloneEntry);
      const index = entries.findIndex((entry) => entry.id === memoryId);
      const existing = index >= 0 ? entries[index] : undefined;

      if (!existing) return false;
      if (existing.category === 'personality') return false;

      entries.splice(index, 1);
      await this.persistEntries(entries);
      return true;
    });
  }

  async list(category?: MemoryCategory): Promise<MemoryEntry[]> {
    return this.enqueue(async () => {
      const current = await this.loadIfNeeded();
      const filtered =
        category === undefined ? current : current.filter((entry) => entry.category === category);
      return filtered.map(cloneEntry).sort((a, b) => b.updatedAt - a.updatedAt);
    });
  }

  async clear(): Promise<number> {
    return this.enqueue(async () => {
      const current = await this.loadIfNeeded();
      const kept = current
        .filter((entry) => entry.category === 'personality')
        .map(cloneEntry);
      const removed = current.length - kept.length;
      await this.persistEntries(kept);
      return removed;
    });
  }

  /** 将设置页人格设定同步为唯一的人格记忆条目（只读、固定 id 与标签） */
  async syncPersonality(personality: PersonalitySettings): Promise<MemoryEntry> {
    return this.enqueue(async () => {
      const current = await this.loadIfNeeded();
      const entries = current.map(cloneEntry);
      const existingIndex = findPersonalityIndex(entries);
      const existing = existingIndex >= 0 ? entries[existingIndex] : undefined;
      const entry = personalityMemoryEntry(personality, this.timestamp(), existing);

      const next: MemoryEntry[] = [];
      for (let i = 0; i < entries.length; i += 1) {
        if (i === existingIndex) {
          next.push(entry);
          continue;
        }
        const item = entries[i];
        if (!item) continue;
        // 兜底清理历史遗留的多余人格条目，保证全局唯一
        if (item.category === 'personality') continue;
        next.push(item);
      }
      if (existingIndex < 0) {
        next.push(entry);
      }

      await this.persistEntries(next);
      return cloneEntry(entry);
    });
  }
}

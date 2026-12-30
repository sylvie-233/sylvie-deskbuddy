import type { MemoryEntry, PersonalitySettings } from '@deskbuddy/types';
import { PERSONALITY_ENTRY_ID, PERSONALITY_TAG } from './constants';

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveTimestamp(now: number | (() => number)): number {
  let value: number;
  if (typeof now === 'function') {
    try {
      value = now();
    } catch (_error) {
      value = 0;
    }
  } else {
    value = now;
  }
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;
}

/**
 * 将人格设定装配为系统提示词片段：
 * 角色名 / 性格与口吻 / 问候语，逐项去空白并跳过空字段。
 */
export function buildPersonalityFragment(personality: PersonalitySettings): string {
  const source = (personality ?? {}) as Partial<PersonalitySettings>;
  const lines: string[] = [];

  const name = trimmedText(source.name);
  if (name !== '') lines.push(`角色名：${name}`);

  const persona = trimmedText(source.persona);
  if (persona !== '') lines.push(`性格与口吻：${persona}`);

  const greeting = trimmedText(source.greeting);
  if (greeting !== '') lines.push(`问候语：${greeting}`);

  return lines.join('\n');
}

/**
 * 构造唯一的人格设定记忆条目（id 固定为 personality-profile，只读）。
 * 传入 existing 时保留其 createdAt 与 sourceSessionId，仅刷新正文与 updatedAt。
 */
export function personalityMemoryEntry(
  personality: PersonalitySettings,
  now: number | (() => number),
  existing?: MemoryEntry | null,
): MemoryEntry {
  const ts = resolveTimestamp(now);
  const createdAt =
    existing && typeof existing.createdAt === 'number' && Number.isFinite(existing.createdAt)
      ? existing.createdAt
      : ts;

  const entry: MemoryEntry = {
    id: PERSONALITY_ENTRY_ID,
    category: 'personality',
    content: buildPersonalityFragment(personality),
    tags: [PERSONALITY_TAG],
    createdAt,
    updatedAt: ts,
    writable: false,
  };

  if (existing?.sourceSessionId !== undefined) {
    entry.sourceSessionId = existing.sourceSessionId;
  }

  return entry;
}

export { LocalMemoryService } from './service';
export type { LocalMemoryServiceOptions } from './service';

export { buildPersonalityFragment, personalityMemoryEntry } from './personality';
export { extractRecallTokens, recallMemoryEntries } from './recall';
export { normalizeTags } from './tags';

export {
  DEFAULT_MAX_ENTRIES,
  DEFAULT_RECALL_CHARS,
  DEFAULT_RECALL_LIMIT,
  MEMORY_CONTENT_MAX_CHARS,
  MEMORY_ID_PATTERN,
  MEMORY_ID_PREFIX,
  MEMORY_KEYWORD_SCORE_CAP,
  MEMORY_LIMIT_REACHED_MESSAGE,
  MEMORY_TAG_MAX_COUNT,
  MEMORY_TAG_MAX_LENGTH,
  PERSONALITY_BASELINE_SCORE,
  PERSONALITY_ENTRY_ID,
  PERSONALITY_READONLY_MESSAGE,
  PERSONALITY_TAG,
} from './constants';

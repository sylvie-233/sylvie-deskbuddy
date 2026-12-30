import { LIMITS } from '@deskbuddy/core';

/** 单条记忆正文最大字符数（去除首尾空白后） */
export const MEMORY_CONTENT_MAX_CHARS = 500;

/** 单条记忆最多保留的标签数量 */
export const MEMORY_TAG_MAX_COUNT = 12;

/** 单个标签最大字符数（超出截断） */
export const MEMORY_TAG_MAX_LENGTH = 32;

/** 外部传入记忆 ID 的合法格式 */
export const MEMORY_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

/** 自动生成记忆 ID 时使用的前缀 */
export const MEMORY_ID_PREFIX = 'mem_';

/** 人格设定条目的固定 ID（全库至多一条） */
export const PERSONALITY_ENTRY_ID = 'personality-profile';

/** 人格设定条目的固定标签 */
export const PERSONALITY_TAG = 'personality';

/** 人格设定只读提示（设置页维护路径使用 allowPersonalityWrite 放行） */
export const PERSONALITY_READONLY_MESSAGE = '人格设定为只读，请在设置页手动修改';

/** 记忆条目达到容量上限且无可淘汰条目时的提示 */
export const MEMORY_LIMIT_REACHED_MESSAGE = '记忆条目已达上限';

/** 默认记忆条目总量上限（技术规范 5.7：200 条） */
export const DEFAULT_MAX_ENTRIES = LIMITS.memoryMaxEntries;

/** 单次召回默认返回条数（技术规范 5.7：5 条） */
export const DEFAULT_RECALL_LIMIT = LIMITS.memoryInjectCount;

/** 单次召回默认字符预算（技术规范 5.7：800 字符） */
export const DEFAULT_RECALL_CHARS = LIMITS.memoryInjectChars;

/** 人格条目在非空查询召回时的基础分，保证人格事实始终可被注入 */
export const PERSONALITY_BASELINE_SCORE = 0.5;

/** 单条记忆关键词匹配得分上限 */
export const MEMORY_KEYWORD_SCORE_CAP = 12;

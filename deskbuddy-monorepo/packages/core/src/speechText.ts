/** 语音朗读与气泡展示用的文本清洗（纯函数） */

export interface StripTextForSpeechOptions {
  /** 最大字数，超出时在句末截断，默认 500 */
  maxChars?: number;
}

const DEFAULT_SPEECH_MAX_CHARS = 500;

/** 句末标点，用于截断时尽量落在完整句子末尾 */
const SENTENCE_END_PATTERN = /[。！？!?；;.\n]/;

function truncateAtSentenceBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = text.slice(0, maxChars);
  let cut = -1;
  for (let index = head.length - 1; index >= 0; index -= 1) {
    const char = head[index];
    if (char && SENTENCE_END_PATTERN.test(char)) {
      cut = index;
      break;
    }
  }
  if (cut >= Math.floor(maxChars * 0.4)) {
    return `${head.slice(0, cut + 1).trim()}…`;
  }
  return `${head.trim()}…`;
}

/**
 * 把模型回复转换成适合 TTS 朗读的纯文本：
 * - 去掉代码块、HTML 标签、URL 与 Markdown 标记；
 * - 链接/图片替换为可读文字；
 * - 压缩多余空白，截断时尽量保留完整句子。
 */
export function stripTextForSpeech(text: string, options: StripTextForSpeechOptions = {}): string {
  if (typeof text !== 'string') return '';
  const maxChars = Number.isFinite(options.maxChars)
    ? Math.max(1, Math.floor(options.maxChars ?? DEFAULT_SPEECH_MAX_CHARS))
    : DEFAULT_SPEECH_MAX_CHARS;

  let result = text.replace(/\r\n?/g, '\n');
  // 围栏代码块整体移除（朗读代码没有意义）
  result = result.replace(/```[\s\S]*?```/g, ' ');
  // 图片与链接仅保留文字
  result = result.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  result = result.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // 裸 URL
  result = result.replace(/https?:\/\/\S+/gi, ' ');
  // HTML 标签
  result = result.replace(/<[^>]+>/g, ' ');
  // 行首 Markdown 标记：标题、引用、列表
  result = result.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '');
  // 强调 / 行内代码 / 删除线标记
  result = result.replace(/[*_~`]+/g, '');
  // 表格分隔行
  result = result.replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*\|?\s*$/gm, ' ');
  result = result.replace(/\|/g, ' ');
  // 空白压缩
  result = result.replace(/[ \t]+/g, ' ');
  result = result.replace(/\n\s*\n+/g, '\n');
  result = result.trim();

  if (result.length === 0) return '';
  return truncateAtSentenceBoundary(result, maxChars);
}

export interface BubbleDurationOptions {
  /** 基础展示时长（毫秒），默认 2800 */
  baseMs?: number;
  /** 每个字符增加的展示时长（毫秒），默认 70 */
  perCharMs?: number;
  /** 最短展示时长（毫秒），默认 2800 */
  minMs?: number;
  /** 最长展示时长（毫秒），默认 16000 */
  maxMs?: number;
}

/**
 * 根据台词长度估算气泡展示时长：短句不闪现，长回复保留足够阅读时间。
 */
export function bubbleDurationForText(text: string, options: BubbleDurationOptions = {}): number {
  const baseMs = options.baseMs ?? 2800;
  const perCharMs = options.perCharMs ?? 70;
  const minMs = options.minMs ?? 2800;
  const maxMs = options.maxMs ?? 16000;
  const length = typeof text === 'string' ? text.trim().length : 0;
  const raw = baseMs + Math.max(0, length - 6) * perCharMs;
  return Math.round(Math.min(maxMs, Math.max(minMs, raw)));
}

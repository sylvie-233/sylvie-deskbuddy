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

export interface SpeechDurationOptions {
  /** 播报语速倍率（Web Speech rate），默认 1 */
  rate?: number;
  /** 每个有效字符的基准时长（毫秒），默认 210 */
  perCharMs?: number;
  /** 逗号/顿号等短停顿（毫秒），默认 120 */
  commaPauseMs?: number;
  /** 句号/问号等长停顿（毫秒），默认 260 */
  sentencePauseMs?: number;
  /** 最短估算时长（毫秒），默认 700 */
  minMs?: number;
  /** 最长估算时长（毫秒），默认 60000 */
  maxMs?: number;
}

function clampFinite(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * 估算一段朗读文本的语音时长（毫秒），用于提供方没有边界事件时驱动气泡逐字显示。
 * 仅凭文本与语速估算，真实时长以提供方 start/end 为准。
 */
export function estimateSpeechDurationMs(
  text: string,
  options: SpeechDurationOptions = {},
): number {
  if (typeof text !== 'string' || text.trim().length === 0) return 0;
  // 语速必须为正数；非法/非正数回退 1 倍速，避免估算时长被放大到无意义
  const rate =
    typeof options.rate === 'number' && Number.isFinite(options.rate) && options.rate > 0
      ? clampFinite(options.rate, 1, 0.1, 10)
      : 1;
  const perCharMs = clampFinite(options.perCharMs, 210, 1, 10000);
  const commaPauseMs = clampFinite(options.commaPauseMs, 120, 0, 10000);
  const sentencePauseMs = clampFinite(options.sentencePauseMs, 260, 0, 10000);
  const minMs = clampFinite(options.minMs, 700, 0, 600000);
  const maxMs = clampFinite(options.maxMs, 60000, minMs, 600000);

  let duration = 0;
  for (const char of text.trim()) {
    if (/\s/.test(char)) {
      duration += Math.max(20, perCharMs * 0.2);
    } else if (/[，、,;；:：]/.test(char)) {
      duration += commaPauseMs;
    } else if (/[。！？!?.\n]/.test(char)) {
      duration += sentencePauseMs;
    } else {
      duration += perCharMs;
    }
  }
  duration /= rate;
  return Math.round(Math.min(maxMs, Math.max(minMs, duration)));
}

/**
 * 将 0~1 的播报进度换算为气泡应显示的字符数（向上取整，保证开始时尽快出现首字）。
 * 非法进度按 0 处理；显示总字数非法时返回 0。
 */
export function mapSpeechProgressToRevealChars(progress: number, totalChars: number): number {
  const total =
    typeof totalChars === 'number' && Number.isFinite(totalChars)
      ? Math.max(0, Math.floor(totalChars))
      : 0;
  if (total === 0) return 0;
  if (typeof progress !== 'number' || !Number.isFinite(progress) || progress <= 0) return 0;
  if (progress >= 1) return total;
  return Math.min(total, Math.max(0, Math.ceil(progress * total)));
}

/**
 * 将朗读内容中的已读字符数按比例映射到气泡展示文本的显示字符数。
 * 用于朗读文本经 stripTextForSpeech 清洗、与展示文本长度不一致的场景。
 */
export function mapSpokenToRevealChars(
  spokenChars: number,
  spokenLength: number,
  displayLength: number,
): number {
  const spokenTotal =
    typeof spokenLength === 'number' && Number.isFinite(spokenLength)
      ? Math.max(0, Math.floor(spokenLength))
      : 0;
  const displayTotal =
    typeof displayLength === 'number' && Number.isFinite(displayLength)
      ? Math.max(0, Math.floor(displayLength))
      : 0;
  if (spokenTotal === 0 || displayTotal === 0) return 0;
  const spoken =
    typeof spokenChars === 'number' && Number.isFinite(spokenChars)
      ? Math.max(0, spokenChars)
      : 0;
  return mapSpeechProgressToRevealChars(spoken / spokenTotal, displayTotal);
}

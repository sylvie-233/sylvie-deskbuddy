const CHAT_COMPLETIONS_SUFFIX = '/chat/completions';

/**
 * 根据 Base URL 构建 Chat Completions 地址。
 * - 去除首尾空白与末尾斜杠；
 * - 已以 /chat/completions 结尾时原样保留；
 * - 不自动补 /v1（是否带版本前缀由用户填写的 Base URL 决定）。
 */
export function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return CHAT_COMPLETIONS_SUFFIX;
  if (trimmed.toLowerCase().endsWith(CHAT_COMPLETIONS_SUFFIX)) return trimmed;
  return `${trimmed}${CHAT_COMPLETIONS_SUFFIX}`;
}

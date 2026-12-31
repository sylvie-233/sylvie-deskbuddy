/** 网页搜索/读取用的轻量 HTML/XML 提取工具（无第三方依赖，纯函数） */

export interface ParsedSearchResult {
  title: string;
  url: string;
  snippet: string;
  source?: string;
}

const BLOCK_TAGS =
  'p|div|section|article|header|footer|main|aside|li|ul|ol|tr|table|h[1-6]|blockquote|pre|br|hr|figure|figcaption';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
};

function decodeCodePoint(code: number): string {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return '';
  // 排除代理区，避免生成孤立代理项
  if (code >= 0xd800 && code <= 0xdfff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

/** 解码常见 HTML/XML 实体（命名实体、十进制与十六进制数字实体） */
export function decodeHtmlEntities(input: string): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const decoded = decodeCodePoint(Number.parseInt(entity.slice(2), 16));
      return decoded.length > 0 ? decoded : match;
    }
    if (entity.startsWith('#')) {
      const decoded = decodeCodePoint(Number.parseInt(entity.slice(1), 10));
      return decoded.length > 0 ? decoded : match;
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()];
    return named ?? match;
  });
}

/** 解包 CDATA 并解码实体，压缩空白后返回纯文本 */
export function cleanMarkupText(input: string): string {
  if (typeof input !== 'string') return '';
  const withoutCdata = input.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return decodeHtmlEntities(withoutCdata)
    .replace(/\s+/g, ' ')
    .trim();
}

/** 将 HTML 转为适合模型阅读的纯文本：移除脚本/样式等不可见内容，保留段落换行 */
export function extractHtmlText(html: string): string {
  if (typeof html !== 'string' || html.length === 0) return '';
  let text = html.replace(/\r\n?/g, '\n');
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  // 移除不可见或非正文容器（含嵌套同名标签尽量整体移除）
  text = text.replace(
    /<(script|style|noscript|svg|canvas|iframe|object|embed|template|head|title|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi,
    ' ',
  );
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(new RegExp(`</?(?:${BLOCK_TAGS})(?:\\s[^>]*)?>`, 'gi'), '\n');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeHtmlEntities(text);
  // 行内空白压缩为单空格，去除空行首尾空白，最多保留一个空行
  const lines = text.split('\n').map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim());
  const output: string[] = [];
  let previousBlank = true;
  for (const line of lines) {
    if (line.length === 0) {
      if (!previousBlank && output.length > 0) output.push('');
      previousBlank = true;
      continue;
    }
    output.push(line);
    previousBlank = false;
  }
  while (output.length > 0 && output[output.length - 1] === '') output.pop();
  return output.join('\n').trim();
}

/** 提取 HTML `<title>` 文本；缺失时返回空字符串 */
export function extractHtmlTitle(html: string): string {
  if (typeof html !== 'string') return '';
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  const title = cleanMarkupText(match[1] ?? '').replace(/\s+/g, ' ').trim();
  return title.length > 300 ? title.slice(0, 300) : title;
}

function readXmlTag(block: string, tag: string): string {
  const safeTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`<${safeTag}\\b[^>]*>([\\s\\S]*?)<\\/${safeTag}>`, 'i');
  const match = block.match(pattern);
  if (!match) return '';
  return cleanMarkupText(match[1] ?? '');
}

/**
 * 解析必应 RSS 搜索结果：提取 item 的 title/link/description，过滤非 http(s) 链接。
 * 若内容不像 RSS（缺少 channel/item），返回 null 供调用方判定格式异常。
 */
export function parseBingRss(xml: string): ParsedSearchResult[] | null {
  if (typeof xml !== 'string') return null;
  const trimmed = xml.trim();
  if (
    trimmed.length === 0 ||
    (!/<rss\b/i.test(trimmed) && !/<channel\b/i.test(trimmed) && !/<item\b/i.test(trimmed))
  ) {
    return null;
  }
  const results: ParsedSearchResult[] = [];
  const itemPattern = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemPattern.exec(trimmed)) !== null) {
    const block = match[1] ?? '';
    const title = readXmlTag(block, 'title');
    const link = readXmlTag(block, 'link');
    if (link.length === 0) continue;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(link);
    } catch {
      continue;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') continue;
    const rawDescription = readXmlTag(block, 'description');
    const snippet = extractHtmlText(rawDescription).replace(/\s+/g, ' ').trim();
    results.push({
      title: title.length > 0 ? title : parsedUrl.hostname,
      url: parsedUrl.toString(),
      snippet: snippet.length > 400 ? `${snippet.slice(0, 399)}…` : snippet,
      source: 'bing',
    });
  }
  return results;
}

/** 解析 SearXNG JSON 返回；格式非法时返回 null */
export function parseSearxngResults(payload: unknown): ParsedSearchResult[] | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const rawResults = (payload as { results?: unknown }).results;
  if (!Array.isArray(rawResults)) return null;
  const results: ParsedSearchResult[] = [];
  for (const raw of rawResults) {
    if (typeof raw !== 'object' || raw === null) continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.url !== 'string') continue;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(record.url);
    } catch {
      continue;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') continue;
    const title = typeof record.title === 'string' && record.title.trim().length > 0
      ? cleanMarkupText(record.title)
      : parsedUrl.hostname;
    const snippetRaw =
      typeof record.content === 'string'
        ? record.content
        : typeof record.snippet === 'string'
          ? record.snippet
          : '';
    const snippet = decodeHtmlEntities(snippetRaw)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const source =
      typeof record.engine === 'string' && record.engine.trim().length > 0
        ? record.engine.trim()
        : typeof record.source === 'string' && record.source.trim().length > 0
          ? record.source.trim()
          : 'searxng';
    results.push({
      title: title.length > 300 ? `${title.slice(0, 299)}…` : title,
      url: parsedUrl.toString(),
      snippet: snippet.length > 400 ? `${snippet.slice(0, 399)}…` : snippet,
      source,
    });
  }
  return results;
}

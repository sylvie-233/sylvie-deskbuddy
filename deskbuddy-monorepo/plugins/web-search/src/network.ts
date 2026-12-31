import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { BuddyError, clampInt } from '@deskbuddy/core';
import type { WebPageData, WebSearchData } from '@deskbuddy/types';
import { extractHtmlText, extractHtmlTitle, parseBingRss, parseSearxngResults } from './html';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) SylvieDeskBuddy/0.1';
const SEARCH_MAX_BYTES = 1024 * 1024;
const PAGE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;

export interface SearchSettings {
  provider: 'bing' | 'searxng';
  region: string;
  maxResults: number;
  timeoutMs: number;
  searxngBaseUrl: string;
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** 从插件设置解析搜索配置：非法值回退默认并限制范围 */
export function resolveSearchSettings(raw: Record<string, unknown>): SearchSettings {
  const provider = raw.provider === 'searxng' ? 'searxng' : 'bing';
  const regionRaw = typeof raw.region === 'string' ? raw.region.trim() : '';
  const region = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/.test(regionRaw) ? regionRaw : 'zh-CN';
  const maxResults = clampInt(toFiniteNumber(raw.maxResults) ?? 5, 1, 10);
  const timeoutMs = clampInt(toFiniteNumber(raw.timeoutMs) ?? 15000, 2000, 30000);
  const searxngBaseUrl =
    typeof raw.searxngBaseUrl === 'string' ? raw.searxngBaseUrl.trim() : '';
  return { provider, region, maxResults, timeoutMs, searxngBaseUrl };
}

/** 是否为不允许模型访问的 IPv4 私有/保留地址 */
function isPrivateIPv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  const c = parts[2] ?? 0;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

/** 判断 IP 地址是否属于本机、内网或保留地址（用于 SSRF 防护） */
export function isPrivateIpAddress(address: string): boolean {
  const trimmed = address.trim().replace(/^\[|\]$/g, '').toLowerCase();
  const kind = isIP(trimmed);
  if (kind === 4) return isPrivateIPv4(trimmed);
  if (kind !== 6) return true;
  if (trimmed === '::' || trimmed === '::1') return true;
  if (trimmed === '0:0:0:0:0:0:0:0' || trimmed === '0:0:0:0:0:0:0:1') return true;
  if (trimmed.startsWith('::ffff:')) {
    const mapped = trimmed.slice('::ffff:'.length);
    if (isIP(mapped) === 4) return isPrivateIPv4(mapped);
    return true;
  }
  const firstGroup = trimmed.split(':')[0] ?? '';
  const first = Number.parseInt(firstGroup, 16);
  if (!Number.isFinite(first)) return true;
  // fc00::/7 唯一本地地址、fe80::/10 链路本地地址、ff00::/8 组播地址
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  return false;
}

function isBlockedHostname(host: string): boolean {
  if (host === 'localhost' || host === 'metadata.google.internal') return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (host.endsWith('.home.arpa')) return true;
  // 单标签主机名通常是内网服务名，不允许模型读取
  if (!host.includes('.')) return true;
  return false;
}

/**
 * 校验模型请求的网页地址：仅 http/https，禁止账号密码、本机/内网主机与解析到私有地址的域名。
 * 解析失败按网络错误处理；命中内网/保留地址按权限拒绝处理。
 */
export async function validatePublicUrl(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '仅支持 http/https 链接');
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '网页地址不能包含账号密码');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host.length === 0) throw new BuddyError('PLUGIN_PARAM_INVALID', '网页地址缺少主机名');
  if (isIP(host) !== 0) {
    if (isPrivateIpAddress(host)) {
      throw new BuddyError('PERMISSION_DENIED', '出于安全考虑，不允许访问本机或内网地址');
    }
    return;
  }
  if (isBlockedHostname(host)) {
    throw new BuddyError('PERMISSION_DENIED', '出于安全考虑，不允许访问本机或内网地址');
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new BuddyError('AUTH_NETWORK', `无法解析域名：${host}`);
  }
  if (addresses.length === 0) {
    throw new BuddyError('AUTH_NETWORK', `无法解析域名：${host}`);
  }
  if (addresses.some((entry) => isPrivateIpAddress(entry.address))) {
    throw new BuddyError('PERMISSION_DENIED', '出于安全考虑，不允许访问本机或内网地址');
  }
}

export interface FetchTextOptions {
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  /** 每一跳请求前执行地址校验（含重定向目标） */
  validateUrl?: (url: URL) => Promise<void>;
  maxRedirects?: number;
}

export interface TextFetchResult {
  finalUrl: string;
  status: number;
  contentType: string;
  text: string;
  truncated: boolean;
}

async function readResponseText(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await response.text();
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.byteLength > maxBytes) {
      return { text: new TextDecoder('utf-8').decode(bytes.subarray(0, maxBytes)), truncated: true };
    }
    return { text, truncated: false };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    const remaining = maxBytes - total;
    if (value.byteLength > remaining) {
      if (remaining > 0) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
      }
      truncated = true;
      try {
        await reader.cancel();
      } catch {
        // 忽略流取消失败
      }
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return { text: new TextDecoder('utf-8').decode(buffer), truncated };
}

/**
 * 发起 GET 文本请求：手动处理重定向，限制总字节数与超时；每一次跳转都可执行地址校验。
 * 网络失败/超时映射为 AUTH_NETWORK，取消映射为 CHAT_CANCELLED。
 */
export async function fetchTextWithRedirects(
  startUrl: URL,
  options: FetchTextOptions,
): Promise<TextFetchResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new BuddyError('PLUGIN_FAILED', '当前环境不支持网络请求');
  }
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  let current = startUrl;
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    if (options.signal?.aborted) throw new BuddyError('CHAT_CANCELLED');
    await options.validateUrl?.(current);

    const controller = new AbortController();
    let timedOut = false;
    const timeoutMs = Math.max(1, options.timeoutMs);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => controller.abort();
    if (options.signal) options.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetchImpl(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'user-agent': USER_AGENT,
          accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,application/json;q=0.8,*/*;q=0.5',
          ...options.headers,
        },
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400 && response.status !== 304) {
        const location = response.headers.get('location');
        try {
          await response.body?.cancel();
        } catch {
          // 忽略流取消失败
        }
        if (!location) {
          throw new BuddyError('AUTH_NETWORK', `请求被重定向但缺少目标地址（HTTP ${response.status}）`);
        }
        if (redirect >= maxRedirects) {
          throw new BuddyError('AUTH_NETWORK', '重定向次数过多');
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new BuddyError('AUTH_NETWORK', '重定向地址无效');
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new BuddyError('PLUGIN_PARAM_INVALID', '仅支持 http/https 链接');
        }
        current = next;
        continue;
      }

      if (!response.ok) {
        try {
          await response.body?.cancel();
        } catch {
          // 忽略流取消失败
        }
        if (response.status === 429) {
          throw new BuddyError('AUTH_RATE_LIMIT', '请求过于频繁，请稍后重试');
        }
        throw new BuddyError('AUTH_NETWORK', `网页请求失败（HTTP ${response.status}）`);
      }

      const contentType = response.headers.get('content-type') ?? '';
      const contentLengthRaw = response.headers.get('content-length');
      const contentLength = contentLengthRaw === null ? Number.NaN : Number(contentLengthRaw);
      if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
        try {
          await response.body?.cancel();
        } catch {
          // 忽略流取消失败
        }
        throw new BuddyError('PLUGIN_FAILED', '响应内容过大，已取消读取');
      }
      const { text, truncated } = await readResponseText(response, options.maxBytes);
      return {
        finalUrl: current.toString(),
        status: response.status,
        contentType,
        text,
        truncated,
      };
    } catch (error) {
      if (options.signal?.aborted) throw new BuddyError('CHAT_CANCELLED');
      if (error instanceof BuddyError) throw error;
      if (timedOut) {
        throw new BuddyError('AUTH_NETWORK', `请求超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`);
      }
      const detail = error instanceof Error && error.message ? `：${error.message}` : '';
      throw new BuddyError('AUTH_NETWORK', `网络请求失败${detail}`);
    } finally {
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
    }
  }
  throw new BuddyError('AUTH_NETWORK', '重定向次数过多');
}

export interface WebSearchParams {
  query: string;
  site?: string;
  maxResults?: number;
}

function normalizeSite(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  const pattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
  if (!pattern.test(trimmed)) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', 'site 参数需为纯域名，如 github.com');
  }
  return trimmed.toLowerCase();
}

async function searchWithBing(
  query: string,
  searchText: string,
  limit: number,
  settings: SearchSettings,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<WebSearchData> {
  const endpoint = new URL('https://www.bing.com/search');
  endpoint.searchParams.set('format', 'rss');
  endpoint.searchParams.set('q', searchText);
  endpoint.searchParams.set('count', String(limit));
  endpoint.searchParams.set('mkt', settings.region);
  const response = await fetchTextWithRedirects(endpoint, {
    timeoutMs: settings.timeoutMs,
    maxBytes: SEARCH_MAX_BYTES,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    headers: { accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8' },
  });
  const parsed = parseBingRss(response.text);
  if (parsed === null) {
    throw new BuddyError('PLUGIN_FAILED', '搜索服务返回异常（非 RSS 内容）');
  }
  return { query, provider: 'bing', results: parsed.slice(0, limit) };
}

async function searchWithSearxng(
  query: string,
  searchText: string,
  limit: number,
  settings: SearchSettings,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<WebSearchData> {
  if (settings.searxngBaseUrl.length === 0) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '请先在插件设置中填写 SearXNG 地址');
  }
  let base: URL;
  try {
    base = new URL(settings.searxngBaseUrl);
  } catch {
    throw new BuddyError('PLUGIN_PARAM_INVALID', 'SearXNG 地址格式不正确');
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new BuddyError('PLUGIN_PARAM_INVALID', 'SearXNG 地址仅支持 http/https');
  }
  const normalizedBase = base.toString().endsWith('/') ? base.toString() : `${base.toString()}/`;
  const endpoint = new URL('search', normalizedBase);
  endpoint.searchParams.set('q', searchText);
  endpoint.searchParams.set('format', 'json');
  endpoint.searchParams.set('language', settings.region);
  endpoint.searchParams.set('safesearch', '1');
  const response = await fetchTextWithRedirects(endpoint, {
    timeoutMs: settings.timeoutMs,
    maxBytes: SEARCH_MAX_BYTES,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    headers: { accept: 'application/json' },
  });
  let payload: unknown;
  try {
    payload = JSON.parse(response.text);
  } catch {
    throw new BuddyError('PLUGIN_FAILED', '搜索服务返回异常（非 JSON 内容）');
  }
  const parsed = parseSearxngResults(payload);
  if (parsed === null) {
    throw new BuddyError('PLUGIN_FAILED', '搜索服务返回数据格式异常');
  }
  return { query, provider: 'searxng', results: parsed.slice(0, limit) };
}

/** 执行联网搜索：根据插件配置选择必应 RSS 或 SearXNG */
export async function searchWeb(
  params: WebSearchParams,
  settings: SearchSettings,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<WebSearchData> {
  const query = params.query.trim();
  if (query.length === 0) throw new BuddyError('PLUGIN_PARAM_INVALID', '搜索关键词不能为空');
  if (query.length > 300) throw new BuddyError('PLUGIN_PARAM_INVALID', '搜索关键词不能超过 300 个字符');
  const limit = clampInt(params.maxResults ?? settings.maxResults, 1, 10);
  let searchText = query;
  if (typeof params.site === 'string' && params.site.trim().length > 0) {
    searchText = `${query} site:${normalizeSite(params.site)}`;
  }
  if (settings.provider === 'searxng') {
    return searchWithSearxng(query, searchText, limit, settings, options);
  }
  return searchWithBing(query, searchText, limit, settings, options);
}

export interface FetchWebPageOptions {
  url: string;
  maxChars: number;
  timeoutMs: number;
  signal?: AbortSignal;
  now: () => number;
  fetchImpl?: typeof fetch;
}

const HTML_SNIFF_PATTERN = /^\s*(?:<!doctype\s+html|<html\b)/i;

function isSupportedTextContentType(baseType: string, text: string): boolean {
  if (baseType === 'text/html' || baseType === 'application/xhtml+xml') return true;
  if (baseType.startsWith('text/')) return true;
  if (
    baseType === 'application/json' ||
    baseType === 'application/xml' ||
    baseType.endsWith('+json') ||
    baseType.endsWith('+xml')
  ) {
    return true;
  }
  if (baseType === '') return true;
  if (baseType === 'application/octet-stream' && HTML_SNIFF_PATTERN.test(text)) return true;
  return false;
}

/** 读取公开网页并提取正文；拒绝本机/内网地址，限制大小与返回字符数 */
export async function fetchWebPage(options: FetchWebPageOptions): Promise<WebPageData> {
  let url: URL;
  try {
    url = new URL(options.url.trim());
  } catch {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '网页地址格式不正确');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '仅支持 http/https 链接');
  }
  const maxChars = clampInt(options.maxChars, 500, 12000);
  const response = await fetchTextWithRedirects(url, {
    timeoutMs: options.timeoutMs,
    maxBytes: PAGE_MAX_BYTES,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    validateUrl: validatePublicUrl,
  });
  const contentType = response.contentType;
  const baseType = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (!isSupportedTextContentType(baseType, response.text)) {
    throw new BuddyError('PLUGIN_FAILED', `暂不支持读取该类型内容（${baseType || '未知类型'}）`);
  }
  const looksHtml = HTML_SNIFF_PATTERN.test(response.text);
  const isHtml =
    baseType === 'text/html' ||
    baseType === 'application/xhtml+xml' ||
    (looksHtml && (baseType === '' || baseType === 'application/octet-stream'));
  const fullText = isHtml ? extractHtmlText(response.text) : response.text.trim();
  let finalHost = '';
  try {
    finalHost = new URL(response.finalUrl).hostname;
  } catch {
    finalHost = url.hostname;
  }
  const title = (isHtml ? extractHtmlTitle(response.text) : '') || finalHost || url.hostname;
  const truncated = fullText.length > maxChars;
  const text = truncated ? fullText.slice(0, maxChars) : fullText;
  return {
    url: url.toString(),
    finalUrl: response.finalUrl,
    title,
    contentType: baseType,
    text,
    truncated,
    fetchedAt: options.now(),
  };
}

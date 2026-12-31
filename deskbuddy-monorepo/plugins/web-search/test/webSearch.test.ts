import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { validatePluginResult } from '@deskbuddy/core';
import type {
  PluginContext,
  PluginHostServices,
  PluginLogger,
  WebPageData,
  WebSearchData,
} from '@deskbuddy/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import webSearchDefault, { executeWebSearchTool, webSearchManifest, webSearchPlugin } from '../src';
import {
  cleanMarkupText,
  decodeHtmlEntities,
  extractHtmlText,
  extractHtmlTitle,
  parseBingRss,
  parseSearxngResults,
} from '../src/html';
import {
  fetchTextWithRedirects,
  fetchWebPage,
  isPrivateIpAddress,
  resolveSearchSettings,
  searchWeb,
  validatePublicUrl,
} from '../src/network';

function createContext(options: {
  pluginSettings?: Record<string, unknown>;
  privacyMode?: boolean;
  signal?: AbortSignal;
  now?: () => number;
} = {}): PluginContext {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as PluginLogger;
  const services = { now: options.now ?? (() => 1700000000000) } as unknown as PluginHostServices;
  const context: Record<string, unknown> = {
    pluginId: 'web-search',
    pluginSettings: options.pluginSettings ?? {},
    appSettings: { privacy: { privacyMode: options.privacyMode === true } },
    services,
    logger,
  };
  if (options.signal) context.signal = options.signal;
  return context as unknown as PluginContext;
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

const BING_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
<title>必应搜索</title>
<item>
  <title>TypeScript 官方文档 &amp; 指南</title>
  <link>https://www.typescriptlang.org/docs/</link>
  <description>&lt;p&gt;TypeScript &lt;b&gt;是&lt;/b&gt; JavaScript 的超集。&lt;/p&gt;</description>
</item>
<item>
  <title>无效链接</title>
  <link>javascript:alert(1)</link>
  <description>恶意链接</description>
</item>
<item>
  <title>MDN Web Docs</title>
  <link>https://developer.mozilla.org/zh-CN/</link>
  <description>MDN &amp; Web 技术文档</description>
</item>
</channel></rss>`;

const ARTICLE_HTML = `<!doctype html>
<html><head>
<title>示例文章 - DeskBuddy</title>
<style>.hidden { color: red; }</style>
<script>window.secret = "不应出现";</script>
</head><body>
<nav>导航栏内容</nav>
<article>
  <h1>示例文章标题</h1>
  <p>第一段正文，包含实体 &amp; &lt;标签&gt; 与&#x4E2D;&#25991;。</p>
  <div>第二段正文！</div>
</article>
<footer>页脚版权</footer>
</body></html>`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('manifest and plugin.json', () => {
  it('exports the runtime plugin as named and default export', () => {
    expect(webSearchDefault).toBe(webSearchPlugin);
    expect(typeof webSearchPlugin.execute).toBe('function');
    expect(webSearchPlugin.manifest).toEqual(webSearchManifest);
  });

  it('declares the expected manifest fields and tools', () => {
    expect(webSearchManifest.id).toBe('web-search');
    expect(webSearchManifest.name).toBe('联网搜索');
    expect(webSearchManifest.version).toBe('0.1.0');
    expect(webSearchManifest.permissions).toEqual(['network:custom']);
    expect(webSearchManifest.cards).toEqual(['web-search', 'web-page']);
    expect(webSearchManifest.hooks).toEqual({});
    expect(webSearchManifest.entry).toBe('./src/index.ts');
    expect(webSearchManifest.tools.map((tool) => tool.name)).toEqual(['web_search', 'fetch_url']);
    for (const tool of webSearchManifest.tools) {
      expect(tool.parameters.type).toBe('object');
      expect(tool.parameters.additionalProperties).toBe(false);
    }
  });

  it('keeps plugin.json in sync with the runtime manifest', async () => {
    const pluginJsonPath = fileURLToPath(new URL('../plugin.json', import.meta.url));
    const parsed: unknown = JSON.parse(await readFile(pluginJsonPath, 'utf8'));
    expect(parsed).toEqual(webSearchManifest);
  });
});

describe('executeWebSearchTool basics', () => {
  it('rejects unknown tools and invalid args', async () => {
    const context = createContext();
    const unknown = await executeWebSearchTool('delete_everything', {}, context);
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(validatePluginResult(unknown)).toEqual([]);

    const badQuery = await executeWebSearchTool('web_search', { query: 123 }, context);
    expect(badQuery.error?.code).toBe('PLUGIN_PARAM_INVALID');

    const tooMany = await executeWebSearchTool('web_search', { query: 'x', maxResults: 50 }, context);
    expect(tooMany.error?.code).toBe('PLUGIN_PARAM_INVALID');

    const extra = await executeWebSearchTool('web_search', { query: 'x', foo: 1 }, context);
    expect(extra.error?.code).toBe('PLUGIN_PARAM_INVALID');

    const badUrl = await executeWebSearchTool('fetch_url', {}, context);
    expect(badUrl.error?.code).toBe('PLUGIN_PARAM_INVALID');
  });

  it('returns CHAT_CANCELLED when aborted before execution', async () => {
    const controller = new AbortController();
    controller.abort();
    const context = createContext({ signal: controller.signal });
    const result = await executeWebSearchTool('web_search', { query: 'hello' }, context);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('CHAT_CANCELLED');
  });

  it('denies network access in privacy mode without calling fetch', async () => {
    const fetchMock = stubFetch(() => new Response(BING_RSS));
    const context = createContext({ privacyMode: true });
    for (const [tool, args] of [
      ['web_search', { query: 'hello' }],
      ['fetch_url', { url: 'http://93.184.216.34/article' }],
    ] as const) {
      const result = await executeWebSearchTool(tool, args, context);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PERMISSION_DENIED');
      expect(result.data).toBeNull();
      expect(validatePluginResult(result)).toEqual([]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('web_search', () => {
  it('uses Bing RSS by default and parses results', async () => {
    const fetchMock = stubFetch(() => new Response(BING_RSS, { status: 200 }));
    const context = createContext({ pluginSettings: { provider: 'bing', maxResults: 5, region: 'en-US' } });
    const result = await executeWebSearchTool('web_search', { query: 'typescript', maxResults: 2 }, context);
    expect(result.ok).toBe(true);
    expect(result.tool).toBe('web_search');
    expect(result.cardType).toBe('web-search');
    expect(validatePluginResult(result)).toEqual([]);
    const data = result.data as WebSearchData;
    expect(data.query).toBe('typescript');
    expect(data.provider).toBe('bing');
    expect(data.results).toHaveLength(2);
    expect(data.results[0]).toEqual({
      title: 'TypeScript 官方文档 & 指南',
      url: 'https://www.typescriptlang.org/docs/',
      snippet: 'TypeScript 是 JavaScript 的超集。',
      source: 'bing',
    });
    expect(result.message).toContain('2 条');
    const calledUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(calledUrl).toContain('https://www.bing.com/search');
    expect(calledUrl).toContain('format=rss');
    expect(calledUrl).toContain('mkt=en-US');
    expect(new URL(calledUrl).searchParams.get('count')).toBe('2');
  });

  it('appends site filter and validates site domain', async () => {
    const fetchMock = stubFetch(() => new Response(BING_RSS));
    const context = createContext();
    const result = await executeWebSearchTool('web_search', { query: 'mcp', site: 'https://github.com/foo' }, context);
    expect(result.ok).toBe(true);
    const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(calledUrl.searchParams.get('q')).toBe('mcp site:github.com');

    const badSite = await executeWebSearchTool('web_search', { query: 'mcp', site: 'not a domain' }, context);
    expect(badSite.ok).toBe(false);
    expect(badSite.error?.code).toBe('PLUGIN_PARAM_INVALID');
    const deniedSite = await executeWebSearchTool('web_search', { query: 'mcp', site: 'localhost' }, createContext());
    expect(deniedSite.ok).toBe(false);
  });

  it('supports SearXNG provider and requires base url', async () => {
    const fetchMock = stubFetch(
      () =>
        new Response(
          JSON.stringify({
            results: [
              {
                title: 'SearX Result',
                url: 'https://example.com/a',
                content: 'A <b>snippet</b> &amp; more',
                engine: 'wikipedia',
              },
              { title: 'bad', url: 'ftp://example.com/x', content: 'x' },
            ],
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    const settings = { provider: 'searxng', searxngBaseUrl: 'https://searx.example.com' };
    const result = await executeWebSearchTool('web_search', { query: 'example' }, createContext({ pluginSettings: settings }));
    expect(result.ok).toBe(true);
    const data = result.data as WebSearchData;
    expect(data.provider).toBe('searxng');
    expect(data.results).toEqual([
      {
        title: 'SearX Result',
        url: 'https://example.com/a',
        snippet: 'A snippet & more',
        source: 'wikipedia',
      },
    ]);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('https://searx.example.com/search?');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('format=json');

    const missingBase = await executeWebSearchTool(
      'web_search',
      { query: 'example' },
      createContext({ pluginSettings: { provider: 'searxng' } }),
    );
    expect(missingBase.ok).toBe(false);
    expect(missingBase.error?.code).toBe('PLUGIN_PARAM_INVALID');
  });

  it('maps malformed RSS, HTTP errors and rate limits to app errors', async () => {
    const context = createContext();
    stubFetch(() => new Response('<html>not rss</html>'));
    const malformed = await executeWebSearchTool('web_search', { query: 'x' }, context);
    expect(malformed.error?.code).toBe('PLUGIN_FAILED');

    stubFetch(() => new Response('rate limited', { status: 429 }));
    const limited = await executeWebSearchTool('web_search', { query: 'x' }, context);
    expect(limited.error?.code).toBe('AUTH_RATE_LIMIT');
    expect(limited.error?.retriable).toBe(true);

    stubFetch(() => new Response('oops', { status: 500 }));
    const failed = await executeWebSearchTool('web_search', { query: 'x' }, context);
    expect(failed.error?.code).toBe('AUTH_NETWORK');

    stubFetch(() => {
      throw new TypeError('network down');
    });
    const down = await executeWebSearchTool('web_search', { query: 'x' }, context);
    expect(down.error?.code).toBe('AUTH_NETWORK');
    expect(down.error?.message).toContain('network down');
  });
});

describe('fetch_url', () => {
  it('extracts readable HTML text, title and reports truncation', async () => {
    stubFetch(
      () =>
        new Response(ARTICLE_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    );
    const context = createContext({ now: () => 1700000000123 });
    const result = await executeWebSearchTool(
      'fetch_url',
      { url: 'http://93.184.216.34/article', maxChars: 500 },
      context,
    );
    expect(result.ok).toBe(true);
    expect(result.cardType).toBe('web-page');
    expect(validatePluginResult(result)).toEqual([]);
    const data = result.data as WebPageData;
    expect(data.title).toBe('示例文章 - DeskBuddy');
    expect(data.finalUrl).toBe('http://93.184.216.34/article');
    expect(data.contentType).toBe('text/html');
    expect(data.fetchedAt).toBe(1700000000123);
    expect(data.truncated).toBe(false);
    expect(data.text).toContain('示例文章标题');
    expect(data.text).toContain('第一段正文，包含实体 & <标签> 与中文。');
    expect(data.text).not.toContain('不应出现');
    expect(data.text).not.toContain('导航栏内容');
    expect(data.text).not.toContain('页脚版权');
    expect(result.message).toContain('示例文章 - DeskBuddy');
  });

  it('follows public redirects and re-validates redirect targets', async () => {
    const fetchMock = stubFetch((url) => {
      if (url === 'http://93.184.216.34/start') {
        return new Response(null, { status: 302, headers: { location: '/final' } });
      }
      return new Response('<title>Final</title><p>done</p>', {
        headers: { 'content-type': 'text/html' },
      });
    });
    const ok = await fetchWebPage({
      url: 'http://93.184.216.34/start',
      maxChars: 500,
      timeoutMs: 5000,
      now: () => 1,
    });
    expect(ok.finalUrl).toBe('http://93.184.216.34/final');
    expect(ok.title).toBe('Final');
    expect(ok.text).toBe('done');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    stubFetch(() =>
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
    );
    await expect(
      fetchWebPage({ url: 'http://93.184.216.34/start', maxChars: 500, timeoutMs: 5000, now: () => 1 }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    stubFetch(() => new Response(null, { status: 302, headers: { location: 'file:///C:/secret.txt' } }));
    await expect(
      fetchWebPage({ url: 'http://93.184.216.34/start', maxChars: 500, timeoutMs: 5000, now: () => 1 }),
    ).rejects.toMatchObject({ code: 'PLUGIN_PARAM_INVALID' });
  });

  it('rejects local, private, secret-bearing and non-http URLs', async () => {
    const context = createContext();
    const cases: Array<[string, string]> = [
      ['http://127.0.0.1/', 'PERMISSION_DENIED'],
      ['http://localhost:8080/', 'PERMISSION_DENIED'],
      ['http://192.168.1.1/', 'PERMISSION_DENIED'],
      ['http://169.254.169.254/latest/meta-data', 'PERMISSION_DENIED'],
      ['http://[::1]/', 'PERMISSION_DENIED'],
      ['http://intranet/', 'PERMISSION_DENIED'],
      ['http://user:pass@93.184.216.34/', 'PLUGIN_PARAM_INVALID'],
      ['file:///C:/Windows/win.ini', 'PLUGIN_PARAM_INVALID'],
      ['ftp://93.184.216.34/file', 'PLUGIN_PARAM_INVALID'],
      ['not a url', 'PLUGIN_PARAM_INVALID'],
    ];
    const fetchMock = stubFetch(() => new Response('should not be called'));
    for (const [url, code] of cases) {
      const result = await executeWebSearchTool('fetch_url', { url }, context);
      expect(result.ok, url).toBe(false);
      expect(result.error?.code, url).toBe(code);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects unsupported content types and oversized content-length', async () => {
    stubFetch(
      () => new Response('binary', { headers: { 'content-type': 'image/png' } }),
    );
    const image = await executeWebSearchTool(
      'fetch_url',
      { url: 'http://93.184.216.34/image.png' },
      createContext(),
    );
    expect(image.ok).toBe(false);
    expect(image.error?.code).toBe('PLUGIN_FAILED');
    expect(image.error?.message).toContain('image/png');

    stubFetch(
      () =>
        new Response('<html>x</html>', {
          headers: { 'content-type': 'text/html', 'content-length': String(10 * 1024 * 1024) },
        }),
    );
    const huge = await executeWebSearchTool(
      'fetch_url',
      { url: 'http://93.184.216.34/huge' },
      createContext(),
    );
    expect(huge.ok).toBe(false);
    expect(huge.error?.message).toContain('过大');
  });

  it('truncates long plain text to maxChars', async () => {
    stubFetch(
      () => new Response('a'.repeat(2000), { headers: { 'content-type': 'text/plain' } }),
    );
    const result = await executeWebSearchTool(
      'fetch_url',
      { url: 'http://93.184.216.34/plain.txt', maxChars: 500 },
      createContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as WebPageData;
    expect(data.text).toHaveLength(500);
    expect(data.truncated).toBe(true);
    expect(result.message).toContain('已截断');
  });

  it('maps timeout and external abort to the right errors', async () => {
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    await expect(
      fetchTextWithRedirects(new URL('http://93.184.216.34/slow'), {
        timeoutMs: 20,
        maxBytes: 1024,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_NETWORK', message: '请求超时（1 秒）' });

    const controller = new AbortController();
    const pending = fetchTextWithRedirects(new URL('http://93.184.216.34/slow'), {
      timeoutMs: 5000,
      maxBytes: 1024,
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({ code: 'CHAT_CANCELLED' });
  });

  it('stops reading oversized streams without content-length', async () => {
    const encoder = new TextEncoder();
    const chunk = encoder.encode('<p>' + 'x'.repeat(1024 * 1024));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 4; i += 1) controller.enqueue(chunk);
        controller.close();
      },
    });
    stubFetch(() => new Response(stream, { headers: { 'content-type': 'text/html' } }));
    const result = await executeWebSearchTool(
      'fetch_url',
      { url: 'http://93.184.216.34/big' },
      createContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as WebPageData;
    // 截断发生在字节层面，随后按 maxChars 二次截断
    expect(data.truncated).toBe(true);
    expect(data.text.length).toBeLessThanOrEqual(12000);
  });
});

describe('html and network helpers', () => {
  it('decodes entities and extracts HTML text/title safely', () => {
    expect(decodeHtmlEntities('a &amp; b &#19990;&#x754C; &unknown; &#xD800;')).toBe(
      'a & b 世界 &unknown; &#xD800;',
    );
    expect(cleanMarkupText('<![CDATA[ hello   world ]]>')).toBe('hello world');
    expect(extractHtmlText('<script>bad()</script><p>ok</p>')).toBe('ok');
    expect(extractHtmlTitle('<html><head><title>  A &amp; B  </title></head></html>')).toBe('A & B');
    expect(extractHtmlTitle('<html></html>')).toBe('');
  });

  it('returns null for malformed search payloads', () => {
    expect(parseBingRss('<html></html>')).toBeNull();
    expect(parseBingRss('')).toBeNull();
    expect(parseSearxngResults(null)).toBeNull();
    expect(parseSearxngResults({})).toBeNull();
    expect(parseSearxngResults({ results: 'nope' })).toBeNull();
  });

  it('classifies private and public IP addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      'not-an-ip',
    ]) {
      expect(isPrivateIpAddress(address), address).toBe(true);
    }
    for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) {
      expect(isPrivateIpAddress(address), address).toBe(false);
    }
  });

  it('validates URLs and settings', async () => {
    await expect(validatePublicUrl(new URL('http://93.184.216.34/'))).resolves.toBeUndefined();
    await expect(validatePublicUrl(new URL('http://localhost/'))).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(resolveSearchSettings({})).toEqual({
      provider: 'bing',
      region: 'zh-CN',
      maxResults: 5,
      timeoutMs: 15000,
      searxngBaseUrl: '',
    });
    expect(
      resolveSearchSettings({
        provider: 'searxng',
        region: 'bad region',
        maxResults: 99,
        timeoutMs: 100,
        searxngBaseUrl: ' https://s.example.com ',
      }),
    ).toEqual({
      provider: 'searxng',
      region: 'zh-CN',
      maxResults: 10,
      timeoutMs: 2000,
      searxngBaseUrl: 'https://s.example.com',
    });
  });

  it('rejects invalid search queries before any network request', async () => {
    await expect(
      searchWeb({ query: '   ' }, resolveSearchSettings({})),
    ).rejects.toMatchObject({ code: 'PLUGIN_PARAM_INVALID' });
    await expect(
      searchWeb({ query: 'x'.repeat(301) }, resolveSearchSettings({})),
    ).rejects.toMatchObject({ code: 'PLUGIN_PARAM_INVALID' });
  });
});

import { describe, expect, it, vi } from 'vitest';
import { LIMITS, createAppError, createDefaultAppSettings } from '@deskbuddy/core';
import type {
  MemoryEntry,
  MemoryPort,
  PluginContext,
  PluginHostServices,
} from '@deskbuddy/types';
import memoryPluginDefault, { memoryPlugin } from '../src/index';
import pluginJson from '../plugin.json';

function makeEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: 'mem_1',
    category: 'preference',
    content: '喜欢清淡口味',
    tags: ['饮食'],
    sourceSessionId: 'sess_1',
    createdAt: 1_000,
    updatedAt: 1_000,
    writable: true,
    ...overrides,
  };
}

function makeMemoryStub() {
  const remember = vi.fn<MemoryPort['remember']>();
  const recall = vi.fn<MemoryPort['recall']>();
  const forget = vi.fn<MemoryPort['forget']>();
  const list = vi.fn<MemoryPort['list']>();
  const clear = vi.fn<MemoryPort['clear']>();
  const port: MemoryPort = { remember, recall, forget, list, clear };
  return { port, remember, recall, forget, list, clear };
}

function makeServices(memory: MemoryPort = makeMemoryStub().port): PluginHostServices {
  return {
    getAppSettings: () => createDefaultAppSettings(),
    getAuthorizedDirs: () => [],
    openFile: async () => false,
    openFolder: async () => false,
    summarize: async () => '',
    suggestPetState: () => undefined,
    confirm: async () => ({ approved: true }),
    memory,
    paths: {
      userDataDir: '/tmp/userData',
      notesDir: '/tmp/userData/notes',
      todoDir: '/tmp/userData/todo',
      memoryDir: '/tmp/userData/memory',
      logsDir: '/tmp/userData/logs',
    },
    now: () => 1_700_000_000_000,
  };
}

function makeContextFromServices(
  services: PluginHostServices,
  overrides: Partial<PluginContext> = {},
): PluginContext {
  return {
    pluginId: 'memory',
    pluginSettings: {},
    appSettings: createDefaultAppSettings(),
    authorizedDirs: [],
    services,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...overrides,
  };
}

function makeContext(
  memory: MemoryPort = makeMemoryStub().port,
  overrides: Partial<PluginContext> = {},
): PluginContext {
  return makeContextFromServices(makeServices(memory), overrides);
}

function makeContextWithBrokenMemory(broken: unknown): PluginContext {
  const services = { ...makeServices(), memory: broken } as unknown as PluginHostServices;
  return makeContextFromServices(services);
}

describe('memory plugin manifest', () => {
  it('exports plugin and default and matches plugin.json', () => {
    expect(memoryPluginDefault).toBe(memoryPlugin);
    expect(memoryPlugin.manifest).toEqual(pluginJson);
    expect(memoryPlugin.manifest.id).toBe('memory');
    expect(memoryPlugin.manifest.name).toBe('本地记忆');
    expect(memoryPlugin.manifest.version).toBe('0.1.0');
    expect(memoryPlugin.manifest.permissions).toEqual([]);
    expect(memoryPlugin.manifest.cards).toEqual(['memory', 'memory-list']);
    expect(memoryPlugin.manifest.tools.map((tool) => tool.name)).toEqual([
      'remember_fact',
      'recall_memory',
      'forget_memory',
      'list_memories',
    ]);
  });

  it('marks remember_fact as requiring confirmation with exact copy and writable categories', () => {
    const rememberTool = memoryPlugin.manifest.tools.find((tool) => tool.name === 'remember_fact');
    expect(rememberTool?.requiresConfirmation).toBe(true);
    expect(rememberTool?.confirmationTitle).toBe('写入本地记忆');
    expect(rememberTool?.confirmationMessage).toBe('允许把这条内容保存为长期记忆吗？');
    expect(rememberTool?.parameters.required).toEqual(['category', 'content']);
    expect(rememberTool?.parameters.additionalProperties).toBe(false);
    expect(rememberTool?.parameters.properties?.category?.enum).toEqual(['preference', 'fact']);

    for (const name of ['recall_memory', 'forget_memory', 'list_memories']) {
      const tool = memoryPlugin.manifest.tools.find((item) => item.name === name);
      expect(tool?.requiresConfirmation).toBeUndefined();
    }
  });
});

describe('remember_fact', () => {
  it('calls memory.remember without allowPersonalityWrite and returns entry data', async () => {
    const mem = makeMemoryStub();
    const longContent = `  ${'记'.repeat(30)}  `;
    const entry = makeEntry({ id: 'mem_42', content: '记'.repeat(30), tags: ['偏好'] });
    mem.remember.mockResolvedValue(entry);
    const ctx = makeContext(mem.port, { sessionId: 'sess_42' });

    const result = await memoryPlugin.execute(
      'remember_fact',
      { category: 'preference', content: longContent, tags: ['偏好'] },
      ctx,
    );

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('remember_fact');
    expect(result.cardType).toBe('memory');
    expect(result.state).toEqual({ state: 'success', emotion: 'happy' });
    expect(result.message).toBe(`已记住：${'记'.repeat(24)}`);
    expect(result.data).toEqual({ memoryId: 'mem_42', entry });

    expect(mem.remember).toHaveBeenCalledTimes(1);
    const input = mem.remember.mock.calls[0]?.[0];
    expect(input).toStrictEqual({
      category: 'preference',
      content: '记'.repeat(30),
      tags: ['偏好'],
      sourceSessionId: 'sess_42',
    });
    expect(Object.prototype.hasOwnProperty.call(input, 'allowPersonalityWrite')).toBe(false);
    expect(Object.keys(input ?? {})).not.toContain('allowPersonalityWrite');
  });

  it('omits tags when not provided and never sends allowPersonalityWrite', async () => {
    const mem = makeMemoryStub();
    const entry = makeEntry({ id: 'mem_fact', category: 'fact', content: '每周五开例会', tags: [] });
    mem.remember.mockResolvedValue(entry);
    const ctx = makeContext(mem.port);

    const result = await memoryPlugin.execute(
      'remember_fact',
      { category: 'fact', content: '每周五开例会' },
      ctx,
    );

    expect(result.ok).toBe(true);
    expect(result.message).toBe('已记住：每周五开例会');
    const input = mem.remember.mock.calls[0]?.[0];
    expect(input).toStrictEqual({
      category: 'fact',
      content: '每周五开例会',
      sourceSessionId: undefined,
    });
    expect(Object.prototype.hasOwnProperty.call(input, 'tags')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(input, 'allowPersonalityWrite')).toBe(false);
  });

  it('rejects personality category with PERMISSION_DENIED before calling the service', async () => {
    const mem = makeMemoryStub();
    const ctx = makeContext(mem.port);
    const result = await memoryPlugin.execute(
      'remember_fact',
      { category: 'personality', content: '你是一个温柔的助手' },
      ctx,
    );
    expect(result.ok).toBe(false);
    expect(result.tool).toBe('remember_fact');
    expect(result.error?.code).toBe('PERMISSION_DENIED');
    expect(result.message).toBe('人格设定只读，无法通过对话写入');
    expect(result.data).toBeNull();
    expect(mem.remember).not.toHaveBeenCalled();
  });

  it('rejects invalid category, empty content and invalid tags without calling the service', async () => {
    const invalidCases: unknown[] = [
      { category: 'other', content: '内容' },
      { content: '内容' },
      { category: 'fact', content: '' },
      { category: 'fact', content: '   ' },
      { category: 'fact', content: 42 },
      { category: 'fact' },
      { category: 'fact', content: '内容', tags: '偏好' },
      { category: 'fact', content: '内容', tags: [1, 2] },
      { category: 'fact', content: '内容', tags: null },
    ];
    for (const args of invalidCases) {
      const mem = makeMemoryStub();
      const ctx = makeContext(mem.port);
      const result = await memoryPlugin.execute('remember_fact', args, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.data).toBeNull();
      expect(mem.remember).not.toHaveBeenCalled();
    }
  });

  it('maps plain service errors by message and preserves coded errors', async () => {
    const cases: Array<{ error: unknown; code: string; message?: string }> = [
      { error: new Error('记忆内容不能为空'), code: 'PLUGIN_PARAM_INVALID' },
      { error: new Error('记忆内容不能超过 500 个字符'), code: 'PLUGIN_PARAM_INVALID' },
      { error: new Error('非法记忆分类'), code: 'PLUGIN_PARAM_INVALID' },
      { error: new Error('参数无效'), code: 'PLUGIN_PARAM_INVALID' },
      {
        error: new Error('人格设定为只读，请在设置页手动修改'),
        code: 'PERMISSION_DENIED',
        message: '人格设定为只读，请在设置页手动修改',
      },
      {
        error: new Error('记忆条目已达上限'),
        code: 'PLUGIN_FAILED',
        message: '记忆条目已达上限',
      },
      {
        error: createAppError('MEMORY_NOT_FOUND', '条目不存在'),
        code: 'MEMORY_NOT_FOUND',
        message: '条目不存在',
      },
      {
        error: createAppError('PERMISSION_DENIED', '不可写'),
        code: 'PERMISSION_DENIED',
        message: '不可写',
      },
    ];
    for (const { error, code, message } of cases) {
      const mem = makeMemoryStub();
      mem.remember.mockRejectedValue(error);
      const ctx = makeContext(mem.port);
      const result = await memoryPlugin.execute(
        'remember_fact',
        { category: 'preference', content: '内容' },
        ctx,
      );
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe(code);
      expect(result.data).toBeNull();
      if (message !== undefined) expect(result.message).toBe(message);
    }
  });

  it('fails when the memory service is missing or returns an invalid entry', async () => {
    const base = makeMemoryStub().port;
    for (const broken of [
      null,
      undefined,
      {},
      { ...base, remember: undefined },
      { ...base, remember: null },
    ]) {
      const ctx = makeContextWithBrokenMemory(broken);
      const result = await memoryPlugin.execute(
        'remember_fact',
        { category: 'fact', content: '内容' },
        ctx,
      );
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_FAILED');
      expect(result.message).toBe('宿主未提供本地记忆服务');
      expect(result.data).toBeNull();
    }

    const mem = makeMemoryStub();
    mem.remember.mockResolvedValue(null as unknown as MemoryEntry);
    const invalid = await memoryPlugin.execute(
      'remember_fact',
      { category: 'fact', content: '内容' },
      makeContext(mem.port),
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.error?.code).toBe('PLUGIN_FAILED');
    expect(invalid.message).toBe('记忆服务返回了无效结果');
  });
});

describe('recall_memory', () => {
  it('forwards categories, limit and maxChars and returns matched entries', async () => {
    const mem = makeMemoryStub();
    const entries = [
      makeEntry({ id: 'mem_a', content: '喜欢猫' }),
      makeEntry({ id: 'mem_b', category: 'fact', content: '家里养了一只猫' }),
    ];
    mem.recall.mockResolvedValue(entries);
    const ctx = makeContext(mem.port);

    const result = await memoryPlugin.execute(
      'recall_memory',
      { query: '猫', categories: ['preference', 'fact'], limit: 10 },
      ctx,
    );

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('recall_memory');
    expect(result.cardType).toBe('memory-list');
    expect(result.state).toEqual({ state: 'success', emotion: 'neutral' });
    expect(result.message).toBe('找到 2 条相关记忆');
    expect(result.data).toEqual({ entries });
    expect(mem.recall).toHaveBeenCalledTimes(1);
    expect(mem.recall).toHaveBeenCalledWith('猫', {
      categories: ['preference', 'fact'],
      limit: 10,
      maxChars: LIMITS.memoryInjectChars,
    });
  });

  it('uses default limit, maxChars and reports empty results', async () => {
    const mem = makeMemoryStub();
    mem.recall.mockResolvedValue([]);
    const ctx = makeContext(mem.port);

    const result = await memoryPlugin.execute('recall_memory', { query: '茶' }, ctx);

    expect(result.ok).toBe(true);
    expect(result.cardType).toBe('memory-list');
    expect(result.state).toEqual({ state: 'success', emotion: 'neutral' });
    expect(result.message).toBe('没有找到相关记忆');
    expect(result.data).toEqual({ entries: [] });
    expect(mem.recall).toHaveBeenCalledTimes(1);
    const call = mem.recall.mock.calls[0];
    expect(call?.[0]).toBe('茶');
    expect(call?.[1]).toStrictEqual({
      categories: undefined,
      limit: LIMITS.memoryInjectCount,
      maxChars: LIMITS.memoryInjectChars,
    });
  });

  it('clamps limit into 1..20', async () => {
    const cases: Array<[number, number]> = [
      [0, 1],
      [-5, 1],
      [100, 20],
      [1, 1],
      [20, 20],
      [3.4, 3],
      [3.6, 4],
    ];
    for (const [input, expected] of cases) {
      const mem = makeMemoryStub();
      mem.recall.mockResolvedValue([]);
      const ctx = makeContext(mem.port);
      const result = await memoryPlugin.execute(
        'recall_memory',
        { query: '茶', limit: input },
        ctx,
      );
      expect(result.ok).toBe(true);
      expect(mem.recall.mock.calls[0]?.[1]).toStrictEqual({
        categories: undefined,
        limit: expected,
        maxChars: LIMITS.memoryInjectChars,
      });
    }
  });

  it('rejects invalid query, categories and limit without calling the service', async () => {
    const invalidCases: unknown[] = [
      {},
      { query: 42 },
      { query: '茶', categories: 'preference' },
      { query: '茶', categories: ['other'] },
      { query: '茶', categories: [123] },
      { query: '茶', categories: null },
      { query: '茶', limit: '5' },
      { query: '茶', limit: Number.NaN },
      { query: '茶', limit: Number.POSITIVE_INFINITY },
      { query: '茶', limit: null },
    ];
    for (const args of invalidCases) {
      const mem = makeMemoryStub();
      const ctx = makeContext(mem.port);
      const result = await memoryPlugin.execute('recall_memory', args, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.data).toBeNull();
      expect(mem.recall).not.toHaveBeenCalled();
    }
  });

  it('treats non-array results as empty and maps service errors', async () => {
    const nonArray = makeMemoryStub();
    nonArray.recall.mockResolvedValue(null as unknown as MemoryEntry[]);
    const empty = await memoryPlugin.execute(
      'recall_memory',
      { query: '茶' },
      makeContext(nonArray.port),
    );
    expect(empty.ok).toBe(true);
    expect(empty.data).toEqual({ entries: [] });
    expect(empty.message).toBe('没有找到相关记忆');

    const failing = makeMemoryStub();
    failing.recall.mockRejectedValue(new Error('检索失败'));
    const failed = await memoryPlugin.execute(
      'recall_memory',
      { query: '茶' },
      makeContext(failing.port),
    );
    expect(failed.ok).toBe(false);
    expect(failed.error?.code).toBe('PLUGIN_FAILED');
    expect(failed.message).toBe('检索失败');

    const base = makeMemoryStub().port;
    const broken = { ...base, recall: undefined } as unknown as MemoryPort;
    const missing = await memoryPlugin.execute(
      'recall_memory',
      { query: '茶' },
      makeContext(broken),
    );
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_FAILED');
    expect(missing.message).toBe('宿主未提供本地记忆服务');
  });
});

describe('forget_memory', () => {
  it('forgets an entry and returns calm success data', async () => {
    const mem = makeMemoryStub();
    mem.forget.mockResolvedValue(true);
    const ctx = makeContext(mem.port);

    const result = await memoryPlugin.execute('forget_memory', { memoryId: '  mem_1  ' }, ctx);

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('forget_memory');
    expect(result.data).toEqual({ forgotten: true, memoryId: 'mem_1' });
    expect(result.message).toBe('已忘记这条记忆');
    expect(result.cardType).toBe('memory');
    expect(result.state).toEqual({ state: 'success', emotion: 'calm' });
    expect(mem.forget).toHaveBeenCalledTimes(1);
    expect(mem.forget).toHaveBeenCalledWith('mem_1');
    expect(mem.list).not.toHaveBeenCalled();
  });

  it('returns PERMISSION_DENIED when the target is a personality entry', async () => {
    const mem = makeMemoryStub();
    const personality = makeEntry({
      id: 'mem_personality',
      category: 'personality',
      content: '温柔体贴',
      writable: false,
    });
    mem.forget.mockResolvedValue(false);
    mem.list.mockResolvedValue([personality, makeEntry()]);
    const ctx = makeContext(mem.port);

    const result = await memoryPlugin.execute(
      'forget_memory',
      { memoryId: 'mem_personality' },
      ctx,
    );

    expect(result.ok).toBe(false);
    expect(result.tool).toBe('forget_memory');
    expect(result.error?.code).toBe('PERMISSION_DENIED');
    expect(result.message).toBe('人格设定只读，无法通过对话遗忘');
    expect(result.data).toBeNull();
    expect(mem.forget).toHaveBeenCalledWith('mem_personality');
    expect(mem.list).toHaveBeenCalledTimes(1);
    expect(mem.list).toHaveBeenCalledWith();
  });

  it('returns MEMORY_NOT_FOUND when the entry does not exist', async () => {
    const mem = makeMemoryStub();
    mem.forget.mockResolvedValue(false);
    mem.list.mockResolvedValue([makeEntry({ id: 'mem_other' })]);
    const unknown = await memoryPlugin.execute(
      'forget_memory',
      { memoryId: 'mem_missing' },
      makeContext(mem.port),
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe('MEMORY_NOT_FOUND');
    expect(unknown.message).toBe('未找到对应的记忆条目');
    expect(unknown.data).toBeNull();
    expect(mem.list).toHaveBeenCalledTimes(1);

    // 存在但服务返回 false 的非人格条目同样视为未找到
    const nonPersonality = makeMemoryStub();
    nonPersonality.forget.mockResolvedValue(false);
    nonPersonality.list.mockResolvedValue([makeEntry({ id: 'mem_pref' })]);
    const stillThere = await memoryPlugin.execute(
      'forget_memory',
      { memoryId: 'mem_pref' },
      makeContext(nonPersonality.port),
    );
    expect(stillThere.ok).toBe(false);
    expect(stillThere.error?.code).toBe('MEMORY_NOT_FOUND');
  });

  it('rejects empty memoryId without calling the service', async () => {
    for (const memoryId of ['', '   ', undefined, 42]) {
      const mem = makeMemoryStub();
      const result = await memoryPlugin.execute('forget_memory', { memoryId }, makeContext(mem.port));
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.message).toBe('缺少记忆条目 ID');
      expect(result.data).toBeNull();
      expect(mem.forget).not.toHaveBeenCalled();
    }
  });

  it('maps thrown service errors and missing services', async () => {
    const readOnly = makeMemoryStub();
    readOnly.forget.mockRejectedValue(new Error('人格设定为只读，请在设置页手动修改'));
    const denied = await memoryPlugin.execute(
      'forget_memory',
      { memoryId: 'mem_1' },
      makeContext(readOnly.port),
    );
    expect(denied.ok).toBe(false);
    expect(denied.error?.code).toBe('PERMISSION_DENIED');
    expect(denied.message).toBe('人格设定为只读，请在设置页手动修改');

    const brokenStore = makeMemoryStub();
    brokenStore.forget.mockRejectedValue(new Error('存储损坏'));
    const failed = await memoryPlugin.execute(
      'forget_memory',
      { memoryId: 'mem_1' },
      makeContext(brokenStore.port),
    );
    expect(failed.ok).toBe(false);
    expect(failed.error?.code).toBe('PLUGIN_FAILED');
    expect(failed.message).toBe('存储损坏');

    const listFails = makeMemoryStub();
    listFails.forget.mockResolvedValue(false);
    listFails.list.mockRejectedValue(new Error('读取失败'));
    const listError = await memoryPlugin.execute(
      'forget_memory',
      { memoryId: 'mem_1' },
      makeContext(listFails.port),
    );
    expect(listError.ok).toBe(false);
    expect(listError.error?.code).toBe('PLUGIN_FAILED');
    expect(listError.message).toBe('读取失败');

    const base = makeMemoryStub().port;
    const noForget = await memoryPlugin.execute(
      'forget_memory',
      { memoryId: 'mem_1' },
      makeContext({ ...base, forget: undefined } as unknown as MemoryPort),
    );
    expect(noForget.ok).toBe(false);
    expect(noForget.error?.code).toBe('PLUGIN_FAILED');
    expect(noForget.message).toBe('宿主未提供本地记忆服务');

    const noList = makeMemoryStub();
    noList.forget.mockResolvedValue(false);
    const noListResult = await memoryPlugin.execute(
      'forget_memory',
      { memoryId: 'mem_1' },
      makeContext({ ...noList.port, list: undefined } as unknown as MemoryPort),
    );
    expect(noListResult.ok).toBe(false);
    expect(noListResult.error?.code).toBe('PLUGIN_FAILED');
    expect(noListResult.message).toBe('宿主未提供本地记忆服务');
  });
});

describe('list_memories', () => {
  it('lists all entries or filters by category', async () => {
    const entries = [
      makeEntry({ id: 'mem_1', category: 'fact', content: '每周五开例会' }),
      makeEntry({ id: 'mem_2', category: 'fact', content: '常用深色主题' }),
    ];
    const mem = makeMemoryStub();
    mem.list.mockResolvedValue(entries);
    const ctx = makeContext(mem.port);

    const filtered = await memoryPlugin.execute('list_memories', { category: 'fact' }, ctx);
    expect(filtered.ok).toBe(true);
    expect(filtered.tool).toBe('list_memories');
    expect(filtered.cardType).toBe('memory-list');
    expect(filtered.state).toEqual({ state: 'success', emotion: 'neutral' });
    expect(filtered.message).toBe('当前共有 2 条记忆');
    expect(filtered.data).toEqual({ entries });
    expect(mem.list).toHaveBeenCalledTimes(1);
    expect(mem.list).toHaveBeenCalledWith('fact');

    mem.list.mockResolvedValue([]);
    const all = await memoryPlugin.execute('list_memories', {}, ctx);
    expect(all.ok).toBe(true);
    expect(all.message).toBe('当前共有 0 条记忆');
    expect(all.data).toEqual({ entries: [] });
    expect(mem.list).toHaveBeenCalledTimes(2);
    expect(mem.list).toHaveBeenLastCalledWith(undefined);
  });

  it('rejects invalid category without calling the service', async () => {
    for (const category of ['other', '', 1, null, ['fact']]) {
      const mem = makeMemoryStub();
      const result = await memoryPlugin.execute(
        'list_memories',
        { category },
        makeContext(mem.port),
      );
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.message).toBe('记忆分类不合法');
      expect(result.data).toBeNull();
      expect(mem.list).not.toHaveBeenCalled();
    }
  });

  it('maps service errors, non-array results and missing services', async () => {
    const failing = makeMemoryStub();
    failing.list.mockRejectedValue(new Error('磁盘读取失败'));
    const failed = await memoryPlugin.execute('list_memories', {}, makeContext(failing.port));
    expect(failed.ok).toBe(false);
    expect(failed.error?.code).toBe('PLUGIN_FAILED');
    expect(failed.message).toBe('磁盘读取失败');

    const nonArray = makeMemoryStub();
    nonArray.list.mockResolvedValue(null as unknown as MemoryEntry[]);
    const empty = await memoryPlugin.execute('list_memories', {}, makeContext(nonArray.port));
    expect(empty.ok).toBe(true);
    expect(empty.data).toEqual({ entries: [] });
    expect(empty.message).toBe('当前共有 0 条记忆');

    const base = makeMemoryStub().port;
    const missing = await memoryPlugin.execute(
      'list_memories',
      {},
      makeContext({ ...base, list: undefined } as unknown as MemoryPort),
    );
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_FAILED');
    expect(missing.message).toBe('宿主未提供本地记忆服务');
  });
});

describe('privacy mode', () => {
  function makePrivacyContext(memory: MemoryPort, privacyMode: boolean): PluginContext {
    const appSettings = createDefaultAppSettings();
    appSettings.privacy = { ...appSettings.privacy, privacyMode };
    return makeContextFromServices(makeServices(memory), { appSettings });
  }

  it('rejects recall_memory and list_memories with PERMISSION_DENIED without reading memories', async () => {
    const mem = makeMemoryStub();
    mem.recall.mockResolvedValue([makeEntry({ content: '隐私模式下不应读取' })]);
    mem.list.mockResolvedValue([makeEntry({ content: '隐私模式下不应读取' })]);
    const ctx = makePrivacyContext(mem.port, true);

    const recallResult = await memoryPlugin.execute('recall_memory', { query: '猫' }, ctx);
    expect(recallResult.ok).toBe(false);
    expect(recallResult.tool).toBe('recall_memory');
    expect(recallResult.data).toBeNull();
    expect(recallResult.error?.code).toBe('PERMISSION_DENIED');
    expect(recallResult.error?.message).toBe('隐私模式下不可读取或上传记忆');
    expect(recallResult.error?.retriable).toBe(false);
    expect(recallResult.message).toBe('隐私模式下不可读取或上传记忆');
    expect(mem.recall).not.toHaveBeenCalled();

    const listResult = await memoryPlugin.execute('list_memories', {}, ctx);
    expect(listResult.ok).toBe(false);
    expect(listResult.tool).toBe('list_memories');
    expect(listResult.data).toBeNull();
    expect(listResult.error?.code).toBe('PERMISSION_DENIED');
    expect(listResult.error?.message).toBe('隐私模式下不可读取或上传记忆');
    expect(listResult.error?.retriable).toBe(false);
    expect(listResult.message).toBe('隐私模式下不可读取或上传记忆');
    expect(mem.list).not.toHaveBeenCalled();
  });

  it('rejects recall/list before argument validation and still allows remember_fact', async () => {
    const mem = makeMemoryStub();
    mem.remember.mockResolvedValue(makeEntry({ id: 'mem_ok', category: 'fact' }));
    const ctx = makePrivacyContext(mem.port, true);

    const invalidRecall = await memoryPlugin.execute('recall_memory', {}, ctx);
    expect(invalidRecall.ok).toBe(false);
    expect(invalidRecall.error?.code).toBe('PERMISSION_DENIED');
    expect(mem.recall).not.toHaveBeenCalled();

    const badCategory = await memoryPlugin.execute('list_memories', { category: 42 }, ctx);
    expect(badCategory.ok).toBe(false);
    expect(badCategory.error?.code).toBe('PERMISSION_DENIED');
    expect(mem.list).not.toHaveBeenCalled();

    const remembered = await memoryPlugin.execute(
      'remember_fact',
      { category: 'fact', content: '隐私模式下仍可写入' },
      ctx,
    );
    expect(remembered.ok).toBe(true);
    expect(mem.remember).toHaveBeenCalledTimes(1);
  });

  it('allows recall_memory and list_memories when privacy mode is off', async () => {
    const mem = makeMemoryStub();
    mem.recall.mockResolvedValue([makeEntry()]);
    mem.list.mockResolvedValue([makeEntry()]);
    const ctx = makePrivacyContext(mem.port, false);

    const recallResult = await memoryPlugin.execute('recall_memory', { query: '猫' }, ctx);
    expect(recallResult.ok).toBe(true);
    expect(mem.recall).toHaveBeenCalledTimes(1);

    const listResult = await memoryPlugin.execute('list_memories', {}, ctx);
    expect(listResult.ok).toBe(true);
    expect(mem.list).toHaveBeenCalledTimes(1);
  });
});

describe('common guards', () => {
  it('returns PLUGIN_PARAM_INVALID for unknown tools and non-object args', async () => {
    const mem = makeMemoryStub();
    const ctx = makeContext(mem.port);

    const unknown = await memoryPlugin.execute('clear_memories', {}, ctx);
    expect(unknown.ok).toBe(false);
    expect(unknown.tool).toBe('clear_memories');
    expect(unknown.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(unknown.data).toBeNull();

    for (const args of [42, 'fact', ['fact'], true]) {
      const result = await memoryPlugin.execute('remember_fact', args, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.message).toBe('工具参数必须是对象');
      expect(result.data).toBeNull();
    }

    expect(mem.remember).not.toHaveBeenCalled();
    expect(mem.recall).not.toHaveBeenCalled();
    expect(mem.forget).not.toHaveBeenCalled();
    expect(mem.list).not.toHaveBeenCalled();
  });

  it('returns CHAT_CANCELLED when signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const mem = makeMemoryStub();
    const ctx = makeContext(mem.port, { signal: controller.signal });
    const calls: Array<[string, unknown]> = [
      ['remember_fact', { category: 'fact', content: '内容' }],
      ['recall_memory', { query: '内容' }],
      ['forget_memory', { memoryId: 'mem_1' }],
      ['list_memories', {}],
    ];
    for (const [tool, args] of calls) {
      const result = await memoryPlugin.execute(tool, args, ctx);
      expect(result.ok).toBe(false);
      expect(result.tool).toBe(tool);
      expect(result.error?.code).toBe('CHAT_CANCELLED');
      expect(result.data).toBeNull();
    }
    expect(mem.remember).not.toHaveBeenCalled();
    expect(mem.recall).not.toHaveBeenCalled();
    expect(mem.forget).not.toHaveBeenCalled();
    expect(mem.list).not.toHaveBeenCalled();
  });
});

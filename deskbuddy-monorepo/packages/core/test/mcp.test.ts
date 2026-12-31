import { describe, expect, it } from 'vitest';
import {
  MCP_LIMITS,
  assignMcpToolNames,
  createMcpServerId,
  describeMcpServer,
  mergeMcpServerPatch,
  mcpPluginId,
  normalizeMcpInputSchema,
  normalizeMcpServerInput,
  normalizeStoredMcpServer,
  parseMcpArgsText,
  parseMcpEnvText,
  parseMcpHeadersText,
  sanitizeMcpToolName,
} from '../src/mcp';
import { BuddyError } from '../src/errors';

const NOW = 1_700_000_000_000;

function makeStored(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'yunxiao',
    name: '阿里云云效',
    description: '云效 MCP',
    enabled: true,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'alibabacloud-devops-mcp-server'],
    env: { YUNXIAO_ACCESS_TOKEN: 'token-value' },
    autoApprove: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('normalizeMcpServerInput', () => {
  it('归一化 stdio 配置并填充默认值', () => {
    const result = normalizeMcpServerInput({
      name: '  阿里云云效  ',
      command: 'npx',
      args: ['-y', 'alibabacloud-devops-mcp-server'],
      env: { YUNXIAO_ACCESS_TOKEN: 'abc' },
    });
    expect(result).toEqual({
      name: '阿里云云效',
      description: '',
      enabled: true,
      transport: 'stdio',
      autoApprove: false,
      command: 'npx',
      args: ['-y', 'alibabacloud-devops-mcp-server'],
      env: { YUNXIAO_ACCESS_TOKEN: 'abc' },
    });
  });

  it('归一化 http 配置并校验地址', () => {
    const result = normalizeMcpServerInput({
      name: '远程服务',
      transport: 'http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer x' },
      autoApprove: true,
      timeoutMs: 30000,
      enabled: false,
    });
    expect(result.transport).toBe('http');
    expect(result.url).toBe('https://example.com/mcp');
    expect(result.headers).toEqual({ Authorization: 'Bearer x' });
    expect(result.autoApprove).toBe(true);
    expect(result.timeoutMs).toBe(30000);
    expect(result.enabled).toBe(false);
    expect(() => normalizeMcpServerInput({ name: 'x', transport: 'http', url: 'ftp://a' })).toThrow(
      BuddyError,
    );
    expect(() => normalizeMcpServerInput({ name: 'x', transport: 'http' })).toThrow(/url/);
  });

  it('拒绝非法输入', () => {
    expect(() => normalizeMcpServerInput(null)).toThrow(/必须是对象/);
    expect(() => normalizeMcpServerInput({ name: '' })).toThrow(/name/);
    expect(() => normalizeMcpServerInput({ name: 'a', transport: 'stdio' })).toThrow(/command/);
    expect(() => normalizeMcpServerInput({ name: 'a', transport: 'ws' })).toThrow(/transport/);
    expect(() => normalizeMcpServerInput({ name: 'a', command: 'node', args: [1] })).toThrow(
      /args/,
    );
    expect(() =>
      normalizeMcpServerInput({ name: 'a', command: 'node', env: { K: 1 } }),
    ).toThrow(/env/);
    expect(() =>
      normalizeMcpServerInput({ name: 'a', command: 'node', timeoutMs: 10 }),
    ).toThrow(/timeoutMs/);
    expect(() =>
      normalizeMcpServerInput({ name: 'x'.repeat(MCP_LIMITS.nameMaxChars + 1), command: 'node' }),
    ).toThrow(/name/);
  });

  it('空 env/args 归一化为省略', () => {
    const result = normalizeMcpServerInput({ name: 'a', command: 'node', args: [], env: {} });
    expect(result.args).toBeUndefined();
    expect(result.env).toBeUndefined();
  });
});

describe('mergeMcpServerPatch', () => {
  const current = normalizeStoredMcpServer(makeStored(), NOW);
  if (!current) throw new Error('fixture invalid');

  it('仅更新指定字段并保留其余字段', () => {
    const merged = mergeMcpServerPatch(current, { autoApprove: true, description: '新描述' });
    expect(merged.autoApprove).toBe(true);
    expect(merged.description).toBe('新描述');
    expect(merged.command).toBe('npx');
    expect(merged.env).toEqual({ YUNXIAO_ACCESS_TOKEN: 'token-value' });
    expect(merged.transport).toBe('stdio');
  });

  it('切换 transport 时丢弃旧连接方式字段', () => {
    const merged = mergeMcpServerPatch(current, {
      transport: 'http',
      url: 'https://example.com/mcp',
    });
    expect(merged.transport).toBe('http');
    expect(merged.command).toBeUndefined();
    expect(merged.args).toBeUndefined();
    expect(merged.env).toBeUndefined();
    expect(merged.url).toBe('https://example.com/mcp');
  });

  it('非对象补丁抛错', () => {
    expect(() => mergeMcpServerPatch(current, 'x')).toThrow(/更新内容/);
  });
});

describe('createMcpServerId', () => {
  it('由名称生成 slug 并避免冲突', () => {
    expect(createMcpServerId('Yunxiao', [])).toBe('yunxiao');
    expect(createMcpServerId('阿里云云效', [])).toBe('server');
    expect(createMcpServerId('My Server', ['my-server'])).toBe('my-server-2');
    expect(createMcpServerId('a'.repeat(40), [])).toHaveLength(MCP_LIMITS.serverIdMaxChars);
    expect(createMcpServerId('A', Array.from({ length: 30 }, (_, i) => (i === 0 ? 'a' : `a-${i + 1}`)))).toBe(
      'a-31',
    );
    expect(mcpPluginId('yunxiao')).toBe('mcp-yunxiao');
  });
});

describe('normalizeStoredMcpServer', () => {
  it('容错归一化已存配置', () => {
    const stored = normalizeStoredMcpServer(makeStored(), NOW);
    expect(stored?.id).toBe('yunxiao');
    expect(stored?.createdAt).toBe(NOW);
    expect(normalizeStoredMcpServer({ ...makeStored(), id: 'Bad_ID' }, NOW)).toBeNull();
    expect(normalizeStoredMcpServer({ ...makeStored(), command: '' }, NOW)).toBeNull();
    expect(normalizeStoredMcpServer(null, NOW)).toBeNull();
  });

  it('缺失时间戳时回退到当前时间', () => {
    const raw = makeStored();
    delete raw.createdAt;
    delete raw.updatedAt;
    const stored = normalizeStoredMcpServer(raw, NOW);
    expect(stored?.createdAt).toBe(NOW);
    expect(stored?.updatedAt).toBe(NOW);
  });
});

describe('tool 名称分配', () => {
  it('生成带服务器前缀的合法名称并去重截断', () => {
    expect(sanitizeMcpToolName('yunxiao', 'list_workitems')).toBe('mcp__yunxiao__list_workitems');
    expect(sanitizeMcpToolName('yunxiao', 'a.b/c d')).toBe('mcp__yunxiao__a_b_c_d');
    const longName = 'x'.repeat(100);
    expect(sanitizeMcpToolName('yunxiao', longName).length).toBeLessThanOrEqual(64);

    const assigned = assignMcpToolNames('yunxiao', [
      { name: 'get.item' },
      { name: 'get/item' },
      { name: 'get item' },
    ]);
    expect(assigned.map((item) => item.original)).toEqual(['get.item', 'get/item', 'get item']);
    const exposed = assigned.map((item) => item.exposed);
    expect(new Set(exposed).size).toBe(3);
    expect(exposed[0]).toBe('mcp__yunxiao__get_item');
    expect(exposed[1]).toBe('mcp__yunxiao__get_item_2');
    expect(exposed[2]).toBe('mcp__yunxiao__get_item_3');
    for (const name of exposed) {
      expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    }
  });

  it('超长名称去重后仍不超过 64 字符', () => {
    const assigned = assignMcpToolNames('a-very-long-server-id-xx', [
      { name: 'y'.repeat(80) },
      { name: 'y'.repeat(80) },
    ]);
    for (const item of assigned) {
      expect(item.exposed.length).toBeLessThanOrEqual(64);
    }
    expect(new Set(assigned.map((item) => item.exposed)).size).toBe(2);
  });
});

describe('normalizeMcpInputSchema', () => {
  it('保证根为 object 并过滤非法 required', () => {
    expect(normalizeMcpInputSchema(null)).toEqual({ type: 'object', properties: {} });
    const schema = normalizeMcpInputSchema({
      type: 'string',
      properties: { query: { type: 'string' } },
      required: ['query', 1, null],
      $schema: 'http://json-schema.org/draft-07/schema#',
    });
    expect(schema.type).toBe('object');
    expect(schema.properties).toEqual({ query: { type: 'string' } });
    expect(schema.required).toEqual(['query']);
    const noRequired = normalizeMcpInputSchema({ type: 'object', required: 'x' });
    expect(noRequired.required).toBeUndefined();
  });

  it('限制过深或过大的 schema', () => {
    let deep: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 40; i += 1) deep = { type: 'object', properties: { next: deep } };
    const result = normalizeMcpInputSchema(deep);
    expect(result.type).toBe('object');
    expect(() => JSON.stringify(result)).not.toThrow();
    const wide = normalizeMcpInputSchema({
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 300 }, (_, i) => [`p${i}`, { type: 'string' }]),
      ),
    });
    expect(Object.keys(wide.properties ?? {}).length).toBeLessThanOrEqual(120);
  });
});

describe('表单解析与描述', () => {
  it('解析 args/env/headers 文本', () => {
    expect(parseMcpArgsText('-y\n\n alibabacloud-devops-mcp-server \n')).toEqual([
      '-y',
      'alibabacloud-devops-mcp-server',
    ]);
    expect(parseMcpEnvText('A=1\n# comment\nB=x=y\n\nbad')).toEqual({ A: '1', B: 'x=y' });
    expect(parseMcpHeadersText('Authorization: Bearer x\nX-Test: a:b')).toEqual({
      Authorization: 'Bearer x',
      'X-Test': 'a:b',
    });
  });

  it('描述服务器仅包含命令或地址', () => {
    const stored = normalizeStoredMcpServer(makeStored(), NOW);
    if (!stored) throw new Error('fixture invalid');
    expect(describeMcpServer(stored)).toBe('npx -y alibabacloud-devops-mcp-server');
    expect(describeMcpServer({ ...stored, transport: 'http', url: 'https://a/mcp' })).toBe(
      'https://a/mcp',
    );
  });
});

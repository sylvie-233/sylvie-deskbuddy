import type {
  BondState,
  BubbleKind,
  BubbleMessage,
  ErrorCode,
  PluginResult,
} from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  BOND_LEVEL_LABELS,
  PLUGIN_PERMISSION_LABELS,
  bondLevelLabel,
  bubbleLabel,
  buildSettingsDraft,
  errorMessageForCode,
  fileExtensionLabel,
  formatDateTime,
  formatDuration,
  formatFileSize,
  pluginPermissionLabel,
  resolveCardKind,
  visibleBubbles,
} from '../src';

function bubble(id: string, overrides: Partial<BubbleMessage> = {}): BubbleMessage {
  return { id, text: `文本 ${id}`, kind: 'line', at: 0, ...overrides };
}

function okResult(
  tool: string,
  data: unknown,
  extra: Partial<PluginResult> = {},
): PluginResult {
  return { ok: true, tool, data, message: 'ok', ...extra };
}

describe('bubble helpers', () => {
  it('maps every bubble kind to a Chinese label', () => {
    expect(bubbleLabel('line')).toBe('台词');
    expect(bubbleLabel('process')).toBe('进行中');
    expect(bubbleLabel('confirm')).toBe('等待确认');
    expect(bubbleLabel('error')).toBe('错误');
    expect(bubbleLabel('system')).toBe('系统');
  });

  it('falls back to 台词 for unknown kinds', () => {
    expect(bubbleLabel('unknown' as BubbleKind)).toBe('台词');
  });

  it('returns the latest N bubbles in original order', () => {
    const list = [bubble('a'), bubble('b'), bubble('c'), bubble('d')];
    expect(visibleBubbles(list, 2).map((item) => item.id)).toEqual(['c', 'd']);
    expect(visibleBubbles(list).map((item) => item.id)).toEqual(['b', 'c', 'd']);
  });

  it('handles zero, negative, fractional and invalid limits', () => {
    const list = [bubble('a'), bubble('b'), bubble('c'), bubble('d')];
    expect(visibleBubbles(list, 0)).toEqual([]);
    expect(visibleBubbles(list, -3)).toEqual([]);
    expect(visibleBubbles(list, 2.9).map((item) => item.id)).toEqual(['c', 'd']);
    expect(visibleBubbles(list, Number.NaN).map((item) => item.id)).toEqual(['b', 'c', 'd']);
    expect(visibleBubbles(list, Number.POSITIVE_INFINITY).length).toBe(3);
    expect(visibleBubbles(list, 10).length).toBe(4);
  });

  it('does not mutate input and tolerates bad arrays', () => {
    const list = [bubble('a'), bubble('b')];
    const result = visibleBubbles(list, 1);
    expect(result).toHaveLength(1);
    expect(list).toHaveLength(2);
    const dirty = [null, bubble('ok'), undefined] as unknown as BubbleMessage[];
    expect(visibleBubbles(dirty).map((item) => item.id)).toEqual(['ok']);
    expect(visibleBubbles(null as unknown as BubbleMessage[])).toEqual([]);
  });
});

describe('errorMessageForCode', () => {
  const expected: Array<[ErrorCode, string]> = [
    ['AUTH_INVALID_KEY', 'API Key 无效，请到设置中检查'],
    ['AUTH_NETWORK', '网络连接失败，请检查网络或 Base URL'],
    ['AUTH_RATE_LIMIT', '请求过于频繁，请稍后再试'],
    ['AUTH_QUOTA', '模型额度不足，请检查账户余额'],
    ['PERMISSION_DENIED', '操作被拒绝或未授权'],
    ['PLUGIN_DISABLED', '对应插件已禁用'],
    ['PLUGIN_PARAM_INVALID', '工具参数不合法'],
    ['PLUGIN_FAILED', '插件执行失败'],
    ['DOC_UNSUPPORTED', '暂不支持该文档类型'],
    ['DOC_PARSE_FAILED', '文档解析失败'],
    ['MEMORY_NOT_FOUND', '未找到对应记忆'],
    ['CHAT_CANCELLED', '已取消'],
    ['INTERNAL_ERROR', '发生内部错误'],
  ];

  it('maps all 13 error codes to Chinese hints', () => {
    for (const [code, hint] of expected) {
      expect(errorMessageForCode(code)).toBe(hint);
    }
  });

  it('falls back to internal error for unknown codes', () => {
    expect(errorMessageForCode('NOT_A_REAL_CODE' as ErrorCode)).toBe('发生内部错误');
  });
});

describe('formatFileSize', () => {
  it('formats bytes, KB, MB, GB and TB', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1023)).toBe('1023 B');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(1024 * 1024)).toBe('1.0 MB');
    expect(formatFileSize(2.5 * 1024 * 1024 * 1024)).toBe('2.5 GB');
    expect(formatFileSize(5 * 1024 * 1024 * 1024 * 1024)).toBe('5.0 TB');
  });

  it('falls back to 0 B for invalid input', () => {
    expect(formatFileSize(-1)).toBe('0 B');
    expect(formatFileSize(Number.NaN)).toBe('0 B');
    expect(formatFileSize(Number.POSITIVE_INFINITY)).toBe('0 B');
  });
});

describe('formatDateTime', () => {
  it('formats a local timestamp as YYYY-MM-DD HH:mm', () => {
    const ts = new Date(2026, 0, 2, 3, 4, 5).getTime();
    expect(formatDateTime(ts)).toBe('2026-01-02 03:04');
    const pm = new Date(2026, 11, 31, 23, 59).getTime();
    expect(formatDateTime(pm)).toBe('2026-12-31 23:59');
  });

  it('returns a dash for invalid timestamps', () => {
    expect(formatDateTime(Number.NaN)).toBe('—');
    expect(formatDateTime(Number.POSITIVE_INFINITY)).toBe('—');
    expect(formatDateTime('oops' as unknown as number)).toBe('—');
  });
});

describe('fileExtensionLabel', () => {
  it('normalizes extensions into uppercase badges', () => {
    expect(fileExtensionLabel('pdf')).toBe('PDF');
    expect(fileExtensionLabel('.docx')).toBe('DOCX');
    expect(fileExtensionLabel('  .Md  ')).toBe('MD');
    expect(fileExtensionLabel('tar.gz')).toBe('TAR.GZ');
  });

  it('falls back to 文件 for empty input', () => {
    expect(fileExtensionLabel('')).toBe('文件');
    expect(fileExtensionLabel('   ')).toBe('文件');
    expect(fileExtensionLabel('...')).toBe('文件');
    expect(fileExtensionLabel(undefined as unknown as string)).toBe('文件');
  });
});

describe('formatDuration', () => {
  it('formats milliseconds, seconds, minutes and hours', () => {
    expect(formatDuration(0)).toBe('0 毫秒');
    expect(formatDuration(-5)).toBe('0 毫秒');
    expect(formatDuration(Number.NaN)).toBe('0 毫秒');
    expect(formatDuration(420)).toBe('420 毫秒');
    expect(formatDuration(1000)).toBe('1.0 秒');
    expect(formatDuration(1500)).toBe('1.5 秒');
    expect(formatDuration(60_000)).toBe('1 分 0 秒');
    expect(formatDuration(125_000)).toBe('2 分 5 秒');
    expect(formatDuration(3_600_000)).toBe('1 小时 0 分');
    expect(formatDuration(3_720_000)).toBe('1 小时 2 分');
  });
});

describe('resolveCardKind', () => {
  it('returns error for failed or missing results', () => {
    expect(resolveCardKind('file', 'search_files', okResult('search_files', {}, { ok: false }))).toBe(
      'error',
    );
    expect(resolveCardKind('file', 'search_files', null as unknown as PluginResult)).toBe('error');
  });

  it('honors explicit cardType first', () => {
    expect(resolveCardKind('anything', 'anything', okResult('x', {}, { cardType: 'todo-list' }))).toBe(
      'todo-list',
    );
    expect(
      resolveCardKind('anything', 'search_files', okResult('x', {}, { cardType: 'directory_list' })),
    ).toBe('directory-list');
    expect(
      resolveCardKind('anything', 'x', okResult('x', { summary: 's' }, { cardType: 'summary' })),
    ).toBe('document-summary');
    expect(resolveCardKind('anything', 'x', okResult('x', {}, { cardType: 'summary' }))).toBe(
      'generic',
    );
  });

  it('infers from tool names', () => {
    expect(resolveCardKind('', 'search_files', okResult('search_files', { files: [] }))).toBe(
      'file-list',
    );
    expect(resolveCardKind('', 'list_directory', okResult('list_directory', { entries: [] }))).toBe(
      'directory-list',
    );
    expect(
      resolveCardKind('', 'summarize_document', okResult('summarize_document', { summary: '摘要' })),
    ).toBe('document-summary');
    expect(
      resolveCardKind('', 'read_document', okResult('read_document', { text: '原文' })),
    ).toBe('generic');
    expect(resolveCardKind('', 'create_note', okResult('create_note', { notePath: 'a.md' }))).toBe(
      'note',
    );
    expect(resolveCardKind('', 'list_notes', okResult('list_notes', { notes: [] }))).toBe(
      'note-list',
    );
    expect(resolveCardKind('', 'create_todo', okResult('create_todo', { todoId: 't1' }))).toBe(
      'todo',
    );
    expect(resolveCardKind('', 'list_todos', okResult('list_todos', { items: [] }))).toBe(
      'todo-list',
    );
    expect(resolveCardKind('', 'complete_todo', okResult('complete_todo', { todoId: 't1' }))).toBe(
      'todo',
    );
    expect(resolveCardKind('', 'recall_memory', okResult('recall_memory', { entries: [] }))).toBe(
      'memory-list',
    );
    expect(
      resolveCardKind(
        '',
        'remember_fact',
        okResult('remember_fact', { category: 'fact', content: '喜欢猫' }),
      ),
    ).toBe('memory');
  });

  it('falls back to plugin id and data shape heuristics', () => {
    expect(
      resolveCardKind('file-plugin', 'open_file', okResult('open_file', { files: [] })),
    ).toBe('file-list');
    expect(
      resolveCardKind('note-plugin', 'save', okResult('save', { notes: [{ name: 'a', path: 'a.md' }] })),
    ).toBe('note-list');
    expect(
      resolveCardKind('todo-plugin', 'save', okResult('save', { items: [] })),
    ).toBe('todo-list');
    expect(
      resolveCardKind('memory-plugin', 'save', okResult('save', { entries: [] })),
    ).toBe('memory-list');
    expect(
      resolveCardKind('custom', 'run', okResult('run', { todoId: 't-1' })),
    ).toBe('todo');
    expect(
      resolveCardKind('custom', 'run', okResult('run', { notePath: 'notes/a.md' })),
    ).toBe('note');
    expect(
      resolveCardKind('custom', 'run', okResult('run', { category: 'fact', content: 'x' })),
    ).toBe('memory');
    expect(resolveCardKind('custom', 'run', okResult('run', { foo: 'bar' }))).toBe('generic');
    expect(resolveCardKind('custom', 'run', okResult('run', null))).toBe('generic');
  });
});

describe('settings helpers', () => {
  it('labels every plugin permission in Chinese', () => {
    const expected: Record<keyof typeof PLUGIN_PERMISSION_LABELS, string> = {
      'fs:read': '读取授权文件',
      'fs:write': '写入本地数据',
      'fs:open-external': '调用系统打开',
      'llm:summarize': '调用模型摘要',
      'speech:access': '语音能力',
      'pet:expression': '角色表现建议',
      'network:custom': '自定义网络',
    };
    for (const [key, label] of Object.entries(expected)) {
      expect(PLUGIN_PERMISSION_LABELS[key as keyof typeof PLUGIN_PERMISSION_LABELS]).toBe(label);
      expect(pluginPermissionLabel(key as keyof typeof PLUGIN_PERMISSION_LABELS)).toBe(label);
    }
    expect(pluginPermissionLabel('unknown:perm' as keyof typeof PLUGIN_PERMISSION_LABELS)).toBe(
      'unknown:perm',
    );
  });

  it('labels every bond level in Chinese', () => {
    const expected: Record<BondState['level'], string> = {
      stranger: '陌生',
      familiar: '熟悉',
      trusted: '信赖',
      close: '亲近',
    };
    for (const [key, label] of Object.entries(expected)) {
      expect(BOND_LEVEL_LABELS[key as BondState['level']]).toBe(label);
      expect(bondLevelLabel(key as BondState['level'])).toBe(label);
    }
    expect(bondLevelLabel('nope' as BondState['level'])).toBe('陌生');
  });

  it('builds a complete draft from partial snapshots', () => {
    const draft = buildSettingsDraft({
      settings: {
        model: {
          provider: 'openai-compatible',
          baseUrl: 'https://example.com/v1',
          model: 'my-model',
          temperature: 1.2,
          maxOutputTokens: 4096,
        },
        speech: { asrEnabled: false, ttsEnabled: true },
        personality: { name: '小助手', persona: '温柔', greeting: '你好' },
        privacy: { privacyMode: true, uploadDocumentConfirmed: false },
        authorizedDirs: ['C:/Docs', 123 as unknown as string],
      },
      apiKeyConfigured: true,
    });
    expect(draft.model.baseUrl).toBe('https://example.com/v1');
    expect(draft.model.model).toBe('my-model');
    expect(draft.model.temperature).toBe(1.2);
    expect(draft.model).not.toHaveProperty('apiKey');
    expect(draft.speech.asrEnabled).toBe(false);
    expect(draft.speech.ttsEnabled).toBe(true);
    expect(draft.speech.rate).toBe(1);
    expect(draft.personality.name).toBe('小助手');
    expect(draft.privacy.privacyMode).toBe(true);
    expect(draft.authorizedDirs).toEqual(['C:/Docs']);
  });

  it('falls back to defaults for null snapshots', () => {
    const draft = buildSettingsDraft(null);
    expect(draft.model.baseUrl.length).toBeGreaterThan(0);
    expect(draft.model.temperature).toBe(0.7);
    expect(draft.authorizedDirs).toEqual([]);
    expect(draft.personality.name).toBe('Sylvie');
  });
});

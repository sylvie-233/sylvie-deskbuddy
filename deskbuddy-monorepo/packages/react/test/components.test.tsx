import type {
  AppError,
  BubbleMessage,
  ChatMessage,
  ConfirmRequest,
  FileSearchData,
  MemoryEntry,
  PluginResult,
  TodoListData,
} from '@deskbuddy/types';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  BubbleLayer,
  ChatIcon,
  ChatPanel,
  CheckIcon,
  CloseIcon,
  ConfirmDialog,
  DirectoryListCard,
  FileIcon,
  FileResultCard,
  FolderIcon,
  GenericResultCard,
  HideIcon,
  isBubbleAutoExpirable,
  resolveBubbleDisplayText,
  MemoryCard,
  MicIcon,
  MicOffIcon,
  NoteCard,
  NoteListCard,
  PetToolbar,
  PlusIcon,
  SendIcon,
  SettingsIcon,
  SparkleIcon,
  StopIcon,
  SummaryCard,
  Toast,
  ToastStack,
  TodoCard,
  ToolResultCard,
  TrashIcon,
} from '../src';
import { resolveCardKind } from '../src/cards';

const noop = () => undefined;

function bubble(id: string, overrides: Partial<BubbleMessage> = {}): BubbleMessage {
  return { id, text: `气泡 ${id}`, kind: 'line', at: 0, ...overrides };
}

function message(
  id: string,
  role: ChatMessage['role'],
  content: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id, role, content, createdAt: 0, ...extra };
}

function toolResult(tool: string, data: unknown, extra: Partial<PluginResult> = {}): PluginResult {
  return { ok: true, tool, data, message: '执行成功', ...extra };
}

const error: AppError = {
  code: 'AUTH_NETWORK',
  message: '请求超时，请稍后再试',
  retriable: true,
};

const fileData: FileSearchData = {
  files: [
    {
      name: 'report.pdf',
      path: 'C:/Docs/report.pdf',
      extension: 'pdf',
      size: 2048,
      modifiedAt: new Date(2026, 0, 2, 3, 4).getTime(),
      isDirectory: false,
    },
    {
      name: 'notes.md',
      path: 'C:/Docs/notes.md',
      extension: '.md',
      size: 512,
      modifiedAt: 0,
      isDirectory: false,
    },
  ],
  total: 5,
  truncated: true,
};

const memoryEntries: MemoryEntry[] = [
  {
    id: 'm1',
    category: 'preference',
    content: '喜欢喝少糖的奶茶',
    tags: ['饮品'],
    createdAt: 0,
    updatedAt: 0,
    writable: true,
  },
  {
    id: 'm2',
    category: 'personality',
    content: '性格温柔活泼',
    tags: [],
    createdAt: 0,
    updatedAt: 0,
    writable: false,
  },
];

const confirmRequest: ConfirmRequest = {
  id: 'req-1',
  pluginId: 'document-summary',
  pluginName: '文档摘要',
  tool: 'summarize_document',
  title: '允许上传文档正文吗？',
  message: '摘要需要将文档正文发送给云端模型。',
  details: { 文件名: 'report.pdf', 大小: '2.0 KB' },
  rememberable: true,
};

describe('icons', () => {
  const icons = [
    ['ChatIcon', ChatIcon],
    ['MicIcon', MicIcon],
    ['MicOffIcon', MicOffIcon],
    ['SettingsIcon', SettingsIcon],
    ['SendIcon', SendIcon],
    ['StopIcon', StopIcon],
    ['FolderIcon', FolderIcon],
    ['FileIcon', FileIcon],
    ['CloseIcon', CloseIcon],
    ['TrashIcon', TrashIcon],
    ['CheckIcon', CheckIcon],
    ['PlusIcon', PlusIcon],
    ['HideIcon', HideIcon],
    ['SparkleIcon', SparkleIcon],
  ] as const;

  it('renders 14 inline SVG icons without external images', () => {
    expect(icons).toHaveLength(14);
    for (const [, Icon] of icons) {
      const html = renderToStaticMarkup(<Icon />);
      expect(html).toContain('<svg');
      expect(html).toContain('viewBox="0 0 24 24"');
      expect(html).toContain('stroke="currentColor"');
      expect(html).toContain('width="18"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).not.toContain('<img');
      expect(html).not.toContain('<image');
      expect(html).not.toContain('href=');
    }
  });

  it('supports size, className, strokeWidth and accessible titles', () => {
    const html = renderToStaticMarkup(
      <ChatIcon size={24} className="custom" strokeWidth={2} title="聊天" />,
    );
    expect(html).toContain('width="24"');
    expect(html).toContain('height="24"');
    expect(html).toContain('db-icon custom');
    expect(html).toContain('stroke-width="2"');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="聊天"');
    expect(html).toContain('<title>聊天</title>');
    expect(html).not.toContain('aria-hidden');
  });
});

describe('BubbleLayer', () => {
  it('renders the latest bubbles with kind-specific classes and labels', () => {
    const bubbles = [
      bubble('a'),
      bubble('b', { kind: 'process' }),
      bubble('c', { kind: 'confirm', text: '要确认一下吗？' }),
      bubble('d', { kind: 'error', text: '出错了' }),
    ];
    const html = renderToStaticMarkup(<BubbleLayer bubbles={bubbles} maxVisible={2} />);
    expect(html).toContain('db-bubble-layer');
    expect(html).toContain('data-bubble-count="2"');
    expect(html).not.toContain('气泡 a');
    expect(html).not.toContain('气泡 b');
    expect(html).toContain('要确认一下吗？');
    expect(html).toContain('出错了');
    expect(html).toContain('db-bubble--confirm');
    expect(html).toContain('db-bubble--error');
    expect(html).toContain('等待确认');
    expect(html).toContain('错误');
    expect(html).toContain('aria-live="polite"');
  });

  it('renders all five kinds with their Chinese labels', () => {
    const kinds: BubbleMessage['kind'][] = ['line', 'process', 'confirm', 'error', 'system'];
    const html = renderToStaticMarkup(
      <BubbleLayer bubbles={kinds.map((kind, index) => bubble(String(index), { kind }))} maxVisible={5} />,
    );
    for (const kind of kinds) expect(html).toContain(`db-bubble--${kind}`);
    for (const label of ['台词', '进行中', '等待确认', '错误', '系统']) {
      expect(html).toContain(label);
    }
  });

  it('returns nothing when disabled or empty', () => {
    expect(renderToStaticMarkup(<BubbleLayer bubbles={[bubble('a')]} enabled={false} />)).toBe('');
    expect(renderToStaticMarkup(<BubbleLayer bubbles={[]} />)).toBe('');
    expect(
      renderToStaticMarkup(<BubbleLayer bubbles={[bubble('a'), bubble('b')]} maxVisible={0} />),
    ).toBe('');
  });

  it('shows a streaming cursor and clamps opacity', () => {
    const html = renderToStaticMarkup(
      <BubbleLayer
        bubbles={[bubble('a', { streaming: true, text: '正在说' })]}
        opacity={2}
        className="extra"
      />,
    );
    expect(html).toContain('正在说');
    expect(html).toContain('db-bubble__cursor');
    expect(html).toContain('extra');
    expect(html).toContain('opacity:1');

    const low = renderToStaticMarkup(<BubbleLayer bubbles={[bubble('a')]} opacity={-1} />);
    expect(low).toContain('opacity:0');
  });

  it('语音播报期间（pinned）的气泡不计入自动过期，结束后恢复计时', () => {
    expect(isBubbleAutoExpirable(bubble('a'))).toBe(true);
    expect(isBubbleAutoExpirable(bubble('a', { pinned: true }))).toBe(false);
    expect(isBubbleAutoExpirable(bubble('a', { streaming: true }))).toBe(false);
    expect(isBubbleAutoExpirable(bubble('a', { streaming: false, pinned: false }))).toBe(true);
  });

  it('跟随语音逐字显示：只渲染已显示字符，并保持光标与不自动过期', () => {
    const revealing = bubble('a', { text: '你好世界', revealing: true, revealChars: 2 });
    expect(resolveBubbleDisplayText(revealing)).toBe('你好');
    const html = renderToStaticMarkup(<BubbleLayer bubbles={[revealing]} />);
    expect(html).toContain('db-bubble--revealing');
    expect(html).toContain('data-revealing="true"');
    expect(html).toContain('你好');
    expect(html).not.toContain('你好世界');
    expect(html).toContain('db-bubble__cursor');
    expect(isBubbleAutoExpirable(revealing)).toBe(false);
    expect(isBubbleAutoExpirable(bubble('a', { revealing: false, revealChars: 0 }))).toBe(true);
  });

  it('逐字显示的字符数会被裁剪；完成后按完整文本展示', () => {
    expect(
      resolveBubbleDisplayText(bubble('a', { text: '完整台词', revealing: true, revealChars: 99 })),
    ).toBe('完整台词');
    expect(
      resolveBubbleDisplayText(bubble('a', { text: '完整台词', revealing: true, revealChars: -5 })),
    ).toBe('');
    expect(
      resolveBubbleDisplayText(
        bubble('a', { text: '完整台词', revealing: true, revealChars: Number.NaN }),
      ),
    ).toBe('');
    expect(
      resolveBubbleDisplayText(bubble('a', { text: '完整台词', revealing: false, revealChars: 1 })),
    ).toBe('完整台词');
    expect(
      resolveBubbleDisplayText(bubble('a', { text: '完整台词', revealChars: 1 })),
    ).toBe('完整台词');
    // 不切开 emoji 等代理对
    expect(
      resolveBubbleDisplayText(bubble('a', { text: '好的呀😊', revealing: true, revealChars: 4 })),
    ).toBe('好的呀');
    expect(
      resolveBubbleDisplayText(bubble('a', { text: '好的呀😊', revealing: true, revealChars: 5 })),
    ).toBe('好的呀😊');

    const waiting = renderToStaticMarkup(
      <BubbleLayer bubbles={[bubble('a', { text: '完整台词', revealing: true, revealChars: 0 })]} />,
    );
    expect(waiting).toContain('data-revealing="true"');
    expect(waiting).toContain('…');
    expect(waiting).not.toContain('完整台词');

    const done = renderToStaticMarkup(
      <BubbleLayer
        bubbles={[bubble('a', { text: '完整台词', revealing: false, revealChars: 1 })]}
      />,
    );
    expect(done).toContain('完整台词');
    expect(done).not.toContain('db-bubble--revealing');
    expect(done).not.toContain('db-bubble__cursor');
  });
});

describe('ChatPanel', () => {
  const baseProps = {
    messages: [] as ChatMessage[],
    streaming: false,
    input: '',
    onInputChange: noop,
    onSend: noop,
    onCancel: noop,
  };

  it('renders the empty state and default title', () => {
    const html = renderToStaticMarkup(<ChatPanel {...baseProps} />);
    expect(html).toContain('aria-label="聊天面板"');
    expect(html).toContain('新对话');
    expect(html).toContain('今天想聊点什么？');
    expect(html).toContain('发送');
    expect(html).not.toContain('db-chat__error');
  });

  it('renders messages for all roles with labels', () => {
    const html = renderToStaticMarkup(
      <ChatPanel
        {...baseProps}
        sessionTitle="找文件"
        messages={[
          message('1', 'user', '帮我找一下报告'),
          message('2', 'assistant', '好的，我来找找看'),
          message('3', 'tool', '搜索完成', { toolName: 'search_files' }),
          message('4', 'system', '会话已恢复'),
        ]}
      />,
    );
    expect(html).toContain('找文件');
    expect(html).toContain('db-chat__msg--user');
    expect(html).toContain('db-chat__msg--assistant');
    expect(html).toContain('db-chat__msg--tool');
    expect(html).toContain('db-chat__msg--system');
    expect(html).toContain('帮我找一下报告');
    expect(html).toContain('好的，我来找找看');
    expect(html).toContain('工具 · search_files');
    expect(html).toContain('会话已恢复');
    expect(html).not.toContain('今天想聊点什么？');
  });

  it('renders a streaming bubble with cursor and stop button', () => {
    const html = renderToStaticMarkup(
      <ChatPanel {...baseProps} streaming streamingText="正在整理" />,
    );
    expect(html).toContain('db-chat__msg--streaming');
    expect(html).toContain('data-streaming="true"');
    expect(html).toContain('正在整理');
    expect(html).toContain('db-chat__cursor');
    expect(html).toContain('停止生成');
    expect(html).not.toContain('db-chat__send');
  });

  it('falls back to a thinking placeholder when streaming text is empty', () => {
    const html = renderToStaticMarkup(<ChatPanel {...baseProps} streaming />);
    expect(html).toContain('正在思考…');
    expect(html).toContain('db-chat__cursor');
  });

  it('renders the error banner with code, hint, message and actions', () => {
    const html = renderToStaticMarkup(
      <ChatPanel {...baseProps} error={error} onRetry={noop} onDismissError={noop} />,
    );
    expect(html).toContain('db-chat__error');
    expect(html).toContain('role="alert"');
    expect(html).toContain('AUTH_NETWORK');
    expect(html).toContain('网络连接失败，请检查网络或 Base URL');
    expect(html).toContain('请求超时，请稍后再试');
    expect(html).toContain('重试');
    expect(html).toContain('关闭');
  });

  it('hides the duplicate error message and disables actions without callbacks', () => {
    const html = renderToStaticMarkup(
      <ChatPanel
        {...baseProps}
        error={{ code: 'AUTH_RATE_LIMIT', message: '请求过于频繁，请稍后再试', retriable: true }}
      />,
    );
    expect(html).toContain('请求过于频繁，请稍后再试');
    expect(html).not.toContain('db-chat__error-message');
    expect(html).toContain('db-chat__error-actions');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>重试<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>关闭<\/button>/);
  });

  it('renders the mic button, listening status and new session action', () => {
    const html = renderToStaticMarkup(
      <ChatPanel
        {...baseProps}
        input="你好"
        onToggleMic={noop}
        listening
        onNewSession={noop}
        toolCards={<div className="stub-tool-card">工具卡片</div>}
      />,
    );
    expect(html).toContain('开始新对话');
    expect(html).toContain('db-chat__mic--active');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('正在聆听…');
    expect(html).toContain('db-chat__listening');
    expect(html).toContain('工具卡片');
    expect(html).toContain('你好');
    expect(html).not.toContain('今天想聊点什么？');
  });

  it('disables the mic button when speech recognition is unavailable', () => {
    const html = renderToStaticMarkup(
      <ChatPanel {...baseProps} onToggleMic={noop} micAvailable={false} />,
    );
    expect(html).toContain('db-chat__mic');
    expect(html).toContain('当前环境不支持语音输入');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('db-chat__mic--active');
  });

  it('collapses the composer into a compact bar when idle and expands it when active', () => {
    const idle = renderToStaticMarkup(<ChatPanel {...baseProps} />);
    expect(idle).toContain('db-chat__composer--compact');
    expect(idle).toContain('data-compact="true"');
    expect(idle).toContain('长按 Alt 说话，松开发送');
    expect(idle).toContain('aria-label="消息输入"');

    const withInput = renderToStaticMarkup(<ChatPanel {...baseProps} input="在吗" />);
    expect(withInput).not.toContain('db-chat__composer--compact');
    expect(withInput).toContain('data-compact="false"');

    const listening = renderToStaticMarkup(
      <ChatPanel {...baseProps} listening onToggleMic={noop} />,
    );
    expect(listening).not.toContain('db-chat__composer--compact');
    expect(listening).toContain('正在聆听…');
  });

  it('renders disabled state and custom placeholder', () => {
    const html = renderToStaticMarkup(
      <ChatPanel {...baseProps} disabled placeholder="请稍候" className="custom-chat" />,
    );
    expect(html).toContain('db-chat--disabled');
    expect(html).toContain('custom-chat');
    expect(html).toContain('placeholder="请稍候"');
  });

  it('renders quick actions in the empty state', () => {
    const html = renderToStaticMarkup(
      <ChatPanel
        {...baseProps}
        quickActions={[
          { label: '跳个舞', prompt: '跳个舞' },
          { label: '比个心', prompt: '比个心' },
        ]}
        onQuickAction={noop}
      />,
    );
    expect(html).toContain('db-chat__quick-actions--empty');
    expect(html).toContain('跳个舞');
    expect(html).toContain('比个心');
    expect(html).not.toContain('db-chat__scroll-bottom');
  });

  it('renders quick actions above the composer when messages exist and disables them while streaming', () => {
    const html = renderToStaticMarkup(
      <ChatPanel
        {...baseProps}
        messages={[message('1', 'user', '你好')]}
        streaming
        quickActions={[{ label: '转个圈', prompt: '转个圈' }]}
      />,
    );
    expect(html).not.toContain('db-chat__quick-actions--empty');
    expect(html).toContain('db-chat__quick-actions');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>转个圈<\/button>/);
  });
});

describe('cards', () => {
  it('renders FileResultCard rows, count, truncation hint, query and actions', () => {
    const html = renderToStaticMarkup(
      <FileResultCard
        data={fileData}
        query="report"
        onOpenFile={noop}
        onOpenFolder={noop}
        onSummarize={noop}
      />,
    );
    expect(html).toContain('文件搜索结果');
    expect(html).toContain('共 5 个文件');
    expect(html).toContain('仅展示前 2 条');
    expect(html).toContain('搜索：report');
    expect(html).toContain('report.pdf');
    expect(html).toContain('PDF');
    expect(html).toContain('MD');
    expect(html).toContain('2.0 KB');
    expect(html).toContain('打开');
    expect(html).toContain('所在目录');
    expect(html).toContain('摘要');
  });

  it('omits actions when no callbacks are given and shows the empty state', () => {
    const html = renderToStaticMarkup(
      <FileResultCard data={{ files: [], total: 0, truncated: false }} />,
    );
    expect(html).toContain('没有找到匹配的文件');
    expect(html).not.toContain('db-file-card__actions');

    const noActions = renderToStaticMarkup(<FileResultCard data={fileData} />);
    expect(noActions).not.toContain('db-file-card__actions');
  });

  it('renders DirectoryListCard with directories, files and empty state', () => {
    const html = renderToStaticMarkup(
      <DirectoryListCard
        data={{
          entries: [
            {
              name: '子目录',
              path: 'C:/Docs/子目录',
              extension: '',
              size: 0,
              modifiedAt: 0,
              isDirectory: true,
            },
            {
              name: 'a.txt',
              path: 'C:/Docs/a.txt',
              extension: 'txt',
              size: 10,
              modifiedAt: 0,
              isDirectory: false,
            },
          ],
          path: 'C:/Docs',
          total: 2,
          truncated: false,
        }}
        onOpenFile={noop}
        onOpenFolder={noop}
      />,
    );
    expect(html).toContain('目录内容');
    expect(html).toContain('共 2 项');
    expect(html).toContain('C:/Docs');
    expect(html).toContain('子目录');
    expect(html).toContain('打开目录');
    expect(html).toContain('TXT');

    const empty = renderToStaticMarkup(
      <DirectoryListCard data={{ entries: [], path: 'C:/Empty', total: 0, truncated: false }} />,
    );
    expect(empty).toContain('该目录为空');
  });

  it('renders SummaryCard paragraphs, bullets, truncation hint and save button', () => {
    const html = renderToStaticMarkup(
      <SummaryCard
        data={{
          summary: '这是一段摘要。\n- 要点一\n- 要点二\n结尾补充',
          sourcePath: 'C:/Docs/report.pdf',
          fileName: 'report.pdf',
          truncated: true,
        }}
        onSaveNote={noop}
      />,
    );
    expect(html).toContain('report.pdf');
    expect(html).toContain('文档摘要');
    expect(html).toContain('C:/Docs/report.pdf');
    expect(html).toContain('文档内容已截断，摘要仅基于前部分内容生成');
    expect(html).toContain('这是一段摘要。');
    expect(html).toContain('要点一');
    expect(html).toContain('要点二');
    expect(html).toContain('结尾补充');
    expect(html).toContain('保存为笔记');
    expect(html).not.toContain('disabled=""');
  });

  it('disables saving when no callback, while saving or after saved', () => {
    const noCallback = renderToStaticMarkup(
      <SummaryCard data={{ summary: '内容', sourcePath: 'a.pdf' }} />,
    );
    expect(noCallback).toContain('disabled=""');

    const saving = renderToStaticMarkup(
      <SummaryCard data={{ summary: '内容', sourcePath: 'a.pdf' }} onSaveNote={noop} savingNote />,
    );
    expect(saving).toContain('保存中…');
    expect(saving).toContain('disabled=""');

    const saved = renderToStaticMarkup(
      <SummaryCard data={{ summary: '内容', sourcePath: 'a.pdf' }} onSaveNote={noop} noteSaved />,
    );
    expect(saved).toContain('已保存为笔记');
    expect(saved).toContain('disabled=""');
  });

  it('renders NoteCard and NoteListCard', () => {
    const note = renderToStaticMarkup(
      <NoteCard data={{ notePath: 'C:/Notes/摘要.md', title: '摘要' }} onOpenFolder={noop} />,
    );
    expect(note).toContain('笔记已保存');
    expect(note).toContain('摘要');
    expect(note).toContain('C:/Notes/摘要.md');
    expect(note).toContain('打开所在目录');

    const list = renderToStaticMarkup(
      <NoteListCard
        data={{ notes: [{ name: '摘要.md', path: 'C:/Notes/摘要.md', size: 1024, modifiedAt: 0 }] }}
        onOpenNote={noop}
      />,
    );
    expect(list).toContain('共 1 篇笔记');
    expect(list).toContain('摘要.md');
    expect(list).toContain('打开');

    const empty = renderToStaticMarkup(<NoteListCard data={{ notes: [] }} />);
    expect(empty).toContain('还没有保存的笔记');
  });

  it('renders TodoCard lists with completion badges and delete actions', () => {
    const data: TodoListData = {
      items: [
        {
          id: 't1',
          text: '写周报',
          dueAt: new Date(2026, 4, 6, 12, 0).getTime(),
          done: false,
          createdAt: 0,
          updatedAt: 0,
        },
        { id: 't2', text: '买牛奶', done: true, createdAt: 0, updatedAt: 0 },
      ],
    };
    const html = renderToStaticMarkup(<TodoCard data={data} onToggle={noop} onDelete={noop} />);
    expect(html).toContain('待办事项');
    expect(html).toContain('共 2 项 · 待完成 1 项');
    expect(html).toContain('写周报');
    expect(html).toContain('买牛奶');
    expect(html).toContain('待办');
    expect(html).toContain('已完成');
    expect(html).toContain('截止 2026-05-06 12:00');
    expect(html).toContain('db-todo-card__item--done');
    expect(html).toContain('删除');
  });

  it('renders single TodoData and empty states', () => {
    const single = renderToStaticMarkup(
      <TodoCard
        data={{
          todoId: 't1',
          item: { id: 't1', text: '写周报', done: false, createdAt: 0, updatedAt: 0 },
        }}
      />,
    );
    expect(single).toContain('写周报');

    const created = renderToStaticMarkup(<TodoCard data={{ todoId: 'todo-123' }} />);
    expect(created).toContain('已创建待办');
    expect(created).toContain('todo-123');

    const empty = renderToStaticMarkup(<TodoCard data={{ items: [] }} />);
    expect(empty).toContain('暂无待办事项');
  });

  it('renders MemoryCard entries, fallback JSON and empty state', () => {
    const html = renderToStaticMarkup(<MemoryCard entries={memoryEntries} />);
    expect(html).toContain('相关记忆');
    expect(html).toContain('共 2 条');
    expect(html).toContain('用户偏好');
    expect(html).toContain('人格设定');
    expect(html).toContain('喜欢喝少糖的奶茶');
    expect(html).toContain('#饮品');
    expect(html).toContain('db-badge--memory-preference');
    expect(html).toContain('db-badge--memory-personality');
    expect(html).not.toContain('保存');

    const fallback = renderToStaticMarkup(<MemoryCard data={{ unexpected: true }} />);
    expect(fallback).toContain('db-memory-card__json');
    expect(fallback).toContain('unexpected');

    const empty = renderToStaticMarkup(<MemoryCard />);
    expect(empty).toContain('暂无记忆条目');
  });

  it('renders GenericResultCard success and error variants', () => {
    const generic = renderToStaticMarkup(
      <GenericResultCard title="自定义结果" message="都办好了" ok data={{ count: 2 }} />,
    );
    expect(generic).toContain('自定义结果');
    expect(generic).toContain('成功');
    expect(generic).toContain('都办好了');
    expect(generic).toContain('&quot;count&quot;: 2');

    const failure = renderToStaticMarkup(
      <GenericResultCard
        title="上传失败"
        message="服务器拒绝了请求"
        ok={false}
        error={{
          code: 'DOC_PARSE_FAILED',
          message: '无法解析该文件',
          retriable: false,
          details: { file: 'a.docx' },
        }}
      />,
    );
    expect(failure).toContain('失败');
    expect(failure).toContain('DOC_PARSE_FAILED');
    expect(failure).toContain('文档解析失败');
    expect(failure).toContain('无法解析该文件');
    expect(failure).toContain('a.docx');
  });

  it('dispatches ToolResultCard to each concrete card kind', () => {
    const fileHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="file-search"
        tool="search_files"
        result={toolResult('search_files', fileData)}
        onOpenFile={noop}
      />,
    );
    expect(fileHtml).toContain('data-card-kind="file-list"');
    expect(fileHtml).toContain('db-file-card');
    expect(fileHtml).toContain('report.pdf');

    const dirHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="file-search"
        tool="list_directory"
        result={toolResult('list_directory', {
          entries: [],
          path: 'C:/Docs',
          total: 0,
          truncated: false,
        })}
      />,
    );
    expect(dirHtml).toContain('data-card-kind="directory-list"');
    expect(dirHtml).toContain('db-dir-card');

    const summaryHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="document-summary"
        tool="summarize_document"
        result={toolResult('summarize_document', {
          summary: '摘要内容',
          sourcePath: 'C:/Docs/a.pdf',
        })}
        onSaveNote={noop}
      />,
    );
    expect(summaryHtml).toContain('data-card-kind="document-summary"');
    expect(summaryHtml).toContain('db-summary-card');
    expect(summaryHtml).toContain('保存为笔记');

    const noteHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="note"
        tool="create_note"
        result={toolResult('create_note', { notePath: 'C:/Notes/a.md', title: 'A' })}
      />,
    );
    expect(noteHtml).toContain('data-card-kind="note"');
    expect(noteHtml).toContain('db-note-card');

    const noteListHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="note"
        tool="list_notes"
        result={toolResult('list_notes', {
          notes: [{ name: 'a.md', path: 'C:/Notes/a.md', size: 10, modifiedAt: 0 }],
        })}
      />,
    );
    expect(noteListHtml).toContain('data-card-kind="note-list"');
    expect(noteListHtml).toContain('db-note-list-card');

    const todoHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="todo"
        tool="list_todos"
        result={toolResult('list_todos', {
          items: [{ id: 't1', text: '写周报', done: false, createdAt: 0, updatedAt: 0 }],
        })}
      />,
    );
    expect(todoHtml).toContain('data-card-kind="todo-list"');
    expect(todoHtml).toContain('db-todo-card');
    expect(todoHtml).toContain('写周报');

    const memoryHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="memory"
        tool="recall_memory"
        result={toolResult('recall_memory', { entries: memoryEntries })}
      />,
    );
    expect(memoryHtml).toContain('data-card-kind="memory-list"');
    expect(memoryHtml).toContain('db-memory-card');
    expect(memoryHtml).toContain('喜欢喝少糖的奶茶');
  });

  it('renders web search results and web page cards', () => {
    const searchHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="web-search"
        tool="web_search"
        result={{
          ...toolResult('web_search', {
            query: 'typescript',
            provider: 'bing',
            results: [
              {
                title: 'TypeScript 文档',
                url: 'https://www.typescriptlang.org/docs/',
                snippet: 'JavaScript 的超集',
                source: 'bing',
              },
            ],
          }),
          cardType: 'web-search',
        }}
      />,
    );
    expect(searchHtml).toContain('data-card-kind="web-search"');
    expect(searchHtml).toContain('db-web-search-card');
    expect(searchHtml).toContain('TypeScript 文档');
    expect(searchHtml).toContain('https://www.typescriptlang.org/docs/');
    expect(searchHtml).toContain('JavaScript 的超集');
    expect(searchHtml).toContain('必应');

    const emptySearchHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="web-search"
        tool="web_search"
        result={toolResult('web_search', { query: 'nothing', provider: 'searxng', results: [] })}
      />,
    );
    expect(emptySearchHtml).toContain('data-card-kind="web-search"');
    expect(emptySearchHtml).toContain('SearXNG');
    expect(emptySearchHtml).toContain('没有找到相关结果');

    const pageHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="web-search"
        tool="fetch_url"
        result={{
          ...toolResult('fetch_url', {
            url: 'https://example.com/a',
            finalUrl: 'https://example.com/a',
            title: '示例页面',
            contentType: 'text/html',
            text: '第一段正文',
            truncated: true,
            fetchedAt: Date.UTC(2026, 0, 2, 3, 4),
          }),
          cardType: 'web-page',
        }}
      />,
    );
    expect(pageHtml).toContain('data-card-kind="web-page"');
    expect(pageHtml).toContain('db-web-page-card');
    expect(pageHtml).toContain('示例页面');
    expect(pageHtml).toContain('第一段正文');
    expect(pageHtml).toContain('内容已截断');

    expect(
      resolveCardKind('web-search', 'fetch_url', {
        ok: true,
        tool: 'fetch_url',
        data: { finalUrl: 'https://example.com', text: 'x' },
        message: 'ok',
      }),
    ).toBe('web-page');

    const mcpHtml = renderToStaticMarkup(
      <ToolResultCard
        pluginId="mcp-yunxiao"
        tool="mcp__yunxiao__list_projects"
        result={{
          ...toolResult('mcp__yunxiao__list_projects', {
            serverId: 'yunxiao',
            serverName: '阿里云云效',
            tool: 'list_projects',
            exposedTool: 'mcp__yunxiao__list_projects',
            text: '项目A\n项目B',
            isError: false,
          }),
          cardType: 'mcp-result',
        }}
      />,
    );
    expect(mcpHtml).toContain('data-card-kind="mcp-result"');
    expect(mcpHtml).toContain('db-mcp-card');
    expect(mcpHtml).toContain('阿里云云效');
    expect(mcpHtml).toContain('list_projects');
    expect(mcpHtml).toContain('项目A');
    expect(
      resolveCardKind('mcp-yunxiao', 'mcp__yunxiao__list_projects', {
        ok: true,
        tool: 'mcp__yunxiao__list_projects',
        data: { serverName: '阿里云云效', tool: 'list_projects', text: 'x' },
        message: 'ok',
      }),
    ).toBe('mcp-result');
  });

  it('renders ToolResultCard error and generic fallbacks', () => {
    const failed = renderToStaticMarkup(
      <ToolResultCard
        pluginId="note"
        tool="create_note"
        result={{
          ok: false,
          tool: 'create_note',
          data: null,
          message: '磁盘写入失败',
          error: {
            code: 'PERMISSION_DENIED',
            message: '写入被拒绝',
            retriable: false,
          },
        }}
      />,
    );
    expect(failed).toContain('data-card-kind="error"');
    expect(failed).toContain('db-card--error');
    expect(failed).toContain('create_note 执行失败');
    expect(failed).toContain('PERMISSION_DENIED');
    expect(failed).toContain('操作被拒绝或未授权');

    const malformed = renderToStaticMarkup(
      <ToolResultCard
        pluginId="custom"
        tool="run_custom"
        result={{ ok: false, tool: 'run_custom', data: {}, message: '未知故障' }}
      />,
    );
    expect(malformed).toContain('data-card-kind="error"');
    expect(malformed).toContain('PLUGIN_FAILED');
    expect(malformed).toContain('插件执行失败');

    const generic = renderToStaticMarkup(
      <ToolResultCard
        pluginId="custom"
        tool="run_custom"
        result={toolResult('run_custom', { anything: 1 })}
        onInvokeTool={async () => undefined}
      />,
    );
    expect(generic).toContain('data-card-kind="generic"');
    expect(generic).toContain('工具 · run_custom');
    expect(generic).toContain('执行成功');
  });

  it('passes cardStates through to the summary card', () => {
    const html = renderToStaticMarkup(
      <ToolResultCard
        pluginId="document-summary"
        tool="summarize_document"
        result={toolResult('summarize_document', {
          summary: '摘要内容',
          sourcePath: 'C:/Docs/a.pdf',
        })}
        onSaveNote={noop}
        cardStates={{ savingNote: true, noteSaved: true }}
      />,
    );
    expect(html).toContain('保存中…');
    expect(html).toContain('已保存为笔记');
  });
});

describe('dialogs and toasts', () => {
  it('renders ConfirmDialog with plugin info, details and remember option', () => {
    const html = renderToStaticMarkup(
      <ConfirmDialog request={confirmRequest} onApprove={noop} onReject={noop} />,
    );
    expect(html).toContain('db-dialog-overlay');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('允许上传文档正文吗？');
    expect(html).toContain('来自插件');
    expect(html).toContain('文档摘要');
    expect(html).toContain('summarize_document');
    expect(html).toContain('摘要需要将文档正文发送给云端模型。');
    expect(html).toContain('操作详情');
    expect(html).toContain('文件名');
    expect(html).toContain('report.pdf');
    expect(html).toContain('以后不再提示此操作');
    expect(html).toContain('取消');
    expect(html).toContain('确认');
    expect(html).not.toContain('处理中…');
  });

  it('omits optional dialog parts and reflects busy state', () => {
    expect(renderToStaticMarkup(<ConfirmDialog request={null} onApprove={noop} onReject={noop} />)).toBe(
      '',
    );

    const minimal = renderToStaticMarkup(
      <ConfirmDialog
        request={{
          id: 'req-2',
          pluginId: 'todo',
          pluginName: '待办',
          tool: 'delete_todo',
          title: '',
          message: '',
        }}
        onApprove={noop}
        onReject={noop}
      />,
    );
    expect(minimal).toContain('需要你的确认');
    expect(minimal).toContain('确认要执行此操作吗？');
    expect(minimal).not.toContain('以后不再提示此操作');
    expect(minimal).not.toContain('db-dialog__details');

    const busy = renderToStaticMarkup(
      <ConfirmDialog request={confirmRequest} onApprove={noop} onReject={noop} busy />,
    );
    expect(busy).toContain('处理中…');
    expect(busy).toContain('disabled=""');
  });

  it('renders Toast variants and ToastStack', () => {
    const info = renderToStaticMarkup(<Toast id="t1" text="已复制" />);
    expect(info).toContain('db-toast--info');
    expect(info).toContain('role="status"');
    expect(info).toContain('已复制');
    expect(info).not.toContain('db-toast__close');

    const err = renderToStaticMarkup(
      <Toast id="t2" text="保存失败" kind="error" onDismiss={noop} />,
    );
    expect(err).toContain('db-toast--error');
    expect(err).toContain('role="alert"');
    expect(err).toContain('aria-label="关闭提示"');

    expect(renderToStaticMarkup(<ToastStack toasts={[]} />)).toBe('');

    const stack = renderToStaticMarkup(
      <ToastStack
        toasts={[
          { id: 'a', text: '第一条', kind: 'success' },
          { id: 'b', text: '第二条', kind: 'error' },
        ]}
        onDismiss={noop}
      />,
    );
    expect(stack).toContain('db-toast-stack');
    expect(stack).toContain('第一条');
    expect(stack).toContain('第二条');
    expect(stack).toContain('db-toast--success');
    expect(stack).toContain('db-toast--error');
  });
});

describe('PetToolbar', () => {
  const baseProps = {
    chatOpen: false,
    onToggleChat: noop,
    onOpenSettings: noop,
    onHide: noop,
  };

  it('renders chat, settings and hide buttons', () => {
    const html = renderToStaticMarkup(<PetToolbar {...baseProps} />);
    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-label="角色工具栏"');
    expect(html).toContain('打开聊天');
    expect(html).toContain('打开设置');
    expect(html).toContain('隐藏角色');
    expect(html).not.toContain('开始语音输入');
    expect(html).not.toContain('停止语音播报');
  });

  it('shows active chat, mic and speaking states', () => {
    const html = renderToStaticMarkup(
      <PetToolbar
        {...baseProps}
        chatOpen
        onToggleMic={noop}
        listening
        ttsSpeaking
        onStopSpeaking={noop}
      />,
    );
    expect(html).toContain('收起聊天');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('db-toolbar__btn--active');
    expect(html).toContain('停止语音输入');
    expect(html).toContain('db-toolbar--listening');
    expect(html).toContain('db-toolbar--speaking');
    expect(html).toContain('停止语音播报');
    expect(html).toContain('正在聆听');
    expect(html).toContain('db-sr-only');
  });

  it('disables mic when unavailable and stop when no callback', () => {
    const html = renderToStaticMarkup(
      <PetToolbar {...baseProps} onToggleMic={noop} micAvailable={false} ttsSpeaking />,
    );
    expect(html).toContain('当前环境不支持语音输入');
    expect(html).toContain('停止语音播报');
    expect(html).toContain('disabled=""');
  });

  it('collapses to a single expand button and restores the full toolbar', () => {
    const expanded = renderToStaticMarkup(
      <PetToolbar {...baseProps} onToggleCollapsed={noop} />,
    );
    expect(expanded).toContain('收起工具栏');
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain('打开聊天');

    const collapsed = renderToStaticMarkup(
      <PetToolbar {...baseProps} collapsed onToggleCollapsed={noop} />,
    );
    expect(collapsed).toContain('db-toolbar--collapsed');
    expect(collapsed).toContain('展开工具栏');
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).not.toContain('打开聊天');
    expect(collapsed).not.toContain('打开设置');
    expect(collapsed).not.toContain('隐藏角色');
  });
});

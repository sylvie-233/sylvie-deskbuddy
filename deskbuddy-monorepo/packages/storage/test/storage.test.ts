import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AppSettings,
  AppSettingsWithoutSecrets,
  BondState,
  ChatMessage,
  ChatSession,
  McpServerConfig,
  MemoryEntry,
  PluginCallLog,
  ScheduleItem,
  SessionEvent,
  TodoItem,
} from '@deskbuddy/types';
import { LocalStorage } from '../src/index';
import type { SecretCipher } from '../src/index';

function createMockCipher(available = true): SecretCipher {
  return {
    isAvailable: () => available,
    encrypt: (plaintext) => `enc:${Buffer.from(plaintext, 'utf8').toString('base64')}`,
    decrypt: (ciphertext) => {
      if (!ciphertext.startsWith('enc:')) throw new Error('密文格式非法');
      return Buffer.from(ciphertext.slice('enc:'.length), 'base64').toString('utf8');
    },
  };
}

function makeSettings(overrides: Partial<AppSettingsWithoutSecrets> = {}): AppSettingsWithoutSecrets {
  return {
    model: {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      temperature: 0.7,
      maxOutputTokens: 2048,
    },
    speech: { asrEnabled: false, ttsEnabled: false },
    personality: { name: 'Sylvie', persona: '桌面伙伴', greeting: '你好呀' },
    privacy: { privacyMode: false, uploadDocumentConfirmed: false },
    authorizedDirs: ['/docs/a', '/docs/b'],
    ...overrides,
  };
}

function makeMessage(id: string, role: ChatMessage['role'], content: string, createdAt: number): ChatMessage {
  return { id, role, content, createdAt };
}

function makeSession(id: string, updatedAt: number, messages: ChatMessage[] = []): ChatSession {
  return {
    id,
    title: `会话 ${id}`,
    createdAt: updatedAt - 10,
    updatedAt,
    messageCount: messages.length,
    messages,
  };
}

function makeMemory(id: string, content: string): MemoryEntry {
  return {
    id,
    category: 'preference',
    content,
    tags: ['偏好'],
    createdAt: 100,
    updatedAt: 200,
    writable: true,
  };
}

function makeBond(): BondState {
  return {
    score: 42,
    level: 'familiar',
    metAt: 1000,
    lastActiveAt: 2000,
    lastPromotedAt: 1500,
    interactions: 21,
    romanceEnabled: false,
  };
}

function makeTodo(id: string, text: string, done = false, dueAt?: number): TodoItem {
  return {
    id,
    text,
    done,
    createdAt: 100,
    updatedAt: 200,
    ...(dueAt === undefined ? {} : { dueAt }),
  };
}

function makeSchedule(id: string, title: string): ScheduleItem {
  return {
    id,
    title,
    prompt: `${title}的内容`,
    mode: 'reminder',
    kind: 'interval',
    intervalMinutes: 30,
    enabled: true,
    createdAt: 100,
    updatedAt: 200,
  };
}

function makeLog(at: number, tool: string, ok = true): PluginCallLog {
  return {
    at,
    pluginId: 'file-search',
    tool,
    argsSummary: '{"query":"report"}',
    ok,
    resultSummary: ok ? '命中 2 条' : '',
    durationMs: 12,
  };
}

async function readJsonValue(filePath: string): Promise<unknown> {
  const raw = await readFile(filePath, 'utf8');
  return JSON.parse(raw) as unknown;
}

async function readJsonObject(filePath: string): Promise<Record<string, unknown>> {
  return (await readJsonValue(filePath)) as Record<string, unknown>;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

describe('@deskbuddy/storage', () => {
  let dir: string;
  let storage: LocalStorage;
  let nowValue: number;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'deskbuddy-storage-'));
    nowValue = 1_700_000_000_000;
    storage = new LocalStorage({ userDataDir: dir, cipher: createMockCipher(), now: () => nowValue });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  describe('路径与初始化', () => {
    it('暴露绝对路径并可通过 init 幂等创建全部目录', async () => {
      const paths = storage.paths;
      for (const value of Object.values(paths)) {
        expect(isAbsolute(value)).toBe(true);
      }
      expect(paths.configDir).toBe(join(dir, 'config'));
      expect(paths.notesDir).toBe(join(dir, 'notes'));

      await storage.init();
      await storage.init();
      for (const value of Object.values(paths)) {
        const info = await stat(value);
        expect(info.isDirectory()).toBe(true);
      }
    });

    it('拒绝空的 userDataDir', () => {
      expect(() => new LocalStorage({ userDataDir: '   ' })).toThrow();
    });

    it('userDataPath 解析目录内路径并拒绝越界', () => {
      expect(storage.userDataPath('notes', 'a.md')).toBe(join(dir, 'notes', 'a.md'));
      expect(storage.userDataPath('a', '..', 'b')).toBe(join(dir, 'b'));

      expect(() => storage.userDataPath('..', 'outside.txt')).toThrow();
      expect(() => storage.userDataPath('a', '..', '..', 'outside.txt')).toThrow();
      expect(() => storage.userDataPath(resolve(dir, '..', 'outside.txt'))).toThrow();
      expect(() => storage.userDataPath('bad\0name')).toThrow();
    });

    it('未调用 init 时各写入方法按需懒创建目录', async () => {
      await storage.writeSettings(makeSettings());
      await storage.saveApiKey('sk-lazy');
      await storage.saveSession(makeSession('lazy', 10));
      await storage.appendTraceEvent('lazy', { type: 'system_prompt', payload: 'p', at: 1 });
      await storage.writeMemoryEntries([makeMemory('m1', '喜欢简洁回答')]);
      await storage.writeBond(makeBond());
      await storage.writeNote('懒创建', '正文');
      await storage.writeTodos([makeTodo('t1', '写周报')]);
      await storage.writeSchedules([makeSchedule('s1', '喝水提醒')]);
      await storage.appendPluginCallLog(makeLog(1, 'search_files'));

      for (const sub of ['config', 'sessions', 'traces', 'memory', 'notes', 'todo', 'schedules', 'logs']) {
        const info = await stat(join(dir, sub));
        expect(info.isDirectory()).toBe(true);
      }
    });
  });

  describe('设置与授权目录', () => {
    it('writeSettings/readSettings 往返一致并同步写入授权目录文件', async () => {
      const settings = makeSettings();
      await storage.writeSettings(settings);

      await expect(storage.readSettings()).resolves.toEqual(settings);
      await expect(storage.readAuthorizedDirs()).resolves.toEqual(settings.authorizedDirs);

      const rawSettings = await readJsonObject(join(dir, 'config', 'settings.json'));
      expect(rawSettings.authorizedDirs).toEqual(settings.authorizedDirs);
      const rawDirs = await readJsonValue(join(dir, 'config', 'authorized-dirs.json'));
      expect(rawDirs).toEqual(settings.authorizedDirs);
    });

    it('写入时防御性剥离顶层与 model.apiKey，读取时也不泄露', async () => {
      const base = makeSettings();
      const withSecret = {
        ...base,
        apiKey: 'top-secret',
        model: { ...base.model, apiKey: 'sk-secret' },
      } as unknown as AppSettings;

      await storage.writeSettings(withSecret);
      const rawText = await readFile(join(dir, 'config', 'settings.json'), 'utf8');
      expect(rawText).not.toContain('sk-secret');
      expect(rawText).not.toContain('top-secret');
      expect(rawText).not.toContain('apiKey');

      const read = await storage.readSettings();
      expect(read.model?.apiKey).toBeUndefined();
      expect(read.authorizedDirs).toEqual(base.authorizedDirs);
    });

    it('authorized-dirs.json 为权威来源，覆盖 settings.json 中的旧值', async () => {
      await storage.writeSettings(makeSettings({ authorizedDirs: ['/old/a'] }));
      await storage.writeAuthorizedDirs(['/new/a', '/new/b']);

      await expect(storage.readAuthorizedDirs()).resolves.toEqual(['/new/a', '/new/b']);
      const read = await storage.readSettings();
      expect(read.authorizedDirs).toEqual(['/new/a', '/new/b']);
      // settings.json 中仍保留旧值，但读取以权威文件为准
      const rawSettings = await readJsonObject(join(dir, 'config', 'settings.json'));
      expect(rawSettings.authorizedDirs).toEqual(['/old/a']);
    });

    it('文件缺失或损坏时返回默认值', async () => {
      await expect(storage.readSettings()).resolves.toEqual({});
      await expect(storage.readAuthorizedDirs()).resolves.toEqual([]);

      await storage.init();
      await writeFile(join(dir, 'config', 'settings.json'), '{ 损坏的 json', 'utf8');
      await expect(storage.readSettings()).resolves.toEqual({});

      await writeFile(join(dir, 'config', 'settings.json'), '[]', 'utf8');
      await expect(storage.readSettings()).resolves.toEqual({});
    });

    it('settings 损坏但授权目录文件有效时仍返回授权目录', async () => {
      await storage.init();
      await writeFile(join(dir, 'config', 'settings.json'), 'not-json', 'utf8');
      await writeFile(join(dir, 'config', 'authorized-dirs.json'), JSON.stringify({ dirs: ['/a'] }), 'utf8');

      await expect(storage.readSettings()).resolves.toEqual({ authorizedDirs: ['/a'] });
      await expect(storage.readAuthorizedDirs()).resolves.toEqual(['/a']);
    });

    it('兼容旧版裸数组授权目录文件，且损坏时回退到 settings', async () => {
      await storage.writeSettings(makeSettings({ authorizedDirs: ['/from-settings'] }));
      await writeFile(join(dir, 'config', 'authorized-dirs.json'), JSON.stringify(['/legacy', ' /legacy ', '']), 'utf8');
      await expect(storage.readAuthorizedDirs()).resolves.toEqual(['/legacy']);

      await writeFile(join(dir, 'config', 'authorized-dirs.json'), '{broken', 'utf8');
      await expect(storage.readAuthorizedDirs()).resolves.toEqual(['/from-settings']);
      const read = await storage.readSettings();
      expect(read.authorizedDirs).toEqual(['/from-settings']);
    });

    it('读取手工写入的含 apiKey 设置时剥离密钥', async () => {
      const base = makeSettings();
      const legacy = { ...base, model: { ...base.model, apiKey: 'legacy-secret' } };
      await storage.init();
      await writeFile(join(dir, 'config', 'settings.json'), JSON.stringify(legacy), 'utf8');

      const read = await storage.readSettings();
      expect(read.model?.apiKey).toBeUndefined();
      expect(read.personality?.name).toBe('Sylvie');
    });
  });

  describe('API Key 加密存储', () => {
    it('加密保存、读取并返回脱敏状态', async () => {
      await storage.saveApiKey('sk-test-123');
      const keyPath = join(dir, 'config', 'api-key.enc');
      const raw = await readFile(keyPath, 'utf8');
      expect(raw).not.toContain('sk-test-123');
      expect(raw.startsWith('enc:')).toBe(true);

      await expect(storage.readApiKey()).resolves.toBe('sk-test-123');
      await expect(storage.hasApiKey()).resolves.toBe(true);
    });

    it('未提供加密器或加密不可用时抛出 系统加密不可用', async () => {
      const noCipher = new LocalStorage({ userDataDir: dir });
      await expect(noCipher.saveApiKey('sk-1')).rejects.toThrow('系统加密不可用');
      await expect(noCipher.readApiKey()).resolves.toBeNull();
      await expect(noCipher.hasApiKey()).resolves.toBe(false);

      const unavailable = new LocalStorage({ userDataDir: dir, cipher: createMockCipher(false) });
      await expect(unavailable.saveApiKey('sk-2')).rejects.toThrow('系统加密不可用');
      await expect(unavailable.readApiKey()).resolves.toBeNull();
      await expect(unavailable.hasApiKey()).resolves.toBe(false);
    });

    it('空字符串视为清除；密文损坏或加密不可用时读取返回 null', async () => {
      await storage.saveApiKey('sk-a');
      await storage.saveApiKey('');
      await expect(storage.readApiKey()).resolves.toBeNull();
      await expect(storage.hasApiKey()).resolves.toBe(false);
      expect(await exists(join(dir, 'config', 'api-key.enc'))).toBe(false);

      await storage.init();
      await writeFile(join(dir, 'config', 'api-key.enc'), 'plain-invalid-cipher', 'utf8');
      await expect(storage.readApiKey()).resolves.toBeNull();
      await expect(storage.hasApiKey()).resolves.toBe(false);

      // 密文存在但当前加密器不可用
      await storage.saveApiKey('sk-b');
      const unavailable = new LocalStorage({ userDataDir: dir, cipher: createMockCipher(false) });
      await expect(unavailable.readApiKey()).resolves.toBeNull();
    });

    it('clearApiKey 删除文件且对不存在的文件不报错', async () => {
      await expect(storage.clearApiKey()).resolves.toBeUndefined();
      await storage.saveApiKey('sk-c');
      expect(await exists(join(dir, 'config', 'api-key.enc'))).toBe(true);
      await storage.clearApiKey();
      expect(await exists(join(dir, 'config', 'api-key.enc'))).toBe(false);
      await expect(storage.clearApiKey()).resolves.toBeUndefined();
      await expect(storage.hasApiKey()).resolves.toBe(false);
    });
  });

  describe('会话', () => {
    it('保存与读取完整会话（roundtrip）', async () => {
      const session = makeSession('sess_1', 500, [
        makeMessage('m1', 'user', '你好', 100),
        makeMessage('m2', 'assistant', '你好呀', 200),
      ]);
      await storage.saveSession(session);
      await expect(storage.getSession('sess_1')).resolves.toEqual(session);
      expect(await readdir(join(dir, 'sessions'))).toEqual(['sess_1.json']);
    });

    it('listSessions 按 updatedAt 倒序返回元数据并跳过损坏/非法文件', async () => {
      const s1 = makeSession('s1', 100, [makeMessage('m1', 'user', 'a', 1)]);
      const s2 = makeSession('s2', 300);
      const s3 = makeSession('s3', 200);
      await storage.saveSession(s1);
      await storage.saveSession(s2);
      await storage.saveSession(s3);

      await storage.init();
      await writeFile(join(dir, 'sessions', 'corrupt.json'), '{broken', 'utf8');
      await writeFile(join(dir, 'sessions', 'bad.id.json'), JSON.stringify(s3), 'utf8');
      await writeFile(join(dir, 'sessions', 'note.txt'), 'ignored', 'utf8');
      await writeFile(join(dir, 'sessions', 'mismatch.json'), JSON.stringify({ ...s1, id: 'other' }), 'utf8');
      await writeFile(join(dir, 'sessions', 'nomsg.json'), JSON.stringify({ ...s1, id: 'nomsg', messages: 'bad' }), 'utf8');

      const list = await storage.listSessions();
      expect(list.map((item) => item.id)).toEqual(['s2', 's3', 's1']);
      expect(list[0]).toEqual({
        id: 's2',
        title: s2.title,
        createdAt: s2.createdAt,
        updatedAt: s2.updatedAt,
        messageCount: 0,
      });
      expect(list[0] && 'messages' in list[0]).toBe(false);
    });

    it('getSession 对损坏、缺失、非法 ID 返回 null', async () => {
      await expect(storage.getSession('missing')).resolves.toBeNull();
      await expect(storage.getSession('../s1')).resolves.toBeNull();
      await expect(storage.getSession('bad id')).resolves.toBeNull();

      await storage.init();
      await writeFile(join(dir, 'sessions', 'broken.json'), '{broken', 'utf8');
      await expect(storage.getSession('broken')).resolves.toBeNull();
    });

    it('非法会话 ID 在保存时抛出 非法会话 ID', async () => {
      const invalidIds = ['', 'a/b', '..', 'has space', 'a.b', '中文', 'a'.repeat(81)];
      for (const id of invalidIds) {
        await expect(storage.saveSession(makeSession(id, 1))).rejects.toThrow('非法会话 ID');
      }
      const longest = makeSession('a'.repeat(80), 1);
      await storage.saveSession(longest);
      await expect(storage.getSession(longest.id)).resolves.toEqual(longest);
    });

    it('deleteSession 删除成功返回 true，不存在或非法 ID 返回 false', async () => {
      await storage.saveSession(makeSession('to-delete', 1));
      await expect(storage.deleteSession('to-delete')).resolves.toBe(true);
      expect(await exists(join(dir, 'sessions', 'to-delete.json'))).toBe(false);
      await expect(storage.deleteSession('to-delete')).resolves.toBe(false);
      await expect(storage.deleteSession('../to-delete')).resolves.toBe(false);
    });
  });

  describe('会话轨迹', () => {
    it('追加并读取事件流，跳过损坏行与空行', async () => {
      const events: SessionEvent[] = [
        { type: 'system_prompt', payload: '系统提示', at: 1 },
        { type: 'user_message', payload: makeMessage('m1', 'user', '你好', 2), at: 2 },
        {
          type: 'tool_call',
          payload: { tool: 'search_files', args: { query: '周报' }, pluginId: 'file-search' },
          at: 3,
        },
        { type: 'error', payload: { code: 'INTERNAL_ERROR', message: '出错了' }, at: 4 },
      ];
      for (const event of events) {
        await storage.appendTraceEvent('trace_1', event);
      }
      await expect(storage.readTrace('trace_1')).resolves.toEqual(events);

      const tracePath = join(dir, 'traces', 'trace_1.jsonl');
      await writeFile(
        tracePath,
        `${await readFile(tracePath, 'utf8')}not-json\n\n{"type":"user_message","at":9}\n{"type":"system_prompt","payload":"无 at"}\n`,
        'utf8',
      );
      await expect(storage.readTrace('trace_1')).resolves.toEqual(events);
    });

    it('缺失文件、非法 ID 返回空数组；非法写入抛出异常', async () => {
      await expect(storage.readTrace('missing')).resolves.toEqual([]);
      await expect(storage.readTrace('../escape')).resolves.toEqual([]);

      await expect(
        storage.appendTraceEvent('../escape', { type: 'system_prompt', payload: 'x', at: 1 }),
      ).rejects.toThrow('非法会话 ID');
      await expect(
        storage.appendTraceEvent('trace_bad', {} as unknown as SessionEvent),
      ).rejects.toThrow('非法轨迹事件');
      expect(await exists(join(dir, 'traces'))).toBe(false);
    });
  });

  describe('记忆与关系熟悉度', () => {
    it('记忆条目读写 roundtrip，落盘为 { entries }', async () => {
      await expect(storage.readMemoryEntries()).resolves.toEqual([]);
      const entries = [makeMemory('m1', '喜欢简短回答'), makeMemory('m2', '常用 DeepSeek')];
      await storage.writeMemoryEntries(entries);

      const raw = await readJsonValue(join(dir, 'memory', 'entries.json'));
      expect(raw).toEqual(entries);
      await expect(storage.readMemoryEntries()).resolves.toEqual(entries);
    });

    it('兼容旧版裸数组、损坏文件返回 []、过滤无效条目', async () => {
      await storage.init();
      const entriesPath = join(dir, 'memory', 'entries.json');
      const entries = [makeMemory('m1', '旧格式')];
      await writeFile(entriesPath, JSON.stringify(entries), 'utf8');
      await expect(storage.readMemoryEntries()).resolves.toEqual(entries);

      await writeFile(entriesPath, JSON.stringify({ entries: [...entries, { id: 'bad' }, 'oops'] }), 'utf8');
      await expect(storage.readMemoryEntries()).resolves.toEqual(entries);

      await writeFile(entriesPath, '{broken', 'utf8');
      await expect(storage.readMemoryEntries()).resolves.toEqual([]);
    });

    it('关系熟悉度读写 roundtrip，损坏或非法结构返回 null', async () => {
      await expect(storage.readBond()).resolves.toBeNull();
      const bond = makeBond();
      await expect(storage.writeBond(bond)).resolves.toEqual(bond);
      await expect(storage.readBond()).resolves.toEqual(bond);
      await expect(readJsonObject(join(dir, 'memory', 'bond.json'))).resolves.toEqual(bond);

      await storage.init();
      const bondPath = join(dir, 'memory', 'bond.json');
      await writeFile(bondPath, '{broken', 'utf8');
      await expect(storage.readBond()).resolves.toBeNull();
      await writeFile(bondPath, JSON.stringify({ score: 10, level: 'unknown' }), 'utf8');
      await expect(storage.readBond()).resolves.toBeNull();
      await expect(storage.writeBond({ score: 1 } as unknown as BondState)).rejects.toThrow('非法羁绊状态');
    });
  });

  describe('笔记', () => {
    it('写入 Markdown 笔记并返回 NoteData', async () => {
      const content = '# 会议纪要\n\n- 事项一\n';
      const note = await storage.writeNote('会议纪要', content);
      expect(note.title).toBe('会议纪要');
      expect(note.notePath).toBe(join(dir, 'notes', '会议纪要.md'));
      expect(await readFile(note.notePath, 'utf8')).toBe(content);
    });

    it('清洗标题中的路径穿越与非法字符', async () => {
      const traversal = await storage.writeNote('../../etc/passwd', '内容');
      expect(traversal.notePath).toBe(join(dir, 'notes', 'etc-passwd.md'));
      expect(traversal.notePath.startsWith(join(dir, 'notes'))).toBe(true);
      expect(basename(traversal.notePath)).not.toContain('..');
      expect(await readFile(traversal.notePath, 'utf8')).toBe('内容');

      const illegal = await storage.writeNote('a<b>c:d"e|f?g*h', '内容');
      expect(illegal.notePath).toBe(join(dir, 'notes', 'a-b-c-d-e-f-g-h.md'));
      expect(await exists(illegal.notePath)).toBe(true);

      const withExt = await storage.writeNote('readme.md', '内容');
      expect(withExt.notePath).toBe(join(dir, 'notes', 'readme.md'));

      const reserved = await storage.writeNote('CON', '内容');
      expect(reserved.notePath).toBe(join(dir, 'notes', '_CON.md'));
    });

    it('空标题回退为 note-<now>', async () => {
      const empty = await storage.writeNote('   ', '一');
      expect(empty.title).toBe(`note-${nowValue}`);
      expect(empty.notePath).toBe(join(dir, 'notes', `note-${nowValue}.md`));

      const symbols = await storage.writeNote('///', '二');
      expect(symbols.title).toBe(`note-${nowValue}`);
      expect(symbols.notePath).toBe(join(dir, 'notes', `note-${nowValue}-2.md`));

      const dots = await storage.writeNote('...', '三');
      expect(dots.notePath).toBe(join(dir, 'notes', `note-${nowValue}-3.md`));
    });

    it('folder 仅接受单个安全路径段，非法值回退到 notes 根目录', async () => {
      const inFolder = await storage.writeNote('计划', '内容', '工作');
      expect(inFolder.notePath).toBe(join(dir, 'notes', '工作', '计划.md'));
      expect(await readFile(inFolder.notePath, 'utf8')).toBe('内容');

      const traversal = await storage.writeNote('T1', 'x', '../escape');
      expect(traversal.notePath).toBe(join(dir, 'notes', 'T1.md'));
      expect(await exists(join(dir, 'T1.md'))).toBe(false);
      expect(await exists(join(dir, 'escape', 'T1.md'))).toBe(false);

      const nested = await storage.writeNote('T2', 'x', 'a/b');
      expect(nested.notePath).toBe(join(dir, 'notes', 'T2.md'));
      expect(await exists(join(dir, 'notes', 'a'))).toBe(false);

      const backslash = await storage.writeNote('T3', 'x', 'a\\b');
      expect(backslash.notePath).toBe(join(dir, 'notes', 'T3.md'));

      const parent = await storage.writeNote('T4', 'x', '..');
      expect(parent.notePath).toBe(join(dir, 'notes', 'T4.md'));
    });

    it('同名笔记追加 -2、-3 避免覆盖，不同子目录互不冲突', async () => {
      const first = await storage.writeNote('Same', 'one');
      const second = await storage.writeNote('Same', 'two');
      const third = await storage.writeNote('Same', 'three');
      expect(first.notePath).toBe(join(dir, 'notes', 'Same.md'));
      expect(second.notePath).toBe(join(dir, 'notes', 'Same-2.md'));
      expect(third.notePath).toBe(join(dir, 'notes', 'Same-3.md'));

      expect(await readFile(first.notePath, 'utf8')).toBe('one');
      expect(await readFile(second.notePath, 'utf8')).toBe('two');
      expect(await readFile(third.notePath, 'utf8')).toBe('three');

      const inFolder = await storage.writeNote('Same', 'four', 'sub');
      expect(inFolder.notePath).toBe(join(dir, 'notes', 'sub', 'Same.md'));
      expect(await readFile(inFolder.notePath, 'utf8')).toBe('four');
    });

    it('listNotes 递归列出 .md 文件，解析标题并按 modifiedAt 倒序', async () => {
      await expect(storage.listNotes()).resolves.toEqual([]);

      const rootNote = await storage.writeNote('根目录笔记', '# 第一标题\n\n正文', '');
      const folderNote = await storage.writeNote('Folder Note', '没有标题的正文', '子目录');

      await mkdir(join(dir, 'notes', 'deep'), { recursive: true });
      const manualPath = join(dir, 'notes', 'deep', 'Manual.md');
      await writeFile(manualPath, '```md\n# 代码块里的假标题\n```\n# 手动标题\n正文', 'utf8');
      await writeFile(join(dir, 'notes', 'ignore.txt'), '# 不应出现', 'utf8');

      const t1 = new Date('2024-01-01T00:00:00Z');
      const t2 = new Date('2024-01-02T00:00:00Z');
      const t3 = new Date('2024-01-03T00:00:00Z');
      await utimes(manualPath, t1, t1);
      await utimes(folderNote.notePath, t2, t2);
      await utimes(rootNote.notePath, t3, t3);

      const notes = await storage.listNotes();
      expect(notes).toHaveLength(3);
      expect(notes.map((note) => note.name)).toEqual(['第一标题', 'Folder Note', '手动标题']);
      expect(notes[0]?.path).toBe(rootNote.notePath);
      expect(notes[1]?.path).toBe(folderNote.notePath);
      expect(notes[2]?.path).toBe(manualPath);
      for (const note of notes) {
        expect(isAbsolute(note.path)).toBe(true);
        expect(note.size).toBeGreaterThan(0);
        expect(typeof note.modifiedAt).toBe('number');
      }
      expect(notes[0]?.modifiedAt).toBeGreaterThanOrEqual(notes[1]?.modifiedAt ?? 0);
      expect(notes[1]?.modifiedAt).toBeGreaterThanOrEqual(notes[2]?.modifiedAt ?? 0);
    });
  });

  describe('待办', () => {
    it('读写待办 roundtrip，落盘为 JSON 数组', async () => {
      await expect(storage.readTodos()).resolves.toEqual([]);
      const items = [makeTodo('t1', '整理周报', false, 1_800_000_000_000), makeTodo('t2', '回复邮件', true)];
      await storage.writeTodos(items);

      const raw = await readJsonValue(join(dir, 'todo', 'items.json'));
      expect(raw).toEqual(items);
      await expect(storage.readTodos()).resolves.toEqual(items);
    });

    it('兼容裸数组、损坏文件返回 []、过滤无效条目', async () => {
      await storage.init();
      const todoPath = join(dir, 'todo', 'items.json');
      const items = [makeTodo('t1', '旧格式')];
      await writeFile(todoPath, JSON.stringify(items), 'utf8');
      await expect(storage.readTodos()).resolves.toEqual(items);

      await writeFile(todoPath, JSON.stringify({ items: [...items, { id: 'bad' }, null] }), 'utf8');
      await expect(storage.readTodos()).resolves.toEqual(items);

      await writeFile(todoPath, '{broken', 'utf8');
      await expect(storage.readTodos()).resolves.toEqual([]);
    });
  });

  describe('定时任务', () => {
    it('读写定时任务 roundtrip，落盘为 JSON 数组', async () => {
      await expect(storage.readSchedules()).resolves.toEqual([]);
      const items: ScheduleItem[] = [
        makeSchedule('s1', '喝水提醒'),
        { ...makeSchedule('s2', '周报整理'), mode: 'agent', kind: 'weekly', timeOfDay: '18:00', weekdays: [1, 5], nextRunAt: 1_800_000_000_000, lastStatus: 'success', lastMessage: '已触发' },
      ];
      await storage.writeSchedules(items);

      const raw = await readJsonValue(join(dir, 'schedules', 'items.json'));
      expect(raw).toEqual(items);
      await expect(storage.readSchedules()).resolves.toEqual(items);
    });

    it('兼容 { items }、损坏文件返回 []、过滤无效条目', async () => {
      await storage.init();
      const schedulePath = join(dir, 'schedules', 'items.json');
      const items = [makeSchedule('s1', '旧格式')];
      await writeFile(schedulePath, JSON.stringify({ items: [...items, { id: 'bad' }, null] }), 'utf8');
      await expect(storage.readSchedules()).resolves.toEqual(items);

      await writeFile(schedulePath, '{broken', 'utf8');
      await expect(storage.readSchedules()).resolves.toEqual([]);
    });

    it('写入非数组抛出异常', async () => {
      await expect(storage.writeSchedules(null as unknown as ScheduleItem[])).rejects.toThrow('定时任务条目必须为数组');
    });
  });

  describe('MCP 服务器配置', () => {
    function makeMcpConfig(id: string, overrides: Partial<McpServerConfig> = {}): McpServerConfig {
      return {
        id,
        name: `服务器 ${id}`,
        description: '',
        enabled: true,
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'server'],
        env: { TOKEN: 'secret' },
        autoApprove: false,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        ...overrides,
      };
    }

    it('读写 MCP 服务器配置并保留 HTTP 配置', async () => {
      await expect(storage.readMcpServers()).resolves.toEqual([]);
      const servers = [
        makeMcpConfig('yunxiao'),
        makeMcpConfig('remote', {
          transport: 'http',
          command: undefined,
          args: undefined,
          env: undefined,
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer x' },
        }),
      ];
      await storage.writeMcpServers(servers);
      await expect(storage.readMcpServers()).resolves.toEqual(servers);
      const raw = await readFile(join(dir, 'mcp', 'servers.json'), 'utf8');
      expect(JSON.parse(raw)).toEqual(servers);
    });

    it('兼容 {servers} 旧格式并过滤非法条目，损坏时返回空数组', async () => {
      const serversPath = join(dir, 'mcp', 'servers.json');
      await mkdir(join(dir, 'mcp'), { recursive: true });
      const good = makeMcpConfig('good');
      await writeFile(
        serversPath,
        JSON.stringify({ servers: [good, { id: 'bad', name: 'x' }, null, { ...good, id: 'x', transport: 'ws' }] }),
        'utf8',
      );
      await expect(storage.readMcpServers()).resolves.toEqual([good]);

      await writeFile(serversPath, '{broken', 'utf8');
      await expect(storage.readMcpServers()).resolves.toEqual([]);
    });

    it('写入非数组抛出异常', async () => {
      await expect(storage.writeMcpServers(null as unknown as McpServerConfig[])).rejects.toThrow(
        'MCP 服务器配置必须为数组',
      );
    });
  });

  describe('插件调用日志', () => {
    it('追加日志并返回最新在前，受 limit 截断', async () => {
      await expect(storage.readPluginCallLogs()).resolves.toEqual([]);
      const logs = [makeLog(1, 'tool_a'), makeLog(2, 'tool_b', false), makeLog(3, 'tool_c')];
      for (const log of logs) {
        await storage.appendPluginCallLog(log);
      }

      await expect(storage.readPluginCallLogs()).resolves.toEqual([logs[2], logs[1], logs[0]]);
      await expect(storage.readPluginCallLogs(2)).resolves.toEqual([logs[2], logs[1]]);
      await expect(storage.readPluginCallLogs(1)).resolves.toEqual([logs[2]]);
      await expect(storage.readPluginCallLogs(0)).resolves.toEqual([]);
      await expect(storage.readPluginCallLogs(99)).resolves.toEqual([logs[2], logs[1], logs[0]]);

      const rawText = await readFile(join(dir, 'logs', 'plugin-calls.jsonl'), 'utf8');
      expect(rawText.trim().split('\n')).toHaveLength(3);
    });

    it('读取时跳过损坏行与非法结构行', async () => {
      await storage.appendPluginCallLog(makeLog(1, 'tool_a'));
      const logPath = join(dir, 'logs', 'plugin-calls.jsonl');
      const good = makeLog(2, 'tool_b');
      await writeFile(
        logPath,
        `${await readFile(logPath, 'utf8')}broken-line\n{"pluginId":"x"}\n${JSON.stringify(good)}\n`,
        'utf8',
      );

      const result = await storage.readPluginCallLogs();
      expect(result).toEqual([good, makeLog(1, 'tool_a')]);
    });
  });

  describe('工程演出配置', () => {
    it('读取候选池、台词模板与 tuning 配置并记录文件路径', async () => {
      const configDir = join(dir, 'engine-config');
      await mkdir(join(configDir, 'performance'), { recursive: true });
      const pool = { formatVersion: '1', candidates: [] };
      const templates = { formatVersion: '1', templates: [] };
      const tuning = { formatVersion: '1', tuning: { bubbleDurationMs: 3000 } };
      await writeFile(join(configDir, 'performance-pool.json'), JSON.stringify(pool), 'utf8');
      await writeFile(join(configDir, 'line-templates.json'), JSON.stringify(templates), 'utf8');
      await writeFile(join(configDir, 'performance', 'tuning.json'), JSON.stringify(tuning), 'utf8');

      const result = await storage.readPerformanceConfigFiles(configDir);
      expect(result.pool).toEqual(pool);
      expect(result.templates).toEqual(templates);
      expect(result.tuning).toEqual(tuning);
      expect(result.content).toBeNull();
      expect(result.files).toEqual({
        pool: join(configDir, 'performance-pool.json'),
        templates: join(configDir, 'line-templates.json'),
        tuning: join(configDir, 'performance', 'tuning.json'),
      });
    });

    it('读取 performance/content.json 并记录文件路径', async () => {
      const configDir = join(dir, 'engine-config-content');
      await mkdir(join(configDir, 'performance'), { recursive: true });
      const content = { formatVersion: '1.0.0', content: { ambient: [], clicks: [], commands: {}, quickActions: [] } };
      await writeFile(join(configDir, 'performance', 'content.json'), JSON.stringify(content), 'utf8');

      const result = await storage.readPerformanceConfigFiles(configDir);
      expect(result.content).toEqual(content);
      expect(result.files.content).toBe(join(configDir, 'performance', 'content.json'));
    });

    it('tuning.json 缺失或损坏时回退到 performance/defaults.json', async () => {
      const configDir = join(dir, 'engine-config-fallback');
      await mkdir(join(configDir, 'performance'), { recursive: true });
      const defaults = { formatVersion: '1', tuning: { fallbackLine: '默认' } };
      await writeFile(join(configDir, 'performance', 'defaults.json'), JSON.stringify(defaults), 'utf8');
      await writeFile(join(configDir, 'performance', 'tuning.json'), '{broken', 'utf8');

      const result = await storage.readPerformanceConfigFiles(configDir);
      expect(result.tuning).toEqual(defaults);
      expect(result.files.tuning).toBe(join(configDir, 'performance', 'defaults.json'));
    });

    it('缺失或损坏的配置项返回 null，不抛出异常', async () => {
      const configDir = join(dir, 'engine-config-partial');
      await mkdir(configDir, { recursive: true });
      const templates = { formatVersion: '1', templates: [] };
      await writeFile(join(configDir, 'performance-pool.json'), '{broken', 'utf8');
      await writeFile(join(configDir, 'line-templates.json'), JSON.stringify(templates), 'utf8');

      const result = await storage.readPerformanceConfigFiles(configDir);
      expect(result.pool).toBeNull();
      expect(result.templates).toEqual(templates);
      expect(result.tuning).toBeNull();
      expect(result.content).toBeNull();
      expect(result.files).toEqual({ templates: join(configDir, 'line-templates.json') });

      const missing = await storage.readPerformanceConfigFiles(join(dir, 'not-exist'));
      expect(missing).toEqual({ pool: null, templates: null, tuning: null, content: null, files: {} });

      const invalid = await storage.readPerformanceConfigFiles('');
      expect(invalid).toEqual({ pool: null, templates: null, tuning: null, content: null, files: {} });
    });
  });
});

import type { Dirent, Stats } from 'node:fs';
import { appendFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type {
  AppSettings,
  AppSettingsWithoutSecrets,
  BondState,
  ChatSession,
  McpServerConfig,
  MemoryEntry,
  NoteData,
  NoteListData,
  PluginCallLog,
  ScheduleItem,
  SessionEvent,
  SessionMeta,
  TodoItem,
} from '@deskbuddy/types';
import {
  isErrno,
  isRecord,
  readJsonValue,
  readTextFile,
  stringifyJson,
  writeFileAtomic,
  writeNewFileAtomic,
} from './fsUtils';
import {
  isBondState,
  isMcpServerConfig,
  isMemoryEntry,
  isPluginCallLog,
  isScheduleItem,
  isTodoItem,
  isTraceEvent,
  isValidSessionId,
  parseChatSession,
  toSessionMeta,
} from './guards';
import {
  compareText,
  extractNoteTitle,
  isPathInside,
  resolveInside,
  sanitizeNoteFolder,
  sanitizeNoteTitle,
} from './pathUtils';

/** API Key 加解密适配器（Electron 主进程用 safeStorage 实现） */
export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

export interface LocalStorageOptions {
  userDataDir: string;
  cipher?: SecretCipher;
  now?: () => number;
}

export interface StoredPaths {
  userDataDir: string;
  configDir: string;
  sessionsDir: string;
  tracesDir: string;
  memoryDir: string;
  notesDir: string;
  todoDir: string;
  schedulesDir: string;
  logsDir: string;
}

/** 工程内演出配置文件读取结果；缺失或损坏的项为 null */
export interface PerformanceConfigFiles {
  pool: unknown | null;
  templates: unknown | null;
  tuning: unknown | null;
  /** 演出全外置内容配置（config/performance/content.json） */
  content: unknown | null;
  files: {
    pool?: string;
    templates?: string;
    tuning?: string;
    content?: string;
  };
}

const DEFAULT_PLUGIN_LOG_LIMIT = 200;
const NOTE_NAME_MAX_ATTEMPTS = 999;
const NOTE_DIR_MAX_DEPTH = 16;

function systemNow(): number {
  return Date.now();
}

function isCipherUsable(cipher: SecretCipher | undefined): cipher is SecretCipher {
  if (!cipher) return false;
  try {
    return cipher.isAvailable() === true;
  } catch {
    return false;
  }
}

/** 复制对象并移除名为 apiKey 的键（用于设置脱敏） */
function omitApiKey(record: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'apiKey') continue;
    copy[key] = value;
  }
  return copy;
}

/** 过滤授权目录：仅保留非空字符串，去除首尾空白并去重，保留原顺序 */
function normalizeDirs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed === '' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/** 按行解析 JSONL，跳过空行与损坏行 */
function parseJsonLines<T>(raw: string, guard: (value: unknown) => value is T): T[] {
  const results: T[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      continue;
    }
    if (guard(parsed)) results.push(parsed);
  }
  return results;
}

/**
 * 本地持久化适配器：所有数据落盘于 userDataDir 下，文件操作不越出该目录。
 * 读取侧对缺失文件与损坏 JSON 保持容错；写入侧统一原子落盘。
 */
export class LocalStorage {
  private readonly _paths: StoredPaths;
  private readonly cipher: SecretCipher | undefined;
  private readonly now: () => number;

  constructor(options: LocalStorageOptions) {
    if (
      !isRecord(options) ||
      typeof options.userDataDir !== 'string' ||
      options.userDataDir.trim() === '' ||
      options.userDataDir.includes('\0')
    ) {
      throw new Error('userDataDir 不能为空');
    }
    const root = resolve(options.userDataDir);
    this._paths = {
      userDataDir: root,
      configDir: join(root, 'config'),
      sessionsDir: join(root, 'sessions'),
      tracesDir: join(root, 'traces'),
      memoryDir: join(root, 'memory'),
      notesDir: join(root, 'notes'),
      todoDir: join(root, 'todo'),
      schedulesDir: join(root, 'schedules'),
      logsDir: join(root, 'logs'),
    };
    this.cipher = options.cipher;
    const injectedNow = options.now;
    this.now = typeof injectedNow === 'function' ? () => injectedNow() : systemNow;
  }

  /** 绝对路径视图（返回副本，避免外部修改内部状态） */
  get paths(): StoredPaths {
    return { ...this._paths };
  }

  /** 创建全部存储目录（幂等）；具体写入方法也会按需懒创建目录 */
  async init(): Promise<void> {
    const dirs = [
      this._paths.userDataDir,
      this._paths.configDir,
      this._paths.sessionsDir,
      this._paths.tracesDir,
      this._paths.memoryDir,
      this._paths.notesDir,
      this._paths.todoDir,
      this._paths.schedulesDir,
      this._paths.logsDir,
    ];
    await Promise.all(dirs.map((dir) => mkdir(dir, { recursive: true })));
  }

  /** 在 userDataDir 下解析路径；越界时抛出异常 */
  userDataPath(...segments: string[]): string {
    return resolveInside(this._paths.userDataDir, ...segments);
  }

  // ---------------------------------------------------------------------------
  // 设置与授权目录
  // ---------------------------------------------------------------------------

  private get settingsPath(): string {
    return this.userDataPath('config', 'settings.json');
  }

  private get authorizedDirsPath(): string {
    return this.userDataPath('config', 'authorized-dirs.json');
  }

  private get apiKeyPath(): string {
    return this.userDataPath('config', 'api-key.enc');
  }

  /** 读取授权目录文件（规范为 JSON 字符串数组，兼容 `{ dirs: [] }`）；缺失或损坏返回 null */
  private async readAuthorizedDirsFile(): Promise<string[] | null> {
    const value = await readJsonValue(this.authorizedDirsPath);
    if (value === undefined) return null;
    if (Array.isArray(value)) return normalizeDirs(value);
    if (isRecord(value) && Array.isArray(value.dirs)) return normalizeDirs(value.dirs);
    return null;
  }

  /**
   * 读取设置：settings.json 原文（剥离 apiKey）与 authorized-dirs.json 合并，
   * 授权目录文件存在且有效时以其为准。文件缺失或损坏返回 {}（或仅含授权目录）。
   */
  async readSettings(): Promise<Partial<AppSettings>> {
    const raw = await readJsonValue(this.settingsPath);
    const result: Record<string, unknown> = isRecord(raw) ? omitApiKey(raw) : {};

    if (isRecord(result.model)) {
      result.model = omitApiKey(result.model);
    }

    if (Array.isArray(result.authorizedDirs)) {
      result.authorizedDirs = normalizeDirs(result.authorizedDirs);
    } else {
      delete result.authorizedDirs;
    }

    const fileDirs = await this.readAuthorizedDirsFile();
    if (fileDirs !== null) {
      result.authorizedDirs = fileDirs;
    }

    return result as unknown as Partial<AppSettings>;
  }

  /**
   * 写入设置：防御性剥离 apiKey，并把授权目录同时写入
   * settings.json 与 authorized-dirs.json。
   */
  async writeSettings(settings: AppSettingsWithoutSecrets | AppSettings): Promise<void> {
    const source: Record<string, unknown> = isRecord(settings)
      ? { ...(settings as unknown as Record<string, unknown>) }
      : {};
    const sanitized = omitApiKey(source);

    if (isRecord(sanitized.model)) {
      sanitized.model = omitApiKey(sanitized.model);
    }

    const dirs = normalizeDirs(sanitized.authorizedDirs);
    sanitized.authorizedDirs = dirs;

    await writeFileAtomic(this.settingsPath, stringifyJson(sanitized));
    await writeFileAtomic(this.authorizedDirsPath, stringifyJson(dirs));
  }

  /** 读取授权目录：优先 authoritative 文件，缺失/损坏时回退到 settings.json */
  async readAuthorizedDirs(): Promise<string[]> {
    const fileDirs = await this.readAuthorizedDirsFile();
    if (fileDirs !== null) return fileDirs;

    const raw = await readJsonValue(this.settingsPath);
    if (isRecord(raw) && Array.isArray(raw.authorizedDirs)) {
      return normalizeDirs(raw.authorizedDirs);
    }
    return [];
  }

  /** 写入授权目录文件（权威来源） */
  async writeAuthorizedDirs(dirs: string[]): Promise<void> {
    const normalized = normalizeDirs(dirs);
    await writeFileAtomic(this.authorizedDirsPath, stringifyJson(normalized));
  }

  // ---------------------------------------------------------------------------
  // API Key（加密存储）
  // ---------------------------------------------------------------------------

  private getAvailableCipher(): SecretCipher | null {
    return isCipherUsable(this.cipher) ? this.cipher : null;
  }

  /** 读取明文 API Key；加密不可用、文件缺失或密文损坏时返回 null */
  async readApiKey(): Promise<string | null> {
    const cipher = this.getAvailableCipher();
    if (!cipher) return null;

    const raw = await readTextFile(this.apiKeyPath);
    if (raw === null) return null;
    const ciphertext = raw.trim();
    if (ciphertext === '') return null;

    try {
      const plaintext = cipher.decrypt(ciphertext);
      return typeof plaintext === 'string' && plaintext !== '' ? plaintext : null;
    } catch {
      return null;
    }
  }

  async hasApiKey(): Promise<boolean> {
    return (await this.readApiKey()) !== null;
  }

  /**
   * 加密保存 API Key；空字符串视为清除。
   * 加密不可用时抛出 Error('系统加密不可用')。
   */
  async saveApiKey(apiKey: string): Promise<void> {
    if (typeof apiKey !== 'string' || apiKey.trim() === '') {
      await this.clearApiKey();
      return;
    }
    const cipher = this.getAvailableCipher();
    if (!cipher) {
      throw new Error('系统加密不可用');
    }
    const encrypted = cipher.encrypt(apiKey);
    if (typeof encrypted !== 'string' || encrypted === '') {
      throw new Error('API Key 加密失败');
    }
    await writeFileAtomic(this.apiKeyPath, encrypted, { mode: 0o600 });
  }

  /** 删除已保存的 API Key（文件不存在时不报错） */
  async clearApiKey(): Promise<void> {
    try {
      await rm(this.apiKeyPath, { force: true });
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // 会话
  // ---------------------------------------------------------------------------

  private sessionPath(id: string): string {
    return this.userDataPath('sessions', `${id}.json`);
  }

  /** 列出全部会话元数据，按 updatedAt 倒序；跳过损坏文件与非法文件名 */
  async listSessions(): Promise<SessionMeta[]> {
    let names: string[] = [];
    try {
      const entries = await readdir(this._paths.sessionsDir, { withFileTypes: true });
      names = entries
        .filter((entry) => !entry.isDirectory() && entry.name.toLowerCase().endsWith('.json'))
        .map((entry) => entry.name);
    } catch {
      return [];
    }

    const metas = await Promise.all(
      names.map(async (name): Promise<SessionMeta | null> => {
        const id = name.slice(0, -'.json'.length);
        if (!isValidSessionId(id)) return null;
        const value = await readJsonValue(this.sessionPath(id));
        if (value === undefined) return null;
        const session = parseChatSession(id, value);
        return session ? toSessionMeta(session) : null;
      }),
    );

    return metas
      .filter((meta): meta is SessionMeta => meta !== null)
      .sort(
        (a, b) =>
          b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || compareText(a.id, b.id),
      );
  }

  /** 读取完整会话；非法 ID、文件缺失或数据损坏返回 null */
  async getSession(id: string): Promise<ChatSession | null> {
    if (!isValidSessionId(id)) return null;
    const value = await readJsonValue(this.sessionPath(id));
    if (value === undefined) return null;
    return parseChatSession(id, value);
  }

  /** 保存会话；非法 ID 抛出 Error('非法会话 ID') */
  async saveSession(session: ChatSession): Promise<void> {
    const candidateId = (session as { id?: unknown } | null | undefined)?.id;
    if (!isValidSessionId(candidateId)) {
      throw new Error('非法会话 ID');
    }
    const messages = Array.isArray(session.messages) ? session.messages : [];
    const stored: ChatSession = {
      ...session,
      id: candidateId,
      messages,
      messageCount:
        typeof session.messageCount === 'number' && Number.isFinite(session.messageCount)
          ? session.messageCount
          : messages.length,
    };
    await writeFileAtomic(this.sessionPath(candidateId), stringifyJson(stored));
  }

  /** 删除会话；成功返回 true，非法 ID、不存在或删除失败返回 false */
  async deleteSession(id: string): Promise<boolean> {
    if (!isValidSessionId(id)) return false;
    try {
      await rm(this.sessionPath(id));
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // 会话轨迹（JSONL 只追加）
  // ---------------------------------------------------------------------------

  private tracePath(sessionId: string): string {
    return this.userDataPath('traces', `${sessionId}.jsonl`);
  }

  /** 追加一条轨迹事件；非法会话 ID 或非法事件抛出异常 */
  async appendTraceEvent(sessionId: string, event: SessionEvent): Promise<void> {
    if (!isValidSessionId(sessionId)) {
      throw new Error('非法会话 ID');
    }
    if (!isTraceEvent(event)) {
      throw new Error('非法轨迹事件');
    }
    await mkdir(this._paths.tracesDir, { recursive: true });
    await appendFile(this.tracePath(sessionId), `${JSON.stringify(event)}\n`, 'utf8');
  }

  /** 读取轨迹事件；跳过空行与损坏行，非法 ID 或文件缺失返回 [] */
  async readTrace(sessionId: string): Promise<SessionEvent[]> {
    if (!isValidSessionId(sessionId)) return [];
    const raw = await readTextFile(this.tracePath(sessionId));
    if (raw === null) return [];
    return parseJsonLines(raw, isTraceEvent);
  }

  // ---------------------------------------------------------------------------
  // 记忆与关系熟悉度
  // ---------------------------------------------------------------------------

  private get memoryEntriesPath(): string {
    return this.userDataPath('memory', 'entries.json');
  }

  private get bondPath(): string {
    return this.userDataPath('memory', 'bond.json');
  }

  /** 读取记忆条目；兼容 `{ entries: [...] }` 与旧版裸数组，损坏时返回 [] */
  async readMemoryEntries(): Promise<MemoryEntry[]> {
    const value = await readJsonValue(this.memoryEntriesPath);
    let list: unknown[];
    if (Array.isArray(value)) {
      list = value;
    } else if (isRecord(value) && Array.isArray(value.entries)) {
      list = value.entries;
    } else {
      return [];
    }
    return list.filter(isMemoryEntry);
  }

  async writeMemoryEntries(entries: MemoryEntry[]): Promise<void> {
    if (!Array.isArray(entries)) {
      throw new Error('记忆条目必须为数组');
    }
    await writeFileAtomic(this.memoryEntriesPath, stringifyJson(entries));
  }

  /** 读取关系熟悉度状态；缺失或损坏返回 null */
  async readBond(): Promise<BondState | null> {
    const value = await readJsonValue(this.bondPath);
    return isBondState(value) ? value : null;
  }

  /** 持久化关系熟悉度状态并返回写入值 */
  async writeBond(bond: BondState): Promise<BondState> {
    if (!isBondState(bond)) {
      throw new Error('非法羁绊状态');
    }
    await writeFileAtomic(this.bondPath, stringifyJson(bond));
    return { ...bond };
  }

  // ---------------------------------------------------------------------------
  // 笔记（Markdown）
  // ---------------------------------------------------------------------------

  private timestamp(): number {
    const value = this.now();
    return Number.isFinite(value) ? Math.trunc(value) : 0;
  }

  /**
   * 写入 Markdown 笔记：
   * - 标题经安全清洗，空标题回退为 `note-<now>`；
   * - folder 仅接受单个安全路径段，非法时忽略（落到 notes 根目录）；
   * - 同名文件存在时依次追加 `-2`、`-3` ... 直至 `-999`，不覆盖已有笔记。
   */
  async writeNote(title: string, content: string, folder?: string): Promise<NoteData> {
    const safeTitle = sanitizeNoteTitle(title) || `note-${this.timestamp()}`;
    const safeFolder = sanitizeNoteFolder(folder);
    const text = typeof content === 'string' ? content : '';

    for (let attempt = 1; attempt <= NOTE_NAME_MAX_ATTEMPTS; attempt += 1) {
      const fileName = attempt === 1 ? `${safeTitle}.md` : `${safeTitle}-${attempt}.md`;
      const target =
        safeFolder === null
          ? this.userDataPath('notes', fileName)
          : this.userDataPath('notes', safeFolder, fileName);
      const created = await writeNewFileAtomic(target, text);
      if (created) {
        return { notePath: target, title: safeTitle };
      }
    }

    throw new Error('同名笔记过多，无法保存');
  }

  /**
   * 递归列出 notes 目录下的 Markdown 文件，按修改时间倒序。
   * name 取正文第一个标题，缺失时回退为文件名（不含 .md）。
   */
  async listNotes(): Promise<NoteListData['notes']> {
    const files: string[] = [];
    await this.collectNoteFiles(this._paths.notesDir, 0, files);
    const entries = await Promise.all(files.map((filePath) => this.buildNoteListEntry(filePath)));
    return entries
      .filter((entry): entry is NoteListData['notes'][number] => entry !== null)
      .sort((a, b) => b.modifiedAt - a.modifiedAt || compareText(a.path, b.path));
  }

  private async collectNoteFiles(dir: string, depth: number, out: string[]): Promise<void> {
    if (depth > NOTE_DIR_MAX_DEPTH) return;
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (!isPathInside(this._paths.notesDir, fullPath)) continue;
      // 不跟随符号链接，防止越出 notes 目录或形成循环
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await this.collectNoteFiles(fullPath, depth + 1, out);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        out.push(fullPath);
      }
    }
  }

  private async buildNoteListEntry(
    filePath: string,
  ): Promise<NoteListData['notes'][number] | null> {
    let fileStat: Stats;
    try {
      fileStat = await stat(filePath);
    } catch {
      return null;
    }
    if (!fileStat.isFile()) return null;

    const fallbackTitle = basename(filePath).replace(/\.md$/i, '');
    const text = await readTextFile(filePath);
    const title = text === null ? fallbackTitle : extractNoteTitle(text, fallbackTitle);
    return {
      name: title || fallbackTitle,
      path: filePath,
      size: fileStat.size,
      modifiedAt: fileStat.mtimeMs,
    };
  }

  // ---------------------------------------------------------------------------
  // 待办
  // ---------------------------------------------------------------------------

  private get todosPath(): string {
    return this.userDataPath('todo', 'items.json');
  }

  /** 读取待办；兼容 `{ items: [...] }` 与旧版裸数组，损坏时返回 [] */
  async readTodos(): Promise<TodoItem[]> {
    const value = await readJsonValue(this.todosPath);
    let list: unknown[];
    if (Array.isArray(value)) {
      list = value;
    } else if (isRecord(value) && Array.isArray(value.items)) {
      list = value.items;
    } else {
      return [];
    }
    return list.filter(isTodoItem);
  }

  async writeTodos(items: TodoItem[]): Promise<void> {
    if (!Array.isArray(items)) {
      throw new Error('待办条目必须为数组');
    }
    await writeFileAtomic(this.todosPath, stringifyJson(items));
  }

  // ---------------------------------------------------------------------------
  // 定时任务
  // ---------------------------------------------------------------------------

  private get schedulesPath(): string {
    return this.userDataPath('schedules', 'items.json');
  }

  /** 读取定时任务；兼容 `{ items: [...] }` 与裸数组，损坏时返回 [] */
  async readSchedules(): Promise<ScheduleItem[]> {
    const value = await readJsonValue(this.schedulesPath);
    let list: unknown[];
    if (Array.isArray(value)) {
      list = value;
    } else if (isRecord(value) && Array.isArray(value.items)) {
      list = value.items;
    } else {
      return [];
    }
    return list.filter(isScheduleItem);
  }

  async writeSchedules(items: ScheduleItem[]): Promise<void> {
    if (!Array.isArray(items)) {
      throw new Error('定时任务条目必须为数组');
    }
    await writeFileAtomic(this.schedulesPath, stringifyJson(items));
  }

  // ---------------------------------------------------------------------------
  // MCP 服务器配置
  // ---------------------------------------------------------------------------

  private get mcpServersPath(): string {
    return this.userDataPath('mcp', 'servers.json');
  }

  /** 读取 MCP 服务器配置；兼容 `{ servers: [...] }` 与裸数组，损坏时返回 [] */
  async readMcpServers(): Promise<McpServerConfig[]> {
    const value = await readJsonValue(this.mcpServersPath);
    let list: unknown[];
    if (Array.isArray(value)) {
      list = value;
    } else if (isRecord(value) && Array.isArray(value.servers)) {
      list = value.servers;
    } else {
      return [];
    }
    return list.filter(isMcpServerConfig);
  }

  async writeMcpServers(servers: McpServerConfig[]): Promise<void> {
    if (!Array.isArray(servers)) {
      throw new Error('MCP 服务器配置必须为数组');
    }
    await writeFileAtomic(this.mcpServersPath, stringifyJson(servers));
  }

  // ---------------------------------------------------------------------------
  // 插件调用日志（JSONL）
  // ---------------------------------------------------------------------------

  private get pluginCallLogsPath(): string {
    return this.userDataPath('logs', 'plugin-calls.jsonl');
  }

  /** 追加一条插件调用日志 */
  async appendPluginCallLog(log: PluginCallLog): Promise<void> {
    if (!isPluginCallLog(log)) {
      throw new Error('非法插件调用日志');
    }
    await mkdir(this._paths.logsDir, { recursive: true });
    await appendFile(this.pluginCallLogsPath, `${JSON.stringify(log)}\n`, 'utf8');
  }

  /** 读取插件调用日志，返回最新在前，最多 limit 条；损坏行自动跳过 */
  async readPluginCallLogs(limit = DEFAULT_PLUGIN_LOG_LIMIT): Promise<PluginCallLog[]> {
    const cap =
      typeof limit === 'number' && Number.isFinite(limit)
        ? Math.max(0, Math.floor(limit))
        : DEFAULT_PLUGIN_LOG_LIMIT;
    if (cap === 0) return [];

    const raw = await readTextFile(this.pluginCallLogsPath);
    if (raw === null) return [];
    const logs = parseJsonLines(raw, isPluginCallLog);
    logs.reverse();
    return logs.slice(0, cap);
  }

  // ---------------------------------------------------------------------------
  // 工程演出配置（只读，不限于 userDataDir）
  // ---------------------------------------------------------------------------

  /**
   * 读取工程内编辑器导出的演出配置：
   * - configDir/performance-pool.json
   * - configDir/line-templates.json
   * - configDir/performance/tuning.json，损坏或缺失时回退 performance/defaults.json
   * 缺失或损坏的项返回 null，不抛出异常；files 记录成功解析的文件绝对路径。
   */
  async readPerformanceConfigFiles(configDir: string): Promise<PerformanceConfigFiles> {
    const empty: PerformanceConfigFiles = { pool: null, templates: null, tuning: null, content: null, files: {} };
    if (typeof configDir !== 'string' || configDir.trim() === '' || configDir.includes('\0')) {
      return empty;
    }

    const baseDir = resolve(configDir);
    const files: PerformanceConfigFiles['files'] = {};
    const result: PerformanceConfigFiles = { pool: null, templates: null, tuning: null, content: null, files };

    const poolPath = join(baseDir, 'performance-pool.json');
    const pool = await readJsonValue(poolPath);
    if (pool !== undefined && pool !== null) {
      result.pool = pool;
      files.pool = poolPath;
    }

    const templatesPath = join(baseDir, 'line-templates.json');
    const templates = await readJsonValue(templatesPath);
    if (templates !== undefined && templates !== null) {
      result.templates = templates;
      files.templates = templatesPath;
    }

    const tuningCandidates = [
      join(baseDir, 'performance', 'tuning.json'),
      join(baseDir, 'performance', 'defaults.json'),
    ];
    for (const candidate of tuningCandidates) {
      const tuning = await readJsonValue(candidate);
      if (tuning !== undefined && tuning !== null) {
        result.tuning = tuning;
        files.tuning = candidate;
        break;
      }
    }

    const contentPath = join(baseDir, 'performance', 'content.json');
    const content = await readJsonValue(contentPath);
    if (content !== undefined && content !== null) {
      result.content = content;
      files.content = contentPath;
    }

    return result;
  }
}

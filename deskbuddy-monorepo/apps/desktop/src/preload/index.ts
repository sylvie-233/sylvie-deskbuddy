import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type {
  AgentStreamEvent,
  AppError,
  AppSettingsWithoutSecrets,
  AtlasAssetsPayload,
  BondState,
  CharacterModelPayload,
  ChatRequest,
  ChatSession,
  ConfirmDecision,
  ConfirmRequest,
  DesktopApi,
  ErrorCode,
  FileMeta,
  FileSearchData,
  FileSearchFilter,
  InvokeToolRequest,
  MemoryCategory,
  MemoryEntry,
  McpServerInput,
  McpServerPatch,
  McpServerView,
  MemorySaveInput,
  MoodState,
  OpenPathData,
  PerformanceConfigPayload,
  PerformanceConfigReloadResult,
  PetStateChangePayload,
  PluginResult,
  PluginSummary,
  SaveSettingsRequest,
  ScheduleFiredPayload,
  ScheduleInput,
  ScheduleItem,
  SchedulePatch,
  SessionEvent,
  SessionMeta,
  SettingsSnapshot,
  SpeechServiceResult,
  SpeechSynthesizeRequest,
  SpeechSynthesizeResultData,
  SpeechTranscribeRequest,
  SpeechTranscribeResultData,
} from '@deskbuddy/types';
import { IPC_CHANNELS } from '../main/channels';
import type { AgentStreamEnvelope } from '../main/channels';

const ERROR_CODES: readonly ErrorCode[] = [
  'AUTH_INVALID_KEY',
  'AUTH_NETWORK',
  'AUTH_RATE_LIMIT',
  'AUTH_QUOTA',
  'PERMISSION_DENIED',
  'PLUGIN_DISABLED',
  'PLUGIN_PARAM_INVALID',
  'PLUGIN_FAILED',
  'DOC_UNSUPPORTED',
  'DOC_PARSE_FAILED',
  'MEMORY_NOT_FOUND',
  'INTERNAL_ERROR',
  'CHAT_CANCELLED',
];

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}

function toSyntheticAppError(error: unknown): AppError {
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; message?: unknown; retriable?: unknown };
    const message =
      typeof record.message === 'string' && record.message.trim().length > 0
        ? record.message
        : '聊天请求失败';
    if (isErrorCode(record.code)) {
      return { code: record.code, message, retriable: record.retriable === true };
    }
    return { code: 'INTERNAL_ERROR', message, retriable: true };
  }
  if (typeof error === 'string' && error.trim().length > 0) {
    return { code: 'INTERNAL_ERROR', message: error, retriable: true };
  }
  return { code: 'INTERNAL_ERROR', message: '聊天请求失败', retriable: true };
}

function createRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // 回退到时间戳 + 随机串
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args) as Promise<T>;
}

function send(channel: string, ...args: unknown[]): void {
  ipcRenderer.send(channel, ...args);
}

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  let active = true;
  const listener = (_event: IpcRendererEvent, payload: T): void => {
    if (!active) return;
    try {
      callback(payload);
    } catch {
      // 渲染层回调异常不影响后续事件
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    if (!active) return;
    active = false;
    ipcRenderer.removeListener(channel, listener);
  };
}

/**
 * 发起聊天并订阅流式事件；返回取消函数。
 * 取消时若尚未拿到 streamId，先按 requestId 取消，并在收到 start 事件后立刻按 streamId 再取消一次。
 */
function chat(request: ChatRequest, onEvent: (event: AgentStreamEvent) => void): () => void {
  const requestId = createRequestId();
  let streamId: string | null = null;
  let cancelled = false;
  let finished = false;
  let cleaned = false;
  let cleanupTimer: ReturnType<typeof setTimeout> | null = null;
  let removeListener: (() => void) | null = null;

  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    if (cleanupTimer !== null) {
      clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
    if (removeListener) {
      const remove = removeListener;
      removeListener = null;
      remove();
    }
  };

  const scheduleCleanup = (): void => {
    if (cleanupTimer !== null || cleaned) return;
    cleanupTimer = setTimeout(() => {
      cleanupTimer = null;
      cleanup();
    }, 120);
  };

  const invokeCancel = (payload: { streamId?: string; requestId?: string }): void => {
    void ipcRenderer.invoke(IPC_CHANNELS.agentChatCancel, payload).catch(() => undefined);
  };

  const listener = (_event: IpcRendererEvent, envelope: AgentStreamEnvelope): void => {
    if (cleaned || !envelope || envelope.requestId !== requestId) return;
    const event = envelope.event;
    if (!event || typeof event !== 'object') return;

    if (event.type === 'start') {
      streamId = event.streamId;
      if (cancelled) {
        invokeCancel({ streamId: event.streamId });
      }
    }
    if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') {
      finished = true;
      scheduleCleanup();
    }
    try {
      onEvent(event);
    } catch {
      // 忽略回调异常
    }
    if (finished) scheduleCleanup();
  };

  ipcRenderer.on(IPC_CHANNELS.agentStreamEvent, listener);
  removeListener = () => {
    ipcRenderer.removeListener(IPC_CHANNELS.agentStreamEvent, listener);
  };

  void ipcRenderer.invoke(IPC_CHANNELS.agentChatStart, { requestId, request }).catch((error: unknown) => {
    if (finished || cleaned) return;
    finished = true;
    const synthetic: AgentStreamEvent = {
      type: 'error',
      streamId: streamId ?? `stream-${requestId}`,
      ...(request && typeof request.sessionId === 'string' && request.sessionId.length > 0
        ? { sessionId: request.sessionId }
        : {}),
      error: toSyntheticAppError(error),
    };
    try {
      onEvent(synthetic);
    } catch {
      // 忽略回调异常
    }
    cleanup();
  });

  return () => {
    if (cancelled || finished) return;
    cancelled = true;
    if (streamId) {
      invokeCancel({ streamId });
    } else {
      invokeCancel({ requestId });
    }
  };
}

const api: DesktopApi = {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  agent: {
    chat,
    cancelChat(streamId: string): void {
      void ipcRenderer.invoke(IPC_CHANNELS.agentChatCancel, { streamId }).catch(() => undefined);
    },
    invokePluginTool(request: InvokeToolRequest): Promise<PluginResult> {
      return invoke<PluginResult>(IPC_CHANNELS.agentInvokeTool, request);
    },
    getPlugins(): Promise<PluginSummary[]> {
      return invoke<PluginSummary[]>(IPC_CHANNELS.agentGetPlugins);
    },
    setPluginEnabled(pluginId: string, enabled: boolean): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.agentSetPluginEnabled, pluginId, enabled);
    },
    getPluginSettings(pluginId: string): Promise<Record<string, unknown>> {
      return invoke<Record<string, unknown>>(IPC_CHANNELS.agentGetPluginSettings, pluginId);
    },
    savePluginSettings(pluginId: string, values: Record<string, unknown>): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.agentSavePluginSettings, pluginId, values);
    },
    getSessions(): Promise<SessionMeta[]> {
      return invoke<SessionMeta[]>(IPC_CHANNELS.agentGetSessions);
    },
    createSession(title?: string): Promise<SessionMeta> {
      return invoke<SessionMeta>(IPC_CHANNELS.agentCreateSession, title);
    },
    deleteSession(sessionId: string): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.agentDeleteSession, sessionId);
    },
    getSession(sessionId: string): Promise<ChatSession | null> {
      return invoke<ChatSession | null>(IPC_CHANNELS.agentGetSession, sessionId);
    },
    confirm(requestId: string, decision: ConfirmDecision): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.agentConfirm, requestId, decision);
    },
    onConfirmRequest(listener: (request: ConfirmRequest) => void): () => void {
      return subscribe<ConfirmRequest>(IPC_CHANNELS.agentConfirmRequest, listener);
    },
    onConfirmResolved(listener: (requestId: string) => void): () => void {
      return subscribe<string>(IPC_CHANNELS.agentConfirmResolved, listener);
    },
    getTrace(sessionId: string): Promise<SessionEvent[]> {
      return invoke<SessionEvent[]>(IPC_CHANNELS.agentGetTrace, sessionId);
    },
    reloadPerformanceConfig(): Promise<PerformanceConfigReloadResult> {
      return invoke<PerformanceConfigReloadResult>(IPC_CHANNELS.agentReloadPerformanceConfig);
    },
    getPerformanceConfig(): Promise<PerformanceConfigPayload> {
      return invoke<PerformanceConfigPayload>(IPC_CHANNELS.agentGetPerformanceConfig);
    },
    onPerformanceConfig(listener: (payload: PerformanceConfigPayload) => void): () => void {
      return subscribe<PerformanceConfigPayload>(IPC_CHANNELS.performanceConfig, listener);
    },
    getAtlasAssets(): Promise<AtlasAssetsPayload | null> {
      return invoke<AtlasAssetsPayload | null>(IPC_CHANNELS.agentGetAtlasAssets);
    },
    getCharacterModel(): Promise<CharacterModelPayload | null> {
      return invoke<CharacterModelPayload | null>(IPC_CHANNELS.agentGetCharacterModel);
    },
    reloadCharacterModel(): Promise<CharacterModelPayload | null> {
      return invoke<CharacterModelPayload | null>(IPC_CHANNELS.agentReloadCharacterModel);
    },
    onCharacterModelUpdated(listener: () => void): () => void {
      return subscribe<null>(IPC_CHANNELS.characterModelUpdated, () => listener());
    },
    onRunPrompt(listener: (payload: ScheduleFiredPayload) => void): () => void {
      return subscribe<ScheduleFiredPayload>(IPC_CHANNELS.chatRunPrompt, listener);
    },
  },
  mcp: {
    list(): Promise<McpServerView[]> {
      return invoke<McpServerView[]>(IPC_CHANNELS.mcpList);
    },
    create(input: McpServerInput): Promise<McpServerView> {
      return invoke<McpServerView>(IPC_CHANNELS.mcpCreate, input);
    },
    update(id: string, patch: McpServerPatch): Promise<McpServerView | null> {
      return invoke<McpServerView | null>(IPC_CHANNELS.mcpUpdate, id, patch);
    },
    remove(id: string): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.mcpRemove, id);
    },
    reconnect(id: string): Promise<McpServerView | null> {
      return invoke<McpServerView | null>(IPC_CHANNELS.mcpReconnect, id);
    },
    onChanged(listener: (servers: McpServerView[]) => void): () => void {
      return subscribe<McpServerView[]>(IPC_CHANNELS.mcpChanged, listener);
    },
  },
  schedule: {
    list(): Promise<ScheduleItem[]> {
      return invoke<ScheduleItem[]>(IPC_CHANNELS.scheduleList);
    },
    create(input: ScheduleInput): Promise<ScheduleItem> {
      return invoke<ScheduleItem>(IPC_CHANNELS.scheduleCreate, input);
    },
    update(id: string, patch: SchedulePatch): Promise<ScheduleItem | null> {
      return invoke<ScheduleItem | null>(IPC_CHANNELS.scheduleUpdate, id, patch);
    },
    remove(id: string): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.scheduleRemove, id);
    },
    runNow(id: string): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.scheduleRunNow, id);
    },
    onChanged(listener: (items: ScheduleItem[]) => void): () => void {
      return subscribe<ScheduleItem[]>(IPC_CHANNELS.scheduleChanged, listener);
    },
  },
  memory: {
    list(category?: MemoryCategory): Promise<MemoryEntry[]> {
      return invoke<MemoryEntry[]>(IPC_CHANNELS.memoryList, category);
    },
    save(input: MemorySaveInput): Promise<MemoryEntry> {
      return invoke<MemoryEntry>(IPC_CHANNELS.memorySave, input);
    },
    forget(memoryId: string): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.memoryForget, memoryId);
    },
    clear(): Promise<number> {
      return invoke<number>(IPC_CHANNELS.memoryClear);
    },
    getBond(): Promise<BondState | null> {
      return invoke<BondState | null>(IPC_CHANNELS.memoryGetBond);
    },
    saveBond(bond: BondState): Promise<BondState> {
      return invoke<BondState>(IPC_CHANNELS.memorySaveBond, bond);
    },
  },
  settings: {
    get(): Promise<SettingsSnapshot> {
      return invoke<SettingsSnapshot>(IPC_CHANNELS.settingsGet);
    },
    save(request: SaveSettingsRequest): Promise<SettingsSnapshot> {
      return invoke<SettingsSnapshot>(IPC_CHANNELS.settingsSave, request);
    },
  },
  speech: {
    synthesize(
      request: SpeechSynthesizeRequest,
    ): Promise<SpeechServiceResult<SpeechSynthesizeResultData>> {
      return invoke<SpeechServiceResult<SpeechSynthesizeResultData>>(
        IPC_CHANNELS.speechSynthesize,
        request,
      );
    },
    transcribe(
      request: SpeechTranscribeRequest,
    ): Promise<SpeechServiceResult<SpeechTranscribeResultData>> {
      return invoke<SpeechServiceResult<SpeechTranscribeResultData>>(
        IPC_CHANNELS.speechTranscribe,
        request,
      );
    },
  },
  fs: {
    pickDirectory(): Promise<string | null> {
      return invoke<string | null>(IPC_CHANNELS.fsPickDirectory);
    },
    getQuickAuthorizeDirs(): Promise<string[]> {
      return invoke<string[]>(IPC_CHANNELS.fsGetQuickAuthorizeDirs);
    },
    listDirectory(dirPath: string): Promise<{ entries: FileMeta[]; total: number; truncated: boolean }> {
      return invoke<{ entries: FileMeta[]; total: number; truncated: boolean }>(
        IPC_CHANNELS.fsListDirectory,
        dirPath,
      );
    },
    searchFiles(filter: FileSearchFilter & { root?: string }): Promise<FileSearchData> {
      return invoke<FileSearchData>(IPC_CHANNELS.fsSearchFiles, filter);
    },
    openFile(filePath: string): Promise<OpenPathData> {
      return invoke<OpenPathData>(IPC_CHANNELS.fsOpenFile, filePath);
    },
    openFolder(folderPath: string): Promise<OpenPathData> {
      return invoke<OpenPathData>(IPC_CHANNELS.fsOpenFolder, folderPath);
    },
  },
  pet: {
    onStateChange(callback: (payload: PetStateChangePayload) => void): () => void {
      return subscribe<PetStateChangePayload>(IPC_CHANNELS.petStateChange, callback);
    },
    onMoodChange(callback: (mood: MoodState) => void): () => void {
      return subscribe<MoodState>(IPC_CHANNELS.petMoodChange, callback);
    },
    onAgentEvent(callback: (event: AgentStreamEvent) => void): () => void {
      return subscribe<AgentStreamEvent>(IPC_CHANNELS.petAgentEvent, callback);
    },
    onBondChange(callback: (bond: BondState) => void): () => void {
      return subscribe<BondState>(IPC_CHANNELS.petBondChange, callback);
    },
    onSettingsUpdated(callback: (settings: AppSettingsWithoutSecrets) => void): () => void {
      return subscribe<AppSettingsWithoutSecrets>(IPC_CHANNELS.settingsUpdated, callback);
    },
    setAlwaysOnTop(value: boolean): Promise<boolean> {
      return invoke<boolean>(IPC_CHANNELS.petSetAlwaysOnTop, value);
    },
    setMousePassthrough(ignore: boolean): void {
      send(IPC_CHANNELS.petSetMousePassthrough, ignore);
    },
    moveBy(dx: number, dy: number): void {
      send(IPC_CHANNELS.petMoveBy, dx, dy);
    },
    openSettings(): void {
      send(IPC_CHANNELS.petOpenSettings);
    },
    hideWindow(): void {
      send(IPC_CHANNELS.petHideWindow);
    },
    showWindow(): void {
      send(IPC_CHANNELS.petShowWindow);
    },
    minimizeWindow(): void {
      send(IPC_CHANNELS.petMinimizeWindow);
    },
    reportMood(mood: MoodState): void {
      send(IPC_CHANNELS.petReportMood, mood);
    },
    toggleChat(): void {
      send(IPC_CHANNELS.petToggleChat);
    },
    showChat(): void {
      send(IPC_CHANNELS.petShowChat);
    },
    triggerVoice(): void {
      send(IPC_CHANNELS.petTriggerVoice);
    },
    onVoiceHotkey(callback: () => void): () => void {
      return subscribe<void>(IPC_CHANNELS.petVoiceHotkey, callback);
    },
    onReminder(callback: (payload: ScheduleFiredPayload) => void): () => void {
      return subscribe<ScheduleFiredPayload>(IPC_CHANNELS.petReminder, callback);
    },
  },
};

contextBridge.exposeInMainWorld('deskBuddy', api);

declare global {
  interface Window {
    deskBuddy: DesktopApi;
  }
}

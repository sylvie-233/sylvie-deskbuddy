import { BrowserWindow, ipcMain } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import { createId, isRecord, toAppError } from '@deskbuddy/core';
import type {
  AgentStreamEvent,
  ChatRequest,
  McpServerInput,
  McpServerPatch,
  PluginResult,
  ScheduleInput,
  SchedulePatch,
} from '@deskbuddy/types';
import { IPC_CHANNELS } from './channels';
import { isTrustedRendererUrl } from './security';
import type { SecurityPolicy } from './security';
import type { AppServices } from './services';
import type { WindowManager } from './windows';

interface ChatRecord {
  requestId: string;
  streamId: string | null;
  controller: AbortController;
  sender: WebContents;
  finished: boolean;
}

export interface IpcController {
  abortChats(): void;
}

function normalizeChatRequest(raw: unknown): ChatRequest {
  if (!isRecord(raw)) return { sessionId: '', message: '' };
  return {
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : '',
    message: typeof raw.message === 'string' ? raw.message : '',
  };
}

function isTerminalEvent(event: AgentStreamEvent): boolean {
  return event.type === 'done' || event.type === 'error' || event.type === 'cancelled';
}

/**
 * 注册全部 IPC 处理器（必须在创建任何窗口前调用）。
 * - agent.chat：invoke 立即返回 true，后台运行 host.chat 并按 requestId 推送流式事件；
 * - 所有广播经 services.broadcast*；失败不抛未处理异常；
 * - 统一校验发送方来源（security.isTrustedRendererUrl），不可信 invoke 抛错、on 忽略。
 */
export function registerIpc(deps: { services: AppServices; windows: WindowManager }): IpcController {
  const { services, windows } = deps;
  const chatsByRequestId = new Map<string, ChatRecord>();
  const chatsByStreamId = new Map<string, ChatRecord>();
  const policy: SecurityPolicy = windows.getSecurityPolicy();

  const isTrustedSender = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => {
    let frameUrl: string | undefined;
    try {
      frameUrl = event.senderFrame?.url;
    } catch {
      frameUrl = undefined;
    }
    if (isTrustedRendererUrl(frameUrl, policy)) return true;
    console.warn('[deskbuddy] 拒绝不可信来源的 IPC 调用：', frameUrl ?? '<unknown>');
    return false;
  };

  /** ipcMain.handle 包装：不可信来源抛出 untrusted sender，透传返回值与异常语义 */
  const handle = <Args extends unknown[], R>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: Args) => R,
  ): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event)) {
        throw new Error('untrusted sender');
      }
      return listener(event, ...(args as Args));
    });
  };

  /** ipcMain.on 包装：不可信来源直接忽略 */
  const on = <Args extends unknown[]>(
    channel: string,
    listener: (event: IpcMainEvent, ...args: Args) => void,
  ): void => {
    ipcMain.on(channel, (event, ...args) => {
      if (!isTrustedSender(event)) return;
      listener(event, ...(args as Args));
    });
  };

  const sendToSender = (sender: WebContents, requestId: string, event: AgentStreamEvent): void => {
    if (sender.isDestroyed()) return;
    try {
      sender.send(IPC_CHANNELS.agentStreamEvent, { requestId, event });
    } catch (error) {
      console.warn(
        '[deskbuddy] 发送流式事件失败：',
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  const runChat = async (record: ChatRecord, request: ChatRequest): Promise<void> => {
    const emit = (event: AgentStreamEvent): void => {
      if (event.type === 'start') {
        record.streamId = event.streamId;
        chatsByStreamId.set(event.streamId, record);
      }
      if (isTerminalEvent(event)) {
        record.finished = true;
        // 终态立即清理映射；runChat 的 finally 再兜底一次，避免同 requestId 重启时误删新记录
        if (chatsByRequestId.get(record.requestId) === record) {
          chatsByRequestId.delete(record.requestId);
        }
        if (record.streamId && chatsByStreamId.get(record.streamId) === record) {
          chatsByStreamId.delete(record.streamId);
        }
      }
      sendToSender(record.sender, record.requestId, event);
      services.broadcastAgentEvent(event);
    };

    try {
      await services.host.chat(request, emit, { signal: record.controller.signal });
    } catch (error) {
      // 仅当 host 未发出任何终态事件时合成 error，避免重复
      if (!record.finished) {
        const appError = toAppError(error);
        const fallbackStreamId = record.streamId ?? `stream-${record.requestId}`;
        const errorEvent: AgentStreamEvent = {
          type: 'error',
          streamId: fallbackStreamId,
          ...(request.sessionId ? { sessionId: request.sessionId } : {}),
          error: appError,
        };
        emit(errorEvent);
      }
    } finally {
      if (chatsByRequestId.get(record.requestId) === record) {
        chatsByRequestId.delete(record.requestId);
      }
      if (record.streamId && chatsByStreamId.get(record.streamId) === record) {
        chatsByStreamId.delete(record.streamId);
      }
    }
  };

  // ── Agent：聊天 ──────────────────────────────────────────

  handle(IPC_CHANNELS.agentChatStart, (event, payload: unknown): boolean => {
    const envelope = isRecord(payload) ? payload : {};
    const requestId =
      typeof envelope.requestId === 'string' && envelope.requestId.length > 0
        ? envelope.requestId
        : createId('req');
    const request = normalizeChatRequest(envelope.request);

    const existing = chatsByRequestId.get(requestId);
    if (existing) {
      existing.controller.abort();
      if (chatsByRequestId.get(requestId) === existing) chatsByRequestId.delete(requestId);
      if (existing.streamId && chatsByStreamId.get(existing.streamId) === existing) {
        chatsByStreamId.delete(existing.streamId);
      }
    }

    const controller = new AbortController();
    const record: ChatRecord = {
      requestId,
      streamId: null,
      controller,
      sender: event.sender,
      finished: false,
    };
    chatsByRequestId.set(requestId, record);
    void runChat(record, request);
    return true;
  });

  handle(IPC_CHANNELS.agentChatCancel, (_event, payload: unknown): boolean => {
    let streamId = '';
    let requestId = '';
    if (typeof payload === 'string') {
      requestId = payload;
    } else if (isRecord(payload)) {
      if (typeof payload.streamId === 'string') streamId = payload.streamId;
      if (typeof payload.requestId === 'string') requestId = payload.requestId;
    }
    const record =
      (streamId ? chatsByStreamId.get(streamId) : undefined) ??
      (requestId ? chatsByRequestId.get(requestId) : undefined) ??
      (streamId ? chatsByRequestId.get(streamId) : undefined) ??
      (requestId ? chatsByStreamId.get(requestId) : undefined);
    if (!record) return false;
    record.controller.abort();
    return true;
  });

  // ── Agent：直接调用插件工具 ──────────────────────────────

  handle(
    IPC_CHANNELS.agentInvokeTool,
    async (event, rawRequest: unknown): Promise<PluginResult> => {
      const record = isRecord(rawRequest) ? rawRequest : {};
      const request = {
        pluginId: typeof record.pluginId === 'string' ? record.pluginId : '',
        tool: typeof record.tool === 'string' ? record.tool : '',
        args: record.args,
        ...(typeof record.sessionId === 'string' && record.sessionId.length > 0
          ? { sessionId: record.sessionId }
          : {}),
      };
      const streamId = `tool-${createId('call')}`;
      const sender = event.sender;
      const emit = (streamEvent: AgentStreamEvent): void => {
        sendToSender(sender, streamId, streamEvent);
        services.broadcastAgentEvent(streamEvent);
      };
      try {
        return await services.host.invokeTool(request, { emit, streamId });
      } catch (error) {
        const appError = toAppError(error, 'PLUGIN_FAILED');
        return {
          ok: false,
          tool: request.tool,
          data: null,
          message: appError.message,
          error: appError,
        };
      }
    },
  );

  // ── Agent：插件、会话、确认、轨迹、演出配置 ──────────────

  handle(IPC_CHANNELS.agentGetPlugins, () => services.listPlugins());

  handle(IPC_CHANNELS.agentSetPluginEnabled, (_event, pluginId: unknown, enabled: unknown) =>
    services.setPluginEnabled(pluginId, enabled),
  );

  handle(IPC_CHANNELS.agentGetPluginSettings, (_event, pluginId: unknown) => {
    if (typeof pluginId !== 'string' || !services.registry.get(pluginId)) return {};
    return services.getPluginSettingsMerged(pluginId);
  });

  handle(
    IPC_CHANNELS.agentSavePluginSettings,
    (_event, pluginId: unknown, values: unknown) => services.savePluginSettings(pluginId, values),
  );

  handle(IPC_CHANNELS.agentGetSessions, () => services.listSessions());
  handle(IPC_CHANNELS.agentCreateSession, (_event, title: unknown) => services.createSession(title));
  handle(IPC_CHANNELS.agentDeleteSession, (_event, sessionId: unknown) =>
    services.deleteSession(sessionId),
  );
  handle(IPC_CHANNELS.agentGetSession, (_event, sessionId: unknown) =>
    services.getSession(sessionId),
  );
  handle(IPC_CHANNELS.agentGetTrace, (_event, sessionId: unknown) => services.getTrace(sessionId));

  handle(IPC_CHANNELS.agentConfirm, (_event, requestId: unknown, decision: unknown) =>
    services.confirm(requestId, decision),
  );

  handle(IPC_CHANNELS.agentGetPerformanceConfig, () => services.getPerformancePayload());
  handle(IPC_CHANNELS.agentReloadPerformanceConfig, () => services.reloadPerformanceConfig());
  handle(IPC_CHANNELS.agentGetAtlasAssets, () => services.getAtlasPayload());
  handle(IPC_CHANNELS.agentGetCharacterModel, () => services.getCharacterModelPayload());
  handle(IPC_CHANNELS.agentReloadCharacterModel, () => services.reloadCharacterModel());

  // ── Memory ───────────────────────────────────────────────

  handle(IPC_CHANNELS.memoryList, (_event, category: unknown) => services.listMemory(category));
  handle(IPC_CHANNELS.memorySave, (_event, input: unknown) => services.saveMemory(input));
  handle(IPC_CHANNELS.memoryForget, (_event, memoryId: unknown) => services.forgetMemory(memoryId));
  handle(IPC_CHANNELS.memoryClear, () => services.clearMemory());
  handle(IPC_CHANNELS.memoryGetBond, () => services.getBond());
  handle(IPC_CHANNELS.memorySaveBond, (_event, bond: unknown) => services.saveBond(bond));

  // ── Schedule（定时任务）───────────────────────────────────

  const asId = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

  handle(IPC_CHANNELS.scheduleList, () => services.scheduler.list());
  handle(IPC_CHANNELS.scheduleCreate, (_event, input: unknown) =>
    services.scheduler.create(input as ScheduleInput),
  );
  handle(IPC_CHANNELS.scheduleUpdate, (_event, id: unknown, patch: unknown) =>
    services.scheduler.update(asId(id), patch as SchedulePatch),
  );
  handle(IPC_CHANNELS.scheduleRemove, (_event, id: unknown) =>
    services.scheduler.remove(asId(id)),
  );
  handle(IPC_CHANNELS.scheduleRunNow, (_event, id: unknown) =>
    services.scheduler.runNow(asId(id)),
  );

  // ── MCP（外部 MCP 服务器接入）──────────────────────────────

  handle(IPC_CHANNELS.mcpList, () => services.mcp.list());
  handle(IPC_CHANNELS.mcpCreate, (_event, input: unknown) =>
    services.mcp.create(input as McpServerInput),
  );
  handle(IPC_CHANNELS.mcpUpdate, (_event, id: unknown, patch: unknown) =>
    services.mcp.update(asId(id), patch as McpServerPatch),
  );
  handle(IPC_CHANNELS.mcpRemove, (_event, id: unknown) => services.mcp.remove(asId(id)));
  handle(IPC_CHANNELS.mcpReconnect, (_event, id: unknown) =>
    services.mcp.reconnect(asId(id)),
  );

  // ── Settings ─────────────────────────────────────────────

  handle(IPC_CHANNELS.settingsGet, () => services.getSnapshot());
  handle(IPC_CHANNELS.settingsSave, (_event, request: unknown) => services.saveSettings(request));

  // speech（DeepSeek TTS/ASR）
  handle(IPC_CHANNELS.speechSynthesize, (_event, request: unknown) => services.synthesizeSpeech(request));
  handle(IPC_CHANNELS.speechTranscribe, (_event, request: unknown) => services.transcribeSpeech(request));

  // ── FS ───────────────────────────────────────────────────

  handle(IPC_CHANNELS.fsPickDirectory, (event) =>
    services.pickDirectory(BrowserWindow.fromWebContents(event.sender)),
  );
  handle(IPC_CHANNELS.fsGetQuickAuthorizeDirs, () => services.getQuickAuthorizeDirs());
  handle(IPC_CHANNELS.fsListDirectory, (_event, dirPath: unknown) =>
    services.listDirectory(dirPath),
  );
  handle(IPC_CHANNELS.fsSearchFiles, (_event, filter: unknown) => services.searchFiles(filter));
  handle(IPC_CHANNELS.fsOpenFile, async (_event, filePath: unknown) => ({
    opened: await services.openFile(filePath),
  }));
  handle(IPC_CHANNELS.fsOpenFolder, async (_event, folderPath: unknown) => ({
    opened: await services.openFolder(folderPath),
  }));

  // ── Pet ──────────────────────────────────────────────────

  handle(IPC_CHANNELS.petSetAlwaysOnTop, (_event, value: unknown) =>
    services.setAlwaysOnTop(value),
  );

  on(IPC_CHANNELS.petSetMousePassthrough, (event, ignore: unknown) => {
    windows.setMousePassthrough(event.sender, ignore === true);
  });
  on(IPC_CHANNELS.petMoveBy, (event, dx: unknown, dy: unknown) => {
    windows.moveSenderWindowBy(event.sender, dx, dy);
  });
  on(IPC_CHANNELS.petOpenSettings, () => {
    windows.showSettings();
  });
  on(IPC_CHANNELS.petHideWindow, (event) => {
    windows.hideSenderWindow(event.sender);
  });
  on(IPC_CHANNELS.petShowWindow, (event) => {
    windows.showSenderWindow(event.sender);
  });
  on(IPC_CHANNELS.petMinimizeWindow, (event) => {
    windows.minimizeSenderWindow(event.sender);
  });
  on(IPC_CHANNELS.petReportMood, (_event, mood: unknown) => {
    if (isRecord(mood) && typeof mood.label === 'string') {
      services.broadcast(IPC_CHANNELS.petMoodChange, mood);
    }
  });
  on(IPC_CHANNELS.petToggleChat, () => {
    windows.toggleChat();
  });
  on(IPC_CHANNELS.petShowChat, () => {
    windows.showChat();
  });
  on(IPC_CHANNELS.petTriggerVoice, () => {
    windows.triggerVoiceShortcut();
  });

  return {
    abortChats(): void {
      for (const record of chatsByRequestId.values()) {
        record.controller.abort();
      }
    },
  };
}

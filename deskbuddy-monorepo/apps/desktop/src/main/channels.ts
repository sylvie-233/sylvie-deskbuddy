import type { AgentStreamEvent } from '@deskbuddy/types';

/** 主进程、preload 共用的 IPC 通道名（纯常量，不依赖 electron/node） */
export const IPC_CHANNELS = {
  // agent
  agentChatStart: 'agent:chat-start',
  agentChatCancel: 'agent:chat-cancel',
  agentStreamEvent: 'agent:stream-event',
  agentInvokeTool: 'agent:invoke-tool',
  agentGetPlugins: 'agent:get-plugins',
  agentSetPluginEnabled: 'agent:set-plugin-enabled',
  agentGetPluginSettings: 'agent:get-plugin-settings',
  agentSavePluginSettings: 'agent:save-plugin-settings',
  agentGetSessions: 'agent:get-sessions',
  agentCreateSession: 'agent:create-session',
  agentDeleteSession: 'agent:delete-session',
  agentGetSession: 'agent:get-session',
  agentConfirm: 'agent:confirm',
  agentConfirmRequest: 'agent:confirm-request',
  agentConfirmResolved: 'agent:confirm-resolved',
  agentGetTrace: 'agent:get-trace',
  agentGetPerformanceConfig: 'agent:get-performance-config',
  agentReloadPerformanceConfig: 'agent:reload-performance-config',
  agentGetAtlasAssets: 'agent:get-atlas-assets',
  agentGetCharacterModel: 'agent:get-character-model',
  agentReloadCharacterModel: 'agent:reload-character-model',
  performanceConfig: 'performance:config',
  characterModelUpdated: 'character:model-updated',

  // pet
  petAgentEvent: 'pet:agent-event',
  petStateChange: 'pet:state-change',
  petMoodChange: 'pet:mood-change',
  petBondChange: 'pet:bond-change',
  petSetAlwaysOnTop: 'pet:set-always-on-top',
  petSetMousePassthrough: 'pet:set-mouse-passthrough',
  petMoveBy: 'pet:move-by',
  petOpenSettings: 'pet:open-settings',
  petHideWindow: 'pet:hide-window',
  petShowWindow: 'pet:show-window',
  petMinimizeWindow: 'pet:minimize-window',
  petReportMood: 'pet:report-mood',
  petToggleChat: 'pet:toggle-chat',
  petShowChat: 'pet:show-chat',
  petTriggerVoice: 'pet:trigger-voice',
  petVoiceHotkey: 'pet:voice-hotkey',
  petReminder: 'pet:reminder',

  // schedule（定时任务）
  scheduleList: 'schedule:list',
  scheduleCreate: 'schedule:create',
  scheduleUpdate: 'schedule:update',
  scheduleRemove: 'schedule:remove',
  scheduleRunNow: 'schedule:run-now',
  scheduleChanged: 'schedule:changed',
  /** 主进程 → 聊天窗：定时任务触发自动对话 */
  chatRunPrompt: 'chat:run-prompt',

  // mcp（MCP 服务器接入）
  mcpList: 'mcp:list',
  mcpCreate: 'mcp:create',
  mcpUpdate: 'mcp:update',
  mcpRemove: 'mcp:remove',
  mcpReconnect: 'mcp:reconnect',
  mcpChanged: 'mcp:changed',

  // memory
  memoryList: 'memory:list',
  memorySave: 'memory:save',
  memoryForget: 'memory:forget',
  memoryClear: 'memory:clear',
  memoryGetBond: 'memory:get-bond',
  memorySaveBond: 'memory:save-bond',

  // speech（DeepSeek 云端 TTS/ASR，经主进程调用并复用加密存储的 API Key）
  speechSynthesize: 'speech:synthesize',
  speechTranscribe: 'speech:transcribe',

  // settings
  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  settingsUpdated: 'settings:updated',

  // fs
  fsPickDirectory: 'fs:pick-directory',
  fsGetQuickAuthorizeDirs: 'fs:get-quick-authorize-dirs',
  fsListDirectory: 'fs:list-directory',
  fsSearchFiles: 'fs:search-files',
  fsOpenFile: 'fs:open-file',
  fsOpenFolder: 'fs:open-folder',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

/** 主进程发给发起窗口的流式事件信封（按 requestId 区分并发请求） */
export interface AgentStreamEnvelope {
  requestId: string;
  event: AgentStreamEvent;
}

import { vi } from 'vitest';
import type {
  AgentStreamEvent,
  AppSettings,
  ConfirmDecision,
  ConfirmRequest,
  DeskBuddyPlugin,
  MemoryEntry,
  PerformanceContentConfig,
  PetStateHint,
  PluginLogger,
  PluginPaths,
} from '@deskbuddy/types';
import type { ActionCatalog } from '@deskbuddy/core';
import { AgentHost } from '../src/host';
import { PluginRegistry } from '../src/registry';
import type { LlmHandler } from './helpers';
import {
  FakeLlm,
  createMemoryStub,
  createSettings,
  createTempStorage,
  makePlugin,
  toolCallTool,
} from './helpers';

export interface SummarizeInput {
  path: string;
  fileName: string;
  text: string;
  maxLength?: number;
  signal?: AbortSignal;
}

export interface HarnessOptions {
  handlers?: LlmHandler[];
  plugins?: DeskBuddyPlugin[];
  settings?: AppSettings;
  memories?: MemoryEntry[];
  registryIsEnabled?: (pluginId: string) => boolean;
  pluginSettings?: Record<string, Record<string, unknown>>;
  confirmAction?: (
    request: ConfirmRequest,
    respond: (decision: ConfirmDecision) => boolean,
  ) => void;
  onPetHint?: (hint: PetStateHint) => void;
  onConfirmSettled?: (requestId: string, decision: ConfirmDecision) => void;
  logger?: Partial<PluginLogger>;
  maxToolSteps?: number;
  actionCatalog?: ActionCatalog;
  performanceContent?: PerformanceContentConfig;
  now?: () => number;
}

const cleanups: Array<() => Promise<void>> = [];

export async function cleanupHarnesses(): Promise<void> {
  const pending = cleanups.splice(0);
  await Promise.all(pending.map((cleanup) => cleanup()));
}

export async function createHarness(options: HarnessOptions = {}) {
  const temp = await createTempStorage();
  cleanups.push(temp.cleanup);

  const registry = new PluginRegistry({
    plugins: options.plugins ?? [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])] })],
    ...(options.registryIsEnabled ? { isEnabled: options.registryIsEnabled } : {}),
  });
  const llm = new FakeLlm(options.handlers ?? []);
  const memory = createMemoryStub(options.memories ?? []);
  let currentSettings = options.settings ?? createSettings();
  const events: AgentStreamEvent[] = [];
  const confirmRequests: ConfirmRequest[] = [];
  const confirmSettled: Array<{ requestId: string; decision: ConfirmDecision }> = [];
  const petHints: PetStateHint[] = [];

  const openFile = vi.fn(async (path: string): Promise<boolean> => path.length > 0);
  const openFolder = vi.fn(async (path: string): Promise<boolean> => path.length > 0);
  const summarize = vi.fn(async (input: SummarizeInput): Promise<string> => `摘要:${input.fileName}`);
  const paths: PluginPaths = {
    userDataDir: 'D:/user',
    notesDir: 'D:/user/notes',
    todoDir: 'D:/user/todo',
    memoryDir: 'D:/user/memory',
    logsDir: 'D:/user/logs',
  };

  const hostRef: { current: AgentHost | undefined } = { current: undefined };
  const host = new AgentHost({
    llm,
    registry,
    memory,
    storage: temp.storage,
    getSettings: () => currentSettings,
    getPluginSettings: (pluginId) => options.pluginSettings?.[pluginId] ?? {},
    services: { openFile, openFolder, summarize, paths },
    onPetHint: (hint) => {
      petHints.push(hint);
      options.onPetHint?.(hint);
    },
    onConfirmRequest: (request) => {
      confirmRequests.push(request);
      if (options.confirmAction) {
        options.confirmAction(request, (decision) => {
          return hostRef.current ? hostRef.current.respondConfirm(request.id, decision) : false;
        });
      }
    },
    onConfirmSettled: (requestId, decision) => {
      confirmSettled.push({ requestId, decision });
      options.onConfirmSettled?.(requestId, decision);
    },
    ...(options.logger ? { logger: options.logger } : {}),
    now: options.now ?? (() => 1735689600000),
    ...(options.maxToolSteps !== undefined ? { maxToolSteps: options.maxToolSteps } : {}),
    ...(options.actionCatalog ? { getActionCatalog: () => options.actionCatalog as ActionCatalog } : {}),
    ...(options.performanceContent
      ? { getPerformanceContent: () => options.performanceContent }
      : {}),
  });
  hostRef.current = host;

  const emit = (event: AgentStreamEvent): void => {
    events.push(event);
  };

  return {
    host,
    storage: temp,
    llm,
    memory,
    registry,
    events,
    confirmRequests,
    confirmSettled,
    petHints,
    emit,
    services: { openFile, openFolder, summarize, paths },
    getSettings: (): AppSettings => currentSettings,
    setSettings: (next: AppSettings): void => {
      currentSettings = next;
    },
  };
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;

/** 取数组首项（为空时抛出，便于测试中的类型收窄） */
export function first<T>(items: readonly T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error('期望数组非空');
  return item;
}

/** 按事件类型筛选并收窄类型 */
export function eventsOfType<T extends AgentStreamEvent['type']>(
  events: readonly AgentStreamEvent[],
  type: T,
): Array<Extract<AgentStreamEvent, { type: T }>> {
  return events.filter(
    (event): event is Extract<AgentStreamEvent, { type: T }> => event.type === type,
  );
}

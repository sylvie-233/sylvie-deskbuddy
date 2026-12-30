import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AppSettings,
  DeskBuddyPlugin,
  MemoryEntry,
  MemoryPort,
  PluginHooks,
  PluginManifest,
  PluginPermission,
  PluginSettingDef,
  ToolDefinition,
} from '@deskbuddy/types';
import type {
  ChatCompletionRequest,
  LlmClient,
  LlmStreamEvent,
  LlmToolCall,
} from '@deskbuddy/llm';
import { vi } from 'vitest';
import { LocalStorage } from '@deskbuddy/storage';
import type { SecretCipher } from '@deskbuddy/storage';

export const TEST_API_KEY = 'sk-test-key-123456';

export function createMockCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext) => `enc:${Buffer.from(plaintext, 'utf8').toString('base64')}`,
    decrypt: (ciphertext) => {
      if (!ciphertext.startsWith('enc:')) throw new Error('密文格式非法');
      return Buffer.from(ciphertext.slice('enc:'.length), 'base64').toString('utf8');
    },
  };
}

export interface TempStorage {
  dir: string;
  storage: LocalStorage;
  cleanup: () => Promise<void>;
}

export async function createTempStorage(): Promise<TempStorage> {
  const dir = await mkdtemp(join(tmpdir(), 'deskbuddy-agent-host-'));
  const storage = new LocalStorage({ userDataDir: dir, cipher: createMockCipher() });
  await storage.init();
  return { dir, storage, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export function createSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  const base: AppSettings = {
    model: {
      provider: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: TEST_API_KEY,
      model: 'test-model',
      temperature: 0.7,
      maxOutputTokens: 2048,
    },
    speech: { asrEnabled: false, ttsEnabled: false },
    personality: { name: 'Sylvie', persona: '温柔活泼的桌面伙伴', greeting: '你好呀，我是 Sylvie～' },
    privacy: { privacyMode: false, uploadDocumentConfirmed: false },
    authorizedDirs: ['D:/docs/allowed'],
    plugins: {},
    pluginSettings: {},
  };
  return {
    ...base,
    ...overrides,
    model: { ...base.model, ...(overrides.model ?? {}) },
    speech: { ...base.speech, ...(overrides.speech ?? {}) },
    personality: { ...base.personality, ...(overrides.personality ?? {}) },
    privacy: { ...base.privacy, ...(overrides.privacy ?? {}) },
  };
}

export function createMemoryStub(entries: MemoryEntry[] = []): MemoryPort & {
  recall: ReturnType<typeof vi.fn>;
  remember: ReturnType<typeof vi.fn>;
} {
  return {
    recall: vi.fn(async () => entries),
    remember: vi.fn(async () => {
      throw new Error('not implemented');
    }),
    forget: vi.fn(async () => false),
    list: vi.fn(async () => entries),
    clear: vi.fn(async () => 0),
  };
}

export function makeMemoryEntry(
  id: string,
  category: MemoryEntry['category'],
  content: string,
  writable = category !== 'personality',
): MemoryEntry {
  return {
    id,
    category,
    content,
    tags: [],
    createdAt: 1000,
    updatedAt: 2000,
    writable,
  };
}

export function makeTool(name = 'echo', overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name,
    description: `工具 ${name}`,
    parameters: {
      type: 'object',
      properties: {},
    },
    ...overrides,
  };
}

export interface FakePluginOptions {
  id?: string;
  name?: string;
  description?: string;
  tools?: ToolDefinition[];
  permissions?: PluginPermission[];
  settings?: PluginSettingDef[];
  hooks?: PluginHooks;
  execute?: DeskBuddyPlugin['execute'];
  onEnable?: () => void | Promise<void>;
  onDisable?: () => void | Promise<void>;
  onUnload?: DeskBuddyPlugin['onUnload'];
}

export function makePlugin(options: FakePluginOptions = {}): DeskBuddyPlugin {
  const id = options.id ?? 'echo';
  const manifest: PluginManifest = {
    id,
    name: options.name ?? `插件-${id}`,
    version: '1.0.0',
    description: options.description ?? '测试插件',
    permissions: options.permissions ?? [],
    tools: options.tools ?? [makeTool()],
    cards: [],
    hooks: options.hooks ?? {},
    entry: 'index.js',
  };
  if (options.settings !== undefined) manifest.settings = options.settings;

  return {
    manifest,
    execute:
      options.execute ??
      (async (toolName, args) => ({ ok: true, tool: toolName, data: args, message: '完成' })),
    ...(options.onEnable ? { onEnable: options.onEnable } : {}),
    ...(options.onDisable ? { onDisable: options.onDisable } : {}),
    ...(options.onUnload ? { onUnload: options.onUnload } : {}),
  };
}

export type LlmHandler = (
  request: ChatCompletionRequest,
  index: number,
) => AsyncIterable<LlmStreamEvent>;

export class FakeLlm implements LlmClient {
  readonly requests: ChatCompletionRequest[] = [];
  private readonly handlers: LlmHandler[];

  constructor(handlers: LlmHandler[]) {
    this.handlers = handlers;
  }

  chatStream(request: ChatCompletionRequest): AsyncIterable<LlmStreamEvent> {
    const index = this.requests.length;
    this.requests.push(request);
    const handler = this.handlers[index] ?? this.handlers[this.handlers.length - 1];
    if (!handler) {
      return (async function* empty(): AsyncGenerator<LlmStreamEvent> {
        yield { type: 'done' };
      })();
    }
    return handler(request, index);
  }
}

export function scriptEvents(events: LlmStreamEvent[]): LlmHandler {
  return async function* run(): AsyncGenerator<LlmStreamEvent> {
    for (const event of events) {
      yield event;
    }
  };
}

export function textEvents(text: string, chunkSize = 4): LlmStreamEvent[] {
  const events: LlmStreamEvent[] = [];
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    events.push({ type: 'text_delta', delta: text.slice(offset, offset + chunkSize) });
  }
  events.push({ type: 'done', finishReason: 'stop' });
  return events;
}

export interface ScriptedToolCall {
  id?: string;
  name: string;
  args?: unknown;
  rawArgs?: string;
}

export function toolCallEvents(
  calls: ScriptedToolCall[],
  options: { text?: string; withDeltas?: boolean; withDeltasOnly?: boolean } = {},
): LlmStreamEvent[] {
  const events: LlmStreamEvent[] = [];
  if (options.text) {
    events.push({ type: 'text_delta', delta: options.text });
  }
  calls.forEach((call, index) => {
    const id = call.id ?? `call_${index + 1}`;
    const argsText =
      call.rawArgs !== undefined
        ? call.rawArgs
        : JSON.stringify(call.args === undefined ? {} : call.args);
    if (options.withDeltas || options.withDeltasOnly) {
      events.push({
        type: 'tool_call_delta',
        index,
        id,
        name: call.name,
        argumentsDelta: argsText,
      });
    }
    if (!options.withDeltasOnly) {
      const toolCall: LlmToolCall = {
        id,
        type: 'function',
        function: { name: call.name, arguments: argsText },
      };
      events.push({ type: 'tool_call', toolCall });
    }
  });
  events.push({ type: 'done', finishReason: 'tool_calls' });
  return events;
}

export function makeAbortError(message = 'aborted'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export function toolCallTool(name: string, required: string[] = []): ToolDefinition {
  return makeTool(name, {
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        query: { type: 'string' },
      },
      required,
    },
  });
}

export function waitTick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export { vi };

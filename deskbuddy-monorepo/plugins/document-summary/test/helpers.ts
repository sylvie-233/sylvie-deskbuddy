import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDefaultAppSettings } from '@deskbuddy/core';
import type {
  AppSettings,
  ConfirmDecision,
  MemoryPort,
  PetStateHint,
  PluginContext,
  PluginHostServices,
} from '@deskbuddy/types';
import { vi } from 'vitest';

export type ConfirmInput = Parameters<PluginHostServices['confirm']>[0];
export type SummarizeInput = Parameters<PluginHostServices['summarize']>[0];

export interface FakeContextOptions {
  root: string;
  authorizedDirs?: string[];
  privacyMode?: boolean;
  uploadDocumentConfirmed?: boolean;
  pluginSettings?: Record<string, unknown>;
  signal?: AbortSignal;
  confirm?: (request: ConfirmInput) => Promise<ConfirmDecision>;
  summarize?: (input: SummarizeInput) => Promise<string>;
  /** 模拟宿主未提供摘要能力 */
  omitSummarize?: boolean;
  pluginId?: string;
}

export interface TempWorkspace {
  root: string;
  outsideDir: string;
  cleanup: () => Promise<void>;
}

export async function createTempWorkspace(): Promise<TempWorkspace> {
  const root = await mkdtemp(path.join(tmpdir(), 'deskbuddy-doc-root-'));
  const outsideDir = await mkdtemp(path.join(tmpdir(), 'deskbuddy-doc-outside-'));
  return {
    root,
    outsideDir,
    async cleanup(): Promise<void> {
      await Promise.all([
        rm(root, { recursive: true, force: true }),
        rm(outsideDir, { recursive: true, force: true }),
      ]);
    },
  };
}

export async function writeFixture(dir: string, name: string, content: string | Uint8Array): Promise<string> {
  const filePath = path.join(dir, name);
  if (typeof content === 'string') {
    await writeFile(filePath, content, 'utf8');
  } else {
    await writeFile(filePath, content);
  }
  return filePath;
}

function createMemoryStub(): MemoryPort {
  const now = 1_700_000_000_000;
  return {
    remember: async (input) => ({
      id: input.id ?? 'memory-1',
      category: input.category,
      content: input.content,
      tags: input.tags ?? [],
      ...(input.sourceSessionId !== undefined ? { sourceSessionId: input.sourceSessionId } : {}),
      createdAt: now,
      updatedAt: now,
      writable: input.category !== 'personality',
    }),
    recall: async () => [],
    forget: async () => false,
    list: async () => [],
    clear: async () => 0,
  };
}

export function createFakeContext(options: FakeContextOptions) {
  const authorizedDirs = options.authorizedDirs ?? [options.root];
  const appSettings: AppSettings = createDefaultAppSettings();
  appSettings.authorizedDirs = [...authorizedDirs];
  appSettings.privacy = {
    privacyMode: options.privacyMode ?? false,
    uploadDocumentConfirmed: options.uploadDocumentConfirmed ?? true,
  };

  const confirmMock = vi.fn(
    options.confirm ??
      (async (_request: ConfirmInput): Promise<ConfirmDecision> => ({ approved: true })),
  );
  const summarizeMock = vi.fn(
    options.summarize ??
      (async (_input: SummarizeInput): Promise<string> => '这是模型生成的要点摘要。'),
  );
  const suggestPetStateMock = vi.fn((_hint: PetStateHint): void => undefined);
  const openFileMock = vi.fn(async (_filePath: string): Promise<boolean> => true);
  const openFolderMock = vi.fn(async (_folderPath: string): Promise<boolean> => true);

  const services: PluginHostServices = {
    getAppSettings: () => appSettings,
    getAuthorizedDirs: () => [...authorizedDirs],
    openFile: openFileMock,
    openFolder: openFolderMock,
    summarize: summarizeMock,
    suggestPetState: suggestPetStateMock,
    confirm: confirmMock,
    memory: createMemoryStub(),
    paths: {
      userDataDir: options.root,
      notesDir: options.root,
      todoDir: options.root,
      memoryDir: options.root,
      logsDir: options.root,
    },
    now: () => 1_700_000_000_000,
  };

  if (options.omitSummarize === true) {
    delete (services as Partial<PluginHostServices>).summarize;
  }

  const context: PluginContext = {
    pluginId: options.pluginId ?? 'document-summary',
    pluginSettings: options.pluginSettings ?? {},
    appSettings,
    authorizedDirs,
    services,
    logger: {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  };

  return {
    context,
    appSettings,
    confirmMock,
    summarizeMock,
    suggestPetStateMock,
    openFileMock,
    openFolderMock,
  };
}

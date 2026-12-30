import { lstat, mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PluginContext, PluginHostServices, PluginLogger } from '@deskbuddy/types';
import { vi } from 'vitest';

/** 固定时间戳（UTC），便于精确筛选与排序断言 */
export const TIMES = {
  jan: Date.UTC(2024, 0, 10, 12, 0, 0),
  feb: Date.UTC(2024, 1, 10, 12, 0, 0),
  mar: Date.UTC(2024, 2, 10, 12, 0, 0),
  marLater: Date.UTC(2024, 2, 10, 12, 0, 1),
  apr: Date.UTC(2024, 3, 10, 12, 0, 0),
  may: Date.UTC(2024, 4, 10, 12, 0, 0),
  jun: Date.UTC(2024, 5, 10, 12, 0, 0),
  jul: Date.UTC(2024, 6, 10, 12, 0, 0),
  aug: Date.UTC(2024, 7, 10, 12, 0, 0),
  sep: Date.UTC(2024, 8, 10, 12, 0, 0),
  oct: Date.UTC(2024, 9, 10, 12, 0, 0),
  nov: Date.UTC(2024, 10, 10, 12, 0, 0),
  dec: Date.UTC(2024, 11, 10, 12, 0, 0),
} as const;

export const SIZES = {
  aMd: Buffer.byteLength('alpha note\n'),
  bPdf: 2048,
  reportDocx: 1000,
  q1Budget: 500,
  deepNote: Buffer.byteLength('deep content'),
  nodeModulesX: 1,
  imagePng: 300,
  readmeTxt: Buffer.byteLength('readme'),
  bigBin: 5000,
  emptyTxt: 0,
  hiddenNote: Buffer.byteLength('hidden note content'),
  hiddenSecret: Buffer.byteLength('secret'),
  appDataSystem: Buffer.byteLength('system'),
  envFile: Buffer.byteLength('SECRET=1'),
} as const;

export function fill(size: number, byte = 0x61): Buffer {
  return Buffer.alloc(size, byte);
}

export async function writeFixtureFile(
  filePath: string,
  content: string | Uint8Array,
  mtimeMs: number,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
  const when = new Date(mtimeMs);
  await utimes(filePath, when, when);
}

export interface MainFixture {
  base: string;
  root: string;
  outsideRoot: string;
  secondRoot: string;
  missingRoot: string;
  files: {
    aMd: string;
    bPdf: string;
    hiddenNote: string;
    reportDocx: string;
    q1Budget: string;
    deepNote: string;
    imagePng: string;
    readmeTxt: string;
    bigBin: string;
    emptyTxt: string;
    nodeModulesX: string;
    hiddenSecret: string;
    appDataSystem: string;
    envFile: string;
    outsideLeak: string;
  };
  dirs: {
    notes: string;
    docs: string;
    nested: string;
  };
  cleanup: () => Promise<void>;
}

/** 创建主测试目录树（含隐藏/系统目录、深层嵌套、node_modules 与外部目录） */
export async function createMainFixture(): Promise<MainFixture> {
  const tempBase = await mkdtemp(path.join(os.tmpdir(), 'deskbuddy-file-search-'));
  const base = await realpath(tempBase);
  const root = path.join(base, 'main');
  const outsideRoot = path.join(base, 'outside');
  const secondRoot = path.join(base, 'second');
  const missingRoot = path.join(base, 'missing');

  await mkdir(root, { recursive: true });
  await mkdir(outsideRoot, { recursive: true });
  await mkdir(secondRoot, { recursive: true });

  const notes = path.join(root, 'notes');
  const docs = path.join(root, 'docs');
  const nested = path.join(docs, 'nested');
  const files = {
    aMd: path.join(notes, 'a.md'),
    bPdf: path.join(notes, 'b.pdf'),
    hiddenNote: path.join(notes, '.hidden-note.txt'),
    reportDocx: path.join(docs, 'report.docx'),
    q1Budget: path.join(docs, 'Q1 Budget.xlsx'),
    deepNote: path.join(nested, 'deep-note.txt'),
    imagePng: path.join(root, 'image.png'),
    readmeTxt: path.join(root, 'README.TXT'),
    bigBin: path.join(root, 'big.bin'),
    emptyTxt: path.join(root, 'empty.txt'),
    nodeModulesX: path.join(root, 'node_modules', 'x.txt'),
    hiddenSecret: path.join(root, '.hidden', 'secret.txt'),
    appDataSystem: path.join(root, 'AppData', 'system.txt'),
    envFile: path.join(root, '.env'),
    outsideLeak: path.join(outsideRoot, 'leak.txt'),
  };

  await writeFixtureFile(files.aMd, 'alpha note\n', TIMES.jan);
  await writeFixtureFile(files.bPdf, fill(SIZES.bPdf, 0x62), TIMES.feb);
  await writeFixtureFile(files.hiddenNote, 'hidden note content', TIMES.nov);
  await writeFixtureFile(files.reportDocx, fill(SIZES.reportDocx, 0x63), TIMES.mar);
  await writeFixtureFile(files.q1Budget, fill(SIZES.q1Budget, 0x64), TIMES.marLater);
  await writeFixtureFile(files.deepNote, 'deep content', TIMES.jun);
  await writeFixtureFile(files.imagePng, fill(SIZES.imagePng, 0x65), TIMES.apr);
  await writeFixtureFile(files.readmeTxt, 'readme', TIMES.may);
  await writeFixtureFile(files.bigBin, fill(SIZES.bigBin, 0x66), TIMES.aug);
  await writeFixtureFile(files.emptyTxt, '', TIMES.sep);
  await writeFixtureFile(files.nodeModulesX, 'x', TIMES.jul);
  await writeFixtureFile(files.hiddenSecret, 'secret', TIMES.oct);
  await writeFixtureFile(files.appDataSystem, 'system', TIMES.oct);
  await writeFixtureFile(files.envFile, 'SECRET=1', TIMES.dec);
  await writeFixtureFile(files.outsideLeak, 'leak outside', TIMES.nov);

  return {
    base,
    root,
    outsideRoot,
    secondRoot,
    missingRoot,
    files,
    dirs: { notes, docs, nested },
    cleanup: async () => {
      await rm(base, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    },
  };
}

/** 创建包含 count 个文本文件的目录（默认 205，用于上限/截断测试） */
export async function createManyRoot(base: string, count = 205): Promise<string> {
  const dir = path.join(base, `many-${count}`);
  await mkdir(dir, { recursive: true });
  for (let i = 1; i <= count; i += 1) {
    const name = `file-${String(i).padStart(3, '0')}.txt`;
    await writeFile(path.join(dir, name), 'x');
  }
  return dir;
}

/** 创建超深目录链：d01..d13，d12 内放 ok-depth.txt，d13 内放 too-deep.txt */
export async function createDepthRoot(base: string): Promise<string> {
  const root = path.join(base, 'depth');
  let current = root;
  await mkdir(current, { recursive: true });
  for (let i = 1; i <= 13; i += 1) {
    current = path.join(current, `d${String(i).padStart(2, '0')}`);
    await mkdir(current);
  }
  await writeFile(path.join(current, 'too-deep.txt'), 'deep');
  const d12 = path.join(root, ...Array.from({ length: 12 }, (_, i) => `d${String(i + 1).padStart(2, '0')}`));
  await writeFile(path.join(d12, 'ok-depth.txt'), 'ok');
  return root;
}

export interface TestContextOptions {
  authorizedDirs?: string[];
  omitAuthorizedDirs?: boolean;
  getAuthorizedDirs?: () => string[];
  openFile?: (filePath: string) => Promise<boolean>;
  openFolder?: (dirPath: string) => Promise<boolean>;
  pluginSettings?: Record<string, unknown>;
  signal?: AbortSignal;
}

/** 构造插件调用上下文与可断言的宿主 mock */
export function createTestContext(options: TestContextOptions = {}) {
  const authorizedDirs = options.authorizedDirs ?? [];
  const openFile = vi.fn(options.openFile ?? (async (_filePath: string) => true));
  const openFolder = vi.fn(options.openFolder ?? (async (_dirPath: string) => true));
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const getAuthorizedDirs = vi.fn(options.getAuthorizedDirs ?? (() => authorizedDirs));
  const services = {
    getAuthorizedDirs,
    openFile,
    openFolder,
  } as unknown as PluginHostServices;

  const base: Record<string, unknown> = {
    pluginId: 'file-search',
    pluginSettings: options.pluginSettings ?? {},
    appSettings: {},
    services,
    logger: logger as unknown as PluginLogger,
  };
  if (!options.omitAuthorizedDirs) {
    base.authorizedDirs = authorizedDirs;
  }
  if (options.signal) {
    base.signal = options.signal;
  }

  return {
    context: base as unknown as PluginContext,
    openFile,
    openFolder,
    logger,
    getAuthorizedDirs,
  };
}

function isUnsupportedLinkError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS' || code === 'EINVAL' || code === 'UNKNOWN';
}

/** 创建目录符号链接（Windows 使用 junction，避免管理员权限要求）；不支持时返回 false */
export async function tryCreateDirLink(target: string, linkPath: string): Promise<boolean> {
  try {
    await symlink(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch (error) {
    if (isUnsupportedLinkError(error)) return false;
    throw error;
  }
}

/** 创建文件符号链接；权限不足/不支持时返回 false（供测试跳过） */
export async function tryCreateFileLink(target: string, linkPath: string): Promise<boolean> {
  try {
    await symlink(target, linkPath, 'file');
    return true;
  } catch (error) {
    if (isUnsupportedLinkError(error)) return false;
    throw error;
  }
}

/** 读取链接的 lstat 是否存在（测试辅助） */
export async function pathExists(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch {
    return false;
  }
}

import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { DEFAULT_VOICE_SHORTCUT } from '@deskbuddy/core';
import type { PetDisplaySettings, SpeechSettings } from '@deskbuddy/types';

/** 设置中快捷键为空时的兜底值 */
export const DEFAULT_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+D';

function safeAppPath(name: 'userData' | 'appPath' | 'resourcesPath'): string {
  try {
    if (name === 'appPath') return app.getAppPath();
    if (name === 'resourcesPath') return process.resourcesPath;
    return app.getPath('userData');
  } catch {
    return '';
  }
}

/**
 * 应用 DESKBUDDY_USER_DATA 覆盖 userData（E2E 隔离用）。
 * 必须在 app ready 之前、requestSingleInstanceLock 之前调用。
 * app.setPath('userData') 要求目录已存在，这里先递归创建。
 */
export function applyUserDataOverride(): string | null {
  const raw = process.env.DESKBUDDY_USER_DATA?.trim();
  if (!raw) return null;
  const dir = path.resolve(raw);
  try {
    mkdirSync(dir, { recursive: true });
    app.setPath('userData', dir);
    return dir;
  } catch (error) {
    console.warn(
      '[deskbuddy] 无法应用 DESKBUDDY_USER_DATA 覆盖：',
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

/**
 * 解析演出配置目录，优先级：
 * 1. DESKBUDDY_CONFIG_DIR
 * 2. 打包态 process.resourcesPath/config（存在时）
 * 3. 开发态 app.getAppPath()/config
 * 4. process.cwd()/config
 * 5. __dirname 相对 apps/desktop/config（.vite/build 两级上溯）
 * 6. process.resourcesPath/config（兜底）
 */
function safeResourcesPath(): string {
  try {
    return typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
  } catch {
    return '';
  }
}

export function resolveConfigDir(): string {
  const fromEnv = process.env.DESKBUDDY_CONFIG_DIR?.trim();
  if (fromEnv) return path.resolve(fromEnv);

  const resourcesPath = safeResourcesPath();
  const resourcesConfig = resourcesPath ? path.join(resourcesPath, 'config') : '';
  if (app.isPackaged && resourcesConfig && existsSync(resourcesConfig)) return resourcesConfig;

  const appPath = safeAppPath('appPath');
  const candidates: string[] = [];
  if (appPath) candidates.push(path.join(appPath, 'config'));
  candidates.push(path.join(process.cwd(), 'config'));
  candidates.push(path.resolve(__dirname, '..', '..', 'config'));
  if (resourcesConfig) candidates.push(resourcesConfig);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0] ?? path.join(process.cwd(), 'config');
}

/** 托盘图标：打包态 resources/tray.png；开发态 app.getAppPath()/assets/tray.png */
export function resolveTrayIconPath(): string {
  const resourcesPath = safeResourcesPath();
  const resourcesTray = resourcesPath ? path.join(resourcesPath, 'tray.png') : '';
  if (app.isPackaged && resourcesTray && existsSync(resourcesTray)) return resourcesTray;

  const appPath = safeAppPath('appPath');
  const candidates: string[] = [];
  if (appPath) candidates.push(path.join(appPath, 'assets', 'tray.png'));
  candidates.push(path.join(process.cwd(), 'assets', 'tray.png'));
  candidates.push(path.resolve(__dirname, '..', '..', 'assets', 'tray.png'));
  if (resourcesTray) candidates.push(resourcesTray);
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'assets', 'tray.png'));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0] ?? path.join(process.cwd(), 'assets', 'tray.png');
}

/** settings.pet.shortcut 为空时回退 CommandOrControl+Shift+D */
export function resolveShortcutAccelerator(pet?: Pick<PetDisplaySettings, 'shortcut'> | null): string {
  const raw = typeof pet?.shortcut === 'string' ? pet.shortcut.trim() : '';
  return raw.length > 0 ? raw : DEFAULT_SHORTCUT_ACCELERATOR;
}

/**
 * 解析全局语音输入快捷键：缺省回退 Alt+V；显式留空表示不注册全局热键。
 */
export function resolveVoiceShortcutAccelerator(
  speech?: Pick<SpeechSettings, 'voiceShortcut'> | null,
): string {
  if (typeof speech?.voiceShortcut === 'string') return speech.voiceShortcut.trim();
  return DEFAULT_VOICE_SHORTCUT;
}

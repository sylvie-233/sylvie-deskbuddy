import { app } from 'electron';
import type { CharacterModelPayload } from '@deskbuddy/types';
import { loadCharacterModelFromDirectory, resolveCharacterModelDir } from './characterModelLoader';

export interface CharacterModelLoadOptions {
  userDataDir: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function safeIsPackaged(): boolean {
  try {
    return app.isPackaged === true;
  } catch {
    return false;
  }
}

function safeAppPath(): string {
  try {
    return app.getAppPath();
  } catch {
    return '';
  }
}

function safeResourcesPath(): string {
  try {
    return typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
  } catch {
    return '';
  }
}

/** 解析当前桌面应用环境下的角色模型包目录（见 characterModelLoader.resolveCharacterModelDir） */
export function resolveCharacterModelDirForApp(userDataDir: string): string | null {
  return resolveCharacterModelDir({
    userDataDir,
    envDir: process.env.DESKBUDDY_MODEL_DIR,
    packaged: safeIsPackaged(),
    resourcesPath: safeResourcesPath(),
    appPath: safeAppPath(),
    cwd: process.cwd(),
    dirname: typeof __dirname === 'string' ? __dirname : undefined,
  });
}

/**
 * 加载角色模型包；各候选目录均未找到模型包时返回 null。
 * 找到但校验/读取失败返回 status:'invalid'（不抛出异常），宠物窗据此回退图集/占位角色。
 */
export async function loadCharacterModel(
  options: CharacterModelLoadOptions,
): Promise<CharacterModelPayload | null> {
  try {
    const modelDir = resolveCharacterModelDirForApp(options.userDataDir);
    if (!modelDir) {
      console.warn('[deskbuddy] 未找到角色模型包，回退图集/程序化占位角色');
      return null;
    }
    return await loadCharacterModelFromDirectory(modelDir);
  } catch (error) {
    const message = errorMessage(error);
    console.warn('[deskbuddy] 加载角色模型包异常，回退图集/程序化占位角色：', message);
    return {
      loadedFrom: '',
      status: 'invalid',
      document: null,
      images: {},
      errors: [message],
      warnings: [],
    };
  }
}

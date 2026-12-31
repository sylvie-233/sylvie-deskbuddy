/// <reference types="vite/client" />

import type { DesktopApi } from '@deskbuddy/types';
import type { PetCharacterModelDebugState } from '@deskbuddy/phaser';

/** 宠物窗只读调试快照（供开发排查与 E2E 断言） */
export interface PetWindowDebugSnapshot {
  /** 主进程返回的模型包状态；未配置时 none */
  modelPayloadStatus: 'ready' | 'invalid' | 'none';
  modelLoadedFrom: string | null;
  scene: PetCharacterModelDebugState | null;
}

declare global {
  interface Window {
    /** Preload 通过 contextBridge 暴露的白名单 API */
    deskBuddy: DesktopApi;
    /** 宠物窗挂载时提供的只读调试快照，卸载后移除 */
    __deskBuddyPetDebug?: () => PetWindowDebugSnapshot | null;
  }
}

export {};

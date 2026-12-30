/// <reference types="vite/client" />

import type { DesktopApi } from '@deskbuddy/types';

declare global {
  interface Window {
    /** Preload 通过 contextBridge 暴露的白名单 API */
    deskBuddy: DesktopApi;
  }
}

export {};

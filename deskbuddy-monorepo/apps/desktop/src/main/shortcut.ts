import { globalShortcut } from 'electron';
import { DEFAULT_SHORTCUT_ACCELERATOR } from './paths';
import type { WindowManager } from './windows';

/**
 * 全局快捷键管理：注册 settings.pet.shortcut（空则 CommandOrControl+Shift+D）。
 * 注册失败（被占用/非法）仅记录警告，不崩溃；设置保存后可重新 apply。
 */
export class ShortcutManager {
  private readonly windows: WindowManager;
  private current: string | null = null;

  constructor(windows: WindowManager) {
    this.windows = windows;
  }

  apply(accelerator: string): void {
    const next = accelerator.trim() || DEFAULT_SHORTCUT_ACCELERATOR;
    this.unregister();
    try {
      const registered = globalShortcut.register(next, () => {
        this.windows.toggleChat();
      });
      if (registered) {
        this.current = next;
      } else {
        console.warn(`[deskbuddy] 全局快捷键注册失败（可能被其他程序占用）：${next}`);
      }
    } catch (error) {
      console.warn(
        `[deskbuddy] 全局快捷键无效：${next}`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  unregister(): void {
    if (!this.current) return;
    const accelerator = this.current;
    this.current = null;
    try {
      globalShortcut.unregister(accelerator);
    } catch {
      // 忽略注销失败
    }
  }

  unregisterAll(): void {
    this.current = null;
    try {
      globalShortcut.unregisterAll();
    } catch {
      // 忽略注销失败
    }
  }
}

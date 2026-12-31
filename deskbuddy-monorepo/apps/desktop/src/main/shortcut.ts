import { globalShortcut } from 'electron';
import { DEFAULT_SHORTCUT_ACCELERATOR } from './paths';
import type { WindowManager } from './windows';

/**
 * 全局快捷键管理：
 * - settings.pet.shortcut：唤起/收起聊天窗（空则 CommandOrControl+Shift+D）；
 * - settings.speech.voiceShortcut：开始/结束语音输入（默认 Alt+V，留空禁用）。
 * 注册失败（被占用/非法）仅记录警告，不崩溃；设置保存后可重新 apply。
 */
export class ShortcutManager {
  private readonly windows: WindowManager;
  private current: string | null = null;
  private currentVoice: string | null = null;

  constructor(windows: WindowManager) {
    this.windows = windows;
  }

  apply(accelerator: string, voiceAccelerator = ''): void {
    const next = accelerator.trim() || DEFAULT_SHORTCUT_ACCELERATOR;
    const voice = typeof voiceAccelerator === 'string' ? voiceAccelerator.trim() : '';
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

    if (!voice) return;
    if (voice === next) {
      console.warn(`[deskbuddy] 语音快捷键与唤起聊天快捷键相同，已跳过错开注册：${voice}`);
      return;
    }
    try {
      const registered = globalShortcut.register(voice, () => {
        this.windows.triggerVoiceShortcut();
      });
      if (registered) {
        this.currentVoice = voice;
      } else {
        console.warn(`[deskbuddy] 全局语音快捷键注册失败（可能被其他程序占用）：${voice}`);
      }
    } catch (error) {
      console.warn(
        `[deskbuddy] 全局语音快捷键无效：${voice}`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  unregister(): void {
    const accelerators = [this.current, this.currentVoice];
    this.current = null;
    this.currentVoice = null;
    for (const accelerator of accelerators) {
      if (!accelerator) continue;
      try {
        globalShortcut.unregister(accelerator);
      } catch {
        // 忽略注销失败
      }
    }
  }

  unregisterAll(): void {
    this.current = null;
    this.currentVoice = null;
    try {
      globalShortcut.unregisterAll();
    } catch {
      // 忽略注销失败
    }
  }
}

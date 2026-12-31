/* global MAIN_WINDOW_VITE_DEV_SERVER_URL, MAIN_WINDOW_VITE_NAME */
import path from 'node:path';
import { BrowserWindow } from 'electron';
import type { WebContents, WebPreferences } from 'electron';
import type { ScheduleFiredPayload } from '@deskbuddy/types';
import type { AppServices } from './services';
import { IPC_CHANNELS } from './channels';
import { createSecurityPolicy, hardenWebContents, installSessionSecurity } from './security';
import type { SecurityPolicy } from './security';
import { WindowStateStore } from './windowState';
import type { WindowBounds } from './windowState';

export interface AppLifecycle {
  quitting: boolean;
}

export type WindowKind = 'pet' | 'chat' | 'settings';

const PET_WIDTH = 420;
const PET_HEIGHT = 560;
const CHAT_WIDTH = 440;
const CHAT_HEIGHT = 680;
const SETTINGS_WIDTH = 920;
const SETTINGS_HEIGHT = 700;
const READY_FALLBACK_MS = 400;

function readDevServerUrl(): string | null {
  try {
    const value: unknown =
      typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== 'undefined' ? MAIN_WINDOW_VITE_DEV_SERVER_URL : null;
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}

function readViteWindowName(): string {
  try {
    const value: unknown = typeof MAIN_WINDOW_VITE_NAME !== 'undefined' ? MAIN_WINDOW_VITE_NAME : 'main_window';
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : 'main_window';
  } catch {
    return 'main_window';
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shouldOpenDevTools(): boolean {
  return process.env.DESKBUDDY_E2E_DEVTOOLS === '1';
}

/**
 * 窗口管理：宠物窗（透明置顶）、对话窗（懒创建，关闭隐藏）、设置窗（单例）。
 * 负责加载渲染入口、安全加固、窗口状态持久化、鼠标穿透/移动与发送方窗口操作。
 */
export class WindowManager {
  private readonly services: AppServices;
  private readonly lifecycle: AppLifecycle;
  private readonly policy: SecurityPolicy;
  private readonly windowState: WindowStateStore;

  private petWindow: BrowserWindow | null = null;
  private chatWindow: BrowserWindow | null = null;
  private chatReady = false;
  private settingsWindow: BrowserWindow | null = null;
  private settingsReady = false;

  private pendingShowChat = false;
  private pendingVoiceHotkey = false;
  private pendingRunPrompt: ScheduleFiredPayload | null = null;
  private pendingShowSettings = false;

  private moveRemainderX = 0;
  private moveRemainderY = 0;

  constructor(services: AppServices, lifecycle: AppLifecycle) {
    this.services = services;
    this.lifecycle = lifecycle;
    this.windowState = new WindowStateStore(services.userDataDir);

    const rendererHtmlPath = path.join(__dirname, '../renderer', readViteWindowName(), 'index.html');
    this.policy = createSecurityPolicy(readDevServerUrl(), rendererHtmlPath);
    // session 权限策略需在任何窗口创建前安装
    installSessionSecurity(this.policy);
  }

  /** 供 IPC 发送方校验复用同一份受信任来源策略 */
  getSecurityPolicy(): SecurityPolicy {
    return this.policy;
  }

  private webPreferences(): WebPreferences {
    return {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      webviewTag: false,
      spellcheck: false,
    };
  }

  private loadRenderer(win: BrowserWindow, kind: WindowKind): void {
    if (this.policy.devServerUrl) {
      try {
        const url = new URL(this.policy.devServerUrl);
        url.searchParams.set('window', kind);
        void win.loadURL(url.toString()).catch((error: unknown) => {
          console.warn(`[deskbuddy] 加载 ${kind} 渲染页失败：`, errorMessage(error));
        });
        return;
      } catch (error) {
        console.warn('[deskbuddy] 解析开发服务器地址失败，回退本地文件：', errorMessage(error));
      }
    }
    void win.loadFile(this.policy.rendererHtmlPath, { query: { window: kind } }).catch((error: unknown) => {
      console.warn(`[deskbuddy] 加载 ${kind} 渲染页失败：`, errorMessage(error));
    });
  }

  private maybeOpenDevTools(win: BrowserWindow): void {
    if (!shouldOpenDevTools() || win.isDestroyed()) return;
    try {
      win.webContents.openDevTools({ mode: 'detach' });
    } catch (error) {
      console.warn('[deskbuddy] 打开开发者工具失败：', errorMessage(error));
    }
  }

  private ensureReadyFallback(win: BrowserWindow, onReady: () => void): void {
    let fired = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fire = (): void => {
      if (fired) return;
      fired = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!win.isDestroyed()) onReady();
    };
    win.once('ready-to-show', fire);
    win.webContents.once('did-finish-load', () => {
      if (fired) return;
      timer = setTimeout(fire, READY_FALLBACK_MS);
    });
    win.once('closed', () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    });
  }

  // ── 宠物窗 ───────────────────────────────────────────────

  createPetWindow(): BrowserWindow {
    if (this.petWindow && !this.petWindow.isDestroyed()) return this.petWindow;

    const bounds = this.windowState.resolvePetBounds(PET_WIDTH, PET_HEIGHT);
    this.windowState.flush(bounds);
    const alwaysOnTop = this.services.getSnapshot().settings.pet?.alwaysOnTop !== false;

    const win = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      title: 'Sylvie DeskBuddy',
      transparent: true,
      backgroundColor: '#00000000',
      frame: false,
      alwaysOnTop,
      skipTaskbar: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      webPreferences: this.webPreferences(),
    });
    this.petWindow = win;
    hardenWebContents(win.webContents, this.policy);

    this.ensureReadyFallback(win, () => {
      if (win.isDestroyed() || this.petWindow !== win) return;
      this.maybeOpenDevTools(win);
      if (!this.lifecycle.quitting) {
        win.show();
      }
    });

    const persistBounds = (): void => {
      if (win.isDestroyed()) return;
      this.windowState.scheduleSave(win.getBounds());
    };
    win.on('move', persistBounds);
    win.on('moved', persistBounds);
    win.on('resize', persistBounds);

    win.on('close', (event) => {
      if (this.lifecycle.quitting) return;
      event.preventDefault();
      if (!win.isDestroyed()) {
        this.windowState.flush(win.getBounds());
        win.hide();
      }
    });
    win.on('closed', () => {
      if (this.petWindow === win) {
        this.petWindow = null;
      }
    });

    this.loadRenderer(win, 'pet');
    return win;
  }

  /** 聚焦（必要时创建/恢复/显示）宠物窗 */
  showPet(): void {
    if (this.lifecycle.quitting) return;
    const win = this.petWindow;
    if (!win || win.isDestroyed()) {
      this.createPetWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  }

  togglePetVisible(): void {
    const win = this.petWindow;
    if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
      this.windowState.flush(win.getBounds());
      win.hide();
      return;
    }
    this.showPet();
  }

  setPetAlwaysOnTop(value: boolean): void {
    const win = this.petWindow;
    if (!win || win.isDestroyed()) return;
    try {
      win.setAlwaysOnTop(value);
    } catch (error) {
      console.warn('[deskbuddy] 设置宠物窗置顶失败：', errorMessage(error));
    }
  }

  isPetVisible(): boolean {
    return Boolean(this.petWindow && !this.petWindow.isDestroyed() && this.petWindow.isVisible());
  }

  // ── 对话窗 ───────────────────────────────────────────────

  private createChatWindow(): BrowserWindow {
    const win = new BrowserWindow({
      width: CHAT_WIDTH,
      height: CHAT_HEIGHT,
      minWidth: 360,
      minHeight: 480,
      title: 'Sylvie DeskBuddy · 对话',
      backgroundColor: '#f7f4fb',
      autoHideMenuBar: true,
      show: false,
      webPreferences: this.webPreferences(),
    });
    this.chatWindow = win;
    this.chatReady = false;
    hardenWebContents(win.webContents, this.policy);

    this.ensureReadyFallback(win, () => {
      if (win.isDestroyed() || this.chatWindow !== win) return;
      this.chatReady = true;
      this.maybeOpenDevTools(win);
      if (this.lifecycle.quitting) return;
      if (this.pendingShowChat) {
        this.pendingShowChat = false;
        if (!win.isVisible()) win.show();
        win.focus();
      }
      this.flushPendingVoiceHotkey();
      this.flushPendingRunPrompt();
    });

    win.on('close', (event) => {
      if (this.lifecycle.quitting) return;
      event.preventDefault();
      this.pendingShowChat = false;
      this.pendingVoiceHotkey = false;
      this.pendingRunPrompt = null;
      if (!win.isDestroyed()) win.hide();
    });
    win.on('closed', () => {
      if (this.chatWindow === win) {
        this.chatWindow = null;
        this.chatReady = false;
        this.pendingShowChat = false;
        this.pendingVoiceHotkey = false;
        this.pendingRunPrompt = null;
      }
    });

    this.loadRenderer(win, 'chat');
    return win;
  }

  showChat(): void {
    if (this.lifecycle.quitting) return;
    this.pendingShowChat = true;
    const win = this.chatWindow;
    if (!win || win.isDestroyed()) {
      this.createChatWindow();
      return;
    }
    if (!this.chatReady) return;
    this.pendingShowChat = false;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    this.flushPendingVoiceHotkey();
    this.flushPendingRunPrompt();
  }

  /**
   * 拉起对话窗并通知其触发语音输入（全局语音快捷键 / 宠物窗麦克风按钮）。
   * 对话窗尚未就绪时先记录，待 ready-to-show 后补发。
   */
  triggerVoiceShortcut(): void {
    if (this.lifecycle.quitting) return;
    this.pendingVoiceHotkey = true;
    this.showChat();
    this.flushPendingVoiceHotkey();
  }

  private flushPendingVoiceHotkey(): void {
    if (!this.pendingVoiceHotkey) return;
    const win = this.chatWindow;
    if (!win || win.isDestroyed() || !this.chatReady) return;
    this.pendingVoiceHotkey = false;
    // 稍微延迟，确保新建对话窗的 React 订阅已完成（首次打开时 ready-to-show 与 effect 注册存在竞态）
    setTimeout(() => {
      if (win.isDestroyed() || this.chatWindow !== win) return;
      try {
        win.webContents.send(IPC_CHANNELS.petVoiceHotkey);
      } catch {
        // 忽略发送失败
      }
    }, 220);
  }

  /**
   * 定时任务「自动对话」触发：拉起对话窗并补发待发送的 prompt。
   * 对话窗尚未就绪时先记录，待 ready-to-show 后补发。
   */
  runScheduledPrompt(payload: ScheduleFiredPayload): void {
    if (this.lifecycle.quitting) return;
    this.pendingRunPrompt = payload;
    this.showChat();
    this.flushPendingRunPrompt();
  }

  private flushPendingRunPrompt(): void {
    if (!this.pendingRunPrompt) return;
    const win = this.chatWindow;
    if (!win || win.isDestroyed() || !this.chatReady) return;
    const payload = this.pendingRunPrompt;
    this.pendingRunPrompt = null;
    // 与语音热键相同：稍作延迟，确保新建对话窗的 React 订阅已完成
    setTimeout(() => {
      if (win.isDestroyed() || this.chatWindow !== win) return;
      try {
        win.webContents.send(IPC_CHANNELS.chatRunPrompt, payload);
      } catch {
        // 忽略发送失败
      }
    }, 220);
  }

  toggleChat(): void {
    const win = this.chatWindow;
    if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
      this.pendingShowChat = false;
      win.hide();
      return;
    }
    this.showChat();
  }

  // ── 设置窗 ───────────────────────────────────────────────

  private createSettingsWindow(): BrowserWindow {
    const win = new BrowserWindow({
      width: SETTINGS_WIDTH,
      height: SETTINGS_HEIGHT,
      minWidth: 760,
      minHeight: 560,
      title: 'Sylvie DeskBuddy · 设置',
      backgroundColor: '#f7f4fb',
      autoHideMenuBar: true,
      show: false,
      webPreferences: this.webPreferences(),
    });
    this.settingsWindow = win;
    this.settingsReady = false;
    hardenWebContents(win.webContents, this.policy);

    this.ensureReadyFallback(win, () => {
      if (win.isDestroyed() || this.settingsWindow !== win) return;
      this.settingsReady = true;
      this.maybeOpenDevTools(win);
      if (this.lifecycle.quitting) return;
      if (this.pendingShowSettings) {
        this.pendingShowSettings = false;
        if (!win.isVisible()) win.show();
        win.focus();
      }
    });

    win.on('close', (event) => {
      if (this.lifecycle.quitting) return;
      event.preventDefault();
      this.pendingShowSettings = false;
      if (!win.isDestroyed()) win.hide();
    });
    win.on('closed', () => {
      if (this.settingsWindow === win) {
        this.settingsWindow = null;
        this.settingsReady = false;
        this.pendingShowSettings = false;
      }
    });

    this.loadRenderer(win, 'settings');
    return win;
  }

  showSettings(): void {
    if (this.lifecycle.quitting) return;
    this.pendingShowSettings = true;
    const win = this.settingsWindow;
    if (!win || win.isDestroyed()) {
      this.createSettingsWindow();
      return;
    }
    if (!this.settingsReady) return;
    this.pendingShowSettings = false;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  }

  /** 仅向设置窗发送事件（MCP 配置含 env/headers，避免广播到其他窗口） */
  sendToSettings(channel: string, payload: unknown): void {
    const win = this.settingsWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    try {
      win.webContents.send(channel, payload);
    } catch {
      // 忽略发送失败
    }
  }

  // ── 发送方窗口操作 ───────────────────────────────────────

  hideSenderWindow(contents: WebContents): void {
    const win = BrowserWindow.fromWebContents(contents);
    if (!win || win.isDestroyed()) return;
    if (win === this.petWindow) this.windowState.flush(win.getBounds());
    if (win === this.chatWindow) this.pendingShowChat = false;
    if (win === this.settingsWindow) this.pendingShowSettings = false;
    win.hide();
  }

  showSenderWindow(contents: WebContents): void {
    const win = BrowserWindow.fromWebContents(contents);
    if (!win || win.isDestroyed()) return;
    if (this.lifecycle.quitting) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  }

  minimizeSenderWindow(contents: WebContents): void {
    const win = BrowserWindow.fromWebContents(contents);
    if (win && !win.isDestroyed()) win.minimize();
  }

  /** 透明区域鼠标穿透：忽略鼠标事件并向前转发 */
  setMousePassthrough(contents: WebContents, ignore: boolean): void {
    const win = BrowserWindow.fromWebContents(contents) ?? this.petWindow;
    if (!win || win.isDestroyed()) return;
    try {
      win.setIgnoreMouseEvents(ignore, { forward: true });
    } catch (error) {
      console.warn('[deskbuddy] 设置鼠标穿透失败：', errorMessage(error));
    }
  }

  /** 按屏幕像素增量移动发送方窗口（宠物拖拽），累积亚像素余量并持久化位置 */
  moveSenderWindowBy(contents: WebContents, dx: unknown, dy: unknown): void {
    if (typeof dx !== 'number' || !Number.isFinite(dx) || typeof dy !== 'number' || !Number.isFinite(dy)) {
      return;
    }
    const win = BrowserWindow.fromWebContents(contents) ?? this.petWindow;
    if (!win || win.isDestroyed()) return;

    this.moveRemainderX += dx;
    this.moveRemainderY += dy;
    const stepX = Math.trunc(this.moveRemainderX);
    const stepY = Math.trunc(this.moveRemainderY);
    this.moveRemainderX -= stepX;
    this.moveRemainderY -= stepY;
    if (stepX === 0 && stepY === 0) return;

    const bounds = win.getBounds();
    const next: WindowBounds = {
      x: bounds.x + stepX,
      y: bounds.y + stepY,
      width: bounds.width,
      height: bounds.height,
    };
    win.setBounds(next);
    if (win === this.petWindow) {
      this.windowState.scheduleSave(next);
    }
  }

  /** 退出前立即落盘宠物窗位置 */
  flushWindowState(): void {
    const win = this.petWindow;
    if (win && !win.isDestroyed()) {
      this.windowState.flush(win.getBounds());
    } else {
      this.windowState.flush();
    }
  }
}

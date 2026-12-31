import { app } from 'electron';
import { IPC_CHANNELS } from './channels';
import { registerIpc } from './ipc';
import type { IpcController } from './ipc';
import {
  applyUserDataOverride,
  resolveConfigDir,
  resolveShortcutAccelerator,
  resolveTrayIconPath,
  resolveVoiceShortcutAccelerator,
} from './paths';
import { AppServices } from './services';
import { ShortcutManager } from './shortcut';
import { TrayManager } from './tray';
import { WindowManager } from './windows';
import type { AppLifecycle } from './windows';

class AppController {
  private readonly services: AppServices;
  private readonly windows: WindowManager;
  private readonly shortcut: ShortcutManager;
  private readonly tray: TrayManager;
  private readonly ipc: IpcController;
  private shutdownDone = false;

  constructor(
    services: AppServices,
    windows: WindowManager,
    shortcut: ShortcutManager,
    tray: TrayManager,
    ipc: IpcController,
  ) {
    this.services = services;
    this.windows = windows;
    this.shortcut = shortcut;
    this.tray = tray;
    this.ipc = ipc;
  }

  focusPet(): void {
    this.windows.showPet();
  }

  shutdown(): void {
    if (this.shutdownDone) return;
    this.shutdownDone = true;
    try {
      this.ipc.abortChats();
    } catch {
      // 忽略退出阶段异常
    }
    try {
      this.windows.flushWindowState();
    } catch {
      // 忽略退出阶段异常
    }
    try {
      this.shortcut.unregisterAll();
    } catch {
      // 忽略退出阶段异常
    }
    try {
      this.tray.destroy();
    } catch {
      // 忽略退出阶段异常
    }
    try {
      this.services.scheduler.stop();
    } catch {
      // 忽略退出阶段异常
    }
    try {
      void this.services.mcp.stop().catch(() => undefined);
    } catch {
      // 忽略退出阶段异常
    }
    try {
      this.services.host.dispose();
    } catch {
      // 忽略退出阶段异常
    }
  }
}

class AppBootstrap {
  private readonly services: AppServices;
  private readonly windows: WindowManager;
  private readonly shortcut: ShortcutManager;
  private readonly tray: TrayManager;
  private readonly ipc: IpcController;

  constructor(lifecycle: AppLifecycle) {
    const userDataDir = app.getPath('userData');
    const configDir = resolveConfigDir();
    this.services = new AppServices({ userDataDir, configDir });
    this.windows = new WindowManager(this.services, lifecycle);
    this.shortcut = new ShortcutManager(this.windows);
    this.tray = new TrayManager(this.services, this.windows, {
      onQuit: () => {
        lifecycle.quitting = true;
        app.quit();
      },
    });
    this.ipc = registerIpc({ services: this.services, windows: this.windows });
  }

  async start(): Promise<AppController> {
    await this.services.init();

    // 定时任务触发回调：提醒广播到宠物窗，自动对话拉起对话窗并发送 prompt
    this.services.scheduler.setHandlers({
      onReminder: (payload) => {
        this.services.broadcast(IPC_CHANNELS.petReminder, payload);
      },
      onAgentPrompt: (payload) => {
        this.windows.runScheduledPrompt(payload);
      },
      onChanged: (items) => {
        this.services.broadcast(IPC_CHANNELS.scheduleChanged, items);
      },
    });

    // MCP 服务器状态/工具变化时仅通知设置窗（配置含 env/headers，不向其他窗口广播）
    this.services.mcp.setHandlers({
      onChange: (servers) => {
        this.windows.sendToSettings(IPC_CHANNELS.mcpChanged, servers);
      },
    });

    this.services.attachSideEffects({
      setPetAlwaysOnTop: (value) => {
        this.windows.setPetAlwaysOnTop(value);
      },
      applyShortcut: (accelerator, voiceAccelerator) => {
        this.shortcut.apply(accelerator, voiceAccelerator);
      },
      refreshTray: () => {
        this.tray.refresh();
      },
    });

    // IPC 已注册后再创建托盘与窗口，避免渲染进程过早 invoke
    this.tray.create(resolveTrayIconPath());
    this.windows.createPetWindow();
    const fullSettings = this.services.getFullSettings();
    this.shortcut.apply(
      resolveShortcutAccelerator(fullSettings.pet),
      resolveVoiceShortcutAccelerator(fullSettings.speech),
    );

    return new AppController(this.services, this.windows, this.shortcut, this.tray, this.ipc);
  }
}

// 1) E2E userData 隔离：必须在 requestSingleInstanceLock 与 ready 之前
applyUserDataOverride();
if (process.env.DESKBUDDY_E2E_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration();
}

const lifecycle: AppLifecycle = { quitting: false };
let controller: AppController | null = null;

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  let pendingFocus = false;

  app.on('second-instance', () => {
    if (controller) {
      controller.focusPet();
    } else {
      pendingFocus = true;
    }
  });

  // 关闭所有窗口不退出：应用常驻托盘
  app.on('window-all-closed', () => {
    // 保持常驻，等待托盘/快捷键退出
  });

  app.on('before-quit', () => {
    lifecycle.quitting = true;
    controller?.shutdown();
  });

  app.on('will-quit', () => {
    lifecycle.quitting = true;
    controller?.shutdown();
    controller = null;
  });

  app.on('activate', () => {
    controller?.focusPet();
  });

  void app
    .whenReady()
    .then(async () => {
      try {
        const bootstrap = new AppBootstrap(lifecycle);
        controller = await bootstrap.start();
        if (pendingFocus) {
          pendingFocus = false;
          controller.focusPet();
        }
      } catch (error) {
        console.error(
          '[deskbuddy] 启动失败：',
          error instanceof Error ? error.stack ?? error.message : String(error),
        );
        lifecycle.quitting = true;
        app.quit();
      }
    })
    .catch((error: unknown) => {
      console.error(
        '[deskbuddy] 应用初始化失败：',
        error instanceof Error ? error.stack ?? error.message : String(error),
      );
      lifecycle.quitting = true;
      app.quit();
    });
}

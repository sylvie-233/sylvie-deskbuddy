import { Menu, Tray, nativeImage } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import type { AppServices } from './services';
import type { WindowManager } from './windows';

export interface TrayDeps {
  onQuit: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 系统托盘：显示/隐藏宠物、打开对话、打开设置、置顶开关、
 * 重载演出配置、退出；左键点击切换对话窗。
 */
export class TrayManager {
  private readonly services: AppServices;
  private readonly windows: WindowManager;
  private readonly deps: TrayDeps;
  private tray: Tray | null = null;

  constructor(services: AppServices, windows: WindowManager, deps: TrayDeps) {
    this.services = services;
    this.windows = windows;
    this.deps = deps;
  }

  create(iconPath: string): void {
    if (this.tray) return;
    try {
      let image = nativeImage.createFromPath(iconPath);
      if (image.isEmpty()) {
        console.warn(`[deskbuddy] 托盘图标加载失败或为空：${iconPath}`);
        image = nativeImage.createEmpty();
      }
      const tray = new Tray(image);
      this.tray = tray;
      tray.setToolTip('Sylvie DeskBuddy');
      tray.on('click', () => {
        this.windows.toggleChat();
      });
      this.refresh();
    } catch (error) {
      console.warn('[deskbuddy] 创建系统托盘失败：', errorMessage(error));
      this.tray = null;
    }
  }

  /** 重建托盘菜单（置顶状态/设置变化后调用，保持 checkbox 同步） */
  refresh(): void {
    const tray = this.tray;
    if (!tray) return;
    try {
      const alwaysOnTop = this.services.getSnapshot().settings.pet?.alwaysOnTop !== false;
      const template: MenuItemConstructorOptions[] = [
        {
          label: '显示/隐藏宠物',
          click: () => {
            this.windows.togglePetVisible();
          },
        },
        {
          label: '打开对话',
          click: () => {
            this.windows.showChat();
          },
        },
        {
          label: '打开设置',
          click: () => {
            this.windows.showSettings();
          },
        },
        { type: 'separator' },
        {
          label: '始终置顶',
          type: 'checkbox',
          checked: alwaysOnTop,
          click: (menuItem) => {
            void this.services.setAlwaysOnTop(menuItem.checked).catch((error: unknown) => {
              console.warn('[deskbuddy] 切换置顶状态失败：', errorMessage(error));
              this.refresh();
            });
          },
        },
        {
          label: '重载演出配置',
          click: () => {
            void this.services
              .reloadPerformanceConfig()
              .then((result) => {
                if (result.errors.length > 0) {
                  console.warn(
                    `[deskbuddy] 演出配置已重载，但有 ${result.errors.length} 项错误：`,
                    result.errors,
                  );
                }
              })
              .catch((error: unknown) => {
                console.warn('[deskbuddy] 重载演出配置失败：', errorMessage(error));
              });
          },
        },
        { type: 'separator' },
        {
          label: '退出',
          click: () => {
            this.deps.onQuit();
          },
        },
      ];
      tray.setContextMenu(Menu.buildFromTemplate(template));
    } catch (error) {
      console.warn('[deskbuddy] 更新托盘菜单失败：', errorMessage(error));
    }
  }

  destroy(): void {
    const tray = this.tray;
    this.tray = null;
    if (!tray) return;
    try {
      tray.destroy();
    } catch {
      // 忽略销毁失败
    }
  }
}

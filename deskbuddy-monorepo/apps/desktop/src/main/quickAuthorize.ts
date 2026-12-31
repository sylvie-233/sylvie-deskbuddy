import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { pruneAuthorizedDirs } from '@deskbuddy/core';

export interface QuickAuthorizeDirsOptions {
  /** 目标平台，默认 process.platform（测试可注入） */
  platform?: NodeJS.Platform;
  /** 非 Windows 平台回退的主目录，默认 os.homedir() */
  homeDir?: string;
  /** 路径是否存在探测函数，默认 fs.existsSync（测试可注入） */
  exists?: (candidate: string) => boolean;
}

/**
 * 计算「一键放开授权」要添加的目录：
 * - Windows：枚举 C:–Z: 中真实存在的盘符根目录（跳过 A/B 软驱盘符）；
 * - 其他平台：当前用户主目录（不直接放开 `/`，避免暴露系统目录）。
 * 隐藏/系统目录仍由 pathGuard 拦截，授权根不会绕过这些限制。
 */
export function listQuickAuthorizeDirs(options: QuickAuthorizeDirsOptions = {}): string[] {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;

  const rawHome = options.homeDir ?? homedir();
  const home = typeof rawHome === 'string' ? rawHome.trim() : '';

  if (platform === 'win32') {
    const dirs: string[] = [];
    for (let code = 67; code <= 90; code += 1) {
      const root = `${String.fromCharCode(code)}:\\`;
      try {
        if (exists(root)) dirs.push(root);
      } catch {
        // 单个盘符探测失败不影响其他盘符
      }
    }
    // 主目录被重定向到网络盘/UNC 时盘符枚举覆盖不到，单独补充（并入盘符根时会被裁剪）
    if (home.length > 0) {
      try {
        if (exists(home)) dirs.push(home);
      } catch {
        // 主目录探测失败时忽略
      }
    }
    return pruneAuthorizedDirs(dirs);
  }

  // 非 Windows 只放开用户主目录，不直接授权 `/`（避免暴露系统目录）
  return home.length > 0 ? [home] : [];
}

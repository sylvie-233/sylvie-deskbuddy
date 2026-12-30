import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { session } from 'electron';
import type { WebContents } from 'electron';

export interface SecurityPolicy {
  /** 开发态 Vite dev server 地址（已去除查询/哈希）；打包态为 null */
  devServerUrl: string | null;
  devOrigin: string | null;
  /** 打包态渲染入口 index.html 的绝对路径 */
  rendererHtmlPath: string;
}

function safeFileUrlToPath(url: string): string | null {
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

function normalizedComparePath(input: string): string {
  const resolved = path.resolve(input);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** 根据开发服务器 URL / 打包入口生成受信任策略 */
export function createSecurityPolicy(
  devServerUrl: string | null,
  rendererHtmlPath: string,
): SecurityPolicy {
  let devOrigin: string | null = null;
  if (devServerUrl) {
    try {
      devOrigin = new URL(devServerUrl).origin;
    } catch {
      devOrigin = null;
    }
  }
  return {
    devServerUrl: devOrigin ? devServerUrl : null,
    devOrigin,
    rendererHtmlPath: path.resolve(rendererHtmlPath),
  };
}

/** 是否为受信任的渲染页面 URL（同源 dev server 或打包态自身 index.html） */
export function isTrustedRendererUrl(rawUrl: string | undefined | null, policy: SecurityPolicy): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
  if (policy.devOrigin) {
    try {
      return new URL(rawUrl).origin === policy.devOrigin;
    } catch {
      return false;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'file:') return false;
  const filePath = safeFileUrlToPath(parsed.toString());
  if (!filePath) return false;
  return normalizedComparePath(filePath) === normalizedComparePath(policy.rendererHtmlPath);
}

/** 是否为受信任来源（用于权限判断；兼容只给 origin 的调用） */
export function isTrustedOrigin(origin: string | undefined | null, policy: SecurityPolicy): boolean {
  if (typeof origin !== 'string' || origin.length === 0) return false;
  if (policy.devOrigin) {
    try {
      return new URL(origin).origin === policy.devOrigin;
    } catch {
      return false;
    }
  }
  // 打包态 file:// 页面的 origin 为 "file://" 或 "null"，需结合 requestingUrl 判断
  return origin === 'file://' || origin === 'null';
}

function mediaRequestsAudioOnly(mediaTypes: readonly string[] | undefined): boolean {
  if (!mediaTypes || mediaTypes.length === 0) return true;
  return mediaTypes.every((type) => type === 'audio');
}

/** 安装 session 权限策略：仅允许自身来源的 media（麦克风/音频），其余全部拒绝 */
export function installSessionSecurity(policy: SecurityPolicy): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    try {
      if (permission !== 'media' || !webContents) {
        callback(false);
        return;
      }
      const detailsRecord = details as {
        securityOrigin?: string;
        requestingUrl?: string;
        mediaTypes?: string[];
      };
      const requestingUrl = detailsRecord.requestingUrl ?? webContents.getURL();
      const trusted =
        isTrustedRendererUrl(requestingUrl, policy) ||
        (policy.devOrigin !== null && isTrustedOrigin(detailsRecord.securityOrigin, policy));
      if (!trusted || !mediaRequestsAudioOnly(detailsRecord.mediaTypes)) {
        callback(false);
        return;
      }
      callback(true);
    } catch {
      callback(false);
    }
  });

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    try {
      if (permission !== 'media') return false;
      const requestingUrl = details?.requestingUrl ?? '';
      const pageUrl = webContents ? webContents.getURL() : '';
      const trusted =
        isTrustedRendererUrl(requestingUrl, policy) ||
        isTrustedRendererUrl(pageUrl, policy) ||
        (policy.devOrigin !== null && isTrustedOrigin(requestingOrigin, policy));
      if (!trusted) return false;
      const mediaType = details?.mediaType;
      if (mediaType === 'video') return false;
      return true;
    } catch {
      return false;
    }
  });
}

/** 禁止 window.open、外部导航、webview 挂载 */
export function hardenWebContents(contents: WebContents, policy: SecurityPolicy): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const blockNavigation = (event: { preventDefault: () => void }, url: string): void => {
    if (!isTrustedRendererUrl(url, policy)) {
      event.preventDefault();
    }
  };

  contents.on('will-navigate', (event, url) => {
    blockNavigation(event, url);
  });
  contents.on('will-redirect', (event, url) => {
    blockNavigation(event, url);
  });
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
}

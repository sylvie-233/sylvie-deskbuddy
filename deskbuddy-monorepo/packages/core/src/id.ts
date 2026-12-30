let fallbackCounter = 0;

function fallbackId(): string {
  fallbackCounter = (fallbackCounter + 1) % 0xffffff;
  const time = Date.now().toString(36);
  const seq = fallbackCounter.toString(36).padStart(4, '0');
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(36)
    .padStart(7, '0');
  return `${time}-${seq}-${rand}`;
}

/**
 * 生成唯一 ID（不依赖 node:crypto，浏览器/Electron/测试环境均可用）。
 * 优先使用 globalThis.crypto.randomUUID，不可用时退回时间戳 + 计数 + 随机串。
 */
export function createId(prefix?: string): string {
  let core: string;
  try {
    const cryptoObj = globalThis.crypto;
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
      core = cryptoObj.randomUUID();
    } else {
      core = fallbackId();
    }
  } catch {
    core = fallbackId();
  }
  const cleanPrefix = typeof prefix === 'string' ? prefix.trim() : '';
  return cleanPrefix.length > 0 ? `${cleanPrefix}-${core}` : core;
}

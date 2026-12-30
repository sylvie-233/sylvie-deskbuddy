import type { ConfirmDecision, ConfirmRequest } from '@deskbuddy/types';

export interface ConfirmManagerOptions {
  /** 每次收到确认请求时同步回调（用于主进程向渲染进程推送确认弹窗） */
  onRequest?: (request: ConfirmRequest) => void;
  /**
   * 任一等待中的请求被结算后同步回调：覆盖 resolve / abort / denyAll /
   * 重复 ID 顶替 / onRequest 抛错等所有路径；回调抛出的异常会被安全吞掉，不影响结算。
   */
  onSettled?: (requestId: string, decision: ConfirmDecision) => void;
}

export interface ConfirmRequestOptions {
  signal?: AbortSignal;
}

interface PendingConfirm {
  request: ConfirmRequest;
  resolve: (decision: ConfirmDecision) => void;
  cleanup: () => void;
  settled: boolean;
}

/**
 * 待确认操作管理器：维护 pending 请求，支持 resolve / denyAll / AbortSignal。
 * - 同一 ID 重复请求时，旧请求先以 { approved: false } 结束，再登记新请求；
 * - 信号已中止或等待期间中止时，立即以 { approved: false } 结束；
 * - onRequest 抛错时安全结束该请求，不让调用方永久挂起；
 * - 所有结算路径都会触发 onSettled（若提供），便于上层同步清理待处理状态。
 */
export class ConfirmManager {
  private readonly pending = new Map<string, PendingConfirm>();
  private readonly onRequest: ((request: ConfirmRequest) => void) | undefined;
  private readonly onSettled:
    | ((requestId: string, decision: ConfirmDecision) => void)
    | undefined;

  constructor(options: ConfirmManagerOptions = {}) {
    this.onRequest = typeof options.onRequest === 'function' ? options.onRequest : undefined;
    this.onSettled = typeof options.onSettled === 'function' ? options.onSettled : undefined;
  }

  /** 当前等待中的确认请求数量 */
  get pendingCount(): number {
    return this.pending.size;
  }

  request(request: ConfirmRequest, options: ConfirmRequestOptions = {}): Promise<ConfirmDecision> {
    if (!request || typeof request.id !== 'string' || request.id.length === 0) {
      return Promise.resolve({ approved: false });
    }
    // 重复 ID：先拒绝旧请求，避免旧 Promise 永久悬挂（即使新请求因信号已中止而不登记）
    if (this.pending.has(request.id)) {
      this.settle(request.id, { approved: false });
    }

    const signal = options.signal;
    if (signal?.aborted) {
      return Promise.resolve({ approved: false });
    }

    return new Promise<ConfirmDecision>((resolve) => {
      const onAbort = (): void => {
        this.settle(request.id, { approved: false });
      };
      const entry: PendingConfirm = {
        request,
        resolve,
        settled: false,
        cleanup: () => {
          if (signal) signal.removeEventListener('abort', onAbort);
        },
      };
      this.pending.set(request.id, entry);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      if (this.onRequest) {
        try {
          this.onRequest(request);
        } catch {
          this.settle(request.id, { approved: false });
        }
      }
    });
  }

  private settle(requestId: string, decision: ConfirmDecision): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    this.pending.delete(requestId);
    if (entry.settled) return false;
    entry.settled = true;
    entry.cleanup();
    // 先通知结算，再结束 Promise：回调异常不影响请求正常 resolve
    if (this.onSettled) {
      try {
        this.onSettled(requestId, decision);
      } catch {
        // 安全捕获：结算回调异常不得阻断后续 resolve 或泄漏 pending
      }
    }
    entry.resolve(decision);
    return true;
  }

  /** 处理用户决定；仅当请求存在且未被处理时返回 true */
  resolve(requestId: string, decision: ConfirmDecision): boolean {
    if (typeof requestId !== 'string' || requestId.length === 0) return false;
    const normalized: ConfirmDecision = { approved: decision?.approved === true };
    if (decision && typeof decision.remember === 'boolean') {
      normalized.remember = decision.remember;
    }
    return this.settle(requestId, normalized);
  }

  /** 拒绝所有等待中的请求（如宿主销毁或会话取消） */
  denyAll(): void {
    for (const requestId of [...this.pending.keys()]) {
      this.settle(requestId, { approved: false });
    }
  }
}

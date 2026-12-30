import { describe, expect, it, vi } from 'vitest';
import type { ConfirmRequest } from '@deskbuddy/types';
import { ConfirmManager } from '../src/confirm';

function makeRequest(id: string, overrides: Partial<ConfirmRequest> = {}): ConfirmRequest {
  return {
    id,
    pluginId: 'demo',
    pluginName: '演示插件',
    tool: 'demo_tool',
    title: '需要确认',
    message: '确认吗？',
    ...overrides,
  };
}

describe('ConfirmManager', () => {
  it('登记请求、触发 onRequest 并可 resolve', async () => {
    const seen: ConfirmRequest[] = [];
    const manager = new ConfirmManager({ onRequest: (request) => seen.push(request) });
    const request = makeRequest('c1');
    const promise = manager.request(request);
    expect(manager.pendingCount).toBe(1);
    expect(seen).toEqual([request]);

    expect(manager.resolve('c1', { approved: true, remember: true })).toBe(true);
    await expect(promise).resolves.toEqual({ approved: true, remember: true });
    expect(manager.pendingCount).toBe(0);
    expect(manager.resolve('c1', { approved: false })).toBe(false);
  });

  it('resolve 未知请求返回 false', async () => {
    const manager = new ConfirmManager();
    expect(manager.resolve('missing', { approved: true })).toBe(false);
  });

  it('denyAll 拒绝所有等待中的请求', async () => {
    const manager = new ConfirmManager();
    const first = manager.request(makeRequest('a'));
    const second = manager.request(makeRequest('b'));
    expect(manager.pendingCount).toBe(2);
    manager.denyAll();
    expect(manager.pendingCount).toBe(0);
    await expect(first).resolves.toEqual({ approved: false });
    await expect(second).resolves.toEqual({ approved: false });
  });

  it('已中止的 signal 立即返回拒绝且不触发 onRequest', async () => {
    const onRequest = vi.fn();
    const manager = new ConfirmManager({ onRequest });
    const controller = new AbortController();
    controller.abort();
    await expect(manager.request(makeRequest('c'), { signal: controller.signal })).resolves.toEqual({
      approved: false,
    });
    expect(onRequest).not.toHaveBeenCalled();
    expect(manager.pendingCount).toBe(0);
  });

  it('等待期间中止 signal 会拒绝并清理 pending', async () => {
    const manager = new ConfirmManager();
    const controller = new AbortController();
    const promise = manager.request(makeRequest('c'), { signal: controller.signal });
    expect(manager.pendingCount).toBe(1);
    controller.abort();
    await expect(promise).resolves.toEqual({ approved: false });
    expect(manager.pendingCount).toBe(0);
    expect(manager.resolve('c', { approved: true })).toBe(false);
  });

  it('重复 id 先拒绝旧请求再登记新请求', async () => {
    const manager = new ConfirmManager();
    const first = manager.request(makeRequest('dup'), {});
    const second = manager.request(makeRequest('dup', { message: '第二次' }));
    await expect(first).resolves.toEqual({ approved: false });
    expect(manager.pendingCount).toBe(1);
    expect(manager.resolve('dup', { approved: true })).toBe(true);
    await expect(second).resolves.toEqual({ approved: true });
  });

  it('onRequest 抛错时安全结束请求', async () => {
    const manager = new ConfirmManager({
      onRequest: () => {
        throw new Error('callback boom');
      },
    });
    await expect(manager.request(makeRequest('boom'))).resolves.toEqual({ approved: false });
    expect(manager.pendingCount).toBe(0);
  });

  it('resolve 时触发 onSettled 并携带规范化后的决定', async () => {
    const settled: Array<{ requestId: string; decision: unknown }> = [];
    const manager = new ConfirmManager({
      onSettled: (requestId, decision) => settled.push({ requestId, decision }),
    });
    const promise = manager.request(makeRequest('s1'));
    expect(manager.resolve('s1', { approved: true, remember: true })).toBe(true);
    await expect(promise).resolves.toEqual({ approved: true, remember: true });
    expect(settled).toEqual([{ requestId: 's1', decision: { approved: true, remember: true } }]);
    // 重复 resolve 不应再次触发 onSettled
    expect(manager.resolve('s1', { approved: false })).toBe(false);
    expect(settled).toHaveLength(1);
  });

  it('等待期间 abort 时触发 onSettled（取消路径）', async () => {
    const onSettled = vi.fn();
    const manager = new ConfirmManager({ onSettled });
    const controller = new AbortController();
    const promise = manager.request(makeRequest('abort-1'), { signal: controller.signal });
    controller.abort();
    await expect(promise).resolves.toEqual({ approved: false });
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith('abort-1', { approved: false });
    expect(manager.pendingCount).toBe(0);
  });

  it('已中止的 signal 未登记请求，因此不触发 onSettled', async () => {
    const onSettled = vi.fn();
    const manager = new ConfirmManager({ onSettled });
    const controller = new AbortController();
    controller.abort();
    await expect(
      manager.request(makeRequest('pre-aborted'), { signal: controller.signal }),
    ).resolves.toEqual({ approved: false });
    expect(onSettled).not.toHaveBeenCalled();
  });

  it('denyAll 为每个等待中的请求触发一次 onSettled', async () => {
    const onSettled = vi.fn();
    const manager = new ConfirmManager({ onSettled });
    const first = manager.request(makeRequest('d1'));
    const second = manager.request(makeRequest('d2'));
    manager.denyAll();
    await expect(first).resolves.toEqual({ approved: false });
    await expect(second).resolves.toEqual({ approved: false });
    expect(onSettled).toHaveBeenCalledTimes(2);
    expect(onSettled).toHaveBeenNthCalledWith(1, 'd1', { approved: false });
    expect(onSettled).toHaveBeenNthCalledWith(2, 'd2', { approved: false });
    expect(manager.pendingCount).toBe(0);
    manager.denyAll();
    expect(onSettled).toHaveBeenCalledTimes(2);
  });

  it('重复 id 顶替旧请求时先为旧请求触发 onSettled，再登记新请求', async () => {
    const settled: Array<{ requestId: string; decision: unknown }> = [];
    const seen: string[] = [];
    const manager = new ConfirmManager({
      onRequest: (request) => {
        seen.push(`request:${request.id}:${request.message}`);
      },
      onSettled: (requestId, decision) => {
        seen.push(`settled:${requestId}`);
        settled.push({ requestId, decision });
      },
    });
    const first = manager.request(makeRequest('dup', { message: '第一次' }));
    const second = manager.request(makeRequest('dup', { message: '第二次' }));
    await expect(first).resolves.toEqual({ approved: false });
    expect(settled).toEqual([{ requestId: 'dup', decision: { approved: false } }]);
    expect(seen).toEqual(['request:dup:第一次', 'settled:dup', 'request:dup:第二次']);
    expect(manager.pendingCount).toBe(1);
    expect(manager.resolve('dup', { approved: true })).toBe(true);
    await expect(second).resolves.toEqual({ approved: true });
    expect(settled).toEqual([
      { requestId: 'dup', decision: { approved: false } },
      { requestId: 'dup', decision: { approved: true } },
    ]);
  });

  it('onRequest 抛错结算时触发 onSettled', async () => {
    const onSettled = vi.fn();
    const manager = new ConfirmManager({
      onRequest: () => {
        throw new Error('callback boom');
      },
      onSettled,
    });
    await expect(manager.request(makeRequest('boom'))).resolves.toEqual({ approved: false });
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith('boom', { approved: false });
    expect(manager.pendingCount).toBe(0);
  });

  it('onSettled 抛错时不影响请求结算与 pending 清理', async () => {
    const manager = new ConfirmManager({
      onSettled: () => {
        throw new Error('settled boom');
      },
    });
    const promise = manager.request(makeRequest('settle-boom'));
    expect(manager.resolve('settle-boom', { approved: true })).toBe(true);
    await expect(promise).resolves.toEqual({ approved: true });
    expect(manager.pendingCount).toBe(0);

    const cancelled = manager.request(makeRequest('settle-boom-2'));
    manager.denyAll();
    await expect(cancelled).resolves.toEqual({ approved: false });
    expect(manager.pendingCount).toBe(0);
  });
});

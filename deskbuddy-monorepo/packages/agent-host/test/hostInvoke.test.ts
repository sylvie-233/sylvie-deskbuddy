import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuddyError } from '@deskbuddy/core';
import type {
  AppError,
  ConfirmDecision,
  PluginContext,
  PluginLogger,
  PluginResult,
} from '@deskbuddy/types';
import type { LlmHandler } from './helpers';
import {
  TEST_API_KEY,
  createSettings,
  makeAbortError,
  makePlugin,
  makeTool,
  scriptEvents,
  textEvents,
  toolCallEvents,
  toolCallTool,
} from './helpers';
import { cleanupHarnesses, createHarness, eventsOfType, first } from './hostHarness';

interface LoggedEntry {
  level: 'info' | 'warn' | 'error';
  message: string;
  meta?: Record<string, unknown>;
}

describe('AgentHost.invokeTool', () => {
  afterEach(cleanupHarnesses);

  it('处理插件不存在、插件已禁用、工具不存在与参数校验失败', async () => {
    const echoExecute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: '完成',
      }),
    );
    const offExecute = vi.fn(
      async (): Promise<PluginResult> => ({
        ok: true,
        tool: 'off_tool',
        data: null,
        message: '不应执行',
      }),
    );
    const harness = await createHarness({
      plugins: [
        makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute: echoExecute }),
        makePlugin({ id: 'off', tools: [toolCallTool('off_tool')], execute: offExecute }),
      ],
      registryIsEnabled: (pluginId) => pluginId !== 'off',
    });

    const missing = await harness.host.invokeTool({ pluginId: 'ghost', tool: 'echo', args: {} });
    expect(missing.ok).toBe(false);
    expect(missing.tool).toBe('echo');
    expect(missing.error?.code).toBe('PLUGIN_DISABLED');
    expect(missing.message).toBe('插件不存在: ghost');

    const disabled = await harness.host.invokeTool({
      pluginId: 'off',
      tool: 'off_tool',
      args: {},
    });
    expect(disabled.ok).toBe(false);
    expect(disabled.error?.code).toBe('PLUGIN_DISABLED');
    expect(disabled.message).toBe('插件已禁用: off');

    const unknownTool = await harness.host.invokeTool({
      pluginId: 'echo',
      tool: 'nope',
      args: {},
    });
    expect(unknownTool.ok).toBe(false);
    expect(unknownTool.tool).toBe('nope');
    expect(unknownTool.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(unknownTool.message).toBe('工具不存在: nope');

    const invalidArgs = await harness.host.invokeTool({
      pluginId: 'echo',
      tool: 'echo',
      args: {},
    });
    expect(invalidArgs.ok).toBe(false);
    expect(invalidArgs.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(invalidArgs.message).toBe('工具参数校验失败：$.text 缺少必填字段');
    expect(invalidArgs.error?.details).toEqual({
      issues: [{ path: '$.text', message: '缺少必填字段', severity: 'error' }],
    });

    expect(echoExecute).not.toHaveBeenCalled();
    expect(offExecute).not.toHaveBeenCalled();
    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.pluginId).toBe('echo');
    expect(logs[0]?.tool).toBe('echo');
    expect(logs[0]?.ok).toBe(false);
    expect(logs[0]?.argsSummary).toBe('{}');
    expect(logs[0]?.resultSummary).toBe(
      'error[PLUGIN_PARAM_INVALID]: 工具参数校验失败：$.text 缺少必填字段',
    );
  });

  it('直接执行成功工具并写入轨迹与调用日志', async () => {
    const controller = new AbortController();
    const execute = vi.fn(
      async (toolName: string, args: unknown, context: PluginContext): Promise<PluginResult> => {
        expect(context.pluginSettings).toEqual({ inject: true });
        expect(context.sessionId).toBe('inv-1');
        expect(context.signal).toBe(controller.signal);
        expect(Object.prototype.hasOwnProperty.call(context.appSettings.model, 'apiKey')).toBe(
          false,
        );
        expect(
          Object.prototype.hasOwnProperty.call(context.services.getAppSettings().model, 'apiKey'),
        ).toBe(false);
        expect(context.services.getAppSettings().model.model).toBe('test-model');
        expect(context.services.getAuthorizedDirs()).toEqual(['D:/docs/allowed']);
        expect(context.services.paths.userDataDir).toBe('D:/user');
        expect(context.services.now()).toBe(1735689600000);
        const opened = await context.services.openFile('D:/docs/allowed/note.md');
        const summarized = await context.services.summarize({
          path: 'D:/docs/allowed/note.md',
          fileName: 'note.md',
          text: '内容',
        });
        expect(opened).toBe(true);
        expect(summarized).toBe('摘要:note.md');
        return {
          ok: true,
          tool: toolName,
          data: { args, opened, summarized },
          message: '直接完成',
        };
      },
    );
    const harness = await createHarness({
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
      pluginSettings: { echo: { inject: true } },
    });

    const result = await harness.host.invokeTool(
      { pluginId: 'echo', tool: 'echo', args: { text: '直连' }, sessionId: 'inv-1' },
      { emit: harness.emit, streamId: 'manual-stream', signal: controller.signal },
    );

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('echo');
    expect(result.message).toBe('直接完成');
    expect(result.data).toEqual({ args: { text: '直连' }, opened: true, summarized: '摘要:note.md' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(harness.services.openFile).toHaveBeenCalledWith('D:/docs/allowed/note.md');
    expect(harness.services.summarize).toHaveBeenCalledWith({
      path: 'D:/docs/allowed/note.md',
      fileName: 'note.md',
      text: '内容',
    });
    expect(harness.events).toHaveLength(0);

    const trace = await harness.storage.storage.readTrace('inv-1');
    expect(trace.map((event) => event.type)).toEqual(['tool_call', 'tool_result']);
    const callTrace = first(trace.filter((event) => event.type === 'tool_call'));
    if (callTrace.type === 'tool_call') {
      expect(callTrace.payload).toEqual({
        tool: 'echo',
        args: { text: '直连' },
        pluginId: 'echo',
      });
    }
    const resultTrace = first(trace.filter((event) => event.type === 'tool_result'));
    if (resultTrace.type === 'tool_result') {
      expect(resultTrace.payload.data).toEqual({
        args: { text: '直连' },
        opened: true,
        summarized: '摘要:note.md',
      });
    }

    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    const log = first(logs);
    expect(log.sessionId).toBe('inv-1');
    expect(log.pluginId).toBe('echo');
    expect(log.tool).toBe('echo');
    expect(log.ok).toBe(true);
    expect(log.argsSummary).toBe('{"text":"直连"}');
    expect(log.resultSummary).toBe('ok: 直接完成');
    expect(log.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('invokeTool 支持确认、拒绝与取消', async () => {
    const execute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: '已删除',
      }),
    );
    let decision: ConfirmDecision = { approved: false };
    let respondResult: boolean | undefined;
    const harness = await createHarness({
      plugins: [
        makePlugin({
          id: 'danger',
          name: '危险插件',
          tools: [
            makeTool('delete_note', {
              parameters: {
                type: 'object',
                properties: { text: { type: 'string' } },
                required: ['text'],
              },
              requiresConfirmation: true,
            }),
          ],
          execute,
        }),
      ],
      confirmAction: (_request, respond) => {
        respondResult = respond(decision);
      },
    });

    const denied = await harness.host.invokeTool(
      { pluginId: 'danger', tool: 'delete_note', args: { text: 'n1' }, sessionId: 'inv-confirm' },
      { emit: harness.emit, streamId: 'stream-confirm' },
    );
    expect(respondResult).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(denied.ok).toBe(false);
    expect(denied.message).toBe('用户取消了操作');
    expect(denied.error).toEqual({
      code: 'PERMISSION_DENIED',
      message: '用户拒绝了该操作',
      retriable: false,
    });
    expect(harness.confirmRequests).toHaveLength(1);
    const request = first(harness.confirmRequests);
    expect(request.pluginId).toBe('danger');
    expect(request.pluginName).toBe('危险插件');
    expect(request.tool).toBe('delete_note');
    expect(request.title).toBe('需要确认');
    expect(request.message).toBe('允许「危险插件」执行「delete_note」吗？');
    expect(request.details).toEqual({ plugin: '危险插件', tool: 'delete_note' });
    expect(request.rememberable).toBe(false);
    expect(harness.events.map((event) => event.type)).toEqual([
      'phase',
      'confirm_request',
      'phase',
    ]);
    const waitingPhase = first(eventsOfType(harness.events, 'phase'));
    expect(waitingPhase.state).toBe('waiting_confirm');
    expect(waitingPhase.force).toBe(true);
    const deniedTrace = await harness.storage.storage.readTrace('inv-confirm');
    expect(deniedTrace.map((event) => event.type)).toEqual([
      'pet_state',
      'pet_state',
      'tool_result',
    ]);
    const deniedLogs = await harness.storage.storage.readPluginCallLogs();
    expect(deniedLogs).toHaveLength(1);
    expect(deniedLogs[0]?.ok).toBe(false);
    expect(deniedLogs[0]?.error?.code).toBe('PERMISSION_DENIED');

    decision = { approved: true, remember: true };
    harness.events.length = 0;
    const approved = await harness.host.invokeTool(
      { pluginId: 'danger', tool: 'delete_note', args: { text: 'n2' }, sessionId: 'inv-confirm' },
      { emit: harness.emit, streamId: 'stream-confirm' },
    );
    expect(respondResult).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('delete_note', { text: 'n2' }, expect.anything());
    expect(approved.ok).toBe(true);
    expect(approved.message).toBe('已删除');
    expect(harness.confirmRequests).toHaveLength(2);
    expect(harness.events.map((event) => event.type)).toEqual([
      'phase',
      'confirm_request',
      'phase',
    ]);
    const approvedTrace = await harness.storage.storage.readTrace('inv-confirm');
    expect(approvedTrace.map((event) => event.type)).toEqual([
      'pet_state',
      'pet_state',
      'tool_result',
      'pet_state',
      'pet_state',
      'tool_call',
      'tool_result',
    ]);
    const approvedLogs = await harness.storage.storage.readPluginCallLogs();
    expect(approvedLogs).toHaveLength(2);
    expect(approvedLogs[0]?.ok).toBe(true);

    const abortController = new AbortController();
    abortController.abort();
    harness.events.length = 0;
    const cancelled = await harness.host.invokeTool(
      { pluginId: 'danger', tool: 'delete_note', args: { text: 'n3' } },
      { signal: abortController.signal, emit: harness.emit, streamId: 'stream-confirm' },
    );
    expect(cancelled.ok).toBe(false);
    expect(cancelled.message).toBe('操作已取消');
    expect(cancelled.error?.code).toBe('CHAT_CANCELLED');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(harness.confirmRequests).toHaveLength(2);
    expect(harness.events).toHaveLength(0);
    const logsAfterAbort = await harness.storage.storage.readPluginCallLogs();
    expect(logsAfterAbort).toHaveLength(2);
  });

  it('插件抛出异常时规范化为失败结果并写入脱敏日志', async () => {
    const controller = new AbortController();
    const execute = vi.fn(
      async (toolName: string, _args: unknown, context: PluginContext): Promise<PluginResult> => {
        if (toolName === 'boom') throw new Error(`插件崩溃 ${TEST_API_KEY}`);
        if (toolName === 'biz') throw new BuddyError('AUTH_NETWORK', '服务暂不可用');
        if (toolName === 'abort') {
          controller.abort();
          throw makeAbortError();
        }
        if (context.signal?.aborted) throw makeAbortError();
        throw new Error('未预期');
      },
    );
    const harness = await createHarness({
      plugins: [
        makePlugin({
          id: 'errs',
          tools: [makeTool('boom'), makeTool('biz'), makeTool('abort')],
          execute,
        }),
      ],
    });

    const boom = await harness.host.invokeTool(
      { pluginId: 'errs', tool: 'boom', args: {}, sessionId: 'inv-errors' },
      { signal: new AbortController().signal },
    );
    expect(boom.ok).toBe(false);
    expect(boom.tool).toBe('boom');
    expect(boom.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: '插件崩溃 ***',
      retriable: false,
    });
    expect(boom.message).toBe('插件崩溃 ***');
    expect(JSON.stringify(boom)).not.toContain(TEST_API_KEY);

    const biz = await harness.host.invokeTool({
      pluginId: 'errs',
      tool: 'biz',
      args: {},
      sessionId: 'inv-errors',
    });
    expect(biz.ok).toBe(false);
    expect(biz.error?.code).toBe('AUTH_NETWORK');
    expect(biz.error?.message).toBe('服务暂不可用');
    expect(biz.error?.retriable).toBe(true);

    const cancelled = await harness.host.invokeTool(
      { pluginId: 'errs', tool: 'abort', args: {}, sessionId: 'inv-errors' },
      { signal: controller.signal },
    );
    expect(cancelled.ok).toBe(false);
    expect(cancelled.error?.code).toBe('CHAT_CANCELLED');
    expect(cancelled.message).toBe('操作已取消');

    expect(execute).toHaveBeenCalledTimes(3);
    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(2);
    expect(JSON.stringify(logs)).not.toContain(TEST_API_KEY);
    expect(logs.every((log) => !log.ok)).toBe(true);
    const trace = await harness.storage.storage.readTrace('inv-errors');
    expect(trace.map((event) => event.type)).toEqual([
      'tool_call',
      'tool_result',
      'tool_call',
      'tool_result',
      'tool_call',
    ]);
    expect(JSON.stringify(trace)).not.toContain(TEST_API_KEY);
  });

  it('invokeTool 返回值脱敏且不修改插件原始结果', async () => {
    const rawData = { text: `内容 ${TEST_API_KEY}`, count: 7, ok: true };
    const rawResult: PluginResult = {
      ok: false,
      tool: 'leak',
      data: rawData,
      message: `消息 ${TEST_API_KEY}`,
      error: {
        code: 'PLUGIN_FAILED',
        message: `错误 ${TEST_API_KEY}`,
        retriable: true,
        details: { info: `详情 ${TEST_API_KEY}` },
      },
    };
    const execute = vi.fn(async (): Promise<PluginResult> => rawResult);
    const harness = await createHarness({
      plugins: [makePlugin({ id: 'leak', tools: [makeTool('leak')], execute })],
    });

    const result = await harness.host.invokeTool({
      pluginId: 'leak',
      tool: 'leak',
      args: {},
      sessionId: 'inv-scrub',
    });

    expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('消息 ***');
    expect(result.error?.message).toBe('错误 ***');
    expect(result.error?.details).toEqual({ info: '详情 ***' });
    const data = result.data as typeof rawData;
    expect(data).toEqual({ text: '内容 ***', count: 7, ok: true });

    expect(rawResult.message).toBe(`消息 ${TEST_API_KEY}`);
    expect(rawResult.error?.message).toBe(`错误 ${TEST_API_KEY}`);
    expect(rawResult.error?.details).toEqual({ info: `详情 ${TEST_API_KEY}` });
    expect(rawData.text).toBe(`内容 ${TEST_API_KEY}`);
    expect(execute).toHaveBeenCalledTimes(1);

    const trace = await harness.storage.storage.readTrace('inv-scrub');
    expect(JSON.stringify(trace)).not.toContain(TEST_API_KEY);
  });

  it('logSavingEnabled 为 false 时不写插件调用日志但保留轨迹，true/缺省时写入', async () => {
    const cases: Array<{ label: string; logSavingEnabled?: boolean; expected: number }> = [
      { label: 'off', logSavingEnabled: false, expected: 0 },
      { label: 'on', logSavingEnabled: true, expected: 1 },
      { label: 'default', expected: 1 },
    ];
    for (const item of cases) {
      const harness = await createHarness({
        plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])] })],
        settings: createSettings({
          privacy: {
            privacyMode: false,
            uploadDocumentConfirmed: false,
            ...(item.logSavingEnabled !== undefined
              ? { logSavingEnabled: item.logSavingEnabled }
              : {}),
          },
        }),
      });
      const spy = vi.spyOn(harness.storage.storage, 'appendPluginCallLog');
      const sessionId = `log-${item.label}`;
      const result = await harness.host.invokeTool({
        pluginId: 'echo',
        tool: 'echo',
        args: { text: 'x' },
        sessionId,
      });

      expect(result.ok).toBe(true);
      expect(spy).toHaveBeenCalledTimes(item.expected);
      const logs = await harness.storage.storage.readPluginCallLogs();
      expect(logs).toHaveLength(item.expected);
      const trace = await harness.storage.storage.readTrace(sessionId);
      expect(trace.map((event) => event.type)).toEqual(['tool_call', 'tool_result']);
      spy.mockRestore();
    }
  });

  it('插件可通过 context.services.confirm 发起确认并获取决定', async () => {
    let capturedDecision: ConfirmDecision | undefined;
    const execute = vi.fn(
      async (toolName: string, _args: unknown, context: PluginContext): Promise<PluginResult> => {
        const decision = await context.services.confirm({
          tool: 'inner_action',
          title: '继续操作',
          message: '要执行内部动作吗？',
          details: { step: '1' },
          rememberable: true,
        });
        capturedDecision = decision;
        return {
          ok: decision.approved,
          tool: toolName,
          data: decision,
          message: decision.approved ? '已确认' : '已取消',
        };
      },
    );
    const harness = await createHarness({
      plugins: [
        makePlugin({
          id: 'asker',
          name: '询问插件',
          tools: [makeTool('ask')],
          execute,
        }),
      ],
      confirmAction: (request, respond) => {
        expect(request.pluginId).toBe('asker');
        respond({ approved: true, remember: true });
      },
    });

    const result = await harness.host.invokeTool(
      { pluginId: 'asker', tool: 'ask', args: {}, sessionId: 'ctx-confirm' },
      { emit: harness.emit, streamId: 'stream-ctx' },
    );

    expect(result.ok).toBe(true);
    expect(result.message).toBe('已确认');
    expect(capturedDecision).toEqual({ approved: true, remember: true });
    expect(harness.confirmRequests).toHaveLength(1);
    const confirmRequest = first(harness.confirmRequests);
    expect(confirmRequest.pluginId).toBe('asker');
    expect(confirmRequest.pluginName).toBe('询问插件');
    expect(confirmRequest.tool).toBe('inner_action');
    expect(confirmRequest.title).toBe('继续操作');
    expect(confirmRequest.message).toBe('要执行内部动作吗？');
    expect(confirmRequest.details).toEqual({ step: '1' });
    expect(confirmRequest.rememberable).toBe(true);

    expect(harness.events.map((event) => event.type)).toEqual([
      'phase',
      'confirm_request',
      'phase',
    ]);
    const waitingPhase = first(eventsOfType(harness.events, 'phase'));
    expect(waitingPhase.state).toBe('waiting_confirm');
    expect(waitingPhase.force).toBe(true);
    const trace = await harness.storage.storage.readTrace('ctx-confirm');
    const traceTypes = trace.map((event) => event.type);
    expect(traceTypes).toContain('tool_call');
    expect(traceTypes).toContain('tool_result');
    expect(traceTypes).toContain('pet_state');
    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.ok).toBe(true);
  });
});

describe('AgentHost 日志、轨迹脱敏与结果边界', () => {
  afterEach(cleanupHarnesses);

  it('轨迹、日志与插件日志均不泄漏 API Key 或其他敏感值', async () => {
    const logged: LoggedEntry[] = [];
    const pushLog =
      (level: LoggedEntry['level']) =>
      (message: string, meta?: Record<string, unknown>): void => {
        const entry: LoggedEntry = { level, message };
        if (meta !== undefined) entry.meta = meta;
        logged.push(entry);
      };
    const customLogger: Partial<PluginLogger> = {
      info: pushLog('info'),
      warn: pushLog('warn'),
      error: pushLog('error'),
    };

    const execute = vi.fn(
      async (toolName: string, _args: unknown, context: PluginContext): Promise<PluginResult> => {
        context.logger.info(`处理 ${TEST_API_KEY} 与 sk-abcdef123456`, {
          apiKey: TEST_API_KEY,
          token: 'tok-secret',
          password: 'plain-password',
          nested: { note: 'ok', text: 'x'.repeat(1500) },
          list: Array.from({ length: 15 }, (_, index) => `item${index}`),
        });
        context.logger.warn('warning with password=plain-pw');
        context.logger.error(`错误 Bearer abc.def.ghi ${TEST_API_KEY}`, {
          authorization: 'Bearer abc.def.ghi',
        });
        return {
          ok: false,
          tool: toolName,
          data: {
            apiKey: TEST_API_KEY,
            token: 'tok-secret',
            note: `value ${TEST_API_KEY} sk-abcdef123456`,
            text: 'y'.repeat(1500),
            nested: {
              password: 'plain-password',
              safe: 'visible',
              deep: { authorization: 'Bearer abc.def.ghi' },
            },
          },
          message: `结果失败 ${TEST_API_KEY}`,
          error: {
            code: 'PLUGIN_FAILED',
            message: '失败原因 sk-abcdef123456',
            retriable: true,
            details: {
              token: 'tok-secret',
              password: 'plain-password',
              info: `detail ${TEST_API_KEY}`,
              list: Array.from({ length: 15 }, (_, index) => `detail${index}`),
            },
          },
        };
      },
    );

    const failingHandler: LlmHandler = () => {
      throw new Error(`上游请求失败 ${TEST_API_KEY} sk-abcdef123456`);
    };
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([
            {
              id: 'leak_call',
              name: 'leak_tool',
              args: {
                password: 'arg-pw',
                apiKey: TEST_API_KEY,
                note: `call ${TEST_API_KEY}`,
                tail: 'z'.repeat(2000),
              },
            },
          ]),
        ),
        failingHandler,
      ],
      plugins: [
        makePlugin({
          id: 'leak',
          tools: [toolCallTool('leak_tool')],
          execute,
        }),
      ],
      settings: createSettings({
        personality: {
          name: 'Sylvie',
          persona: `人格里混入密钥 ${TEST_API_KEY}`,
          greeting: '你好呀，我是 Sylvie～',
        },
      }),
      logger: customLogger,
    });

    await harness.host.chat({ sessionId: 'leak-session', message: '请处理' }, harness.emit);

    const firstRequest = first(harness.llm.requests);
    const systemText = firstRequest.messages[0]?.content ?? '';
    expect(systemText).not.toContain(TEST_API_KEY);
    expect(systemText).not.toContain('sk-abcdef123456');
    expect(systemText).toContain('人格里混入密钥');
    expect(firstRequest.messages[0]?.content).toContain('***');

    expect(logged).toHaveLength(3);
    const infoEntry = logged.find((entry) => entry.level === 'info');
    expect(infoEntry).toBeDefined();
    expect(infoEntry?.message).not.toContain(TEST_API_KEY);
    expect(infoEntry?.message).not.toContain('sk-abcdef123456');
    expect(infoEntry?.message).toContain('***');
    expect(infoEntry?.meta?.apiKey).toBe('***');
    expect(infoEntry?.meta?.token).toBe('***');
    expect(infoEntry?.meta?.password).toBe('***');
    const nestedMeta = infoEntry?.meta?.nested as Record<string, unknown> | undefined;
    expect(nestedMeta?.note).toBe('ok');
    expect(nestedMeta?.text).toBe(`${'x'.repeat(1000)}…[truncated]`);
    const metaList = infoEntry?.meta?.list as unknown[] | undefined;
    expect(metaList).toHaveLength(13);
    expect(metaList?.[12]).toBe('…[truncated 3 items]');

    const warnEntry = logged.find((entry) => entry.level === 'warn');
    expect(warnEntry?.message).not.toContain('plain-pw');
    expect(warnEntry?.message).toContain('password=***');
    const errorEntry = logged.find((entry) => entry.level === 'error');
    expect(errorEntry?.message).not.toContain('abc.def.ghi');
    expect(errorEntry?.message).not.toContain(TEST_API_KEY);
    expect(errorEntry?.message).toContain('Bearer ***');
    expect(errorEntry?.meta?.authorization).toBe('***');

    const errorEvent = first(eventsOfType(harness.events, 'error'));
    expect(errorEvent.error.code).toBe('INTERNAL_ERROR');
    expect(errorEvent.error.message).toBe('上游请求失败 *** sk-***');

    const trace = await harness.storage.storage.readTrace('leak-session');
    const traceText = JSON.stringify(trace);
    const secrets = [
      TEST_API_KEY,
      'sk-abcdef123456',
      'tok-secret',
      'arg-pw',
      'plain-pw',
      'plain-password',
      'abc.def.ghi',
    ];
    for (const secret of secrets) {
      expect(traceText).not.toContain(secret);
    }
    const toolCallTrace = first(trace.filter((event) => event.type === 'tool_call'));
    if (toolCallTrace.type === 'tool_call') {
      const args = toolCallTrace.payload.args as Record<string, unknown>;
      expect(args.apiKey).toBe('***');
      expect(args.password).toBe('***');
      expect(args.note).toBe('call ***');
      expect(args.tail).toBe(`${'z'.repeat(1000)}…[truncated]`);
    }
    const toolResultTrace = first(trace.filter((event) => event.type === 'tool_result'));
    if (toolResultTrace.type === 'tool_result') {
      expect(toolResultTrace.payload.message).toBe('结果失败 ***');
      const data = toolResultTrace.payload.data as Record<string, unknown>;
      expect(data.apiKey).toBe('***');
      expect(data.token).toBe('***');
      expect(data.note).toBe('value *** sk-***');
      expect(data.text).toBe(`${'y'.repeat(1000)}…[truncated]`);
      expect(data.nested).toEqual({
        password: '***',
        safe: 'visible',
        deep: { authorization: '***' },
      });
      const error = toolResultTrace.payload.error;
      expect(error?.code).toBe('PLUGIN_FAILED');
      expect(error?.message).toBe('失败原因 sk-***');
      const details = error?.details;
      expect(details?.token).toBe('***');
      expect(details?.password).toBe('***');
      expect(details?.info).toBe('detail ***');
      const detailList = details?.list as unknown[] | undefined;
      expect(detailList).toHaveLength(13);
      expect(detailList?.[12]).toBe('…[truncated 3 items]');
    }

    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    const logsText = JSON.stringify(logs);
    for (const secret of secrets) {
      expect(logsText).not.toContain(secret);
    }
    const log = first(logs);
    expect(log.argsSummary.length).toBeLessThanOrEqual(300);
    expect(log.argsSummary.endsWith('…')).toBe(true);
    expect(log.argsSummary).toContain('"apiKey":"***"');
    expect(log.argsSummary).toContain('"note":"call ***"');
    expect(log.argsSummary).toContain('"password":"***"');
    expect(log.resultSummary).toBe('error[PLUGIN_FAILED]: 失败原因 sk-***');
    expect(log.resultSummary.length).toBeLessThanOrEqual(300);
    const logError = log.error as (AppError & { details?: Record<string, unknown> }) | undefined;
    expect(logError?.code).toBe('PLUGIN_FAILED');
    expect(logError?.message).toBe('失败原因 sk-***');
    expect(logError?.details?.token).toBe('***');
    expect(logError?.details?.password).toBe('***');
    expect(logError?.details?.info).toBe('detail ***');
    const logDetailsList = logError?.details?.list as unknown[] | undefined;
    expect(logDetailsList).toHaveLength(13);
    expect(logDetailsList?.[12]).toBe('…[truncated 3 items]');
    expect(log.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('插件日志默认输出带 [pluginId] 前缀并包含宿主告警', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const plugin = makePlugin({
        id: 'logger-demo',
        name: '日志插件',
        tools: [makeTool('say')],
        execute: async (toolName, _args, context) => {
          context.logger.info('hello default');
          context.logger.warn('warn default');
          context.logger.error('error default');
          return { ok: true, tool: toolName, data: null, message: '说完了' };
        },
      });
      const harness = await createHarness({
        handlers: [
          scriptEvents(toolCallEvents([{ id: 'say_1', name: 'say', args: {} }])),
          scriptEvents(textEvents('好的')),
        ],
        plugins: [plugin],
        onPetHint: () => {
          throw new Error('提示回调失败');
        },
      });

      await harness.host.chat({ sessionId: 'logger-session', message: '说句话' }, harness.emit);

      expect(infoSpy).toHaveBeenCalledWith('[logger-demo] hello default');
      expect(warnSpy).toHaveBeenCalledWith('[logger-demo] warn default');
      expect(errorSpy).toHaveBeenCalledWith('[logger-demo] error default');
      expect(warnSpy).toHaveBeenCalledWith('[agent-host] onPetHint 回调抛出异常', {
        error: 'Error',
      });
      expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('好的');
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('options.logger 覆盖默认 console 输出并接收脱敏后的宿主告警', async () => {
    const customWarn = vi.fn<(message: string, meta?: Record<string, unknown>) => void>();
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const plugin = makePlugin({
        id: 'logger-demo',
        name: '日志插件',
        tools: [makeTool('say')],
        execute: async (toolName, _args, context) => {
          context.logger.warn(`插件告警 ${TEST_API_KEY}`);
          return { ok: true, tool: toolName, data: null, message: '说完了' };
        },
      });
      const harness = await createHarness({
        handlers: [
          scriptEvents(toolCallEvents([{ id: 'say_1', name: 'say', args: {} }])),
          scriptEvents(textEvents('好的')),
        ],
        plugins: [plugin],
        logger: { warn: customWarn },
        onPetHint: () => {
          throw new Error('提示回调失败');
        },
      });

      await harness.host.chat({ sessionId: 'logger-override', message: '说句话' }, harness.emit);

      expect(customWarn).toHaveBeenCalledWith('插件告警 ***');
      expect(customWarn).toHaveBeenCalledWith('onPetHint 回调抛出异常', { error: 'Error' });
      expect(customWarn.mock.calls[0]?.[0]).not.toContain(TEST_API_KEY);
      expect(consoleWarnSpy).not.toHaveBeenCalled();
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it('chat 中过长工具结果发送给模型前截断并追加标记', async () => {
    const longMessage = 'M'.repeat(15000);
    const execute = vi.fn(
      async (toolName: string): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: { big: 'D'.repeat(20000) },
        message: longMessage,
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(toolCallEvents([{ id: 'big_call', name: 'echo', args: { text: 'big' } }])),
        scriptEvents(textEvents('收到')),
      ],
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
    });

    await harness.host.chat({ sessionId: 'big-result', message: '大结果' }, harness.emit);

    const secondRequest = harness.llm.requests[1];
    const toolMessage = secondRequest?.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.content?.length).toBe(12000);
    expect(toolMessage?.content?.endsWith('…[结果过长已截断]')).toBe(true);
    expect(toolMessage?.content).toContain('"ok":true');
    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.resultSummary.length).toBeLessThanOrEqual(300);
    expect(logs[0]?.resultSummary.endsWith('…')).toBe(true);
    const trace = await harness.storage.storage.readTrace('big-result');
    const resultTrace = first(trace.filter((event) => event.type === 'tool_result'));
    if (resultTrace.type === 'tool_result') {
      expect(resultTrace.payload.message.length).toBeLessThanOrEqual(500);
      const data = resultTrace.payload.data as { big: string };
      expect(data.big).toBe(`${'D'.repeat(1000)}…[truncated]`);
    }
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('收到');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuddyError, createActionCatalog, createDefaultPerformanceContentConfig } from '@deskbuddy/core';
import type { LlmStreamEvent } from '@deskbuddy/llm';
import type {
  AppSettings,
  ChatMessage,
  ChatSession,
  PetStateHint,
  PluginContext,
  PluginResult,
} from '@deskbuddy/types';
import {
  TEST_API_KEY,
  createSettings,
  makeAbortError,
  makeMemoryEntry,
  makePlugin,
  makeTool,
  scriptEvents,
  textEvents,
  toolCallEvents,
  toolCallTool,
} from './helpers';
import type { LlmHandler } from './helpers';
import { cleanupHarnesses, createHarness, eventsOfType, first } from './hostHarness';

function throwHandler(error: unknown): LlmHandler {
  return () => {
    throw error;
  };
}

describe('AgentHost.chat', () => {
  afterEach(cleanupHarnesses);

  it('完成一次无工具对话并保存会话、轨迹与阶段事件', async () => {
    const harness = await createHarness({
      handlers: [scriptEvents(textEvents('你好呀，我在呢！', 3))],
      memories: [makeMemoryEntry('m1', 'preference', '用户喜欢简短回答')],
    });
    await harness.host.chat({ sessionId: 'session-1', message: '  你好  ' }, harness.emit);

    expect(harness.llm.requests).toHaveLength(1);
    const request = first(harness.llm.requests);
    expect(request.model).toEqual(harness.getSettings().model);
    expect(request.messages[0]?.role).toBe('system');
    const systemText = request.messages[0]?.content ?? '';
    expect(systemText).toContain('Sylvie');
    expect(systemText).toContain('用户喜欢简短回答');
    expect(systemText).toContain('echo');
    expect(request.messages[request.messages.length - 1]).toEqual({
      role: 'user',
      content: '你好',
    });
    expect(request.tools?.map((tool) => tool.name)).toEqual(['echo']);
    expect(harness.memory.recall).toHaveBeenCalledWith('你好', { limit: 5, maxChars: 800 });

    expect(first(harness.events).type).toBe('start');
    const start = first(eventsOfType(harness.events, 'start'));
    expect(start.userMessage.role).toBe('user');
    expect(start.userMessage.content).toBe('你好');
    expect(
      eventsOfType(harness.events, 'chunk')
        .map((event) => event.delta)
        .join(''),
    ).toBe('你好呀，我在呢！');
    const done = first(eventsOfType(harness.events, 'done'));
    expect(done.message.role).toBe('assistant');
    expect(done.message.content).toBe('你好呀，我在呢！');

    const phases = eventsOfType(harness.events, 'phase');
    expect(phases.map((phase) => phase.state)).toEqual(['thinking', 'success']);
    expect(phases[1]?.vars?.name).toBe('Sylvie');
    expect(harness.petHints).toContainEqual({ state: 'success' });

    const session = await harness.storage.storage.getSession('session-1');
    expect(session?.title).toBe('你好');
    expect(session?.messages.map((message) => [message.role, message.content])).toEqual([
      ['user', '你好'],
      ['assistant', '你好呀，我在呢！'],
    ]);
    expect(session?.messageCount).toBe(2);

    const trace = await harness.storage.storage.readTrace('session-1');
    expect(trace.map((event) => event.type)).toEqual([
      'system_prompt',
      'user_message',
      'pet_state',
      'pet_state',
    ]);
    const promptTrace = first(trace.filter((event) => event.type === 'system_prompt'));
    if (promptTrace.type === 'system_prompt') {
      expect(promptTrace.payload).not.toContain(TEST_API_KEY);
    }
    expect(harness.host.failureCount('session-1')).toBe(0);
  });

  it('拒绝非法会话 ID 与空消息', async () => {
    const harness = await createHarness({
      handlers: [scriptEvents(textEvents('不应被调用'))],
    });

    await harness.host.chat({ sessionId: '../bad', message: '你好' }, harness.emit);
    expect(harness.llm.requests).toHaveLength(0);
    const invalidSessionError = first(eventsOfType(harness.events, 'error'));
    expect(invalidSessionError.error.code).toBe('INTERNAL_ERROR');
    expect(invalidSessionError.error.message).toBe('会话 ID 不合法');
    expect(invalidSessionError.sessionId).toBe('../bad');

    harness.events.length = 0;
    await harness.host.chat({ sessionId: 'ok', message: '   ' }, harness.emit);
    expect(harness.llm.requests).toHaveLength(0);
    const emptyMessageError = first(eventsOfType(harness.events, 'error'));
    expect(emptyMessageError.error.code).toBe('PLUGIN_PARAM_INVALID');
    expect(emptyMessageError.error.message).toBe('消息内容不能为空');
    expect(emptyMessageError.sessionId).toBe('ok');
    expect(await harness.storage.storage.getSession('ok')).toBeNull();
  });

  it('按动作目录校验工具动作与阶段动作，并在系统提示词中列出模型动作', async () => {
    const available: boolean[] = [];
    const execute = vi.fn(
      async (toolName: string, _args: unknown, context: PluginContext): Promise<PluginResult> => {
        available.push(
          context.services.isActionAvailable?.('look_around') ?? false,
          context.services.isActionAvailable?.('wave') ?? false,
        );
        context.services.suggestPetState({ state: 'success', action: 'wave' });
        context.services.suggestPetState({ state: 'success', action: 'look_around' });
        return {
          ok: true,
          tool: toolName,
          data: null,
          message: '好',
          // wave 不在模型动作集合中，应被宿主剔除
          state: { state: 'success', action: 'wave', emotion: 'happy' },
        };
      },
    );

    const harness = await createHarness({
      actionCatalog: createActionCatalog({
        motions: [{ id: 'm-look', name: '四处张望', action: 'look_around' }],
      } as never),
      handlers: [
        scriptEvents(toolCallEvents([{ id: 'call_1', name: 'echo', args: { text: '看看' } }])),
        scriptEvents(textEvents('看完啦')),
      ],
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
    });

    await harness.host.chat({ sessionId: 'catalog-session', message: '四处看看' }, harness.emit);

    expect(available).toEqual([true, false]);
    // suggestPetState：wave 被过滤，look_around 透传
    expect(harness.petHints).toContainEqual({ state: 'success', action: 'look_around' });
    expect(harness.petHints.some((hint) => hint.action === 'wave')).toBe(false);
    // 工具结果的 state 中 wave 被剔除，phase 只携带 emotion
    const phases = eventsOfType(harness.events, 'phase');
    const resultPhase = phases.find(
      (phase) => phase.state === 'success' && phase.emotion === 'happy',
    );
    expect(resultPhase?.action).toBeUndefined();
    expect(resultPhase?.event).toBe('success');
    const firstPrompt = harness.llm.requests[0]?.messages.find((message) => message.role === 'system');
    expect(firstPrompt?.content).toContain('【可用角色动作】');
    expect(firstPrompt?.content).toContain('- look_around：四处张望');
  });

  it('执行工具调用、传递宿主服务并记录轨迹与调用日志', async () => {
    const execute = vi.fn(
      async (toolName: string, args: unknown, context: PluginContext): Promise<PluginResult> => {
        expect(context.pluginSettings).toEqual({ mode: 'fast' });
        expect(context.authorizedDirs).toEqual(['D:/docs/allowed']);
        expect(context.sessionId).toBe('tool-session');
        const openedFile = await context.services.openFile('D:/docs/allowed/a.txt');
        const openedFolder = await context.services.openFolder('D:/docs/allowed');
        expect(openedFile).toBe(true);
        expect(openedFolder).toBe(true);
        expect(context.services.getAuthorizedDirs()).toEqual(['D:/docs/allowed']);
        expect(Object.prototype.hasOwnProperty.call(context.appSettings.model, 'apiKey')).toBe(
          false,
        );
        expect(
          Object.prototype.hasOwnProperty.call(context.services.getAppSettings().model, 'apiKey'),
        ).toBe(false);
        expect(context.services.getAppSettings().model.model).toBe('test-model');
        expect(context.services.paths.userDataDir).toBe('D:/user');
        expect(context.services.now()).toBe(1735689600000);
        const summary = await context.services.summarize({
          path: 'D:/docs/allowed/a.txt',
          fileName: 'a.txt',
          text: '正文',
        });
        expect(summary).toBe('摘要:a.txt');
        context.services.suggestPetState({
          state: 'searching',
          emotion: 'focused',
          action: 'search',
          intensity: 2,
        });
        context.services.suggestPetState({ state: 'not-a-state' } as unknown as PetStateHint);
        return {
          ok: true,
          tool: toolName,
          data: { args, summary, openedFile, openedFolder },
          message: '搜索完成',
          state: { state: 'success', emotion: 'happy', action: 'nod', intensity: 0.8 },
        };
      },
    );

    const harness = await createHarness({
      handlers: [
        scriptEvents(toolCallEvents([{ id: 'call_1', name: 'echo', args: { text: 'hello' } }])),
        scriptEvents(textEvents('查完啦')),
      ],
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
      pluginSettings: { echo: { mode: 'fast' } },
    });

    await harness.host.chat({ sessionId: 'tool-session', message: '帮我查一下' }, harness.emit);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('echo', { text: 'hello' }, expect.anything());
    expect(harness.services.openFile).toHaveBeenCalledWith('D:/docs/allowed/a.txt');
    expect(harness.services.openFolder).toHaveBeenCalledWith('D:/docs/allowed');
    expect(harness.services.summarize).toHaveBeenCalledWith({
      path: 'D:/docs/allowed/a.txt',
      fileName: 'a.txt',
      text: '正文',
    });

    expect(harness.llm.requests).toHaveLength(2);
    const secondRequest = harness.llm.requests[1];
    expect(secondRequest?.messages).toHaveLength(4);
    expect(secondRequest?.messages[2]).toEqual({
      role: 'assistant',
      content: null,
      toolCalls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'echo', arguments: '{"text":"hello"}' },
        },
      ],
    });
    const toolMessage = secondRequest?.messages[3];
    expect(toolMessage?.role).toBe('tool');
    expect(toolMessage?.toolCallId).toBe('call_1');
    expect(toolMessage?.toolName).toBe('echo');
    const toolPayload = JSON.parse(toolMessage?.content ?? '') as PluginResult<{
      summary: string;
      openedFile: boolean;
      openedFolder: boolean;
    }>;
    expect(toolPayload.ok).toBe(true);
    expect(toolPayload.tool).toBe('echo');
    expect(toolPayload.message).toBe('搜索完成');
    expect(toolPayload.data.summary).toBe('摘要:a.txt');
    expect(toolPayload.data.openedFile).toBe(true);

    const toolCalls = eventsOfType(harness.events, 'tool_call');
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]?.pluginId).toBe('echo');
    expect(toolCalls[0]?.pluginName).toBe('插件-echo');
    expect(toolCalls[0]?.tool).toBe('echo');
    expect(toolCalls[0]?.args).toEqual({ text: 'hello' });
    expect(toolCalls[0]?.callId).toBe('call_1');

    const toolResults = eventsOfType(harness.events, 'tool_result');
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0]?.result.ok).toBe(true);
    expect(toolResults[0]?.result.message).toBe('搜索完成');
    expect(toolResults[0]?.pluginId).toBe('echo');
    expect(toolResults[0]?.callId).toBe('call_1');

    const phases = eventsOfType(harness.events, 'phase');
    const searchingPhase = phases.find((phase) => phase.state === 'searching');
    expect(searchingPhase?.emotion).toBe('focused');
    expect(searchingPhase?.action).toBe('search');
    expect(searchingPhase?.intensity).toBe(1);
    expect(searchingPhase?.event).toBeUndefined();
    const resultSuccessPhase = phases.find(
      (phase) => phase.state === 'success' && phase.vars === undefined,
    );
    expect(resultSuccessPhase?.event).toBe('success');
    expect(resultSuccessPhase?.emotion).toBe('happy');
    expect(resultSuccessPhase?.action).toBe('nod');
    expect(resultSuccessPhase?.intensity).toBe(0.8);
    const finalPhase = phases[phases.length - 1];
    expect(finalPhase?.state).toBe('success');
    expect(finalPhase?.vars?.name).toBe('Sylvie');

    expect(harness.petHints).toContainEqual({
      state: 'searching',
      emotion: 'focused',
      action: 'search',
      intensity: 1,
    });
    expect(harness.petHints[harness.petHints.length - 1]).toEqual({ state: 'success' });

    const trace = await harness.storage.storage.readTrace('tool-session');
    const traceTypes = trace.map((event) => event.type);
    expect(traceTypes).toContain('system_prompt');
    expect(traceTypes).toContain('tool_call');
    expect(traceTypes).toContain('tool_result');
    const toolCallTrace = first(trace.filter((event) => event.type === 'tool_call'));
    if (toolCallTrace.type === 'tool_call') {
      expect(toolCallTrace.payload).toEqual({
        tool: 'echo',
        args: { text: 'hello' },
        pluginId: 'echo',
      });
    }
    const searchingTrace = trace.find(
      (event) => event.type === 'pet_state' && event.payload.state === 'searching',
    );
    expect(searchingTrace).toBeDefined();
    expect(traceTypes.lastIndexOf('tool_result')).toBeGreaterThan(
      traceTypes.lastIndexOf('tool_call'),
    );

    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    const log = first(logs);
    expect(log.pluginId).toBe('echo');
    expect(log.tool).toBe('echo');
    expect(log.sessionId).toBe('tool-session');
    expect(log.ok).toBe(true);
    expect(log.argsSummary).toBe('{"text":"hello"}');
    expect(log.resultSummary).toBe('ok: 搜索完成');
    expect(log.durationMs).toBeGreaterThanOrEqual(0);

    const saved = await harness.storage.storage.getSession('tool-session');
    expect(saved?.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(saved?.messages[1]?.content).toBe('查完啦');
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('查完啦');
    expect(harness.host.failureCount('tool-session')).toBe(0);
  });

  it('传给插件的 appSettings 与 getAppSettings 均不含 apiKey，模型请求仍使用完整设置', async () => {
    const captured: AppSettings[] = [];
    const execute = vi.fn(
      async (toolName: string, _args: unknown, context: PluginContext): Promise<PluginResult> => {
        captured.push(context.appSettings, context.services.getAppSettings());
        return { ok: true, tool: toolName, data: null, message: '探针完成' };
      },
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(toolCallEvents([{ id: 'probe_1', name: 'probe', args: { text: 'x' } }])),
        scriptEvents(textEvents('探针结束')),
      ],
      plugins: [makePlugin({ id: 'probe', tools: [toolCallTool('probe', ['text'])], execute })],
    });

    await harness.host.chat({ sessionId: 'probe-session', message: '检查设置' }, harness.emit);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(2);
    for (const settings of captured) {
      expect(Object.prototype.hasOwnProperty.call(settings.model, 'apiKey')).toBe(false);
      expect(JSON.stringify(settings)).not.toContain(TEST_API_KEY);
      expect(settings.model.model).toBe('test-model');
      expect(settings.authorizedDirs).toEqual(['D:/docs/allowed']);
      expect(settings.privacy.privacyMode).toBe(false);
      expect(settings).not.toBe(harness.getSettings());
    }

    const request = first(harness.llm.requests);
    expect(request.model.apiKey).toBe(TEST_API_KEY);
    expect(request.model).toEqual(harness.getSettings().model);
    expect(JSON.stringify(harness.getSettings())).toContain(TEST_API_KEY);
  });

  it('隐私模式下屏蔽记忆读取工具并在执行入口拒绝，非隐私模式正常', async () => {
    const memoryEntries = [makeMemoryEntry('m1', 'fact', '隐私记忆正文不应回传')];
    const makeMemoryExecute = () =>
      vi.fn(
        async (toolName: string): Promise<PluginResult> => ({
          ok: true,
          tool: toolName,
          data: { entries: memoryEntries },
          message: `找到 ${memoryEntries.length} 条相关记忆`,
        }),
      );
    const makeMemoryPlugin = (execute: ReturnType<typeof makeMemoryExecute>) =>
      makePlugin({
        id: 'memory',
        tools: [
          toolCallTool('recall_memory', ['query']),
          makeTool('list_memories'),
          makeTool('remember_fact'),
          makeTool('forget_memory'),
        ],
        execute,
      });
    const echoExecute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: 'echo 完成',
      }),
    );
    const makeEchoPlugin = () =>
      makePlugin({
        id: 'echo',
        tools: [toolCallTool('echo', ['text'])],
        execute: echoExecute,
      });

    const privacyExecute = makeMemoryExecute();
    const privacyHarness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([
            { id: 'c_recall', name: 'recall_memory', args: { query: '猫' } },
            { id: 'c_list', name: 'list_memories', args: {} },
            { id: 'c_echo', name: 'echo', args: { text: 'hi' } },
          ]),
        ),
        scriptEvents(textEvents('已完成')),
      ],
      plugins: [makeMemoryPlugin(privacyExecute), makeEchoPlugin()],
      memories: memoryEntries,
      settings: createSettings({
        privacy: { privacyMode: true, uploadDocumentConfirmed: false },
      }),
    });

    expect(privacyHarness.host.listTools().map((tool) => tool.name)).toEqual([
      'remember_fact',
      'forget_memory',
      'echo',
    ]);

    await privacyHarness.host.chat(
      { sessionId: 'privacy-tools', message: '回忆一下' },
      privacyHarness.emit,
    );

    const privacyRequest = first(privacyHarness.llm.requests);
    expect(privacyRequest.tools?.map((tool) => tool.name)).toEqual([
      'remember_fact',
      'forget_memory',
      'echo',
    ]);
    const privacySystemText = privacyRequest.messages[0]?.content ?? '';
    expect(privacySystemText).not.toContain('recall_memory');
    expect(privacySystemText).not.toContain('list_memories');
    expect(privacyExecute).not.toHaveBeenCalled();
    expect(echoExecute).toHaveBeenCalledTimes(1);
    expect(privacyHarness.memory.recall).not.toHaveBeenCalled();

    const privacyResults = eventsOfType(privacyHarness.events, 'tool_result');
    expect(privacyResults.map((event) => event.callId)).toEqual([
      'c_recall',
      'c_list',
      'c_echo',
    ]);
    for (const event of privacyResults.filter((item) => item.callId !== 'c_echo')) {
      expect(event.result.ok).toBe(false);
      expect(event.result.data).toBeNull();
      expect(event.result.error?.code).toBe('PERMISSION_DENIED');
      expect(event.result.error?.message).toBe('隐私模式下不可读取或上传记忆');
      expect(event.result.message).toBe('隐私模式下不可读取或上传记忆');
    }

    const privacySecond = privacyHarness.llm.requests[1];
    const privacyToolMessages =
      privacySecond?.messages.filter((message) => message.role === 'tool') ?? [];
    expect(privacyToolMessages.map((message) => message.toolCallId)).toEqual([
      'c_recall',
      'c_list',
      'c_echo',
    ]);
    expect(privacyToolMessages[0]?.content).toContain('隐私模式下不可读取或上传记忆');
    expect(JSON.stringify(privacyHarness.events)).not.toContain('隐私记忆正文不应回传');
    expect(JSON.stringify(privacySecond?.messages ?? [])).not.toContain('隐私记忆正文不应回传');
    const privacyTrace = await privacyHarness.storage.storage.readTrace('privacy-tools');
    expect(JSON.stringify(privacyTrace)).not.toContain('隐私记忆正文不应回传');

    const normalExecute = makeMemoryExecute();
    const normalHarness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([{ id: 'n_recall', name: 'recall_memory', args: { query: '猫' } }]),
        ),
        scriptEvents(textEvents('找到啦')),
      ],
      plugins: [makeMemoryPlugin(normalExecute), makeEchoPlugin()],
      memories: memoryEntries,
    });
    expect(normalHarness.host.listTools().map((tool) => tool.name)).toContain('recall_memory');
    await normalHarness.host.chat(
      { sessionId: 'normal-tools', message: '回忆一下' },
      normalHarness.emit,
    );
    expect(normalExecute).toHaveBeenCalledTimes(1);
    expect(normalExecute).toHaveBeenCalledWith('recall_memory', { query: '猫' }, expect.anything());
    const normalRequest = first(normalHarness.llm.requests);
    expect(normalRequest.tools?.map((tool) => tool.name)).toContain('recall_memory');
    const normalResult = first(
      eventsOfType(normalHarness.events, 'tool_result').filter(
        (event) => event.callId === 'n_recall',
      ),
    );
    expect(normalResult.result.ok).toBe(true);
  });

  it('工具结果与错误消息在事件和模型工具消息中按 apiKey 脱敏且不破坏原始数据', async () => {
    const rawData = {
      note: `结果含密钥 ${TEST_API_KEY}`,
      count: 3,
      flag: true,
      nested: { list: [TEST_API_KEY, 1], nothing: null },
    };
    const rawResult: PluginResult = {
      ok: false,
      tool: 'leak_tool',
      data: rawData,
      message: `结果失败 ${TEST_API_KEY}`,
      error: {
        code: 'PLUGIN_FAILED',
        message: `错误原因 ${TEST_API_KEY}`,
        retriable: true,
        details: { info: `细节 ${TEST_API_KEY}`, level: 2 },
      },
    };
    const execute = vi.fn(async (): Promise<PluginResult> => rawResult);
    const harness = await createHarness({
      handlers: [
        scriptEvents(toolCallEvents([{ id: 'leak_1', name: 'leak_tool', args: { text: 'x' } }])),
        scriptEvents(textEvents('已处理')),
      ],
      plugins: [makePlugin({ id: 'leak', tools: [toolCallTool('leak_tool')], execute })],
    });

    await harness.host.chat({ sessionId: 'output-scrub', message: '处理' }, harness.emit);

    const toolResult = first(eventsOfType(harness.events, 'tool_result')).result;
    expect(JSON.stringify(toolResult)).not.toContain(TEST_API_KEY);
    expect(toolResult.message).toBe('结果失败 ***');
    expect(toolResult.error?.message).toBe('错误原因 ***');
    expect(toolResult.error?.details).toEqual({ info: '细节 ***', level: 2 });
    const data = toolResult.data as typeof rawData;
    expect(data.note).toBe('结果含密钥 ***');
    expect(data.count).toBe(3);
    expect(data.flag).toBe(true);
    expect(data.nested.list).toEqual(['***', 1]);
    expect(data.nested.nothing).toBeNull();

    const secondRequest = harness.llm.requests[1];
    const toolMessage = secondRequest?.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).not.toContain(TEST_API_KEY);
    expect(toolMessage?.content).toContain('***');
    expect(toolMessage?.content).toContain('"count":3');
    expect(toolMessage?.content).toContain('"flag":true');

    const errorPhase = eventsOfType(harness.events, 'phase').find(
      (phase) => phase.state === 'error',
    );
    expect(errorPhase?.vars?.reason).toBe('错误原因 ***');

    expect(rawResult.message).toBe(`结果失败 ${TEST_API_KEY}`);
    expect(rawResult.error?.message).toBe(`错误原因 ${TEST_API_KEY}`);
    expect(rawResult.error?.details).toEqual({ info: `细节 ${TEST_API_KEY}`, level: 2 });
    expect(rawData.note).toBe(`结果含密钥 ${TEST_API_KEY}`);
    expect(rawData.nested.list).toEqual([TEST_API_KEY, 1]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('仅收到 tool_call_delta 时回退拼装工具调用', async () => {
    const execute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: '增量完成',
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([{ id: 'delta_call', name: 'echo', args: { text: 'delta' } }], {
            withDeltasOnly: true,
          }),
        ),
        scriptEvents(textEvents('收到')),
      ],
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
    });

    await harness.host.chat({ sessionId: 'delta', message: '增量测试' }, harness.emit);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('echo', { text: 'delta' }, expect.anything());
    const toolCall = first(eventsOfType(harness.events, 'tool_call'));
    expect(toolCall.callId).toBe('delta_call');
    const secondRequest = harness.llm.requests[1];
    expect(secondRequest?.messages[2]?.toolCalls?.[0]?.id).toBe('delta_call');
    expect(secondRequest?.messages[2]?.toolCalls?.[0]?.function.arguments).toBe(
      '{"text":"delta"}',
    );
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('收到');
  });

  it('对未知工具、禁用插件、非法 JSON 与参数校验失败返回错误并继续对话', async () => {
    const echoExecute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: 'echo 完成',
      }),
    );
    const hiddenExecute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: '不应执行',
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([
            { id: 'c_ghost', name: 'ghost_tool', args: { x: 1 } },
            { id: 'c_disabled', name: 'secret_tool', args: {} },
            { id: 'c_bad_json', name: 'echo', rawArgs: '{bad json' },
            { id: 'c_validation', name: 'echo', args: {} },
          ]),
        ),
        scriptEvents(textEvents('都处理好了')),
      ],
      plugins: [
        makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute: echoExecute }),
        makePlugin({
          id: 'hidden',
          tools: [toolCallTool('secret_tool')],
          execute: hiddenExecute,
        }),
      ],
      registryIsEnabled: (pluginId) => pluginId !== 'hidden',
    });
    expect(harness.host.listTools().map((tool) => tool.name)).toEqual(['echo']);

    await harness.host.chat({ sessionId: 'errors-session', message: '测试错误分支' }, harness.emit);

    expect(echoExecute).not.toHaveBeenCalled();
    expect(hiddenExecute).not.toHaveBeenCalled();

    const results = eventsOfType(harness.events, 'tool_result');
    expect(results).toHaveLength(4);
    expect(results[0]?.callId).toBe('c_ghost');
    expect(results[0]?.pluginId).toBe('');
    expect(results[0]?.result.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(results[0]?.result.message).toBe('工具不存在或对应插件已禁用: ghost_tool');
    expect(results[1]?.callId).toBe('c_disabled');
    expect(results[1]?.pluginId).toBe('');
    expect(results[1]?.result.error?.code).toBe('PLUGIN_DISABLED');
    expect(results[1]?.result.message).toBe('工具不存在或对应插件已禁用: secret_tool');
    expect(results[2]?.callId).toBe('c_bad_json');
    expect(results[2]?.pluginId).toBe('echo');
    expect(results[2]?.result.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(results[2]?.result.message).toBe('工具参数不是合法的 JSON');
    expect(results[2]?.result.error?.details).toEqual({
      issues: [{ path: '$', message: '参数不是合法的 JSON', severity: 'error' }],
    });
    expect(results[3]?.callId).toBe('c_validation');
    expect(results[3]?.pluginId).toBe('echo');
    expect(results[3]?.result.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(results[3]?.result.message).toBe('工具参数校验失败：$.text 缺少必填字段');
    expect(results[3]?.result.error?.details).toEqual({
      issues: [{ path: '$.text', message: '缺少必填字段', severity: 'error' }],
    });

    const calls = eventsOfType(harness.events, 'tool_call');
    expect(calls.map((call) => call.callId)).toEqual([
      'c_ghost',
      'c_disabled',
      'c_bad_json',
      'c_validation',
    ]);
    expect(calls.map((call) => call.pluginId)).toEqual(['', '', 'echo', 'echo']);
    expect(calls[0]?.args).toEqual({ x: 1 });
    expect(calls[2]?.args).toEqual({});
    expect(calls[3]?.args).toEqual({});

    const errorPhases = eventsOfType(harness.events, 'phase').filter(
      (phase) => phase.state === 'error',
    );
    expect(errorPhases).toHaveLength(4);
    expect(errorPhases.map((phase) => phase.vars?.reason)).toEqual([
      '工具不存在或对应插件已禁用: ghost_tool',
      '工具不存在或对应插件已禁用: secret_tool',
      '工具参数不是合法的 JSON',
      '工具参数校验失败：$.text 缺少必填字段',
    ]);

    const secondRequest = harness.llm.requests[1];
    const toolMessages =
      secondRequest?.messages.filter((message) => message.role === 'tool') ?? [];
    expect(toolMessages.map((message) => message.toolCallId)).toEqual([
      'c_ghost',
      'c_disabled',
      'c_bad_json',
      'c_validation',
    ]);
    expect(
      toolMessages.every(
        (message) => typeof message.content === 'string' && message.content.includes('"ok":false'),
      ),
    ).toBe(true);

    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(2);
    expect(logs.every((log) => !log.ok && log.error?.code === 'PLUGIN_PARAM_INVALID')).toBe(true);
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('都处理好了');
  });

  it('将畸形插件结果规范为 PLUGIN_FAILED', async () => {
    const badResults: unknown[] = [
      { ok: true, tool: 'other_tool', data: null, message: '工具名不匹配' },
      { ok: true, message: '缺少 tool 字段' },
    ];
    let callIndex = 0;
    const execute = vi.fn(async (): Promise<PluginResult> => {
      const next = badResults[callIndex];
      callIndex += 1;
      return next as PluginResult;
    });
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([
            { id: 'bad_1', name: 'echo', args: { text: 'one' } },
            { id: 'bad_2', name: 'echo', args: { text: 'two' } },
          ]),
        ),
        scriptEvents(textEvents('结果异常')),
      ],
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
    });

    await harness.host.chat({ sessionId: 'bad-result', message: '测试畸形结果' }, harness.emit);

    const results = eventsOfType(harness.events, 'tool_result');
    expect(results).toHaveLength(2);
    for (const event of results) {
      expect(event.result.ok).toBe(false);
      expect(event.result.tool).toBe('echo');
      expect(event.result.message).toBe('插件返回了无效结果');
      expect(event.result.error?.code).toBe('PLUGIN_FAILED');
      expect(event.result.error?.message).toBe('插件返回了无效结果');
    }
    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(2);
    expect(
      logs.every(
        (log) => !log.ok && log.resultSummary === 'error[PLUGIN_FAILED]: 插件返回了无效结果',
      ),
    ).toBe(true);
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('结果异常');
  });

  it('原样传递插件失败结果并在模型请求中附带工具结果', async () => {
    const failure: PluginResult = {
      ok: false,
      tool: 'echo',
      data: null,
      message: '文件不存在',
      error: { code: 'PLUGIN_FAILED', message: '读取失败', retriable: true },
    };
    const execute = vi.fn(async (): Promise<PluginResult> => failure);
    const harness = await createHarness({
      handlers: [
        scriptEvents(toolCallEvents([{ id: 'fail_1', name: 'echo', args: { text: 'x' } }])),
        scriptEvents(textEvents('抱歉，读取失败了')),
      ],
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
    });

    await harness.host.chat({ sessionId: 'plugin-fail', message: '读取一下' }, harness.emit);

    const toolResult = first(eventsOfType(harness.events, 'tool_result'));
    expect(toolResult.result).toEqual(failure);
    const failurePhase = eventsOfType(harness.events, 'phase').find(
      (phase) => phase.state === 'error',
    );
    expect(failurePhase?.vars?.reason).toBe('读取失败');
    expect(failurePhase?.force).toBeUndefined();
    const secondRequest = harness.llm.requests[1];
    const toolMessage = secondRequest?.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.toolCallId).toBe('fail_1');
    expect(toolMessage?.content).toContain('"code":"PLUGIN_FAILED"');

    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    const log = first(logs);
    expect(log.ok).toBe(false);
    expect(log.resultSummary).toBe('error[PLUGIN_FAILED]: 读取失败');
    expect(log.error).toEqual({ code: 'PLUGIN_FAILED', message: '读取失败', retriable: true });
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('抱歉，读取失败了');
    expect(harness.host.failureCount('plugin-fail')).toBe(0);
    expect(harness.petHints).toEqual([{ state: 'success' }]);
  });

  it('requiresConfirmation 工具在用户同意后执行', async () => {
    const execute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: '写入完成',
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([{ id: 'confirm_call', name: 'write_memory', args: { text: '喜欢猫' } }]),
        ),
        scriptEvents(textEvents('已经记下啦')),
      ],
      plugins: [
        makePlugin({
          id: 'memory',
          name: '记忆插件',
          tools: [
            makeTool('write_memory', {
              parameters: {
                type: 'object',
                properties: { text: { type: 'string' } },
                required: ['text'],
              },
              requiresConfirmation: true,
              confirmationTitle: '写入长期记忆',
              confirmationMessage: '要记住这条内容吗？',
            }),
          ],
          execute,
        }),
      ],
      confirmAction: (_request, respond) => {
        respond({ approved: true, remember: true });
      },
    });

    await harness.host.chat({ sessionId: 'confirm-approve', message: '记住我喜欢猫' }, harness.emit);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('write_memory', { text: '喜欢猫' }, expect.anything());
    expect(harness.confirmRequests).toHaveLength(1);
    const confirmRequest = first(harness.confirmRequests);
    expect(confirmRequest.pluginId).toBe('memory');
    expect(confirmRequest.pluginName).toBe('记忆插件');
    expect(confirmRequest.tool).toBe('write_memory');
    expect(confirmRequest.title).toBe('写入长期记忆');
    expect(confirmRequest.message).toBe('要记住这条内容吗？');
    expect(confirmRequest.details).toEqual({ plugin: '记忆插件', tool: 'write_memory' });
    expect(confirmRequest.rememberable).toBe(false);
    expect(harness.host.respondConfirm('unknown-id', { approved: true })).toBe(false);
    expect(harness.confirmSettled).toEqual([
      { requestId: confirmRequest.id, decision: { approved: true, remember: true } },
    ]);

    const waitingPhase = eventsOfType(harness.events, 'phase').find(
      (phase) => phase.state === 'waiting_confirm',
    );
    expect(waitingPhase?.event).toBe('waiting');
    expect(waitingPhase?.force).toBe(true);
    const confirmEvent = first(eventsOfType(harness.events, 'confirm_request'));
    expect(confirmEvent.request.id).toBe(confirmRequest.id);
    const toolCallEvent = first(eventsOfType(harness.events, 'tool_call'));
    expect(harness.events.indexOf(confirmEvent)).toBeLessThan(
      harness.events.indexOf(toolCallEvent),
    );
    expect(first(eventsOfType(harness.events, 'tool_result')).result.ok).toBe(true);
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('已经记下啦');

    const trace = await harness.storage.storage.readTrace('confirm-approve');
    const waitingTrace = trace.find(
      (event) => event.type === 'pet_state' && event.payload.state === 'waiting_confirm',
    );
    expect(waitingTrace).toBeDefined();
    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.ok).toBe(true);
  });

  it('用户拒绝确认时返回 PERMISSION_DENIED 并继续对话', async () => {
    const execute = vi.fn(
      async (): Promise<PluginResult> => ({
        ok: true,
        tool: 'write_memory',
        data: null,
        message: '不应执行',
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([{ id: 'deny_call', name: 'write_memory', args: { text: '秘密' } }]),
        ),
        scriptEvents(textEvents('好的，不记了')),
      ],
      plugins: [
        makePlugin({
          id: 'memory',
          name: '记忆插件',
          tools: [
            makeTool('write_memory', {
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
        queueMicrotask(() => {
          respond({ approved: false });
        });
      },
    });

    await harness.host.chat({ sessionId: 'confirm-deny', message: '帮我记住' }, harness.emit);

    expect(execute).not.toHaveBeenCalled();
    expect(harness.confirmRequests).toHaveLength(1);
    const results = eventsOfType(harness.events, 'tool_result');
    expect(results).toHaveLength(1);
    const result = first(results).result;
    expect(result.ok).toBe(false);
    expect(result.message).toBe('用户取消了操作');
    expect(result.error).toEqual({
      code: 'PERMISSION_DENIED',
      message: '用户拒绝了该操作',
      retriable: false,
    });
    expect(eventsOfType(harness.events, 'tool_call')).toHaveLength(0);
    const errorPhase = eventsOfType(harness.events, 'phase').find(
      (phase) => phase.state === 'error',
    );
    expect(errorPhase?.vars?.reason).toBe('用户拒绝了该操作');
    expect(errorPhase?.force).toBeUndefined();

    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.ok).toBe(false);
    expect(logs[0]?.error?.code).toBe('PERMISSION_DENIED');
    expect(logs[0]?.resultSummary).toBe('error[PERMISSION_DENIED]: 用户拒绝了该操作');
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('好的，不记了');
  });

  it('dispose 拒绝所有等待中的确认请求', async () => {
    const execute = vi.fn(
      async (): Promise<PluginResult> => ({
        ok: true,
        tool: 'write_memory',
        data: null,
        message: '不应执行',
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([{ id: 'dispose_call', name: 'write_memory', args: { text: '内容' } }]),
        ),
        scriptEvents(textEvents('好的，不写了')),
      ],
      plugins: [
        makePlugin({
          id: 'memory',
          name: '记忆插件',
          tools: [
            makeTool('write_memory', {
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
    });

    await harness.host.chat({ sessionId: 'dispose-session', message: '写入' }, (event) => {
      harness.emit(event);
      if (event.type === 'confirm_request') harness.host.dispose();
    });

    expect(execute).not.toHaveBeenCalled();
    expect(harness.confirmRequests).toHaveLength(1);
    expect(harness.confirmSettled).toEqual([
      { requestId: first(harness.confirmRequests).id, decision: { approved: false } },
    ]);
    const result = first(eventsOfType(harness.events, 'tool_result')).result;
    expect(result.error?.code).toBe('PERMISSION_DENIED');
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('好的，不写了');
  });

  it('onConfirmRequest 抛错时结算并通知 onConfirmSettled，对话不挂起', async () => {
    const execute = vi.fn(
      async (): Promise<PluginResult> => ({
        ok: true,
        tool: 'write_memory',
        data: null,
        message: '不应执行',
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([{ id: 'throw_call', name: 'write_memory', args: { text: '内容' } }]),
        ),
        scriptEvents(textEvents('好的，不写了')),
      ],
      plugins: [
        makePlugin({
          id: 'memory',
          name: '记忆插件',
          tools: [
            makeTool('write_memory', {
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
      confirmAction: () => {
        throw new Error('confirm callback boom');
      },
    });

    await harness.host.chat({ sessionId: 'confirm-throw', message: '写入' }, harness.emit);

    expect(execute).not.toHaveBeenCalled();
    expect(harness.confirmRequests).toHaveLength(1);
    expect(harness.confirmSettled).toEqual([
      { requestId: first(harness.confirmRequests).id, decision: { approved: false } },
    ]);
    expect(first(eventsOfType(harness.events, 'tool_result')).result.error?.code).toBe(
      'PERMISSION_DENIED',
    );
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('好的，不写了');
  });

  it('等待确认期间取消对话时拒绝请求且不执行工具', async () => {
    const execute = vi.fn(
      async (): Promise<PluginResult> => ({
        ok: true,
        tool: 'write_memory',
        data: null,
        message: '不应执行',
      }),
    );
    const controller = new AbortController();
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([{ id: 'cancel_call', name: 'write_memory', args: { text: '内容' } }]),
        ),
        scriptEvents(textEvents('不应到达')),
      ],
      plugins: [
        makePlugin({
          id: 'memory',
          name: '记忆插件',
          tools: [
            makeTool('write_memory', {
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
    });

    await harness.host.chat(
      { sessionId: 'cancel-confirm', message: '写入' },
      (event) => {
        harness.emit(event);
        if (event.type === 'confirm_request') controller.abort();
      },
      { signal: controller.signal },
    );

    expect(execute).not.toHaveBeenCalled();
    expect(harness.confirmRequests).toHaveLength(1);
    expect(harness.confirmSettled).toEqual([
      { requestId: first(harness.confirmRequests).id, decision: { approved: false } },
    ]);
    expect(eventsOfType(harness.events, 'tool_call')).toHaveLength(0);
    expect(eventsOfType(harness.events, 'tool_result')).toHaveLength(0);
    expect(eventsOfType(harness.events, 'confirm_request')).toHaveLength(1);
    expect(eventsOfType(harness.events, 'cancelled')).toHaveLength(1);
    expect(eventsOfType(harness.events, 'done')).toHaveLength(0);
    const idlePhase = eventsOfType(harness.events, 'phase').find(
      (phase) => phase.state === 'idle',
    );
    expect(idlePhase?.event).toBe('idle');
    const session = await harness.storage.storage.getSession('cancel-confirm');
    expect(session?.messages.map((message) => message.role)).toEqual(['user']);
    expect(harness.llm.requests).toHaveLength(1);
    expect(harness.host.failureCount('cancel-confirm')).toBe(0);
  });

  it('模型调用失败时规范化错误、累计失败次数并在成功后清零', async () => {
    const harness = await createHarness({
      handlers: [
        throwHandler(new Error(`上游失败 ${TEST_API_KEY}`)),
        throwHandler(new BuddyError('AUTH_NETWORK', '网络连接失败，请重试')),
        scriptEvents(textEvents('恢复啦')),
        throwHandler(new Error('另一个会话失败')),
      ],
    });

    await harness.host.chat({ sessionId: 'fail-session', message: '你好' }, harness.emit);
    const firstError = first(eventsOfType(harness.events, 'error'));
    expect(firstError.error.code).toBe('INTERNAL_ERROR');
    expect(firstError.error.message).toBe('上游失败 ***');
    expect(firstError.error.message).not.toContain(TEST_API_KEY);
    const firstErrorPhase = eventsOfType(harness.events, 'phase').find(
      (phase) => phase.state === 'error',
    );
    expect(firstErrorPhase?.force).toBe(true);
    expect(firstErrorPhase?.vars?.reason).toBe('上游失败 ***');
    expect(firstErrorPhase?.vars?.reason).not.toContain(TEST_API_KEY);
    expect(harness.petHints).toContainEqual({ state: 'error' });
    expect(harness.host.failureCount('fail-session')).toBe(1);
    const firstTrace = await harness.storage.storage.readTrace('fail-session');
    expect(JSON.stringify(firstTrace)).not.toContain(TEST_API_KEY);
    expect(firstTrace.some((event) => event.type === 'error')).toBe(true);
    const savedAfterFailure = await harness.storage.storage.getSession('fail-session');
    expect(savedAfterFailure?.messages.map((message) => message.role)).toEqual(['user']);

    harness.events.length = 0;
    await harness.host.chat({ sessionId: 'fail-session', message: '再试一次' }, harness.emit);
    const secondError = first(eventsOfType(harness.events, 'error'));
    expect(secondError.error.code).toBe('AUTH_NETWORK');
    expect(secondError.error.message).toBe('网络连接失败，请重试');
    expect(secondError.error.retriable).toBe(true);
    expect(harness.host.failureCount('fail-session')).toBe(2);
    expect(harness.host.failureCount()).toBe(2);

    harness.events.length = 0;
    await harness.host.chat({ sessionId: 'fail-session', message: '恢复对话' }, harness.emit);
    expect(harness.host.failureCount('fail-session')).toBe(0);
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('恢复啦');
    const session = await harness.storage.storage.getSession('fail-session');
    expect(session?.title).toBe('恢复对话');
    expect(session?.messages.map((message) => message.role)).toEqual([
      'user',
      'user',
      'user',
      'assistant',
    ]);

    harness.events.length = 0;
    await harness.host.chat({ sessionId: 'other-session', message: '失败一下' }, harness.emit);
    expect(harness.host.failureCount('other-session')).toBe(1);
    expect(harness.host.failureCount('fail-session')).toBe(0);
    expect(harness.host.failureCount()).toBe(1);
    expect(harness.host.failureCount('missing')).toBe(0);
  });

  it('模型流式输出中途取消时仅保留用户消息并发出 cancelled', async () => {
    const controller = new AbortController();
    const slowHandler: LlmHandler = (request) => {
      return (async function* (): AsyncGenerator<LlmStreamEvent> {
        yield { type: 'text_delta', delta: '半截回复' };
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (request.signal?.aborted) throw makeAbortError();
        yield { type: 'done', finishReason: 'stop' };
      })();
    };
    const harness = await createHarness({ handlers: [slowHandler] });

    await harness.host.chat(
      { sessionId: 'cancel-stream', message: '慢慢说' },
      (event) => {
        harness.emit(event);
        if (event.type === 'chunk') controller.abort();
      },
      { signal: controller.signal },
    );

    expect(harness.llm.requests).toHaveLength(1);
    expect(eventsOfType(harness.events, 'chunk').map((event) => event.delta)).toEqual(['半截回复']);
    expect(eventsOfType(harness.events, 'cancelled')).toHaveLength(1);
    expect(eventsOfType(harness.events, 'error')).toHaveLength(0);
    expect(eventsOfType(harness.events, 'done')).toHaveLength(0);
    const idlePhase = eventsOfType(harness.events, 'phase').find(
      (phase) => phase.state === 'idle',
    );
    expect(idlePhase?.event).toBe('idle');
    const session = await harness.storage.storage.getSession('cancel-stream');
    expect(session?.messages.map((message) => message.role)).toEqual(['user']);
    const trace = await harness.storage.storage.readTrace('cancel-stream');
    expect(trace.map((event) => event.type)).toEqual([
      'system_prompt',
      'user_message',
      'pet_state',
    ]);
    expect(harness.host.failureCount('cancel-stream')).toBe(0);
  });

  it('跨轮保留历史消息与首轮标题', async () => {
    const harness = await createHarness({
      handlers: [
        scriptEvents(textEvents('第一句回复')),
        scriptEvents(textEvents('第二句回复')),
      ],
    });
    const firstMessage = `第一条消息-${'啊'.repeat(40)}`;
    await harness.host.chat({ sessionId: 'multi-turn', message: firstMessage }, harness.emit);
    await harness.host.chat({ sessionId: 'multi-turn', message: '第二句' }, harness.emit);

    const secondRequest = harness.llm.requests[1];
    expect(secondRequest?.messages[0]?.role).toBe('system');
    expect(secondRequest?.messages.slice(1)).toEqual([
      { role: 'user', content: firstMessage },
      { role: 'assistant', content: '第一句回复' },
      { role: 'user', content: '第二句' },
    ]);
    const session = await harness.storage.storage.getSession('multi-turn');
    expect(session?.title).toBe(firstMessage.slice(0, 24));
    expect(session?.messages.map((message) => [message.role, message.content])).toEqual([
      ['user', firstMessage],
      ['assistant', '第一句回复'],
      ['user', '第二句'],
      ['assistant', '第二句回复'],
    ]);
    expect(session?.messageCount).toBe(4);
  });

  it('请求模型时历史最多保留最近 20 条', async () => {
    const harness = await createHarness({ handlers: [scriptEvents(textEvents('收到'))] });
    const messages: ChatMessage[] = [];
    for (let index = 0; index < 30; index += 1) {
      messages.push({
        id: `m_${index}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `消息${index}`,
        createdAt: 100 + index,
      });
    }
    const session: ChatSession = {
      id: 'history-limit',
      title: '旧会话',
      createdAt: 1,
      updatedAt: 2,
      messageCount: messages.length,
      messages,
    };
    await harness.storage.storage.saveSession(session);

    await harness.host.chat({ sessionId: 'history-limit', message: '新消息' }, harness.emit);

    const request = first(harness.llm.requests);
    expect(request.messages).toHaveLength(22);
    expect(request.messages[0]?.role).toBe('system');
    expect(request.messages.slice(1, 21).map((message) => message.content)).toEqual(
      Array.from({ length: 20 }, (_, index) => `消息${index + 10}`),
    );
    expect(request.messages[21]).toEqual({ role: 'user', content: '新消息' });
    const saved = await harness.storage.storage.getSession('history-limit');
    expect(saved?.title).toBe('旧会话');
    expect(saved?.messages).toHaveLength(32);
    expect(saved?.messages[30]?.content).toBe('新消息');
    expect(saved?.messages[31]?.role).toBe('assistant');
  });

  it('历史总字符超出预算时丢弃较旧消息', async () => {
    const harness = await createHarness({ handlers: [scriptEvents(textEvents('继续完成'))] });
    const oldContent = '旧历史内容'.repeat(2200);
    const recentContent = `新回复${'B'.repeat(10000)}`;
    const session: ChatSession = {
      id: 'history-chars',
      title: '长历史',
      createdAt: 1,
      updatedAt: 2,
      messageCount: 2,
      messages: [
        { id: 'old', role: 'user', content: oldContent, createdAt: 1 },
        { id: 'recent', role: 'assistant', content: recentContent, createdAt: 2 },
      ],
    };
    await harness.storage.storage.saveSession(session);

    await harness.host.chat({ sessionId: 'history-chars', message: '继续' }, harness.emit);

    const request = first(harness.llm.requests);
    expect(request.messages.some((message) => message.content === oldContent)).toBe(false);
    const assistant = request.messages.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe(recentContent);
    expect(request.messages[request.messages.length - 1]).toEqual({
      role: 'user',
      content: '继续',
    });
    const totalChars = request.messages.reduce(
      (sum, message) => sum + (message.content?.length ?? 0),
      0,
    );
    expect(totalChars).toBeLessThan(20000);
  });

  it('隐私模式不召回记忆、声明不上传正文并阻止 summarize 服务', async () => {
    let capturedError: unknown;
    const execute = vi.fn(
      async (toolName: string, _args: unknown, context: PluginContext): Promise<PluginResult> => {
        try {
          await context.services.summarize({
            path: 'D:/docs/secret.txt',
            fileName: 'secret.txt',
            text: '机密正文',
          });
        } catch (error) {
          capturedError = error;
          throw error;
        }
        return { ok: true, tool: toolName, data: null, message: '不应到达' };
      },
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(
          toolCallEvents([{ id: 'sum_call', name: 'summarize_doc', args: { text: '机密文档正文' } }]),
        ),
        scriptEvents(textEvents('隐私模式下不能上传哦')),
      ],
      plugins: [
        makePlugin({
          id: 'doc',
          name: '文档插件',
          tools: [toolCallTool('summarize_doc', ['text'])],
          execute,
        }),
      ],
      memories: [makeMemoryEntry('m1', 'fact', '我不该被读取的记忆')],
      settings: createSettings({
        privacy: { privacyMode: true, uploadDocumentConfirmed: false },
      }),
    });

    await harness.host.chat({ sessionId: 'privacy-session', message: '总结一下机密文档' }, harness.emit);

    expect(harness.memory.recall).not.toHaveBeenCalled();
    const request = first(harness.llm.requests);
    const systemText = request.messages[0]?.content ?? '';
    expect(systemText).toContain(
      '隐私模式已开启：长期记忆正文与文档正文不会上传给模型，不要声称记得或读过相关内容',
    );
    expect(systemText).not.toContain('我不该被读取的记忆');
    expect(
      request.messages.some((message) => message.content?.includes('我不该被读取的记忆')),
    ).toBe(false);

    expect(harness.services.summarize).not.toHaveBeenCalled();
    expect(capturedError).toBeInstanceOf(BuddyError);
    if (capturedError instanceof BuddyError) {
      expect(capturedError.code).toBe('PERMISSION_DENIED');
      expect(capturedError.message).toBe('隐私模式已开启，文档正文不会上传给云端模型');
    }
    const toolResult = first(eventsOfType(harness.events, 'tool_result')).result;
    expect(toolResult.ok).toBe(false);
    expect(toolResult.error?.code).toBe('PERMISSION_DENIED');
    expect(toolResult.error?.message).toBe('隐私模式已开启，文档正文不会上传给云端模型');
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe(
      '隐私模式下不能上传哦',
    );

    const trace = await harness.storage.storage.readTrace('privacy-session');
    const promptTrace = trace.find((event) => event.type === 'system_prompt');
    if (promptTrace?.type === 'system_prompt') {
      expect(promptTrace.payload).toContain(
        '隐私模式已开启：长期记忆正文与文档正文不会上传给模型',
      );
      expect(promptTrace.payload).not.toContain('我不该被读取的记忆');
    }
    const logs = await harness.storage.storage.readPluginCallLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.error?.code).toBe('PERMISSION_DENIED');
    expect(harness.host.failureCount('privacy-session')).toBe(0);
  });

  it('超过 maxToolSteps 时停止并报错', async () => {
    const execute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: '完成',
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(toolCallEvents([{ id: 'step_1', name: 'echo', args: { text: 'one' } }])),
        scriptEvents(toolCallEvents([{ id: 'step_2', name: 'echo', args: { text: 'two' } }])),
      ],
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
      maxToolSteps: 1,
    });

    await harness.host.chat({ sessionId: 'step-limit', message: '一直调用工具' }, harness.emit);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(harness.llm.requests).toHaveLength(2);
    const errorEvent = first(eventsOfType(harness.events, 'error'));
    expect(errorEvent.error.code).toBe('INTERNAL_ERROR');
    expect(errorEvent.error.message).toBe('工具调用步骤过多，已停止');
    const errorPhase = eventsOfType(harness.events, 'phase').find(
      (phase) => phase.state === 'error',
    );
    expect(errorPhase?.force).toBe(true);
    expect(errorPhase?.vars?.reason).toBe('工具调用步骤过多，已停止');
    expect(harness.petHints).toContainEqual({ state: 'error' });
    expect(eventsOfType(harness.events, 'done')).toHaveLength(0);
    expect(harness.host.failureCount('step-limit')).toBe(1);
    const trace = await harness.storage.storage.readTrace('step-limit');
    expect(trace.some((event) => event.type === 'error')).toBe(true);
    const saved = await harness.storage.storage.getSession('step-limit');
    expect(saved?.messages.map((message) => message.role)).toEqual(['user']);
  });

  it('maxToolSteps 允许在指定轮次内完成工具调用', async () => {
    const execute = vi.fn(
      async (toolName: string, args: unknown): Promise<PluginResult> => ({
        ok: true,
        tool: toolName,
        data: args,
        message: '完成',
      }),
    );
    const harness = await createHarness({
      handlers: [
        scriptEvents(toolCallEvents([{ id: 's1', name: 'echo', args: { text: '1' } }])),
        scriptEvents(toolCallEvents([{ id: 's2', name: 'echo', args: { text: '2' } }])),
        scriptEvents(textEvents('两步完成')),
      ],
      plugins: [makePlugin({ id: 'echo', tools: [toolCallTool('echo', ['text'])], execute })],
      maxToolSteps: 2,
    });

    await harness.host.chat({ sessionId: 'step-ok', message: '两步' }, harness.emit);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(harness.llm.requests).toHaveLength(3);
    expect(first(eventsOfType(harness.events, 'done')).message.content).toBe('两步完成');
    expect(eventsOfType(harness.events, 'error')).toHaveLength(0);
    expect(harness.host.failureCount('step-ok')).toBe(0);
  });

  it('模型无文本时返回回退话术并记录思考轨迹', async () => {
    const harness = await createHarness({
      handlers: [
        scriptEvents([
          { type: 'reasoning_delta', delta: '先组织一下语言' },
          { type: 'done' },
        ]),
      ],
    });

    await harness.host.chat({ sessionId: 'fallback-session', message: '在吗' }, harness.emit);

    const done = first(eventsOfType(harness.events, 'done'));
    expect(done.message.content).toBe('嗯…我好像没组织好语言，可以再说一次吗？');
    expect(eventsOfType(harness.events, 'chunk')).toHaveLength(0);
    const trace = await harness.storage.storage.readTrace('fallback-session');
    expect(trace.map((event) => event.type)).toEqual([
      'system_prompt',
      'user_message',
      'pet_state',
      'model_reasoning',
      'pet_state',
    ]);
    const reasoningTrace = trace.find((event) => event.type === 'model_reasoning');
    if (reasoningTrace?.type === 'model_reasoning') {
      expect(reasoningTrace.payload).toBe('先组织一下语言');
    }
    const saved = await harness.storage.storage.getSession('fallback-session');
    expect(saved?.messages[1]?.content).toBe('嗯…我好像没组织好语言，可以再说一次吗？');
    expect(saved?.title).toBe('在吗');
  });
});

describe('AgentHost.chat 表演短指令', () => {
  afterEach(cleanupHarnesses);

  it('识别表演指令时不调用模型，直接发出 perform/chunk/done 并落盘会话', async () => {
    const harness = await createHarness({ handlers: [] });
    await harness.host.chat({ sessionId: 'perform-session', message: '跳个舞' }, harness.emit);

    expect(harness.llm.requests).toHaveLength(0);
    expect(harness.memory.recall).not.toHaveBeenCalled();
    expect(harness.events.map((event) => event.type)).toEqual(['start', 'perform', 'chunk', 'done']);

    const perform = first(eventsOfType(harness.events, 'perform'));
    expect(perform.action).toBe('dance');
    expect(perform.emotion).toBe('excited');
    expect(perform.effect).toBe('music');
    expect(perform.label).toBe('跳舞');
    expect(perform.intensity).toBeGreaterThan(0);

    const chunk = first(eventsOfType(harness.events, 'chunk'));
    expect(chunk.delta).toBe('好呀～看我的舞步！♪');
    const done = first(eventsOfType(harness.events, 'done'));
    expect(done.message.role).toBe('assistant');
    expect(done.message.content).toBe('好呀～看我的舞步！♪');
    expect(eventsOfType(harness.events, 'phase')).toHaveLength(0);

    expect(harness.petHints).toContainEqual(
      expect.objectContaining({ state: 'success', action: 'dance', emotion: 'excited' }),
    );

    const session = await harness.storage.storage.getSession('perform-session');
    expect(session?.title).toBe('跳个舞');
    expect(session?.messageCount).toBe(2);
    expect(session?.messages.map((message) => [message.role, message.content])).toEqual([
      ['user', '跳个舞'],
      ['assistant', '好呀～看我的舞步！♪'],
    ]);
    expect(session?.messages[1]?.createdAt).toBe(1735689600000);

    const trace = await harness.storage.storage.readTrace('perform-session');
    expect(trace.map((event) => event.type)).toEqual(['pet_state']);
    expect(harness.host.failureCount('perform-session')).toBe(0);
  });

  it('带任务关键词的请求仍走模型对话，不误触发演出', async () => {
    const harness = await createHarness({
      handlers: [scriptEvents(textEvents('找到了相关视频。', 2))],
    });
    await harness.host.chat({ sessionId: 'task-session', message: '帮我找一下跳舞的视频' }, harness.emit);
    expect(harness.llm.requests).toHaveLength(1);
    expect(eventsOfType(harness.events, 'perform')).toHaveLength(0);
    expect(eventsOfType(harness.events, 'phase').map((phase) => phase.state)).toEqual([
      'thinking',
      'success',
    ]);
    const done = first(eventsOfType(harness.events, 'done'));
    expect(done.message.content).toBe('找到了相关视频。');
  });

  it('使用外部演出内容配置的自定义指令规则与台词', async () => {
    const content = createDefaultPerformanceContentConfig();
    content.commands.rules.unshift({
      id: 'custom_moonwalk',
      label: '太空步',
      action: 'dance',
      emotion: 'excited',
      effect: 'stars',
      intensity: 0.9,
      line: '看我的太空步！',
      patterns: ['太空步'],
    });
    const harness = await createHarness({ handlers: [], performanceContent: content });
    await harness.host.chat({ sessionId: 'custom-perform', message: '来个太空步' }, harness.emit);
    expect(harness.llm.requests).toHaveLength(0);
    const perform = first(eventsOfType(harness.events, 'perform'));
    expect(perform.action).toBe('dance');
    expect(perform.label).toBe('太空步');
    expect(perform.effect).toBe('stars');
    expect(first(eventsOfType(harness.events, 'chunk')).delta).toBe('看我的太空步！');
  });

  it('已中止的请求不会播放表演指令', async () => {
    const harness = await createHarness({ handlers: [] });
    const controller = new AbortController();
    controller.abort();
    await harness.host.chat(
      { sessionId: 'abort-perform', message: '比心' },
      harness.emit,
      { signal: controller.signal },
    );
    expect(harness.llm.requests).toHaveLength(0);
    expect(eventsOfType(harness.events, 'perform')).toHaveLength(0);
    expect(eventsOfType(harness.events, 'cancelled')).toHaveLength(1);
    const session = await harness.storage.storage.getSession('abort-perform');
    expect(session?.messages.map((message) => message.role)).toEqual(['user']);
  });
});

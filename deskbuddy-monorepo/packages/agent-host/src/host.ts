import {
  BuddyError,
  LIMITS,
  createAppError,
  createDefaultAppSettings,
  createId,
  isFiniteNumber,
  isActionName,
  isPetEmotion,
  isPetState,
  isPluginResult,
  isRecord,
  performanceEventForState,
  toAppError,
  detectPerformanceCommand,
  toPublicSettings,
  truncateHistory,
  validateToolArgs,
} from '@deskbuddy/core';
import { type ActionCatalog, createActionCatalog } from '@deskbuddy/core';
import type { PerformanceCommandContent, PerformanceCommandIntent, ValidationIssue } from '@deskbuddy/core';
import type {
  ChatCompletionMessage,
  ChatCompletionRequest,
  LlmClient,
  LlmTool,
  LlmToolCall,
} from '@deskbuddy/llm';
import { SESSION_ID_PATTERN } from '@deskbuddy/storage';
import type { LocalStorage } from '@deskbuddy/storage';
import type {
  AgentStreamEvent,
  AppError,
  AppSettings,
  ChatMessage,
  ChatRequest,
  ChatSession,
  ConfirmDecision,
  ConfirmRequest,
  ErrorCode,
  InvokeToolRequest,
  MemoryEntry,
  MemoryPort,
  PerformanceContentConfig,
  PetStateHint,
  PluginCallLog,
  PluginContext,
  PluginError,
  PluginLogger,
  PluginPaths,
  PluginResult,
  ScheduleHostPort,
  SessionEvent,
} from '@deskbuddy/types';
import { ConfirmManager } from './confirm';
import type { ToolBinding } from './registry';
import type { PluginRegistry } from './registry';
import { buildSystemPrompt } from './systemPrompt';
import {
  redactSecrets,
  scrubSensitiveText,
  summarizeArgs,
  summarizeResult,
  truncateForTrace,
} from './trace';

export interface AgentHostOptions {
  llm: LlmClient;
  registry: PluginRegistry;
  memory: MemoryPort;
  storage: LocalStorage;
  /** 内存中的完整设置（含 model.apiKey），仅主进程使用 */
  getSettings: () => AppSettings;
  getPluginSettings: (pluginId: string) => Record<string, unknown>;
  services: {
    openFile(path: string): Promise<boolean>;
    openFolder(path: string): Promise<boolean>;
    summarize(input: {
      path: string;
      fileName: string;
      text: string;
      maxLength?: number;
      signal?: AbortSignal;
    }): Promise<string>;
    paths: PluginPaths;
    /** 定时任务宿主能力（可选；缺省时定时任务插件会返回服务不可用） */
    scheduler?: ScheduleHostPort;
  };
  /** 当前动作目录（内置动作 + 角色模型 Motion 动作）；缺省仅内置动作 */
  getActionCatalog?: () => ActionCatalog;
  /** 当前演出内容配置（编辑器导出的表演指令规则等）；缺省使用内置默认 */
  getPerformanceContent?: () => PerformanceContentConfig | undefined;
  onPetHint?: (hint: PetStateHint) => void;
  onConfirmRequest?: (request: ConfirmRequest) => void;
  /** 确认请求结算回调（用户决定 / 取消 / dispose / 重复 ID / onConfirmRequest 抛错） */
  onConfirmSettled?: (requestId: string, decision: ConfirmDecision) => void;
  logger?: Partial<PluginLogger>;
  now?: () => number;
  /** 单轮对话最多允许的工具调用轮次，默认 5 */
  maxToolSteps?: number;
}

type PhaseEvent = Extract<AgentStreamEvent, { type: 'phase' }>;

interface ToolRuntime {
  signal?: AbortSignal;
  emit?: (event: AgentStreamEvent) => void;
  streamId?: string;
  sessionId?: string;
  settings: AppSettings;
  apiKey: string;
}

interface ModelStreamResult {
  text: string;
  reasoning: string;
  toolCalls: LlmToolCall[];
}

const DEFAULT_MAX_TOOL_STEPS = 5;
const FALLBACK_REPLY = '嗯…我好像没组织好语言，可以再说一次吗？';
const TOOL_RESULT_MAX_CHARS = 12000;
const TOOL_RESULT_SUFFIX = '…[结果过长已截断]';
const TRACE_TEXT_LIMIT = LIMITS.traceReadLimit;
const TRACE_VALUE_STRING_LIMIT = 1000;
const TRACE_VALUE_ITEM_LIMIT = 12;
/** 隐私模式下禁止模型调用的记忆读取工具（memory 插件） */
const PRIVACY_BLOCKED_MEMORY_TOOLS: ReadonlySet<string> = new Set([
  'recall_memory',
  'list_memories',
]);
const PRIVACY_MEMORY_DENIED_MESSAGE = '隐私模式下不可读取或上传记忆';

function isPrivacyBlockedTool(pluginId: string, toolName: string): boolean {
  return pluginId === 'memory' && PRIVACY_BLOCKED_MEMORY_TOOLS.has(toolName);
}

function extractApiKey(settings: AppSettings): string {
  return typeof settings.model?.apiKey === 'string' ? settings.model.apiKey : '';
}

function isCancellationError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  if (candidate.name === 'AbortError') return true;
  return candidate.code === 'CHAT_CANCELLED';
}

function normalizePetStateHint(hint: unknown, catalog?: ActionCatalog): PetStateHint | null {
  if (!isRecord(hint)) return null;
  if (!isPetState(hint.state)) return null;
  const safeHint: PetStateHint = { state: hint.state };
  if (isPetEmotion(hint.emotion)) safeHint.emotion = hint.emotion;
  if (catalog) {
    if (typeof hint.action === 'string' && catalog.isPlayable(hint.action)) safeHint.action = hint.action;
  } else if (isActionName(hint.action)) {
    safeHint.action = hint.action;
  }
  if (isFiniteNumber(hint.intensity)) {
    safeHint.intensity = Math.min(1, Math.max(0, hint.intensity));
  }
  return safeHint;
}

function normalizeStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') result[key] = item;
  }
  return result;
}

function invalidPluginResultResult(toolName: string): PluginResult {
  return {
    ok: false,
    tool: toolName,
    data: null,
    message: '插件返回了无效结果',
    error: { code: 'PLUGIN_FAILED', message: '插件返回了无效结果', retriable: false },
  };
}

function deniedResult(toolName: string): PluginResult {
  return {
    ok: false,
    tool: toolName,
    data: null,
    message: '用户取消了操作',
    error: { code: 'PERMISSION_DENIED', message: '用户拒绝了该操作', retriable: false },
  };
}

function privacyDeniedResult(toolName: string): PluginResult {
  return {
    ok: false,
    tool: toolName,
    data: null,
    message: PRIVACY_MEMORY_DENIED_MESSAGE,
    error: {
      code: 'PERMISSION_DENIED',
      message: PRIVACY_MEMORY_DENIED_MESSAGE,
      retriable: false,
    },
  };
}

function unknownToolResult(toolName: string, owner: ToolBinding | undefined): PluginResult {
  const code: ErrorCode = owner ? 'PLUGIN_DISABLED' : 'PLUGIN_PARAM_INVALID';
  const message = `工具不存在或对应插件已禁用: ${toolName}`;
  return {
    ok: false,
    tool: toolName,
    data: null,
    message,
    error: { code, message, retriable: false },
  };
}

function invalidArgsResult(toolName: string, message: string, issues: ValidationIssue[]): PluginResult {
  return {
    ok: false,
    tool: toolName,
    data: null,
    message,
    error: { code: 'PLUGIN_PARAM_INVALID', message, retriable: false, details: { issues } },
  };
}

/**
 * Agent Harness 编排器：负责系统提示词装配、消息历史裁剪、模型流式对话、
 * 工具路由/确认/执行/校验/日志/轨迹，以及向表现层回传阶段信号。
 */
export class AgentHost {
  private readonly options: AgentHostOptions;
  private readonly confirms: ConfirmManager;
  private readonly nowFn: () => number;
  private readonly maxToolSteps: number;
  private readonly failureCounts = new Map<string, number>();
  private readonly pendingTraces = new Set<Promise<void>>();

  constructor(options: AgentHostOptions) {
    this.options = options;
    this.nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
    const requestedSteps = options.maxToolSteps;
    this.maxToolSteps =
      typeof requestedSteps === 'number' && Number.isFinite(requestedSteps)
        ? Math.max(0, Math.floor(requestedSteps))
        : DEFAULT_MAX_TOOL_STEPS;
    this.confirms = new ConfirmManager({
      onRequest: (request) => {
        try {
          this.options.onConfirmRequest?.(request);
        } catch (error) {
          this.hostLog('warn', '确认请求回调抛出异常', {
            error: error instanceof Error ? error.name : typeof error,
          });
          // 交回 ConfirmManager 处理，让其以拒绝结束请求，避免调用方永久等待
          throw error;
        }
      },
      onSettled: (requestId, decision) => {
        try {
          this.options.onConfirmSettled?.(requestId, decision);
        } catch (error) {
          this.hostLog('warn', '确认结算回调抛出异常', {
            error: error instanceof Error ? error.name : typeof error,
          });
        }
      },
    });
  }

  // ---------------------------------------------------------------------------
  // 基础工具方法
  // ---------------------------------------------------------------------------

  /** 当前启用插件暴露给模型的工具列表（同名工具先注册者优先；隐私模式屏蔽记忆读取工具） */
  listTools(): LlmTool[] {
    const privacyMode = this.readSettingsSafe().privacy?.privacyMode === true;
    return this.options.registry
      .getToolBindings()
      .filter(
        (binding) => !(privacyMode && isPrivacyBlockedTool(binding.pluginId, binding.tool.name)),
      )
      .map(({ tool }) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      }));
  }

  /** 处理渲染进程返回的用户确认决定 */
  respondConfirm(requestId: string, decision: ConfirmDecision): boolean {
    return this.confirms.resolve(requestId, decision);
  }

  /** 释放宿主资源：拒绝所有等待中的确认请求 */
  dispose(): void {
    this.confirms.denyAll();
  }

  /** 连续失败次数：传入 sessionId 返回该会话计数，缺省返回全部会话合计 */
  failureCount(sessionId?: string): number {
    if (typeof sessionId === 'string') {
      return this.failureCounts.get(sessionId) ?? 0;
    }
    let total = 0;
    for (const count of this.failureCounts.values()) total += count;
    return total;
  }

  // ---------------------------------------------------------------------------
  // 对话主流程
  // ---------------------------------------------------------------------------

  async chat(
    request: ChatRequest,
    emit: (event: AgentStreamEvent) => void,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const streamId = createId('stream');
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : '';
    const rawMessage = typeof request?.message === 'string' ? request.message : '';
    const signal = options.signal;
    const emitEvent = (event: AgentStreamEvent): void => {
      this.safeEmit(emit, event);
    };

    if (!SESSION_ID_PATTERN.test(sessionId)) {
      emitEvent({
        type: 'error',
        streamId,
        sessionId,
        error: createAppError('INTERNAL_ERROR', '会话 ID 不合法'),
      });
      return;
    }

    const trimmed = rawMessage.trim();
    if (trimmed.length === 0) {
      emitEvent({
        type: 'error',
        streamId,
        sessionId,
        error: createAppError('PLUGIN_PARAM_INVALID', '消息内容不能为空'),
      });
      return;
    }

    const settings = this.readSettingsSafe();
    const apiKey = extractApiKey(settings);
    const privacyMode = settings.privacy?.privacyMode === true;
    const startAt = this.nowMs();

    let session: ChatSession;
    try {
      const existing = await this.options.storage.getSession(sessionId);
      session =
        existing ?? {
          id: sessionId,
          title: '新会话',
          createdAt: startAt,
          updatedAt: startAt,
          messageCount: 0,
          messages: [],
        };
    } catch (error) {
      const appError = this.sanitizeAppError(toAppError(error), apiKey);
      emitEvent({ type: 'error', streamId, sessionId, error: appError });
      return;
    }

    const previousMessages = session.messages.slice();
    const userMessage: ChatMessage = {
      id: createId('msg'),
      role: 'user',
      content: trimmed,
      createdAt: startAt,
    };

    emitEvent({ type: 'start', streamId, sessionId, userMessage });

    // 尽早落盘用户消息，保证崩溃/失败后历史仍保留
    session.messages.push(userMessage);
    session.updatedAt = startAt;
    session.messageCount = session.messages.length;
    await this.safeSaveSession(session);

    // 表演短指令（如「跳个舞」「比心」）：不调用模型，直接让角色演出并回复台词
    const commandIntent = detectPerformanceCommand(trimmed, Math.random, this.getPerformanceCommandContent());
    if (commandIntent) {
      await this.finishPerformanceCommand({
        intent: commandIntent,
        session,
        streamId,
        trimmed,
        startAt,
        emit,
        signal,
      });
      return;
    }

    emitEvent({ type: 'phase', streamId, state: 'thinking', event: 'thinking' });

    // 记忆召回（隐私模式下不读取、不注入）
    let memories: MemoryEntry[] = [];
    if (!privacyMode) {
      try {
        const recalled = await this.options.memory.recall(trimmed, {
          limit: LIMITS.memoryInjectCount,
          maxChars: LIMITS.memoryInjectChars,
        });
        memories = Array.isArray(recalled) ? recalled : [];
      } catch (error) {
        this.hostLog('warn', '召回长期记忆失败', {
          error: error instanceof Error ? error.name : typeof error,
        });
        memories = [];
      }
    }

    const tools = this.listTools();
    const systemPrompt = buildSystemPrompt({
      settings,
      memories,
      tools,
      now: startAt,
      privacyMode,
      actionCatalog: this.getActionCatalog(),
    });

    await this.safeTrace(sessionId, {
      type: 'system_prompt',
      payload: scrubSensitiveText(systemPrompt, apiKey),
      at: this.nowMs(),
    });
    await this.safeTrace(sessionId, {
      type: 'user_message',
      payload: { ...userMessage, content: scrubSensitiveText(userMessage.content, apiKey) },
      at: this.nowMs(),
    });
    await this.safeTrace(sessionId, {
      type: 'pet_state',
      payload: { state: 'thinking' },
      at: this.nowMs(),
    });

    // 历史裁剪：仅保留 user/assistant 消息，并预留系统提示词与当前输入预算
    const historyBudget = Math.max(
      2000,
      LIMITS.maxRequestChars - systemPrompt.length - trimmed.length - 1000,
    );
    const priorHistory = previousMessages.filter(
      (message) => message && (message.role === 'user' || message.role === 'assistant'),
    );
    const trimmedHistory = truncateHistory(priorHistory, {
      maxCount: LIMITS.historyKeepCount,
      maxChars: historyBudget,
    });
    const historyMessages: ChatCompletionMessage[] = trimmedHistory.map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: typeof message.content === 'string' ? message.content : '',
    }));

    const workingMessages: ChatCompletionMessage[] = [
      { role: 'system', content: systemPrompt },
      ...historyMessages,
      { role: 'user', content: trimmed },
    ];

    const runtime: ToolRuntime = { signal, emit, streamId, sessionId, settings, apiKey };
    let toolRounds = 0;

    for (;;) {
      if (signal?.aborted) {
        await this.finishCancelled({ session, sessionId, streamId, emit });
        return;
      }

      let modelResult: ModelStreamResult;
      try {
        const llmRequest: ChatCompletionRequest = {
          model: settings.model,
          messages: [...workingMessages],
          ...(tools.length > 0 ? { tools } : {}),
          ...(signal ? { signal } : {}),
        };
        modelResult = await this.streamModel(llmRequest, streamId, emit);
      } catch (error) {
        if (isCancellationError(error, signal)) {
          await this.finishCancelled({ session, sessionId, streamId, emit });
          return;
        }
        await this.finishChatError({ session, sessionId, streamId, emit, error, apiKey });
        return;
      }

      if (signal?.aborted) {
        await this.finishCancelled({ session, sessionId, streamId, emit });
        return;
      }

      if (modelResult.reasoning.trim().length > 0) {
        await this.safeTrace(sessionId, {
          type: 'model_reasoning',
          payload: this.clipText(
            scrubSensitiveText(modelResult.reasoning, apiKey),
            TRACE_TEXT_LIMIT,
          ),
          at: this.nowMs(),
        });
      }

      const { text, toolCalls } = modelResult;

      if (toolCalls.length === 0) {
        const finalText = text.trim().length > 0 ? text : FALLBACK_REPLY;
        const doneAt = this.nowMs();
        const assistantMessage: ChatMessage = {
          id: createId('msg'),
          role: 'assistant',
          content: finalText,
          createdAt: doneAt,
        };
        session.messages.push(assistantMessage);
        session.updatedAt = doneAt;
        if (!session.title || session.title === '新会话') {
          session.title = trimmed.slice(0, 24);
        }
        session.messageCount = session.messages.length;
        await this.safeSaveSession(session);
        this.failureCounts.delete(sessionId);
        await this.safeTrace(sessionId, {
          type: 'pet_state',
          payload: { state: 'success' },
          at: this.nowMs(),
        });
        emitEvent({ type: 'done', streamId, sessionId, message: assistantMessage });
        emitEvent({
          type: 'phase',
          streamId,
          state: 'success',
          event: 'success',
          vars: { name: this.personalityName(settings) },
        });
        this.safeOnPetHint({ state: 'success' });
        return;
      }

      if (toolRounds >= this.maxToolSteps) {
        await this.finishStepLimit({ session, sessionId, streamId, emit });
        return;
      }
      toolRounds += 1;

      workingMessages.push({
        role: 'assistant',
        content: text.length > 0 ? text : null,
        toolCalls: toolCalls.map((toolCall) => ({
          id: toolCall.id,
          type: 'function',
          function: { name: toolCall.function.name, arguments: toolCall.function.arguments },
        })),
      });

      let cancelled = false;

      for (const toolCall of toolCalls) {
        if (signal?.aborted) {
          cancelled = true;
          break;
        }

        const callId = toolCall.id.length > 0 ? toolCall.id : createId('call');
        const toolName = toolCall.function.name;
        let startedAt = this.nowMs();

        // 1) 解析参数 JSON
        let parsedArgs: unknown = {};
        let parseError = false;
        const rawArgs = toolCall.function.arguments;
        if (typeof rawArgs === 'string' && rawArgs.trim().length > 0) {
          try {
            parsedArgs = JSON.parse(rawArgs) as unknown;
          } catch {
            parseError = true;
            parsedArgs = {};
          }
        }

        // 2) 查找工具归属
        const binding = this.options.registry.findTool(toolName);
        if (!binding) {
          const owner = this.options.registry.findToolOwner(toolName);
          const result = this.sanitizeResultForOutput(unknownToolResult(toolName, owner), apiKey);
          emitEvent({
            type: 'tool_call',
            streamId,
            pluginId: '',
            pluginName: '',
            tool: toolName,
            args: parsedArgs,
            callId,
          });
          emitEvent({
            type: 'tool_result',
            streamId,
            callId,
            pluginId: '',
            tool: toolName,
            result,
          });
          await this.safeTrace(sessionId, {
            type: 'tool_result',
            payload: this.sanitizeResultForTrace(result, apiKey),
            at: this.nowMs(),
          });
          workingMessages.push(this.buildToolMessage(callId, toolName, result));
          this.emitResultPhase(emitEvent, streamId, result, apiKey);
          continue;
        }

        // 2.5) 隐私模式下拒绝记忆读取工具（即使模型绕过工具列表/通过历史伪造调用）
        if (
          this.isPrivacyModeActive(runtime.settings) &&
          isPrivacyBlockedTool(binding.pluginId, toolName)
        ) {
          const result = this.sanitizeResultForOutput(privacyDeniedResult(toolName), apiKey);
          emitEvent({
            type: 'tool_call',
            streamId,
            pluginId: binding.pluginId,
            pluginName: binding.pluginName,
            tool: toolName,
            args: parsedArgs,
            callId,
          });
          emitEvent({
            type: 'tool_result',
            streamId,
            callId,
            pluginId: binding.pluginId,
            tool: toolName,
            result,
          });
          await this.safeTrace(sessionId, {
            type: 'tool_result',
            payload: this.sanitizeResultForTrace(result, apiKey),
            at: this.nowMs(),
          });
          await this.appendCallLog({
            binding,
            toolName,
            args: parsedArgs,
            result,
            sessionId,
            startedAt,
            apiKey,
          });
          workingMessages.push(this.buildToolMessage(callId, toolName, result));
          this.emitResultPhase(emitEvent, streamId, result, apiKey);
          continue;
        }

        // 3) 参数 JSON 解析失败
        if (parseError) {
          const issues: ValidationIssue[] = [
            { path: '$', message: '参数不是合法的 JSON', severity: 'error' },
          ];
          const message = '工具参数不是合法的 JSON';
          const result = this.sanitizeResultForOutput(
            invalidArgsResult(toolName, message, issues),
            apiKey,
          );
          emitEvent({
            type: 'tool_call',
            streamId,
            pluginId: binding.pluginId,
            pluginName: binding.pluginName,
            tool: toolName,
            args: parsedArgs,
            callId,
          });
          emitEvent({
            type: 'tool_result',
            streamId,
            callId,
            pluginId: binding.pluginId,
            tool: toolName,
            result,
          });
          await this.safeTrace(sessionId, {
            type: 'tool_result',
            payload: this.sanitizeResultForTrace(result, apiKey),
            at: this.nowMs(),
          });
          await this.appendCallLog({
            binding,
            toolName,
            args: parsedArgs,
            result,
            sessionId,
            startedAt,
            apiKey,
          });
          workingMessages.push(this.buildToolMessage(callId, toolName, result));
          this.emitResultPhase(emitEvent, streamId, result, apiKey);
          continue;
        }

        // 4) 参数结构校验
        const argIssues = validateToolArgs(binding.tool, parsedArgs);
        if (argIssues.length > 0) {
          const message = `工具参数校验失败：${argIssues.map((issue) => `${issue.path} ${issue.message}`).join('；')}`;
          const result = this.sanitizeResultForOutput(
            invalidArgsResult(toolName, message, argIssues),
            apiKey,
          );
          emitEvent({
            type: 'tool_call',
            streamId,
            pluginId: binding.pluginId,
            pluginName: binding.pluginName,
            tool: toolName,
            args: parsedArgs,
            callId,
          });
          emitEvent({
            type: 'tool_result',
            streamId,
            callId,
            pluginId: binding.pluginId,
            tool: toolName,
            result,
          });
          await this.safeTrace(sessionId, {
            type: 'tool_result',
            payload: this.sanitizeResultForTrace(result, apiKey),
            at: this.nowMs(),
          });
          await this.appendCallLog({
            binding,
            toolName,
            args: parsedArgs,
            result,
            sessionId,
            startedAt,
            apiKey,
          });
          workingMessages.push(this.buildToolMessage(callId, toolName, result));
          this.emitResultPhase(emitEvent, streamId, result, apiKey);
          continue;
        }

        // 5) 危险/敏感操作确认
        if (binding.tool.requiresConfirmation) {
          const confirmRequest = this.buildDefaultConfirmRequest(binding);
          const decision = await this.runConfirmation(confirmRequest, {
            signal,
            emit,
            streamId,
            sessionId,
          });
          if (signal?.aborted) {
            cancelled = true;
            break;
          }
          if (!decision.approved) {
            const result = this.sanitizeResultForOutput(deniedResult(toolName), apiKey);
            emitEvent({
              type: 'tool_result',
              streamId,
              callId,
              pluginId: binding.pluginId,
              tool: toolName,
              result,
            });
            await this.safeTrace(sessionId, {
              type: 'tool_result',
              payload: this.sanitizeResultForTrace(result, apiKey),
              at: this.nowMs(),
            });
            await this.appendCallLog({
              binding,
              toolName,
              args: parsedArgs,
              result,
              sessionId,
              startedAt,
              apiKey,
            });
            workingMessages.push(this.buildToolMessage(callId, toolName, result));
            this.emitResultPhase(emitEvent, streamId, result, apiKey);
            continue;
          }
        }

        // 6) 执行插件
        emitEvent({
          type: 'tool_call',
          streamId,
          pluginId: binding.pluginId,
          pluginName: binding.pluginName,
          tool: toolName,
          args: parsedArgs,
          callId,
        });
        await this.safeTrace(sessionId, {
          type: 'tool_call',
          payload: {
            tool: toolName,
            args: this.sanitizeForTrace(parsedArgs, apiKey),
            pluginId: binding.pluginId,
          },
          at: this.nowMs(),
        });
        startedAt = this.nowMs();
        const executed = await this.executePluginTool(binding, parsedArgs, runtime);
        if (executed === 'cancelled' || signal?.aborted) {
          cancelled = true;
          break;
        }
        const result = this.sanitizeResultForOutput(executed, apiKey);

        emitEvent({
          type: 'tool_result',
          streamId,
          callId,
          pluginId: binding.pluginId,
          tool: toolName,
          result,
        });
        await this.safeTrace(sessionId, {
          type: 'tool_result',
          payload: this.sanitizeResultForTrace(result, apiKey),
          at: this.nowMs(),
        });
        await this.appendCallLog({
          binding,
          toolName,
          args: parsedArgs,
          result,
          sessionId,
          startedAt,
          apiKey,
        });
        workingMessages.push(this.buildToolMessage(callId, toolName, result));
        this.emitResultPhase(emitEvent, streamId, result, apiKey);
      }

      if (cancelled) {
        await this.finishCancelled({ session, sessionId, streamId, emit });
        return;
      }
      if (signal?.aborted) {
        await this.finishCancelled({ session, sessionId, streamId, emit });
        return;
      }

      await this.safeTrace(sessionId, {
        type: 'pet_state',
        payload: { state: 'thinking' },
        at: this.nowMs(),
      });
      emitEvent({ type: 'phase', streamId, state: 'thinking', event: 'thinking' });
    }
  }

  // ---------------------------------------------------------------------------
  // 直接工具调用
  // ---------------------------------------------------------------------------

  async invokeTool(
    request: InvokeToolRequest,
    options: { signal?: AbortSignal; emit?: (event: AgentStreamEvent) => void; streamId?: string } = {},
  ): Promise<PluginResult> {
    const pluginId = typeof request?.pluginId === 'string' ? request.pluginId : '';
    const toolName = typeof request?.tool === 'string' ? request.tool : '';
    const settings = this.readSettingsSafe();
    const apiKey = extractApiKey(settings);
    const runtime: ToolRuntime = {
      signal: options.signal,
      emit: options.emit,
      streamId: options.streamId,
      sessionId: request?.sessionId,
      settings,
      apiKey,
    };

    const plugin = this.options.registry.get(pluginId);
    if (!plugin || !this.options.registry.isEnabled(pluginId)) {
      const message = !plugin ? `插件不存在: ${pluginId}` : `插件已禁用: ${pluginId}`;
      return this.sanitizeResultForOutput(
        {
          ok: false,
          tool: toolName,
          data: null,
          message,
          error: { code: 'PLUGIN_DISABLED', message, retriable: false },
        },
        apiKey,
      );
    }

    const binding = this.options.registry.resolveTool(pluginId, toolName);
    if (!binding) {
      const message = `工具不存在: ${toolName}`;
      return this.sanitizeResultForOutput(
        {
          ok: false,
          tool: toolName,
          data: null,
          message,
          error: { code: 'PLUGIN_PARAM_INVALID', message, retriable: false },
        },
        apiKey,
      );
    }

    const startedAt = this.nowMs();

    // 隐私模式下拒绝记忆读取工具（双重防御：插件层仍会自行校验）
    if (
      this.isPrivacyModeActive(runtime.settings) &&
      isPrivacyBlockedTool(binding.pluginId, toolName)
    ) {
      const result = this.sanitizeResultForOutput(privacyDeniedResult(toolName), apiKey);
      await this.traceDirectResult(request.sessionId, result, apiKey);
      await this.appendCallLog({
        binding,
        toolName,
        args: request.args,
        result,
        sessionId: request.sessionId,
        startedAt,
        apiKey,
      });
      return result;
    }

    const argIssues = validateToolArgs(binding.tool, request.args);
    if (argIssues.length > 0) {
      const message = `工具参数校验失败：${argIssues.map((issue) => `${issue.path} ${issue.message}`).join('；')}`;
      const result = this.sanitizeResultForOutput(
        invalidArgsResult(toolName, message, argIssues),
        apiKey,
      );
      await this.traceDirectResult(request.sessionId, result, apiKey);
      await this.appendCallLog({
        binding,
        toolName,
        args: request.args,
        result,
        sessionId: request.sessionId,
        startedAt,
        apiKey,
      });
      return result;
    }

    if (options.signal?.aborted) {
      return this.sanitizeResultForOutput(
        {
          ok: false,
          tool: toolName,
          data: null,
          message: '操作已取消',
          error: { code: 'CHAT_CANCELLED', message: '操作已取消', retriable: false },
        },
        apiKey,
      );
    }

    if (binding.tool.requiresConfirmation) {
      const confirmRequest = this.buildDefaultConfirmRequest(binding);
      const decision = await this.runConfirmation(confirmRequest, {
        signal: options.signal,
        emit: options.emit,
        streamId: options.streamId,
        sessionId: request.sessionId,
      });
      if (options.signal?.aborted) {
        return this.sanitizeResultForOutput(
          {
            ok: false,
            tool: toolName,
            data: null,
            message: '操作已取消',
            error: { code: 'CHAT_CANCELLED', message: '操作已取消', retriable: false },
          },
          apiKey,
        );
      }
      if (!decision.approved) {
        const result = this.sanitizeResultForOutput(deniedResult(toolName), apiKey);
        await this.traceDirectResult(request.sessionId, result, apiKey);
        await this.appendCallLog({
          binding,
          toolName,
          args: request.args,
          result,
          sessionId: request.sessionId,
          startedAt,
          apiKey,
        });
        return result;
      }
    }

    if (request.sessionId) {
      await this.safeTrace(request.sessionId, {
        type: 'tool_call',
        payload: {
          tool: toolName,
          args: this.sanitizeForTrace(request.args, apiKey),
          pluginId: binding.pluginId,
        },
        at: this.nowMs(),
      });
    }

    const executed = await this.executePluginTool(binding, request.args, runtime);
    if (executed === 'cancelled') {
      return this.sanitizeResultForOutput(
        {
          ok: false,
          tool: toolName,
          data: null,
          message: '操作已取消',
          error: { code: 'CHAT_CANCELLED', message: '操作已取消', retriable: false },
        },
        apiKey,
      );
    }
    const result = this.sanitizeResultForOutput(executed, apiKey);

    await this.traceDirectResult(request.sessionId, result, apiKey);
    await this.appendCallLog({
      binding,
      toolName,
      args: request.args,
      result,
      sessionId: request.sessionId,
      startedAt,
      apiKey,
    });
    return result;
  }

  // ---------------------------------------------------------------------------
  // 内部实现
  // ---------------------------------------------------------------------------

  private async traceDirectResult(
    sessionId: string | undefined,
    result: PluginResult,
    apiKey: string,
  ): Promise<void> {
    if (!sessionId) return;
    await this.safeTrace(sessionId, {
      type: 'tool_result',
      payload: this.sanitizeResultForTrace(result, apiKey),
      at: this.nowMs(),
    });
  }

  private async executePluginTool(
    binding: ToolBinding,
    args: unknown,
    runtime: ToolRuntime,
  ): Promise<PluginResult | 'cancelled'> {
    const toolName = binding.tool.name;
    // 工具执行入口兜底：隐私模式下拒绝记忆读取工具（即使绕过工具列表或直接 invokeTool）
    if (
      this.isPrivacyModeActive(runtime.settings) &&
      isPrivacyBlockedTool(binding.pluginId, toolName)
    ) {
      return privacyDeniedResult(toolName);
    }
    const context = this.buildPluginContext(binding, runtime);
    let rawResult: unknown;
    try {
      rawResult = await binding.plugin.execute(toolName, args, context);
    } catch (error) {
      await this.flushPendingTraces();
      if (isCancellationError(error, runtime.signal)) return 'cancelled';
      const appError = this.sanitizeAppError(toAppError(error), runtime.apiKey);
      return {
        ok: false,
        tool: toolName,
        data: null,
        message: appError.message,
        error: { code: appError.code, message: appError.message, retriable: appError.retriable },
      };
    }
    await this.flushPendingTraces();
    if (isPluginResult(rawResult) && rawResult.tool === toolName) {
      return rawResult;
    }
    return invalidPluginResultResult(toolName);
  }

  private buildDefaultConfirmRequest(binding: ToolBinding): ConfirmRequest {
    return {
      id: createId('confirm'),
      pluginId: binding.pluginId,
      pluginName: binding.pluginName,
      tool: binding.tool.name,
      title: binding.tool.confirmationTitle ?? '需要确认',
      message:
        binding.tool.confirmationMessage ??
        `允许「${binding.pluginName}」执行「${binding.tool.name}」吗？`,
      details: { plugin: binding.pluginName, tool: binding.tool.name },
      rememberable: false,
    };
  }

  private async runConfirmation(
    request: ConfirmRequest,
    context: {
      signal?: AbortSignal;
      emit?: (event: AgentStreamEvent) => void;
      streamId?: string;
      sessionId?: string;
    },
  ): Promise<ConfirmDecision> {
    const { signal, emit, streamId, sessionId } = context;
    if (signal?.aborted) return { approved: false };

    if (emit && streamId) {
      this.safeEmit(emit, {
        type: 'phase',
        streamId,
        state: 'waiting_confirm',
        event: 'waiting',
        force: true,
      });
    }
    if (sessionId) {
      await this.safeTrace(sessionId, {
        type: 'pet_state',
        payload: { state: 'waiting_confirm' },
        at: this.nowMs(),
      });
    }

    // 先登记 pending 再推送事件，避免渲染层同步响应时 resolve 落空
    const decisionPromise = this.confirms.request(request, { signal });
    if (emit && streamId) {
      this.safeEmit(emit, { type: 'confirm_request', streamId, request });
    }

    const decision = await decisionPromise;
    if (signal?.aborted) return { approved: false };

    if (sessionId) {
      await this.safeTrace(sessionId, {
        type: 'pet_state',
        payload: { state: 'thinking' },
        at: this.nowMs(),
      });
    }
    if (emit && streamId) {
      this.safeEmit(emit, { type: 'phase', streamId, state: 'thinking', event: 'thinking' });
    }

    const normalized: ConfirmDecision = { approved: decision.approved === true };
    if (decision.remember !== undefined) normalized.remember = decision.remember;
    return normalized;
  }

  private buildPluginContext(binding: ToolBinding, runtime: ToolRuntime): PluginContext {
    const settings = runtime.settings;
    // 插件只能拿到剥离 model.apiKey 的公开设置视图；宿主内部仍使用完整 settings
    const publicSettings = toPublicSettings(settings) as AppSettings;
    const authorizedDirs = Array.isArray(settings.authorizedDirs)
      ? [...settings.authorizedDirs]
      : [];
    const pluginSettings = this.readPluginSettings(binding.pluginId);
    const logger = this.createPluginLogger(binding.pluginId, settings);
    const emit = runtime.emit;
    const streamId = runtime.streamId;
    const sessionId = runtime.sessionId;

    return {
      pluginId: binding.pluginId,
      pluginSettings,
      appSettings: publicSettings,
      authorizedDirs,
      services: {
        getAppSettings: () => publicSettings,
        getAuthorizedDirs: () => [...authorizedDirs],
        openFile: (path) => this.options.services.openFile(path),
        openFolder: (path) => this.options.services.openFolder(path),
        summarize: async (input) => {
          if (this.isPrivacyModeActive(settings)) {
            throw new BuddyError('PERMISSION_DENIED', '隐私模式已开启，文档正文不会上传给云端模型');
          }
          return this.options.services.summarize(input);
        },
        isActionAvailable: (action) => this.getActionCatalog().isPlayable(action),
        ...(this.options.services.scheduler ? { scheduler: this.options.services.scheduler } : {}),
        suggestPetState: (hint) => {
          const safeHint = normalizePetStateHint(hint, this.getActionCatalog());
          if (!safeHint) return;
          if (sessionId) {
            this.queueTrace(sessionId, {
              type: 'pet_state',
              payload: safeHint,
              at: this.nowMs(),
            });
          }
          this.safeOnPetHint(safeHint);
          if (emit && streamId) {
            const phase: PhaseEvent = { type: 'phase', streamId, state: safeHint.state };
            if (safeHint.emotion !== undefined) phase.emotion = safeHint.emotion;
            if (safeHint.action !== undefined) phase.action = safeHint.action;
            if (safeHint.intensity !== undefined) phase.intensity = safeHint.intensity;
            this.safeEmit(emit, phase);
          }
        },
        confirm: async (req) => {
          const toolName =
            typeof req.tool === 'string' && req.tool.trim().length > 0
              ? req.tool
              : binding.tool.name;
          const title =
            typeof req.title === 'string' && req.title.trim().length > 0
              ? req.title
              : '需要确认';
          const message =
            typeof req.message === 'string' && req.message.trim().length > 0
              ? req.message
              : `允许「${binding.pluginName}」执行「${toolName}」吗？`;
          const details = normalizeStringRecord(req.details);
          const request: ConfirmRequest = {
            id: createId('confirm'),
            pluginId: binding.pluginId,
            pluginName: binding.pluginName,
            tool: toolName,
            title,
            message,
            ...(details !== undefined ? { details } : {}),
            ...(typeof req.rememberable === 'boolean'
              ? { rememberable: req.rememberable }
              : {}),
          };
          const decision = await this.runConfirmation(request, {
            signal: runtime.signal,
            emit,
            streamId,
            sessionId,
          });
          if (runtime.signal?.aborted) return { approved: false };
          return decision;
        },
        memory: this.options.memory,
        paths: this.options.services.paths,
        now: () => this.nowMs(),
      },
      logger,
      signal: runtime.signal,
      sessionId,
    };
  }

  private async streamModel(
    request: ChatCompletionRequest,
    streamId: string,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<ModelStreamResult> {
    let text = '';
    let reasoning = '';
    const collected: LlmToolCall[] = [];
    const deltaCalls = new Map<number, { id?: string; name?: string; arguments: string }>();

    for await (const event of this.options.llm.chatStream(request)) {
      switch (event.type) {
        case 'text_delta': {
          const delta = typeof event.delta === 'string' ? event.delta : '';
          if (delta.length > 0) {
            text += delta;
            this.safeEmit(emit, { type: 'chunk', streamId, delta });
          }
          break;
        }
        case 'reasoning_delta': {
          if (typeof event.delta === 'string') reasoning += event.delta;
          break;
        }
        case 'tool_call_delta': {
          const index = typeof event.index === 'number' ? event.index : 0;
          const current = deltaCalls.get(index) ?? { arguments: '' };
          if (typeof event.id === 'string' && event.id.length > 0) current.id = event.id;
          if (typeof event.name === 'string' && event.name.length > 0) current.name = event.name;
          if (typeof event.argumentsDelta === 'string') current.arguments += event.argumentsDelta;
          deltaCalls.set(index, current);
          break;
        }
        case 'tool_call': {
          if (event.toolCall && typeof event.toolCall === 'object') {
            collected.push(event.toolCall);
          }
          break;
        }
        case 'done':
          break;
      }
    }

    let rawCalls = collected;
    if (rawCalls.length === 0 && deltaCalls.size > 0) {
      const assembled: LlmToolCall[] = [];
      const indexes = [...deltaCalls.keys()].sort((a, b) => a - b);
      for (const index of indexes) {
        const acc = deltaCalls.get(index);
        if (!acc || typeof acc.name !== 'string' || acc.name.length === 0) continue;
        assembled.push({
          id: acc.id && acc.id.length > 0 ? acc.id : createId('call'),
          type: 'function',
          function: {
            name: acc.name,
            arguments: acc.arguments.length > 0 ? acc.arguments : '{}',
          },
        });
      }
      rawCalls = assembled;
    }

    return { text, reasoning, toolCalls: this.normalizeToolCalls(rawCalls) };
  }

  private normalizeToolCalls(calls: LlmToolCall[]): LlmToolCall[] {
    const result: LlmToolCall[] = [];
    for (const call of calls) {
      if (!call || typeof call !== 'object') continue;
      const fn = (call as { function?: { name?: unknown; arguments?: unknown } }).function;
      if (!fn || typeof fn.name !== 'string') continue;
      const id = typeof call.id === 'string' && call.id.length > 0 ? call.id : createId('call');
      let rawArgs: string;
      if (typeof fn.arguments === 'string') {
        rawArgs = fn.arguments;
      } else if (fn.arguments === undefined || fn.arguments === null) {
        rawArgs = '';
      } else {
        try {
          rawArgs = JSON.stringify(fn.arguments) ?? '';
        } catch {
          rawArgs = '';
        }
      }
      result.push({
        id,
        type: 'function',
        function: {
          name: fn.name,
          arguments: rawArgs.trim().length > 0 ? rawArgs : '{}',
        },
      });
    }
    return result;
  }

  private buildToolMessage(
    callId: string,
    toolName: string,
    result: PluginResult,
  ): ChatCompletionMessage {
    let json: string;
    try {
      json = JSON.stringify(result) ?? '';
    } catch {
      try {
        json = JSON.stringify({ ok: result.ok, tool: result.tool, message: result.message }) ?? '';
      } catch {
        json = String(result.message ?? '');
      }
    }
    return {
      role: 'tool',
      toolCallId: callId,
      toolName,
      content: this.clipWithSuffix(json, TOOL_RESULT_MAX_CHARS, TOOL_RESULT_SUFFIX),
    };
  }

  private emitResultPhase(
    emit: (event: AgentStreamEvent) => void,
    streamId: string,
    result: PluginResult,
    apiKey: string,
  ): void {
    if (!result.ok) {
      const reason = this.clipText(
        scrubSensitiveText(result.error?.message ?? result.message, apiKey),
        300,
      );
      this.safeEmit(emit, {
        type: 'phase',
        streamId,
        state: 'error',
        event: 'error',
        vars: { reason },
      });
      return;
    }
    if (result.state) {
      const hint = normalizePetStateHint(result.state, this.getActionCatalog());
      if (!hint) return;
      const phase: PhaseEvent = {
        type: 'phase',
        streamId,
        state: hint.state,
        event: performanceEventForState(hint.state),
      };
      if (hint.emotion !== undefined) phase.emotion = hint.emotion;
      if (hint.action !== undefined) phase.action = hint.action;
      if (hint.intensity !== undefined) phase.intensity = hint.intensity;
      this.safeEmit(emit, phase);
      this.safeOnPetHint(hint);
    }
  }

  /**
   * 表演短指令的本地快速路径：
   * - 不调用模型、不消耗 API Key，离线也能演出；
   * - 依次发出 perform（动作/情绪/特效）、chunk（台词）、done（落盘助手消息）；
   * - 写入会话与轨迹，保持历史完整与失败计数清理。
   */
  private async finishPerformanceCommand(params: {
    intent: PerformanceCommandIntent;
    session: ChatSession;
    streamId: string;
    trimmed: string;
    startAt: number;
    emit: (event: AgentStreamEvent) => void;
    signal?: AbortSignal;
  }): Promise<void> {
    const { intent, session, streamId, trimmed, emit, signal } = params;
    if (signal?.aborted) {
      await this.finishCancelled({ session, sessionId: session.id, streamId, emit });
      return;
    }
    const doneAt = this.nowMs();
    const assistantMessage: ChatMessage = {
      id: createId('msg'),
      role: 'assistant',
      content: intent.line,
      createdAt: doneAt,
    };
    session.messages.push(assistantMessage);
    session.updatedAt = doneAt;
    if (!session.title || session.title === '新会话') {
      session.title = trimmed.slice(0, 24);
    }
    session.messageCount = session.messages.length;
    await this.safeSaveSession(session);
    this.failureCounts.delete(session.id);

    await this.safeTrace(session.id, {
      type: 'pet_state',
      payload: {
        state: 'success',
        action: intent.action,
        emotion: intent.emotion,
        ...(intent.intensity !== undefined ? { intensity: intent.intensity } : {}),
      },
      at: this.nowMs(),
    });

    const performEvent: AgentStreamEvent = {
      type: 'perform',
      streamId,
      action: intent.action,
      emotion: intent.emotion,
      label: intent.label,
    };
    if (intent.effect !== undefined) performEvent.effect = intent.effect;
    if (intent.intensity !== undefined) performEvent.intensity = intent.intensity;
    this.safeEmit(emit, performEvent);
    this.safeEmit(emit, { type: 'chunk', streamId, delta: intent.line });
    this.safeEmit(emit, {
      type: 'done',
      streamId,
      sessionId: session.id,
      message: assistantMessage,
    });
    this.safeOnPetHint({
      state: 'success',
      action: intent.action,
      emotion: intent.emotion,
      ...(intent.intensity !== undefined ? { intensity: intent.intensity } : {}),
    });
  }

  private async finishCancelled(params: {
    session: ChatSession;
    sessionId: string;
    streamId: string;
    emit: (event: AgentStreamEvent) => void;
  }): Promise<void> {
    // 仅保留用户消息，不写入半截助手回复
    params.session.updatedAt = this.nowMs();
    params.session.messageCount = params.session.messages.length;
    await this.safeSaveSession(params.session);
    this.safeEmit(params.emit, {
      type: 'cancelled',
      streamId: params.streamId,
      sessionId: params.sessionId,
    });
    this.safeEmit(params.emit, {
      type: 'phase',
      streamId: params.streamId,
      state: 'idle',
      event: 'idle',
    });
  }

  private async finishChatError(params: {
    session: ChatSession;
    sessionId: string;
    streamId: string;
    emit: (event: AgentStreamEvent) => void;
    error: unknown;
    apiKey: string;
  }): Promise<void> {
    const appError = this.sanitizeAppError(toAppError(params.error), params.apiKey);
    this.recordFailure(params.sessionId);
    await this.safeTrace(params.sessionId, {
      type: 'error',
      payload: { code: appError.code, message: appError.message },
      at: this.nowMs(),
    });
    this.safeEmit(params.emit, {
      type: 'phase',
      streamId: params.streamId,
      state: 'error',
      event: 'error',
      force: true,
      vars: { reason: appError.message },
    });
    this.safeOnPetHint({ state: 'error' });
    this.safeEmit(params.emit, {
      type: 'error',
      streamId: params.streamId,
      sessionId: params.sessionId,
      error: appError,
    });
    params.session.updatedAt = this.nowMs();
    params.session.messageCount = params.session.messages.length;
    await this.safeSaveSession(params.session);
  }

  private async finishStepLimit(params: {
    session: ChatSession;
    sessionId: string;
    streamId: string;
    emit: (event: AgentStreamEvent) => void;
  }): Promise<void> {
    const message = '工具调用步骤过多，已停止';
    const appError = createAppError('INTERNAL_ERROR', message);
    this.recordFailure(params.sessionId);
    this.safeEmit(params.emit, {
      type: 'phase',
      streamId: params.streamId,
      state: 'error',
      event: 'error',
      force: true,
      vars: { reason: message },
    });
    this.safeOnPetHint({ state: 'error' });
    await this.safeTrace(params.sessionId, {
      type: 'error',
      payload: { code: appError.code, message: appError.message },
      at: this.nowMs(),
    });
    params.session.updatedAt = this.nowMs();
    params.session.messageCount = params.session.messages.length;
    await this.safeSaveSession(params.session);
    this.safeEmit(params.emit, {
      type: 'error',
      streamId: params.streamId,
      sessionId: params.sessionId,
      error: appError,
    });
  }

  private recordFailure(sessionId: string): void {
    this.failureCounts.set(sessionId, (this.failureCounts.get(sessionId) ?? 0) + 1);
  }

  private personalityName(settings: AppSettings): string {
    return typeof settings.personality?.name === 'string' ? settings.personality.name : '';
  }

  private readSettingsSafe(): AppSettings {
    try {
      const settings = this.options.getSettings();
      if (settings && typeof settings === 'object') return settings;
    } catch {
      // 回退默认设置
    }
    return createDefaultAppSettings();
  }

  private readPluginSettings(pluginId: string): Record<string, unknown> {
    try {
      const value = this.options.getPluginSettings(pluginId);
      return isRecord(value) ? value : {};
    } catch {
      return {};
    }
  }

  private isPrivacyModeActive(settings: AppSettings): boolean {
    if (settings.privacy?.privacyMode === true) return true;
    try {
      return this.options.getSettings().privacy?.privacyMode === true;
    } catch {
      return false;
    }
  }

  /** 插件调用日志开关：缺省视为开启，仅显式 false 时跳过写盘 */
  private isCallLogSavingEnabled(): boolean {
    try {
      return this.options.getSettings().privacy?.logSavingEnabled !== false;
    } catch {
      return true;
    }
  }

  private nowMs(): number {
    try {
      const value = this.nowFn();
      return typeof value === 'number' && Number.isFinite(value) ? value : Date.now();
    } catch {
      return Date.now();
    }
  }

  private sanitizeAppError(error: AppError, apiKey: string): AppError {
    return {
      code: error.code,
      message: scrubSensitiveText(error.message, apiKey),
      retriable: error.retriable,
    };
  }

  private clipText(text: string, max: number): string {
    if (text.length <= max) return text;
    if (max <= 0) return '';
    return `${text.slice(0, max - 1)}…`;
  }

  private clipWithSuffix(text: string, max: number, suffix: string): string {
    if (text.length <= max) return text;
    if (max <= suffix.length) return suffix.slice(0, Math.max(0, max));
    return `${text.slice(0, max - suffix.length)}${suffix}`;
  }

  private sanitizeForTrace(value: unknown, apiKey: string): unknown {
    const safe = truncateForTrace(
      redactSecrets(value),
      TRACE_VALUE_STRING_LIMIT,
      TRACE_VALUE_ITEM_LIMIT,
    );
    return this.scrubStringsDeep(safe, apiKey, 0);
  }

  private scrubStringsDeep(value: unknown, apiKey: string, depth: number): unknown {
    if (depth > 64) return '[max-depth]';
    if (typeof value === 'string') return scrubSensitiveText(value, apiKey);
    if (Array.isArray(value)) {
      return value.map((item) => this.scrubStringsDeep(item, apiKey, depth + 1));
    }
    if (isRecord(value)) {
      const result: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) {
        result[key] = this.scrubStringsDeep(child, apiKey, depth + 1);
      }
      return result;
    }
    return value;
  }

  /**
   * 输出前深度脱敏：仅替换字符串值（含 data / error.message / error.details 等），
   * 数值、布尔与其他结构保持不变且不修改原始 PluginResult。
   */
  private sanitizeResultForOutput(result: PluginResult, apiKey: string): PluginResult {
    const sanitized: PluginResult = {
      ok: result.ok,
      tool: scrubSensitiveText(result.tool, apiKey),
      data: this.scrubStringsDeep(result.data, apiKey, 0),
      message: scrubSensitiveText(result.message, apiKey),
    };
    if (result.cardType !== undefined) {
      sanitized.cardType = scrubSensitiveText(result.cardType, apiKey);
    }
    if (Array.isArray(result.permissions)) {
      sanitized.permissions = result.permissions.map((item) => scrubSensitiveText(item, apiKey));
    }
    if (result.error) {
      const error: PluginError = {
        code: result.error.code,
        message: scrubSensitiveText(result.error.message, apiKey),
        retriable: result.error.retriable,
      };
      if (result.error.details !== undefined) {
        const details = this.scrubStringsDeep(result.error.details, apiKey, 0);
        if (isRecord(details)) error.details = details;
      }
      sanitized.error = error;
    }
    if (result.state) {
      sanitized.state = { ...result.state };
    }
    return sanitized;
  }

  private sanitizeResultForTrace(result: PluginResult, apiKey: string): PluginResult {
    const message = this.clipText(scrubSensitiveText(result.message, apiKey), 500);
    const sanitized: PluginResult = {
      ok: result.ok,
      tool: result.tool,
      data: this.sanitizeForTrace(result.data, apiKey),
      message,
    };
    if (result.cardType !== undefined) sanitized.cardType = result.cardType;
    if (Array.isArray(result.permissions)) sanitized.permissions = [...result.permissions];
    if (result.error) {
      const error: PluginError = {
        code: result.error.code,
        message: this.clipText(scrubSensitiveText(result.error.message, apiKey), 300),
        retriable: result.error.retriable,
      };
      if (result.error.details !== undefined) {
        const details = this.sanitizeForTrace(result.error.details, apiKey);
        if (isRecord(details)) error.details = details;
      }
      sanitized.error = error;
    }
    if (result.state) {
      const hint = normalizePetStateHint(result.state, this.getActionCatalog());
      if (hint) sanitized.state = hint;
    }
    return sanitized;
  }

  private async appendCallLog(params: {
    binding: ToolBinding;
    toolName: string;
    args: unknown;
    result: PluginResult;
    sessionId?: string;
    startedAt: number;
    apiKey: string;
  }): Promise<void> {
    // 设置关闭日志保存时仅跳过 JSONL 写盘，轨迹仍由调用方记录
    if (!this.isCallLogSavingEnabled()) return;
    const { binding, toolName, args, result, sessionId, startedAt, apiKey } = params;
    const at = this.nowMs();
    const argsSummary = this.clipText(
      scrubSensitiveText(summarizeArgs(args), apiKey),
      300,
    );
    const resultSummary = this.clipText(
      scrubSensitiveText(summarizeResult(result), apiKey),
      300,
    );

    let error: (AppError & { details?: Record<string, unknown> }) | undefined;
    if (result.error) {
      const base: AppError & { details?: Record<string, unknown> } = {
        code: result.error.code,
        message: scrubSensitiveText(result.error.message, apiKey),
        retriable: result.error.retriable,
      };
      if (result.error.details !== undefined) {
        const details = this.sanitizeForTrace(result.error.details, apiKey);
        if (isRecord(details)) base.details = details;
      }
      error = base;
    }

    const log: PluginCallLog = {
      at,
      ...(sessionId !== undefined ? { sessionId } : {}),
      pluginId: binding.pluginId,
      tool: toolName,
      argsSummary,
      ok: result.ok,
      resultSummary,
      ...(error !== undefined ? { error } : {}),
      durationMs: Math.max(0, at - startedAt),
    };

    try {
      await this.options.storage.appendPluginCallLog(log);
    } catch {
      this.hostLog('warn', '写入插件调用日志失败', {
        pluginId: binding.pluginId,
        tool: toolName,
      });
    }
  }

  private createPluginLogger(pluginId: string, settings: AppSettings): PluginLogger {
    const apiKey = extractApiKey(settings);
    const overrides = this.options.logger;
    const sanitizeMessage = (message: string): string =>
      scrubSensitiveText(typeof message === 'string' ? message : String(message), apiKey);
    const sanitizeMeta = (meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined => {
      if (meta === undefined) return undefined;
      const safe = this.sanitizeForTrace(meta, apiKey);
      return isRecord(safe) ? safe : { value: safe };
    };

    const write = (
      level: 'info' | 'warn' | 'error',
      message: string,
      meta?: Record<string, unknown>,
    ): void => {
      const safeMessage = sanitizeMessage(message);
      const safeMeta = sanitizeMeta(meta);
      const override = overrides?.[level];
      if (typeof override === 'function') {
        try {
          if (safeMeta === undefined) override(safeMessage);
          else override(safeMessage, safeMeta);
        } catch {
          // 日志回调异常不影响主流程
        }
        return;
      }
      const line = `[${pluginId}] ${safeMessage}`;
      if (level === 'error') {
        if (safeMeta === undefined) console.error(line);
        else console.error(line, safeMeta);
      } else if (level === 'warn') {
        if (safeMeta === undefined) console.warn(line);
        else console.warn(line, safeMeta);
      } else if (safeMeta === undefined) {
        console.info(line);
      } else {
        console.info(line, safeMeta);
      }
    };

    return {
      info: (message, meta) => write('info', message, meta),
      warn: (message, meta) => write('warn', message, meta),
      error: (message, meta) => write('error', message, meta),
    };
  }

  private hostLog(level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>): void {
    const safeMessage = scrubSensitiveText(message);
    const safeMeta = meta === undefined ? undefined : this.sanitizeForTrace(meta, '');
    const override = this.options.logger?.[level];
    if (typeof override === 'function') {
      try {
        const recordMeta = isRecord(safeMeta) ? safeMeta : undefined;
        if (recordMeta === undefined) override(safeMessage);
        else override(safeMessage, recordMeta);
      } catch {
        // 忽略日志回调异常
      }
      return;
    }
    const line = `[agent-host] ${safeMessage}`;
    if (level === 'error') {
      if (safeMeta === undefined) console.error(line);
      else console.error(line, safeMeta);
    } else if (level === 'warn') {
      if (safeMeta === undefined) console.warn(line);
      else console.warn(line, safeMeta);
    } else if (safeMeta === undefined) {
      console.info(line);
    } else {
      console.info(line, safeMeta);
    }
  }

  private safeEmit(
    emit: ((event: AgentStreamEvent) => void) | undefined,
    event: AgentStreamEvent,
  ): void {
    if (typeof emit !== 'function') return;
    try {
      emit(event);
    } catch (error) {
      this.hostLog('warn', '事件发射回调抛出异常', {
        event: event.type,
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  private getPerformanceCommandContent(): PerformanceCommandContent | undefined {
    try {
      const content = this.options.getPerformanceContent?.();
      return content?.commands;
    } catch {
      // 配置提供方异常时回退内置默认规则
      return undefined;
    }
  }

  private getActionCatalog(): ActionCatalog {
    try {
      const catalog = this.options.getActionCatalog?.();
      if (catalog && typeof catalog.isPlayable === 'function') return catalog;
    } catch {
      // 目录提供方异常时回退内置动作集合
    }
    return createActionCatalog();
  }

  private safeOnPetHint(hint: PetStateHint): void {
    try {
      this.options.onPetHint?.(hint);
    } catch (error) {
      this.hostLog('warn', 'onPetHint 回调抛出异常', {
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  private async safeSaveSession(session: ChatSession): Promise<boolean> {
    try {
      await this.options.storage.saveSession(session);
      return true;
    } catch (error) {
      this.hostLog('warn', '保存会话失败', {
        sessionId: session.id,
        error: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  }

  private async safeTrace(sessionId: string | undefined, event: SessionEvent): Promise<void> {
    if (!sessionId || !SESSION_ID_PATTERN.test(sessionId)) return;
    try {
      await this.options.storage.appendTraceEvent(sessionId, event);
    } catch (error) {
      this.hostLog('warn', '写入会话轨迹失败', {
        sessionId,
        event: event.type,
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  private queueTrace(sessionId: string | undefined, event: SessionEvent): void {
    if (!sessionId) return;
    const promise = this.safeTrace(sessionId, event);
    this.pendingTraces.add(promise);
    void promise.finally(() => {
      this.pendingTraces.delete(promise);
    });
  }

  private async flushPendingTraces(): Promise<void> {
    if (this.pendingTraces.size === 0) return;
    await Promise.all([...this.pendingTraces]);
  }
}

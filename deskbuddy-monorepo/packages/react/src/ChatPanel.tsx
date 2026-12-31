import { useCallback, useEffect, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import type { AppError, ChatMessage, ErrorCode } from '@deskbuddy/types';
import { CloseIcon, MicIcon, MicOffIcon, PlusIcon, SendIcon, SparkleIcon, StopIcon } from './icons';

/** 快捷指令：点击后直接发送对应提示词 */
export interface ChatQuickAction {
  label: string;
  prompt: string;
}

/** ChatPanel 属性：完全受控的聊天面板，不直接调用 IPC */
export interface ChatPanelProps {
  messages: ChatMessage[];
  streamingText?: string;
  streaming: boolean;
  input: string;
  onInputChange(value: string): void;
  onSend(): void;
  onCancel(): void;
  onNewSession?: () => void;
  onToggleMic?: () => void;
  listening?: boolean;
  micAvailable?: boolean;
  error?: AppError | null;
  onRetry?: () => void;
  onDismissError?: () => void;
  sessionTitle?: string;
  toolCards?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** 快捷指令（空状态与输入区上方展示） */
  quickActions?: ChatQuickAction[];
  /** 快捷指令点击回调；未提供时回填输入框 */
  onQuickAction?: (prompt: string) => void;
}

/** 错误码到中文提示的映射（技术规范 5.8 及相关扩展错误码） */
const ERROR_HINTS: Record<ErrorCode, string> = {
  AUTH_INVALID_KEY: 'API Key 无效，请到设置中检查',
  AUTH_NETWORK: '网络连接失败，请检查网络或 Base URL',
  AUTH_RATE_LIMIT: '请求过于频繁，请稍后再试',
  AUTH_QUOTA: '模型额度不足，请检查账户余额',
  PERMISSION_DENIED: '操作被拒绝或未授权',
  PLUGIN_DISABLED: '对应插件已禁用',
  PLUGIN_PARAM_INVALID: '工具参数不合法',
  PLUGIN_FAILED: '插件执行失败',
  DOC_UNSUPPORTED: '暂不支持该文档类型',
  DOC_PARSE_FAILED: '文档解析失败',
  MEMORY_NOT_FOUND: '未找到对应记忆',
  CHAT_CANCELLED: '已取消',
  INTERNAL_ERROR: '发生内部错误',
};

/** 将统一错误码翻译成面向用户的中文提示 */
export function errorMessageForCode(code: ErrorCode): string {
  return (ERROR_HINTS as Record<string, string>)[code] ?? '发生内部错误';
}

function cx(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

function roleLabel(role: ChatMessage['role']): string {
  switch (role) {
    case 'user':
      return '我';
    case 'assistant':
      return '助手';
    case 'tool':
      return '工具';
    case 'system':
      return '系统';
    default:
      return '消息';
  }
}

function normalizeMessages(messages: ChatMessage[]): ChatMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages.filter((item): item is ChatMessage => Boolean(item && typeof item === 'object'));
}

/** 距底部多少像素内视为「停留在底部」，此时流式输出自动跟随 */
const NEAR_BOTTOM_PX = 56;
const TEXTAREA_MIN_HEIGHT = 52;
const TEXTAREA_MAX_HEIGHT = 160;
const TEXTAREA_COMPACT_HEIGHT = 36;

/**
 * 聊天面板：消息列表、流式回复、错误横幅与输入区。
 * - 自动滚动仅在用户停留底部时跟随，离开底部后显示「回到底部」；
 * - 输入框自动增高、发送后自动聚焦；
 * - 支持快捷指令与输入法（IME）组词回车保护。
 */
export function ChatPanel({
  messages,
  streamingText,
  streaming,
  input,
  onInputChange,
  onSend,
  onCancel,
  onNewSession,
  onToggleMic,
  listening = false,
  micAvailable,
  error,
  onRetry,
  onDismissError,
  sessionTitle,
  toolCards,
  placeholder = '输入消息…（Enter 发送，Shift+Enter 换行）',
  disabled = false,
  className,
  quickActions,
  onQuickAction,
}: ChatPanelProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevMessageCountRef = useRef(0);
  const [nearBottom, setNearBottom] = useState(true);
  const [focused, setFocused] = useState(false);
  const safeMessages = normalizeMessages(messages);
  const streamText = typeof streamingText === 'string' ? streamingText : '';
  const showEmpty =
    safeMessages.length === 0 && !streaming && streamText.length === 0 && !toolCards;
  const micDisabled = disabled || micAvailable === false;
  const trimmedInput = typeof input === 'string' ? input.trim() : '';
  const canSend = !disabled && trimmedInput.length > 0;
  const actions = Array.isArray(quickActions)
    ? quickActions.filter(
        (item) => item && typeof item.label === 'string' && typeof item.prompt === 'string',
      )
    : [];
  const showScrollButton = !nearBottom && (safeMessages.length > 0 || streaming || streamText.length > 0);
  // 紧凑输入条：无内容、未聚焦且未在聆听时收起，把空间留给消息列表
  const compact = !focused && input.length === 0 && !listening;

  const scrollToBottom = useCallback(() => {
    const node = listRef.current;
    nearBottomRef.current = true;
    setNearBottom(true);
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, []);

  // 新消息或流式文本更新时：仅在用户停留底部（或刚发出自己的消息）时跟随滚动
  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    const list = normalizeMessages(messages);
    const previousCount = prevMessageCountRef.current;
    prevMessageCountRef.current = list.length;
    const lastMessage = list[list.length - 1];
    const justSentOwnMessage = list.length > previousCount && lastMessage?.role === 'user';
    if (justSentOwnMessage) {
      nearBottomRef.current = true;
      setNearBottom(true);
    }
    if (nearBottomRef.current) {
      node.scrollTop = node.scrollHeight;
    }
  }, [messages, streamingText, streaming, toolCards]);

  // 输入框随内容自动增高；紧凑态固定单行高度，展开后再按内容增高
  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = 'auto';
    const minHeight = compact ? TEXTAREA_COMPACT_HEIGHT : TEXTAREA_MIN_HEIGHT;
    const maxHeight = compact ? TEXTAREA_COMPACT_HEIGHT : TEXTAREA_MAX_HEIGHT;
    const next = Math.min(maxHeight, Math.max(minHeight, node.scrollHeight));
    node.style.height = `${next}px`;
  }, [input, compact]);

  // 焦点留在输入区任意控件（输入框、快捷按钮、麦克风等）时保持展开，避免点击/键盘切换时按钮被隐藏
  const handleComposerFocus = () => {
    setFocused(true);
  };

  const handleComposerBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && composerRef.current?.contains(next)) return;
    setFocused(false);
  };

  // 发送后收起输入条：让输入区内的焦点主动离开，紧凑态随之恢复
  const blurComposerFocus = () => {
    try {
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      if (active instanceof HTMLElement && composerRef.current?.contains(active)) {
        active.blur();
      }
    } catch {
      // 忽略失焦异常
    }
  };

  const handleScroll = () => {
    const node = listRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    const next = distance <= NEAR_BOTTOM_PX;
    nearBottomRef.current = next;
    if (next !== nearBottom) setNearBottom(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法组词期间不拦截 Esc/回车（兼容部分浏览器的 keyCode 229）
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      if (input.length > 0) {
        event.preventDefault();
        onInputChange('');
        return;
      }
      if (focused) {
        event.preventDefault();
        textareaRef.current?.blur();
      }
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey) return;
    // 带修饰键的回车不触发发送（便于输入或快捷键组合）
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (!canSend || streaming) return;
    onSend();
    // 发送后收起输入条，把视线还给对话内容
    blurComposerFocus();
  };

  // 点击紧凑输入条空白处时聚焦输入框
  const handleRowMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('button, textarea')) return;
    event.preventDefault();
    textareaRef.current?.focus();
  };

  const handleQuickAction = (prompt: string) => {
    if (disabled || streaming) return;
    const text = prompt.trim();
    if (text.length === 0) return;
    if (onQuickAction) {
      onQuickAction(text);
      // 发送后收起输入条；仅在焦点仍位于输入区内时主动失焦
      blurComposerFocus();
    } else {
      onInputChange(text);
      try {
        textareaRef.current?.focus();
      } catch {
        // 忽略聚焦异常
      }
    }
  };

  const errorHint = error ? errorMessageForCode(error.code) : '';

  return (
    <section
      className={cx('db-chat', disabled && 'db-chat--disabled', className)}
      aria-label="聊天面板"
    >
      <header className="db-chat__header">
        <div className="db-chat__title-wrap">
          <SparkleIcon size={18} className="db-chat__title-icon" />
          <h2 className="db-chat__title">{sessionTitle?.trim() || '新对话'}</h2>
        </div>
        <div className="db-chat__actions">
          {onNewSession ? (
            <button
              type="button"
              className="db-btn db-btn--small db-btn--ghost"
              onClick={onNewSession}
              disabled={disabled}
              title="开始新对话"
              aria-label="开始新对话"
            >
              <PlusIcon size={15} />
              <span>新对话</span>
            </button>
          ) : null}
        </div>
      </header>

      <div className="db-chat__messages-wrap">
        <div
          className="db-chat__messages"
          ref={listRef}
          role="log"
          aria-live="polite"
          onScroll={handleScroll}
        >
          {showEmpty ? (
            <div className="db-chat__empty">
              <SparkleIcon size={30} className="db-chat__empty-icon" />
              <p className="db-chat__empty-title">今天想聊点什么？</p>
              <p className="db-chat__empty-hint">
                可以让我帮你找文件、读文档、表演个小动作，或者随便聊聊天～
              </p>
              {actions.length > 0 ? (
                <div className="db-chat__quick-actions db-chat__quick-actions--empty">
                  {actions.map((item, index) => (
                    <button
                      key={`${item.label}-${index}`}
                      type="button"
                      className="db-chat__quick-action"
                      onMouseDown={(event) => {
                  if (event.button === 0) event.preventDefault();
                }}
                      onClick={() => handleQuickAction(item.prompt)}
                      disabled={disabled || streaming}
                      title={item.prompt}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {safeMessages.map((message) => {
            const role = message.role;
            const content = typeof message.content === 'string' ? message.content : '';
            const label =
              role === 'tool' && message.toolName ? `工具 · ${message.toolName}` : roleLabel(role);
            return (
              <div
                key={message.id}
                className={cx('db-chat__msg', `db-chat__msg--${role}`)}
                data-role={role}
              >
                <div className="db-chat__msg-role">{label}</div>
                <div className="db-chat__msg-bubble">
                  <div className="db-chat__msg-content">{content}</div>
                </div>
              </div>
            );
          })}

          {streaming || streamText.length > 0 ? (
            <div
              className={cx(
                'db-chat__msg',
                'db-chat__msg--assistant',
                'db-chat__msg--streaming',
              )}
              data-role="assistant"
              data-streaming={streaming ? 'true' : 'false'}
            >
              <div className="db-chat__msg-role">助手</div>
              <div className="db-chat__msg-bubble">
                <div className="db-chat__msg-content">
                  {streamText.length > 0 ? streamText : '正在思考…'}
                  {streaming ? <span className="db-chat__cursor" aria-hidden="true" /> : null}
                </div>
              </div>
            </div>
          ) : null}

          {toolCards ? <div className="db-chat__tools">{toolCards}</div> : null}
        </div>
        {showScrollButton ? (
          <button
            type="button"
            className="db-chat__scroll-bottom"
            onClick={scrollToBottom}
            aria-label="回到底部"
            title="回到底部"
          >
            <span aria-hidden="true">↓</span>
            <span>回到底部</span>
          </button>
        ) : null}
      </div>

      {error ? (
        <div className="db-chat__error" role="alert">
          <div className="db-chat__error-head">
            <CloseIcon size={15} className="db-chat__error-icon" />
            <span className="db-chat__error-code">{error.code}</span>
            <span className="db-chat__error-hint">{errorHint}</span>
          </div>
          {error.message && error.message !== errorHint ? (
            <p className="db-chat__error-message">{error.message}</p>
          ) : null}
          <div className="db-chat__error-actions">
            <button
              type="button"
              className="db-btn db-btn--small"
              onClick={onRetry}
              disabled={!onRetry}
            >
              重试
            </button>
            <button
              type="button"
              className="db-btn db-btn--small db-btn--ghost"
              onClick={onDismissError}
              disabled={!onDismissError}
            >
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <div
        ref={composerRef}
        className={cx('db-chat__composer', compact && 'db-chat__composer--compact')}
        data-compact={compact ? 'true' : 'false'}
        onFocus={handleComposerFocus}
        onBlur={handleComposerBlur}
      >
        {listening ? (
          <div className="db-chat__listening" role="status" aria-live="polite">
            <span className="db-chat__listening-dot" aria-hidden="true" />
            <span>正在聆听…</span>
          </div>
        ) : null}
        {actions.length > 0 && !showEmpty ? (
          <div className="db-chat__quick-actions" aria-label="快捷指令">
            {actions.map((item, index) => (
              <button
                key={`${item.label}-${index}`}
                type="button"
                className="db-chat__quick-action"
                onMouseDown={(event) => {
                  if (event.button === 0) event.preventDefault();
                }}
                onClick={() => handleQuickAction(item.prompt)}
                disabled={disabled || streaming}
                title={item.prompt}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : null}
        <div className="db-chat__input-row" onMouseDown={handleRowMouseDown}>
          <textarea
            ref={textareaRef}
            className="db-textarea db-chat__textarea"
            value={input}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            rows={compact ? 1 : 2}
            disabled={disabled}
            aria-label="消息输入"
            name="chat-input"
          />
          <div className="db-chat__composer-actions">
            {onToggleMic ? (
              <button
                type="button"
                className={cx(
                  'db-btn db-btn--icon db-chat__mic',
                  listening && 'db-chat__mic--active',
                )}
                onClick={onToggleMic}
                disabled={micDisabled}
                aria-label={listening ? '停止语音输入' : '开始语音输入'}
                aria-pressed={listening}
                title={
                  micAvailable === false
                    ? '当前环境不支持语音输入'
                    : listening
                      ? '停止语音输入'
                      : '开始语音输入（也可长按 Alt 说话，松开发送）'
                }
              >
                {micAvailable === false ? <MicOffIcon size={18} /> : <MicIcon size={18} />}
              </button>
            ) : null}
            {streaming ? (
              <button
                type="button"
                className="db-btn db-btn--danger db-chat__stop"
                onClick={onCancel}
                aria-label="停止生成"
                title="停止生成"
              >
                <StopIcon size={15} />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                className="db-btn db-btn--primary db-chat__send"
                onClick={() => {
                  onSend();
                  blurComposerFocus();
                }}
                disabled={!canSend}
                aria-label="发送消息"
                title="发送消息（Enter）"
              >
                <SendIcon size={15} />
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
        <div className="db-chat__footer-hint">
          <span>Enter 发送</span>
          <span aria-hidden="true">·</span>
          <span>Shift+Enter 换行</span>
          <span aria-hidden="true">·</span>
          <span>长按 Alt 说话，松开发送</span>
          <span aria-hidden="true">·</span>
          <span>Esc 收起</span>
        </div>
      </div>
    </section>
  );
}

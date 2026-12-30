import { useEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { AppError, ChatMessage, ErrorCode } from '@deskbuddy/types';
import { CloseIcon, MicIcon, MicOffIcon, PlusIcon, SendIcon, SparkleIcon, StopIcon } from './icons';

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

/**
 * 聊天面板：消息列表、流式回复、错误横幅与输入区。
 * 自动滚动依赖 useEffect + ref，SSR 渲染时安全跳过。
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
}: ChatPanelProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const safeMessages = normalizeMessages(messages);
  const streamText = typeof streamingText === 'string' ? streamingText : '';
  const showEmpty =
    safeMessages.length === 0 && !streaming && streamText.length === 0 && !toolCards;
  const micDisabled = disabled || micAvailable === false;
  const trimmedInput = typeof input === 'string' ? input.trim() : '';
  const canSend = !disabled && trimmedInput.length > 0;

  // 新消息或流式文本更新时滚动到底部
  useEffect(() => {
    const node = listRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [messages, streamingText, streaming, toolCards]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    // 输入法组词中的回车不触发发送
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!canSend || streaming) return;
    onSend();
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

      <div className="db-chat__messages" ref={listRef} role="log" aria-live="polite">
        {showEmpty ? (
          <div className="db-chat__empty">
            <SparkleIcon size={30} className="db-chat__empty-icon" />
            <p className="db-chat__empty-title">今天想聊点什么？</p>
            <p className="db-chat__empty-hint">
              可以让我帮你找文件、读文档，或者随便聊聊天～
            </p>
          </div>
        ) : null}

        {safeMessages.map((message) => {
          const role = message.role;
          const content = typeof message.content === 'string' ? message.content : '';
          const label = role === 'tool' && message.toolName ? `工具 · ${message.toolName}` : roleLabel(role);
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

      <div className="db-chat__composer">
        {listening ? (
          <div className="db-chat__listening" role="status" aria-live="polite">
            <span className="db-chat__listening-dot" aria-hidden="true" />
            <span>正在聆听…</span>
          </div>
        ) : null}
        <div className="db-chat__input-row">
          <textarea
            className="db-textarea db-chat__textarea"
            value={input}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            rows={2}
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
                      : '开始语音输入'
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
                onClick={onSend}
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
        </div>
      </div>
    </section>
  );
}

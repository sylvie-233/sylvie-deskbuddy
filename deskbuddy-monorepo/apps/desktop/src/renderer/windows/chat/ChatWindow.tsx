import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatPanel, PlusIcon, ToastStack, TrashIcon } from '@deskbuddy/react';
import type { ChatQuickAction } from '@deskbuddy/react';
import { SpeechController } from '@deskbuddy/speech';
import type { AppSettingsWithoutSecrets } from '@deskbuddy/types';
import { GlobalConfirmDialog } from '../../components/GlobalConfirmDialog';
import { toUiError } from '../../lib/errors';
import {
  SettingsAwareAsrProvider,
  appendTranscript,
  hasAudioCaptureSupport,
  readSpeechAvailability,
  speechSettingsFrom,
} from '../../lib/speech';
import { useChatStore } from '../../stores/chatStore';
import type { ToolCardEntry } from '../../stores/chatStore';
import { ChatToolCard } from './ChatToolCard';

/** 空状态与输入区快捷指令：一键让角色表演或开启轻松对话 */
const QUICK_ACTIONS: ChatQuickAction[] = [
  { label: '跳个舞', prompt: '跳个舞' },
  { label: '转个圈', prompt: '转个圈' },
  { label: '比个心', prompt: '比个心' },
  { label: '挥挥手', prompt: '挥挥手' },
  { label: '伸个懒腰', prompt: '伸个懒腰' },
  { label: '夸夸我', prompt: '夸夸我今天很棒' },
];

/**
 * 对话窗：
 * - 顶栏：会话切换、新建/删除当前会话、语音输入状态与停止聆听按钮；
 * - ChatPanel：消息流、流式回复、工具卡片、输入与语音按钮、错误重试；
 * - 语音：语音输入回填输入框、停止生成；台词播报统一由宠物窗演出联动（避免双份朗读）；
 * - 挂载时不发起跨卸载的取消：关闭窗口不会中断主进程仍在进行的后台请求。
 */
export function ChatWindow() {
  const sessions = useChatStore((state) => state.sessions);
  const activeSessionId = useChatStore((state) => state.activeSessionId);
  const messages = useChatStore((state) => state.messages);
  const sessionsLoading = useChatStore((state) => state.sessionsLoading);
  const messagesLoading = useChatStore((state) => state.messagesLoading);
  const streaming = useChatStore((state) => state.streaming);
  const streamingText = useChatStore((state) => state.streamingText);
  const toolCards = useChatStore((state) => state.toolCards);
  const toolCardOrder = useChatStore((state) => state.toolCardOrder);
  const error = useChatStore((state) => state.error);
  const toasts = useChatStore((state) => state.toasts);

  const bootstrap = useChatStore((state) => state.bootstrap);
  const sendMessage = useChatStore((state) => state.sendMessage);
  const stopStreaming = useChatStore((state) => state.stopStreaming);
  const switchSession = useChatStore((state) => state.switchSession);
  const newSession = useChatStore((state) => state.newSession);
  const deleteActiveSession = useChatStore((state) => state.deleteActiveSession);
  const retryLast = useChatStore((state) => state.retryLast);
  const dismissError = useChatStore((state) => state.dismissError);
  const pushToast = useChatStore((state) => state.pushToast);
  const dismissToast = useChatStore((state) => state.dismissToast);

  const [input, setInput] = useState('');
  const [listening, setListening] = useState(false);
  const [partialTranscript, setPartialTranscript] = useState('');
  const [speechAvailability] = useState(() => readSpeechAvailability());
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  const [settings, setSettings] = useState<AppSettingsWithoutSecrets | null>(null);

  const speechRef = useRef<SpeechController | null>(null);
  const settingsRef = useRef<AppSettingsWithoutSecrets | null>(null);
  const apiKeyConfiguredRef = useRef(false);
  const micBusyRef = useRef(false);
  const speechErrorRef = useRef<unknown>(null);
  const listeningRef = useRef(false);
  const lastSpeechToastRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });

  const updateListening = useCallback((next: boolean) => {
    listeningRef.current = next;
    setListening(next);
  }, []);

  // 语音错误统一出口：同一错误在极短时间内去重，避免运行时事件与 Promise 拒绝重复 toast
  const notifySpeechError = useCallback(
    (label: string, speechError: { code: string; message: string }) => {
      const key = `${label}|${speechError.code}|${speechError.message}`;
      const now = Date.now();
      if (lastSpeechToastRef.current.key === key && now - lastSpeechToastRef.current.at < 1200) {
        return;
      }
      lastSpeechToastRef.current = { key, at: now };
      pushToast(`${label}（${speechError.code}）：${speechError.message}`, 'error');
    },
    [pushToast],
  );

  // 初始化会话列表：空则新建，否则选最近并加载；卸载不停止后台请求
  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // 创建语音编排器；设置通过 ref 实时读取，保证设置页改动即时生效
  useEffect(() => {
    let disposed = false;
    let controller: SpeechController | null = null;

    // 浏览器自然结束识别（如静音收尾）：取回最终转写并回填输入框
    const finalizeFromRuntime = async () => {
      if (disposed || !controller) return;
      if (micBusyRef.current) return;
      if (!controller.listening && !listeningRef.current) return;
      micBusyRef.current = true;
      try {
        const result = await controller.stopListening();
        updateListening(false);
        setPartialTranscript('');
        if (result && typeof result.text === 'string' && result.text.trim().length > 0) {
          setInput((prev) => appendTranscript(prev, result.text));
        }
      } catch (error) {
        updateListening(false);
        setPartialTranscript('');
        notifySpeechError('语音输入失败', toUiError(error));
      } finally {
        micBusyRef.current = false;
      }
    };

    const asr = new SettingsAwareAsrProvider({
      getSettings: () => settingsRef.current?.speech,
      isApiKeyConfigured: () => apiKeyConfiguredRef.current,
      callbacks: {
        onRuntimeError: (speechError) => {
          if (disposed) return;
          speechErrorRef.current = speechError;
          const active = speechRef.current;
          if (listeningRef.current || active?.listening) {
            updateListening(false);
            setPartialTranscript('');
            if (active) void active.cancelListening();
          }
          notifySpeechError('语音输入失败', speechError);
        },
        onRecognitionEnd: () => {
          if (disposed) return;
          void finalizeFromRuntime();
        },
      },
    });

    controller = new SpeechController({
      asr,
      getSettings: () => speechSettingsFrom(settingsRef.current?.speech),
      onError: (speechError) => {
        if (disposed) return;
        speechErrorRef.current = speechError;
        const active = speechRef.current;
        if (micBusyRef.current || listeningRef.current || (active?.listening ?? false)) {
          updateListening(false);
          setPartialTranscript('');
        }
        notifySpeechError('语音输入失败', speechError);
      },
      onPartialTranscript: (text) => {
        if (!disposed) setPartialTranscript(text);
      },
    });
    speechRef.current = controller;
    return () => {
      disposed = true;
      if (speechRef.current === controller) speechRef.current = null;
      listeningRef.current = false;
      micBusyRef.current = false;
      controller?.dispose();
    };
  }, [notifySpeechError, updateListening]);

  // 读取并订阅设置更新（ASR 开关/提供方与 API Key 状态即时生效）
  useEffect(() => {
    let cancelled = false;
    const applyApiKeyConfigured = (value: unknown) => {
      if (typeof value !== 'boolean') return;
      apiKeyConfiguredRef.current = value;
      setApiKeyConfigured(value);
    };
    const refreshApiKeyConfigured = () => {
      try {
        void window.deskBuddy.settings
          .get()
          .then((snapshot) => {
            if (!cancelled) applyApiKeyConfigured(snapshot?.apiKeyConfigured);
          })
          .catch(() => {
            // 忽略，保留已有状态
          });
      } catch {
        // settings API 不可用时忽略
      }
    };
    const applySettings = (next: AppSettingsWithoutSecrets, keyConfigured?: unknown) => {
      if (cancelled || !next) return;
      const previousProvider = settingsRef.current?.speech?.asrProvider ?? 'web-speech';
      settingsRef.current = next;
      setSettings(next);
      if (typeof keyConfigured === 'boolean') applyApiKeyConfigured(keyConfigured);
      const nextProvider = next.speech?.asrProvider ?? 'web-speech';
      const shouldStop =
        (next.speech?.asrEnabled === false && speechRef.current?.listening) ||
        (previousProvider !== nextProvider &&
          (speechRef.current?.listening || listeningRef.current || micBusyRef.current));
      if (shouldStop && speechRef.current) {
        void speechRef.current.cancelListening();
        updateListening(false);
        setPartialTranscript('');
      }
    };

    let unsubscribe: (() => void) | undefined;
    try {
      const maybe = window.deskBuddy?.pet?.onSettingsUpdated?.((next) => {
        applySettings(next);
        refreshApiKeyConfigured();
      });
      if (typeof maybe === 'function') unsubscribe = maybe;
    } catch {
      // 订阅不可用时忽略，仍保留首次读取的设置
    }

    try {
      void window.deskBuddy.settings
        .get()
        .then((snapshot) => {
          if (!cancelled && snapshot?.settings) {
            applySettings(snapshot.settings, snapshot.apiKeyConfigured);
          }
        })
        .catch(() => {
          // 读取设置失败时沿用默认行为
        });
    } catch {
      // settings API 不可用时忽略
    }

    return () => {
      cancelled = true;
      try {
        unsubscribe?.();
      } catch {
        // 忽略取消订阅异常
      }
    };
  }, [updateListening]);

  const stopListening = () => {
    const controller = speechRef.current;
    if (controller?.listening) void controller.cancelListening();
    updateListening(false);
    setPartialTranscript('');
  };

  const handleStopVoice = () => {
    const controller = speechRef.current;
    if (!controller) {
      updateListening(false);
      setPartialTranscript('');
      return;
    }
    if (controller.listening || listening) {
      void controller.cancelListening();
      updateListening(false);
      setPartialTranscript('');
    }
  };

  const currentAsrProvider = settings?.speech?.asrProvider ?? 'web-speech';
  const micUnavailableReason =
    currentAsrProvider === 'deepseek' && !apiKeyConfigured
      ? '尚未配置 API Key，DeepSeek 语音识别不可用，请先在模型设置中填写'
      : '当前环境不支持语音输入';
  const micAvailable =
    currentAsrProvider === 'deepseek'
      ? speechAvailability.ui.deepseek?.asr === true &&
        apiKeyConfigured &&
        hasAudioCaptureSupport()
      : currentAsrProvider === 'mock'
        ? true
        : speechAvailability.ui.asr;

  const handleToggleMic = async () => {
    const controller = speechRef.current;
    if (!controller) {
      pushToast('当前环境不支持语音输入', 'error');
      return;
    }
    if (micBusyRef.current) return;
    micBusyRef.current = true;
    try {
      if (listening || controller.listening) {
        // 结束识别并取回最终转写，回填到输入框
        const provider = settingsRef.current?.speech?.asrProvider ?? 'web-speech';
        setPartialTranscript(provider === 'deepseek' ? '正在转写语音…' : '');
        const result = await controller.stopListening();
        updateListening(false);
        setPartialTranscript('');
        if (result && typeof result.text === 'string' && result.text.trim().length > 0) {
          setInput((prev) => appendTranscript(prev, result.text));
        }
        return;
      }
      if (!micAvailable) {
        pushToast(micUnavailableReason, 'error');
        return;
      }
      speechErrorRef.current = null;
      setPartialTranscript('');
      const started = await controller.startListening();
      if (started && speechErrorRef.current === null) {
        updateListening(true);
      } else {
        updateListening(false);
        setPartialTranscript('');
        if (speechErrorRef.current === null) {
          if (settingsRef.current?.speech.asrEnabled === false) {
            pushToast('语音输入已在设置中关闭，可在设置页开启', 'info');
          } else {
            pushToast(micUnavailableReason, 'error');
          }
        }
      }
    } catch (error) {
      updateListening(false);
      setPartialTranscript('');
      const detail = error instanceof Error && error.message ? error.message : '请稍后重试';
      pushToast(`语音输入失败：${detail}`, 'error');
    } finally {
      micBusyRef.current = false;
    }
  };

  const disabled = sessionsLoading || messagesLoading;

  const sendText = (text: string) => {
    if (disabled || streaming) return;
    if (text.length === 0) return;
    if (speechRef.current?.listening) {
      void speechRef.current.cancelListening();
      updateListening(false);
    }
    setInput('');
    setPartialTranscript('');
    void sendMessage(text);
  };

  const handleSend = () => {
    sendText(input.trim());
  };

  const handleQuickAction = (prompt: string) => {
    sendText(prompt.trim());
  };

  const handleStopGenerating = () => {
    stopStreaming();
  };

  const handleRetry = () => {
    if (disabled || streaming) return;
    stopListening();
    void retryLast().then((sent) => {
      if (!sent) void bootstrap();
    });
  };

  const handleSwitchSession = (sessionId: string) => {
    if (!sessionId || sessionId === activeSessionId) return;
    stopListening();
    void switchSession(sessionId);
  };

  const handleNewSession = () => {
    if (sessionsLoading) return;
    stopListening();
    setInput('');
    void newSession();
  };

  const handleDeleteSession = () => {
    if (!activeSessionId || disabled) return;
    stopListening();
    setInput('');
    void deleteActiveSession();
  };

  const activeSession = sessions.find((session) => session.id === activeSessionId) ?? null;
  const activeCards = toolCardOrder
    .map((callId) => toolCards[callId])
    .filter(
      (card): card is ToolCardEntry =>
        card !== undefined &&
        (card.sessionId === null || card.sessionId === activeSessionId),
    );

  const toolCardsNode =
    activeCards.length > 0 ? (
      <div className="chat-tool-cards">
        {activeCards.map((card) => (
          <ChatToolCard key={card.callId} card={card} sessionId={activeSessionId} />
        ))}
      </div>
    ) : undefined;

  const loading = messagesLoading || (sessionsLoading && activeSessionId === null);
  const hasActiveOption =
    activeSessionId !== null && sessions.some((session) => session.id === activeSessionId);
  const voiceLabel = listening
    ? currentAsrProvider === 'deepseek'
      ? '正在录音'
      : '正在聆听'
    : streaming
      ? '正在思考'
      : '语音待机';
  const voiceTone = listening ? 'listening' : streaming ? 'thinking' : 'idle';
  const partialText = partialTranscript.trim();
  const showPartial = listening || partialText.length > 0;
  const partialPlaceholder =
    currentAsrProvider === 'deepseek' ? '录音中，再次点击麦克风结束并转写…' : '请开始说话…';

  return (
    <div className="chat-root">
      <header className="chat-topbar">
        <div className="chat-topbar__left">
          <select
            className="db-select chat-topbar__select"
            aria-label="选择会话"
            title="选择会话"
            value={activeSessionId ?? ''}
            onChange={(event) => handleSwitchSession(event.currentTarget.value)}
            disabled={sessionsLoading || sessions.length === 0}
          >
            {sessions.length === 0 ? <option value="">暂无会话</option> : null}
            {activeSessionId !== null && !hasActiveOption ? (
              <option value={activeSessionId}>当前会话</option>
            ) : null}
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {session.title?.trim() || '新对话'}
              </option>
            ))}
          </select>
        </div>
        <div className="chat-topbar__actions">
          <button
            type="button"
            className="db-btn db-btn--small"
            onClick={handleNewSession}
            disabled={sessionsLoading}
            aria-label="新建会话"
            title="新建会话"
          >
            <PlusIcon size={15} />
            <span>新建</span>
          </button>
          <button
            type="button"
            className="db-btn db-btn--small db-btn--ghost"
            onClick={handleDeleteSession}
            disabled={disabled || !activeSessionId}
            aria-label="删除当前会话"
            title="删除当前会话"
          >
            <TrashIcon size={15} />
            <span>删除当前</span>
          </button>
        </div>
        <div className="chat-topbar__voice">
          <span
            className={`chat-voice-status chat-voice-status--${voiceTone}`}
            role="status"
            aria-live="polite"
          >
            <span className="chat-voice-status__dot" aria-hidden="true" />
            {voiceLabel}
          </span>
          {listening ? (
            <button
              type="button"
              className="db-btn db-btn--small db-btn--ghost"
              onClick={handleStopVoice}
              aria-label="停止聆听"
              title="停止聆听"
            >
              停止聆听
            </button>
          ) : null}
        </div>
      </header>

      {!micAvailable ? (
        <p className="chat-voice-notice chat-voice-notice--warn" role="status">
          {micUnavailableReason}
        </p>
      ) : settings && settings.speech?.asrEnabled === false ? (
        <p className="chat-voice-notice" role="status">
          语音输入已在设置中关闭，可在设置页开启
        </p>
      ) : null}

      {showPartial ? (
        <div className="chat-partial" role="status" aria-live="polite">
          <span className="chat-partial__dot" aria-hidden="true" />
          <span className="chat-partial__label">识别中</span>
          <span className="chat-partial__text">{partialText || partialPlaceholder}</span>
        </div>
      ) : null}

      <main className="chat-main">
        <ChatPanel
          messages={messages}
          streamingText={streamingText}
          streaming={streaming}
          input={input}
          onInputChange={setInput}
          onSend={handleSend}
          onCancel={handleStopGenerating}
          onToggleMic={() => {
            void handleToggleMic();
          }}
          listening={listening}
          micAvailable={micAvailable}
          error={error}
          onRetry={error ? handleRetry : undefined}
          onDismissError={dismissError}
          sessionTitle={activeSession?.title || '新对话'}
          toolCards={toolCardsNode}
          placeholder="和 Sylvie 说点什么…（Enter 发送，Shift+Enter 换行）"
          disabled={disabled}
          quickActions={QUICK_ACTIONS}
          onQuickAction={handleQuickAction}
        />
        {loading ? (
          <div className="chat-loading" role="status" aria-live="polite">
            <span className="chat-loading__spinner" aria-hidden="true" />
            <span>正在加载会话…</span>
          </div>
        ) : null}
      </main>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
      <GlobalConfirmDialog />
    </div>
  );
}

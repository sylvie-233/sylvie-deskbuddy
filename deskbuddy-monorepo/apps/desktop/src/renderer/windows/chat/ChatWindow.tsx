import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatPanel, PlusIcon, ToastStack, TrashIcon } from '@deskbuddy/react';
import type { ChatQuickAction } from '@deskbuddy/react';
import { SpeechController } from '@deskbuddy/speech';
import type { AppSettingsWithoutSecrets, PerformanceConfigPayload } from '@deskbuddy/types';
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

/** 空状态与输入区快捷指令内置回退：一键让角色表演或开启轻松对话（可由演出内容配置覆盖） */
const QUICK_ACTIONS: ChatQuickAction[] = [
  { label: '跳个舞', prompt: '跳个舞' },
  { label: '唱首歌', prompt: '唱首歌' },
  { label: '转个圈', prompt: '转个圈' },
  { label: '比个心', prompt: '比个心' },
  { label: '挥挥手', prompt: '挥挥手' },
  { label: '拍拍手', prompt: '拍拍手' },
  { label: '害羞一下', prompt: '害羞一下' },
  { label: '摆个pose', prompt: '摆个pose' },
  { label: '伸个懒腰', prompt: '伸个懒腰' },
  { label: '夸夸我', prompt: '夸夸我今天很棒' },
];

/** 语音输入触发方式：idle 未录音 / hold 按住 Alt / hotkey 全局快捷键或工具栏 / button 点击麦克风 */
type VoiceMode = 'idle' | 'hold' | 'hotkey' | 'button';

/** 按住 Alt 的待机状态：长按超过该时长才真正开始录音，避免短按 Alt 误触发 */
type HoldState = 'idle' | 'arming' | 'starting' | 'recording';

const PTT_HOLD_MS = 240;

/**
 * 对话窗：
 * - 顶栏：会话切换、新建/删除当前会话、语音输入状态与停止聆听按钮；
 * - ChatPanel：消息流、流式回复、工具卡片、输入与语音按钮、错误重试；
 * - 语音：点击麦克风切换录音并回填输入框；长按 Alt（或全局快捷键 / 宠物窗麦克风）说话，
 *   松开/结束转写后直接发送（流式回复中则填入输入框）；台词播报统一由宠物窗演出联动；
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
  const [voiceMode, setVoiceMode] = useState<VoiceMode>('idle');
  const [speechAvailability] = useState(() => readSpeechAvailability());
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  const [settings, setSettings] = useState<AppSettingsWithoutSecrets | null>(null);
  const [quickActions, setQuickActions] = useState<ChatQuickAction[]>(QUICK_ACTIONS);

  const speechRef = useRef<SpeechController | null>(null);
  const settingsRef = useRef<AppSettingsWithoutSecrets | null>(null);
  const apiKeyConfiguredRef = useRef(false);
  const micBusyRef = useRef(false);
  const speechErrorRef = useRef<unknown>(null);
  const listeningRef = useRef(false);
  const lastSpeechToastRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });

  // 语音输入会话状态（ref 供事件回调同步读取）
  const voiceModeRef = useRef<VoiceMode>('idle');
  const voiceAutoSendRef = useRef(false);
  const holdStateRef = useRef<HoldState>('idle');
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdReleasedRef = useRef(false);
  const composingRef = useRef(false);

  // 跨渲染调用的回调引用（由组件函数体每次渲染时更新）
  const deliverRef = useRef<(text: string, autoSend: boolean) => void>(() => undefined);
  const startVoiceRef = useRef<(autoSend: boolean, mode: VoiceMode) => Promise<boolean>>(
    async () => false,
  );
  const stopVoiceRef = useRef<() => Promise<void>>(async () => undefined);
  const cancelVoiceRef = useRef<() => void>(() => undefined);

  const updateListening = useCallback((next: boolean) => {
    listeningRef.current = next;
    setListening(next);
  }, []);

  const applyVoiceMode = useCallback((mode: VoiceMode) => {
    voiceModeRef.current = mode;
    setVoiceMode(mode);
  }, []);

  const resetVoiceSession = useCallback(() => {
    voiceAutoSendRef.current = false;
    applyVoiceMode('idle');
  }, [applyVoiceMode]);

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

  // 快捷指令：读取演出内容配置（缺省使用内置回退），并订阅配置重载
  useEffect(() => {
    let disposed = false;
    const applyQuickActions = (payload: PerformanceConfigPayload | null | undefined) => {
      const list = payload?.content?.quickActions;
      if (!Array.isArray(list)) return;
      const mapped = list
        .filter((item) => item && typeof item.label === 'string' && typeof item.prompt === 'string')
        .map((item) => ({ label: item.label, prompt: item.prompt }));
      if (mapped.length > 0) setQuickActions(mapped);
    };
    try {
      void window.deskBuddy.agent
        .getPerformanceConfig()
        .then((payload) => {
          if (!disposed) applyQuickActions(payload);
        })
        .catch(() => undefined);
    } catch {
      // 忽略配置读取异常
    }
    let unsubscribeConfig: (() => void) | null = null;
    try {
      unsubscribeConfig = window.deskBuddy.agent.onPerformanceConfig((payload) => {
        if (!disposed) applyQuickActions(payload);
      });
    } catch {
      // 忽略订阅异常
    }
    return () => {
      disposed = true;
      if (typeof unsubscribeConfig === 'function') unsubscribeConfig();
    };
  }, []);

  // 创建语音编排器；设置通过 ref 实时读取，保证设置页改动即时生效
  useEffect(() => {
    let disposed = false;
    let controller: SpeechController | null = null;

    // 浏览器自然结束识别（如静音收尾）：取回最终转写并交付（按住/快捷键模式自动发送）
    const finalizeFromRuntime = async () => {
      if (disposed || !controller) return;
      if (micBusyRef.current) return;
      if (!controller.listening && !listeningRef.current) return;
      await stopVoiceRef.current();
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
          voiceAutoSendRef.current = false;
          if (!disposed) setVoiceMode('idle');
          voiceModeRef.current = 'idle';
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
        voiceAutoSendRef.current = false;
        if (!disposed) setVoiceMode('idle');
        voiceModeRef.current = 'idle';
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
      voiceModeRef.current = 'idle';
      voiceAutoSendRef.current = false;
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
        voiceAutoSendRef.current = false;
        voiceModeRef.current = 'idle';
        if (!cancelled) setVoiceMode('idle');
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

  // 开始一次语音会话；autoSend=true 时转写完成后直接发送（按住 Alt / 全局快捷键）
  const startVoiceSession = async (autoSend: boolean, mode: VoiceMode): Promise<boolean> => {
    const controller = speechRef.current;
    if (!controller) {
      pushToast('当前环境不支持语音输入', 'error');
      return false;
    }
    if (micBusyRef.current) return false;
    if (listeningRef.current || controller.listening) return true;
    micBusyRef.current = true;
    try {
      if (!micAvailable) {
        pushToast(micUnavailableReason, 'error');
        return false;
      }
      speechErrorRef.current = null;
      setPartialTranscript('');
      voiceAutoSendRef.current = autoSend;
      const started = await controller.startListening();
      if (started && speechErrorRef.current === null) {
        updateListening(true);
        applyVoiceMode(mode);
        return true;
      }
      updateListening(false);
      setPartialTranscript('');
      resetVoiceSession();
      if (speechErrorRef.current === null) {
        if (settingsRef.current?.speech.asrEnabled === false) {
          pushToast('语音输入已在设置中关闭，可在设置页开启', 'info');
        } else {
          pushToast(micUnavailableReason, 'error');
        }
      }
      return false;
    } catch (error) {
      updateListening(false);
      setPartialTranscript('');
      resetVoiceSession();
      const detail = error instanceof Error && error.message ? error.message : '请稍后重试';
      pushToast(`语音输入失败：${detail}`, 'error');
      return false;
    } finally {
      micBusyRef.current = false;
    }
  };

  // 结束录音并交付结果：按住/快捷键触发的会话自动发送，点击麦克风的会话回填输入框
  const stopVoiceAndDeliver = async (): Promise<void> => {
    const controller = speechRef.current;
    if (!controller) {
      updateListening(false);
      setPartialTranscript('');
      resetVoiceSession();
      return;
    }
    if (micBusyRef.current) return;
    if (!controller.listening && !listeningRef.current) {
      resetVoiceSession();
      return;
    }
    micBusyRef.current = true;
    const autoSend = voiceAutoSendRef.current;
    try {
      const provider = settingsRef.current?.speech?.asrProvider ?? 'web-speech';
      if (provider === 'deepseek') setPartialTranscript('正在转写语音…');
      const result = await controller.stopListening();
      updateListening(false);
      setPartialTranscript('');
      if (result && typeof result.text === 'string' && result.text.trim().length > 0) {
        deliverRef.current(result.text, autoSend);
      }
    } catch (error) {
      updateListening(false);
      setPartialTranscript('');
      notifySpeechError('语音输入失败', toUiError(error));
    } finally {
      micBusyRef.current = false;
      resetVoiceSession();
    }
  };

  // 取消当前语音会话（不发送、不回填）
  const cancelVoiceSession = (): void => {
    holdReleasedRef.current = false;
    holdStateRef.current = 'idle';
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    const busy = micBusyRef.current;
    resetVoiceSession();
    if (busy) return;
    const controller = speechRef.current;
    if (controller?.listening || listeningRef.current) {
      if (controller) void controller.cancelListening();
      updateListening(false);
      setPartialTranscript('');
    }
  };

  startVoiceRef.current = startVoiceSession;
  stopVoiceRef.current = stopVoiceAndDeliver;
  cancelVoiceRef.current = cancelVoiceSession;

  // 长按 Alt 说话：长按 240ms 后开始录音，松开结束并自动发送；
  // 期间按其他键（如 Alt+Tab/F4）、窗口失焦或可见性丢失时取消，避免吞掉组合键或卡住。
  useEffect(() => {
    const isAltEvent = (event: KeyboardEvent): boolean =>
      event.key === 'Alt' || event.code === 'AltLeft' || event.code === 'AltRight';
    const clearHoldTimer = () => {
      if (holdTimerRef.current !== null) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isAltEvent(event)) {
        if (event.repeat) return;
        // AltGr（Ctrl+Alt）或组合修饰键不触发语音
        if (event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.isComposing || event.keyCode === 229 || composingRef.current) return;
        if (holdStateRef.current !== 'idle') return;
        event.preventDefault();
        holdStateRef.current = 'arming';
        holdReleasedRef.current = false;
        clearHoldTimer();
        holdTimerRef.current = setTimeout(() => {
          holdTimerRef.current = null;
          if (holdStateRef.current !== 'arming') return;
          holdStateRef.current = 'starting';
          void startVoiceRef.current(true, 'hold').then((started) => {
            if (holdStateRef.current !== 'starting') {
              // 启动期间被取消（失焦/组合键/卸载）
              cancelVoiceRef.current();
              return;
            }
            if (!started) {
              holdStateRef.current = 'idle';
              return;
            }
            holdStateRef.current = 'recording';
            if (holdReleasedRef.current) {
              holdReleasedRef.current = false;
              holdStateRef.current = 'idle';
              void stopVoiceRef.current();
            }
          });
        }, PTT_HOLD_MS);
        return;
      }

      if (event.key === 'Escape') {
        if (
          listeningRef.current ||
          holdStateRef.current !== 'idle' ||
          voiceModeRef.current === 'hotkey'
        ) {
          event.preventDefault();
          cancelVoiceRef.current();
        }
        return;
      }

      // 按住 Alt 期间按下其他键：视为组合键，取消待机/录音但不拦截按键本身
      if (holdStateRef.current !== 'idle') {
        clearHoldTimer();
        holdReleasedRef.current = false;
        holdStateRef.current = 'idle';
        cancelVoiceRef.current();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (!isAltEvent(event)) return;
      if (holdStateRef.current === 'arming') {
        clearHoldTimer();
        holdStateRef.current = 'idle';
        holdReleasedRef.current = false;
        return;
      }
      if (holdStateRef.current === 'starting') {
        holdReleasedRef.current = true;
        return;
      }
      if (holdStateRef.current === 'recording') {
        clearHoldTimer();
        holdStateRef.current = 'idle';
        void stopVoiceRef.current();
      }
    };

    const handleBlur = () => {
      if (holdStateRef.current === 'idle') return;
      clearHoldTimer();
      holdStateRef.current = 'idle';
      holdReleasedRef.current = false;
      cancelVoiceRef.current();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') handleBlur();
    };

    const handleCompositionStart = () => {
      composingRef.current = true;
    };
    const handleCompositionEnd = () => {
      composingRef.current = false;
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('compositionstart', handleCompositionStart, true);
    window.addEventListener('compositionend', handleCompositionEnd, true);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('compositionstart', handleCompositionStart, true);
      window.removeEventListener('compositionend', handleCompositionEnd, true);
      document.removeEventListener('visibilitychange', handleVisibility);
      clearHoldTimer();
      holdStateRef.current = 'idle';
      holdReleasedRef.current = false;
    };
  }, []);

  // 全局语音快捷键 / 宠物窗麦克风按钮触发：切换录音（按一次开始，再按一次结束并发送）
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      const maybe = window.deskBuddy?.pet?.onVoiceHotkey?.(() => {
        const controller = speechRef.current;
        if (!controller || micBusyRef.current) return;
        if (controller.listening || listeningRef.current) {
          void stopVoiceRef.current();
          return;
        }
        void startVoiceRef.current(true, 'hotkey');
      });
      if (typeof maybe === 'function') unsubscribe = maybe;
    } catch {
      // 订阅不可用时忽略
    }
    return () => {
      try {
        unsubscribe?.();
      } catch {
        // 忽略取消订阅异常
      }
    };
  }, []);

  // 定时任务「自动对话」触发：主进程拉起对话窗后发送 prompt，自动发出一条消息
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      const maybe = window.deskBuddy?.agent?.onRunPrompt?.((payload) => {
        const text = typeof payload?.prompt === 'string' ? payload.prompt.trim() : '';
        if (text.length === 0) return;
        const state = useChatStore.getState();
        if (state.streaming || state.sessionsLoading || state.messagesLoading) {
          state.pushToast(
            `定时任务「${payload.title || '未命名'}」已触发，但当前正在生成回复，请稍后重试`,
            'info',
          );
          return;
        }
        void state.sendMessage(text);
      });
      if (typeof maybe === 'function') unsubscribe = maybe;
    } catch {
      // 订阅不可用时忽略
    }
    return () => {
      try {
        unsubscribe?.();
      } catch {
        // 忽略取消订阅异常
      }
    };
  }, []);

  const stopListening = () => {
    const controller = speechRef.current;
    if (controller?.listening) void controller.cancelListening();
    holdReleasedRef.current = false;
    holdStateRef.current = 'idle';
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    resetVoiceSession();
    updateListening(false);
    setPartialTranscript('');
  };

  const handleStopVoice = () => {
    cancelVoiceSession();
  };

  const handleToggleMic = async () => {
    const controller = speechRef.current;
    if (!controller) {
      pushToast('当前环境不支持语音输入', 'error');
      return;
    }
    if (micBusyRef.current) return;
    if (listening || controller.listening) {
      await stopVoiceAndDeliver();
      return;
    }
    await startVoiceSession(false, 'button');
  };

  const disabled = sessionsLoading || messagesLoading;

  const sendText = (text: string) => {
    if (disabled || streaming) return;
    if (text.length === 0) return;
    if (speechRef.current?.listening) {
      void speechRef.current.cancelListening();
      updateListening(false);
    }
    holdStateRef.current = 'idle';
    voiceAutoSendRef.current = false;
    applyVoiceMode('idle');
    setInput('');
    setPartialTranscript('');
    void sendMessage(text);
  };

  // 交付语音转写结果：自动发送模式下直接发出；无法发送时回填输入框并提示
  deliverRef.current = (text: string, autoSend: boolean) => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    if (autoSend && !disabled && !streaming) {
      sendText(trimmed);
      return;
    }
    setInput((prev) => appendTranscript(prev, trimmed));
    if (autoSend) {
      pushToast(
        streaming ? '正在生成回复，语音已填入输入框' : '语音已填入输入框，可编辑后发送',
        'info',
      );
    }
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
  const partialText = partialTranscript.trim();
  const transcribing = partialText.includes('正在转写');
  const voiceLabel = transcribing
    ? '正在转写'
    : listening
      ? voiceMode === 'hold'
        ? '按住说话中'
        : voiceMode === 'hotkey'
          ? '正在录音'
          : currentAsrProvider === 'deepseek'
            ? '正在录音'
            : '正在聆听'
      : streaming
        ? '正在思考'
        : '语音待机';
  const voiceTone = listening || transcribing ? 'listening' : streaming ? 'thinking' : 'idle';
  const showPartial = listening || transcribing || partialText.length > 0;
  const partialPlaceholder = transcribing
    ? '正在转写语音…'
    : currentAsrProvider === 'deepseek'
      ? voiceMode === 'hold'
        ? '录音中，松开 Alt 结束并转写…'
        : '录音中，再次触发语音结束并转写…'
      : voiceMode === 'hold'
        ? '正在聆听，松开 Alt 发送…'
        : '请开始说话…';
  const partialLabel = transcribing
    ? '转写中'
    : voiceMode === 'hotkey'
      ? '录音中（再按快捷键结束）'
      : voiceMode === 'hold'
        ? '识别中（松开 Alt 发送）'
        : '识别中';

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
          <span className="chat-partial__label">{partialLabel}</span>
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
          placeholder="和 Sylvie 说点什么…（按住 Alt 说话）"
          disabled={disabled}
          quickActions={quickActions}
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

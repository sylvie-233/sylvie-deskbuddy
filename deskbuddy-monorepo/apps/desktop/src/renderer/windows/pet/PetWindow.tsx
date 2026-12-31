import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PET_DISPLAY,
  bubbleDurationForText,
  createInitialBond,
  pickAmbientPerformance,
  pickClickResponse,
  stripTextForSpeech,
  timeOfDayFor,
} from '@deskbuddy/core';
import { BubbleLayer, PetToolbar } from '@deskbuddy/react';
import {
  DEFAULT_PET_HEIGHT,
  DEFAULT_PET_WIDTH,
  PerformanceRuntime,
  createPetGame,
  petBus,
} from '@deskbuddy/phaser';
import type { PetGameHandle, PerformanceRuntimeOptions } from '@deskbuddy/phaser';
import { SpeechController } from '@deskbuddy/speech';
import type { SpeechSpeakOptions } from '@deskbuddy/speech';
import type {
  AgentStreamEvent,
  AppSettingsWithoutSecrets,
  AtlasAssetsPayload,
  BondState,
  CharacterModelPayload,
  BubbleKind,
  BubbleMessage,
  PerformanceConfigPayload,
  PerformanceContentConfig,
  PetPerformPayload,
  PetPerformancePayload,
  PhaseSignal,
  ScheduleFiredPayload,
  SettingsSnapshot,
} from '@deskbuddy/types';
import { GlobalConfirmDialog } from '../../components/GlobalConfirmDialog';
import {
  REVEAL_TICK_MS,
  capBubbleRevealTarget,
  createBubbleRevealPacer,
  recordBubbleRevealBoundary,
  resolveBubbleRevealTarget,
} from '../../lib/bubbleReveal';
import type { BubbleRevealPacer } from '../../lib/bubbleReveal';
import { messageFromError } from '../../lib/errors';
import {
  applyPerformancePayload,
  atlasPayloadSignature,
  bondStateKey,
  buildPoolFromPayload,
  isValidAtlasPayload,
  scriptHoldMs,
} from '../../lib/performance';
import {
  characterModelAvailableActions,
  characterModelSignature,
  isValidCharacterModelPayload,
  logCharacterModelActionWarnings,
  logCharacterModelDiagnostics,
} from '../../lib/characterModel';
import { SettingsAwareTtsProvider, readSpeechAvailability, speechSettingsFrom } from '../../lib/speech';
import { useBubbleStore } from '../../stores/bubbleStore';
import type { BubbleInput } from '../../stores/bubbleStore';
import { selectActiveConfirm, useConfirmStore } from '../../stores/confirmStore';

const CLICK_BUBBLE_THROTTLE_MS = 900;
const FALLBACK_BUBBLE_MS = 4000;
/** 气泡展示时长上限（长回复保留阅读时间） */
const MAX_LINE_BUBBLE_MS = 16000;
/** 聊天回复后抑制成功阶段通用台词的时间窗口，避免与回复气泡/语音重复 */
const REPLY_LINE_SUPPRESS_MS = 2600;
/** 待机主动演出：首次延迟与后续间隔（毫秒） */
const AMBIENT_FIRST_MIN_MS = 22000;
const AMBIENT_FIRST_MAX_MS = 40000;
const AMBIENT_MIN_MS = 45000;
const AMBIENT_MAX_MS = 90000;
/** 长时间无操作后放慢主动演出，避免打扰 */
const AMBIENT_LONG_IDLE_MS = 180000;
const AMBIENT_LONG_IDLE_MIN_MS = 110000;
const AMBIENT_LONG_IDLE_MAX_MS = 160000;
/** 用户刚交互/刚收到回复后，至少安静这么久才主动搭话 */
const AMBIENT_IDLE_GAP_MS = 18000;
/** 因忙碌/聊天窗打开/刚交互而跳过时的重试间隔 */
const AMBIENT_RETRY_MIN_MS = 15000;
const AMBIENT_RETRY_MAX_MS = 25000;
const AMBIENT_RECENT_LIMIT = 8;
const CLICK_RECENT_LIMIT = 6;
/** 开启语音朗读聊天回复时，宠物气泡在回复生成期间的占位文案 */
const THINKING_BUBBLE_TEXT = '正在思考…';

interface BubbleRevealSession extends BubbleRevealPacer {
  bubbleId: string;
  revealed: number;
  startedAt: number | null;
  timer: ReturnType<typeof setInterval> | null;
  finalized: boolean;
}

/** perform 事件与紧随其后的 phase 携带同一动作时，避免重复播放的时间窗口 */
const PERFORM_DEDUPE_MS = 900;

async function readPerformanceConfigSafe(): Promise<PerformanceConfigPayload | null> {
  try {
    const payload = await window.deskBuddy?.agent?.getPerformanceConfig?.();
    return payload ?? null;
  } catch {
    return null;
  }
}

async function readSettingsSnapshotSafe(): Promise<SettingsSnapshot | null> {
  try {
    const snapshot = await window.deskBuddy?.settings?.get?.();
    return snapshot ?? null;
  } catch {
    return null;
  }
}

async function readBondSafe(): Promise<BondState | null> {
  try {
    const bond = await window.deskBuddy?.memory?.getBond?.();
    return bond ?? null;
  } catch {
    return null;
  }
}

/** 读取编辑器导出的图集资源；preload 尚未提供该方法或调用失败时回退 null */
async function readAtlasAssetsSafe(): Promise<AtlasAssetsPayload | null> {
  try {
    const agent = window.deskBuddy?.agent;
    if (!agent || typeof agent.getAtlasAssets !== 'function') return null;
    const payload = await agent.getAtlasAssets();
    return payload ?? null;
  } catch {
    return null;
  }
}

interface CharacterModelReadResult {
  /** false 表示 preload 未提供接口或调用失败；与「确实没有配置模型」（ok=true, payload=null）区分 */
  ok: boolean;
  payload: CharacterModelPayload | null;
}

/** 读取角色模型包；调用失败时 ok=false，避免刷新时把临时错误误当成模型被移除 */
async function readCharacterModelSafe(): Promise<CharacterModelReadResult> {
  try {
    const agent = window.deskBuddy?.agent;
    if (!agent || typeof agent.getCharacterModel !== 'function') return { ok: false, payload: null };
    const payload = await agent.getCharacterModel();
    return { ok: true, payload: payload ?? null };
  } catch {
    return { ok: false, payload: null };
  }
}

/** 图集校验告警写入控制台，非阻塞且避免启动时打扰用户 */
function logAtlasDiagnostics(payload: AtlasAssetsPayload | null): void {
  if (!payload || typeof payload !== 'object') return;
  const warnings = Array.isArray(payload.warnings) ? payload.warnings : [];
  for (const warning of warnings) {
    console.warn('[PetWindow] 图集校验警告：', warning);
  }
  const errors = Array.isArray(payload.errors) ? payload.errors : [];
  for (const error of errors) {
    console.warn('[PetWindow] 图集校验错误：', error);
  }
}

function rectContains(
  rect: DOMRect | null | undefined,
  x: number,
  y: number,
  padding: number,
): boolean {
  if (!rect) return false;
  const left = typeof rect.left === 'number' ? rect.left : 0;
  const top = typeof rect.top === 'number' ? rect.top : 0;
  const width = typeof rect.width === 'number' ? rect.width : 0;
  const height = typeof rect.height === 'number' ? rect.height : 0;
  const right = typeof rect.right === 'number' ? rect.right : left + width;
  const bottom = typeof rect.bottom === 'number' ? rect.bottom : top + height;
  if (!(right > left && bottom > top)) return false;
  return x >= left - padding && x <= right + padding && y >= top - padding && y <= bottom + padding;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, num));
}

const TOOLBAR_COLLAPSED_STORAGE_KEY = 'deskbuddy.petToolbarCollapsed';

/** 读取工具栏折叠偏好（异常时回退为展开） */
function readToolbarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(TOOLBAR_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** 持久化工具栏折叠偏好 */
function saveToolbarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(TOOLBAR_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // 忽略本地存储异常
  }
}

/**
 * 宠物窗：
 * - Phaser 占位角色 + PerformanceRuntime 演出调度 + petBus 事件桥接；
 * - 气泡层、确认弹窗、悬浮工具栏的 React 叠层；
 * - 鼠标穿透：仅工具栏/气泡/角色舞台/确认弹窗区域拦截点击，其余透明区域穿透桌面；
 * - TTS 播报当前台词；收到设置/演出配置/关系变化广播时即时更新运行时。
 */
export function PetWindow() {
  const bubbles = useBubbleStore((state) => state.bubbles);
  const pushBubble = useBubbleStore((state) => state.push);
  const updateBubble = useBubbleStore((state) => state.update);
  const removeBubble = useBubbleStore((state) => state.remove);
  const activeConfirm = useConfirmStore(selectActiveConfirm);

  const [settings, setSettings] = useState<AppSettingsWithoutSecrets | null>(null);
  const [ttsSpeaking, setTtsSpeaking] = useState(false);
  const [speechAvailability] = useState(() => readSpeechAvailability().ui);
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const chatOpenRef = useRef(false);

  useEffect(() => {
    chatOpenRef.current = chatOpen;
  }, [chatOpen]);
  const [toolbarCollapsed, setToolbarCollapsed] = useState(readToolbarCollapsed);
  const [initError, setInitError] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const bubbleAreaRef = useRef<HTMLDivElement | null>(null);
  const phaserParentRef = useRef<HTMLDivElement | null>(null);
  const runtimeRef = useRef<PerformanceRuntime | null>(null);
  const speechRef = useRef<SpeechController | null>(null);
  const gameRef = useRef<PetGameHandle | null>(null);
  const settingsRef = useRef<AppSettingsWithoutSecrets | null>(null);
  const apiKeyConfiguredRef = useRef(false);
  const lastSavedBondKeyRef = useRef<string>('');

  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const passthroughRef = useRef(false);
  const draggingRef = useRef(false);
  const stageReadyRef = useRef(false);
  const confirmOpenRef = useRef(false);
  const initErrorRef = useRef(false);
  const modelPayloadStatusRef = useRef<'ready' | 'invalid' | 'none'>('none');
  const modelLoadedFromRef = useRef<string | null>(null);
  const welcomeShownRef = useRef(false);
  const lastClickAtRef = useRef(0);

  const applyPassthrough = useCallback((ignore: boolean, force = false) => {
    const next = Boolean(ignore);
    if (!force && passthroughRef.current === next) return;
    passthroughRef.current = next;
    try {
      window.deskBuddy?.pet?.setMousePassthrough?.(next);
    } catch {
      // 忽略穿透 IPC 异常
    }
  }, []);

  const isPointInteractive = useCallback((x: number, y: number): boolean => {
    const toolbar = toolbarRef.current;
    if (toolbar && rectContains(toolbar.getBoundingClientRect(), x, y, 8)) return true;

    const bubbleArea = bubbleAreaRef.current;
    if (bubbleArea) {
      let hasBubbleContent = false;
      try {
        hasBubbleContent = Boolean(bubbleArea.querySelector('.db-bubble-layer, .db-bubble'));
      } catch {
        hasBubbleContent = false;
      }
      if (hasBubbleContent && rectContains(bubbleArea.getBoundingClientRect(), x, y, 6)) {
        return true;
      }
      try {
        const nodes = bubbleArea.querySelectorAll('.db-bubble');
        for (const node of Array.from(nodes)) {
          if (rectContains(node.getBoundingClientRect(), x, y, 4)) return true;
        }
      } catch {
        // 忽略查询异常
      }
    }

    const stage = stageRef.current;
    if (stageReadyRef.current && stage && rectContains(stage.getBoundingClientRect(), x, y, 8)) {
      return true;
    }
    return false;
  }, []);

  const handleToggleToolbarCollapsed = () => {
    setToolbarCollapsed((prev) => {
      const next = !prev;
      saveToolbarCollapsed(next);
      return next;
    });
  };

  const handleToggleChat = () => {
    setChatOpen((prev) => !prev);
    try {
      window.deskBuddy.pet.toggleChat();
    } catch {
      // 忽略 IPC 异常
    }
  };

  const handleToggleMic = () => {
    setChatOpen(true);
    try {
      if (typeof window.deskBuddy.pet.triggerVoice === 'function') {
        window.deskBuddy.pet.triggerVoice();
      } else {
        window.deskBuddy.pet.showChat();
      }
    } catch {
      // 忽略 IPC 异常
    }
  };

  const handleOpenSettings = () => {
    try {
      window.deskBuddy.pet.openSettings();
    } catch {
      // 忽略 IPC 异常
    }
  };

  const handleStopSpeaking = () => {
    try {
      speechRef.current?.stopSpeaking();
    } catch {
      // 忽略停止播报异常
    }
  };

  const handleHide = () => {
    try {
      speechRef.current?.stopSpeaking();
    } catch {
      // 忽略停止播报异常
    }
    setChatOpen(false);
    applyPassthrough(false, true);
    try {
      window.deskBuddy.pet.hideWindow();
    } catch {
      // 忽略 IPC 异常
    }
  };

  // ── 鼠标穿透监听：仅交互热区拦截点击 ────────────────────────────────────
  useEffect(() => {
    applyPassthrough(false, true);

    const handleMouseMove = (event: MouseEvent) => {
      const x = event.clientX;
      const y = event.clientY;
      lastPointerRef.current = { x, y };
      if (confirmOpenRef.current || draggingRef.current || initErrorRef.current) {
        applyPassthrough(false);
        return;
      }
      if (!stageReadyRef.current) {
        applyPassthrough(false);
        return;
      }
      applyPassthrough(!isPointInteractive(x, y));
    };

    const handleMouseLeave = () => {
      lastPointerRef.current = null;
      if (!draggingRef.current) applyPassthrough(false, true);
    };

    const handleBlur = () => {
      if (!draggingRef.current) applyPassthrough(false, true);
    };

    const handlePointerEnd = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      applyPassthrough(false, true);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseleave', handleMouseLeave);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);

    const unsubDragStart = petBus.on('pet:drag-start', () => {
      draggingRef.current = true;
      applyPassthrough(false, true);
    });
    const unsubDragEnd = petBus.on('pet:drag-end', () => {
      draggingRef.current = false;
      applyPassthrough(false, true);
    });

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseleave', handleMouseLeave);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
      try {
        unsubDragStart();
      } catch {
        // 忽略取消订阅异常
      }
      try {
        unsubDragEnd();
      } catch {
        // 忽略取消订阅异常
      }
      draggingRef.current = false;
      lastPointerRef.current = null;
      applyPassthrough(false, true);
    };
  }, [applyPassthrough, isPointInteractive]);

  // ConfirmDialog 打开时强制关闭穿透，关闭后恢复可交互（下一次 mousemove 再判定）
  useEffect(() => {
    confirmOpenRef.current = activeConfirm !== null;
    applyPassthrough(false, true);
  }, [activeConfirm, applyPassthrough]);

  useEffect(() => {
    initErrorRef.current = initError !== null;
    if (initError !== null) applyPassthrough(false, true);
  }, [initError, applyPassthrough]);

  // ── 初始化运行时、语音、Phaser 角色与全部事件订阅 ─────────────────────────
  useEffect(() => {
    let disposed = false;
    const unsubscribers: Array<() => void> = [];
    let tickTimer: ReturnType<typeof setInterval> | null = null;
    let scriptTimer: ReturnType<typeof setTimeout> | null = null;
    let ambientTimer: ReturnType<typeof setTimeout> | null = null;

    // 聊天流式回复气泡与互动状态
    let busy = false;
    let replyBubbleId: string | null = null;
    let replyText = '';
    /** 回复气泡是否延迟到 done 后再跟随语音逐字显示（期间只展示思考占位） */
    let replyDeferred = false;
    let commandLinePending = false;
    let activeReveal: BubbleRevealSession | null = null;
    let suppressScriptLineUntil = 0;
    let lastUserActivityAt = Date.now();
    let performAt = 0;
    let ambientStarted = false;
    let performanceContent: PerformanceContentConfig | undefined;
    const recentAmbientIds: string[] = [];
    const recentClickIds: string[] = [];

    const clearScriptTimer = () => {
      if (scriptTimer !== null) {
        clearTimeout(scriptTimer);
        scriptTimer = null;
      }
    };

    const clearAmbientTimer = () => {
      if (ambientTimer !== null) {
        clearTimeout(ambientTimer);
        ambientTimer = null;
      }
    };

    const subscribe = (fn: () => unknown) => {
      try {
        const unsub = fn();
        if (typeof unsub === 'function') {
          unsubscribers.push(unsub as () => void);
        }
      } catch {
        // 单个订阅失败不影响其他订阅
      }
    };

    const emitBubble = (text: string, kind: BubbleKind = 'line', durationMs?: number): string => {
      if (disposed) return '';
      const content = typeof text === 'string' ? text.trim() : '';
      if (content.length === 0) return '';
      const input: BubbleInput = { text: content, kind };
      if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
        input.durationMs = durationMs;
      }
      return pushBubble(input);
    };

    const bubbleDurationMs = (): number => {
      const value = runtimeRef.current?.tuning.bubbleDurationMs;
      return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? value
        : FALLBACK_BUBBLE_MS;
    };

    /** 按文本长度估算台词/回复气泡的展示时长 */
    const durationForText = (text: string): number => {
      const base = bubbleDurationMs();
      return bubbleDurationForText(text, {
        baseMs: base + 600,
        perCharMs: 70,
        minMs: Math.max(2800, base),
        maxMs: MAX_LINE_BUBBLE_MS,
      });
    };

    const isTtsEnabled = (): boolean => settingsRef.current?.speech?.ttsEnabled === true;

    /**
     * 开启 TTS 且允许朗读聊天回复时，宠物气泡先展示思考占位，等回复完成后跟随语音逐字显示；
     * 聊天窗仍实时流式展示文本。未开启朗读时保持原有流式显示。
     */
    const shouldDeferReplyForSpeech = (): boolean =>
      isTtsEnabled() && settingsRef.current?.speech?.speakChatReplies !== false;

    /** 播报结束后气泡继续停留的时长：足够读完，又不会长期占屏 */
    const speechLingerMs = (text: string): number =>
      Math.min(4500, Math.max(2000, 1400 + text.trim().length * 28));

    // ── 气泡逐字显示（跟随语音播放进度）──────────────────────────────────
    const findBubbleTextLength = (id: string): number => {
      try {
        const bubble = useBubbleStore.getState().bubbles.find((item) => item.id === id);
        return bubble && typeof bubble.text === 'string' ? bubble.text.length : 0;
      } catch {
        return 0;
      }
    };

    const stopRevealTimer = (session: BubbleRevealSession): void => {
      if (session.timer !== null) {
        clearInterval(session.timer);
        session.timer = null;
      }
    };

    const applyRevealChars = (session: BubbleRevealSession, next: number): void => {
      if (session.finalized || disposed) return;
      const clamped = Math.max(0, Math.min(session.displayLength, Math.floor(next)));
      if (clamped <= session.revealed) return;
      session.revealed = clamped;
      try {
        updateBubble(session.bubbleId, { revealChars: clamped });
      } catch {
        // 忽略气泡更新异常
      }
    };

    const finalizeReveal = (session: BubbleRevealSession | null): void => {
      if (!session || session.finalized) return;
      session.finalized = true;
      stopRevealTimer(session);
      if (activeReveal === session) activeReveal = null;
      if (disposed) return;
      try {
        updateBubble(session.bubbleId, {
          revealing: false,
          revealChars: session.displayLength,
        });
      } catch {
        // 忽略气泡更新异常
      }
    };

    /**
     * 真实语音边界到达：按相邻边界的实测节奏校准每字时长，并把进度推进到真实位置。
     * 若估算定时器此前略微领先，不回收已显示文本，但后续节奏会被拉回真实进度并等待其追上。
     */
    const handleRevealBoundary = (session: BubbleRevealSession, spokenChars: number): void => {
      if (session.finalized || disposed) return;
      const mapped = recordBubbleRevealBoundary(session, spokenChars, Date.now());
      applyRevealChars(session, mapped);
      if (session.revealed >= session.displayLength - 1) stopRevealTimer(session);
    };

    /**
     * 开始计时推进：每 50ms 刷新一次。
     * 未收到真实边界前按估算总时长推进；收到真实边界后改为从最近真实进度出发，
     * 按实测每字时长平滑插值，真实进度落后时暂停推进等待追上，避免气泡大幅领先语音。
     */
    const startRevealTicking = (session: BubbleRevealSession): void => {
      if (session.finalized || session.startedAt !== null || disposed) return;
      session.startedAt = Date.now();
      applyRevealChars(session, 1);
      if (session.revealed >= session.displayLength) return;
      const timer = setInterval(() => {
        if (session.finalized || disposed || session.startedAt === null) {
          stopRevealTimer(session);
          return;
        }
        const target = resolveBubbleRevealTarget(session, Date.now(), session.startedAt);
        const capped = capBubbleRevealTarget(target, session.displayLength);
        applyRevealChars(session, capped);
        if (capped >= session.displayLength - 1) stopRevealTimer(session);
      }, REVEAL_TICK_MS);
      session.timer = timer;
    };

    const startRevealSession = (
      bubbleId: string,
      speechContent: string,
    ): BubbleRevealSession | null => {
      const displayLength = findBubbleTextLength(bubbleId);
      if (displayLength === 0 || speechContent.length === 0) return null;
      finalizeReveal(activeReveal);
      const speechSettings = settingsRef.current?.speech;
      // DeepSeek TTS 不支持语速参数，固定按 1 倍速估算；Web Speech 使用当前语速设置
      const rate =
        speechSettings?.ttsProvider === 'deepseek' ? 1 : (speechSettings?.rate ?? 1);
      const pacer = createBubbleRevealPacer({ displayLength, speechContent, rate });
      if (!pacer) return null;
      const session: BubbleRevealSession = {
        ...pacer,
        bubbleId,
        revealed: 0,
        startedAt: null,
        timer: null,
        finalized: false,
      };
      activeReveal = session;
      try {
        updateBubble(bubbleId, { pinned: true, revealing: true, revealChars: 0 });
      } catch {
        // 忽略气泡更新异常
      }
      return session;
    };

    /**
     * 台词/回复朗读：统一检查总开关与语音控制器，异常静默降级。
     * 有关联气泡时：
     * - 播报期间置为 pinned（不自动过期），播完/失败/被抢占后再重新计时；
     * - progressive 为 true 时跟随语音逐字显示（开始播报前为等待态，start 后按进度推进，
     *   结束/出错/被抢占时补全全文），已流式显示的聊天回复不重播动画。
     */
    const speakSafely = (
      text: string,
      cleanForSpeech: boolean,
      bubbleId?: string,
      progressive = true,
    ): void => {
      if (disposed || !isTtsEnabled()) return;
      const speech = speechRef.current;
      if (!speech) return;
      const content = cleanForSpeech ? stripTextForSpeech(text, { maxChars: 500 }) : text.trim();
      if (content.length === 0) return;

      const targetId = bubbleId && bubbleId.length > 0 ? bubbleId : null;
      let released = false;
      let session: BubbleRevealSession | null = null;
      if (targetId) {
        if (progressive) {
          session = startRevealSession(targetId, content);
        }
        if (!session) {
          try {
            updateBubble(targetId, { pinned: true });
          } catch {
            // 忽略气泡更新异常
          }
        }
      }

      const release = (): void => {
        if (!targetId || released || disposed) {
          finalizeReveal(session);
          return;
        }
        released = true;
        finalizeReveal(session);
        if (disposed) return;
        try {
          updateBubble(targetId, {
            pinned: false,
            durationMs: speechLingerMs(content),
          });
        } catch {
          // 忽略气泡更新异常
        }
      };

      const speakOptions: SpeechSpeakOptions | undefined = session
        ? {
            onStart: () => {
              if (session) startRevealTicking(session);
            },
            onBoundary: (charIndex: number, charLength?: number) => {
              if (!session || session.finalized || disposed) return;
              const start = Number.isFinite(charIndex) ? Math.max(0, Math.floor(charIndex)) : 0;
              const length =
                typeof charLength === 'number' && Number.isFinite(charLength) && charLength > 0
                  ? Math.floor(charLength)
                  : 1;
              handleRevealBoundary(session, start + length);
            },
            onEnd: () => finalizeReveal(session),
            onError: () => finalizeReveal(session),
          }
        : undefined;

      try {
        const speakPromise = speakOptions
          ? speech.speak(content, speakOptions)
          : speech.speak(content);
        void speakPromise
          .then((handle) => {
            if (!handle) {
              release();
              return;
            }
            void handle.finished.then(release, release);
          })
          .catch(release);
      } catch {
        release();
      }
    };

    /** 角色平时的台词与短句播报 */
    const speakLine = (text: string, bubbleId?: string): void => {
      speakSafely(text, false, bubbleId, true);
    };

    /** 聊天回复播报：遵守「朗读聊天回复」开关，并清洗 Markdown/代码块；已流式显示的气泡不重播逐字动画 */
    const speakReply = (text: string, bubbleId?: string, progressive = true): void => {
      if (settingsRef.current?.speech?.speakChatReplies === false) return;
      speakSafely(text, true, bubbleId, progressive);
    };

    /** 直接驱动表现层播放一次动作/特效（不经过导演编排） */
    const performDirect = (payload: PetPerformPayload): void => {
      if (disposed) return;
      try {
        petBus.emit('pet:perform', payload);
      } catch {
        // 忽略表现层事件异常
      }
    };

    const resetReplyState = (finalizeText?: string): void => {
      const id = replyBubbleId;
      if (id) {
        const text = (finalizeText ?? replyText).trim();
        if (text.length > 0) {
          try {
            updateBubble(id, {
              text,
              streaming: false,
              durationMs: durationForText(text),
            });
          } catch {
            // 忽略气泡更新异常
          }
        } else {
          try {
            removeBubble(id);
          } catch {
            // 忽略气泡移除异常
          }
        }
      }
      replyBubbleId = null;
      replyText = '';
      replyDeferred = false;
    };

    const randomBetween = (min: number, max: number): number =>
      min + Math.random() * Math.max(0, max - min);

    const ambientEnabled = (): boolean =>
      settingsRef.current?.speech?.idleChatterEnabled !== false;

    const nextAmbientDelay = (): number => {
      const idleFor = Date.now() - lastUserActivityAt;
      if (idleFor >= AMBIENT_LONG_IDLE_MS) {
        return randomBetween(AMBIENT_LONG_IDLE_MIN_MS, AMBIENT_LONG_IDLE_MAX_MS);
      }
      if (!ambientStarted) {
        return randomBetween(AMBIENT_FIRST_MIN_MS, AMBIENT_FIRST_MAX_MS);
      }
      return randomBetween(AMBIENT_MIN_MS, AMBIENT_MAX_MS);
    };

    const scheduleAmbient = (delayOverride?: number): void => {
      clearAmbientTimer();
      if (disposed || !ambientEnabled()) return;
      const delay = typeof delayOverride === 'number' ? delayOverride : nextAmbientDelay();
      ambientTimer = setTimeout(() => {
        ambientTimer = null;
        runAmbient();
      }, Math.max(2000, delay));
    };

    const runAmbient = (): void => {
      if (disposed) return;
      if (!ambientEnabled()) return;
      const now = Date.now();
      const current = runtimeRef.current;
      const canPlay =
        confirmOpenRef.current !== true &&
        !busy &&
        replyBubbleId === null &&
        chatOpenRef.current !== true &&
        current !== undefined &&
        current !== null &&
        !current.isBusy &&
        now - lastUserActivityAt >= AMBIENT_IDLE_GAP_MS;
      if (!canPlay) {
        scheduleAmbient(randomBetween(AMBIENT_RETRY_MIN_MS, AMBIENT_RETRY_MAX_MS));
        return;
      }
      const item = pickAmbientPerformance(
        {
          bondLevel: current.bond.level,
          mood: current.mood.label,
          timeOfDay: timeOfDayFor(now),
          recentIds: recentAmbientIds,
        },
        performanceContent?.ambient,
      );
      if (item) {
        recentAmbientIds.push(item.id);
        if (recentAmbientIds.length > AMBIENT_RECENT_LIMIT) recentAmbientIds.shift();
        ambientStarted = true;
        const ambientBubbleId = emitBubble(item.text, 'line', durationForText(item.text));
        speakLine(item.text, ambientBubbleId);
        const payload: PetPerformPayload = {
          action: item.action,
          emotion: item.emotion,
          intensity: 0.75,
          source: 'ambient',
        };
        if (item.effect !== undefined) payload.effect = item.effect;
        performDirect(payload);
      }
      scheduleAmbient();
    };

    const setup = async () => {
      let currentAtlasSignature = 'placeholder';
      let currentModelSignature = 'none';
      let atlasReloadSeq = 0;
      let modelReloadSeq = 0;
      let currentAtlas: AtlasAssetsPayload | null = null;
      let currentModel: CharacterModelPayload | null = null;

      const [perfResult, snapshotResult, bondResult, atlasResult, modelResult] =
        await Promise.all([
          readPerformanceConfigSafe(),
          readSettingsSnapshotSafe(),
          readBondSafe(),
          readAtlasAssetsSafe(),
          readCharacterModelSafe(),
        ]);
      if (disposed) return;
      logAtlasDiagnostics(atlasResult);
      logCharacterModelDiagnostics(modelResult.payload);
      const initialModel = isValidCharacterModelPayload(modelResult.payload) ? modelResult.payload : null;
      modelPayloadStatusRef.current =
        initialModel !== null
          ? 'ready'
          : modelResult.payload?.status === 'invalid'
            ? 'invalid'
            : 'none';
      modelLoadedFromRef.current = modelResult.payload?.loadedFrom ?? null;

      if (snapshotResult?.settings) {
        settingsRef.current = snapshotResult.settings;
        setSettings(snapshotResult.settings);
      }
      if (snapshotResult) {
        const keyConfigured = snapshotResult.apiKeyConfigured === true;
        apiKeyConfiguredRef.current = keyConfigured;
        setApiKeyConfigured(keyConfigured);
      }

      const initialBond = bondResult ?? createInitialBond(Date.now());
      lastSavedBondKeyRef.current = bondStateKey(initialBond);

      // 语音播报控制器：设置通过 ref 实时读取，按 ttsProvider 路由 Web Speech / DeepSeek
      const speech = new SpeechController({
        tts: new SettingsAwareTtsProvider({
          getSettings: () => settingsRef.current?.speech,
        }),
        getSettings: () => speechSettingsFrom(settingsRef.current?.speech),
        onStateChange: (speaking) => {
          if (disposed) return;
          setTtsSpeaking(speaking);
          try {
            petBus.emit('pet:speaking', { speaking });
          } catch {
            // 忽略广播异常
          }
        },
        onError: (speechError) => {
          if (disposed) return;
          emitBubble(`语音播报失败：${speechError.message}`, 'error', bubbleDurationMs());
        },
      });
      speechRef.current = speech;

      performanceContent = perfResult?.content;
      const pool = buildPoolFromPayload(perfResult);
      const runtimeOptions: PerformanceRuntimeOptions = {
        bond: initialBond,
        bus: petBus,
        placeholderAssets: true,
        availableActions: characterModelAvailableActions(initialModel),
        onBondChange: (nextBond) => {
          if (disposed || !nextBond) return;
          const key = bondStateKey(nextBond);
          if (lastSavedBondKeyRef.current === key) return;
          lastSavedBondKeyRef.current = key;
          try {
            void window.deskBuddy.memory
              .saveBond(nextBond)
              .then((saved) => {
                if (saved) lastSavedBondKeyRef.current = bondStateKey(saved);
              })
              .catch(() => {
                if (lastSavedBondKeyRef.current === key) lastSavedBondKeyRef.current = '';
              });
          } catch {
            if (lastSavedBondKeyRef.current === key) lastSavedBondKeyRef.current = '';
          }
        },
        onMoodChange: (mood) => {
          if (disposed) return;
          try {
            window.deskBuddy.pet.reportMood(mood);
          } catch {
            // 忽略情绪回传异常
          }
        },
      };
      if (pool) runtimeOptions.pool = pool;
      if (perfResult) {
        if (Array.isArray(perfResult.templates)) runtimeOptions.templates = perfResult.templates;
        if (perfResult.tuning && typeof perfResult.tuning === 'object') {
          runtimeOptions.tuning = perfResult.tuning;
        }
      }

      const runtime = new PerformanceRuntime(runtimeOptions);
      runtimeRef.current = runtime;
      logCharacterModelActionWarnings(initialModel, runtime.pool.getCandidates());

      // 创建 Phaser 角色：模型包优先，其次图集，均不可用时回退程序化占位角色
      const createGameForAtlas = (
        atlas: AtlasAssetsPayload | null,
        model: CharacterModelPayload | null,
      ): PetGameHandle => {
        const parent = phaserParentRef.current;
        if (!parent) throw new Error('宠物舞台容器未就绪');
        const display = settingsRef.current?.pet ?? DEFAULT_PET_DISPLAY;
        const validModel = isValidCharacterModelPayload(model) ? model : null;
        const hasVisual = atlas !== null || validModel !== null;
        return createPetGame({
          parent,
          width: DEFAULT_PET_WIDTH,
          height: DEFAULT_PET_HEIGHT,
          transparent: true,
          ...(hasVisual
            ? {
                placeholderOnly: false,
                ...(atlas
                  ? { atlas: { document: atlas.document, imageUrl: atlas.imageDataUrl } }
                  : {}),
                ...(validModel
                  ? {
                      characterModel: {
                        document: validModel.document,
                        images: validModel.images,
                      },
                    }
                  : {}),
              }
            : { placeholderOnly: true }),
          idleLowFrequencyMs: display.idleLowFrequencyMs,
          bus: petBus,
          onDragMove: (dx, dy) => {
            try {
              window.deskBuddy?.pet?.moveBy?.(dx, dy);
            } catch {
              // 忽略移动异常
            }
          },
          onDragEnd: () => {
            draggingRef.current = false;
            applyPassthrough(false, true);
          },
        });
      };

      // 销毁旧句柄并创建新句柄；旧句柄 destroy 会释放控制器订阅、场景计时器与 Phaser 实例
      const replaceGame = (
        atlas: AtlasAssetsPayload | null,
        model: CharacterModelPayload | null,
      ): void => {
        const previous = gameRef.current;
        if (previous) {
          gameRef.current = null;
          try {
            previous.destroy();
          } catch {
            // 忽略旧游戏销毁异常
          }
        }
        try {
          const game = createGameForAtlas(atlas, model);
          gameRef.current = game;
          stageReadyRef.current = true;
          setInitError(null);
        } catch (error) {
          stageReadyRef.current = false;
          if (disposed) return;
          const detail = messageFromError(error, '角色初始化失败');
          setInitError(detail);
          emitBubble(`角色初始化失败：${detail}`, 'error', bubbleDurationMs());
        }
      };

      const reloadAtlas = async (): Promise<void> => {
        const seq = ++atlasReloadSeq;
        const payload = await readAtlasAssetsSafe();
        if (disposed || seq !== atlasReloadSeq) return;
        logAtlasDiagnostics(payload);
        const nextAtlas = isValidAtlasPayload(payload) ? payload : null;
        const signature = atlasPayloadSignature(nextAtlas);
        if (signature === currentAtlasSignature) return;
        currentAtlasSignature = signature;
        currentAtlas = nextAtlas;
        replaceGame(currentAtlas, currentModel);
      };

      const reloadCharacterModel = async (): Promise<void> => {
        const seq = ++modelReloadSeq;
        const result = await readCharacterModelSafe();
        if (disposed || seq !== modelReloadSeq) return;
        // 读取失败时保留当前模型，不触发重建，等待下一次广播或手动重载
        if (!result.ok) return;
        const payload = result.payload;
        logCharacterModelDiagnostics(payload);
        const nextModel = isValidCharacterModelPayload(payload) ? payload : null;
        modelPayloadStatusRef.current =
          nextModel !== null ? 'ready' : payload?.status === 'invalid' ? 'invalid' : 'none';
        modelLoadedFromRef.current = payload?.loadedFrom ?? null;
        const signature = characterModelSignature(nextModel);
        if (signature === currentModelSignature) return;
        currentModelSignature = signature;
        currentModel = nextModel;
        runtimeRef.current?.updateConfig({
          availableActions: characterModelAvailableActions(nextModel),
        });
        logCharacterModelActionWarnings(nextModel, runtimeRef.current?.pool.getCandidates() ?? []);
        replaceGame(currentAtlas, currentModel);
      };

      const initialAtlas = isValidAtlasPayload(atlasResult) ? atlasResult : null;
      currentAtlas = initialAtlas;
      currentModel = initialModel;
      currentAtlasSignature = atlasPayloadSignature(initialAtlas);
      currentModelSignature = characterModelSignature(initialModel);
      replaceGame(initialAtlas, initialModel);

      // ── petBus 事件：演出 / 点击 / 进度气泡 ─────────────────────────────
      const handlePerformance = (payload: PetPerformancePayload) => {
        if (disposed || !payload || !payload.script) return;
        const script = payload.script;
        clearScriptTimer();
        if (script.event === 'idle') return;

        const now = Date.now();
        // 聊天回复/直接表演刚播过台词时，抑制成功、说话阶段的通用台词，避免重复
        const suppressed =
          now < suppressScriptLineUntil &&
          (script.event === 'success' || script.event === 'speaking');
        const lineText =
          suppressed || typeof script.lineText !== 'string' ? '' : script.lineText.trim();
        if (lineText.length > 0) {
          const kind: BubbleKind =
            script.event === 'waiting' ? 'confirm' : script.event === 'error' ? 'error' : 'line';
          const input: BubbleInput = {
            text: lineText,
            kind,
            durationMs: durationForText(lineText),
          };
          if (script.event !== undefined) input.event = script.event;
          const lineBubbleId = pushBubble(input);

          if (payload.speak !== false) speakLine(lineText, lineBubbleId || undefined);
        }

        const delay = scriptHoldMs(script);
        scriptTimer = setTimeout(() => {
          scriptTimer = null;
          if (disposed) return;
          const current = runtimeRef.current;
          if (current && current.currentScript === script && current.isBusy) {
            try {
              current.complete();
            } catch {
              // 忽略结束演出异常
            }
          }
        }, delay);
      };

      const handleClicked = () => {
        if (disposed) return;
        lastUserActivityAt = Date.now();
        try {
          runtimeRef.current?.recordPositiveInteraction();
        } catch {
          // 忽略互动累计异常
        }
        const now = Date.now();
        if (now - lastClickAtRef.current < CLICK_BUBBLE_THROTTLE_MS) return;
        lastClickAtRef.current = now;
        const current = runtimeRef.current;
        const response = pickClickResponse(
          {
            bondLevel: current?.bond.level ?? 'stranger',
            recentIds: recentClickIds,
          },
          performanceContent?.clicks,
        );
        if (!response) return;
        recentClickIds.push(response.id);
        if (recentClickIds.length > CLICK_RECENT_LIMIT) recentClickIds.shift();
        const clickBubbleId = emitBubble(response.text, 'line', durationForText(response.text));
        speakLine(response.text, clickBubbleId);
        if (response.action !== undefined) {
          const payload: PetPerformPayload = {
            action: response.action,
            intensity: 0.7,
            source: 'user',
          };
          if (response.emotion !== undefined) payload.emotion = response.emotion;
          if (response.effect !== undefined) payload.effect = response.effect;
          performDirect(payload);
        }
      };

      const handleRuntimeBubble = (message: BubbleMessage) => {
        if (disposed || !message || typeof message.text !== 'string') return;
        const text = message.text.trim();
        if (text.length === 0) return;
        const input: BubbleInput = { text, kind: message.kind || 'process' };
        if (typeof message.id === 'string' && message.id.length > 0) input.id = message.id;
        if (typeof message.at === 'number' && Number.isFinite(message.at)) input.at = message.at;
        if (
          typeof message.durationMs === 'number' &&
          Number.isFinite(message.durationMs) &&
          message.durationMs > 0
        ) {
          input.durationMs = message.durationMs;
        }
        if (message.event !== undefined) input.event = message.event;
        if (message.streaming !== undefined) input.streaming = message.streaming;
        if (message.pinned !== undefined) input.pinned = message.pinned;
        if (message.revealing !== undefined) input.revealing = message.revealing;
        if (message.revealChars !== undefined) input.revealChars = message.revealChars;
        pushBubble(input);
      };

      subscribe(() => petBus.on('pet:performance', handlePerformance));
      subscribe(() => petBus.on('pet:clicked', handleClicked));
      subscribe(() => petBus.on('pet:bubble', handleRuntimeBubble));

      // ── 主进程广播：Agent 事件 / 设置 / 关系 / 演出配置 ──────────────────
      const handleAgentEvent = (event: AgentStreamEvent) => {
        if (disposed || !event || typeof event !== 'object') return;
        const current = runtimeRef.current;
        const now = Date.now();
        if (event.type === 'start') {
          busy = true;
          lastUserActivityAt = now;
          commandLinePending = false;
          // 清理上一轮可能残留的流式气泡
          resetReplyState();
          return;
        }
        if (event.type === 'perform') {
          lastUserActivityAt = now;
          // 表演短指令紧随其后的 chunk/done 属于同一条台词：等到 done 再气泡，便于跟随语音逐字显示
          commandLinePending = true;
          suppressScriptLineUntil = now + PERFORM_DEDUPE_MS;
          performAt = now;
          const payload: PetPerformPayload = {
            action: event.action,
            source: 'agent',
          };
          if (event.emotion !== undefined) payload.emotion = event.emotion;
          if (event.effect !== undefined) payload.effect = event.effect;
          if (event.intensity !== undefined) payload.intensity = event.intensity;
          performDirect(payload);
          try {
            current?.recordPositiveInteraction();
          } catch {
            // 忽略互动累计异常
          }
          return;
        }
        if (event.type === 'phase') {
          if (!current) return;
          const signal: PhaseSignal = { state: event.state };
          if (event.event !== undefined) signal.event = event.event;
          if (event.emotion !== undefined) signal.emotion = event.emotion;
          if (event.action !== undefined) signal.action = event.action;
          if (event.intensity !== undefined) signal.intensity = event.intensity;
          if (event.vars !== undefined) signal.vars = event.vars;
          if (event.force !== undefined) signal.force = event.force;
          const hasAction = event.action !== undefined;
          try {
            current.applyPhase(signal, {
              source: 'agent',
              speak: !hasAction,
              longRunning: event.state === 'thinking' || event.state === 'searching',
            });
          } catch {
            // 忽略 applyPhase 异常
          }
          if (hasAction) {
            // 阶段携带明确动作：由表现层直接播放动作/情绪，台词交给阶段气泡控制
            suppressScriptLineUntil = now + PERFORM_DEDUPE_MS;
            if (now - performAt >= PERFORM_DEDUPE_MS) {
              performAt = now;
              const payload: PetPerformPayload = {
                action: event.action as NonNullable<typeof event.action>,
                source: 'agent',
              };
              if (event.emotion !== undefined) payload.emotion = event.emotion;
              if (event.intensity !== undefined) payload.intensity = event.intensity;
              performDirect(payload);
            }
          }
          return;
        }
        if (event.type === 'chunk') {
          if (typeof event.delta !== 'string' || event.delta.length === 0) return;
          lastUserActivityAt = now;
          replyText += event.delta;
          // 表演短指令：暂不推送流式气泡，done 时一次性生成并跟随语音逐字显示
          if (commandLinePending) return;
          if (replyBubbleId === null) {
            if (replyText.trim().length === 0) return;
            replyDeferred = shouldDeferReplyForSpeech();
            const id = pushBubble({
              // 延迟逐字显示时先展示思考占位，done 时复用该气泡并跟随语音逐字显示
              text: replyDeferred ? THINKING_BUBBLE_TEXT : replyText,
              kind: 'line',
              streaming: true,
            });
            if (id) replyBubbleId = id;
          } else if (!replyDeferred) {
            try {
              updateBubble(replyBubbleId, { text: replyText });
            } catch {
              // 忽略气泡更新异常
            }
          }
          return;
        }
        if (event.type === 'tool_call') {
          // 工具调用前若已有正在流式输出的文字，先固化为普通气泡
          if (replyBubbleId && replyText.trim().length > 0) {
            resetReplyState();
          } else if (replyBubbleId) {
            resetReplyState('');
          }
          return;
        }
        if (event.type === 'done') {
          busy = false;
          lastUserActivityAt = now;
          commandLinePending = false;
          const content =
            typeof event.message?.content === 'string' && event.message.content.trim().length > 0
              ? event.message.content.trim()
              : '…';
          const duration = durationForText(content);
          let replyTargetId = '';
          let streamedReply = false;
          const deferredReply = replyDeferred;
          if (replyBubbleId) {
            // 延迟显示时气泡此前只是思考占位，需要跟随语音从头逐字显示；
            // 未延迟时文本已流式显示过，不再倒回重播动画
            streamedReply = !deferredReply;
            replyTargetId = replyBubbleId;
            try {
              updateBubble(replyBubbleId, {
                text: content,
                streaming: false,
                durationMs: duration,
              });
            } catch {
              // 忽略气泡更新异常
            }
            replyBubbleId = null;
            replyText = '';
          } else {
            replyText = '';
            replyTargetId = emitBubble(content, 'line', duration);
          }
          replyDeferred = false;
          suppressScriptLineUntil = now + REPLY_LINE_SUPPRESS_MS;
          speakReply(content, replyTargetId || undefined, !streamedReply);
          return;
        }
        if (event.type === 'cancelled') {
          busy = false;
          lastUserActivityAt = now;
          commandLinePending = false;
          resetReplyState();
          return;
        }
        if (event.type === 'tool_result') {
          const result = event.result;
          const toolName = result?.tool || event.tool || event.pluginId || '工具';
          if (result && result.ok) {
            const message =
              typeof result.message === 'string' && result.message.trim().length > 0
                ? result.message.trim()
                : `工具 ${toolName} 已完成`;
            emitBubble(message, 'line', durationForText(message));
          } else {
            const code = result?.error?.code ?? 'PLUGIN_FAILED';
            const message =
              result?.error?.message || result?.message || '工具执行失败';
            emitBubble(
              `工具 ${toolName} 执行失败（${code}）：${message}`,
              'error',
              bubbleDurationMs(),
            );
          }
          return;
        }
        if (event.type === 'error') {
          busy = false;
          lastUserActivityAt = now;
          commandLinePending = false;
          resetReplyState();
          const code = event.error?.code ?? 'INTERNAL_ERROR';
          const message = event.error?.message || '发生未知错误';
          emitBubble(`出错了（${code}）：${message}`, 'error', bubbleDurationMs());
        }
      };

      const handleSettingsUpdated = (next: AppSettingsWithoutSecrets) => {
        if (disposed || !next) return;
        const previous = settingsRef.current;
        settingsRef.current = next;
        setSettings(next);
        // 设置广播不含 apiKeyConfigured：重新读取快照以更新云端语音可用性
        try {
          void window.deskBuddy.settings
            .get()
            .then((snapshot) => {
              if (disposed || typeof snapshot?.apiKeyConfigured !== 'boolean') return;
              apiKeyConfiguredRef.current = snapshot.apiKeyConfigured;
              setApiKeyConfigured(snapshot.apiKeyConfigured);
            })
            .catch(() => undefined);
        } catch {
          // 忽略
        }
        const previousSpeech = previous?.speech;
        const nextSpeech = next.speech;
        const ttsProviderChanged = previousSpeech?.ttsProvider !== nextSpeech?.ttsProvider;
        if (nextSpeech?.ttsEnabled === false || ttsProviderChanged) {
          try {
            speechRef.current?.stopSpeaking();
          } catch {
            // 忽略停止播报异常
          }
        }
        if (nextSpeech?.idleChatterEnabled === false) {
          clearAmbientTimer();
        } else if (previousSpeech?.idleChatterEnabled === false || ambientTimer === null) {
          scheduleAmbient();
        }
        const previousPerformance = previous?.performance ?? {};
        const nextPerformance = next.performance ?? {};
        if (JSON.stringify(previousPerformance) !== JSON.stringify(nextPerformance)) {
          void readPerformanceConfigSafe().then((payload) => {
            if (disposed || !payload) return;
            const current = runtimeRef.current;
            if (!current) return;
            try {
              applyPerformancePayload(current, payload);
            } catch {
              // 忽略配置更新异常
            }
          });
        }
      };

      const handlePerformanceConfig = (payload: PerformanceConfigPayload) => {
        if (disposed || !payload || typeof payload !== 'object') return;
        if (payload.content) performanceContent = payload.content;
        const current = runtimeRef.current;
        if (!current) return;
        try {
          applyPerformancePayload(current, payload);
        } catch {
          // 忽略配置更新异常
        }
        // 重载演出配置时同步重新读取图集；内容变化才重建宠物游戏
        void reloadAtlas().catch(() => undefined);
      };

      const handleBondBroadcast = (bond: BondState) => {
        if (disposed || !bond) return;
        lastSavedBondKeyRef.current = bondStateKey(bond);
        const current = runtimeRef.current;
        if (!current) return;
        try {
          current.setRomanceEnabled(bond.romanceEnabled === true);
        } catch {
          // 忽略关系更新异常
        }
      };

      /** 定时任务提醒：弹出气泡、朗读并播放提示动作 */
      const handleReminder = (payload: ScheduleFiredPayload): void => {
        if (disposed || !payload || typeof payload.prompt !== 'string') return;
        const title = typeof payload.title === 'string' ? payload.title.trim() : '';
        const prompt = payload.prompt.trim();
        const content =
          prompt.length === 0
            ? title
            : title.length === 0 || title === prompt
              ? prompt
              : `${title}：${prompt}`;
        if (content.length === 0) return;
        const text = `提醒：${content}`;
        const bubbleId = emitBubble(text, 'line', durationForText(text));
        speakLine(text, bubbleId);
        performDirect({
          action: 'wave',
          emotion: 'happy',
          effect: 'sparkle',
          intensity: 0.75,
          source: 'system',
        });
      };

      subscribe(() => window.deskBuddy.pet.onAgentEvent(handleAgentEvent));
      subscribe(() => window.deskBuddy.pet.onSettingsUpdated(handleSettingsUpdated));
      subscribe(() => window.deskBuddy.pet.onBondChange(handleBondBroadcast));
      subscribe(() => window.deskBuddy.pet.onReminder(handleReminder));
      subscribe(() => window.deskBuddy.agent.onPerformanceConfig(handlePerformanceConfig));
      if (typeof window.deskBuddy.agent.onCharacterModelUpdated === 'function') {
        subscribe(() =>
          window.deskBuddy.agent.onCharacterModelUpdated(() => {
            void reloadCharacterModel().catch(() => undefined);
          }),
        );
        // 订阅建立前可能已发生模型重载广播：补一次读取，签名一致时为空操作
        void reloadCharacterModel().catch(() => undefined);
      }

      // 每 500ms 驱动一次运行时 tick（超时回落与长任务进度）
      tickTimer = setInterval(() => {
        if (disposed) return;
        try {
          runtimeRef.current?.tick();
        } catch {
          // 忽略 tick 异常
        }
      }, 500);

      // 欢迎语：仅首次展示（StrictMode 下通过 ref 防重复）
      const greeting = settingsRef.current?.personality?.greeting;
      if (
        !welcomeShownRef.current &&
        typeof greeting === 'string' &&
        greeting.trim().length > 0
      ) {
        welcomeShownRef.current = true;
        const text = greeting.trim();
        const greetingBubbleId = emitBubble(text, 'line', durationForText(text));
        speakLine(text, greetingBubbleId);
        performDirect({
          action: 'wave',
          emotion: 'happy',
          effect: 'sparkle',
          intensity: 0.8,
          source: 'system',
        });
      }

      // 只读调试快照：E2E 用于断言模型运行时状态、动作与参数；不含任何敏感信息
      window.__deskBuddyPetDebug = () => {
        const handle = gameRef.current;
        return {
          modelPayloadStatus: modelPayloadStatusRef.current,
          modelLoadedFrom: modelLoadedFromRef.current,
          scene: handle ? handle.scene.getCharacterModelDebugState() : null,
        };
      };

      // 启动待机主动演出调度（设置可随时开关）
      scheduleAmbient();
    };

    void setup().catch((error) => {
      if (disposed) return;
      const detail = messageFromError(error, '角色初始化失败');
      setInitError(detail);
      try {
        pushBubble({ text: `角色初始化失败：${detail}`, kind: 'error', durationMs: 6000 });
      } catch {
        // 忽略气泡推送异常
      }
    });

    return () => {
      disposed = true;
      if (typeof window !== 'undefined' && window.__deskBuddyPetDebug) {
        delete window.__deskBuddyPetDebug;
      }
      clearScriptTimer();
      clearAmbientTimer();
      if (activeReveal) {
        activeReveal.finalized = true;
        stopRevealTimer(activeReveal);
        activeReveal = null;
      }
      if (tickTimer !== null) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
      for (const unsub of unsubscribers.splice(0)) {
        try {
          unsub();
        } catch {
          // 忽略取消订阅异常
        }
      }
      const speech = speechRef.current;
      speechRef.current = null;
      if (speech) {
        try {
          speech.dispose();
        } catch {
          // 忽略语音释放异常
        }
      }
      const game = gameRef.current;
      gameRef.current = null;
      if (game) {
        try {
          game.destroy();
        } catch {
          // 忽略游戏销毁异常
        }
      }
      runtimeRef.current = null;
      stageReadyRef.current = false;
      draggingRef.current = false;
      lastPointerRef.current = null;
      applyPassthrough(false, true);
    };
  }, [applyPassthrough, pushBubble, updateBubble, removeBubble]);

  const currentAsrProvider = settings?.speech?.asrProvider ?? 'web-speech';
  const micAvailable =
    currentAsrProvider === 'deepseek'
      ? speechAvailability.deepseek?.asr === true && apiKeyConfigured
      : currentAsrProvider === 'mock'
        ? true
        : speechAvailability.asr;

  const petDisplay = settings?.pet ?? DEFAULT_PET_DISPLAY;
  const displayScale = clampNumber(petDisplay.scale, 1, 0.5, 2);
  const displayOpacity = clampNumber(petDisplay.opacity, 1, 0.2, 1);
  const bubbleOpacity = clampNumber(petDisplay.bubbleOpacity, 0.92, 0, 1);
  const bubblesEnabled = petDisplay.bubblesEnabled !== false;

  return (
    <div className="pet-root">
      <div className="pet-toolbar-wrap" ref={toolbarRef}>
        <PetToolbar
          chatOpen={chatOpen}
          onToggleChat={handleToggleChat}
          onOpenSettings={handleOpenSettings}
          onHide={handleHide}
          onToggleMic={handleToggleMic}
          micAvailable={micAvailable}
          ttsSpeaking={ttsSpeaking}
          onStopSpeaking={handleStopSpeaking}
          collapsed={toolbarCollapsed}
          onToggleCollapsed={handleToggleToolbarCollapsed}
        />
      </div>

      <div className="pet-bubbles" ref={bubbleAreaRef}>
        <BubbleLayer
          bubbles={bubbles}
          opacity={bubbleOpacity}
          enabled={bubblesEnabled}
          onExpire={removeBubble}
        />
      </div>

      <div
        className="pet-stage"
        ref={stageRef}
        style={{ transform: `scale(${displayScale})`, opacity: displayOpacity }}
      >
        <div className="pet-stage__canvas" ref={phaserParentRef} />
      </div>

      {initError !== null ? (
        <div className="pet-init-error" role="alert">
          角色初始化失败：{initError}
        </div>
      ) : null}

      <GlobalConfirmDialog />
    </div>
  );
}

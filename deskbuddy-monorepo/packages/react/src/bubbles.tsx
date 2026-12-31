import { useEffect, useMemo, useRef } from 'react';
import type { UIEvent } from 'react';
import type { BubbleKind, BubbleMessage } from '@deskbuddy/types';
import { ChatIcon, CheckIcon, CloseIcon, SettingsIcon, SparkleIcon } from './icons';

/** 气泡层属性（角色台词、过程提示、确认、错误与系统消息共用） */
export interface BubbleLayerProps {
  bubbles: BubbleMessage[];
  /** 气泡层整体不透明度 0~1 */
  opacity?: number;
  /** 总开关，false 时不渲染任何内容 */
  enabled?: boolean;
  /** 最多同时展示的气泡数量，默认 3 */
  maxVisible?: number;
  /** 气泡自动消失时回调（由宿主从状态中移除） */
  onExpire?: (id: string) => void;
  /** 是否自动消失，默认 true */
  autoDismiss?: boolean;
  className?: string;
}

const DEFAULT_BUBBLE_DURATION_MS = 4000;
const DEFAULT_MAX_VISIBLE = 3;

const BUBBLE_LABELS: Record<BubbleKind, string> = {
  line: '台词',
  process: '进行中',
  confirm: '等待确认',
  error: '错误',
  system: '系统',
};

const BUBBLE_KINDS: readonly BubbleKind[] = ['line', 'process', 'confirm', 'error', 'system'];

/** 气泡类型对应的中文标签 */
export function bubbleLabel(kind: BubbleKind): string {
  return BUBBLE_LABELS[kind] ?? BUBBLE_LABELS.line;
}

/**
 * 取最新的若干条气泡（保持原有时序，最新一条在最下方）。
 * 非正数上限返回空数组；非法上限回退默认 3。
 */
export function visibleBubbles(bubbles: BubbleMessage[], max?: number): BubbleMessage[] {
  const list = Array.isArray(bubbles)
    ? bubbles.filter((item): item is BubbleMessage => Boolean(item && typeof item === 'object'))
    : [];
  const limit =
    typeof max === 'number' && Number.isFinite(max)
      ? Math.max(0, Math.floor(max))
      : DEFAULT_MAX_VISIBLE;
  if (limit === 0) return [];
  return list.slice(-limit);
}

function normalizeKind(kind: BubbleKind): BubbleKind {
  return BUBBLE_KINDS.includes(kind) ? kind : 'line';
}

/**
 * 气泡是否参与自动过期计时：
 * 流式输出中（等待完成）、正在语音播报（pinned）或跟随语音逐字显示（revealing）的气泡
 * 保持显示，不计时消失。
 */
export function isBubbleAutoExpirable(bubble: BubbleMessage): boolean {
  return bubble.streaming !== true && bubble.pinned !== true && bubble.revealing !== true;
}

/**
 * 计算气泡当前应展示的文本：逐字显示（revealing）时只取前 revealChars 个字符，
 * 否则展示完整文本。
 */
export function resolveBubbleDisplayText(bubble: BubbleMessage): string {
  const text = typeof bubble.text === 'string' ? bubble.text : String(bubble.text ?? '');
  if (bubble.revealing !== true) return text;
  const raw = bubble.revealChars;
  let limit =
    typeof raw === 'number' && Number.isFinite(raw)
      ? Math.max(0, Math.min(text.length, Math.floor(raw)))
      : 0;
  // 避免在代理对中间截断 emoji 等增补字符，否则会短暂显示替换符
  if (limit > 0 && limit < text.length) {
    const lastCode = text.charCodeAt(limit - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) limit -= 1;
  }
  return text.slice(0, limit);
}

function resolveDuration(durationMs: number | undefined): number {
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
    return durationMs;
  }
  return DEFAULT_BUBBLE_DURATION_MS;
}

function cx(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

function BubbleIcon({ kind }: { kind: BubbleKind }) {
  switch (kind) {
    case 'process':
      return <SparkleIcon size={14} className="db-bubble__icon" />;
    case 'confirm':
      return <CheckIcon size={14} className="db-bubble__icon" />;
    case 'error':
      return <CloseIcon size={14} className="db-bubble__icon" />;
    case 'system':
      return <SettingsIcon size={14} className="db-bubble__icon" />;
    case 'line':
    default:
      return <ChatIcon size={14} className="db-bubble__icon" />;
  }
}

function BubbleItem({ bubble }: { bubble: BubbleMessage }) {
  const kind = normalizeKind(bubble.kind);
  const streaming = bubble.streaming === true;
  const revealing = bubble.revealing === true;
  const text = resolveBubbleDisplayText(bubble);
  const textRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  // 文本增长（流式输出或跟随语音逐字显示）时跟随到底部；用户主动上翻后暂停跟随，
  // 滚回底部附近后恢复，避免长文本播放中途无法回看前文。
  useEffect(() => {
    const node = textRef.current;
    if (!node) return;
    if (stickToBottomRef.current) node.scrollTop = node.scrollHeight;
  }, [text, streaming, revealing]);

  const handleTextScroll = (event: UIEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    const remaining = node.scrollHeight - node.scrollTop - node.clientHeight;
    stickToBottomRef.current = remaining <= 16;
  };

  return (
    <div
      className={cx(
        'db-bubble',
        `db-bubble--${kind}`,
        streaming && 'db-bubble--streaming',
        revealing && 'db-bubble--revealing',
      )}
      data-kind={kind}
      data-bubble-id={bubble.id}
      data-revealing={revealing ? 'true' : undefined}
      role={kind === 'error' ? 'alert' : undefined}
    >
      <div className="db-bubble__head">
        <span className="db-bubble__kind">
          <BubbleIcon kind={kind} />
          <span>{bubbleLabel(kind)}</span>
        </span>
      </div>
      <div className="db-bubble__text" ref={textRef} onScroll={handleTextScroll}>
        {text.length > 0 ? text : streaming ? '正在思考…' : '…'}
        {streaming || revealing ? <span className="db-bubble__cursor" aria-hidden="true" /> : null}
      </div>
    </div>
  );
}

/**
 * 角色气泡层：展示最新气泡，支持按气泡时长自动过期。
 * 纯展示组件，不直接访问窗口或 Phaser；过期由 onExpire 交回宿主处理。
 */
export function BubbleLayer({
  bubbles,
  opacity = 1,
  enabled = true,
  maxVisible = DEFAULT_MAX_VISIBLE,
  onExpire,
  autoDismiss = true,
  className,
}: BubbleLayerProps) {
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  const visible = useMemo(
    () => visibleBubbles(Array.isArray(bubbles) ? bubbles : [], maxVisible),
    [bubbles, maxVisible],
  );

  // 为每条可见的非流式气泡安排一次过期计时；同一 id 只保留一个计时器
  useEffect(() => {
    const timers = timersRef.current;
    if (!autoDismiss || !enabled) {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      return;
    }

    const activeIds = new Set<string>();
    for (const bubble of visible) {
      if (!isBubbleAutoExpirable(bubble)) continue;
      if (typeof bubble.id !== 'string' || bubble.id.length === 0) continue;
      activeIds.add(bubble.id);
    }

    for (const [id, timer] of Array.from(timers.entries())) {
      if (!activeIds.has(id)) {
        clearTimeout(timer);
        timers.delete(id);
      }
    }

    for (const bubble of visible) {
      if (!isBubbleAutoExpirable(bubble)) continue;
      if (typeof bubble.id !== 'string' || bubble.id.length === 0) continue;
      if (timers.has(bubble.id)) continue;
      const id = bubble.id;
      const timer = setTimeout(() => {
        timers.delete(id);
        onExpireRef.current?.(id);
      }, resolveDuration(bubble.durationMs));
      timers.set(id, timer);
    }
  }, [visible, autoDismiss, enabled]);

  // 卸载时清理全部计时器
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  if (!enabled || visible.length === 0) return null;

  const safeOpacity =
    typeof opacity === 'number' && Number.isFinite(opacity)
      ? Math.min(1, Math.max(0, opacity))
      : 1;

  return (
    <div
      className={cx('db-bubble-layer', className)}
      style={{ opacity: safeOpacity }}
      data-bubble-count={visible.length}
      aria-live="polite"
    >
      {visible.map((bubble) => (
        <BubbleItem key={bubble.id} bubble={bubble} />
      ))}
    </div>
  );
}

import { useEffect, useId, useRef, useState } from 'react';
import type { ConfirmRequest } from '@deskbuddy/types';
import { CheckIcon, CloseIcon, SparkleIcon } from './icons';

/** 确认弹窗属性：request 为空时不渲染任何内容 */
export interface ConfirmDialogProps {
  request: ConfirmRequest | null;
  onApprove: (remember: boolean) => void;
  onReject: () => void;
  busy?: boolean;
}

export type ToastKind = 'info' | 'success' | 'error';

export interface ToastItem {
  id: string;
  text: string;
  kind?: ToastKind;
}

export interface ToastProps {
  id: string;
  text: string;
  kind?: ToastKind;
  onDismiss?: (id: string) => void;
}

export interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss?: (id: string) => void;
  className?: string;
}

function cx(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

function detailEntries(details: Record<string, string> | undefined): Array<[string, string]> {
  if (!details || typeof details !== 'object') return [];
  try {
    return Object.entries(details).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : String(value),
    ]);
  } catch {
    return [];
  }
}

/**
 * 操作确认弹窗：模态覆盖层 + 无障碍语义。
 * Escape 触发拒绝；记住选择仅在 rememberable 时显示。
 */
export function ConfirmDialog({
  request,
  onApprove,
  onReject,
  busy = false,
}: ConfirmDialogProps) {
  const [remember, setRemember] = useState(false);
  const titleId = useId();
  const descId = useId();
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const requestId = request?.id ?? null;

  // 每次出现新的确认请求时重置“记住选择”并聚焦确认按钮
  useEffect(() => {
    setRemember(false);
    if (requestId !== null) {
      confirmRef.current?.focus();
    }
  }, [requestId]);

  // Escape 关闭
  useEffect(() => {
    if (requestId === null || typeof window === 'undefined') return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!busy) onReject();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [requestId, busy, onReject]);

  if (!request) return null;

  const details = detailEntries(request.details);
  const rememberable = request.rememberable === true;

  return (
    <div className="db-dialog-overlay">
      <div
        className="db-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        <div className="db-dialog__header">
          <div className="db-dialog__icon" aria-hidden="true">
            <SparkleIcon size={20} />
          </div>
          <div className="db-dialog__header-text">
            <h2 className="db-dialog__title" id={titleId}>
              {request.title || '需要你的确认'}
            </h2>
            <div className="db-dialog__plugin">
              <span>来自插件</span>
              <span className="db-dialog__plugin-name">
                {request.pluginName || request.pluginId}
              </span>
              {request.tool ? (
                <code className="db-dialog__tool">{request.tool}</code>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            className="db-btn db-btn--icon db-btn--ghost db-dialog__close"
            onClick={onReject}
            disabled={busy}
            aria-label="关闭确认弹窗"
            title="关闭"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="db-dialog__body">
          <p className="db-dialog__message" id={descId}>
            {request.message || '确认要执行此操作吗？'}
          </p>

          {details.length > 0 ? (
            <div className="db-dialog__details">
              <div className="db-dialog__details-title">操作详情</div>
              <dl className="db-dialog__detail-list">
                {details.map(([key, value]) => (
                  <div className="db-dialog__detail-row" key={key}>
                    <dt className="db-dialog__detail-key">{key}</dt>
                    <dd className="db-dialog__detail-value">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}

          {rememberable ? (
            <label className="db-checkbox db-dialog__remember">
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
                disabled={busy}
              />
              <span className="db-checkbox__box" aria-hidden="true">
                <CheckIcon size={12} />
              </span>
              <span>以后不再提示此操作</span>
            </label>
          ) : null}
        </div>

        <div className="db-dialog__actions">
          <button
            type="button"
            className="db-btn db-btn--ghost"
            onClick={onReject}
            disabled={busy}
          >
            取消
          </button>
          <button
            type="button"
            className="db-btn db-btn--primary"
            onClick={() => onApprove(rememberable ? remember : false)}
            disabled={busy}
            ref={confirmRef}
          >
            {busy ? '处理中…' : '确认'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 单条 Toast 提示 */
export function Toast({ id, text, kind = 'info', onDismiss }: ToastProps) {
  const safeKind: ToastKind = kind === 'success' || kind === 'error' ? kind : 'info';
  return (
    <div
      className={cx('db-toast', `db-toast--${safeKind}`)}
      role={safeKind === 'error' ? 'alert' : 'status'}
      aria-live={safeKind === 'error' ? 'assertive' : 'polite'}
      data-toast-id={id}
    >
      <span className="db-toast__icon" aria-hidden="true">
        {safeKind === 'success' ? <CheckIcon size={15} /> : safeKind === 'error' ? <CloseIcon size={15} /> : <SparkleIcon size={15} />}
      </span>
      <span className="db-toast__text">{text}</span>
      {onDismiss ? (
        <button
          type="button"
          className="db-toast__close"
          onClick={() => onDismiss(id)}
          aria-label="关闭提示"
          title="关闭"
        >
          <CloseIcon size={14} />
        </button>
      ) : null}
    </div>
  );
}

/** 多条 Toast 堆叠容器（空列表时不渲染） */
export function ToastStack({ toasts, onDismiss, className }: ToastStackProps) {
  const list = Array.isArray(toasts)
    ? toasts.filter((item): item is ToastItem => Boolean(item && typeof item === 'object'))
    : [];
  if (list.length === 0) return null;
  return (
    <div className={cx('db-toast-stack', className)} aria-live="polite">
      {list.map((toast) => (
        <Toast
          key={toast.id}
          id={toast.id}
          text={toast.text}
          kind={toast.kind}
          onDismiss={onDismiss}
        />
      ))}
    </div>
  );
}

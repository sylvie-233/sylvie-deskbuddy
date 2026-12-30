'use client';

import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';

export interface NumberFieldProps {
  value: number | null;
  onChange: (value: number | null) => void;
  /** 允许清空为 null（如可选的单帧时长覆盖 / 循环次数） */
  allowEmpty?: boolean;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  ariaLabel?: string;
  className?: string;
  id?: string;
  disabled?: boolean;
  title?: string;
}

const PLACEHOLDER_DRAFTS = new Set(['-', '.', '-.']);

/**
 * 受控数值输入：内部维护草稿字符串，合法且范围内的输入实时回调 onChange；
 * 失焦/回车时规范化（非法值回退、越界钳制）；Esc 还原；↑↓ 按 step 微调。
 */
export default function NumberField({
  value,
  onChange,
  allowEmpty = false,
  placeholder,
  min,
  max,
  step,
  ariaLabel,
  className,
  id,
  disabled,
  title,
}: NumberFieldProps) {
  const [draft, setDraft] = useState<string>(value === null ? '' : String(value));

  useEffect(() => {
    setDraft((prev) => {
      if (value === null) return prev.trim() === '' ? prev : '';
      if (prev.trim() !== '' && Number(prev) === value) return prev;
      return String(value);
    });
  }, [value]);

  const inRange = (n: number): boolean => (min === undefined || n >= min) && (max === undefined || n <= max);

  const clampValue = (n: number): number => {
    let next = n;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    return next;
  };

  const handleChange = (raw: string) => {
    setDraft(raw);
    const trimmed = raw.trim();
    if (trimmed === '' || PLACEHOLDER_DRAFTS.has(trimmed)) {
      if (trimmed === '' && allowEmpty) onChange(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || !inRange(parsed)) return;
    onChange(parsed);
  };

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed === '') {
      if (allowEmpty) {
        setDraft('');
        if (value !== null) onChange(null);
        return;
      }
      setDraft(value === null ? '' : String(value));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(value === null ? '' : String(value));
      return;
    }
    const clamped = clampValue(parsed);
    setDraft(String(clamped));
    if (clamped !== value) onChange(clamped);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(value === null ? '' : String(value));
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const base = Number(draft.trim());
      const current = draft.trim() !== '' && Number.isFinite(base) ? base : (value ?? 0);
      const delta = event.key === 'ArrowUp' ? (step ?? 1) : -(step ?? 1);
      const next = clampValue(Number((current + delta).toFixed(6)));
      setDraft(String(next));
      onChange(next);
    }
  };

  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      className={className ? `input input-number ${className}` : 'input input-number'}
      value={draft}
      onChange={(event) => handleChange(event.target.value)}
      onBlur={commit}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      aria-label={ariaLabel}
      disabled={disabled}
      title={title}
      spellCheck={false}
      autoComplete="off"
    />
  );
}

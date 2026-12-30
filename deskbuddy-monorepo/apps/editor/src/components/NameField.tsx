'use client';

import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';

export interface NameFieldProps {
  value: string;
  /** 返回错误文案表示提交失败（保留输入并展示错误）；返回 null/undefined 表示成功 */
  onCommit: (next: string) => string | null | undefined;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** 提交成功后回调（如退出行内编辑态） */
  onDone?: () => void;
  /** Esc 取消时回调 */
  onCancel?: () => void;
}

/** 名称输入：失焦或回车提交，Esc 还原；提交失败时内联展示错误 */
export default function NameField({
  value,
  onCommit,
  ariaLabel,
  placeholder,
  className,
  inputClassName,
  autoFocus,
  disabled,
  onDone,
  onCancel,
}: NameFieldProps) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(value);
    setError(null);
  }, [value]);

  const commit = () => {
    if (draft.trim() === value.trim()) {
      setError(null);
      setDraft(value);
      onDone?.();
      return;
    }
    const result = onCommit(draft);
    if (typeof result === 'string' && result.length > 0) {
      setError(result);
      return;
    }
    setError(null);
    setDraft(draft.trim());
    onDone?.();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(value);
      setError(null);
      onCancel?.();
    }
  };

  return (
    <span className={className ? `name-field ${className}` : 'name-field'}>
      <input
        className={inputClassName ?? 'input input-sm'}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          if (error) setError(null);
        }}
        onBlur={commit}
        onKeyDown={handleKeyDown}
        onFocus={(event) => event.currentTarget.select()}
        aria-label={ariaLabel}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
      />
      {error ? (
        <span className="field-error" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}

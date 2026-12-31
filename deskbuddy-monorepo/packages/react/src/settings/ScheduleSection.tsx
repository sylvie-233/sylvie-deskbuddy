import { useId, useState } from 'react';
import type {
  ScheduleInput,
  ScheduleItem,
  ScheduleKind,
  ScheduleMode,
  SchedulePatch,
} from '@deskbuddy/types';
import {
  SCHEDULE_KIND_LABELS,
  SCHEDULE_LIMITS,
  SCHEDULE_MODE_LABELS,
  SCHEDULE_WEEKDAY_LABELS,
  describeSchedule,
  formatScheduleTimestamp,
  formatTimeOfDay,
  parseTimeOfDay,
} from '@deskbuddy/core';
import { cx } from './shared';

export interface ScheduleSectionProps {
  items: ScheduleItem[];
  disabled?: boolean;
  onCreate: (input: ScheduleInput) => void | Promise<void>;
  onUpdate: (id: string, patch: SchedulePatch) => void | Promise<void>;
  onRemove: (id: string) => void | Promise<void>;
  onRunNow: (id: string) => void | Promise<void>;
}

const KIND_OPTIONS: ScheduleKind[] = ['once', 'interval', 'daily', 'weekly'];
const MODE_OPTIONS: ScheduleMode[] = ['reminder', 'agent'];

/** 将时间戳格式化为 datetime-local 输入值（本地时间 YYYY-MM-DDTHH:mm） */
export function toDateTimeLocalValue(ts: number): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function errorDetail(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const text = raw.trim();
  return text.length > 0 ? text : fallback;
}

function defaultOnceValue(): string {
  return toDateTimeLocalValue(Date.now() + 60 * 60_000);
}

interface ScheduleFormProps {
  disabled: boolean;
  onCreate: (input: ScheduleInput) => void | Promise<void>;
}

function ScheduleForm({ disabled, onCreate }: ScheduleFormProps) {
  const uid = useId();
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<ScheduleMode>('reminder');
  const [kind, setKind] = useState<ScheduleKind>('once');
  const [at, setAt] = useState(defaultOnceValue);
  const [intervalMinutes, setIntervalMinutes] = useState('60');
  const [timeOfDay, setTimeOfDay] = useState('09:00');
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) =>
      prev.includes(day) ? prev.filter((item) => item !== day) : [...prev, day].sort((a, b) => a - b),
    );
    if (error) setError(null);
  };

  const buildInput = (): ScheduleInput | null => {
    const cleanTitle = title.trim();
    if (cleanTitle.length === 0) {
      setError('请填写任务标题');
      return null;
    }
    if (cleanTitle.length > SCHEDULE_LIMITS.titleMaxChars) {
      setError(`任务标题不能超过 ${SCHEDULE_LIMITS.titleMaxChars} 个字符`);
      return null;
    }
    const cleanPrompt = prompt.trim();
    if (cleanPrompt.length === 0) {
      setError('请填写任务内容');
      return null;
    }
    if (cleanPrompt.length > SCHEDULE_LIMITS.promptMaxChars) {
      setError(`任务内容不能超过 ${SCHEDULE_LIMITS.promptMaxChars} 个字符`);
      return null;
    }
    const base: ScheduleInput = { title: cleanTitle, prompt: cleanPrompt, mode, kind };
    if (kind === 'once') {
      const ts = new Date(at).getTime();
      if (!Number.isFinite(ts)) {
        setError('请选择有效的触发时间');
        return null;
      }
      if (ts <= Date.now()) {
        setError('一次性任务的触发时间必须晚于当前时间');
        return null;
      }
      return { ...base, at: ts };
    }
    if (kind === 'interval') {
      const minutes = Number.parseInt(intervalMinutes, 10);
      if (!Number.isInteger(minutes) || String(minutes) !== intervalMinutes.trim() || minutes < 1) {
        setError(`间隔分钟需为 1-${SCHEDULE_LIMITS.intervalMaxMinutes} 的整数`);
        return null;
      }
      if (minutes > SCHEDULE_LIMITS.intervalMaxMinutes) {
        setError(`间隔分钟不能超过 ${SCHEDULE_LIMITS.intervalMaxMinutes}`);
        return null;
      }
      return { ...base, intervalMinutes: minutes };
    }
    const time = parseTimeOfDay(timeOfDay);
    if (!time) {
      setError('请填写有效的时间，格式 HH:mm（如 09:00）');
      return null;
    }
    const normalizedTime = formatTimeOfDay(time.hour, time.minute);
    if (kind === 'daily') {
      return { ...base, timeOfDay: normalizedTime };
    }
    if (weekdays.length === 0) {
      setError('每周任务至少选择一天');
      return null;
    }
    return { ...base, timeOfDay: normalizedTime, weekdays: [...weekdays].sort((a, b) => a - b) };
  };

  const handleSubmit = async () => {
    if (submitting || disabled) return;
    setError(null);
    const input = buildInput();
    if (!input) return;
    setSubmitting(true);
    try {
      await onCreate(input);
      setTitle('');
      setPrompt('');
      setKind('once');
      setMode('reminder');
      setAt(defaultOnceValue());
      setIntervalMinutes('60');
      setTimeOfDay('09:00');
      setWeekdays([1]);
    } catch (err) {
      setError(`创建失败：${errorDetail(err, '请稍后重试')}`);
    } finally {
      setSubmitting(false);
    }
  };

  const busy = disabled || submitting;

  return (
    <form
      className="db-card db-schedule-form"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
      aria-label="新建定时任务"
    >
      <h4 className="db-section__subtitle">新建定时任务</h4>
      <p className="db-section__desc">
        宠物提醒会在宠物窗弹出气泡并朗读；自动对话会打开对话窗并把内容发给 Sylvie。
      </p>
      <div className="db-section__grid">
        <div className="db-field">
          <label className="db-field__label" htmlFor={`${uid}-title`}>
            任务标题
          </label>
          <input
            id={`${uid}-title`}
            className="db-input"
            type="text"
            value={title}
            maxLength={SCHEDULE_LIMITS.titleMaxChars}
            placeholder="例如：喝水提醒"
            disabled={busy}
            onChange={(event) => {
              setTitle(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>
        <div className="db-field">
          <label className="db-field__label" htmlFor={`${uid}-mode`}>
            触发方式
          </label>
          <select
            id={`${uid}-mode`}
            className="db-select"
            value={mode}
            disabled={busy}
            onChange={(event) => setMode(event.target.value === 'agent' ? 'agent' : 'reminder')}
          >
            {MODE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {SCHEDULE_MODE_LABELS[option]}
                {option === 'reminder' ? '（宠物气泡 + 朗读）' : '（自动发送消息）'}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="db-field db-field--full">
        <label className="db-field__label" htmlFor={`${uid}-prompt`}>
          任务内容
        </label>
        <textarea
          id={`${uid}-prompt`}
          className="db-textarea"
          rows={2}
          value={prompt}
          maxLength={SCHEDULE_LIMITS.promptMaxChars}
          placeholder="提醒内容，或要发给 Sylvie 的消息"
          disabled={busy}
          onChange={(event) => {
            setPrompt(event.target.value);
            if (error) setError(null);
          }}
        />
      </div>
      <div className="db-section__grid">
        <div className="db-field">
          <label className="db-field__label" htmlFor={`${uid}-kind`}>
            重复规则
          </label>
          <select
            id={`${uid}-kind`}
            className="db-select"
            value={kind}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.value;
              if (next === 'once' || next === 'interval' || next === 'daily' || next === 'weekly') {
                setKind(next);
                if (error) setError(null);
              }
            }}
          >
            {KIND_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {SCHEDULE_KIND_LABELS[option]}
              </option>
            ))}
          </select>
        </div>
        {kind === 'once' ? (
          <div className="db-field">
            <label className="db-field__label" htmlFor={`${uid}-at`}>
              触发时间
            </label>
            <input
              id={`${uid}-at`}
              className="db-input"
              type="datetime-local"
              value={at}
              disabled={busy}
              onChange={(event) => {
                setAt(event.target.value);
                if (error) setError(null);
              }}
            />
          </div>
        ) : null}
        {kind === 'interval' ? (
          <div className="db-field">
            <label className="db-field__label" htmlFor={`${uid}-interval`}>
              间隔分钟（{SCHEDULE_LIMITS.intervalMinMinutes}-{SCHEDULE_LIMITS.intervalMaxMinutes}）
            </label>
            <input
              id={`${uid}-interval`}
              className="db-input"
              type="number"
              min={SCHEDULE_LIMITS.intervalMinMinutes}
              max={SCHEDULE_LIMITS.intervalMaxMinutes}
              value={intervalMinutes}
              disabled={busy}
              onChange={(event) => {
                setIntervalMinutes(event.target.value);
                if (error) setError(null);
              }}
            />
          </div>
        ) : null}
        {kind === 'daily' || kind === 'weekly' ? (
          <div className="db-field">
            <label className="db-field__label" htmlFor={`${uid}-time`}>
              触发时刻（HH:mm）
            </label>
            <input
              id={`${uid}-time`}
              className="db-input"
              type="text"
              inputMode="numeric"
              value={timeOfDay}
              placeholder="09:00"
              disabled={busy}
              onChange={(event) => {
                setTimeOfDay(event.target.value);
                if (error) setError(null);
              }}
            />
          </div>
        ) : null}
      </div>
      {kind === 'weekly' ? (
        <fieldset className="db-schedule-weekdays">
          <legend className="db-field__label">星期</legend>
          <div className="db-schedule-weekdays__row">
            {SCHEDULE_WEEKDAY_LABELS.map((label, day) => (
              <label key={label} className="db-checkbox__label db-schedule-weekday">
                <input
                  type="checkbox"
                  checked={weekdays.includes(day)}
                  disabled={busy}
                  onChange={() => toggleWeekday(day)}
                  aria-label={label}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {error ? (
        <p className="db-section__note db-section__note--warn" role="alert">
          {error}
        </p>
      ) : null}
      <div className="db-schedule-form__actions">
        <button
          type="submit"
          className="db-btn db-btn--primary"
          disabled={busy}
          data-action="create-schedule"
        >
          {submitting ? '创建中…' : '创建定时任务'}
        </button>
      </div>
    </form>
  );
}

interface ScheduleItemRowProps {
  item: ScheduleItem;
  disabled: boolean;
  onUpdate: (id: string, patch: SchedulePatch) => void | Promise<void>;
  onRemove: (id: string) => void | Promise<void>;
  onRunNow: (id: string) => void | Promise<void>;
}

function ScheduleItemRow({ item, disabled, onUpdate, onRemove, onRunNow }: ScheduleItemRowProps) {
  const [pending, setPending] = useState<'toggle' | 'run' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = disabled || pending !== null;

  const runAction = async (action: 'toggle' | 'run' | 'remove', task: () => void | Promise<void>) => {
    if (busy) return;
    setPending(action);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(errorDetail(err, '操作失败'));
    } finally {
      setPending(null);
    }
  };

  return (
    <li
      className={cx('db-card', 'db-schedule-item', !item.enabled && 'db-schedule-item--paused')}
      data-schedule-id={item.id}
      data-enabled={item.enabled ? 'true' : 'false'}
    >
      <header className="db-schedule-item__head">
        <div className="db-schedule-item__title-wrap">
          <h4 className="db-schedule-item__title">{item.title}</h4>
          <div className="db-schedule-item__badges">
            <span className="db-badge db-badge--info">{SCHEDULE_MODE_LABELS[item.mode]}</span>
            <span className="db-badge db-badge--muted">{describeSchedule(item)}</span>
            {item.enabled ? (
              <span className="db-badge db-badge--success">已启用</span>
            ) : (
              <span className="db-badge db-badge--warning">已暂停</span>
            )}
          </div>
        </div>
        <div className="db-schedule-item__actions">
          <button
            type="button"
            className="db-btn db-btn--small db-btn--ghost"
            disabled={busy}
            onClick={() => {
              void runAction('run', () => onRunNow(item.id));
            }}
            data-action="run-schedule"
          >
            {pending === 'run' ? '运行中…' : '立即运行'}
          </button>
          <button
            type="button"
            className="db-btn db-btn--small db-btn--ghost"
            disabled={busy}
            onClick={() => {
              void runAction('toggle', () => onUpdate(item.id, { enabled: !item.enabled }));
            }}
            data-action="toggle-schedule"
          >
            {pending === 'toggle' ? '处理中…' : item.enabled ? '暂停' : '启用'}
          </button>
          <button
            type="button"
            className="db-btn db-btn--small db-btn--ghost db-schedule-item__delete"
            disabled={busy}
            onClick={() => {
              void runAction('remove', () => onRemove(item.id));
            }}
            data-action="remove-schedule"
          >
            {pending === 'remove' ? '删除中…' : '删除'}
          </button>
        </div>
      </header>
      <p className="db-schedule-item__prompt">{item.prompt}</p>
      <dl className="db-schedule-item__meta">
        <div>
          <dt>下次触发</dt>
          <dd>{item.enabled ? formatScheduleTimestamp(item.nextRunAt) : '—'}</dd>
        </div>
        <div>
          <dt>上次运行</dt>
          <dd>
            {item.lastRunAt === undefined ? (
              '尚未运行'
            ) : (
              <>
                <span>{formatScheduleTimestamp(item.lastRunAt)}</span>
                {item.lastStatus === 'success' ? (
                  <span className="db-badge db-badge--success db-schedule-item__status">成功</span>
                ) : null}
                {item.lastStatus === 'error' ? (
                  <span className="db-badge db-badge--error db-schedule-item__status">失败</span>
                ) : null}
              </>
            )}
          </dd>
        </div>
      </dl>
      {item.lastStatus === 'error' && item.lastError ? (
        <p className="db-section__note db-section__note--warn">上次错误：{item.lastError}</p>
      ) : null}
      {item.lastStatus === 'success' && item.lastMessage ? (
        <p className="db-section__note">上次结果：{item.lastMessage}</p>
      ) : null}
      {error ? (
        <p className="db-section__note db-section__note--warn" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * 设置页「定时任务」分区：新建定时提醒 / 自动对话，查看、暂停、立即运行或删除已有任务。
 * 仅通过回调与宿主通信，不直接访问 window.deskBuddy。
 */
export function ScheduleSection({
  items,
  disabled = false,
  onCreate,
  onUpdate,
  onRemove,
  onRunNow,
}: ScheduleSectionProps) {
  const list = Array.isArray(items) ? items : [];

  return (
    <div className="db-section db-schedule">
      <header className="db-section__head">
        <h3 className="db-section__title">定时任务</h3>
        <p className="db-section__desc">
          到点后按触发方式提醒或自动发起对话；任务保存在本地，应用重启后继续生效（关闭期间错过的一次性任务会停用并提示）。
        </p>
      </header>

      <ScheduleForm disabled={disabled} onCreate={onCreate} />

      <section className="db-schedule-list" aria-label="定时任务列表">
        <div className="db-section__head-row">
          <h4 className="db-section__subtitle">已有任务（{list.length}）</h4>
        </div>
        {list.length === 0 ? (
          <p className="db-section__note">还没有定时任务。可以在上方创建，也可以直接在对话里让 Sylvie 帮你定一个提醒。</p>
        ) : (
          <ul className="db-schedule-list__items">
            {list.map((item) => (
              <ScheduleItemRow
                key={item.id}
                item={item}
                disabled={disabled}
                onUpdate={onUpdate}
                onRemove={onRemove}
                onRunNow={onRunNow}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

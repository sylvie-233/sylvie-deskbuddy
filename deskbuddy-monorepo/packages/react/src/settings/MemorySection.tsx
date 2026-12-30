import { useId, useState } from 'react';
import type {
  BondState,
  MemoryEntry,
  MemorySaveInput,
} from '@deskbuddy/types';
import { MEMORY_CATEGORY_LABELS, formatDateTime } from '../cards';
import { TrashIcon } from '../icons';
import {
  bondLevelLabel,
  cx,
  joinTags,
  normalizeMemoryEntry,
  splitTags,
} from './shared';

export interface MemorySectionProps {
  entries: MemoryEntry[];
  bond: BondState | null;
  onSave: (input: MemorySaveInput) => void | Promise<void>;
  onForget: (id: string) => void | Promise<void>;
  onClear: () => void | Promise<void>;
  onRomanceChange?: (enabled: boolean) => void | Promise<void>;
}

interface MemoryEntryRowProps {
  entry: MemoryEntry;
  allowPersonalityWrite?: boolean;
  onSave: (input: MemorySaveInput) => void | Promise<void>;
  onForget?: (id: string) => void | Promise<void>;
}

/** 单条记忆：默认展示，点击编辑后展开表单；人格条目需显式编辑并带 allowPersonalityWrite */
function MemoryEntryRow({
  entry,
  allowPersonalityWrite = false,
  onSave,
  onForget,
}: MemoryEntryRowProps) {
  const uid = useId();
  const [editing, setEditing] = useState(false);
  const [contentDraft, setContentDraft] = useState(entry.content);
  const [tagsDraft, setTagsDraft] = useState(joinTags(entry.tags));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startEdit = () => {
    setContentDraft(entry.content);
    setTagsDraft(joinTags(entry.tags));
    setError(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setError(null);
  };

  const handleSave = async () => {
    if (saving) return;
    const content = contentDraft.trim();
    if (content.length === 0) {
      setError('内容不能为空');
      return;
    }
    setSaving(true);
    setError(null);
    const input: MemorySaveInput = {
      id: entry.id,
      category: entry.category,
      content,
      tags: splitTags(tagsDraft),
    };
    if (allowPersonalityWrite) {
      input.allowPersonalityWrite = true;
    }
    try {
      await onSave(input);
      setEditing(false);
    } catch (err) {
      const detail = err instanceof Error && err.message ? `：${err.message}` : '';
      setError(`保存失败${detail}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!onForget || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await onForget(entry.id);
    } catch (err) {
      const detail = err instanceof Error && err.message ? `：${err.message}` : '';
      setError(`删除失败${detail}`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <li className="db-memory__item" data-category={entry.category}>
      <div className="db-memory__item-head">
        <div className="db-memory__item-badges">
          <span className={cx('db-badge', `db-badge--memory-${entry.category}`)}>
            {MEMORY_CATEGORY_LABELS[entry.category] ?? entry.category}
          </span>
          {allowPersonalityWrite ? (
            <span className="db-badge db-badge--muted">{editing ? '编辑中' : '只读'}</span>
          ) : null}
        </div>
        <div className="db-memory__item-actions">
          {!editing ? (
            <button
              type="button"
              className="db-btn db-btn--small db-btn--ghost"
              onClick={startEdit}
            >
              {allowPersonalityWrite ? '编辑人格' : '编辑'}
            </button>
          ) : null}
          {!editing && onForget ? (
            <button
              type="button"
              className="db-btn db-btn--small db-btn--ghost db-memory__delete"
              onClick={() => {
                void handleDelete();
              }}
              disabled={deleting}
            >
              <TrashIcon size={13} />
              <span>{deleting ? '删除中…' : '删除'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {editing ? (
        <div className="db-memory__edit">
          {allowPersonalityWrite ? (
            <p className="db-section__note">
              此修改仅写入人格设定（allowPersonalityWrite），不会通过对话或插件自动改写。
            </p>
          ) : null}
          <div className="db-field">
            <label className="db-field__label" htmlFor={`${uid}-content`}>
              内容
            </label>
            <textarea
              id={`${uid}-content`}
              name="memoryContent"
              className="db-textarea"
              rows={3}
              value={contentDraft}
              onChange={(event) => setContentDraft(event.target.value)}
            />
          </div>
          <div className="db-field">
            <label className="db-field__label" htmlFor={`${uid}-tags`}>
              标签（逗号分隔）
            </label>
            <input
              id={`${uid}-tags`}
              name="memoryTags"
              className="db-input"
              type="text"
              value={tagsDraft}
              onChange={(event) => setTagsDraft(event.target.value)}
              placeholder="例如：写作, 回答风格"
            />
          </div>
          <div className="db-memory__edit-actions">
            <button
              type="button"
              className="db-btn db-btn--small db-btn--primary"
              onClick={() => {
                void handleSave();
              }}
              disabled={saving}
            >
              {saving ? '保存中…' : allowPersonalityWrite ? '保存人格设定' : '保存修改'}
            </button>
            <button
              type="button"
              className="db-btn db-btn--small db-btn--ghost"
              onClick={cancelEdit}
              disabled={saving}
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="db-memory__content">{entry.content}</p>
          {entry.tags.length > 0 ? (
            <div className="db-memory__tags">
              {entry.tags.map((tag, index) => (
                <span className="db-chip" key={`${tag}-${index}`}>
                  #{tag}
                </span>
              ))}
            </div>
          ) : null}
        </>
      )}

      <div className="db-memory__meta">
        <span>创建于 {formatDateTime(entry.createdAt)}</span>
        <span aria-hidden="true">·</span>
        <span>更新于 {formatDateTime(entry.updatedAt)}</span>
      </div>

      {error ? (
        <p className="db-memory__error" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/** 记忆管理分区：人格设定手动维护、偏好/事实增删改、关系与恋爱向开关 */
export function MemorySection({
  entries,
  bond,
  onSave,
  onForget,
  onClear,
  onRomanceChange,
}: MemorySectionProps) {
  const uid = useId();
  const rawEntries = Array.isArray(entries) ? entries : [];
  const safeEntries = rawEntries
    .filter((item): item is MemoryEntry => Boolean(item && typeof item === 'object'))
    .map((item, index) => normalizeMemoryEntry(item, index));

  const personalityEntries = safeEntries.filter((entry) => entry.category === 'personality');
  const preferenceEntries = safeEntries.filter((entry) => entry.category === 'preference');
  const factEntries = safeEntries.filter((entry) => entry.category === 'fact');
  const editableCount = preferenceEntries.length + factEntries.length;

  const [addCategory, setAddCategory] = useState<'preference' | 'fact'>('preference');
  const [addContent, setAddContent] = useState('');
  const [addTags, setAddTags] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const [romancePending, setRomancePending] = useState(false);
  const [romanceError, setRomanceError] = useState<string | null>(null);

  const safeBond = bond && typeof bond === 'object' ? bond : null;
  const bondScore =
    safeBond && typeof safeBond.score === 'number' && Number.isFinite(safeBond.score)
      ? Math.min(100, Math.max(0, Math.round(safeBond.score)))
      : 0;
  const interactions =
    safeBond && typeof safeBond.interactions === 'number' && Number.isFinite(safeBond.interactions)
      ? Math.max(0, Math.floor(safeBond.interactions))
      : 0;
  const levelLabel = safeBond ? bondLevelLabel(safeBond.level) : '陌生';
  const romanceEnabled = safeBond?.romanceEnabled === true;
  const romanceDisabled = !onRomanceChange || romancePending || !safeBond;

  const handleAdd = async () => {
    if (adding) return;
    const content = addContent.trim();
    if (content.length === 0) {
      setAddError('请填写记忆内容');
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      await onSave({
        category: addCategory,
        content,
        tags: splitTags(addTags),
      });
      setAddContent('');
      setAddTags('');
    } catch (err) {
      const detail = err instanceof Error && err.message ? `：${err.message}` : '';
      setAddError(`添加失败${detail}`);
    } finally {
      setAdding(false);
    }
  };

  const handleClear = async () => {
    if (clearing) return;
    setClearing(true);
    setClearError(null);
    try {
      await onClear();
      setConfirmClear(false);
    } catch (err) {
      const detail = err instanceof Error && err.message ? `：${err.message}` : '';
      setClearError(`清空失败${detail}`);
    } finally {
      setClearing(false);
    }
  };

  const handleRomance = async (enabled: boolean) => {
    if (!onRomanceChange || romancePending) return;
    setRomancePending(true);
    setRomanceError(null);
    try {
      await onRomanceChange(enabled);
    } catch (err) {
      const detail = err instanceof Error && err.message ? `：${err.message}` : '';
      setRomanceError(`切换恋爱向开关失败${detail}`);
    } finally {
      setRomancePending(false);
    }
  };

  return (
    <section className="db-section db-memory" data-section="memory" aria-label="记忆管理">
      <div className="db-section__head">
        <h3 className="db-section__title">记忆管理</h3>
        <p className="db-section__desc">
          查看和管理本地记忆：人格设定只读，仅可手动维护；用户偏好与事实约定可编辑或删除。
        </p>
      </div>

      <div className="db-memory__bond">
        <div className="db-memory__bond-head">
          <h4 className="db-memory__group-title">关系与陪伴</h4>
          <span className="db-badge db-badge--level">{levelLabel}</span>
        </div>
        {safeBond ? (
          <>
            <div className="db-memory__bond-stats">
              <span>熟悉度 {bondScore} / 100</span>
              <span>累计互动 {interactions} 次</span>
            </div>
            <div
              className="db-progress"
              role="progressbar"
              aria-label="关系熟悉度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={bondScore}
            >
              <div className="db-progress__bar" style={{ width: `${bondScore}%` }} />
            </div>
            <div className="db-memory__bond-dates">
              <span>相遇于 {formatDateTime(safeBond.metAt)}</span>
              <span aria-hidden="true">·</span>
              <span>最近活跃 {formatDateTime(safeBond.lastActiveAt)}</span>
            </div>
          </>
        ) : (
          <p className="db-empty db-empty--inline">暂无关系数据</p>
        )}

        <div className="db-memory__romance">
          <label className="db-switch">
            <input
              type="checkbox"
              name="romanceEnabled"
              checked={romanceEnabled}
              disabled={romanceDisabled}
              onChange={(event) => {
                void handleRomance(event.target.checked);
              }}
            />
            <span className="db-switch__track" aria-hidden="true">
              <span className="db-switch__thumb" />
            </span>
            <span className="db-switch__label">
              <span className="db-switch__title">恋爱向附加表达（默认关闭）</span>
              <span className="db-switch__desc">
                开启后仅在高关系阶段叠加亲昵表达，不影响主线演出。
              </span>
            </span>
          </label>
          <p className="db-section__note">
            默认关闭；开启后受高阶段门槛与内容红线约束，关闭即完全回到主线演出。
          </p>
          <p className="db-section__note db-section__note--warn">
            内容红线：保持健康向，不做露骨/色情描写，不带入奴隶、创伤、从属背景，不设计强迫或屈辱向互动。
          </p>
          {!onRomanceChange ? (
            <p className="db-section__note">当前环境未提供恋爱向开关回调，开关暂不可用。</p>
          ) : null}
          {romanceError ? (
            <p className="db-memory__error" role="alert">
              {romanceError}
            </p>
          ) : null}
        </div>
      </div>

      <div className="db-memory__group">
        <div className="db-memory__group-head">
          <h4 className="db-memory__group-title">人格设定（手动维护）</h4>
          <span className="db-badge db-badge--muted">只读</span>
        </div>
        <p className="db-section__note">
          人格设定只读，仅可在此手动修改，对话与插件无法改写。
        </p>
        {personalityEntries.length === 0 ? (
          <p className="db-empty db-empty--inline">暂无性格设定条目</p>
        ) : (
          <ul className="db-memory__list">
            {personalityEntries.map((entry) => (
              <MemoryEntryRow
                key={entry.id}
                entry={entry}
                allowPersonalityWrite
                onSave={onSave}
              />
            ))}
          </ul>
        )}
      </div>

      <div className="db-memory__group">
        <div className="db-memory__group-head">
          <h4 className="db-memory__group-title">用户偏好</h4>
          <span className="db-card__count">共 {preferenceEntries.length} 条</span>
        </div>
        {preferenceEntries.length === 0 ? (
          <p className="db-empty db-empty--inline">暂无偏好记忆</p>
        ) : (
          <ul className="db-memory__list">
            {preferenceEntries.map((entry) => (
              <MemoryEntryRow
                key={entry.id}
                entry={entry}
                onSave={onSave}
                onForget={onForget}
              />
            ))}
          </ul>
        )}
      </div>

      <div className="db-memory__group">
        <div className="db-memory__group-head">
          <h4 className="db-memory__group-title">事实约定</h4>
          <span className="db-card__count">共 {factEntries.length} 条</span>
        </div>
        {factEntries.length === 0 ? (
          <p className="db-empty db-empty--inline">暂无事实记忆</p>
        ) : (
          <ul className="db-memory__list">
            {factEntries.map((entry) => (
              <MemoryEntryRow
                key={entry.id}
                entry={entry}
                onSave={onSave}
                onForget={onForget}
              />
            ))}
          </ul>
        )}
      </div>

      <form
        className="db-memory__add"
        onSubmit={(event) => {
          event.preventDefault();
          void handleAdd();
        }}
      >
        <h4 className="db-memory__group-title">添加记忆</h4>
        <div className="db-section__grid">
          <div className="db-field">
            <label className="db-field__label" htmlFor={`${uid}-add-category`}>
              分类
            </label>
            <select
              id={`${uid}-add-category`}
              name="memoryCategory"
              className="db-select"
              value={addCategory}
              onChange={(event) =>
                setAddCategory(event.target.value === 'fact' ? 'fact' : 'preference')
              }
            >
              <option value="preference">用户偏好</option>
              <option value="fact">事实约定</option>
            </select>
          </div>
          <div className="db-field db-field--full">
            <label className="db-field__label" htmlFor={`${uid}-add-content`}>
              内容
            </label>
            <textarea
              id={`${uid}-add-content`}
              name="memoryContent"
              className="db-textarea"
              rows={3}
              value={addContent}
              onChange={(event) => setAddContent(event.target.value)}
              placeholder="例如：偏好简洁、先给结论的回答方式"
            />
          </div>
          <div className="db-field db-field--full">
            <label className="db-field__label" htmlFor={`${uid}-add-tags`}>
              标签（逗号分隔）
            </label>
            <input
              id={`${uid}-add-tags`}
              name="memoryTags"
              className="db-input"
              type="text"
              value={addTags}
              onChange={(event) => setAddTags(event.target.value)}
              placeholder="例如：写作, 回答风格"
            />
          </div>
        </div>
        {addError ? (
          <p className="db-memory__error" role="alert">
            {addError}
          </p>
        ) : null}
        <div className="db-memory__add-actions">
          <button type="submit" className="db-btn db-btn--primary db-btn--small" disabled={adding}>
            {adding ? '添加中…' : '添加记忆'}
          </button>
          <span className="db-section__note">
            人格设定请在上方手动编辑，不通过此处添加。
          </span>
        </div>
      </form>

      <div className="db-memory__danger">
        <div className="db-memory__danger-text">
          <h4 className="db-memory__group-title">清空非人格记忆</h4>
          <p className="db-section__note">
            将删除全部用户偏好与事实约定条目，人格设定不受影响；此操作不可恢复。
          </p>
        </div>
        {confirmClear ? (
          <div className="db-memory__confirm" role="alertdialog" aria-label="确认清空非人格记忆">
            <span className="db-memory__confirm-text">确认清空所有非人格记忆吗？</span>
            <div className="db-memory__confirm-actions">
              <button
                type="button"
                className="db-btn db-btn--small db-btn--danger"
                onClick={() => {
                  void handleClear();
                }}
                disabled={clearing}
              >
                {clearing ? '清空中…' : '确认清空'}
              </button>
              <button
                type="button"
                className="db-btn db-btn--small db-btn--ghost"
                onClick={() => setConfirmClear(false)}
                disabled={clearing}
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="db-btn db-btn--small db-btn--danger"
            onClick={() => {
              setClearError(null);
              setConfirmClear(true);
            }}
            disabled={editableCount === 0}
          >
            <TrashIcon size={14} />
            <span>清空非人格记忆</span>
          </button>
        )}
        {clearError ? (
          <p className="db-memory__error" role="alert">
            {clearError}
          </p>
        ) : null}
      </div>
    </section>
  );
}

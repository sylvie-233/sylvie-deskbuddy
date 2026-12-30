'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AffinityLevel, LineTemplate, MoodLabel, PerformanceEvent } from '@deskbuddy/types';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  EMOTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PERFORMANCE_EVENTS,
  PLACEHOLDER_DOCS,
  addLineTemplate,
  buildLineTemplate,
  groupTemplates,
  removeLineTemplate,
  renderLineTemplate,
  updateLineTemplate,
  validatePlaceholders,
} from '../../lib';
import type { EditorProject, ValidationIssue } from '../../lib';
import { useEditorStore } from '../../store/editorStore';
import {
  displayScopedPath,
  findDuplicateTemplates,
  flattenTemplateGroups,
  insertPlaceholderAt,
  issuesForTemplate,
  lineTemplateReferenceCandidates,
  splitPlaceholderSegments,
  truncateText,
} from './performanceHelpers';
import type { PlaceholderSegment } from './performanceHelpers';

export interface LineTemplatePanelProps {
  /** 从引用候选跳转到候选池 */
  onOpenCandidate?: (candidateId: string) => void;
}

const LINE_FALLBACK_NOTE = '高阶段无匹配时回退到低阶段模板（由模拟器验证）';

const SAMPLE_VARS: Record<string, string | number> = {
  name: 'Sylvie',
  query: '今天的计划',
  fileName: 'report.pdf',
  count: 3,
};

function templateSignature(template: { eventType: PerformanceEvent; mood: MoodLabel; minLevel: AffinityLevel; text: string }): string {
  return `${template.eventType}|${template.mood}|${template.minLevel}|${template.text.trim()}`;
}

function renderSegments(segments: readonly PlaceholderSegment[]) {
  return segments.map((segment, index) => {
    if (segment.kind === 'text') return <span key={`t-${index}`}>{segment.text}</span>;
    return (
      <span
        key={`p-${index}`}
        className={segment.kind === 'known' ? 'line-ph line-ph-known' : 'line-ph line-ph-unknown'}
        title={
          segment.kind === 'known'
            ? `已定义占位符 ${segment.text}`
            : `未定义占位符 ${segment.text}（校验会报错）`
        }
      >
        {segment.text}
      </span>
    );
  });
}

interface TemplateEditorProps {
  project: EditorProject;
  issues: readonly ValidationIssue[];
  template?: LineTemplate;
  isNew: boolean;
  updateProject: (updater: (project: EditorProject) => EditorProject) => void;
  onSaved: (templateId: string) => void;
  onDeleted: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onOpenCandidate?: (candidateId: string) => void;
}

interface TemplateDraft {
  id: string;
  eventType: PerformanceEvent;
  mood: MoodLabel;
  minLevel: AffinityLevel;
  text: string;
}

function fieldsEqual(a: Pick<TemplateDraft, 'eventType' | 'mood' | 'minLevel' | 'text'>, b: Pick<TemplateDraft, 'eventType' | 'mood' | 'minLevel' | 'text'>): boolean {
  return a.eventType === b.eventType && a.mood === b.mood && a.minLevel === b.minLevel && a.text === b.text;
}

function TemplateEditor({
  project,
  issues,
  template,
  isNew,
  updateProject,
  onSaved,
  onDeleted,
  onDirtyChange,
  onOpenCandidate,
}: TemplateEditorProps) {
  const initialDraft: TemplateDraft = useMemo(
    () => ({
      id: template?.id ?? '',
      eventType: template?.eventType ?? 'success',
      mood: template?.mood ?? 'neutral',
      minLevel: template?.minLevel ?? 'stranger',
      text: template?.text ?? '',
    }),
    [template],
  );

  const [draft, setDraft] = useState<TemplateDraft>(initialDraft);
  const [baseline, setBaseline] = useState(initialDraft);
  const [selectionRange, setSelectionRange] = useState<{ start: number; end: number } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCursorRef = useRef<number | null>(null);

  const dirty = isNew || !fieldsEqual(draft, baseline);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange(false);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    const pending = pendingCursorRef.current;
    if (pending === null) return;
    pendingCursorRef.current = null;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(pending, pending);
    setSelectionRange({ start: pending, end: pending });
  }, [draft.text]);

  const patchDraft = (changes: Partial<TemplateDraft>) => {
    setDraft((prev) => ({ ...prev, ...changes }));
  };

  const handleInsertPlaceholder = (name: string) => {
    const start = selectionRange?.start ?? draft.text.length;
    const end = selectionRange?.end ?? draft.text.length;
    const result = insertPlaceholderAt(draft.text, name, start, end);
    pendingCursorRef.current = result.cursor;
    patchDraft({ text: result.text });
  };

  const placeholderValidation = validatePlaceholders(draft.text);
  const textIsBlank = draft.text.trim().length === 0;
  const trimmedId = draft.id.trim();
  const idDuplicate =
    isNew && trimmedId.length > 0 && project.lineTemplates.some((item) => item.id === trimmedId);
  const duplicateTemplates = findDuplicateTemplates(
    project,
    {
      eventType: draft.eventType,
      mood: draft.mood,
      minLevel: draft.minLevel,
      text: draft.text,
    },
    isNew ? undefined : template?.id,
  );
  const canSave = placeholderValidation.unknown.length === 0 && !idDuplicate && !textIsBlank;
  const errors: string[] = [];
  if (textIsBlank) {
    errors.push('台词文本不能为空：会触发 LINE_TEMPLATE_EMPTY_TEXT 错误并阻断导出');
  }
  if (placeholderValidation.unknown.length > 0) {
    errors.push(
      `存在未知占位符：${placeholderValidation.unknown.map((name) => `{${name}}`).join('、')}；可用占位符仅 ${PLACEHOLDER_DOCS.map((doc) => doc.name).join(' / ')}`,
    );
  }
  if (idDuplicate) errors.push(`模板 id「${trimmedId}」已存在，请更换或留空自动生成`);

  const handleSave = () => {
    if (!canSave) return;
    const nextFields = {
      eventType: draft.eventType,
      mood: draft.mood,
      minLevel: draft.minLevel,
      text: draft.text,
    };
    if (isNew || !template) {
      let savedId = '';
      updateProject((current) => {
        const built = buildLineTemplate(current, { ...nextFields, id: trimmedId });
        savedId = built.id;
        return addLineTemplate(current, { ...built });
      });
      if (savedId.length > 0) onSaved(savedId);
      return;
    }
    const targetId = template.id;
    updateProject((current) => updateLineTemplate(current, targetId, nextFields));
    setBaseline({ ...draft, id: targetId });
    onSaved(targetId);
  };

  const handleDelete = () => {
    if (!template) return;
    const references = lineTemplateReferenceCandidates(project, template.id);
    if (typeof window !== 'undefined') {
      const refText =
        references.length > 0
          ? `当前有 ${references.length} 个候选引用该模板，删除后候选绑定不会自动清空，会产生悬空引用（校验器会报错）。`
          : '当前没有候选引用该模板。';
      const confirmed = window.confirm(`确定删除台词模板「${template.id}」吗？${refText}`);
      if (!confirmed) return;
    }
    updateProject((current) => removeLineTemplate(current, template.id));
    onDeleted();
  };

  const handleDuplicate = () => {
    if (isNew || !template) return;
    if (dirty && typeof window !== 'undefined') {
      const confirmed = window.confirm('将按当前表单内容复制为新模板并切换到副本，未保存的修改会带入副本，确定继续吗？');
      if (!confirmed) return;
    }
    let copyId = '';
    updateProject((current) => {
      const copy = buildLineTemplate(current, {
        eventType: draft.eventType,
        mood: draft.mood,
        minLevel: draft.minLevel,
        text: draft.text,
        id: '',
      });
      copyId = copy.id;
      return addLineTemplate(current, { ...copy });
    });
    if (copyId.length > 0) onSaved(copyId);
  };

  const templateIssues = template ? issuesForTemplate(issues, project, template.id) : [];
  const referencingCandidates = template ? lineTemplateReferenceCandidates(project, template.id) : [];
  const segments = splitPlaceholderSegments(draft.text);
  const renderedSample = renderLineTemplate(draft.text, SAMPLE_VARS);
  const idInputValue = isNew ? draft.id : (template?.id ?? '');
  const heading = isNew ? '新增台词模板' : `编辑台词模板`;

  return (
    <div className="line-editor-inner">
      <header className="line-editor-head">
        <div>
          <h3 className="perf-card-title">
            {heading}{' '}
            {isNew ? (
              <span className="badge badge-accent">未保存</span>
            ) : dirty ? (
              <span className="badge badge-warn">有未保存修改</span>
            ) : (
              <span className="badge badge-ok">已同步</span>
            )}
          </h3>
          <p className="hint">
            模板按「事件 × 心情 × 最低关系阶段」分组；{LINE_FALLBACK_NOTE}。保存后立即写入工程并重新校验。
          </p>
        </div>
        <div className="line-editor-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={handleSave} disabled={!canSave}>
            保存
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleDuplicate}
            disabled={isNew || !template}
            title={isNew ? '请先保存后再复制' : '以当前表单内容复制为新模板'}
          >
            复制
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={handleDelete}
            disabled={isNew || !template}
          >
            删除
          </button>
        </div>
      </header>

      <div className="perf-section">
        <h4 className="prop-section-title">分组与 ID</h4>
        <div className="perf-form-grid">
          <label className="perf-field">
            <span className="field-label">模板 ID（id）{isNew ? '（可选，留空自动生成）' : '：只读'}</span>
            <input
              className="input input-sm mono"
              value={idInputValue}
              readOnly={!isNew}
              placeholder={isNew ? '留空自动生成，如 line_1' : undefined}
              spellCheck={false}
              onChange={(event) => {
                if (isNew) patchDraft({ id: event.target.value });
              }}
            />
            {isNew ? (
              <span className="hint">id 在工程内必须唯一；保存后不可修改。留空将自动生成 line_N。</span>
            ) : (
              <span className="hint">编辑时 id 只读，避免破坏候选引用。</span>
            )}
          </label>
          <label className="perf-field">
            <span className="field-label">事件类型（eventType）</span>
            <select
              className="select select-sm"
              value={draft.eventType}
              onChange={(event) => patchDraft({ eventType: event.target.value as PerformanceEvent })}
            >
              {PERFORMANCE_EVENTS.map((event) => (
                <option key={event} value={event}>
                  {EVENT_LABEL_TEXT[event]}（{event}）
                </option>
              ))}
            </select>
          </label>
          <label className="perf-field">
            <span className="field-label">心情（mood）</span>
            <select
              className="select select-sm"
              value={draft.mood}
              onChange={(event) => patchDraft({ mood: event.target.value as MoodLabel })}
            >
              {MOOD_LABELS.map((mood) => (
                <option key={mood} value={mood}>
                  {MOOD_LABEL_TEXT[mood]}（{mood}）
                </option>
              ))}
            </select>
          </label>
          <label className="perf-field">
            <span className="field-label">最低关系阶段（minLevel）</span>
            <select
              className="select select-sm"
              value={draft.minLevel}
              onChange={(event) => patchDraft({ minLevel: event.target.value as AffinityLevel })}
            >
              {AFFINITY_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {LEVEL_LABEL_TEXT[level]}（{level}）
                </option>
              ))}
            </select>
            <span className="hint">阶段越高，低阶段模板仍可被回退使用。</span>
          </label>
        </div>
      </div>

      <div className="perf-section">
        <h4 className="prop-section-title">台词文本与占位符</h4>
        <div className="line-ph-bar" role="group" aria-label="插入占位符">
          <span className="field-label">在光标处插入：</span>
          {PLACEHOLDER_DOCS.map((doc) => (
            <button
              key={doc.name}
              type="button"
              className="line-ph-btn"
              title={doc.description}
              onClick={() => handleInsertPlaceholder(doc.name)}
            >
              {`{${doc.name}}`}
            </button>
          ))}
        </div>
        <textarea
          ref={textareaRef}
          className="input line-textarea"
          rows={4}
          value={draft.text}
          onChange={(event) => {
            const el = event.currentTarget;
            setSelectionRange({ start: el.selectionStart, end: el.selectionEnd });
            patchDraft({ text: el.value });
          }}
          onSelect={(event) => {
            setSelectionRange({
              start: event.currentTarget.selectionStart,
              end: event.currentTarget.selectionEnd,
            });
          }}
          onClick={(event) => {
            setSelectionRange({
              start: event.currentTarget.selectionStart,
              end: event.currentTarget.selectionEnd,
            });
          }}
          onKeyUp={(event) => {
            setSelectionRange({
              start: event.currentTarget.selectionStart,
              end: event.currentTarget.selectionEnd,
            });
          }}
          placeholder="输入台词，可使用下方占位符，例如：{name} 找到了 {count} 条相关内容～"
          spellCheck={false}
          aria-label="台词模板文本"
        />
        <div className="line-cursor-note hint">
          {selectionRange
            ? `光标位置：${selectionRange.start}${selectionRange.end !== selectionRange.start ? ` ~ ${selectionRange.end}` : ''}`
            : '尚未在文本框中定位光标：插入占位符将追加到末尾。'}
        </div>

        <div className="line-preview-box">
          <div className="field-label">占位符高亮预览</div>
          <div className="line-preview-text">
            {draft.text.length === 0 ? (
              <span className="perf-muted">（文本为空）</span>
            ) : (
              renderSegments(segments)
            )}
          </div>
          <div className="hint">
            绿色 = 已定义占位符，红色 = 未定义占位符；保存按钮会被未定义占位符或空文本阻止，校验器亦会报错。
          </div>
        </div>

        <div className="line-preview-box">
          <div className="field-label">示例渲染（模拟变量）</div>
          <div className="line-preview-rendered">
            {textIsBlank ? <span className="perf-muted">（文本为空：校验会报错并阻断导出）</span> : renderedSample}
          </div>
          <div className="hint">
            示例变量：{Object.entries(SAMPLE_VARS).map(([key, value]) => `{${key}} = ${String(value)}`).join('，')}
          </div>
        </div>

        {placeholderValidation.valid.length > 0 ? (
          <p className="ok-note">
            已识别占位符：{placeholderValidation.valid.map((name) => `{${name}}`).join('、')}
          </p>
        ) : null}
        {errors.length > 0 ? (
          <ul className="perf-issue-list">
            {errors.map((message) => (
              <li key={message} className="perf-issue perf-issue-error">
                <span className="badge badge-error">错误</span>
                <span className="perf-issue-message">{message}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {duplicateTemplates.length > 0 ? (
          <div className="line-dup-warning" role="status">
            <span className="badge badge-warn">同组文本重复</span>
            <span>
              同一分组（{EVENT_LABEL_TEXT[draft.eventType]} × {MOOD_LABEL_TEXT[draft.mood]} ×{' '}
              {LEVEL_LABEL_TEXT[draft.minLevel]}）内已有相同文本：
              {duplicateTemplates.map((item) => item.id).join('、')}。仅为提示，不阻止保存。
            </span>
          </div>
        ) : null}
      </div>

      {template ? (
        <div className="perf-section">
          <h4 className="prop-section-title">
            引用该模板的候选
            <span className={referencingCandidates.length > 0 ? 'badge badge-info' : 'badge badge-muted'}>
              {referencingCandidates.length} 个
            </span>
          </h4>
          {referencingCandidates.length === 0 ? (
            <p className="hint">暂无候选绑定该模板；在候选池的属性面板中选择本模板后才会被模拟选中。</p>
          ) : (
            <ul className="line-ref-list">
              {referencingCandidates.map((candidate) => (
                <li key={candidate.id}>
                  {onOpenCandidate ? (
                    <button
                      type="button"
                      className="link-btn mono line-ref-link"
                      onClick={() => onOpenCandidate(candidate.id)}
                      title="跳转到候选池编辑该候选"
                    >
                      {candidate.id}
                    </button>
                  ) : (
                    <code className="mono">{candidate.id}</code>
                  )}
                  <span className="perf-chip perf-chip-event">{EVENT_LABEL_TEXT[candidate.event]}</span>
                  <span className="hint">
                    {ACTION_LABEL_TEXT[candidate.action] ?? candidate.action} →{' '}
                    {EMOTION_LABEL_TEXT[candidate.emotion] ?? candidate.emotion} · 最低阶段{' '}
                    {LEVEL_LABEL_TEXT[candidate.minLevel]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {template ? (
        <div className="perf-section">
          <h4 className="prop-section-title">
            实时校验
            <span className={templateIssues.length > 0 ? 'badge badge-warn' : 'badge badge-ok'}>
              {templateIssues.length} 项
            </span>
          </h4>
          {templateIssues.length === 0 ? (
            <p className="ok-note">该模板当前没有校验问题。</p>
          ) : (
            <ul className="perf-issue-list">
              {templateIssues.map((issue, index) => (
                <li
                  key={`${issue.code}-${issue.path ?? ''}-${index}`}
                  className={`perf-issue perf-issue-${issue.severity}`}
                >
                  <span className={issue.severity === 'error' ? 'badge badge-error' : 'badge badge-warn'}>
                    {issue.severity === 'error' ? '错误' : '告警'}
                  </span>
                  <span className="perf-issue-message">{issue.message}</span>
                  <span className="perf-issue-meta">
                    <code>{issue.code}</code>
                    {issue.path ? (
                      <span>
                        {' '}
                        · {displayScopedPath(issue.path, 'template', project, template.id)}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 台词模板面板：按「事件 × 心情 × 最低阶段」分组展示模板，
 * 支持筛选、草稿式新增/编辑/保存/删除/复制、光标处插入占位符与实时校验。
 */
export default function LineTemplatePanel({ onOpenCandidate }: LineTemplatePanelProps) {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const issues = useEditorStore((state) => state.validationIssues);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);

  const selectionTemplateId =
    selection.kind === 'template' && selection.id ? selection.id : null;
  const [activeId, setActiveId] = useState<string | 'new' | null>(selectionTemplateId);
  const [eventFilter, setEventFilter] = useState<PerformanceEvent | 'all'>('all');
  const [moodFilter, setMoodFilter] = useState<MoodLabel | 'all'>('all');
  const [levelFilter, setLevelFilter] = useState<AffinityLevel | 'all'>('all');
  const [search, setSearch] = useState('');
  const dirtyRef = useRef(false);

  const handleDirtyChange = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);

  useEffect(() => {
    if (selection.kind === 'template' && selection.id && selection.id !== activeId) {
      if (!dirtyRef.current) setActiveId(selection.id);
    }
  }, [selection, activeId]);

  useEffect(() => {
    if (activeId === null || activeId === 'new') return;
    if (!project.lineTemplates.some((template) => template.id === activeId) && !dirtyRef.current) {
      setActiveId(null);
    }
  }, [project.lineTemplates, activeId]);

  const groups = useMemo(
    () =>
      flattenTemplateGroups(
        groupTemplates(project.lineTemplates, {
          event: eventFilter === 'all' ? undefined : eventFilter,
          mood: moodFilter === 'all' ? undefined : moodFilter,
          minLevel: levelFilter === 'all' ? undefined : levelFilter,
          search,
        }),
      ),
    [project.lineTemplates, eventFilter, moodFilter, levelFilter, search],
  );

  const filteredTemplates = useMemo(
    () =>
      project.lineTemplates.filter((template) => {
        if (eventFilter !== 'all' && template.eventType !== eventFilter) return false;
        if (moodFilter !== 'all' && template.mood !== moodFilter) return false;
        if (levelFilter !== 'all' && template.minLevel !== levelFilter) return false;
        const query = search.trim().toLowerCase();
        if (query.length === 0) return true;
        return [template.id, template.eventType, template.mood, template.minLevel, template.text, ...(template.tags ?? [])]
          .join('\n')
          .toLowerCase()
          .includes(query);
      }),
    [project.lineTemplates, eventFilter, moodFilter, levelFilter, search],
  );

  const duplicateCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const template of project.lineTemplates) {
      if (template.text.trim().length === 0) continue;
      const key = templateSignature(template);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [project.lineTemplates]);

  const referenceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const candidate of project.candidates) {
      const templateId = candidate.lineTemplateId?.trim();
      if (!templateId) continue;
      counts.set(templateId, (counts.get(templateId) ?? 0) + 1);
    }
    return counts;
  }, [project.candidates]);

  const activeTemplate =
    activeId && activeId !== 'new'
      ? project.lineTemplates.find((template) => template.id === activeId)
      : undefined;
  const isNew = activeId === 'new';
  const hasActiveFilter =
    eventFilter !== 'all' || moodFilter !== 'all' || levelFilter !== 'all' || search.trim().length > 0;

  const confirmDiscard = (): boolean => {
    if (!dirtyRef.current) return true;
    if (typeof window === 'undefined') return true;
    return window.confirm('当前台词模板有未保存的修改（或为未保存的新模板），确定放弃并继续吗？');
  };

  const resetFilters = () => {
    setEventFilter('all');
    setMoodFilter('all');
    setLevelFilter('all');
    setSearch('');
  };

  const handleSelect = (templateId: string) => {
    if (templateId === activeId) return;
    if (!confirmDiscard()) return;
    dirtyRef.current = false;
    setActiveId(templateId);
    select({ kind: 'template', id: templateId });
  };

  const handleCreate = () => {
    if (activeId === 'new') return;
    if (!confirmDiscard()) return;
    dirtyRef.current = false;
    setActiveId('new');
    select({ kind: null, id: null });
  };

  const handleSaved = useCallback(
    (templateId: string) => {
      dirtyRef.current = false;
      setActiveId(templateId);
      select({ kind: 'template', id: templateId });
    },
    [select],
  );

  const handleDeleted = useCallback(() => {
    dirtyRef.current = false;
    setActiveId(null);
    select({ kind: null, id: null });
  }, [select]);

  const handleQuickDuplicate = (template: LineTemplate) => {
    if (!confirmDiscard()) return;
    let copyId = '';
    updateProject((current) => {
      const copy = buildLineTemplate(current, {
        eventType: template.eventType,
        mood: template.mood,
        minLevel: template.minLevel,
        text: template.text,
        id: '',
      });
      copyId = copy.id;
      return addLineTemplate(current, { ...copy });
    });
    if (copyId.length > 0) {
      dirtyRef.current = false;
      setActiveId(copyId);
      select({ kind: 'template', id: copyId });
    }
  };

  const editorKey = activeId === 'new' ? 'new' : (activeTemplate?.id ?? 'none');

  return (
    <div className="line-layout">
      <div className="line-toolbar perf-card">
        <div className="line-filters">
          <label className="perf-field">
            <span className="field-label">事件类型</span>
            <select
              className="select select-sm"
              value={eventFilter}
              onChange={(event) => setEventFilter(event.target.value as PerformanceEvent | 'all')}
            >
              <option value="all">全部事件</option>
              {PERFORMANCE_EVENTS.map((event) => (
                <option key={event} value={event}>
                  {EVENT_LABEL_TEXT[event]}（{event}）
                </option>
              ))}
            </select>
          </label>
          <label className="perf-field">
            <span className="field-label">心情</span>
            <select
              className="select select-sm"
              value={moodFilter}
              onChange={(event) => setMoodFilter(event.target.value as MoodLabel | 'all')}
            >
              <option value="all">全部心情</option>
              {MOOD_LABELS.map((mood) => (
                <option key={mood} value={mood}>
                  {MOOD_LABEL_TEXT[mood]}（{mood}）
                </option>
              ))}
            </select>
          </label>
          <label className="perf-field">
            <span className="field-label">最低关系阶段</span>
            <select
              className="select select-sm"
              value={levelFilter}
              onChange={(event) => setLevelFilter(event.target.value as AffinityLevel | 'all')}
            >
              <option value="all">全部阶段</option>
              {AFFINITY_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {LEVEL_LABEL_TEXT[level]}（{level}）
                </option>
              ))}
            </select>
          </label>
          <label className="perf-field line-search-field">
            <span className="field-label">搜索</span>
            <input
              className="input input-sm"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="id / 文本 / 占位符"
              aria-label="搜索台词模板"
              spellCheck={false}
            />
          </label>
          <div className="line-filter-actions">
            <button type="button" className="btn btn-sm btn-ghost" onClick={resetFilters} disabled={!hasActiveFilter}>
              重置筛选
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleCreate}>
              新增模板
            </button>
          </div>
        </div>
        <div className="line-toolbar-note">
          <span>
            命中 <strong>{filteredTemplates.length}</strong> / {project.lineTemplates.length} 条模板 · {groups.length} 个分组
          </span>
          <span className="line-fallback-note">回退规则：{LINE_FALLBACK_NOTE}</span>
        </div>
      </div>

      <div className="line-body">
        <section className="line-list perf-card" aria-label="台词模板列表">
          {groups.length === 0 ? (
            <div className="perf-empty">
              <strong>{project.lineTemplates.length === 0 ? '还没有台词模板' : '没有符合条件的模板'}</strong>
              <p>
                {project.lineTemplates.length === 0
                  ? '点击「新增模板」按事件、心情与最低关系阶段创建模板；可在文本中插入 {name}、{count} 等占位符。'
                  : '请调整筛选条件，或重置筛选查看全部模板。'}
              </p>
              {project.lineTemplates.length === 0 ? (
                <button type="button" className="btn btn-primary btn-sm" onClick={handleCreate}>
                  新增模板
                </button>
              ) : (
                <button type="button" className="btn btn-sm" onClick={resetFilters}>
                  重置筛选
                </button>
              )}
            </div>
          ) : (
            <div className="line-groups">
              {groups.map((group) => (
                <section key={`${group.eventType}-${group.mood}`} className="line-group">
                  <header className="line-group-head">
                    <span className="perf-chip perf-chip-event">{EVENT_LABEL_TEXT[group.eventType]}</span>
                    <code className="mono perf-code">{group.eventType}</code>
                    <span className="perf-chip perf-chip-mood">{MOOD_LABEL_TEXT[group.mood]}</span>
                    <span className="line-group-count">
                      共 <strong>{group.total}</strong> 条
                    </span>
                  </header>
                  {group.levelGroups.map(({ level, templates }) => (
                    <div key={level} className="line-level-block">
                      <div className="line-level-head">
                        <span className={`badge perf-level-badge perf-level-${level}`}>
                          {LEVEL_LABEL_TEXT[level]}（{level}）
                        </span>
                        <span className="hint">{templates.length} 条</span>
                      </div>
                      <ul className="line-rows">
                        {templates.map((template) => {
                          const selected = activeId === template.id;
                          const duplicateCount = duplicateCounts.get(templateSignature(template)) ?? 1;
                          const referenceCount = referenceCounts.get(template.id) ?? 0;
                          const segmentsForRow = splitPlaceholderSegments(template.text);
                          return (
                            <li key={template.id}>
                              <div className={selected ? 'line-row line-row-selected' : 'line-row'}>
                                <button
                                  type="button"
                                  className="line-row-main"
                                  onClick={() => handleSelect(template.id)}
                                  aria-pressed={selected}
                                >
                                  <span className="line-row-head">
                                    <code className="mono line-row-id">{template.id}</code>
                                    {duplicateCount > 1 ? (
                                      <span className="badge badge-warn">同组重复 ×{duplicateCount}</span>
                                    ) : null}
                                    {referenceCount > 0 ? (
                                      <span className="badge badge-info">引用 {referenceCount}</span>
                                    ) : (
                                      <span className="badge badge-muted">未引用</span>
                                    )}
                                    {segmentsForRow.some((segment) => segment.kind === 'unknown') ? (
                                      <span className="badge badge-error">含未知占位符</span>
                                    ) : null}
                                  </span>
                                  <span className="line-row-text">
                                    {template.text.trim().length === 0 ? (
                                      <span className="perf-muted">（空文本）</span>
                                    ) : (
                                      renderSegments(segmentsForRow)
                                    )}
                                  </span>
                                  <span className="line-row-meta hint">
                                    {truncateText(template.text, 60)}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-xs line-row-dup"
                                  onClick={() => handleQuickDuplicate(template)}
                                  title="复制该模板"
                                >
                                  复制
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </section>
              ))}
            </div>
          )}
        </section>

        <aside className="line-editor perf-card" aria-label="台词模板编辑">
          {isNew || activeTemplate ? (
            <TemplateEditor
              key={editorKey}
              project={project}
              issues={issues}
              template={activeTemplate}
              isNew={isNew}
              updateProject={updateProject}
              onSaved={handleSaved}
              onDeleted={handleDeleted}
              onDirtyChange={handleDirtyChange}
              onOpenCandidate={onOpenCandidate}
            />
          ) : (
            <div className="props-empty">
              <strong>{activeId && activeId !== 'new' ? '所选模板不存在' : '未选中台词模板'}</strong>
              <p>
                {activeId && activeId !== 'new'
                  ? '该模板可能已被删除。请在左侧列表重新选择，或新建模板。'
                  : '在左侧列表点击任意模板即可编辑文本、分组与占位符；也可以点击「新增模板」创建草稿。'}
              </p>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleCreate}>
                新增模板
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

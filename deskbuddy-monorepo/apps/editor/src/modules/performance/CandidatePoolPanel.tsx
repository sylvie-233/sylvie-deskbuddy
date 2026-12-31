'use client';

import { useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type {
  AffinityLevel,
  LineTemplate,
  MoodLabel,
  PerformanceCandidate,
  PerformanceEvent,
} from '@deskbuddy/types';
import NumberField from '../../components/NumberField';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  EMOTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PET_ACTIONS,
  PET_EMOTIONS,
  PERFORMANCE_EVENTS,
  addCandidate,
  buildCandidate,
  getModelActionInfoMap,
  groupCandidates,
  removeCandidate,
  setMappingEntry,
  updateCandidate,
} from '../../lib';
import type { EditorProject, MappingKind, ValidationIssue } from '../../lib';
import { useEditorStore } from '../../store/editorStore';
import {
  candidateVisibleLevels,
  displayScopedPath,
  filterPoolCandidates,
  flattenCandidateGroups,
  issuesForCandidate,
  truncateText,
} from './performanceHelpers';
import type { PerformanceSection } from './performanceHelpers';

export interface CandidatePoolPanelProps {
  onOpenSection?: (section: PerformanceSection) => void;
}

function linePreview(
  candidate: PerformanceCandidate,
  templateById: ReadonlyMap<string, LineTemplate>,
): { text: string; tone: 'muted' | 'normal' | 'warn' } {
  const templateId = candidate.lineTemplateId?.trim() ?? '';
  if (templateId.length === 0) return { text: '（通用气泡）', tone: 'muted' };
  const template = templateById.get(templateId);
  if (!template) return { text: `模板缺失：${templateId}`, tone: 'warn' };
  const eventMismatch = template.eventType !== candidate.event;
  return {
    text: `${truncateText(template.text, 26)}${eventMismatch ? '（事件不一致）' : ''}`,
    tone: eventMismatch ? 'warn' : 'normal',
  };
}

/**
 * 候选池编排面板：左侧筛选与分组概览、中间「事件 × 心情 × 关系阶段」分组表格、
 * 右侧选中候选属性编辑（含悬空引用修复入口与阶段可见性预览）。
 */
export default function CandidatePoolPanel({ onOpenSection }: CandidatePoolPanelProps) {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const issues = useEditorStore((state) => state.validationIssues);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);

  const [eventFilter, setEventFilter] = useState<PerformanceEvent | 'all'>('all');
  const [moodFilter, setMoodFilter] = useState<MoodLabel | 'all'>('all');
  const [levelFilter, setLevelFilter] = useState<AffinityLevel | 'all'>('all');
  const [availableOnly, setAvailableOnly] = useState(false);
  const [currentLevel, setCurrentLevel] = useState<AffinityLevel>('stranger');
  const [search, setSearch] = useState('');

  const filtered = useMemo(
    () =>
      filterPoolCandidates(project.candidates, {
        event: eventFilter === 'all' ? undefined : eventFilter,
        mood: moodFilter === 'all' ? undefined : moodFilter,
        level: levelFilter === 'all' ? undefined : levelFilter,
        availableOnly,
        currentLevel,
        search,
      }),
    [project.candidates, eventFilter, moodFilter, levelFilter, availableOnly, currentLevel, search],
  );

  const groups = useMemo(
    () =>
      flattenCandidateGroups(
        groupCandidates(filtered, { event: eventFilter === 'all' ? undefined : eventFilter }),
      ),
    [filtered, eventFilter],
  );

  const templateById = useMemo(
    () => new Map(project.lineTemplates.map((template) => [template.id, template])),
    [project.lineTemplates],
  );

  const selectedCandidate =
    selection.kind === 'candidate' && selection.id
      ? project.candidates.find((candidate) => candidate.id === selection.id)
      : undefined;

  const hasActiveFilter =
    eventFilter !== 'all' ||
    moodFilter !== 'all' ||
    levelFilter !== 'all' ||
    availableOnly ||
    search.trim().length > 0;

  const resetFilters = () => {
    setEventFilter('all');
    setMoodFilter('all');
    setLevelFilter('all');
    setAvailableOnly(false);
    setSearch('');
  };

  const handleAdd = () => {
    const event: PerformanceEvent = eventFilter === 'all' ? 'success' : eventFilter;
    const preset: Partial<PerformanceCandidate> = {
      event,
      action: 'idle',
      emotion: 'neutral',
      effects: [],
      lineTemplateId: '',
      durationMs: 2400,
      weight: 1,
      minLevel: levelFilter === 'all' ? 'stranger' : levelFilter,
      cooldownKey: event,
      interruptible: event !== 'error' && event !== 'waiting',
    };
    if (moodFilter !== 'all') preset.moods = [moodFilter];
    const built = buildCandidate(project, preset);
    updateProject((current) => addCandidate(current, { ...built }));
    select({ kind: 'candidate', id: built.id });
  };

  const handleDuplicate = (candidate: PerformanceCandidate) => {
    const copy = buildCandidate(project, { ...candidate, id: '' });
    updateProject((current) => addCandidate(current, { ...copy }));
    select({ kind: 'candidate', id: copy.id });
  };

  const handleDelete = (candidate: PerformanceCandidate) => {
    if (typeof window !== 'undefined') {
      const confirmed = window.confirm(
        `确定删除候选「${candidate.id}」吗？引用它的台词模板不会被删除。`,
      );
      if (!confirmed) return;
    }
    updateProject((current) => removeCandidate(current, candidate.id));
    if (selection.kind === 'candidate' && selection.id === candidate.id) {
      select({ kind: null, id: null });
    }
  };

  const handleRowKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, id: string) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select({ kind: 'candidate', id });
    }
  };

  return (
    <div className="cand-layout">
      <aside className="cand-side" aria-label="候选筛选与分组">
        <section className="perf-card">
          <h3 className="perf-card-title">筛选</h3>
          <label className="perf-field">
            <span className="field-label">事件</span>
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
          <label className="perf-field">
            <span className="field-label">搜索</span>
            <input
              className="input input-sm"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="id / 动作 / 特效 / 冷却键"
              aria-label="搜索候选"
              spellCheck={false}
            />
          </label>

          <div className="perf-toggle-block">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={availableOnly}
                onChange={(event) => setAvailableOnly(event.target.checked)}
              />
              仅看当前阶段可用
            </label>
            <label className="perf-inline-select">
              <span className="inline-label">当前阶段</span>
              <select
                className="select select-sm"
                value={currentLevel}
                onChange={(event) => setCurrentLevel(event.target.value as AffinityLevel)}
                disabled={!availableOnly}
                aria-label="当前关系阶段"
              >
                {AFFINITY_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {LEVEL_LABEL_TEXT[level]}（{level}）
                  </option>
                ))}
              </select>
            </label>
            <p className="hint">仅显示 minLevel 不超过当前阶段（阶段门槛达标）的候选。</p>
          </div>

          <div className="perf-filter-actions">
            <button type="button" className="btn btn-sm btn-ghost" onClick={resetFilters} disabled={!hasActiveFilter}>
              重置筛选
            </button>
            <span className="hint">
              命中 {filtered.length} / {project.candidates.length} 条
            </span>
          </div>
        </section>

        <section className="perf-card cand-side-groups">
          <h3 className="perf-card-title">
            分组概览 <span className="badge badge-muted">{groups.length} 组</span>
          </h3>
          {groups.length === 0 ? (
            <p className="hint">当前筛选条件下没有候选分组。</p>
          ) : (
            <ul className="cand-group-nav">
              {groups.map((group) => (
                <li key={`${group.event}-${group.moodKey}`}>
                  <button
                    type="button"
                    className="cand-group-nav-item"
                    onClick={() => {
                      setEventFilter(group.event);
                      setMoodFilter(group.moodKey === 'any' ? 'all' : group.moodKey);
                    }}
                    title="点击按该事件与心情筛选"
                  >
                    <span className="cand-group-nav-top">
                      <span className="perf-chip perf-chip-event">{EVENT_LABEL_TEXT[group.event]}</span>
                      <span className="perf-chip perf-chip-mood">
                        {group.moodKey === 'any' ? '不限心情' : MOOD_LABEL_TEXT[group.moodKey]}
                      </span>
                      <span className="cand-group-nav-count">{group.total}</span>
                    </span>
                    <span className="cand-group-nav-levels">
                      {AFFINITY_LEVELS.map((level) => (
                        <span
                          key={level}
                          className={group.levelCounts[level] > 0 ? 'perf-level-dot has-items' : 'perf-level-dot'}
                          title={`${LEVEL_LABEL_TEXT[level]}：${group.levelCounts[level]} 条`}
                        >
                          {LEVEL_LABEL_TEXT[level][0]}
                          {group.levelCounts[level]}
                        </span>
                      ))}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="hint">分组维度固定为「事件 × 心情 × 关系阶段」；多心情候选按首个心情归组。</p>
        </section>
      </aside>

      <section className="cand-main perf-card" aria-label="候选列表">
        <header className="cand-main-head">
          <div>
            <h3 className="perf-card-title">
              候选列表 <span className="badge badge-muted">{filtered.length} 条</span>
            </h3>
            <p className="hint">点击行在右侧编辑属性；悬空引用会实时提示并可直接补充映射。</p>
          </div>
          <div className="cand-main-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={handleAdd}>
              新增候选
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => selectedCandidate && handleDuplicate(selectedCandidate)}
              disabled={!selectedCandidate}
            >
              复制
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => selectedCandidate && handleDelete(selectedCandidate)}
              disabled={!selectedCandidate}
            >
              删除
            </button>
          </div>
        </header>

        {groups.length === 0 ? (
          <div className="perf-empty">
            <strong>{project.candidates.length === 0 ? '还没有演出候选' : '没有符合条件的候选'}</strong>
            <p>
              {project.candidates.length === 0
                ? '点击「新增候选」按事件、心情与关系阶段登记第一条演出脚本，再绑定动作、情绪、特效与台词模板。'
                : '请调整左侧筛选条件，或重置筛选查看全部候选。'}
            </p>
            {project.candidates.length === 0 ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={handleAdd}>
                新增候选
              </button>
            ) : (
              <button type="button" className="btn btn-sm" onClick={resetFilters}>
                重置筛选
              </button>
            )}
          </div>
        ) : (
          <div className="cand-groups">
            {groups.map((group) => (
              <section key={`${group.event}-${group.moodKey}`} className="cand-group">
                <header className="cand-group-head">
                  <span className="perf-chip perf-chip-event">{EVENT_LABEL_TEXT[group.event]}</span>
                  <code className="mono perf-code">{group.event}</code>
                  <span className="perf-chip perf-chip-mood">
                    {group.moodKey === 'any' ? '不限心情' : MOOD_LABEL_TEXT[group.moodKey]}
                  </span>
                  <span className="cand-group-count">
                    共 <strong>{group.total}</strong> 条
                  </span>
                  <span className="cand-group-level-counts">
                    {AFFINITY_LEVELS.map((level) => (
                      <span
                        key={level}
                        className={
                          group.levelCounts[level] > 0
                            ? `badge perf-level-badge perf-level-${level}`
                            : 'badge badge-muted'
                        }
                      >
                        {LEVEL_LABEL_TEXT[level]} {group.levelCounts[level]}
                      </span>
                    ))}
                  </span>
                </header>

                <div className="cand-table-wrap">
                  <table className="cand-table">
                    <thead>
                      <tr>
                        <th>候选 ID / 事件</th>
                        <th>动作 → 情绪</th>
                        <th>特效</th>
                        <th>权重</th>
                        <th>最低阶段</th>
                        <th>时长</th>
                        <th>打断</th>
                        <th>冷却键</th>
                        <th>绑定台词</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.levelGroups.map(({ level, candidates }) => {
                        return (
                          <FragmentRows
                            key={level}
                            level={level}
                            candidates={candidates}
                            selectedId={selectedCandidate?.id ?? null}
                            templateById={templateById}
                            onSelect={(id) => select({ kind: 'candidate', id })}
                            onKeyDown={handleRowKeyDown}
                          />
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        )}
      </section>

      <aside className="cand-props perf-card" aria-label="候选属性">
        {selectedCandidate ? (
          <CandidateEditor
            key={selectedCandidate.id}
            candidate={selectedCandidate}
            project={project}
            issues={issues}
            updateProject={updateProject}
            onOpenSection={onOpenSection}
            onDuplicate={() => handleDuplicate(selectedCandidate)}
            onDelete={() => handleDelete(selectedCandidate)}
          />
        ) : (
          <div className="props-empty">
            <strong>未选中候选</strong>
            <p>在中间列表中点击任意候选行，即可在此编辑事件、动作、情绪、特效、台词绑定与权重门槛。</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleAdd}>
              新增候选
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}

interface FragmentRowsProps {
  level: AffinityLevel;
  candidates: PerformanceCandidate[];
  selectedId: string | null;
  templateById: ReadonlyMap<string, LineTemplate>;
  onSelect: (id: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>, id: string) => void;
}

function FragmentRows({
  level,
  candidates,
  selectedId,
  templateById,
  onSelect,
  onKeyDown,
}: FragmentRowsProps) {
  return (
    <>
      <tr className="cand-level-row">
        <td colSpan={9}>
          <span className={`badge perf-level-badge perf-level-${level}`}>
            {LEVEL_LABEL_TEXT[level]}（{level}）
          </span>
          <span className="hint">达到该阶段及以上可见 · {candidates.length} 条</span>
        </td>
      </tr>
      {candidates.map((candidate) => {
        const selected = selectedId === candidate.id;
        const preview = linePreview(candidate, templateById);
        const effects = candidate.effects ?? [];
        return (
          <tr
            key={candidate.id}
            className={selected ? 'cand-row cand-row-selected' : 'cand-row'}
            onClick={() => onSelect(candidate.id)}
            onKeyDown={(event) => onKeyDown(event, candidate.id)}
            tabIndex={0}
            aria-selected={selected}
          >
            <td className="cand-id-cell">
              <button
                type="button"
                className="link-btn mono cand-id-link"
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(candidate.id);
                }}
              >
                {candidate.id}
              </button>
              <span className="perf-chip perf-chip-event">{EVENT_LABEL_TEXT[candidate.event]}</span>
            </td>
            <td>
              <span className="cand-action">
                {ACTION_LABEL_TEXT[candidate.action] ?? candidate.action}
                <span className="cand-arrow" aria-hidden="true">
                  →
                </span>
                {EMOTION_LABEL_TEXT[candidate.emotion] ?? candidate.emotion}
              </span>
              <span className="cand-action-code mono">
                {candidate.action} / {candidate.emotion}
              </span>
            </td>
            <td>
              {effects.length === 0 ? (
                <span className="perf-muted">—</span>
              ) : (
                <span className="perf-chip-row">
                  {effects.map((effect) => (
                    <span key={effect} className="perf-chip perf-chip-effect">
                      {effect}
                    </span>
                  ))}
                </span>
              )}
            </td>
            <td className="mono cand-num">{candidate.weight}</td>
            <td>
              <span className={`badge perf-level-badge perf-level-${candidate.minLevel}`}>
                {LEVEL_LABEL_TEXT[candidate.minLevel] ?? candidate.minLevel}
              </span>
            </td>
            <td className="mono cand-num">{candidate.durationMs}ms</td>
            <td>
              <span className={candidate.interruptible ? 'perf-flag-ok' : 'perf-flag-no'}>
                {candidate.interruptible ? '可打断' : '不可打断'}
              </span>
            </td>
            <td className="mono">{candidate.cooldownKey}</td>
            <td>
              <span className={`cand-line-preview cand-line-${preview.tone}`} title={preview.text}>
                {preview.text}
              </span>
            </td>
          </tr>
        );
      })}
    </>
  );
}

interface CandidateEditorProps {
  candidate: PerformanceCandidate;
  project: EditorProject;
  issues: readonly ValidationIssue[];
  updateProject: (updater: (project: EditorProject) => EditorProject) => void;
  onOpenSection?: (section: PerformanceSection) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

function CandidateEditor({
  candidate,
  project,
  issues,
  updateProject,
  onOpenSection,
  onDuplicate,
  onDelete,
}: CandidateEditorProps) {
  const [customEffect, setCustomEffect] = useState('');

  const patch = (changes: Partial<Omit<PerformanceCandidate, 'id'>>) => {
    updateProject((current) => updateCandidate(current, candidate.id, changes));
  };

  // 动作下拉 = 内置动作 + 当前角色模型 Motion 提供的 action（E-23）
  const modelActionMap = getModelActionInfoMap(project.characterModel?.document);
  const baseActionOptions: readonly string[] = Array.from(
    new Set<string>([...PET_ACTIONS, ...modelActionMap.keys()]),
  );
  const actionOptions: readonly string[] = baseActionOptions.includes(candidate.action)
    ? baseActionOptions
    : [candidate.action, ...baseActionOptions];
  const currentModelAction = modelActionMap.get(candidate.action);
  const emotionOptions: readonly string[] = PET_EMOTIONS.includes(candidate.emotion)
    ? PET_EMOTIONS
    : [candidate.emotion, ...PET_EMOTIONS];

  const currentMoods = candidate.moods ?? [];
  const toggleMood = (mood: MoodLabel) => {
    const nextSet = new Set(currentMoods);
    if (nextSet.has(mood)) nextSet.delete(mood);
    else nextSet.add(mood);
    const next = MOOD_LABELS.filter((item) => nextSet.has(item));
    patch({ moods: next.length > 0 ? next : undefined });
  };

  const actionsTable = project.assetMapping.actions ?? {};
  const emotionsTable = project.assetMapping.emotions ?? {};
  const effectsTable = project.assetMapping.effects ?? {};
  const hasKey = (table: Record<string, string>, key: string): boolean =>
    Object.prototype.hasOwnProperty.call(table, key);

  // 模型 Motion 提供动作时无需在 assetMapping.actions 中配置映射
  const actionMissing = !currentModelAction && !hasKey(actionsTable, candidate.action);
  const emotionMissing = !hasKey(emotionsTable, candidate.emotion);
  const currentEffects = candidate.effects ?? [];
  const missingEffects = currentEffects.filter((effect) => !hasKey(effectsTable, effect));

  const boundTemplate =
    candidate.lineTemplateId && candidate.lineTemplateId.trim().length > 0
      ? project.lineTemplates.find((template) => template.id === candidate.lineTemplateId)
      : undefined;
  const danglingTemplate =
    typeof candidate.lineTemplateId === 'string' &&
    candidate.lineTemplateId.trim().length > 0 &&
    boundTemplate === undefined;

  const eventTemplates = project.lineTemplates.filter((template) => template.eventType === candidate.event);
  const templateOptions =
    boundTemplate && !eventTemplates.some((template) => template.id === boundTemplate.id)
      ? [boundTemplate, ...eventTemplates]
      : eventTemplates;

  const effectOptions = Array.from(new Set([...Object.keys(effectsTable), ...currentEffects]));

  const toggleEffect = (effect: string) => {
    const exists = currentEffects.includes(effect);
    const next = exists ? currentEffects.filter((item) => item !== effect) : [...currentEffects, effect];
    patch({ effects: next });
  };

  const addCustomEffect = () => {
    const name = customEffect.trim();
    if (name.length === 0) return;
    if (!currentEffects.includes(name)) patch({ effects: [...currentEffects, name] });
    setCustomEffect('');
  };

  const supplementMapping = (kind: MappingKind, key: string) => {
    updateProject((current) => setMappingEntry(current, kind, key, key));
  };

  const handleEventChange = (nextEvent: PerformanceEvent) => {
    const changes: Partial<Omit<PerformanceCandidate, 'id'>> = { event: nextEvent };
    if (candidate.cooldownKey === candidate.event || candidate.cooldownKey.trim().length === 0) {
      changes.cooldownKey = nextEvent;
    }
    patch(changes);
  };

  const candidateIssues = issuesForCandidate(issues, project, candidate.id);
  const levels = candidateVisibleLevels(candidate.minLevel);
  const hasDangling =
    actionMissing || emotionMissing || missingEffects.length > 0 || danglingTemplate;
  const boundEventMismatch = boundTemplate !== undefined && boundTemplate.eventType !== candidate.event;
  const forceNonInterruptible = candidate.event === 'error' || candidate.event === 'waiting';

  return (
    <div className="cand-editor">
      <header className="cand-editor-head">
        <div className="cand-editor-title">
          <span className="field-label">选中的候选</span>
          <code className="mono cand-editor-id">{candidate.id}</code>
        </div>
        <div className="cand-editor-actions">
          <button type="button" className="btn btn-xs" onClick={onDuplicate}>
            复制
          </button>
          <button type="button" className="btn btn-xs btn-danger" onClick={onDelete}>
            删除
          </button>
        </div>
      </header>

      <div className="cand-editor-body">
        <section className="perf-section">
          <h4 className="prop-section-title">基础信息</h4>
          <div className="perf-form-grid">
            <label className="perf-field">
              <span className="field-label">事件（event）</span>
              <select
                className="select select-sm"
                value={candidate.event}
                onChange={(event) => handleEventChange(event.target.value as PerformanceEvent)}
              >
                {PERFORMANCE_EVENTS.map((event) => (
                  <option key={event} value={event}>
                    {EVENT_LABEL_TEXT[event]}（{event}）
                  </option>
                ))}
              </select>
            </label>
            <label className="perf-field">
              <span className="field-label">最低关系阶段（minLevel）</span>
              <select
                className="select select-sm"
                value={candidate.minLevel}
                onChange={(event) => patch({ minLevel: event.target.value as AffinityLevel })}
              >
                {AFFINITY_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {LEVEL_LABEL_TEXT[level]}（{level}）
                  </option>
                ))}
              </select>
            </label>
            <label className="perf-field">
              <span className="field-label">动作（action）</span>
              <select
                className="select select-sm"
                value={candidate.action}
                onChange={(event) => patch({ action: event.target.value as PerformanceCandidate['action'] })}
              >
                {actionOptions.map((action) => {
                  const modelInfo = modelActionMap.get(action);
                  const builtinLabel = ACTION_LABEL_TEXT[action as PerformanceCandidate['action']];
                  const label = modelInfo
                    ? `${builtinLabel ?? modelInfo.name}（${action} · 模型）`
                    : `${builtinLabel ?? action}（${action}）`;
                  return (
                    <option key={action} value={action}>
                      {label}
                    </option>
                  );
                })}
              </select>
              {currentModelAction ? (
                <span className="hint">
                  模型动作：{currentModelAction.motionIds.join('、') || '—'}
                  （由角色模型 Motion 提供，无需素材映射；演出模拟将解析到该动作）
                </span>
              ) : null}
            </label>
            <label className="perf-field">
              <span className="field-label">情绪（emotion）</span>
              <select
                className="select select-sm"
                value={candidate.emotion}
                onChange={(event) => patch({ emotion: event.target.value as PerformanceCandidate['emotion'] })}
              >
                {emotionOptions.map((emotion) => (
                  <option key={emotion} value={emotion}>
                    {EMOTION_LABEL_TEXT[emotion as PerformanceCandidate['emotion']] ?? emotion}（{emotion}）
                  </option>
                ))}
              </select>
            </label>
            <label className="perf-field perf-field-full">
              <span className="field-label">适用心情（moods，可多选）</span>
              <div className="perf-check-grid">
                {MOOD_LABELS.map((mood) => (
                  <label key={mood} className="checkbox">
                    <input
                      type="checkbox"
                      checked={currentMoods.includes(mood)}
                      onChange={() => toggleMood(mood)}
                    />
                    {MOOD_LABEL_TEXT[mood]}
                    <span className="perf-muted mono">{mood}</span>
                  </label>
                ))}
              </div>
              <p className="hint">全部不勾选 = 不限心情（任意心情均可用）；空数组不会写入导出的候选。</p>
            </label>
          </div>
        </section>

        <section className="perf-section">
          <h4 className="prop-section-title">特效（effects）</h4>
          {effectOptions.length === 0 ? (
            <p className="hint">素材映射表尚无特效键，可在下方输入自定义特效名，或前往「素材映射」添加。</p>
          ) : (
            <div className="perf-check-grid">
              {effectOptions.map((effect) => {
                const mapped = hasKey(effectsTable, effect);
                return (
                  <label key={effect} className="checkbox">
                    <input
                      type="checkbox"
                      checked={currentEffects.includes(effect)}
                      onChange={() => toggleEffect(effect)}
                    />
                    <span className="mono">{effect}</span>
                    {mapped ? null : <span className="badge badge-warn">未映射</span>}
                  </label>
                );
              })}
            </div>
          )}
          <div className="perf-inline-add">
            <input
              className="input input-sm"
              value={customEffect}
              onChange={(event) => setCustomEffect(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addCustomEffect();
                }
              }}
              placeholder="输入自定义特效名，如 sparkle"
              aria-label="自定义特效名"
              spellCheck={false}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={addCustomEffect}
              disabled={customEffect.trim().length === 0}
            >
              添加特效
            </button>
          </div>
        </section>

        <section className="perf-section">
          <h4 className="prop-section-title">台词模板绑定</h4>
          <label className="perf-field">
            <span className="field-label">lineTemplateId（优先按当前事件筛选）</span>
            <select
              className="select select-sm"
              value={boundTemplate ? boundTemplate.id : ''}
              onChange={(event) => patch({ lineTemplateId: event.target.value === '' ? undefined : event.target.value })}
            >
              <option value="">不绑定（使用通用气泡）</option>
              {templateOptions.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.id} · {truncateText(template.text, 22)}
                  {template.eventType !== candidate.event ? '（事件不一致）' : ''}
                </option>
              ))}
            </select>
          </label>
          {boundTemplate ? (
            <div className="cand-template-preview">
              <span className={`badge perf-level-badge perf-level-${boundTemplate.minLevel}`}>
                {LEVEL_LABEL_TEXT[boundTemplate.minLevel]}
              </span>
              <span className="perf-chip perf-chip-mood">{MOOD_LABEL_TEXT[boundTemplate.mood]}</span>
              <span className="cand-template-text">{boundTemplate.text}</span>
            </div>
          ) : null}
          {boundEventMismatch && boundTemplate ? (
            <p className="perf-warn-text">
              绑定的台词模板事件为「{EVENT_LABEL_TEXT[boundTemplate.eventType]}」，与当前候选事件「
              {EVENT_LABEL_TEXT[candidate.event]}」不一致（校验器会给出告警）。
            </p>
          ) : null}
        </section>

        <section className="perf-section">
          <h4 className="prop-section-title">时长、权重与冷却</h4>
          <div className="perf-form-grid">
            <label className="perf-field">
              <span className="field-label">演出时长（500~6000ms）</span>
              <div className="perf-number-row">
                <NumberField
                  value={candidate.durationMs}
                  min={500}
                  max={6000}
                  step={100}
                  onChange={(value) => {
                    if (value !== null) patch({ durationMs: Math.round(value) });
                  }}
                  ariaLabel="候选演出时长（毫秒）"
                />
                <span className="unit">ms</span>
              </div>
            </label>
            <label className="perf-field">
              <span className="field-label">权重（≥0.1，步进 0.1）</span>
              <div className="perf-number-row">
                <NumberField
                  value={candidate.weight}
                  min={0.1}
                  step={0.1}
                  onChange={(value) => {
                    if (value !== null) patch({ weight: Number(Math.max(0.1, value).toFixed(2)) });
                  }}
                  ariaLabel="候选权重"
                />
                <span className="unit">权重</span>
              </div>
              <input
                type="range"
                className="perf-range"
                min={0.1}
                max={5}
                step={0.1}
                value={Math.min(5, Math.max(0.1, candidate.weight))}
                onChange={(event) => patch({ weight: Number(event.target.value) })}
                aria-label="权重滑杆"
              />
            </label>
            <label className="perf-field">
              <span className="field-label">冷却去重键（cooldownKey，≤64 字符）</span>
              <input
                className="input input-sm mono"
                value={candidate.cooldownKey}
                maxLength={64}
                spellCheck={false}
                onChange={(event) => patch({ cooldownKey: event.target.value })}
                onBlur={(event) => {
                  const trimmed = event.target.value.trim();
                  if (trimmed !== candidate.cooldownKey) patch({ cooldownKey: trimmed });
                }}
              />
              <span className="hint">最近冷却窗口内出现相同 cooldownKey 时权重乘以冷却系数（默认 ×0.3）。</span>
            </label>
            <div className="perf-field">
              <span className="field-label">可打断（interruptible）</span>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={candidate.interruptible}
                  onChange={(event) => patch({ interruptible: event.target.checked })}
                />
                可被 error / waiting 等高优先级演出打断
              </label>
              {forceNonInterruptible ? (
                <span className="hint">error / waiting 事件在模拟与运行时强制不可打断。</span>
              ) : null}
            </div>
          </div>
        </section>

        <section className="perf-section">
          <h4 className="prop-section-title">阶段可见性预览</h4>
          <div className="perf-level-preview">
            {levels.map(({ level, visible }) => (
              <span
                key={level}
                className={visible ? 'perf-level-chip is-visible' : 'perf-level-chip is-hidden'}
                title={`minLevel = ${candidate.minLevel}`}
              >
                {LEVEL_LABEL_TEXT[level]}
                <span aria-hidden="true">{visible ? ' ✓' : ' ✕'}</span>
              </span>
            ))}
          </div>
          <p className="hint">
            该候选 minLevel 为「{LEVEL_LABEL_TEXT[candidate.minLevel]}（{candidate.minLevel}）」；
            {levels.filter((item) => item.visible).map((item) => LEVEL_LABEL_TEXT[item.level]).join('、')} 阶段可见。
          </p>
        </section>

        {hasDangling ? (
          <section className="perf-section perf-section-warn">
            <h4 className="prop-section-title">悬空引用与快捷修复</h4>
            <ul className="perf-dangling-list">
              {actionMissing ? (
                <li>
                  <span>动作「{candidate.action}」未在 assetMapping.actions 中配置</span>
                  <button
                    type="button"
                    className="btn btn-xs btn-accent"
                    onClick={() => supplementMapping('actions', candidate.action)}
                  >
                    在映射中补充
                  </button>
                </li>
              ) : null}
              {emotionMissing ? (
                <li>
                  <span>情绪「{candidate.emotion}」未在 assetMapping.emotions 中配置</span>
                  <button
                    type="button"
                    className="btn btn-xs btn-accent"
                    onClick={() => supplementMapping('emotions', candidate.emotion)}
                  >
                    在映射中补充
                  </button>
                </li>
              ) : null}
              {missingEffects.map((effect) => (
                <li key={effect}>
                  <span>特效「{effect}」未在 assetMapping.effects 中配置</span>
                  <button
                    type="button"
                    className="btn btn-xs btn-accent"
                    onClick={() => supplementMapping('effects', effect)}
                  >
                    在映射中补充
                  </button>
                </li>
              ))}
              {danglingTemplate && candidate.lineTemplateId ? (
                <li>
                  <span>绑定的台词模板「{candidate.lineTemplateId}」不存在</span>
                  <span className="perf-dangling-actions">
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => patch({ lineTemplateId: undefined })}
                    >
                      清除绑定
                    </button>
                    {onOpenSection ? (
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => onOpenSection('lines')}
                      >
                        前往台词模板
                      </button>
                    ) : null}
                  </span>
                </li>
              ) : null}
            </ul>
            <p className="hint">「在映射中补充」会添加 key → key 的映射，可在「素材映射」页进一步调整资源名。</p>
          </section>
        ) : null}

        <section className="perf-section">
          <h4 className="prop-section-title">
            实时校验
            <span className={candidateIssues.length > 0 ? 'badge badge-warn' : 'badge badge-ok'}>
              {candidateIssues.length} 项
            </span>
          </h4>
          {candidateIssues.length === 0 ? (
            <p className="ok-note">该候选当前没有校验问题。</p>
          ) : (
            <ul className="perf-issue-list">
              {candidateIssues.map((issue, index) => (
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
                      <span> · {displayScopedPath(issue.path, 'candidate', project, candidate.id)}</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

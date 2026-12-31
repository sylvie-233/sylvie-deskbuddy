'use client';

import { useState } from 'react';
import type { ReactNode } from 'react';
import type {
  AffinityLevel,
  MoodLabel,
  PerformanceAmbientEntry,
  PerformanceClickEntry,
  PerformanceCommandContent,
  PerformanceCommandRule,
  PerformanceQuickAction,
  PerformanceTimeOfDay,
  PetAction,
  PetEmotion,
} from '@deskbuddy/types';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  EMOTION_LABEL_TEXT,
  KNOWN_EFFECT_NAMES,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PERFORMANCE_TIME_OF_DAY_VALUES,
  PET_ACTIONS,
  PET_EMOTIONS,
  PERFORMANCE_CONTENT_LIST_LABELS,
  addAmbientEntry,
  addClickEntry,
  addCommandRule,
  addQuickAction,
  removeAmbientEntry,
  removeClickEntry,
  removeCommandRule,
  removeQuickAction,
  resetPerformanceContent,
  updateAmbientEntry,
  updateClickEntry,
  updateCommandContent,
  updateCommandRule,
  updateQuickAction,
} from '../../lib';
import type { EditorProject, PerformanceContentListKind, ValidationIssue } from '../../lib';
import { useEditorStore } from '../../store/editorStore';
import { truncateText } from './performanceHelpers';

type Apply = (updater: (project: EditorProject) => EditorProject, history?: boolean) => void;

interface EditHandlers {
  apply: Apply;
  beginHistory: () => void;
  endHistory: () => void;
}

const TIME_OF_DAY_LABEL_TEXT: Record<PerformanceTimeOfDay, string> = {
  morning: '清晨',
  noon: '中午',
  afternoon: '下午',
  evening: '傍晚',
  night: '深夜',
};

const CONTENT_SECTIONS: readonly PerformanceContentListKind[] = [
  'ambient',
  'clicks',
  'quickActions',
  'commandRules',
];

function toggleValue<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function parseOptionalPositiveNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseLimit(raw: string): number {
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function effectOptionList(current: string | undefined): string[] {
  const list = [...KNOWN_EFFECT_NAMES];
  if (current && !list.includes(current)) list.push(current);
  return list;
}

function contentIssuesOf(issues: readonly ValidationIssue[]): ValidationIssue[] {
  return issues.filter(
    (issue) => issue.path === 'performanceContent' || (issue.path?.startsWith('performanceContent.') ?? false),
  );
}

interface PatternListEditorProps {
  value: readonly string[];
  rows?: number;
  label: string;
  placeholder?: string;
  hint?: string;
  onChange: (patterns: string[]) => void;
  onFocus: () => void;
  onBlur: () => void;
}

/** 按行编辑正则源码列表：保留原始输入草稿（避免换行丢失），写入时过滤空行 */
function PatternListEditor({
  value,
  rows = 3,
  label,
  placeholder,
  hint,
  onChange,
  onFocus,
  onBlur,
}: PatternListEditorProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? value.join('\n');
  return (
    <label className="perf-field perf-field-full">
      <span>{label}</span>
      <textarea
        className="line-textarea"
        rows={rows}
        aria-label={label}
        placeholder={placeholder}
        value={text}
        onFocus={onFocus}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          onChange(
            next
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line.length > 0),
          );
        }}
        onBlur={() => {
          setDraft(null);
          onBlur();
        }}
      />
      {hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

interface FieldProps {
  label: string;
  className?: string;
  hint?: string;
  children: ReactNode;
}

function Field({ label, className, hint, children }: FieldProps) {
  return (
    <label className={className ? `perf-field ${className}` : 'perf-field'}>
      <span>{label}</span>
      {children}
      {hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

// ─────────────────────────────────────────────────────────────
// 各类型编辑表单
// ─────────────────────────────────────────────────────────────

interface AmbientEditorProps extends EditHandlers {
  entry: PerformanceAmbientEntry;
  onDelete: () => void;
}

function AmbientEditor({ entry, onDelete, apply, beginHistory, endHistory }: AmbientEditorProps) {
  const effects = effectOptionList(entry.effect);
  const moods = entry.moods ?? [];
  const times = entry.times ?? [];
  return (
    <div className="perf-card">
      <div className="perf-card-title">
        <span>待机主动演出</span>
        <code className="mono perf-code">{entry.id}</code>
        <button type="button" className="btn btn-danger-text btn-xs" onClick={onDelete}>
          删除
        </button>
      </div>
      <div className="perf-form-grid">
        <Field label="台词" className="perf-field-full">
          <input
            className="input input-sm"
            value={entry.text}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateAmbientEntry(project, entry.id, { text: event.target.value }), false)
            }
          />
        </Field>
        <Field label="动作">
          <select
            className="select select-sm"
            value={entry.action}
            onChange={(event) =>
              apply((project) =>
                updateAmbientEntry(project, entry.id, { action: event.target.value as PetAction }),
              )
            }
          >
            {PET_ACTIONS.map((action) => (
              <option key={action} value={action}>
                {ACTION_LABEL_TEXT[action] ?? action}
              </option>
            ))}
          </select>
        </Field>
        <Field label="情绪">
          <select
            className="select select-sm"
            value={entry.emotion}
            onChange={(event) =>
              apply((project) =>
                updateAmbientEntry(project, entry.id, { emotion: event.target.value as PetEmotion }),
              )
            }
          >
            {PET_EMOTIONS.map((emotion) => (
              <option key={emotion} value={emotion}>
                {EMOTION_LABEL_TEXT[emotion]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="特效（可选）">
          <select
            className="select select-sm"
            value={entry.effect ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              apply((project) =>
                updateAmbientEntry(project, entry.id, { effect: value === '' ? undefined : value }),
              );
            }}
          >
            <option value="">无</option>
            {effects.map((effect) => (
              <option key={effect} value={effect}>
                {effect}
              </option>
            ))}
          </select>
        </Field>
        <Field label="最低关系阶段">
          <select
            className="select select-sm"
            value={entry.minLevel ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              apply((project) =>
                updateAmbientEntry(project, entry.id, {
                  minLevel: value === '' ? undefined : (value as AffinityLevel),
                }),
              );
            }}
          >
            <option value="">不限</option>
            {AFFINITY_LEVELS.map((level) => (
              <option key={level} value={level}>
                {LEVEL_LABEL_TEXT[level]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="抽取权重" hint="留空默认 1，仅大于 0 生效">
          <input
            className="input input-sm"
            type="number"
            min={0.1}
            step={0.1}
            value={entry.weight ?? ''}
            placeholder="默认 1"
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply(
                (project) =>
                  updateAmbientEntry(project, entry.id, {
                    weight: parseOptionalPositiveNumber(event.target.value),
                  }),
                false,
              )
            }
          />
        </Field>
        <Field label="限定心情（不勾选为不限）" className="perf-field-full">
          <div className="perf-check-grid">
            {MOOD_LABELS.map((mood: MoodLabel) => (
              <label key={mood} className="checkbox">
                <input
                  type="checkbox"
                  checked={moods.includes(mood)}
                  onChange={() => {
                    const next = toggleValue(moods, mood);
                    apply((project) =>
                      updateAmbientEntry(project, entry.id, {
                        moods: next.length > 0 ? next : undefined,
                      }),
                    );
                  }}
                />
                <span>{MOOD_LABEL_TEXT[mood]}</span>
              </label>
            ))}
          </div>
        </Field>
        <Field label="限定时段（不勾选为不限）" className="perf-field-full">
          <div className="perf-check-grid">
            {PERFORMANCE_TIME_OF_DAY_VALUES.map((time) => (
              <label key={time} className="checkbox">
                <input
                  type="checkbox"
                  checked={times.includes(time)}
                  onChange={() => {
                    const next = toggleValue(times, time);
                    apply((project) =>
                      updateAmbientEntry(project, entry.id, {
                        times: next.length > 0 ? next : undefined,
                      }),
                    );
                  }}
                />
                <span>{TIME_OF_DAY_LABEL_TEXT[time]}</span>
              </label>
            ))}
          </div>
        </Field>
      </div>
    </div>
  );
}

interface ClickEditorProps extends EditHandlers {
  entry: PerformanceClickEntry;
  onDelete: () => void;
}

function ClickEditor({ entry, onDelete, apply, beginHistory, endHistory }: ClickEditorProps) {
  const effects = effectOptionList(entry.effect);
  return (
    <div className="perf-card">
      <div className="perf-card-title">
        <span>点击回应</span>
        <code className="mono perf-code">{entry.id}</code>
        <button type="button" className="btn btn-danger-text btn-xs" onClick={onDelete}>
          删除
        </button>
      </div>
      <div className="perf-form-grid">
        <Field label="台词" className="perf-field-full">
          <input
            className="input input-sm"
            value={entry.text}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateClickEntry(project, entry.id, { text: event.target.value }), false)
            }
          />
        </Field>
        <Field label="动作（可选）">
          <select
            className="select select-sm"
            value={entry.action ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              apply((project) =>
                updateClickEntry(project, entry.id, {
                  action: value === '' ? undefined : (value as PetAction),
                }),
              );
            }}
          >
            <option value="">无</option>
            {PET_ACTIONS.map((action) => (
              <option key={action} value={action}>
                {ACTION_LABEL_TEXT[action] ?? action}
              </option>
            ))}
          </select>
        </Field>
        <Field label="情绪（可选）">
          <select
            className="select select-sm"
            value={entry.emotion ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              apply((project) =>
                updateClickEntry(project, entry.id, {
                  emotion: value === '' ? undefined : (value as PetEmotion),
                }),
              );
            }}
          >
            <option value="">无</option>
            {PET_EMOTIONS.map((emotion) => (
              <option key={emotion} value={emotion}>
                {EMOTION_LABEL_TEXT[emotion]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="特效（可选）">
          <select
            className="select select-sm"
            value={entry.effect ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              apply((project) =>
                updateClickEntry(project, entry.id, { effect: value === '' ? undefined : value }),
              );
            }}
          >
            <option value="">无</option>
            {effects.map((effect) => (
              <option key={effect} value={effect}>
                {effect}
              </option>
            ))}
          </select>
        </Field>
        <Field label="最低关系阶段">
          <select
            className="select select-sm"
            value={entry.minLevel ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              apply((project) =>
                updateClickEntry(project, entry.id, {
                  minLevel: value === '' ? undefined : (value as AffinityLevel),
                }),
              );
            }}
          >
            <option value="">不限</option>
            {AFFINITY_LEVELS.map((level) => (
              <option key={level} value={level}>
                {LEVEL_LABEL_TEXT[level]}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </div>
  );
}

interface QuickActionEditorProps extends EditHandlers {
  entry: PerformanceQuickAction;
  onDelete: () => void;
}

function QuickActionEditor({ entry, onDelete, apply, beginHistory, endHistory }: QuickActionEditorProps) {
  return (
    <div className="perf-card">
      <div className="perf-card-title">
        <span>聊天快捷指令</span>
        <code className="mono perf-code">{entry.id}</code>
        <button type="button" className="btn btn-danger-text btn-xs" onClick={onDelete}>
          删除
        </button>
      </div>
      <div className="perf-form-grid">
        <Field label="按钮标签">
          <input
            className="input input-sm"
            value={entry.label}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateQuickAction(project, entry.id, { label: event.target.value }), false)
            }
          />
        </Field>
        <Field label="发送内容">
          <input
            className="input input-sm"
            value={entry.prompt}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateQuickAction(project, entry.id, { prompt: event.target.value }), false)
            }
          />
        </Field>
      </div>
      <p className="hint">聊天窗底部会按此列表展示快捷指令按钮，点击后把发送内容填入并提交。</p>
    </div>
  );
}

interface CommandRuleEditorProps extends EditHandlers {
  rule: PerformanceCommandRule;
  onDelete: () => void;
}

function CommandRuleEditor({ rule, onDelete, apply, beginHistory, endHistory }: CommandRuleEditorProps) {
  const effects = effectOptionList(rule.effect);
  return (
    <div className="perf-card">
      <div className="perf-card-title">
        <span>表演指令规则</span>
        <code className="mono perf-code">{rule.id}</code>
        <button type="button" className="btn btn-danger-text btn-xs" onClick={onDelete}>
          删除
        </button>
      </div>
      <div className="perf-form-grid">
        <Field label="动作名（标签）">
          <input
            className="input input-sm"
            value={rule.label}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateCommandRule(project, rule.id, { label: event.target.value }), false)
            }
          />
        </Field>
        <Field label="触发后动作">
          <select
            className="select select-sm"
            value={rule.action}
            onChange={(event) =>
              apply((project) =>
                updateCommandRule(project, rule.id, { action: event.target.value as PetAction }),
              )
            }
          >
            {PET_ACTIONS.map((action) => (
              <option key={action} value={action}>
                {ACTION_LABEL_TEXT[action] ?? action}
              </option>
            ))}
          </select>
        </Field>
        <Field label="触发后情绪">
          <select
            className="select select-sm"
            value={rule.emotion}
            onChange={(event) =>
              apply((project) =>
                updateCommandRule(project, rule.id, { emotion: event.target.value as PetEmotion }),
              )
            }
          >
            {PET_EMOTIONS.map((emotion) => (
              <option key={emotion} value={emotion}>
                {EMOTION_LABEL_TEXT[emotion]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="特效（可选）">
          <select
            className="select select-sm"
            value={rule.effect ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              apply((project) =>
                updateCommandRule(project, rule.id, { effect: value === '' ? undefined : value }),
              );
            }}
          >
            <option value="">无</option>
            {effects.map((effect) => (
              <option key={effect} value={effect}>
                {effect}
              </option>
            ))}
          </select>
        </Field>
        <Field label="强度（0–1，可选）" hint="留空使用默认强度">
          <input
            className="input input-sm"
            type="number"
            min={0}
            max={1}
            step={0.1}
            value={rule.intensity ?? ''}
            placeholder="默认"
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply(
                (project) =>
                  updateCommandRule(project, rule.id, {
                    intensity: parseOptionalPositiveNumber(event.target.value),
                  }),
                false,
              )
            }
          />
        </Field>
        <Field label="触发台词" className="perf-field-full">
          <input
            className="input input-sm"
            value={rule.line}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateCommandRule(project, rule.id, { line: event.target.value }), false)
            }
          />
        </Field>
        <div className="perf-field-full">
          <PatternListEditor
            key={rule.id}
            label="匹配正则（每行一条，任一命中即触发，忽略大小写）"
            rows={4}
            placeholder={'跳舞\n跳个舞'}
            hint="按规则顺序优先匹配；请填写合法正则源码"
            value={rule.patterns}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(patterns) =>
              apply((project) => updateCommandRule(project, rule.id, { patterns }), false)
            }
          />
        </div>
      </div>
    </div>
  );
}

interface CommandGlobalEditorProps extends EditHandlers {
  commands: PerformanceCommandContent;
}

function CommandGlobalEditor({ commands, apply, beginHistory, endHistory }: CommandGlobalEditorProps) {
  return (
    <details className="perf-section">
      <summary className="perf-card-title" style={{ cursor: 'pointer' }}>
        全局识别配置（泛化动作 / 关键词 / 长度上限）
      </summary>
      <Field label="泛化「表演 / 露一手」时随机抽取的动作">
        <div className="perf-check-grid">
          {PET_ACTIONS.map((action) => (
            <label key={action} className="checkbox">
              <input
                type="checkbox"
                checked={commands.genericActions.includes(action)}
                onChange={() => {
                  const next = toggleValue(commands.genericActions, action);
                  apply((project) => updateCommandContent(project, { genericActions: next }));
                }}
              />
              <span>{ACTION_LABEL_TEXT[action] ?? action}</span>
            </label>
          ))}
        </div>
      </Field>
      <PatternListEditor
        label="任务干扰关键词（命中即不按表演指令处理）"
        value={commands.taskDistractorPatterns}
        onFocus={beginHistory}
        onBlur={endHistory}
        onChange={(patterns) => apply((project) => updateCommandContent(project, { taskDistractorPatterns: patterns }), false)}
      />
      <PatternListEditor
        label="否定 / 中止表达"
        value={commands.negationPatterns}
        onFocus={beginHistory}
        onBlur={endHistory}
        onChange={(patterns) => apply((project) => updateCommandContent(project, { negationPatterns: patterns }), false)}
      />
      <PatternListEditor
        label="表演请求标记"
        value={commands.requestMarkerPatterns}
        onFocus={beginHistory}
        onBlur={endHistory}
        onChange={(patterns) => apply((project) => updateCommandContent(project, { requestMarkerPatterns: patterns }), false)}
      />
      <PatternListEditor
        label="泛化表演请求（如「表演」「露一手」）"
        value={commands.genericPerformPatterns}
        onFocus={beginHistory}
        onBlur={endHistory}
        onChange={(patterns) => apply((project) => updateCommandContent(project, { genericPerformPatterns: patterns }), false)}
      />
      <div className="perf-form-grid">
        <Field label="短指令最大长度">
          <input
            className="input input-sm"
            type="number"
            min={1}
            value={commands.maxShortCommandLength}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateCommandContent(project, { maxShortCommandLength: parseLimit(event.target.value) }), false)
            }
          />
        </Field>
        <Field label="泛化请求最大长度">
          <input
            className="input input-sm"
            type="number"
            min={1}
            value={commands.maxGenericLength}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateCommandContent(project, { maxGenericLength: parseLimit(event.target.value) }), false)
            }
          />
        </Field>
        <Field label="指令最大长度">
          <input
            className="input input-sm"
            type="number"
            min={1}
            value={commands.maxCommandLength}
            onFocus={beginHistory}
            onBlur={endHistory}
            onChange={(event) =>
              apply((project) => updateCommandContent(project, { maxCommandLength: parseLimit(event.target.value) }), false)
            }
          />
        </Field>
      </div>
    </details>
  );
}

// ─────────────────────────────────────────────────────────────
// 面板主体
// ─────────────────────────────────────────────────────────────

/**
 * 演出内容配置面板：维护待机主动演出、点击回应、聊天快捷指令与表演指令规则。
 * 对应导出文件 config/performance/content.json；桌面端校验失败时整体回退内置默认。
 */
export default function ContentConfigPanel() {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const beginHistoryTransaction = useEditorStore((state) => state.beginHistoryTransaction);
  const endHistoryTransaction = useEditorStore((state) => state.endHistoryTransaction);
  const allIssues = useEditorStore((state) => state.validationIssues);

  const [kind, setKind] = useState<PerformanceContentListKind>('ambient');
  const [selectedIds, setSelectedIds] = useState<Record<PerformanceContentListKind, string | null>>({
    ambient: null,
    clicks: null,
    quickActions: null,
    commandRules: null,
  });

  const content = project.performanceContent;
  const apply: Apply = (updater, history = true) => updateProject(updater, { history });
  const editHandlers: EditHandlers = {
    apply,
    beginHistory: beginHistoryTransaction,
    endHistory: endHistoryTransaction,
  };

  const selectActive = (id: string) => {
    setSelectedIds((prev) => ({ ...prev, [kind]: id }));
  };

  const listIds: Record<PerformanceContentListKind, string[]> = {
    ambient: content.ambient.map((item) => item.id),
    clicks: content.clicks.map((item) => item.id),
    quickActions: content.quickActions.map((item) => item.id),
    commandRules: content.commands.rules.map((item) => item.id),
  };
  const ids = listIds[kind];
  const savedSelection = selectedIds[kind];
  const activeId = savedSelection !== null && ids.includes(savedSelection) ? savedSelection : (ids[0] ?? null);

  const activeAmbient = kind === 'ambient' ? content.ambient.find((item) => item.id === activeId) : undefined;
  const activeClick = kind === 'clicks' ? content.clicks.find((item) => item.id === activeId) : undefined;
  const activeQuick = kind === 'quickActions' ? content.quickActions.find((item) => item.id === activeId) : undefined;
  const activeRule =
    kind === 'commandRules' ? content.commands.rules.find((item) => item.id === activeId) : undefined;

  const contentIssues = contentIssuesOf(allIssues);

  const handleAdd = () => {
    let createdId = '';
    apply((current) => {
      switch (kind) {
        case 'ambient': {
          const next = addAmbientEntry(current);
          const prevIds = new Set(current.performanceContent.ambient.map((item) => item.id));
          createdId = next.performanceContent.ambient.find((item) => !prevIds.has(item.id))?.id ?? '';
          return next;
        }
        case 'clicks': {
          const next = addClickEntry(current);
          const prevIds = new Set(current.performanceContent.clicks.map((item) => item.id));
          createdId = next.performanceContent.clicks.find((item) => !prevIds.has(item.id))?.id ?? '';
          return next;
        }
        case 'quickActions': {
          const next = addQuickAction(current);
          const prevIds = new Set(current.performanceContent.quickActions.map((item) => item.id));
          createdId = next.performanceContent.quickActions.find((item) => !prevIds.has(item.id))?.id ?? '';
          return next;
        }
        case 'commandRules': {
          const next = addCommandRule(current);
          const prevIds = new Set(current.performanceContent.commands.rules.map((item) => item.id));
          createdId = next.performanceContent.commands.rules.find((item) => !prevIds.has(item.id))?.id ?? '';
          return next;
        }
      }
    });
    if (createdId.length > 0) selectActive(createdId);
  };

  const handleReset = () => {
    if (typeof window !== 'undefined') {
      const confirmed = window.confirm('确定将演出内容（待机演出/点击回应/快捷指令/表演指令）恢复为内置默认吗？当前内容会被覆盖（可撤销）。');
      if (!confirmed) return;
    }
    apply((current) => resetPerformanceContent(current));
    setSelectedIds({ ambient: null, clicks: null, quickActions: null, commandRules: null });
  };

  const renderListItems = () => {
    if (kind === 'ambient') {
      return content.ambient.map((entry) => {
        const selected = entry.id === activeId;
        return (
          <li key={entry.id}>
            <div className={selected ? 'line-row line-row-selected' : 'line-row'}>
              <button type="button" className="line-row-main" onClick={() => selectActive(entry.id)} aria-pressed={selected}>
                <span className="line-row-head">
                  <code className="mono line-row-id">{entry.id}</code>
                  <span className="perf-chip">{ACTION_LABEL_TEXT[entry.action] ?? entry.action}</span>
                  <span className="perf-chip perf-chip-mood">{EMOTION_LABEL_TEXT[entry.emotion]}</span>
                  {entry.effect ? <span className="perf-chip perf-chip-effect">{entry.effect}</span> : null}
                  {entry.minLevel ? <span className="perf-chip perf-chip-muted">{LEVEL_LABEL_TEXT[entry.minLevel]}+</span> : null}
                </span>
                <span className="line-row-text">{entry.text.trim().length === 0 ? <span className="perf-muted">（空台词）</span> : truncateText(entry.text, 60)}</span>
                <span className="line-row-meta hint">
                  {entry.moods?.length ? `心情：${entry.moods.map((mood) => MOOD_LABEL_TEXT[mood]).join('/')} · ` : ''}
                  {entry.times?.length ? `时段：${entry.times.map((time) => TIME_OF_DAY_LABEL_TEXT[time]).join('/')} · ` : ''}
                  权重 {entry.weight ?? 1}
                </span>
              </button>
            </div>
          </li>
        );
      });
    }
    if (kind === 'clicks') {
      return content.clicks.map((entry) => {
        const selected = entry.id === activeId;
        return (
          <li key={entry.id}>
            <div className={selected ? 'line-row line-row-selected' : 'line-row'}>
              <button type="button" className="line-row-main" onClick={() => selectActive(entry.id)} aria-pressed={selected}>
                <span className="line-row-head">
                  <code className="mono line-row-id">{entry.id}</code>
                  {entry.action ? <span className="perf-chip">{ACTION_LABEL_TEXT[entry.action] ?? entry.action}</span> : null}
                  {entry.emotion ? <span className="perf-chip perf-chip-mood">{EMOTION_LABEL_TEXT[entry.emotion]}</span> : null}
                  {entry.effect ? <span className="perf-chip perf-chip-effect">{entry.effect}</span> : null}
                  {entry.minLevel ? <span className="perf-chip perf-chip-muted">{LEVEL_LABEL_TEXT[entry.minLevel]}+</span> : null}
                </span>
                <span className="line-row-text">{entry.text.trim().length === 0 ? <span className="perf-muted">（空台词）</span> : truncateText(entry.text, 60)}</span>
              </button>
            </div>
          </li>
        );
      });
    }
    if (kind === 'quickActions') {
      return content.quickActions.map((entry) => {
        const selected = entry.id === activeId;
        return (
          <li key={entry.id}>
            <div className={selected ? 'line-row line-row-selected' : 'line-row'}>
              <button type="button" className="line-row-main" onClick={() => selectActive(entry.id)} aria-pressed={selected}>
                <span className="line-row-head">
                  <code className="mono line-row-id">{entry.id}</code>
                  <span className="perf-chip">{entry.label || '（未命名）'}</span>
                </span>
                <span className="line-row-text">{entry.prompt || '（空内容）'}</span>
              </button>
            </div>
          </li>
        );
      });
    }
    return content.commands.rules.map((rule) => {
      const selected = rule.id === activeId;
      return (
        <li key={rule.id}>
          <div className={selected ? 'line-row line-row-selected' : 'line-row'}>
            <button type="button" className="line-row-main" onClick={() => selectActive(rule.id)} aria-pressed={selected}>
              <span className="line-row-head">
                <code className="mono line-row-id">{rule.id}</code>
                <span className="perf-chip">{rule.label || '（未命名）'}</span>
                <span className="perf-chip perf-chip-mood">{ACTION_LABEL_TEXT[rule.action] ?? rule.action}</span>
                {rule.effect ? <span className="perf-chip perf-chip-effect">{rule.effect}</span> : null}
              </span>
              <span className="line-row-text">{rule.line || '（空台词）'}</span>
              <span className="line-row-meta hint">规则 {rule.patterns.length} 条</span>
            </button>
          </div>
        </li>
      );
    });
  };

  const listHeading =
    kind === 'ambient'
      ? `待机主动演出 ${content.ambient.length} 条`
      : kind === 'clicks'
        ? `点击回应 ${content.clicks.length} 条`
        : kind === 'quickActions'
          ? `聊天快捷指令 ${content.quickActions.length} 条`
          : `表演指令规则 ${content.commands.rules.length} 条`;

  return (
    <div className="line-layout">
      <section className="line-toolbar perf-card">
        <div className="line-toolbar-note">
          <span>
            <strong>演出内容配置</strong> · 导出为 config/performance/content.json · 桌面端校验不通过时整体回退内置默认
          </span>
          <span className="perf-chip-row">
            {CONTENT_SECTIONS.map((sectionKind) => {
              const active = sectionKind === kind;
              const count = listIds[sectionKind].length;
              return (
                <button
                  key={sectionKind}
                  type="button"
                  className={active ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
                  aria-pressed={active}
                  onClick={() => setKind(sectionKind)}
                >
                  {PERFORMANCE_CONTENT_LIST_LABELS[sectionKind]}（{count}）
                </button>
              );
            })}
          </span>
        </div>
        {contentIssues.length > 0 ? (
          <div className={`perf-section ${contentIssues.some((issue) => issue.severity === 'error') ? 'perf-section-warn' : ''}`}>
            <ul className="perf-issue-list">
              {contentIssues.map((issue, index) => (
                <li key={`${issue.code}-${issue.path ?? ''}-${index}`} className={`perf-issue perf-issue-${issue.severity}`}>
                  <span className={issue.severity === 'error' ? 'badge badge-error' : 'badge badge-warn'}>
                    {issue.severity === 'error' ? '错误' : '告警'}
                  </span>
                  <span className="perf-issue-message">{issue.message}</span>
                  <span className="perf-issue-meta">
                    <code>{issue.code}</code>
                    {issue.path ? <span> · {issue.path}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <div className="line-body">
        <section className="line-list perf-card" aria-label={listHeading}>
          <div className="line-toolbar-note">
            <strong>{listHeading}</strong>
            <span className="perf-chip-row">
              <button type="button" className="btn btn-primary btn-sm" onClick={handleAdd}>
                新增
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={handleReset}>
                恢复默认
              </button>
            </span>
          </div>
          {ids.length === 0 ? (
            <div className="perf-empty">
              <strong>暂无条目</strong>
              <p>点击「新增」创建一条内容，或「恢复默认」载入内置配置。</p>
            </div>
          ) : (
            <ul className="line-rows">{renderListItems()}</ul>
          )}
          {kind === 'commandRules' ? (
            <CommandGlobalEditor commands={content.commands} {...editHandlers} />
          ) : null}
        </section>

        <aside className="perf-card" aria-label="演出内容编辑">
          {activeAmbient ? (
            <AmbientEditor
              key={activeAmbient.id}
              entry={activeAmbient}
              onDelete={() => apply((current) => removeAmbientEntry(current, activeAmbient.id))}
              {...editHandlers}
            />
          ) : null}
          {activeClick ? (
            <ClickEditor
              key={activeClick.id}
              entry={activeClick}
              onDelete={() => apply((current) => removeClickEntry(current, activeClick.id))}
              {...editHandlers}
            />
          ) : null}
          {activeQuick ? (
            <QuickActionEditor
              key={activeQuick.id}
              entry={activeQuick}
              onDelete={() => apply((current) => removeQuickAction(current, activeQuick.id))}
              {...editHandlers}
            />
          ) : null}
          {activeRule ? (
            <CommandRuleEditor
              key={activeRule.id}
              rule={activeRule}
              onDelete={() => apply((current) => removeCommandRule(current, activeRule.id))}
              {...editHandlers}
            />
          ) : null}
          {!activeAmbient && !activeClick && !activeQuick && !activeRule ? (
            <div className="perf-empty">
              <strong>未选中条目</strong>
              <p>在左侧列表选择一条内容进行编辑。</p>
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

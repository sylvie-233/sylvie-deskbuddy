'use client';

import { useEffect, useMemo, useState } from 'react';
import type { MoodLabel } from '@deskbuddy/types';
import {
  ACTION_LABEL_TEXT,
  DEFAULT_ASSET_FALLBACK_CHAIN,
  EMOTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  getModelActionInfos,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  removeMappingEntry,
  resolveAssetKey,
  setFallbackChain,
  setMappingEntry,
} from '../../lib';
import type {
  EditorProject,
  MappingKind,
  PET_ACTIONS,
  PET_EMOTIONS,
  ValidationIssue,
} from '../../lib';
import { useEditorStore } from '../../store/editorStore';
import {
  MAPPING_KIND_LABEL,
  MAPPING_REQUIRED_PATTERNS,
  analyzeMappingRow,
  describeAnimationTags,
  effectReferenceList,
  explainSampleResolution,
  expandFallbackPattern,
  fallbackChainIssues,
  mappingKeyOptions,
  mappingSampleNameOptions,
  mappingTable,
  moveChainItem,
} from './performanceHelpers';
import type { AssetKind } from './performanceHelpers';

const CUSTOM_KEY = '__custom__';
const MAPPING_KINDS: readonly MappingKind[] = ['actions', 'emotions', 'effects'];

/**
 * 素材回退链默认值与 @deskbuddy/core 的 ASSET_FALLBACK_CHAIN 保持一致：
 * {kind}:{mood}:{name} → {kind}:neutral:{name} → {kind}:idle。
 * 为避免编辑器新增 core 运行时依赖，这里复用本地镜像常量 DEFAULT_ASSET_FALLBACK_CHAIN
 * （apps/editor/src/lib/constants.ts），修改时需同步 packages/core/src/constants.ts。
 */

type UpdateProject = (updater: (project: EditorProject) => EditorProject) => void;

function keyOptionLabel(kind: MappingKind, key: string): string {
  if (kind === 'actions') {
    const label = ACTION_LABEL_TEXT[key as (typeof PET_ACTIONS)[number]];
    return label ? `${label}（${key}）` : key;
  }
  if (kind === 'emotions') {
    const label = EMOTION_LABEL_TEXT[key as (typeof PET_EMOTIONS)[number]];
    return label ? `${label}（${key}）` : key;
  }
  return key;
}

function kindHint(kind: MappingKind): string {
  if (kind === 'actions') return '候选 action 与动画 tags.action 的逻辑名 → 动画/资源名';
  if (kind === 'emotions') return '候选 emotion 与动画 tags.emotion 的逻辑名 → 动画/资源名';
  return '候选 effects 与帧/动画名的逻辑名 → 特效资源名';
}

function valuePlaceholder(kind: MappingKind): string {
  if (kind === 'actions') return '资源名，如 idle / wave / happy_idle';
  if (kind === 'emotions') return '资源名，如 neutral / happy / shy';
  return '特效资源名，如 sparkle / heart';
}

// ─────────────────────────────────────────────────────────────
// 映射行内编辑
// ─────────────────────────────────────────────────────────────

interface MappingRowEditorProps {
  project: EditorProject;
  kind: MappingKind;
  entryKey: string;
  value: string;
  updateProject: UpdateProject;
  onRemove: () => void;
}

function MappingRowEditor({ project, kind, entryKey, value, updateProject, onRemove }: MappingRowEditorProps) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);

  const commit = () => {
    setFocused(false);
    const next = draft.trim();
    if (next !== value.trim()) {
      updateProject((current) => setMappingEntry(current, kind, entryKey, next));
    }
    if (next !== draft) setDraft(next);
  };

  const analysis = analyzeMappingRow(project, kind, entryKey, value);
  const unmatched = !analysis.matched;
  const matchedParts: string[] = [];
  if (analysis.matchedAnimations.length > 0) {
    matchedParts.push(`动画：${analysis.matchedAnimations.join('、')}`);
  }
  if (analysis.matchedFrames.length > 0) matchedParts.push(`帧：${analysis.matchedFrames.join('、')}`);
  if (analysis.matchedCandidates.length > 0) {
    matchedParts.push(`候选：${analysis.matchedCandidates.join('、')}`);
  }
  const emptyValue = value.trim().length === 0;

  return (
    <tr className={unmatched ? 'map-row map-row-warn' : 'map-row'}>
      <td className="map-key-cell">
        <code className="mono map-key">{entryKey}</code>
        {kind !== 'effects' ? <span className="hint map-key-label">{keyOptionLabel(kind, entryKey)}</span> : null}
      </td>
      <td className="map-value-cell">
        <input
          className={emptyValue ? 'input input-sm mono map-value-input is-empty' : 'input input-sm mono map-value-input'}
          value={draft}
          spellCheck={false}
          aria-label={`${MAPPING_KIND_LABEL[kind]}映射「${entryKey}」的资源值`}
          onChange={(changeEvent) => setDraft(changeEvent.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={commit}
          onKeyDown={(keyEvent) => {
            if (keyEvent.key === 'Enter') {
              keyEvent.preventDefault();
              keyEvent.currentTarget.blur();
            } else if (keyEvent.key === 'Escape') {
              setDraft(value);
              keyEvent.currentTarget.blur();
            }
          }}
        />
        {emptyValue ? <span className="field-error">资源值为空（校验错误）</span> : null}
      </td>
      <td className="map-match-cell">
        {unmatched ? (
          <>
            <span className="badge badge-warn">未匹配动画/标签</span>
            <span className="hint map-match-hint">
              {kind === 'actions'
                ? '动画 tags.action / 动画名 / 候选 action 均未命中，运行时将走回退链'
                : kind === 'emotions'
                  ? '动画 tags.emotion / 动画名 / 候选 emotion 均未命中，运行时将走回退链'
                  : '动画名 / 帧名 / 候选 effects 均未命中，运行时将走回退链'}
            </span>
          </>
        ) : (
          <>
            <span className="badge badge-ok">已匹配</span>
            <span className="hint map-match-hint">{matchedParts.join('；')}</span>
          </>
        )}
      </td>
      <td className="map-actions-cell">
        <button type="button" className="btn btn-xs btn-danger" onClick={onRemove}>
          删除
        </button>
      </td>
    </tr>
  );
}

// ─────────────────────────────────────────────────────────────
// 单张映射表卡片
// ─────────────────────────────────────────────────────────────

interface MappingTableCardProps {
  project: EditorProject;
  kind: MappingKind;
  issues: readonly ValidationIssue[];
  updateProject: UpdateProject;
}

function MappingTableCard({ project, kind, issues, updateProject }: MappingTableCardProps) {
  const table = mappingTable(project.assetMapping, kind);
  const entries = Object.entries(table);
  const modelActionNames =
    kind === 'actions'
      ? getModelActionInfos(project.characterModel?.document).map((info) => info.action)
      : [];
  const options = mappingKeyOptions(kind, modelActionNames);
  const [selectedKey, setSelectedKey] = useState('');
  const [customKey, setCustomKey] = useState('');
  const [newValue, setNewValue] = useState('');

  const label = MAPPING_KIND_LABEL[kind];
  const existingKeys = useMemo(() => new Set(Object.keys(table)), [table]);
  const addKey = selectedKey === CUSTOM_KEY ? customKey.trim() : selectedKey;
  const keyExists = addKey.length > 0 && existingKeys.has(addKey);
  const canAdd = addKey.length > 0 && newValue.trim().length > 0;

  const tableIssues = issues.filter(
    (issue) =>
      issue.path === `assetMapping.${kind}` ||
      (typeof issue.path === 'string' && issue.path.startsWith(`assetMapping.${kind}.`)),
  );
  const unmatchedCount = entries.reduce((count, [entryKey, value]) => {
    return count + (analyzeMappingRow(project, kind, entryKey, value).matched ? 0 : 1);
  }, 0);

  const handleKeyChange = (next: string) => {
    setSelectedKey(next);
    if (next !== '' && next !== CUSTOM_KEY && Object.prototype.hasOwnProperty.call(table, next)) {
      setNewValue(table[next] ?? '');
    } else {
      setNewValue('');
    }
  };

  const handleAdd = () => {
    if (!canAdd) return;
    const keyToWrite = addKey;
    const valueToWrite = newValue.trim();
    updateProject((current) => setMappingEntry(current, kind, keyToWrite, valueToWrite));
    setSelectedKey('');
    setCustomKey('');
    setNewValue('');
  };

  const handleRemove = (entryKey: string) => {
    const analysis = analyzeMappingRow(project, kind, entryKey, table[entryKey] ?? '');
    if (analysis.matchedCandidates.length > 0 && typeof window !== 'undefined') {
      const confirmed = window.confirm(
        `映射键「${entryKey}」被候选 ${analysis.matchedCandidates.join('、')} 引用，删除后会产生悬空引用（校验器会报错），确定删除吗？`,
      );
      if (!confirmed) return;
    }
    updateProject((current) => removeMappingEntry(current, kind, entryKey));
  };

  return (
    <section className={`map-card perf-card map-card-${kind}`} aria-label={`${label}映射表`}>
      <header className="map-card-head">
        <div>
          <h3 className="perf-card-title">
            {label}映射 <code className="mono map-kind-code">{kind}</code>
            <span className="badge badge-muted">{entries.length} 项</span>
            {unmatchedCount > 0 ? (
              <span className="badge badge-warn">{unmatchedCount} 项未匹配</span>
            ) : entries.length > 0 ? (
              <span className="badge badge-ok">全部匹配</span>
            ) : null}
          </h3>
          <p className="hint">key → 资源名；{kindHint(kind)}。</p>
        </div>
      </header>

      <div className="cand-table-wrap">
        <table className="cand-table map-table">
          <thead>
            <tr>
              <th>键（key）</th>
              <th>资源名（value）</th>
              <th>动画 / 标签匹配</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 ? (
              <tr>
                <td colSpan={4} className="map-empty-cell">
                  暂无{label}映射；在下方添加行，或在候选池悬空引用处点击「在映射中补充」。
                </td>
              </tr>
            ) : (
              entries.map(([entryKey, value]) => (
                <MappingRowEditor
                  key={`${kind}:${entryKey}`}
                  project={project}
                  kind={kind}
                  entryKey={entryKey}
                  value={value}
                  updateProject={updateProject}
                  onRemove={() => handleRemove(entryKey)}
                />
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="map-add-row">
        <select
          className="select select-sm map-add-key"
          value={selectedKey}
          onChange={(changeEvent) => handleKeyChange(changeEvent.target.value)}
          aria-label={`新增${label}映射的键`}
        >
          <option value="">选择键…</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {keyOptionLabel(kind, option)}
              {existingKeys.has(option) ? '（已映射，可更新）' : ''}
            </option>
          ))}
          <option value={CUSTOM_KEY}>自定义键…</option>
        </select>
        {selectedKey === CUSTOM_KEY ? (
          <input
            className="input input-sm mono map-add-custom"
            value={customKey}
            onChange={(changeEvent) => setCustomKey(changeEvent.target.value)}
            placeholder="输入自定义键"
            aria-label={`自定义${label}映射键`}
            spellCheck={false}
          />
        ) : null}
        <input
          className="input input-sm mono map-add-value"
          value={newValue}
          onChange={(changeEvent) => setNewValue(changeEvent.target.value)}
          onKeyDown={(keyEvent) => {
            if (keyEvent.key === 'Enter') {
              keyEvent.preventDefault();
              handleAdd();
            }
          }}
          placeholder={valuePlaceholder(kind)}
          aria-label={`${label}映射资源值`}
          spellCheck={false}
        />
        <button type="button" className="btn btn-sm btn-primary" onClick={handleAdd} disabled={!canAdd}>
          {keyExists ? '更新映射' : '添加映射'}
        </button>
      </div>
      <p className="hint map-add-hint">
        {selectedKey === CUSTOM_KEY
          ? '自定义键会按输入原样写入映射表；添加后可在上方表格内联编辑。'
          : '可从枚举/常见名中选择键，也可自定义键；key 与资源值均不能为空。'}
      </p>

      {tableIssues.length > 0 ? (
        <ul className="perf-issue-list map-table-issues">
          {tableIssues.map((issue, index) => (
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
                {issue.path ? <span> · {issue.path}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

// ─────────────────────────────────────────────────────────────
// 回退链编辑
// ─────────────────────────────────────────────────────────────

interface ChainPatternRowProps {
  index: number;
  total: number;
  pattern: string;
  onCommit: (index: number, pattern: string) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onRemove: (index: number) => void;
}

function ChainPatternRow({ index, total, pattern, onCommit, onMove, onRemove }: ChainPatternRowProps) {
  const [draft, setDraft] = useState(pattern);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(pattern);
  }, [pattern, focused]);

  const commit = () => {
    setFocused(false);
    if (draft !== pattern) onCommit(index, draft);
  };

  const blank = pattern.trim().length === 0;

  return (
    <li className={blank ? 'map-chain-row map-chain-row-blank' : 'map-chain-row'}>
      <span className="map-chain-index" aria-hidden="true">
        {index + 1}
      </span>
      <div className="map-chain-input-wrap">
        <input
          className="input input-sm mono map-chain-input"
          value={draft}
          spellCheck={false}
          aria-label={`回退链第 ${index + 1} 项模式`}
          onChange={(changeEvent) => setDraft(changeEvent.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={commit}
          onKeyDown={(keyEvent) => {
            if (keyEvent.key === 'Enter') {
              keyEvent.preventDefault();
              keyEvent.currentTarget.blur();
            } else if (keyEvent.key === 'Escape') {
              setDraft(pattern);
              keyEvent.currentTarget.blur();
            }
          }}
        />
        {blank ? <span className="field-error">条目为空：请填写回退模式，或删除该项</span> : null}
      </div>
      <div className="map-chain-actions">
        <button
          type="button"
          className="btn btn-xs"
          disabled={index === 0}
          onClick={() => onMove(index, -1)}
          title="上移（提高优先级）"
          aria-label={`上移第 ${index + 1} 项`}
        >
          ↑ 上移
        </button>
        <button
          type="button"
          className="btn btn-xs"
          disabled={index === total - 1}
          onClick={() => onMove(index, 1)}
          title="下移（降低优先级）"
          aria-label={`下移第 ${index + 1} 项`}
        >
          ↓ 下移
        </button>
        <button
          type="button"
          className="btn btn-xs btn-danger"
          disabled={total <= 1}
          onClick={() => onRemove(index)}
          title={total <= 1 ? '至少保留一项' : '删除该项'}
        >
          删除
        </button>
      </div>
    </li>
  );
}

interface FallbackChainEditorProps {
  project: EditorProject;
  updateProject: UpdateProject;
}

function FallbackChainEditor({ project, updateProject }: FallbackChainEditorProps) {
  const rawChain = project.assetMapping.fallbackChain;
  const chain = Array.isArray(rawChain) ? rawChain : [];
  const issues = fallbackChainIssues(chain);

  const patternByRole = (role: 'mood' | 'neutral' | 'idle'): string => {
    if (role === 'mood') {
      const found = chain.find((item) => item.includes('{mood}') && item.includes('{name}'));
      return found ?? MAPPING_REQUIRED_PATTERNS[0] ?? '{kind}:{mood}:{name}';
    }
    if (role === 'neutral') {
      const found = chain.find((item) => item.includes('neutral') && item.includes('{name}'));
      return found ?? MAPPING_REQUIRED_PATTERNS[1] ?? '{kind}:neutral:{name}';
    }
    const found = chain.find((item) => !item.includes('{name}') && item.includes('idle'));
    return found ?? MAPPING_REQUIRED_PATTERNS[2] ?? '{kind}:idle';
  };

  const handleCommit = (index: number, pattern: string) => {
    updateProject((current) => {
      const currentChain = [...current.assetMapping.fallbackChain];
      if (index < 0 || index >= currentChain.length || currentChain[index] === pattern) return current;
      currentChain[index] = pattern;
      return setFallbackChain(current, currentChain);
    });
  };

  const handleMove = (index: number, delta: -1 | 1) => {
    updateProject((current) =>
      setFallbackChain(current, moveChainItem(current.assetMapping.fallbackChain, index, delta)),
    );
  };

  const handleRemove = (index: number) => {
    updateProject((current) => {
      const currentChain = [...current.assetMapping.fallbackChain];
      if (currentChain.length <= 1) return current;
      currentChain.splice(index, 1);
      return setFallbackChain(current, currentChain);
    });
  };

  const handleAdd = () => {
    updateProject((current) => setFallbackChain(current, [...current.assetMapping.fallbackChain, '{kind}:{mood}:{name}']));
  };

  const handleReset = () => {
    updateProject((current) => setFallbackChain(current, [...DEFAULT_ASSET_FALLBACK_CHAIN]));
  };

  const isDefault =
    chain.length === DEFAULT_ASSET_FALLBACK_CHAIN.length &&
    chain.every((pattern, index) => pattern === DEFAULT_ASSET_FALLBACK_CHAIN[index]);

  return (
    <section className="map-chain-card perf-card" aria-label="素材回退链">
      <header className="map-card-head">
        <div>
          <h3 className="perf-card-title">
            素材回退链
            <span className="badge badge-muted">{chain.length} 级</span>
            {issues.length > 0 ? (
              <span className="badge badge-error">{issues.length} 项问题</span>
            ) : (
              <span className="badge badge-ok">校验通过</span>
            )}
          </h3>
          <p className="hint">
            解析动作 / 情绪 / 特效时按顺序尝试；支持 <code className="mono">{'{kind}'}</code>、
            <code className="mono">{'{mood}'}</code>、<code className="mono">{'{name}'}</code> 占位，默认链与 core
            ASSET_FALLBACK_CHAIN 一致。至少保留 1 项。
          </p>
        </div>
        <div className="map-chain-head-actions">
          <button type="button" className="btn btn-sm" onClick={handleAdd}>
            添加条目
          </button>
          <button type="button" className="btn btn-sm" onClick={handleReset} disabled={isDefault}>
            恢复默认回退链
          </button>
        </div>
      </header>

      <div className="map-flow" aria-label="回退流转示意">
        <div className="map-flow-node">
          <span className="map-flow-label">心情资源</span>
          <code className="mono">{patternByRole('mood')}</code>
          <span className="hint">优先命中候选当前心情对应的动作 / 情绪 / 特效资源。</span>
        </div>
        <span className="map-flow-arrow" aria-hidden="true">
          →
        </span>
        <div className="map-flow-node">
          <span className="map-flow-label">neutral 回退</span>
          <code className="mono">{patternByRole('neutral')}</code>
          <span className="hint">当前心情资源缺失时退回 neutral 版本，避免情绪跳变。</span>
        </div>
        <span className="map-flow-arrow" aria-hidden="true">
          →
        </span>
        <div className="map-flow-node">
          <span className="map-flow-label">基础 idle</span>
          <code className="mono">{patternByRole('idle')}</code>
          <span className="hint">仍然缺失时回退基础 idle，保证演出不空白。</span>
        </div>
      </div>
      <p className="hint map-flow-note">
        回退指向「心情资源 → neutral → 基础 idle」；实际解析顺序由 <code className="mono">resolveAssetKey</code>{' '}
        执行：带 {'{name}'} 的链模式（按链顺序）→ 直接逻辑键 name → 基础 idle 模式 / idle。可插入自定义模式调整优先级，但必须保留上述三条必需模式（否则{' '}
        <code className="mono">FALLBACK_CHAIN_INVALID</code>）。
      </p>

      <ol className="map-chain-list">
        {chain.length === 0 ? (
          <li className="map-chain-empty hint">回退链为空：请添加条目并补全必需模式，或点击「恢复默认回退链」。</li>
        ) : (
          chain.map((pattern, index) => (
            <ChainPatternRow
              key={`${index}-${chain.length}`}
              index={index}
              total={chain.length}
              pattern={pattern}
              onCommit={handleCommit}
              onMove={handleMove}
              onRemove={handleRemove}
            />
          ))
        )}
      </ol>

      {issues.length > 0 ? (
        <ul className="perf-issue-list">
          {issues.map((message) => (
            <li key={message} className="perf-issue perf-issue-error">
              <span className="badge badge-error">错误</span>
              <span className="perf-issue-message">{message}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ok-note">已包含必需模式：心情资源 → neutral → 基础 idle。</p>
      )}
    </section>
  );
}

// ─────────────────────────────────────────────────────────────
// 实时解析示例
// ─────────────────────────────────────────────────────────────

function SampleResolutionCard({ project }: { project: EditorProject }) {
  const [sampleKind, setSampleKind] = useState<AssetKind>('action');
  const [sampleMood, setSampleMood] = useState<MoodLabel>('happy');
  const [sampleName, setSampleName] = useState('');

  const nameOptions = useMemo(() => mappingSampleNameOptions(project, sampleKind), [project, sampleKind]);
  const effectiveName =
    sampleName.length > 0 && nameOptions.includes(sampleName) ? sampleName : (nameOptions[0] ?? '');

  const rawResolved =
    effectiveName.length > 0
      ? resolveAssetKey(sampleKind, effectiveName, sampleMood, project.assetMapping)
      : undefined;
  const resolution =
    effectiveName.length > 0 ? explainSampleResolution(project, sampleKind, effectiveName, sampleMood) : null;

  const chainPatterns =
    Array.isArray(project.assetMapping.fallbackChain) && project.assetMapping.fallbackChain.length > 0
      ? project.assetMapping.fallbackChain
      : [...DEFAULT_ASSET_FALLBACK_CHAIN];
  const expandedChain = chainPatterns.map((pattern, index) => ({
    index,
    pattern,
    expanded: expandFallbackPattern(pattern, sampleKind, sampleMood, effectiveName),
  }));
  const hitExpanded = expandedChain.find((item) => item.expanded === rawResolved)?.expanded;

  const handleKindChange = (nextKind: AssetKind) => {
    setSampleKind(nextKind);
    setSampleName('');
  };

  const resolvedKey = rawResolved ?? resolution?.resolvedKey;

  return (
    <section className="map-sample-card perf-card" aria-label="实时解析示例">
      <header className="map-card-head">
        <div>
          <h3 className="perf-card-title">
            实时解析示例
            <span className="badge badge-info">resolveAssetKey</span>
          </h3>
          <p className="hint">
            使用当前映射表与回退链实时解析；修改上方映射行、回退链或切换示例后立即重算，与模拟器 / 运行时同一口径。
          </p>
        </div>
      </header>

      <div className="map-sample-controls">
        <label className="perf-field">
          <span className="field-label">类别</span>
          <select
            className="select select-sm"
            value={sampleKind}
            onChange={(changeEvent) => handleKindChange(changeEvent.target.value as AssetKind)}
          >
            <option value="action">动作（action）</option>
            <option value="emotion">情绪（emotion）</option>
            <option value="effect">特效（effect）</option>
          </select>
        </label>
        <label className="perf-field">
          <span className="field-label">当前心情（mood）</span>
          <select
            className="select select-sm"
            value={sampleMood}
            onChange={(changeEvent) => setSampleMood(changeEvent.target.value as MoodLabel)}
          >
            {MOOD_LABELS.map((mood) => (
              <option key={mood} value={mood}>
                {MOOD_LABEL_TEXT[mood]}（{mood}）
              </option>
            ))}
          </select>
        </label>
        <label className="perf-field">
          <span className="field-label">逻辑名（name）</span>
          <select
            className="select select-sm"
            value={effectiveName}
            onChange={(changeEvent) => setSampleName(changeEvent.target.value)}
          >
            {nameOptions.map((name) => (
              <option key={name} value={name}>
                {kindOptionText(sampleKind, name)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {effectiveName.length === 0 ? (
        <p className="hint">暂无可选逻辑名。</p>
      ) : (
        <>
          <div className="map-sample-result">
            <div className="map-sample-result-main">
              <span className="field-label">解析结果（resolvedKey）</span>
              {resolvedKey ? (
                <code className="mono map-resolved-key">{resolvedKey}</code>
              ) : (
                <span className="badge badge-warn">未解析（undefined → 运行时回退 idle）</span>
              )}
            </div>
            <div className="map-sample-badges">
              {resolution?.usedFallback ? (
                <span className="badge badge-warn">走了回退</span>
              ) : (
                <span className="badge badge-ok">首选命中</span>
              )}
              {resolution ? <span className="badge badge-info">{resolution.matchedLabel}</span> : null}
            </div>
          </div>

          <dl className="kv-grid map-sample-kv">
            <dt>示例输入</dt>
            <dd className="mono">
              kind={sampleKind}, name={effectiveName}, mood={sampleMood}
            </dd>
            <dt>映射资源值</dt>
            <dd>
              {resolution?.resourceValue !== undefined ? (
                <code className="mono">{resolution.resourceValue}</code>
              ) : (
                <span className="perf-muted">映射表中未找到对应资源值</span>
              )}
            </dd>
            <dt>命中模式</dt>
            <dd>
              {resolution?.matchedPattern ? (
                <code className="mono">{resolution.matchedPattern}</code>
              ) : (
                <span className="perf-muted">非链模式命中（直接键 / 映射值 / idle 回退）</span>
              )}
            </dd>
          </dl>

          <div className="map-sample-chain">
            <span className="field-label">回退链按当前示例展开（{sampleKind} / {sampleMood} / {effectiveName}）</span>
            <ol className="map-expanded-list">
              {expandedChain.map((item) => {
                const hit = resolvedKey !== undefined && item.expanded === resolvedKey;
                return (
                  <li key={`${item.index}-${item.pattern}`} className={hit ? 'map-expanded-item is-hit' : 'map-expanded-item'}>
                    <span className="map-expanded-index">{item.index + 1}</span>
                    <code className="mono map-expanded-pattern">{item.pattern}</code>
                    <span className="perf-muted" aria-hidden="true">
                      →
                    </span>
                    <code className="mono map-expanded-key">{item.expanded}</code>
                    {hit ? <span className="badge badge-ok">命中</span> : null}
                  </li>
                );
              })}
            </ol>
            <p className="hint">
              {resolvedKey === undefined
                ? '所有链模式与直接键均未命中映射表：结果为 undefined，运行时回退到 idle。'
                : rawResolved === effectiveName
                  ? `回退链模式均未命中，改为命中直接逻辑键「${effectiveName}」。`
                  : hitExpanded !== undefined
                    ? `命中展开键「${resolvedKey}」；若同时存在多个命中，按链顺序取第一个带 {name} 的模式。`
                    : `结果「${resolvedKey}」来自基础 idle / 映射值回退。`}
            </p>
          </div>
        </>
      )}
    </section>
  );
}

function kindOptionText(kind: AssetKind, name: string): string {
  if (kind === 'action') {
    const label = ACTION_LABEL_TEXT[name as (typeof PET_ACTIONS)[number]];
    return label ? `${label}（${name}）` : name;
  }
  if (kind === 'emotion') {
    const label = EMOTION_LABEL_TEXT[name as (typeof PET_EMOTIONS)[number]];
    return label ? `${label}（${name}）` : name;
  }
  return name;
}

// ─────────────────────────────────────────────────────────────
// 特效名引用与动画标签一览
// ─────────────────────────────────────────────────────────────

function EffectReferenceCard({ project, updateProject }: { project: EditorProject; updateProject: UpdateProject }) {
  const references = effectReferenceList(project);
  const effectsTable = mappingTable(project.assetMapping, 'effects');
  const unmappedCount = references.filter((item) => !item.mapped).length;

  return (
    <section className="map-effects-ref perf-card" aria-label="特效名引用一览">
      <header className="map-card-head">
        <div>
          <h3 className="perf-card-title">
            特效名引用一览
            <span className="badge badge-muted">{references.length} 个</span>
            {unmappedCount > 0 ? (
              <span className="badge badge-warn">{unmappedCount} 个未映射</span>
            ) : (
              <span className="badge badge-ok">全部已映射</span>
            )}
          </h3>
          <p className="hint">合并候选 effects、映射表键与常见特效名；未映射的特效在模拟/运行时按回退链解析。</p>
        </div>
      </header>
      <div className="cand-table-wrap">
        <table className="cand-table map-effect-table">
          <thead>
            <tr>
              <th>特效名</th>
              <th>来源</th>
              <th>映射资源</th>
              <th>候选引用</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {references.map((item) => (
              <tr key={item.name} className={item.mapped ? 'map-row' : 'map-row map-row-warn'}>
                <td className="mono">{item.name}</td>
                <td>
                  {item.known ? <span className="badge badge-info">常见特效名</span> : null}{' '}
                  {item.candidateIds.length > 0 ? (
                    <span className="badge badge-accent">候选引用</span>
                  ) : (
                    <span className="badge badge-muted">预设 / 映射键</span>
                  )}
                </td>
                <td>
                  {item.mapped ? (
                    <span className="mono">{effectsTable[item.name]}</span>
                  ) : (
                    <span className="badge badge-warn">未映射</span>
                  )}
                </td>
                <td>
                  {item.candidateIds.length === 0 ? (
                    <span className="perf-muted">—</span>
                  ) : (
                    <span className="perf-chip-row">
                      {item.candidateIds.map((candidateId) => (
                        <span key={candidateId} className="perf-chip perf-chip-muted mono">
                          {candidateId}
                        </span>
                      ))}
                    </span>
                  )}
                </td>
                <td>
                  {item.mapped ? (
                    <span className="perf-muted">—</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-xs btn-accent"
                      onClick={() =>
                        updateProject((current) => setMappingEntry(current, 'effects', item.name, item.name))
                      }
                    >
                      在映射中补充
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function AnimationReferenceCard({ project }: { project: EditorProject }) {
  const rows = describeAnimationTags(project);
  const tagActions = Array.from(new Set(rows.map((row) => row.action).filter((value): value is string => Boolean(value))));
  const tagEmotions = Array.from(
    new Set(rows.map((row) => row.emotion).filter((value): value is string => Boolean(value))),
  );
  const frames = project.frames;

  return (
    <section className="map-anim-ref perf-card" aria-label="动画与标签一览">
      <header className="map-card-head">
        <div>
          <h3 className="perf-card-title">
            动画与标签一览
            <span className="badge badge-muted">{rows.length} 个动画</span>
            <span className="badge badge-muted">{frames.length} 帧</span>
          </h3>
          <p className="hint">
            动作映射优先匹配 <code className="mono">tags.action</code>，情绪映射优先匹配{' '}
            <code className="mono">tags.emotion</code>；也可按动画名或帧名匹配。
          </p>
        </div>
      </header>

      <div className="map-tag-summary">
        <div className="map-tag-row">
          <span className="field-label">tags.action 可用值</span>
          {tagActions.length === 0 ? (
            <span className="perf-muted">暂无动画设置 tags.action</span>
          ) : (
            <span className="perf-chip-row">
              {tagActions.map((value) => (
                <span key={value} className="perf-chip perf-chip-event mono">
                  {value}
                  {ACTION_LABEL_TEXT[value as (typeof PET_ACTIONS)[number]] ? (
                    <span className="perf-muted">（{ACTION_LABEL_TEXT[value as (typeof PET_ACTIONS)[number]]}）</span>
                  ) : null}
                </span>
              ))}
            </span>
          )}
        </div>
        <div className="map-tag-row">
          <span className="field-label">tags.emotion 可用值</span>
          {tagEmotions.length === 0 ? (
            <span className="perf-muted">暂无动画设置 tags.emotion</span>
          ) : (
            <span className="perf-chip-row">
              {tagEmotions.map((value) => (
                <span key={value} className="perf-chip perf-chip-mood mono">
                  {value}
                  {EMOTION_LABEL_TEXT[value as (typeof PET_EMOTIONS)[number]] ? (
                    <span className="perf-muted">（{EMOTION_LABEL_TEXT[value as (typeof PET_EMOTIONS)[number]]}）</span>
                  ) : null}
                </span>
              ))}
            </span>
          )}
        </div>
        <div className="map-tag-row">
          <span className="field-label">帧名（特效可按帧名匹配）</span>
          {frames.length === 0 ? (
            <span className="perf-muted">暂无帧</span>
          ) : (
            <span className="perf-chip-row">
              {frames.map((frame) => (
                <span key={frame.id} className="perf-chip perf-chip-muted mono" title={frame.id}>
                  {frame.name || frame.id}
                </span>
              ))}
            </span>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="hint">尚未创建动画；请先到「精灵表」页创建动画并设置标签，映射表的匹配提示才能命中。</p>
      ) : (
        <div className="cand-table-wrap">
          <table className="cand-table map-anim-table">
            <thead>
              <tr>
                <th>动画名</th>
                <th>帧数</th>
                <th>tags.action</th>
                <th>tags.emotion</th>
                <th>tags.event</th>
                <th>tags.mood</th>
                <th>tags.minLevel</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="map-row">
                  <td>
                    <span className="mono">{row.name}</span> <span className="hint mono">{row.id}</span>
                  </td>
                  <td className="mono cand-num">{row.frameCount}</td>
                  <td className="mono">{row.action ?? '—'}</td>
                  <td className="mono">{row.emotion ?? '—'}</td>
                  <td>
                    {EVENT_LABEL_TEXT[row.event as keyof typeof EVENT_LABEL_TEXT] ?? row.event}
                    {EVENT_LABEL_TEXT[row.event as keyof typeof EVENT_LABEL_TEXT] ? (
                      <span className="hint mono"> {row.event}</span>
                    ) : null}
                  </td>
                  <td>
                    {MOOD_LABEL_TEXT[row.mood as MoodLabel] ?? row.mood}
                    {MOOD_LABEL_TEXT[row.mood as MoodLabel] ? <span className="hint mono"> {row.mood}</span> : null}
                  </td>
                  <td>
                    {LEVEL_LABEL_TEXT[row.minLevel as keyof typeof LEVEL_LABEL_TEXT] ?? row.minLevel}
                    {LEVEL_LABEL_TEXT[row.minLevel as keyof typeof LEVEL_LABEL_TEXT] ? (
                      <span className="hint mono"> {row.minLevel}</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ─────────────────────────────────────────────────────────────
// 面板入口
// ─────────────────────────────────────────────────────────────

/**
 * 素材映射面板：动作 / 情绪 / 特效映射表（内联编辑、增删、未匹配高亮）、
 * 回退链排序编辑与流转说明、实时示例解析、特效名引用与动画标签一览。
 */
export default function MappingPanel() {
  const project = useEditorStore((state) => state.project);
  const issues = useEditorStore((state) => state.validationIssues);
  const updateProject = useEditorStore((state) => state.updateProject);

  const unmatchedTotal = useMemo(() => {
    let count = 0;
    for (const kind of MAPPING_KINDS) {
      for (const [entryKey, value] of Object.entries(mappingTable(project.assetMapping, kind))) {
        if (!analyzeMappingRow(project, kind, entryKey, value).matched) count += 1;
      }
    }
    return count;
  }, [project]);

  const chainLength = project.assetMapping.fallbackChain?.length ?? 0;

  return (
    <div className="map-panel" role="region" aria-label="素材映射">
      <header className="module-header map-module-header">
        <div className="module-heading">
          <h2 className="module-title">素材映射</h2>
          <p className="module-subtitle">
            动作 / 情绪 / 特效逻辑名到动画资源的映射与回退链（心情资源 → neutral → 基础 idle）；悬空或未匹配项会实时提示。
          </p>
        </div>
        <div className="map-header-stats">
          {MAPPING_KINDS.map((kind) => (
            <span key={kind} className="map-stat">
              <span className="map-stat-label">{MAPPING_KIND_LABEL[kind]}</span>
              <strong className="mono">{Object.keys(mappingTable(project.assetMapping, kind)).length}</strong>
            </span>
          ))}
          <span className="map-stat">
            <span className="map-stat-label">回退链</span>
            <strong className="mono">{chainLength}</strong>
          </span>
          {unmatchedTotal > 0 ? (
            <span className="badge badge-warn">未匹配 {unmatchedTotal} 项</span>
          ) : (
            <span className="badge badge-ok">映射均已匹配</span>
          )}
        </div>
      </header>

      <div className="map-body">
        <section className="map-tables-section" aria-label="映射表">
          <div className="map-tables-grid">
            {MAPPING_KINDS.map((kind) => (
              <MappingTableCard
                key={kind}
                project={project}
                kind={kind}
                issues={issues}
                updateProject={updateProject}
              />
            ))}
          </div>
        </section>

        <div className="map-two-col">
          <FallbackChainEditor project={project} updateProject={updateProject} />
          <SampleResolutionCard project={project} />
        </div>

        <div className="map-two-col">
          <EffectReferenceCard project={project} updateProject={updateProject} />
          <AnimationReferenceCard project={project} />
        </div>
      </div>
    </div>
  );
}

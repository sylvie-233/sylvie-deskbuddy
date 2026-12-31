'use client';

import { useMemo, useState } from 'react';
import type { AffinityLevel, MoodLabel, PerformanceEvent } from '@deskbuddy/types';
import NumberField from '../../components/NumberField';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  EMOTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PERFORMANCE_EVENTS,
  PERFORMANCE_EVENT_PRIORITY,
  compareLevelOpenness,
  resolvePerformanceTuning,
  simulatePerformance,
  simulateSequence,
  simulationAssetChain,
} from '../../lib';
import type { SimulationAssetKind, SimulationInput, SimulationResult } from '../../lib';
import { useEditorStore } from '../../store/editorStore';
import { MAPPING_KIND_LABEL, truncateText } from './performanceHelpers';

const SEQUENCE_STEPS = 5;
const OVERLAP_STEP_MS = 1200;

type InterruptibleOverride = 'auto' | 'true' | 'false';

function priorityText(event: PerformanceEvent): string {
  const priority = PERFORMANCE_EVENT_PRIORITY[event] ?? 0;
  if (event === 'idle') return `低（idle ${priority}，背景层，不抢占普通演出）`;
  if (priority >= 90) return `高（${event} ${priority}，可打断普通演出；锁定演出需 force）`;
  if (priority >= 70) return `中高（${event} ${priority}，可打断低于它的演出）`;
  return `常规（${event} ${priority}，可被更高优先级或同优先级可打断请求抢占）`;
}

function assetKindLabel(kind: SimulationAssetKind): string {
  if (kind === 'action') return MAPPING_KIND_LABEL.actions;
  if (kind === 'emotion') return MAPPING_KIND_LABEL.emotions;
  return MAPPING_KIND_LABEL.effects;
}

function fallbackReasonText(reason: SimulationResult['fallbackReason']): string {
  if (reason === 'no_candidate') return '没有满足事件/心情/关系阶段门槛的候选，core 生成回退脚本 fallback-<event>';
  if (reason === 'no_line') return '台词池未命中（或显式模板无效），使用 tuning.fallbackLine 渲染通用气泡';
  if (reason === 'asset_missing') return '门槛内候选的动作/情绪素材都无法解析，core 生成回退脚本 fallback-<event>';
  return '未触发回退';
}

function decisionText(decision: SimulationResult['decision']): string {
  if (decision.accepted) {
    if (decision.preempted) {
      return `accepted（抢占当前演出「${decision.preempted.candidateId}」）`;
    }
    if (decision.reason === 'accepted') return 'accepted（接受并开始新脚本）';
    return `${decision.reason}（接受）`;
  }
  if (decision.reason === 'rejected_locked') {
    return decision.queued
      ? `rejected_locked（当前不可打断，已入队最高优先级等待事件「${decision.queued}」）`
      : 'rejected_locked（当前不可打断，idle 请求不入队，直接拒绝）';
  }
  if (decision.reason === 'rejected_lower_priority') {
    return 'rejected_lower_priority（优先级不足，或同优先级下当前/请求不可打断）';
  }
  return `${decision.reason}（未接受）`;
}

function assetResolutionMode(
  item: SimulationResult['assets'][number],
  fallbackScript: boolean,
): string {
  if (fallbackScript) return '回退脚本固定素材';
  if (!item.resolved) {
    return item.kind === 'effect' ? '未解析（已从演出过滤）' : '未解析（候选会被跳过）';
  }
  if (item.directMapped) return '直接键映射';
  if (!item.usedFallback) return '当前心情键命中';
  return '回退链解析';
}

function assetResolutionNote(item: SimulationResult['assets'][number]): string {
  if (!item.resolved) {
    return item.kind === 'effect'
      ? '回退链未命中，core 已过滤该特效'
      : '回退链未命中；动作/情绪必须可解析，否则候选不可用';
  }
  if (item.directMapped) return `命中 assetMapping 直接键「${item.name}」`;
  if (!item.usedFallback) return '命中当前心情对应的映射键';
  return `未直接命中，按回退链解析为「${item.resolvedKey}」`;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function moodDisplay(label: string, intensity: number): string {
  const text = (MOOD_LABEL_TEXT as Readonly<Record<string, string>>)[label] ?? label;
  return `${text}（${label}）· 强度 ${intensity.toFixed(2)}`;
}

/**
 * 演出模拟台：输入事件、心情、关系阶段、种子与导演选项，单次试跑 / 连续 5 次试跑 / 阶段开放度对比。
 * 规则直接复用 @deskbuddy/core（Pool / LineBank / AssetFallback / Director / MoodModel / BondModel），
 * 仅做前端模拟与展示，不写入持久化数据；当前结果同步到 store.simulation 供导出预览使用。
 */
export default function SimulationConsole() {
  const project = useEditorStore((state) => state.project);
  const simulation = useEditorStore((state) => state.simulation);
  const setSimulation = useEditorStore((state) => state.setSimulation);

  const [event, setEvent] = useState<PerformanceEvent>(simulation?.input.event ?? 'success');
  const [mood, setMood] = useState<MoodLabel>(simulation?.input.mood ?? 'neutral');
  const [level, setLevel] = useState<AffinityLevel>(simulation?.input.level ?? 'stranger');
  const [seed, setSeed] = useState<number>(simulation?.input.seed ?? 20240101);
  const [force, setForce] = useState<boolean>(simulation?.input.force === true);
  const [interruptibleOverride, setInterruptibleOverride] = useState<InterruptibleOverride>(
    simulation?.input.interruptible === true
      ? 'true'
      : simulation?.input.interruptible === false
        ? 'false'
        : 'auto',
  );
  const [longRunning, setLongRunning] = useState<boolean>(simulation?.input.longRunning === true);
  const [overlapSequence, setOverlapSequence] = useState(false);
  const [showOpenness, setShowOpenness] = useState(false);
  const [sequence, setSequence] = useState<SimulationResult[] | null>(null);
  const [sequenceIndex, setSequenceIndex] = useState(0);

  const tuning = resolvePerformanceTuning(project.tuningOverride);
  const effectiveAssetChain = useMemo(() => simulationAssetChain(project), [project]);

  const openness = useMemo(
    () => (showOpenness ? compareLevelOpenness(project, event, mood, AFFINITY_LEVELS) : []),
    [showOpenness, project, event, mood],
  );

  const displayed: SimulationResult | null = sequence
    ? (sequence[sequenceIndex] ?? sequence[sequence.length - 1] ?? null)
    : simulation;

  const displayedInterruptible =
    displayed?.input.interruptible === undefined ? 'auto' : String(displayed.input.interruptible);
  const stale = displayed
    ? displayed.input.event !== event ||
      displayed.input.mood !== mood ||
      displayed.input.level !== level ||
      (displayed.input.force === true) !== force ||
      displayedInterruptible !== interruptibleOverride ||
      (displayed.input.longRunning === true) !== longRunning ||
      (sequence ? (displayed.input.atMs !== undefined) !== overlapSequence : false) ||
      (!sequence && displayed.input.seed !== seed)
    : false;

  const priorityOrderText = useMemo(
    () =>
      [...PERFORMANCE_EVENTS]
        .sort(
          (left, right) =>
            (PERFORMANCE_EVENT_PRIORITY[right] ?? 0) - (PERFORMANCE_EVENT_PRIORITY[left] ?? 0),
        )
        .map((item) => `${item}(${PERFORMANCE_EVENT_PRIORITY[item] ?? 0})`)
        .join(' > '),
    [],
  );

  const handleRandomSeed = () => {
    setSeed(Math.floor(Math.random() * 900000) + 1);
  };

  const buildInput = (seedValue: number): SimulationInput => {
    const input: SimulationInput = { event, mood, level, seed: seedValue };
    if (force) input.force = true;
    if (interruptibleOverride === 'true') input.interruptible = true;
    if (interruptibleOverride === 'false') input.interruptible = false;
    if (longRunning) input.longRunning = true;
    return input;
  };

  const handleRun = () => {
    const result = simulatePerformance(project, buildInput(seed));
    setSequence(null);
    setSequenceIndex(0);
    setSimulation(result);
  };

  const handleRunSequence = () => {
    const baseSeed = Math.max(0, Math.floor(seed));
    const steps: SimulationInput[] = Array.from({ length: SEQUENCE_STEPS }, (_, index) => {
      const step = buildInput(baseSeed + index);
      if (overlapSequence) step.atMs = index * OVERLAP_STEP_MS;
      return step;
    });
    const results = simulateSequence(project, steps);
    setSequence(results);
    setSequenceIndex(0);
    setSimulation(results[0] ?? null);
  };

  const selectSequenceStep = (index: number) => {
    if (!sequence) return;
    const next = sequence[index];
    if (!next) return;
    setSequenceIndex(index);
    setSimulation(next);
  };

  const picked = displayed?.picked;
  const fallbackScript = displayed?.fallbackScript === true;
  const coreAssets = displayed?.assets ?? [];
  const fallbackAssets = fallbackScript ? [] : coreAssets.filter((item) => item.usedFallback);
  const unresolvedAssets = fallbackScript ? [] : coreAssets.filter((item) => !item.resolved);
  const pickedRow =
    displayed?.picked && displayed.candidates.length > 0
      ? displayed.candidates.find((item) => item.candidate.id === displayed.picked?.id)
      : undefined;
  const segments = displayed?.segments ?? [];
  const segmentTotal = displayed
    ? displayed.durationMs > 0
      ? displayed.durationMs
      : Math.max(1, ...segments.map((segment) => segment.endMs))
    : 1;
  const fallbackWarnings: string[] = [];
  if (displayed?.fallbackUsed) {
    fallbackWarnings.push(fallbackReasonText(displayed.fallbackReason));
  }
  if (displayed?.fallbackScript) {
    fallbackWarnings.push(
      `整段回退脚本：candidateId=fallback-${displayed.script?.event ?? displayed.input.event}，固定 action=idle / emotion=neutral，时长 ${displayed.durationMs}ms`,
    );
  }
  if (displayed?.lineMissing) {
    fallbackWarnings.push('lineMissing：未命中台词模板，已使用 tuning.fallbackLine 渲染通用气泡');
  }
  if (displayed && !displayed.decision.accepted) {
    fallbackWarnings.push(`导演未接受本次请求：${decisionText(displayed.decision)}`);
  }
  for (const item of fallbackAssets) {
    fallbackWarnings.push(
      `${assetKindLabel(item.kind)}「${item.name}」未直接命中，回退解析为「${item.resolvedKey ?? '—'}」`,
    );
  }
  for (const item of unresolvedAssets) {
    fallbackWarnings.push(
      assetKindLabel(item.kind) === MAPPING_KIND_LABEL.effects
        ? `特效「${item.name}」回退链未命中，已从演出中过滤`
        : `${assetKindLabel(item.kind)}「${item.name}」回退链未命中（候选会因动作/情绪不可用被跳过）`,
    );
  }

  return (
    <div className="sim-layout">
      <section className="sim-controls perf-card" aria-label="模拟输入">
        <div className="sim-controls-head">
          <div>
            <h3 className="perf-card-title">模拟输入</h3>
            <p className="hint">
              仅做规则演示，不持久化；试跑结果会同步到导出页的成片预览。抽候选/台词/素材/导演/状态迁移全部复用
              @deskbuddy/core 纯逻辑。事件优先级（core PERFORMANCE_EVENT_PRIORITY）：{priorityOrderText}。
            </p>
          </div>
          <label className="checkbox sim-openness-toggle">
            <input
              type="checkbox"
              checked={showOpenness}
              onChange={(changeEvent) => setShowOpenness(changeEvent.target.checked)}
            />
            对比阶段开放度
          </label>
        </div>
        <div className="sim-controls-grid">
          <label className="perf-field">
            <span className="field-label">事件（event）</span>
            <select
              className="select select-sm"
              value={event}
              onChange={(changeEvent) => setEvent(changeEvent.target.value as PerformanceEvent)}
            >
              {PERFORMANCE_EVENTS.map((item) => (
                <option key={item} value={item}>
                  {EVENT_LABEL_TEXT[item]}（{item} · 优先级 {PERFORMANCE_EVENT_PRIORITY[item] ?? 0}）
                </option>
              ))}
            </select>
          </label>
          <label className="perf-field">
            <span className="field-label">心情（mood，本次请求视角）</span>
            <select
              className="select select-sm"
              value={mood}
              onChange={(changeEvent) => setMood(changeEvent.target.value as MoodLabel)}
            >
              {MOOD_LABELS.map((item) => (
                <option key={item} value={item}>
                  {MOOD_LABEL_TEXT[item]}（{item}）
                </option>
              ))}
            </select>
          </label>
          <label className="perf-field">
            <span className="field-label">关系阶段（level，本次请求视角）</span>
            <select
              className="select select-sm"
              value={level}
              onChange={(changeEvent) => setLevel(changeEvent.target.value as AffinityLevel)}
            >
              {AFFINITY_LEVELS.map((item) => (
                <option key={item} value={item}>
                  {LEVEL_LABEL_TEXT[item]}（{item}）
                </option>
              ))}
            </select>
          </label>
          <label className="perf-field">
            <span className="field-label">请求 interruptible（缺省保持候选设置）</span>
            <select
              className="select select-sm"
              value={interruptibleOverride}
              onChange={(changeEvent) =>
                setInterruptibleOverride(changeEvent.target.value as InterruptibleOverride)
              }
            >
              <option value="auto">auto（候选自身 interruptible）</option>
              <option value="true">true（请求可打断；候选 interruptible=false 仍锁定）</option>
              <option value="false">false（显式不可打断，锁定当前演出）</option>
            </select>
          </label>
          <div className="perf-field">
            <span className="field-label">随机种子（seed，相同输入 + 种子结果可复现）</span>
            <div className="sim-seed-row">
              <NumberField
                value={seed}
                min={0}
                max={999999999}
                step={1}
                onChange={(value) => {
                  if (value !== null) setSeed(Math.round(value));
                }}
                ariaLabel="模拟随机种子"
              />
              <button type="button" className="btn btn-sm" onClick={handleRandomSeed}>
                随机
              </button>
            </div>
          </div>
        </div>
        <div className="sim-run-row">
          <label className="checkbox">
            <input type="checkbox" checked={force} onChange={(changeEvent) => setForce(changeEvent.target.checked)} />
            force（跳过锁定与优先级比较，并清空旧队列）
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={longRunning}
              onChange={(changeEvent) => setLongRunning(changeEvent.target.checked)}
            />
            longRunning（长任务进度反馈）
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={overlapSequence}
              onChange={(changeEvent) => setOverlapSequence(changeEvent.target.checked)}
            />
            连续试跑重叠请求（atMs 每步 +{OVERLAP_STEP_MS}ms）
          </label>
        </div>
        <div className="sim-run-row">
          <button type="button" className="btn btn-primary" onClick={handleRun}>
            试跑
          </button>
          <button type="button" className="btn" onClick={handleRunSequence}>
            连续试跑×5
          </button>
          <span className="hint">
            连续试跑共用同一个 core 会话：默认每步开始前自动收尾上一段，保留 cooldownKey 冷却历史与 LineBank
            同档防重记忆；重复 cooldownKey 权重 ×{tuning.cooldownWeightFactor}（窗口 {tuning.candidateCooldownWindow}{' '}
            次）。勾选重叠请求后按 atMs 直接交给 PerformanceDirector 演示抢占、锁定入队与拒绝。
          </span>
        </div>
      </section>

      {showOpenness ? (
        <section className="sim-openness perf-card" aria-label="阶段开放度对比">
          <header className="sim-section-head">
            <h3 className="perf-card-title">
              阶段开放度对比
              <span className="badge badge-info">
                {EVENT_LABEL_TEXT[event]} × {MOOD_LABEL_TEXT[mood]}
              </span>
            </h3>
            <span className="hint">
              仅统计事件与心情匹配（moods 为空视为不限心情）的候选，按 minLevel 门槛划分为可见 / 隐藏；不涉及权重、冷却与素材可用性。
            </span>
          </header>
          <div className="cand-table-wrap">
            <table className="cand-table sim-openness-table">
              <thead>
                <tr>
                  <th>关系阶段</th>
                  <th>可见候选（达到门槛）</th>
                  <th>隐藏候选（阶段不足）</th>
                  <th>开放度</th>
                </tr>
              </thead>
              <tbody>
                {openness.map((row) => {
                  const total = row.visibleIds.length + row.hiddenIds.length;
                  const percent = total > 0 ? Math.round((row.visibleIds.length / total) * 100) : 0;
                  return (
                    <tr key={row.level} className={row.level === level ? 'cand-row cand-row-selected' : 'cand-row'}>
                      <td>
                        <span className={`badge perf-level-badge perf-level-${row.level}`}>
                          {LEVEL_LABEL_TEXT[row.level]}（{row.level}）
                        </span>
                      </td>
                      <td>
                        {row.visibleIds.length === 0 ? (
                          <span className="perf-muted">—</span>
                        ) : (
                          <span className="perf-chip-row">
                            {row.visibleIds.map((id) => (
                              <span key={id} className="perf-chip perf-chip-ok mono">
                                {id}
                              </span>
                            ))}
                          </span>
                        )}
                      </td>
                      <td>
                        {row.hiddenIds.length === 0 ? (
                          <span className="perf-muted">—</span>
                        ) : (
                          <span className="perf-chip-row">
                            {row.hiddenIds.map((id) => (
                              <span key={id} className="perf-chip perf-chip-muted mono">
                                {id}
                              </span>
                            ))}
                          </span>
                        )}
                      </td>
                      <td className="mono">
                        {row.visibleIds.length} / {total}（{percent}%）
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {totalOpennessCount(openness) === 0 ? (
            <p className="hint">该事件与心情下没有候选；换一个事件或心情再查看开放度。</p>
          ) : null}
        </section>
      ) : null}

      {sequence ? (
        <section className="sim-sequence perf-card" aria-label="连续试跑结果">
          <header className="sim-section-head">
            <h3 className="perf-card-title">
              连续试跑结果
              <span className="badge badge-accent">{sequence.length} 步</span>
            </h3>
            <span className="hint">
              点击任意一步查看该步完整结果并同步到成片预览；冷却窗口取最近 {tuning.candidateCooldownWindow}{' '}
              次演出记录的 cooldownKey，系数 ×{tuning.cooldownWeightFactor}；{overlapSequence
                ? `重叠模式：第 ${sequence.length} 步 atMs = 步序号 × ${OVERLAP_STEP_MS}ms`
                : '默认模式：每步请求前自动收尾上一段演出'}。
            </span>
          </header>
          <div className="cand-table-wrap">
            <table className="cand-table sim-sequence-table">
              <thead>
                <tr>
                  <th>步</th>
                  <th>seed / atMs</th>
                  <th>抽中候选</th>
                  <th>权重 → 有效权重</th>
                  <th>冷却状态</th>
                  <th>导演决策</th>
                  <th>演出摘要</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {sequence.map((stepResult, index) => {
                  const stepPicked = stepResult.picked;
                  const pickedCandidateRow = stepPicked
                    ? stepResult.candidates.find((item) => item.candidate.id === stepPicked.id)
                    : undefined;
                  const active = index === sequenceIndex;
                  return (
                    <tr
                      key={index}
                      className={
                        active ? 'cand-row cand-row-selected sim-step-row' : 'cand-row sim-step-row'
                      }
                      onClick={() => selectSequenceStep(index)}
                    >
                      <td className="mono cand-num">#{index + 1}</td>
                      <td className="mono">
                        {stepResult.input.seed ?? '—'}
                        {stepResult.input.atMs !== undefined ? ` / ${stepResult.input.atMs}ms` : ''}
                      </td>
                      <td>
                        {stepPicked ? (
                          <>
                            <code className="mono">{stepPicked.id}</code>
                            {stepResult.fallbackScript ? (
                              <span className="badge badge-warn">回退脚本</span>
                            ) : null}
                          </>
                        ) : (
                          <span className="badge badge-error">未接受（见导演决策）</span>
                        )}
                      </td>
                      <td className="mono">
                        {pickedCandidateRow ? (
                          <>
                            {pickedCandidateRow.weight} →{' '}
                            <strong className={pickedCandidateRow.inCooldown ? 'sim-cooldown-weight' : undefined}>
                              {pickedCandidateRow.effectiveWeight}
                            </strong>
                          </>
                        ) : stepResult.fallbackScript ? (
                          '回退脚本'
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {pickedCandidateRow?.inCooldown ? (
                          <span className="badge badge-warn">
                            冷却降权 ×{tuning.cooldownWeightFactor}
                          </span>
                        ) : pickedCandidateRow ? (
                          <span className="badge badge-muted">正常</span>
                        ) : (
                          <span className="perf-muted">—</span>
                        )}
                      </td>
                      <td>{decisionText(stepResult.decision)}</td>
                      <td>
                        <span className="sim-step-line">
                          {truncateText(stepResult.lineText ?? '（无台词）', 34)}
                        </span>
                        {stepResult.fallbackUsed ? (
                          <span className="badge badge-warn">回退</span>
                        ) : null}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={(clickEvent) => {
                            clickEvent.stopPropagation();
                            selectSequenceStep(index);
                          }}
                        >
                          {active ? '查看中' : '查看'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {!displayed ? (
        <section className="perf-empty perf-card">
          <strong>尚未试跑</strong>
          <p>
            选择事件、心情与关系阶段后点击「试跑」查看 core 抽中候选、导演决策、台词回退、素材回退、节拍时间线与
            MoodModel / BondModel 状态迁移；或点击「连续试跑×5」观察 cooldownKey 冷却、防重与抢占/排队。
          </p>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleRun}>
            试跑
          </button>
        </section>
      ) : (
        <>
          {stale ? (
            <div className="sim-stale perf-card" role="status">
              <span className="badge badge-warn">输入已变化</span>
              <span>
                下方仍是上次试跑结果（输入：{EVENT_LABEL_TEXT[displayed.input.event]} /{' '}
                {MOOD_LABEL_TEXT[displayed.input.mood]} / {LEVEL_LABEL_TEXT[displayed.input.level]} / seed{' '}
                {displayed.input.seed ?? '—'}
                {displayed.input.force ? ' / force' : ''}
                {displayed.input.interruptible !== undefined
                  ? ` / interruptible=${String(displayed.input.interruptible)}`
                  : ''}
                ），与当前控件不一致；请重新试跑。
              </span>
            </div>
          ) : null}

          <section className="sim-preview perf-card" aria-label="演出预览">
            <header className="sim-section-head">
              <h3 className="perf-card-title">演出预览</h3>
              <span className="hint">
                输入：{EVENT_LABEL_TEXT[displayed.input.event]}（{displayed.input.event}）·{' '}
                {MOOD_LABEL_TEXT[displayed.input.mood]}（{displayed.input.mood}）·{' '}
                {LEVEL_LABEL_TEXT[displayed.input.level]}（{displayed.input.level}）· seed{' '}
                {displayed.input.seed ?? '—'}
                {displayed.input.force ? ' · force' : ''}
                {displayed.input.interruptible !== undefined
                  ? ` · interruptible=${String(displayed.input.interruptible)}`
                  : ''}
                {displayed.input.longRunning ? ' · longRunning' : ''}
                {displayed.input.atMs !== undefined ? ` · atMs=${displayed.input.atMs}ms` : ''}
                {sequence ? ` · 第 ${sequenceIndex + 1} / ${sequence.length} 步` : ''}
              </span>
            </header>

            <div className="sim-preview-grid">
              <div className="sim-stage-wrap">
                <div className="sim-stage" aria-label="演出舞台示意">
                  <div className="sim-stage-sky" aria-hidden="true" />
                  <div className="sim-bubble-row">
                    {displayed.lineMissing ? (
                      <span className="badge badge-warn sim-bubble-badge">通用气泡（fallbackLine）</span>
                    ) : null}
                    {displayed.fallbackUsed ? (
                      <span className="badge badge-warn sim-bubble-badge">脚本回退</span>
                    ) : null}
                    <div
                      className={
                        displayed.lineMissing || displayed.fallbackUsed
                          ? 'sim-bubble sim-bubble-warn'
                          : 'sim-bubble'
                      }
                    >
                      {displayed.lineText ?? '（本次请求未产生脚本）'}
                    </div>
                  </div>
                  <div className="sim-actor">
                    {picked ? (
                      <>
                        <span className="sim-actor-face" aria-hidden="true">
                          {EMOTION_LABEL_TEXT[picked.emotion]?.[0] ?? '·'}
                        </span>
                        <span className="sim-actor-caption mono">{picked.action}</span>
                      </>
                    ) : (
                      <span className="sim-actor-idle">待机占位</span>
                    )}
                  </div>
                </div>
                {displayed.lineTemplate ? (
                  <p className="hint sim-template-note">
                    命中模板：<code className="mono">{displayed.lineTemplate.id}</code>（
                    {EVENT_LABEL_TEXT[displayed.lineTemplate.eventType]} ×{' '}
                    {MOOD_LABEL_TEXT[displayed.lineTemplate.mood]} ×{' '}
                    {LEVEL_LABEL_TEXT[displayed.lineTemplate.minLevel]}）
                  </p>
                ) : (
                  <p className="hint sim-template-note">
                    {displayed.script
                      ? '未命中台词模板：使用 tuning.fallbackLine 渲染通用气泡。'
                      : '本次请求未被导演接受，因此没有新台词。'}
                  </p>
                )}
              </div>

              <div className="sim-meta">
                <div className="sim-meta-tags">
                  {picked ? (
                    <>
                      <code className="mono sim-picked-id">{picked.id}</code>
                      {fallbackScript ? (
                        <span className="badge badge-warn">core 回退脚本</span>
                      ) : null}
                      <span className="perf-chip perf-chip-event">{EVENT_LABEL_TEXT[picked.event]}</span>
                      <span className="perf-chip">动作：{ACTION_LABEL_TEXT[picked.action] ?? picked.action}</span>
                      {displayed.modelMotionIds && displayed.modelMotionIds.length > 0 ? (
                        <span className="perf-chip perf-chip-mood">
                          模型 Motion：{displayed.modelMotionIds.join('、')}
                        </span>
                      ) : null}
                      <span className="perf-chip">情绪：{EMOTION_LABEL_TEXT[picked.emotion] ?? picked.emotion}</span>
                      <span className="perf-chip perf-chip-mood">
                        最低阶段：{LEVEL_LABEL_TEXT[picked.minLevel]}
                      </span>
                      {(picked.effects ?? []).length === 0 ? (
                        <span className="perf-chip perf-chip-muted">无特效</span>
                      ) : (
                        (picked.effects ?? []).map((effect) => (
                          <span key={effect} className="perf-chip perf-chip-effect">
                            特效：{effect}
                          </span>
                        ))
                      )}
                    </>
                  ) : (
                    <span className="badge badge-error">导演未接受请求</span>
                  )}
                </div>
                <dl className="kv-grid sim-kv">
                  <dt>导演决策</dt>
                  <dd>{decisionText(displayed.decision)}</dd>
                  {displayed.script ? (
                    <>
                      <dt>演出时长</dt>
                      <dd className="mono">
                        {displayed.durationMs}ms
                        <span className="hint">
                          {' '}
                          （单段上限 {tuning.maxSegmentDurationMs}ms；回退脚本上限 min(1000, 上限)）
                        </span>
                      </dd>
                      <dt>优先级</dt>
                      <dd>
                        <span className="badge badge-info">{displayed.priority}</span>{' '}
                        {priorityText(displayed.script.event)}
                      </dd>
                      <dt>可打断</dt>
                      <dd>
                        {displayed.interruptible ? (
                          <span className="badge badge-ok">可打断</span>
                        ) : (
                          <span className="badge badge-warn">不可打断（锁定）</span>
                        )}
                        <span className="hint">
                          {' '}
                          （来自候选 interruptible；仅请求显式 interruptible=false 会覆盖为不可打断；error / waiting
                          不强制锁定）
                        </span>
                      </dd>
                      <dt>抽取权重</dt>
                      <dd className="mono">
                        {pickedRow
                          ? `${pickedRow.weight} → 有效 ${pickedRow.effectiveWeight}${
                              pickedRow.inCooldown
                                ? `（cooldownKey ${pickedRow.cooldownKey || '空'} 冷却 ×${tuning.cooldownWeightFactor}）`
                                : `（cooldownKey ${pickedRow.cooldownKey || '空'}）`
                            }`
                          : fallbackScript
                            ? '回退脚本不参与候选抽取，也不写入候选历史'
                            : '—'}
                      </dd>
                      <dt>节拍（原始）</dt>
                      <dd className="mono">
                        台词 +{displayed.script.beat.lineDelayMs}ms · 动作 +{displayed.script.beat.actionStartMs}ms ·
                        特效 +{displayed.script.beat.effectStartMs}ms · 停留 {displayed.script.beat.holdMs}ms
                        <span className="hint">
                          {' '}
                          （节拍保留 tuning 原始值，不按总时长截断；气泡显示 {tuning.bubbleDurationMs}ms，时间线段按总时长裁剪）
                        </span>
                      </dd>
                      <dt>资源键（core 解析）</dt>
                      <dd className="mono">
                        动作 {displayed.script.actionKey} · 情绪 {displayed.script.emotionKey} · 特效{' '}
                        {displayed.script.effectKeys.length > 0
                          ? displayed.script.effectKeys.join('、')
                          : '（无）'}
                      </dd>
                    </>
                  ) : (
                    <>
                      <dt>演出时长</dt>
                      <dd className="mono">0ms（未接受，不产生新脚本）</dd>
                      <dt>事件优先级</dt>
                      <dd>
                        <span className="badge badge-info">{displayed.priority}</span>{' '}
                        {priorityText(displayed.input.event)}
                      </dd>
                    </>
                  )}
                </dl>
                {!picked ? (
                  <div className="sim-no-picked">
                    <strong>导演未接受本次请求</strong>
                    <p>
                      {decisionText(displayed.decision)}。本次不会生成新脚本或演出段；MoodModel
                      仍按事件更新心情，BondModel 仅在接受的成功演出时累计互动。
                    </p>
                  </div>
                ) : null}
                {fallbackScript ? (
                  <div className="sim-no-picked">
                    <strong>core 整段回退脚本</strong>
                    <p>
                      candidateId=fallback-{displayed.script?.event ?? displayed.input.event}，固定 action=idle /
                      emotion=neutral / effects=[]，时长 {displayed.durationMs}ms，台词使用 tuning.fallbackLine；
                      fallbackReason = {displayed.fallbackReason ?? '—'}。
                    </p>
                  </div>
                ) : null}
              </div>
            </div>

            {picked ? (
              <div className="sim-assets">
                <h4 className="prop-section-title">素材解析结果（core AssetFallback 回退链）</h4>
                <div className="cand-table-wrap">
                  <table className="cand-table sim-asset-table">
                    <thead>
                      <tr>
                        <th>类别</th>
                        <th>逻辑名</th>
                        <th>解析方式</th>
                        <th>解析键（resolvedKey）</th>
                        <th>说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {coreAssets.map((item, index) => (
                        <tr
                          key={`${item.kind}-${item.name}-${index}`}
                          className={
                            item.usedFallback || !item.resolved || fallbackScript ? 'sim-asset-fallback' : undefined
                          }
                        >
                          <td>{assetKindLabel(item.kind)}</td>
                          <td className="mono">
                            {item.name} <span className="hint">({item.label})</span>
                          </td>
                          <td>
                            {!item.resolved ? (
                              <span className="badge badge-error">未解析</span>
                            ) : item.directMapped || !item.usedFallback || fallbackScript ? (
                              <span className="badge badge-ok">{assetResolutionMode(item, fallbackScript)}</span>
                            ) : (
                              <span className="badge badge-warn">{assetResolutionMode(item, fallbackScript)}</span>
                            )}
                          </td>
                          <td className="mono">{item.resolvedKey ?? '—'}</td>
                          <td>
                            {fallbackScript ? (
                              <span className="perf-muted">core 回退脚本使用固定基础动作/情绪，不走候选素材映射</span>
                            ) : item.usedFallback || !item.resolved ? (
                              <span className="perf-warn-text">{assetResolutionNote(item)}</span>
                            ) : (
                              <span className="perf-muted">{assetResolutionNote(item)}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="hint">
                  有效回退链：{effectiveAssetChain.join(' → ')}（配置链来自 tuningOverride.assetFallbackChain /
                  assetMapping.fallbackChain，末尾追加 {'{name}'} 与 idle 以兼容编辑器直接键映射）。
                </p>
              </div>
            ) : null}
          </section>

          <section className="sim-candidates perf-card" aria-label="候选抽取明细">
            <header className="sim-section-head">
              <h3 className="perf-card-title">
                候选抽取明细
                <span className="badge badge-muted">{displayed.candidates.length} 条</span>
              </h3>
              <span className="hint">
                先按事件 × 心情 × minLevel 过滤，再由 core 池按动作/情绪素材可解析性过滤；冷却窗口取最近{' '}
                {tuning.candidateCooldownWindow} 次演出记录的 cooldownKey（相同键共享冷却），有效权重 = 权重 ×
                {tuning.cooldownWeightFactor}（冷却期内）；全部有效权重为 0 时等概率兜底。
              </span>
            </header>
            {displayed.candidates.length === 0 ? (
              <p className="hint">
                该事件下没有任何候选；core 会生成回退脚本 fallback-{displayed.input.event}。
              </p>
            ) : (
              <div className="cand-table-wrap">
                <table className="cand-table sim-cand-table">
                  <thead>
                    <tr>
                      <th>候选 ID</th>
                      <th>动作 → 情绪</th>
                      <th>适用心情</th>
                      <th>最低阶段</th>
                      <th>冷却键</th>
                      <th>权重</th>
                      <th>冷却中</th>
                      <th>有效权重</th>
                      <th>素材</th>
                      <th>判定</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayed.candidates.map((item) => {
                      const candidate = item.candidate;
                      const isPicked = displayed.picked?.id === candidate.id;
                      const rowClass = [
                        'cand-row',
                        isPicked ? 'sim-cand-picked' : '',
                        item.inCooldown ? 'sim-cand-cooldown' : '',
                        !item.eligible ? 'sim-cand-excluded' : '',
                      ]
                        .filter((part) => part.length > 0)
                        .join(' ');
                      const moods = candidate.moods ?? [];
                      return (
                        <tr key={candidate.id} className={rowClass}>
                          <td>
                            <code className="mono">{candidate.id}</code>
                            {isPicked ? <span className="badge badge-accent">抽中</span> : null}
                          </td>
                          <td className="mono">
                            {candidate.action} → {candidate.emotion}
                          </td>
                          <td>
                            {moods.length === 0 ? (
                              <span className="perf-muted">不限心情</span>
                            ) : (
                              <span className="perf-chip-row">
                                {moods.map((itemMood) => (
                                  <span key={itemMood} className="perf-chip perf-chip-mood">
                                    {MOOD_LABEL_TEXT[itemMood]}
                                  </span>
                                ))}
                              </span>
                            )}
                          </td>
                          <td>
                            <span className={`badge perf-level-badge perf-level-${candidate.minLevel}`}>
                              {LEVEL_LABEL_TEXT[candidate.minLevel]}
                            </span>
                          </td>
                          <td className="mono">{item.cooldownKey || '（空）'}</td>
                          <td className="mono cand-num">{item.weight}</td>
                          <td>
                            {item.inCooldown ? (
                              <span className="badge badge-warn">
                                冷却中 ×{tuning.cooldownWeightFactor}
                              </span>
                            ) : (
                              <span className="perf-muted">否</span>
                            )}
                          </td>
                          <td className="mono cand-num">
                            <strong className={item.inCooldown ? 'sim-cooldown-weight' : undefined}>
                              {item.effectiveWeight}
                            </strong>
                          </td>
                          <td>
                            {!item.assetAvailable ? (
                              <span className="badge badge-error">动作/情绪未解析</span>
                            ) : (item.droppedEffects?.length ?? 0) > 0 ? (
                              <span className="badge badge-warn">
                                特效过滤：{item.droppedEffects?.join('、')}
                              </span>
                            ) : (
                              <span className="badge badge-ok">
                                {item.actionKey} / {item.emotionKey}
                              </span>
                            )}
                          </td>
                          <td>
                            {item.eligible ? (
                              isPicked ? (
                                <span className="badge badge-accent">已选中</span>
                              ) : (
                                <span className="badge badge-ok">可抽取</span>
                              )
                            ) : item.excludedReason === 'level' ? (
                              <span className="badge badge-error">
                                排除：阶段不足（minLevel {LEVEL_LABEL_TEXT[candidate.minLevel]}）
                              </span>
                            ) : item.excludedReason === 'mood' ? (
                              <span className="badge badge-error">排除：心情不匹配（mood）</span>
                            ) : (
                              <span className="badge badge-error">排除：动作/情绪素材无法解析</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="sim-segments perf-card" aria-label="演出时间线">
            <header className="sim-section-head">
              <h3 className="perf-card-title">演出时间线段</h3>
              <span className="hint">
                {displayed.script
                  ? `总时长 ${displayed.durationMs}ms；节拍取 core tuning 原始值，线段几何按总时长裁剪，单段上限 ${tuning.maxSegmentDurationMs}ms`
                  : '本次请求未被接受，不产生演出段'}
              </span>
            </header>
            {segments.length === 0 ? (
              <p className="hint">
                {displayed.script
                  ? '没有演出段：演出时长为 0。'
                  : '没有演出段：导演拒绝了本次请求（入队/锁定/低优先级），未开始新脚本。'}
              </p>
            ) : (
              <>
                <div className="sim-seg-chart">
                  <div className="sim-seg-axis">
                    <span>0ms</span>
                    <span>{Math.round(segmentTotal / 2)}ms</span>
                    <span>{segmentTotal}ms</span>
                  </div>
                  {segments.map((segment) => {
                    const left = Math.min(100, Math.max(0, (segment.startMs / segmentTotal) * 100));
                    const width = Math.max(
                      0,
                      Math.min(100 - left, ((segment.endMs - segment.startMs) / segmentTotal) * 100),
                    );
                    return (
                      <div key={segment.key} className={`sim-seg-row sim-seg-${segment.key}`}>
                        <span className="sim-seg-label">{segment.label}</span>
                        <div className="sim-seg-track">
                          <div
                            className="sim-seg-bar"
                            style={{ left: `${left}%`, width: `${width}%` }}
                            title={`${segment.label}：${segment.startMs} → ${segment.endMs}ms${segment.detail ? ` · ${segment.detail}` : ''}`}
                          >
                            <span className="sim-seg-bar-text">{segment.detail ?? segment.label}</span>
                          </div>
                        </div>
                        <span className="sim-seg-range mono">
                          {segment.startMs} → {segment.endMs}ms
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="cand-table-wrap">
                  <table className="cand-table sim-seg-table">
                    <thead>
                      <tr>
                        <th>环节</th>
                        <th>开始</th>
                        <th>结束</th>
                        <th>时长</th>
                        <th>细节</th>
                      </tr>
                    </thead>
                    <tbody>
                      {segments.map((segment) => (
                        <tr key={`row-${segment.key}`}>
                          <td>
                            <span className={`sim-seg-dot sim-seg-dot-${segment.key}`} aria-hidden="true" />
                            {segment.label}
                          </td>
                          <td className="mono">{segment.startMs}ms</td>
                          <td className="mono">{segment.endMs}ms</td>
                          <td className="mono">{Math.max(0, segment.endMs - segment.startMs)}ms</td>
                          <td>{segment.detail ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="hint">
                  段落顺序：台词按 lineDelayMs 上屏并持续 bubbleDurationMs={tuning.bubbleDurationMs}ms（不超过总时长）→
                  动作自 actionStartMs 持续到结束 → 特效自 effectStartMs 持续到结束（仅展示 core 解析后的 effectKeys）→
                  停留 holdMs 位于段尾；节拍字段保留 tuning 原始值。progress 反馈间隔 {tuning.progressIntervalMs}ms，
                  闲置超过 {Math.round(tuning.idleLowFrequencyAfterMs / 1000)}s 后降低空闲频率。
                </p>
              </>
            )}
          </section>

          <section className="sim-fallbacks perf-card" aria-label="状态迁移">
            <h3 className="perf-card-title">状态迁移（MoodModel / BondModel）</h3>
            <div className="sim-controls-grid">
              <div className="sim-meta">
                <h4 className="prop-section-title">心情（core MoodModel）</h4>
                <dl className="kv-grid sim-kv">
                  <dt>对应心情事件</dt>
                  <dd>
                    {displayed.mood.event !== null
                      ? `moodEvent = ${displayed.mood.event}`
                      : '不映射心情事件（receive 不触发 mood 迁移）'}
                  </dd>
                  <dt>迁移前</dt>
                  <dd>{moodDisplay(displayed.mood.before.label, displayed.mood.before.intensity)}</dd>
                  <dt>迁移后</dt>
                  <dd>{moodDisplay(displayed.mood.after.label, displayed.mood.after.intensity)}</dd>
                  <dt>是否变化</dt>
                  <dd>
                    {displayed.mood.changed ? (
                      <span className="badge badge-info">已变化</span>
                    ) : (
                      <span className="badge badge-muted">保持（惯性/基线）</span>
                    )}
                  </dd>
                  <dt>失败升级档位</dt>
                  <dd className="mono">{tuning.failureEscalation.join(' → ')}</dd>
                </dl>
              </div>
              <div className="sim-meta">
                <h4 className="prop-section-title">关系（core BondModel）</h4>
                <dl className="kv-grid sim-kv">
                  <dt>请求视角阶段</dt>
                  <dd>
                    {LEVEL_LABEL_TEXT[displayed.input.level]}（{displayed.input.level}；此视角参与候选与台词匹配）
                  </dd>
                  <dt>迁移前</dt>
                  <dd className="mono">
                    {displayed.bond.before.level} · score {formatNumber(displayed.bond.before.score)} · 互动{' '}
                    {displayed.bond.before.interactions}
                  </dd>
                  <dt>迁移后</dt>
                  <dd className="mono">
                    {displayed.bond.after.level} · score {formatNumber(displayed.bond.after.score)} · 互动{' '}
                    {displayed.bond.after.interactions}
                  </dd>
                  <dt>互动结算</dt>
                  <dd>
                    {displayed.bond.update ? (
                      <>
                        <span className="badge badge-ok">成功演出 +{formatNumber(displayed.bond.update.gained)}</span>{' '}
                        {displayed.bond.update.promoted ? (
                          <span className="badge badge-accent">
                            晋升 {displayed.bond.update.previousLevel} → {displayed.bond.update.state.level}
                          </span>
                        ) : (
                          <span className="perf-muted">未晋升</span>
                        )}
                      </>
                    ) : (
                      <span className="perf-muted">本次未结算正向互动（仅接受的 success 演出累计）</span>
                    )}
                  </dd>
                </dl>
              </div>
            </div>
            <p className="hint">
              MoodModel 按 core 规则在请求前更新（此处请求视角仍以控件选择的心情/阶段为准，便于组合试跑）；
              BondModel 仅在导演接受且脚本 event=success 时累计互动，晋升受 {Math.round(tuning.bond.promoteCooldownMs / 3600000)}
              h 冷却与阈值（{tuning.bond.thresholds.familiar} / {tuning.bond.thresholds.trusted} /{' '}
              {tuning.bond.thresholds.close}）约束。
            </p>
          </section>

          <section className="sim-fallbacks perf-card" aria-label="回退提示与说明">
            <h3 className="perf-card-title">回退提示与模拟说明</h3>
            {fallbackWarnings.length > 0 ? (
              <div className="sim-warn-box" role="status">
                <strong>回退 / 决策告警</strong>
                <ul>
                  {fallbackWarnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="ok-note">
                未触发回退：候选、台词模板与动作/情绪/特效映射均直接命中，且导演接受了本次请求。
              </p>
            )}
            <h4 className="prop-section-title">模拟说明（notes）</h4>
            {displayed.notes.length === 0 ? (
              <p className="hint">
                本次模拟没有额外说明；候选按事件 × 心情 × 关系阶段过滤，再经素材可用性过滤后由 core 池加权抽取。
              </p>
            ) : (
              <ol className="sim-notes">
                {displayed.notes.map((note, index) => (
                  <li key={`${index}-${note}`}>{note}</li>
                ))}
              </ol>
            )}
            <p className="hint">
              规则口径（与 @deskbuddy/core 一致）：优先级 error({PERFORMANCE_EVENT_PRIORITY.error}) / waiting(
              {PERFORMANCE_EVENT_PRIORITY.waiting}) / success({PERFORMANCE_EVENT_PRIORITY.success}) / receive(
              {PERFORMANCE_EVENT_PRIORITY.receive}) / speaking({PERFORMANCE_EVENT_PRIORITY.speaking}) / search(
              {PERFORMANCE_EVENT_PRIORITY.search}) / thinking({PERFORMANCE_EVENT_PRIORITY.thinking}) / idle(
              {PERFORMANCE_EVENT_PRIORITY.idle})；冷却按最近 {tuning.candidateCooldownWindow} 次记录的 cooldownKey
              降权 ×{tuning.cooldownWeightFactor}；LineBank 显式模板需存在 + eventType 匹配 + minLevel 达标，否则按
              event+mood → event+neutral → event 任意心情回退并在同档 fresh-first 防重复；素材按回退链解析，候选动作/情绪缺失跳过，全缺生成
              fallback-&lt;event&gt; 回退脚本；失败升级 {tuning.failureEscalation.join(' → ')}；单段上限{' '}
              {tuning.maxSegmentDurationMs}ms；fallbackLine「{tuning.fallbackLine}」。
            </p>
          </section>
        </>
      )}
    </div>
  );
}

function totalOpennessCount(rows: readonly { visibleIds: string[]; hiddenIds: string[] }[]): number {
  return rows.reduce((sum, row) => sum + row.visibleIds.length + row.hiddenIds.length, 0);
}

import { describe, expect, it } from 'vitest';
import type {
  AffinityLevel,
  AssetMappingConfig,
  BondState,
  LineTemplate,
  MoodEvent,
  MoodLabel,
  MoodState,
  PerformanceCandidate,
  PerformanceEvent,
  PerformanceTuning,
  PerformanceTuningOverride,
} from '@deskbuddy/types';
import {
  ASSET_FALLBACK_CHAIN,
  AssetFallback,
  BondModel,
  LineBank,
  MoodModel,
  PERFORMANCE_EVENT_PRIORITY,
  PerformanceDirector,
  PerformancePool,
  isCandidateEligible,
  mergePerformanceTuning,
} from '@deskbuddy/core';
import type {
  BondUpdate,
  DirectedPerformanceScript,
  DirectorDecision,
  PerformanceHistoryRecord,
  ResolvedAssetKeys,
} from '@deskbuddy/core';
import {
  mulberry32,
  simulatePerformance,
  simulateSequence,
  type SimulationInput,
  type SimulationResult,
} from '../src/lib/simulation';
import { updateTuningOverride, type EditorProject } from '../src/lib/project';
import {
  createValidProject,
  makeCandidate,
  makeTemplate,
  withCandidates,
  withTemplates,
} from './helpers';

/** 与模拟台固定示例变量一致（core renderLineTemplate 只接受 string） */
const PARITY_VARS: Record<string, string> = {
  name: 'Sylvie',
  query: '示例查询',
  fileName: '示例文档.pdf',
  count: '3',
  reason: '网络波动',
  time: '',
};

const MOOD_EVENT_BY_PERFORMANCE: Record<PerformanceEvent, MoodEvent | null> = {
  idle: 'idle',
  receive: null,
  thinking: 'chat',
  search: 'chat',
  speaking: 'chat',
  success: 'success',
  error: 'failure',
  waiting: 'confirm',
};

function baseInput(overrides: Partial<SimulationInput> = {}): SimulationInput {
  return { event: 'success', mood: 'neutral', level: 'stranger', seed: 1, ...overrides };
}

function projectWith(
  candidates: PerformanceCandidate[],
  templates?: LineTemplate[],
  tuning?: PerformanceTuningOverride,
): EditorProject {
  let project = withCandidates(createValidProject(), candidates);
  if (templates) project = withTemplates(project, templates);
  if (tuning) project = updateTuningOverride(project, tuning);
  return project;
}

function cleanChain(chain: readonly string[] | undefined): string[] {
  if (!Array.isArray(chain)) return [];
  return chain
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** 直接按 core 回退链规则计算编辑器工程的有效链（不调用编辑器模拟实现） */
function parityEffectiveChain(project: EditorProject, tuning: PerformanceTuning): string[] {
  const override = project.tuningOverride?.assetFallbackChain;
  if (Array.isArray(override)) {
    const cleaned = cleanChain(override);
    return cleaned.length > 0 ? cleaned : [...tuning.assetFallbackChain];
  }
  const mappingChain = project.assetMapping?.fallbackChain;
  if (Array.isArray(mappingChain)) {
    const cleaned = cleanChain(mappingChain);
    if (cleaned.length > 0) return cleaned;
  }
  return [...tuning.assetFallbackChain];
}

function tableFor(kind: 'action' | 'emotion' | 'effect', mapping: AssetMappingConfig): Record<string, string> {
  if (kind === 'action') return mapping.actions ?? {};
  if (kind === 'emotion') return mapping.emotions ?? {};
  return mapping.effects ?? {};
}

function tableHas(table: Record<string, string>, key: string): boolean {
  if (Object.prototype.hasOwnProperty.call(table, key)) {
    const value = table[key];
    if (typeof value === 'string' && value.trim().length > 0) return true;
  }
  return Object.entries(table).some(
    ([, mapped]) => typeof mapped === 'string' && mapped.trim().length > 0 && mapped.trim() === key,
  );
}

interface CoreAssetDetail {
  available: boolean;
  actionKey?: string;
  emotionKey?: string;
  effectKeys: string[];
  droppedEffects: string[];
}

/** 直接使用 core AssetFallback 构造解析器；编辑器直接键兼容链尾追加 {name} 与 idle */
function createCoreAssetResolver(project: EditorProject, tuning: PerformanceTuning) {
  const chain = Array.from(
    new Set([...parityEffectiveChain(project, tuning), '{name}', 'idle']),
  );
  const mapping = project.assetMapping ?? { actions: {}, emotions: {}, effects: {} };
  const tables = {
    action: tableFor('action', mapping),
    emotion: tableFor('emotion', mapping),
    effect: tableFor('effect', mapping),
  };
  const fallbacks = {
    action: new AssetFallback((key) => tableHas(tables.action, key), { chain }),
    emotion: new AssetFallback((key) => tableHas(tables.emotion, key), { chain }),
    effect: new AssetFallback((key) => tableHas(tables.effect, key), { chain }),
  };
  const detail = (candidate: PerformanceCandidate, mood: MoodLabel): CoreAssetDetail => {
    const actionKey = fallbacks.action.resolve('action', candidate.action, mood);
    const emotionKey = fallbacks.emotion.resolve('emotion', candidate.emotion, mood);
    const rawEffects = Array.isArray(candidate.effects) ? candidate.effects : [];
    const effectKeys: string[] = [];
    const droppedEffects: string[] = [];
    const seenKeys = new Set<string>();
    const seenDropped = new Set<string>();
    for (const effect of rawEffects) {
      if (typeof effect !== 'string' || effect.length === 0) continue;
      const key = fallbacks.effect.resolve('effect', effect, mood);
      if (key) {
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          effectKeys.push(key);
        }
      } else if (!seenDropped.has(effect)) {
        seenDropped.add(effect);
        droppedEffects.push(effect);
      }
    }
    const result: CoreAssetDetail = {
      available: actionKey !== null && emotionKey !== null,
      effectKeys,
      droppedEffects,
    };
    if (actionKey !== null) result.actionKey = actionKey;
    if (emotionKey !== null) result.emotionKey = emotionKey;
    return result;
  };
  const resolveAssetKeys = (
    candidate: PerformanceCandidate,
    mood: MoodLabel,
  ): ResolvedAssetKeys | null => {
    const assets = detail(candidate, mood);
    if (!assets.available || !assets.actionKey || !assets.emotionKey) return null;
    return {
      actionKey: assets.actionKey,
      emotionKey: assets.emotionKey,
      effectKeys: assets.effectKeys,
    };
  };
  return { chain, detail, resolveAssetKeys };
}

function stripCooldown(tuning: PerformanceTuning): Partial<PerformanceTuning> {
  const copy: Partial<PerformanceTuning> = { ...tuning };
  delete copy.candidateCooldownWindow;
  delete copy.cooldownWeightFactor;
  return copy;
}

function parityInitialBond(level: AffinityLevel, now: number, tuning: PerformanceTuning): BondState {
  const thresholds = tuning.bond.thresholds;
  let score = 0;
  if (level === 'familiar') score = thresholds.familiar;
  else if (level === 'trusted') score = thresholds.trusted;
  else if (level === 'close') score = thresholds.close;
  return {
    score,
    level,
    metAt: now,
    lastActiveAt: now,
    lastPromotedAt: 0,
    interactions: 0,
    romanceEnabled: false,
  };
}

function parityVars(input: SimulationInput): Record<string, string> {
  const result: Record<string, string> = { ...PARITY_VARS };
  if (input.vars) {
    for (const [key, value] of Object.entries(input.vars)) {
      if (typeof value === 'string') result[key] = value;
      else if (typeof value === 'number' && Number.isFinite(value)) result[key] = String(value);
      else if (value === undefined) result[key] = '';
    }
  }
  return result;
}

interface ExpectedCandidateRow {
  id: string;
  eligible: boolean;
  weight: number;
  effectiveWeight: number;
  inCooldown: boolean;
  cooldownKey: string;
  assetAvailable: boolean;
  actionKey?: string;
  emotionKey?: string;
  effectKeys: string[];
  droppedEffects: string[];
}

interface CoreStepResult {
  at: number;
  decision: DirectorDecision;
  script?: DirectedPerformanceScript;
  fallbackScript: boolean;
  moodBefore: MoodState;
  moodAfter: MoodState;
  bondBefore: BondState;
  bondAfter: BondState;
  bondUpdate?: BondUpdate;
  assetKeysByCandidate: Map<string, CoreAssetDetail>;
  recentKeysBefore: Set<string>;
  expectedCandidates: ExpectedCandidateRow[];
}

/**
 * 直接驱动 core 的 PerformancePool / LineBank / AssetFallback / PerformanceDirector /
 * MoodModel / BondModel；不调用编辑器 simulation 模块的任何内部辅助。
 */
function createCoreDriver(
  project: EditorProject,
  options: {
    seed?: number;
    initialNow: number;
    initialMood: MoodLabel;
    initialLevel: AffinityLevel;
  },
) {
  const tuning = mergePerformanceTuning(project.tuningOverride);
  const clock = { current: options.initialNow };
  const now = () => clock.current;
  let rng = mulberry32(options.seed ?? (Date.now() >>> 0));
  const random = () => rng();
  const reseed = (seed: number) => {
    rng = mulberry32(seed);
  };

  const candidates = Array.isArray(project.candidates) ? project.candidates : [];
  const templates = Array.isArray(project.lineTemplates) ? project.lineTemplates : [];
  const assetResolver = createCoreAssetResolver(project, tuning);

  let pool = new PerformancePool(candidates, {
    cooldownWindow: tuning.candidateCooldownWindow,
    cooldownWeightFactor: tuning.cooldownWeightFactor,
    random,
    now,
    history: [],
  });
  const lineBank = new LineBank(templates, { random });
  const director = new PerformanceDirector({
    pool,
    lineBank,
    tuning: stripCooldown(tuning),
    now,
    random,
    resolveAssetKeys: assetResolver.resolveAssetKeys,
  });

  const moodModel = new MoodModel({
    tuning: tuning.mood,
    failureEscalation: tuning.failureEscalation,
    now,
  });
  moodModel.reset({
    label: options.initialMood,
    intensity: tuning.mood.baselineIntensity,
    baseline: 'neutral',
    updatedAt: options.initialNow,
  });
  const bondModel = new BondModel(parityInitialBond(options.initialLevel, options.initialNow, tuning), {
    tuning: tuning.bond,
    now,
  });
  let consecutiveFailures = 0;

  const replaceHistory = (ids: readonly string[], event: PerformanceEvent, at: number) => {
    const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
    const records: PerformanceHistoryRecord[] = [];
    for (const id of ids) {
      if (typeof id !== 'string' || id.length === 0) continue;
      const candidate = byId.get(id);
      const record: PerformanceHistoryRecord = {
        candidateId: id,
        cooldownKey: candidate ? candidate.cooldownKey : id,
        event: candidate ? candidate.event : event,
        playedAt: at,
      };
      if (candidate?.lineTemplateId !== undefined) record.lineTemplateId = candidate.lineTemplateId;
      records.push(record);
    }
    pool = new PerformancePool(candidates, {
      cooldownWindow: tuning.candidateCooldownWindow,
      cooldownWeightFactor: tuning.cooldownWeightFactor,
      random,
      now,
      history: records,
    });
    director.updateConfig({ pool });
  };

  const drain = () => {
    for (let guard = 0; guard < 64; guard += 1) {
      if (!director.isBusy) return;
      const current = director.current;
      const startedAt = director.startedAt ?? clock.current;
      const duration = current && Number.isFinite(current.durationMs) ? Math.max(0, current.durationMs) : 0;
      const end = Math.max(clock.current, startedAt + duration);
      clock.current = end;
      const decision = director.complete(end);
      if (!decision.script || decision.reason === 'idle') return;
    }
  };

  const apply = (input: SimulationInput): CoreStepResult => {
    const explicitAt =
      typeof input.atMs === 'number' && Number.isFinite(input.atMs) ? input.atMs : undefined;
    if (explicitAt === undefined) drain();
    if (typeof input.seed === 'number' && Number.isFinite(input.seed)) reseed(input.seed);
    const at = explicitAt !== undefined ? Math.max(0, explicitAt) : clock.current;
    clock.current = at;

    if (Array.isArray(input.recentCandidateIds)) {
      replaceHistory(input.recentCandidateIds, input.event, at);
    }

    const requestedMax =
      typeof input.maxSegmentMs === 'number' && Number.isFinite(input.maxSegmentMs)
        ? input.maxSegmentMs
        : tuning.maxSegmentDurationMs;
    const stepTuning = mergePerformanceTuning(tuning, { maxSegmentDurationMs: requestedMax });
    director.updateConfig({ tuning: { maxSegmentDurationMs: stepTuning.maxSegmentDurationMs } });

    const moodBefore = moodModel.state;
    const bondBefore = bondModel.state;
    const requestMood = { ...moodBefore, label: input.mood, updatedAt: at };
    const requestBond = { ...bondBefore, level: input.level, lastActiveAt: at };
    const vars = parityVars(input);

    const historyBefore = pool.history;
    const windowSize = Math.max(0, Math.floor(tuning.candidateCooldownWindow));
    const recentKeysBefore = new Set<string>();
    if (windowSize > 0) {
      for (const record of historyBefore.slice(-windowSize)) {
        if (record.cooldownKey.length > 0) recentKeysBefore.add(record.cooldownKey);
      }
    }
    const assetKeysByCandidate = new Map<string, CoreAssetDetail>();
    const expectedCandidates: ExpectedCandidateRow[] = candidates
      .filter((candidate) => candidate.event === input.event)
      .map((candidate) => {
        const assets = assetResolver.detail(candidate, input.mood);
        assetKeysByCandidate.set(candidate.id, assets);
        const levelMoodEligible = isCandidateEligible(candidate, {
          event: input.event,
          mood: input.mood,
          level: input.level,
        });
        const eligible = levelMoodEligible && assets.available;
        const weight =
          typeof candidate.weight === 'number' && Number.isFinite(candidate.weight)
            ? candidate.weight
            : 0;
        const baseWeight = weight > 0 ? weight : 0;
        const cooldownKey = typeof candidate.cooldownKey === 'string' ? candidate.cooldownKey : '';
        const inCooldown = cooldownKey.length > 0 && recentKeysBefore.has(cooldownKey);
        const effectiveWeight = eligible
          ? baseWeight * (inCooldown ? tuning.cooldownWeightFactor : 1)
          : 0;
        return {
          id: candidate.id,
          eligible,
          weight,
          effectiveWeight,
          inCooldown,
          cooldownKey,
          assetAvailable: assets.available,
          actionKey: assets.actionKey,
          emotionKey: assets.emotionKey,
          effectKeys: assets.effectKeys,
          droppedEffects: assets.droppedEffects,
        };
      });

    const request: {
      event: PerformanceEvent;
      mood: typeof requestMood;
      bond: typeof requestBond;
      vars: Record<string, string>;
      force: boolean;
      longRunning: boolean;
      interruptible?: boolean;
    } = {
      event: input.event,
      mood: requestMood,
      bond: requestBond,
      vars,
      force: input.force === true,
      longRunning: input.longRunning === true,
    };
    if (typeof input.interruptible === 'boolean') request.interruptible = input.interruptible;

    const decision = director.request(request, at);
    const script = decision.script;
    let recorded = false;
    if (script) {
      const historyAfter = pool.history;
      const last = historyAfter[historyAfter.length - 1];
      recorded =
        historyAfter.length > historyBefore.length &&
        last !== undefined &&
        last.candidateId === script.candidateId &&
        last.playedAt === at;
    }
    const fallbackScript = script !== undefined && !recorded;

    const moodEvent = MOOD_EVENT_BY_PERFORMANCE[input.event];
    if (input.event === 'error') consecutiveFailures += 1;
    const failureCount =
      typeof input.failureCount === 'number' && Number.isFinite(input.failureCount)
        ? input.failureCount
        : consecutiveFailures;
    if (moodEvent !== null) {
      moodModel.applyEvent(moodEvent, { failureCount, now: at });
    }
    if (input.event === 'success') consecutiveFailures = 0;

    let bondUpdate: BondUpdate | undefined;
    if (decision.accepted && script && script.event === 'success') {
      bondUpdate = bondModel.recordInteraction({ positive: true, now: at });
    }

    const result: CoreStepResult = {
      at,
      decision,
      fallbackScript,
      moodBefore,
      moodAfter: moodModel.state,
      bondBefore,
      bondAfter: bondModel.state,
      assetKeysByCandidate,
      recentKeysBefore,
      expectedCandidates,
    };
    if (script) result.script = script;
    if (bondUpdate !== undefined) result.bondUpdate = bondUpdate;
    return result;
  };

  return { apply };
}

function pickCandidateRowFingerprint(row: SimulationResult['candidates'][number]) {
  return {
    id: row.candidate.id,
    eligible: row.eligible,
    weight: row.weight,
    effectiveWeight: row.effectiveWeight,
    inCooldown: row.inCooldown,
    cooldownKey: row.cooldownKey,
    assetAvailable: row.assetAvailable,
  };
}

/** 编辑器 simulatePerformance/simulateSequence 的单步结果与直接驱动 core 的结果逐字段对照 */
function expectCoreParity(editor: SimulationResult, core: CoreStepResult): void {
  expect(editor.decision).toEqual(core.decision);
  expect(editor.script).toEqual(core.script);
  expect(editor.picked).toEqual(core.script?.candidate);
  expect(editor.lineText).toBe(core.script?.lineText);
  expect(editor.lineRendered).toBe(core.script?.lineText);
  expect(editor.lineTemplate?.id).toBe(core.script?.lineTemplateId);
  expect(editor.lineMissing).toBe(
    core.script && core.script.lineTemplateId === undefined ? true : undefined,
  );
  expect(editor.fallbackUsed).toBe(core.script?.fallback ?? false);
  expect(editor.fallbackScript).toBe(core.fallbackScript);
  expect(editor.interruptible).toBe(core.script?.interruptible ?? editor.input.interruptible !== false);
  expect(editor.durationMs).toBe(core.script?.durationMs ?? 0);
  const event = core.script?.event ?? editor.input.event;
  expect(editor.priority).toBe(PERFORMANCE_EVENT_PRIORITY[event] ?? 0);
  if (core.script) {
    expect(editor.durationMs).toBeGreaterThan(0);
    expect(editor.fallbackReason).toBe(
      core.fallbackScript ? editor.fallbackReason : core.script.fallback ? 'no_line' : undefined,
    );
  } else {
    expect(editor.segments).toEqual([]);
    expect(editor.fallbackUsed).toBe(false);
    expect(editor.fallbackScript).toBe(false);
  }

  expect(editor.mood.before).toEqual(core.moodBefore);
  expect(editor.mood.after).toEqual(core.moodAfter);
  expect(editor.mood.event).toBe(MOOD_EVENT_BY_PERFORMANCE[editor.input.event]);
  expect(editor.mood.changed).toBe(
    core.moodBefore.label !== core.moodAfter.label ||
      core.moodBefore.intensity !== core.moodAfter.intensity,
  );
  expect(editor.bond.before).toEqual(core.bondBefore);
  expect(editor.bond.after).toEqual(core.bondAfter);
  expect(editor.bond.update).toEqual(core.bondUpdate);

  expect(editor.candidates.map(pickCandidateRowFingerprint)).toEqual(
    core.expectedCandidates.map((row) => ({
      id: row.id,
      eligible: row.eligible,
      weight: row.weight,
      effectiveWeight: row.effectiveWeight,
      inCooldown: row.inCooldown,
      cooldownKey: row.cooldownKey,
      assetAvailable: row.assetAvailable,
    })),
  );
  for (const row of editor.candidates) {
    const assets = core.assetKeysByCandidate.get(row.candidate.id);
    if (!assets) continue;
    if (assets.available) {
      expect(row.actionKey).toBe(assets.actionKey);
      expect(row.emotionKey).toBe(assets.emotionKey);
      expect(row.effectKeys ?? []).toEqual(assets.effectKeys);
    } else {
      expect(row.actionKey).toBe(assets.actionKey);
      expect(row.emotionKey).toBe(assets.emotionKey);
    }
    expect(row.droppedEffects ?? []).toEqual(assets.droppedEffects);
  }
}

function compareSingle(project: EditorProject, input: SimulationInput): SimulationResult {
  const editor = simulatePerformance(project, input);
  const driver = createCoreDriver(project, {
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
    initialNow: input.atMs !== undefined ? Math.max(0, input.atMs) : 0,
    initialMood: input.mood,
    initialLevel: input.level,
  });
  const core = driver.apply(input);
  expectCoreParity(editor, core);
  return editor;
}

function compareSequence(
  project: EditorProject,
  steps: SimulationInput[],
): { editor: SimulationResult[]; core: CoreStepResult[] } {
  const first = steps[0];
  if (!first) throw new Error('测试序列不能为空');
  const editor = simulateSequence(project, steps);
  const driver = createCoreDriver(project, {
    ...(first.seed !== undefined ? { seed: first.seed } : {}),
    initialNow: first.atMs !== undefined ? Math.max(0, first.atMs) : 0,
    initialMood: first.mood,
    initialLevel: first.level,
  });
  const core = steps.map((step) => driver.apply(step));
  expect(editor).toHaveLength(core.length);
  editor.forEach((result, index) => {
    const coreResult = core[index];
    if (!coreResult) throw new Error(`缺少第 ${index} 步 core 结果`);
    expectCoreParity(result, coreResult);
  });
  return { editor, core };
}

// ─────────────────────────────────────────────────────────────

describe('跨包口径对照：编辑器 simulatePerformance/simulateSequence ↔ 直接驱动 @deskbuddy/core', () => {
  it('A 冷却按 cooldownKey 计算，历史记录与 core Pool 完全一致', () => {
    const project = projectWith([
      makeCandidate('a', { weight: 10, cooldownKey: 'k1', effects: [] }),
      makeCandidate('b', { weight: 10, cooldownKey: 'k1', action: 'wave' }),
      makeCandidate('c', { weight: 10, cooldownKey: 'k2', action: 'wave' }),
      makeCandidate('d', { weight: 10, cooldownKey: '', action: 'wave' }),
    ]);
    const single = compareSingle(
      project,
      baseInput({ seed: 8, recentCandidateIds: ['a', 'a', 'a'] }),
    );
    expect(single.candidates.find((row) => row.candidate.id === 'a')).toMatchObject({
      inCooldown: true,
      effectiveWeight: 3,
    });
    expect(single.candidates.find((row) => row.candidate.id === 'b')).toMatchObject({
      inCooldown: true,
      effectiveWeight: 3,
    });
    expect(single.candidates.find((row) => row.candidate.id === 'c')).toMatchObject({
      inCooldown: false,
      effectiveWeight: 10,
    });
    compareSingle(project, baseInput({ seed: 8, recentCandidateIds: ['a', 'unknown', 'other'] }));
    compareSingle(project, baseInput({ seed: 8, recentCandidateIds: ['d', 'd', 'd'] }));

    const { editor } = compareSequence(project, [
      baseInput({ seed: 3 }),
      baseInput({ seed: 3 }),
      baseInput({ seed: 3 }),
    ]);
    const firstKey = editor[0]?.picked?.cooldownKey;
    expect(firstKey === 'k1' || firstKey === 'k2').toBe(true);
    for (const row of editor[1]?.candidates ?? []) {
      if (row.cooldownKey === firstKey && row.cooldownKey.length > 0) {
        expect(row.inCooldown).toBe(true);
      } else {
        expect(row.inCooldown).toBe(false);
      }
    }
  });

  it('B 优先级、抢占、锁定入队、force 与 core PerformanceDirector 决策一致', () => {
    const lockedProject = projectWith(
      [
        makeCandidate('x', {
          event: 'success',
          effects: [],
          lineTemplateId: 'line_success',
          interruptible: false,
        }),
        makeCandidate('e', {
          event: 'error',
          effects: [],
          lineTemplateId: '',
          interruptible: true,
        }),
        makeCandidate('w', {
          event: 'waiting',
          effects: [],
          lineTemplateId: '',
          interruptible: true,
        }),
      ],
      [makeTemplate('line_success', { eventType: 'success', mood: 'neutral', text: '成功' })],
    );
    const locked = compareSequence(lockedProject, [
      baseInput({ seed: 5, atMs: 0 }),
      baseInput({ seed: 5, event: 'error', atMs: 500 }),
      baseInput({ seed: 5, event: 'waiting', atMs: 600 }),
      baseInput({ seed: 5, event: 'waiting', atMs: 700, force: true }),
      baseInput({ seed: 5, event: 'idle', atMs: 800 }),
    ]);
    expect(locked.editor[1]?.decision).toMatchObject({
      accepted: false,
      reason: 'rejected_locked',
      queued: 'error',
    });
    expect(locked.editor[2]?.decision).toMatchObject({
      accepted: false,
      reason: 'rejected_locked',
      queued: 'error',
    });
    expect(locked.editor[3]?.decision.preempted?.candidateId).toBe('x');
    expect(locked.editor[3]?.notes.some((note) => note.includes('force=true'))).toBe(true);
    expect(locked.editor[4]?.decision).toMatchObject({
      accepted: false,
      reason: 'rejected_lower_priority',
    });

    const normalProject = projectWith(
      [
        makeCandidate('x', { event: 'success', effects: [], lineTemplateId: 'line_success' }),
        makeCandidate('e', { event: 'error', effects: [], lineTemplateId: '' }),
      ],
      [makeTemplate('line_success', { eventType: 'success', mood: 'neutral', text: '成功' })],
    );
    const normal = compareSequence(normalProject, [
      baseInput({ seed: 9, atMs: 0 }),
      baseInput({ seed: 9, event: 'error', atMs: 400 }),
      baseInput({ seed: 9, event: 'idle', atMs: 800 }),
      baseInput({ seed: 9, event: 'success', atMs: 900 }),
      baseInput({ seed: 9, event: 'success', atMs: 1000, interruptible: false }),
    ]);
    expect(normal.editor[1]?.decision.preempted?.candidateId).toBe('x');
    expect(normal.editor[1]?.picked?.id).toBe('e');
    expect(normal.editor[2]?.decision.reason).toBe('rejected_lower_priority');
    expect(normal.editor[3]?.decision.reason).toBe('rejected_lower_priority');
    expect(normal.editor[4]?.decision.reason).toBe('rejected_lower_priority');

    const samePriority = compareSequence(normalProject, [
      baseInput({ seed: 9, atMs: 0 }),
      baseInput({ seed: 9, atMs: 400 }),
    ]);
    expect(samePriority.editor[1]?.decision.preempted?.candidateId).toBe('x');
    expect(samePriority.editor[1]?.decision.reason).toBe('accepted');
  });

  it('C 可打断性保持候选自身 interruptible，error / waiting 不被强制锁定', () => {
    const errorProject = projectWith(
      [
        makeCandidate('c_error', {
          event: 'error',
          effects: [],
          lineTemplateId: 't_error',
          interruptible: true,
        }),
      ],
      [makeTemplate('t_error', { eventType: 'error', mood: 'neutral', text: '出错了：{reason}' })],
    );
    const errorResult = compareSingle(errorProject, baseInput({ event: 'error' }));
    expect(errorResult.interruptible).toBe(true);
    expect(errorResult.script?.interruptible).toBe(true);

    const waitingProject = projectWith(
      [
        makeCandidate('c_wait', {
          event: 'waiting',
          action: 'wait_confirm',
          effects: [],
          lineTemplateId: 't_wait',
          interruptible: true,
        }),
      ],
      [makeTemplate('t_wait', { eventType: 'waiting', mood: 'neutral', text: '等待确认' })],
    );
    const waitingResult = compareSingle(waitingProject, baseInput({ event: 'waiting' }));
    expect(waitingResult.interruptible).toBe(true);
    expect(waitingResult.priority).toBe(90);
    expect(waitingResult.script?.actionKey).toBe('idle');

    const lockedProject = updateTuningOverride(createValidProject(), {});
    const lockedResult = compareSingle(
      withCandidates(lockedProject, [
        makeCandidate('cand_locked', { interruptible: false, effects: [], lineTemplateId: 'line_success' }),
      ]),
      baseInput({ seed: 2 }),
    );
    expect(lockedResult.interruptible).toBe(false);
    expect(lockedResult.script?.interruptible).toBe(false);

    compareSingle(errorProject, baseInput({ event: 'error', interruptible: false, seed: 2 }));
    compareSingle(createValidProject(), baseInput({ interruptible: true, seed: 2 }));
  });

  it('D 无候选/无可用素材时与 core 回退脚本的 candidateId、台词、时长、动作与节拍一致', () => {
    const empty = projectWith([], []);
    for (const event of ['success', 'error', 'waiting', 'idle'] as const) {
      const result = compareSingle(empty, baseInput({ event, seed: 3 }));
      expect(result.fallbackScript).toBe(true);
      expect(result.fallbackUsed).toBe(true);
      expect(result.fallbackReason).toBe('no_candidate');
      expect(result.picked?.id).toBe(`fallback-${event}`);
      expect(result.script).toMatchObject({
        event,
        candidateId: `fallback-${event}`,
        action: 'idle',
        emotion: 'neutral',
        actionKey: 'idle',
        emotionKey: 'neutral',
        effectKeys: [],
        effects: [],
        durationMs: 1000,
        interruptible: true,
        fallback: true,
      });
      expect(result.lineText).toBe('嗯…我在这里陪着你。');
      expect(result.lineMissing).toBe(true);
      expect(result.lineTemplate).toBeUndefined();
      expect(result.script?.beat).toEqual(
        event === 'error'
          ? { lineDelayMs: 100, actionStartMs: 0, effectStartMs: 160, holdMs: 1800 }
          : event === 'waiting'
            ? { lineDelayMs: 100, actionStartMs: 180, effectStartMs: 300, holdMs: 3000 }
            : event === 'idle'
              ? { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 2000 }
              : { lineDelayMs: 0, actionStartMs: 160, effectStartMs: 0, holdMs: 1500 },
      );
    }
    const capped = compareSingle(empty, baseInput({ event: 'error', maxSegmentMs: 500, seed: 3 }));
    expect(capped.durationMs).toBe(500);
    expect(capped.script?.durationMs).toBe(500);
    const locked = compareSingle(empty, baseInput({ event: 'error', interruptible: false, seed: 3 }));
    expect(locked.script?.interruptible).toBe(false);

    const onlyClose = projectWith([makeCandidate('only_close', { minLevel: 'close', moods: ['sad'] })]);
    const noEligible = compareSingle(onlyClose, baseInput({ event: 'success', mood: 'happy' }));
    expect(noEligible.fallbackScript).toBe(true);
    expect(noEligible.fallbackReason).toBe('no_candidate');
  });

  it('E 显式模板存在性/eventType/minLevel 门槛与三级回退和 core LineBank 一致', () => {
    const valid = createValidProject();
    const validResult = compareSingle(valid, baseInput());
    expect(validResult.lineTemplate?.id).toBe('line_success');

    const missing = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: 'missing_template',
        }),
      ],
      [makeTemplate('t_neutral', { mood: 'neutral', text: 'neutral 模板' })],
    );
    const missingResult = compareSingle(missing, baseInput({ mood: 'calm' }));
    expect(missingResult.lineTemplate?.id).toBe('t_neutral');

    const mismatch = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: 't_error',
        }),
      ],
      [makeTemplate('t_error', { eventType: 'error', mood: 'neutral', text: '出错了：{reason}' })],
    );
    const mismatchResult = compareSingle(mismatch, baseInput());
    expect(mismatchResult.lineTemplate).toBeUndefined();
    expect(mismatchResult.fallbackUsed).toBe(true);
    expect(mismatchResult.fallbackReason).toBe('no_line');
    expect(mismatchResult.lineText).toBe('嗯…我在这里陪着你。');

    const mismatchFallback = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: 't_error',
        }),
      ],
      [
        makeTemplate('t_error', { eventType: 'error', mood: 'neutral', text: '出错了：{reason}' }),
        makeTemplate('t_success', { eventType: 'success', mood: 'neutral', text: '成功：{name}' }),
      ],
    );
    const mismatchFallbackResult = compareSingle(mismatchFallback, baseInput());
    expect(mismatchFallbackResult.lineTemplate?.id).toBe('t_success');
    expect(mismatchFallbackResult.fallbackUsed).toBe(false);

    const minLevelProject = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: 't_close',
        }),
      ],
      [
        makeTemplate('t_close', { minLevel: 'close', mood: 'neutral', text: 'close 专属' }),
        makeTemplate('t_open', { minLevel: 'stranger', mood: 'neutral', text: 'open 可用' }),
      ],
    );
    const minLevelResult = compareSingle(minLevelProject, baseInput({ level: 'stranger' }));
    expect(minLevelResult.lineTemplate?.id).toBe('t_open');
    const closeResult = compareSingle(minLevelProject, baseInput({ level: 'close' }));
    expect(closeResult.lineTemplate?.id).toBe('t_close');

    const explicitMood = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: 't_happy',
        }),
      ],
      [makeTemplate('t_happy', { mood: 'happy', text: '开心模板' })],
    );
    const explicitMoodResult = compareSingle(explicitMood, baseInput({ mood: 'neutral' }));
    expect(explicitMoodResult.lineTemplate?.id).toBe('t_happy');

    const staged = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: '',
        }),
      ],
      [
        makeTemplate('t_happy', { mood: 'happy', text: 'happy 模板' }),
        makeTemplate('t_neutral', { mood: 'neutral', text: 'neutral 模板' }),
        makeTemplate('t_sad', { mood: 'sad', text: 'sad 模板' }),
      ],
    );
    const calm = compareSingle(staged, baseInput({ mood: 'calm' }));
    expect(calm.lineTemplate?.id).toBe('t_neutral');
    // mood != neutral 时先回退到 event + neutral；缺少 neutral 模板才进入任意心情档
    const excited = compareSingle(staged, baseInput({ mood: 'excited', seed: 3 }));
    expect(excited.lineTemplate?.id).toBe('t_neutral');
    const arbitraryTier = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: '',
        }),
      ],
      [
        makeTemplate('t_happy', { mood: 'happy', text: 'happy 模板' }),
        makeTemplate('t_sad', { mood: 'sad', text: 'sad 模板' }),
      ],
    );
    const arbitrary = compareSingle(arbitraryTier, baseInput({ mood: 'excited', seed: 3 }));
    expect(['t_happy', 't_sad']).toContain(arbitrary.lineTemplate?.id);

    const tiered = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: '',
        }),
      ],
      [
        makeTemplate('t_low', { minLevel: 'stranger', mood: 'neutral', text: 'low' }),
        makeTemplate('t_high', { minLevel: 'trusted', mood: 'neutral', text: 'high' }),
        makeTemplate('t_close', { minLevel: 'close', mood: 'neutral', text: 'close' }),
      ],
    );
    for (const level of ['stranger', 'familiar', 'trusted', 'close'] as const) {
      compareSingle(tiered, baseInput({ level, seed: 5 }));
    }

    const noTemplates = projectWith([
      makeCandidate('c_success', { effects: [], lineTemplateId: '' }),
    ], []);
    const noTemplateResult = compareSingle(noTemplates, baseInput());
    expect(noTemplateResult.fallbackUsed).toBe(true);
    expect(noTemplateResult.fallbackScript).toBe(false);
    expect(noTemplateResult.fallbackReason).toBe('no_line');
    expect(noTemplateResult.script?.fallback).toBe(true);
  });

  it('F 素材回退链、候选过滤与全缺回退和 core AssetFallback + Director 一致', () => {
    const project = createValidProject();
    const mapping: AssetMappingConfig = {
      actions: {
        'action:happy:wave': 'wave_happy',
        'action:neutral:wave': 'wave_neutral',
        'action:idle': 'idle_anim',
      },
      emotions: {
        'emotion:happy:happy': 'happy_happy',
        'emotion:neutral:happy': 'happy_neutral',
        'emotion:idle': 'emotion_idle',
      },
      effects: {
        'effect:neutral:sparkle': 'fx_neutral_sparkle',
      },
      fallbackChain: [...ASSET_FALLBACK_CHAIN],
    };
    const chained: EditorProject = {
      ...project,
      assetMapping: mapping,
      candidates: [
        makeCandidate('c_wave', {
          action: 'wave',
          emotion: 'happy',
          effects: ['sparkle', 'missing_fx'],
          moods: ['happy'],
          lineTemplateId: 'line_success',
        }),
      ],
    };
    const chainedResult = compareSingle(chained, baseInput({ mood: 'happy', seed: 4 }));
    expect(chainedResult.script).toMatchObject({
      actionKey: 'action:happy:wave',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:neutral:sparkle'],
    });
    expect(chainedResult.assetFallbackUsed).toBe(true);
    expect(chainedResult.fallbackUsed).toBe(false);
    expect(chainedResult.script?.fallback).toBe(false);

    // 编辑器直接键映射经兼容链命中
    const directResult = compareSingle(project, baseInput());
    expect(directResult.script).toMatchObject({ actionKey: 'idle', emotionKey: 'neutral' });
    expect(directResult.assetFallbackUsed).toBe(false);

    // 一个候选素材缺失被跳过，另一个可用候选被抽中
    const partial: EditorProject = {
      ...project,
      assetMapping: {
        actions: { idle: 'idle' },
        emotions: { neutral: 'neutral' },
        effects: {},
        fallbackChain: [...ASSET_FALLBACK_CHAIN],
      },
      candidates: [
        makeCandidate('c_missing', {
          action: 'wave',
          emotion: 'happy',
          effects: [],
          lineTemplateId: '',
        }),
        makeCandidate('c_ok', {
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: 'line_success',
        }),
      ],
    };
    const partialResult = compareSingle(partial, baseInput({ seed: 2 }));
    expect(partialResult.picked?.id).toBe('c_ok');
    expect(partialResult.fallbackUsed).toBe(false);
    expect(partialResult.candidates.find((row) => row.candidate.id === 'c_missing')).toMatchObject({
      eligible: false,
      excludedReason: 'asset',
      assetAvailable: false,
    });

    // 全部候选动作/情绪不可解析：整段回退
    const allMissing: EditorProject = {
      ...partial,
      assetMapping: {
        actions: {},
        emotions: {},
        effects: {},
        fallbackChain: [...ASSET_FALLBACK_CHAIN],
      },
    };
    const allMissingResult = compareSingle(allMissing, baseInput({ seed: 2 }));
    expect(allMissingResult.fallbackScript).toBe(true);
    expect(allMissingResult.fallbackReason).toBe('asset_missing');
    expect(allMissingResult.picked?.id).toBe('fallback-success');

    // 自定义链顺序与 tuningOverride 覆盖
    const orderedMapping: AssetMappingConfig = {
      actions: { 'action:neutral:wave': 'wave_neutral', 'action:happy:wave': 'wave_happy' },
      emotions: { neutral: 'neutral_direct' },
      effects: {},
      fallbackChain: ['{kind}:neutral:{name}', '{kind}:{mood}:{name}', '{kind}:idle'],
    };
    const ordered: EditorProject = {
      ...project,
      assetMapping: orderedMapping,
      candidates: [
        makeCandidate('c_wave', {
          action: 'wave',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: '',
        }),
      ],
    };
    expect(compareSingle(ordered, baseInput({ mood: 'happy' })).script?.actionKey).toBe(
      'action:neutral:wave',
    );
    const overridden = updateTuningOverride(ordered, {
      assetFallbackChain: ['{kind}:{mood}:{name}', '{kind}:neutral:{name}', '{kind}:idle'],
    });
    expect(compareSingle(overridden, baseInput({ mood: 'happy' })).script?.actionKey).toBe(
      'action:happy:wave',
    );
  });

  it('G 台词同档 fresh-first 防重复与 core LineBank 连续选择一致', () => {
    const project = projectWith(
      [
        makeCandidate('c_success', {
          effects: [],
          lineTemplateId: '',
        }),
      ],
      [
        makeTemplate('t1', { minLevel: 'stranger', mood: 'neutral', text: '一号模板' }),
        makeTemplate('t2', { minLevel: 'stranger', mood: 'neutral', text: '二号模板' }),
        makeTemplate('t3', { minLevel: 'stranger', mood: 'neutral', text: '三号模板' }),
      ],
    );
    const { editor } = compareSequence(project, [
      baseInput({ seed: 1 }),
      baseInput({ seed: 1 }),
      baseInput({ seed: 1 }),
    ]);
    const ids = editor.map((result) => result.lineTemplate?.id);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).not.toBe(ids[2]);
    expect(new Set(ids).size).toBeGreaterThanOrEqual(2);
  });

  it('H 原始节拍与 lineDelayMs 分段对照 core script.beat', () => {
    const project = updateTuningOverride(createValidProject(), {
      bubbleDurationMs: 1000,
      defaultBeats: {
        success: {
          lineDelayMs: 80,
          actionStartMs: 3000,
          effectStartMs: 200,
          holdMs: 5000,
        },
      },
    });
    const result = compareSingle(project, baseInput({ maxSegmentMs: 2000 }));
    expect(result.script?.beat).toEqual({
      lineDelayMs: 80,
      actionStartMs: 3000,
      effectStartMs: 200,
      holdMs: 5000,
    });
    const byKey = new Map(result.segments.map((segment) => [segment.key, segment]));
    expect(byKey.get('line')).toMatchObject({ startMs: 80, endMs: 1080 });
    expect(byKey.get('action')).toMatchObject({ startMs: 2000, endMs: 2000 });
    expect(byKey.get('effect')).toMatchObject({ startMs: 200, endMs: 2000 });
    expect(byKey.get('hold')).toMatchObject({
      startMs: 0,
      endMs: 2000,
      detail: '收尾停留 5000ms',
    });

    const defaultResult = compareSingle(createValidProject(), baseInput());
    expect(defaultResult.script?.beat).toEqual({
      lineDelayMs: 0,
      actionStartMs: 160,
      effectStartMs: 0,
      holdMs: 1500,
    });
    expect(defaultResult.segments.find((segment) => segment.key === 'hold')).toMatchObject({
      startMs: 900,
      endMs: 2400,
    });
  });

  it('I 连续试跑中 MoodModel / BondModel 迁移、晋升与 core 完全一致', () => {
    const three = compareSequence(createValidProject(), [
      baseInput({ mood: 'neutral', seed: 1 }),
      baseInput({ mood: 'neutral', seed: 1 }),
      baseInput({ mood: 'neutral', seed: 1 }),
    ]);
    expect(three.editor[0]?.mood.after.label).toBe('neutral');
    expect(three.editor[1]?.mood.after.label).toBe('neutral');
    expect(three.editor[2]?.mood.after.label).toBe('happy');
    expect(three.editor[2]?.bond.after).toMatchObject({ score: 6, interactions: 3 });

    const familiarProject = withCandidates(createValidProject(), [
      makeCandidate('cand_success', {
        action: 'idle',
        emotion: 'neutral',
        effects: [],
        lineTemplateId: 'line_success',
      }),
    ]);
    const promotionSteps = Array.from({ length: 13 }, () =>
      baseInput({ mood: 'neutral', level: 'familiar', seed: 1 }),
    );
    const promotion = compareSequence(familiarProject, promotionSteps);
    expect(promotion.editor[11]?.bond.after.level).toBe('familiar');
    expect(promotion.editor[12]?.bond.update).toMatchObject({
      gained: 2,
      promoted: true,
      previousLevel: 'familiar',
    });
    expect(promotion.editor[12]?.bond.after).toMatchObject({
      score: 52,
      level: 'trusted',
      interactions: 13,
    });

    // 被拒绝/入队请求：MoodModel 仍更新，BondModel 不累计
    const lockedProject = updateTuningOverride(
      withCandidates(createValidProject(), [
        makeCandidate('cand_success', {
          effects: [],
          lineTemplateId: 'line_success',
          interruptible: false,
        }),
      ]),
      { mood: { step: 0.4, inertia: 0, baselineIntensity: 0.1 } },
    );
    const rejected = compareSequence(lockedProject, [
      baseInput({ mood: 'neutral', seed: 3, atMs: 0 }),
      baseInput({ mood: 'neutral', seed: 3, atMs: 500 }),
    ]);
    expect(rejected.editor[1]?.decision.reason).toBe('rejected_locked');
    expect(rejected.editor[1]?.bond.update).toBeUndefined();
    expect(rejected.editor[1]?.bond.after).toEqual(rejected.editor[0]?.bond.after);
    expect(rejected.editor[1]?.mood.after.intensity).not.toBe(rejected.editor[1]?.mood.before.intensity);

    // 失败事件只更新 mood，不扣关系分；error 与 success 的心情事件映射一致
    const errorProject = withCandidates(createValidProject(), [
      makeCandidate('cand_error', {
        event: 'error',
        effects: [],
        lineTemplateId: '',
      }),
    ]);
    const errorResult = compareSingle(
      errorProject,
      baseInput({ event: 'error', mood: 'confused', seed: 2 }),
    );
    expect(errorResult.mood.event).toBe('failure');
    expect(errorResult.mood.before.label).toBe('confused');
    expect(errorResult.mood.after.label).toBe('confused');
    expect(errorResult.mood.after.intensity).toBeCloseTo(0.45, 10);
    expect(errorResult.bond.before).toEqual(errorResult.bond.after);
    expect(errorResult.bond.update).toBeUndefined();
  });

  it('J script.fallback 仅表示句子/整段回退，素材链回退不置 true', () => {
    // 正常：fallback=false
    const normal = compareSingle(createValidProject(), baseInput());
    expect(normal.script?.fallback).toBe(false);
    expect(normal.fallbackUsed).toBe(false);
    expect(normal.fallbackScript).toBe(false);

    // 素材链回退但台词命中：fallback=false，assetFallbackUsed=true
    const project = createValidProject();
    const assetFallback: EditorProject = {
      ...project,
      assetMapping: {
        actions: { 'action:idle': 'idle_anim' },
        emotions: { 'emotion:idle': 'emotion_idle' },
        effects: {},
        fallbackChain: [...ASSET_FALLBACK_CHAIN],
      },
      candidates: [
        makeCandidate('cand_wave', {
          action: 'wave',
          emotion: 'happy',
          effects: [],
          lineTemplateId: 'line_success',
        }),
      ],
    };
    const assetOnly = compareSingle(assetFallback, baseInput());
    expect(assetOnly.assetFallbackUsed).toBe(true);
    expect(assetOnly.script?.fallback).toBe(false);
    expect(assetOnly.fallbackUsed).toBe(false);
    expect(assetOnly.fallbackScript).toBe(false);

    // 台词缺失但候选仍选中：fallback=true，fallbackScript=false
    const noLine = projectWith(
      [makeCandidate('c_success', { effects: [], lineTemplateId: '' })],
      [],
    );
    const noLineResult = compareSingle(noLine, baseInput());
    expect(noLineResult.script?.fallback).toBe(true);
    expect(noLineResult.fallbackUsed).toBe(true);
    expect(noLineResult.fallbackScript).toBe(false);
    expect(noLineResult.fallbackReason).toBe('no_line');

    // 整段回退脚本：fallback=true，fallbackScript=true
    const noCandidate = projectWith([], []);
    const noCandidateResult = compareSingle(noCandidate, baseInput());
    expect(noCandidateResult.script?.fallback).toBe(true);
    expect(noCandidateResult.fallbackUsed).toBe(true);
    expect(noCandidateResult.fallbackScript).toBe(true);
    expect(noCandidateResult.fallbackReason).toBe('no_candidate');
  });
});

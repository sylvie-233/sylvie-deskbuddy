import { describe, expect, it } from 'vitest';
import type { PerformanceBeat } from '@deskbuddy/types';
import {
  DEFAULT_ASSET_FALLBACK_CHAIN,
  DEFAULT_TUNING,
  KNOWN_EFFECT_NAMES,
  groupCandidates,
  groupTemplates,
  resolvePerformanceTuning,
  updateCandidate,
  updateTuningOverride,
} from '../src/lib';
import type { EditorProject, ValidationIssue } from '../src/lib';
import {
  BEAT_ORDER_HINT,
  analyzeMappingRow,
  beatFieldMax,
  beatWarnings,
  candidateBeatDuration,
  candidateVisibleLevels,
  clampBeat,
  clampBeatValue,
  computeBeatRows,
  describeBeatOrder,
  displayScopedPath,
  effectReferenceList,
  expandFallbackPattern,
  explainSampleResolution,
  fallbackChainIssues,
  filterPoolCandidates,
  findDuplicateTemplates,
  flattenCandidateGroups,
  flattenTemplateGroups,
  insertPlaceholderAt,
  issuesForCandidate,
  issuesForTemplate,
  lineTemplateReferenceCandidates,
  mappingSampleNameOptions,
  moveChainItem,
  resolveCandidateAssets,
  resolveEventBeat,
  splitPlaceholderSegments,
  truncateText,
} from '../src/modules/performance/performanceHelpers';
import {
  ALL_FALLBACK_PATTERNS,
  createValidProject,
  makeCandidate,
  makeTemplate,
  withCandidates,
  withTemplates,
} from './helpers';

const SUCCESS_BEAT: PerformanceBeat = { lineDelayMs: 0, actionStartMs: 160, effectStartMs: 0, holdMs: 1500 };

function beat(overrides: Partial<PerformanceBeat> = {}): PerformanceBeat {
  return { ...SUCCESS_BEAT, ...overrides };
}

describe('节拍约束与时间线行', () => {
  it('beatFieldMax：非停留字段不超过单段上限，停留额外不超过候选时长', () => {
    expect(beatFieldMax('lineDelayMs')).toBe(DEFAULT_TUNING.maxSegmentDurationMs);
    expect(beatFieldMax('holdMs')).toBe(DEFAULT_TUNING.maxSegmentDurationMs);
    expect(beatFieldMax('holdMs', { durationMs: 2400 })).toBe(2400);
    expect(beatFieldMax('holdMs', { durationMs: 9000 })).toBe(6000);
    expect(beatFieldMax('actionStartMs', { maxSegmentMs: 3000 })).toBe(3000);
    expect(beatFieldMax('holdMs', { durationMs: 2400, maxSegmentMs: 2000 })).toBe(2000);
    expect(beatFieldMax('holdMs', { durationMs: -10 })).toBe(0);
  });

  it('clampBeatValue：非负、取整、钳制到上限，非法数值归零', () => {
    expect(clampBeatValue('lineDelayMs', -50)).toBe(0);
    expect(clampBeatValue('lineDelayMs', 99999)).toBe(6000);
    expect(clampBeatValue('lineDelayMs', 1234.6, { maxSegmentMs: 5000 })).toBe(1235);
    expect(clampBeatValue('holdMs', 5000, { durationMs: 2400 })).toBe(2400);
    expect(clampBeatValue('holdMs', 900, { durationMs: 2400 })).toBe(900);
    expect(clampBeatValue('effectStartMs', Number.NaN)).toBe(0);
    expect(clampBeatValue('effectStartMs', Number.POSITIVE_INFINITY, { maxSegmentMs: 3000 })).toBe(0);
  });

  it('clampBeat 对四个字段同时生效', () => {
    const clamped = clampBeat(
      { lineDelayMs: -1, actionStartMs: 8000, effectStartMs: 400, holdMs: 5000 },
      { durationMs: 2400, maxSegmentMs: 6000 },
    );
    expect(clamped).toEqual({ lineDelayMs: 0, actionStartMs: 6000, effectStartMs: 400, holdMs: 2400 });
  });

  it('resolveEventBeat 读取默认值并合并 tuningOverride', () => {
    const project = createValidProject();
    expect(resolveEventBeat(project, 'success')).toEqual(SUCCESS_BEAT);
    const overridden = updateTuningOverride(project, {
      defaultBeats: { success: { holdMs: 900, effectStartMs: 80 } },
    });
    const resolved = resolveEventBeat(overridden, 'success');
    expect(resolved.holdMs).toBe(900);
    expect(resolved.effectStartMs).toBe(80);
    expect(resolved.lineDelayMs).toBe(SUCCESS_BEAT.lineDelayMs);
    expect(resolved.actionStartMs).toBe(SUCCESS_BEAT.actionStartMs);
  });

  it('beatWarnings：停留超时长、起始晚于时长、显式特效延迟早于动作', () => {
    expect(beatWarnings(beat({ effectStartMs: 200 }), { durationMs: 2400, hasEffects: true })).toEqual([]);
    expect(beatWarnings(beat(), { durationMs: 2400, hasEffects: true })).toEqual([]);
    const earlyEffect = beatWarnings(beat({ effectStartMs: 40 }), { durationMs: 2400, hasEffects: true });
    expect(earlyEffect).toEqual(['特效起始（40ms）早于动作起始（160ms），请确认时序是否符合预期']);
    expect(beatWarnings(beat({ effectStartMs: 40 }), { durationMs: 2400, hasEffects: false })).toEqual([]);
    const warnings = beatWarnings(
      beat({ holdMs: 3000, lineDelayMs: 2500, actionStartMs: 2600, effectStartMs: 100 }),
      { durationMs: 2400, hasEffects: true },
    );
    expect(warnings).toHaveLength(4);
    expect(warnings.some((item) => item.includes('收尾停留 3000ms 超过演出时长 2400ms'))).toBe(true);
    expect(warnings.some((item) => item.includes('台词延迟 2500ms'))).toBe(true);
    expect(warnings.some((item) => item.includes('动作起始 2600ms'))).toBe(true);
    expect(warnings.some((item) => item.includes('特效起始（100ms）早于动作起始（2600ms）'))).toBe(true);
    const effectLate = beatWarnings(beat({ actionStartMs: 160, effectStartMs: 3000 }), {
      durationMs: 2400,
      hasEffects: true,
    });
    expect(effectLate).toContain('特效起始 3000ms 超过演出时长 2400ms');
  });

  it('beatWarnings：无特效时不校验特效行；时长为 0 时无告警', () => {
    const warnings = beatWarnings(beat({ effectStartMs: 0, actionStartMs: 500 }), {
      durationMs: 2400,
      hasEffects: false,
    });
    expect(warnings).toEqual([]);
    expect(beatWarnings(beat({ holdMs: 9999 }), { durationMs: 0, hasEffects: true })).toEqual([]);
    expect(beatWarnings(beat({ holdMs: 9999 }), { durationMs: Number.NaN, hasEffects: true })).toEqual([]);
  });

  it('describeBeatOrder 固定口径与当前数值', () => {
    expect(BEAT_ORDER_HINT).toBe('收尾台词先上屏 → 动作/特效后停留回落');
    const withEffects = describeBeatOrder(beat(), true);
    expect(withEffects).toBe('台词（+0ms） → 动作（+160ms） → 特效（+0ms） → 停留 1500ms 后回落待机');
    const withoutEffects = describeBeatOrder(beat(), false);
    expect(withoutEffects).toBe('台词（+0ms） → 动作（+160ms） → 停留 1500ms 后回落待机');
  });

  it('computeBeatRows：四行起止时间与启用状态', () => {
    const rows = computeBeatRows(beat(), { durationMs: 2400, bubbleDurationMs: 4000, hasEffects: true });
    expect(rows.map((row) => row.key)).toEqual(['line', 'action', 'effect', 'hold']);
    expect(rows[0]).toMatchObject({ field: 'lineDelayMs', startMs: 0, endMs: 2400, inactive: false });
    expect(rows[1]).toMatchObject({ field: 'actionStartMs', startMs: 160, endMs: 2400, inactive: false });
    expect(rows[2]).toMatchObject({ field: 'effectStartMs', startMs: 0, endMs: 2400, inactive: false });
    expect(rows[3]).toMatchObject({ field: 'holdMs', startMs: 900, endMs: 2400, inactive: false });

    const noEffects = computeBeatRows(beat({ holdMs: 0 }), {
      durationMs: 2000,
      bubbleDurationMs: 500,
      hasEffects: false,
    });
    expect(noEffects[0]).toMatchObject({ startMs: 0, endMs: 500, inactive: false });
    expect(noEffects[2]).toMatchObject({ startMs: 0, endMs: 0, inactive: true });
    expect(noEffects[3]).toMatchObject({ startMs: 2000, endMs: 2000, inactive: true });

    const clamped = computeBeatRows(beat({ lineDelayMs: 5000, actionStartMs: 5000, holdMs: 5000 }), {
      durationMs: 1000,
      bubbleDurationMs: 300,
      hasEffects: true,
    });
    expect(clamped[0]).toMatchObject({ startMs: 1000, endMs: 1000 });
    expect(clamped[1]).toMatchObject({ startMs: 1000, endMs: 1000 });
    expect(clamped[3]).toMatchObject({ startMs: 0, endMs: 1000, inactive: false });

    const zero = computeBeatRows(beat(), { durationMs: 0, bubbleDurationMs: 1000, hasEffects: true });
    for (const row of zero) expect(row.inactive).toBe(true);
  });

  it('candidateBeatDuration：取候选时长与单段上限的较小值', () => {
    const project = createValidProject();
    expect(candidateBeatDuration(project)).toBe(6000);
    expect(candidateBeatDuration(project, makeCandidate('c1', { durationMs: 2400 }))).toBe(2400);
    expect(candidateBeatDuration(project, makeCandidate('c2', { durationMs: 9000 }))).toBe(6000);
    const tuned = updateTuningOverride(project, { maxSegmentDurationMs: 3000 });
    expect(candidateBeatDuration(tuned, makeCandidate('c3', { durationMs: 5000 }))).toBe(3000);
    expect(resolvePerformanceTuning(project.tuningOverride).maxSegmentDurationMs).toBe(6000);
  });
});

describe('候选池筛选、分组与定位', () => {
  const pool: EditorProject = withCandidates(createValidProject(), [
    makeCandidate('cand_happy_familiar', {
      event: 'success',
      moods: ['happy', 'sad'],
      minLevel: 'familiar',
      effects: ['sparkle', 'heart'],
      action: 'wave',
      cooldownKey: 'success_wave',
    }),
    makeCandidate('cand_any_stranger', {
      event: 'success',
      minLevel: 'stranger',
      cooldownKey: 'success_default',
      action: 'idle',
    }),
    makeCandidate('cand_error_happy', {
      event: 'error',
      moods: ['happy'],
      minLevel: 'trusted',
      cooldownKey: 'error_happy',
    }),
    makeCandidate('cand_calm_close', {
      event: 'success',
      moods: ['calm'],
      minLevel: 'close',
      cooldownKey: 'calm_close',
    }),
  ]);

  it('candidateVisibleLevels：minLevel 及以上阶段均可见', () => {
    expect(candidateVisibleLevels('stranger')).toEqual([
      { level: 'stranger', visible: true },
      { level: 'familiar', visible: true },
      { level: 'trusted', visible: true },
      { level: 'close', visible: true },
    ]);
    expect(candidateVisibleLevels('trusted')).toEqual([
      { level: 'stranger', visible: false },
      { level: 'familiar', visible: false },
      { level: 'trusted', visible: true },
      { level: 'close', visible: true },
    ]);
    expect(candidateVisibleLevels('close').filter((item) => item.visible).map((item) => item.level)).toEqual(['close']);
  });

  it('filterPoolCandidates：事件、心情、阶段、当前阶段可用与关键词', () => {
    const ids = (filters: Parameters<typeof filterPoolCandidates>[1]): string[] =>
      filterPoolCandidates(pool.candidates, filters).map((item) => item.id);

    expect(ids({})).toEqual([
      'cand_happy_familiar',
      'cand_any_stranger',
      'cand_error_happy',
      'cand_calm_close',
    ]);
    expect(ids({ event: 'success' })).toEqual(['cand_happy_familiar', 'cand_any_stranger', 'cand_calm_close']);
    expect(ids({ mood: 'happy' })).toEqual(['cand_happy_familiar', 'cand_error_happy']);
    expect(ids({ level: 'familiar' })).toEqual(['cand_happy_familiar']);
    expect(ids({ availableOnly: true, currentLevel: 'familiar' })).toEqual([
      'cand_happy_familiar',
      'cand_any_stranger',
    ]);
    expect(ids({ availableOnly: true, currentLevel: 'trusted' })).toEqual([
      'cand_happy_familiar',
      'cand_any_stranger',
      'cand_error_happy',
    ]);
    expect(ids({ availableOnly: true, currentLevel: 'close' })).toHaveLength(4);
    expect(ids({ search: 'HEART' })).toEqual(['cand_happy_familiar']);
    expect(ids({ search: 'calm_close' })).toEqual(['cand_calm_close']);
    expect(ids({ search: 'error_happy' })).toEqual(['cand_error_happy']);
    expect(ids({ event: 'success', mood: 'happy', availableOnly: true, currentLevel: 'familiar' })).toEqual([
      'cand_happy_familiar',
    ]);
  });

  it('flattenCandidateGroups：固定顺序、不限心情归组与阶段计数', () => {
    const tree = groupCandidates(pool.candidates);
    const groups = flattenCandidateGroups(tree);
    expect(groups.map((group) => `${group.event}:${group.moodKey}`)).toEqual([
      'success:calm',
      'success:happy',
      'success:any',
      'error:happy',
    ]);
    const happyGroup = groups.find((group) => group.event === 'success' && group.moodKey === 'happy');
    expect(happyGroup?.total).toBe(1);
    expect(happyGroup?.levelCounts).toEqual({ stranger: 0, familiar: 1, trusted: 0, close: 0 });
    expect(happyGroup?.levelGroups.find((item) => item.level === 'familiar')?.candidates.map((c) => c.id)).toEqual([
      'cand_happy_familiar',
    ]);
    const anyGroup = groups.find((group) => group.event === 'success' && group.moodKey === 'any');
    expect(anyGroup?.levelCounts.stranger).toBe(1);
    const calmGroup = groups.find((group) => group.event === 'success' && group.moodKey === 'calm');
    expect(calmGroup?.levelCounts.close).toBe(1);
  });

  it('issuesForCandidate / displayScopedPath 按候选 id 归属并把下标替换为 id', () => {
    const issues: ValidationIssue[] = [
      { severity: 'error', code: 'CAND_BAD', message: '候选 2 问题', path: 'candidates[2].weight' },
      { severity: 'warn', code: 'CAND_OTHER', message: '候选 1 问题', path: 'candidates[0].cooldownKey' },
      { severity: 'error', code: 'GLOBAL', message: '全局问题', path: 'tuningOverride.maxSegmentDurationMs' },
    ];
    expect(issuesForCandidate(issues, pool, 'cand_error_happy').map((issue) => issue.code)).toEqual(['CAND_BAD']);
    expect(issuesForCandidate(issues, pool, 'cand_happy_familiar').map((issue) => issue.code)).toEqual([
      'CAND_OTHER',
    ]);
    expect(displayScopedPath('candidates[2].weight', 'candidate', pool, 'cand_error_happy')).toBe(
      'candidates[cand_error_happy].weight',
    );
    expect(displayScopedPath('candidates[2]', 'candidate', pool, 'cand_error_happy')).toBe(
      'candidates[cand_error_happy]',
    );
    expect(displayScopedPath('candidates[1].weight', 'candidate', pool, 'cand_error_happy')).toBe(
      'candidates[1].weight',
    );
    expect(displayScopedPath('tuningOverride.maxSegmentDurationMs', 'candidate', pool, 'cand_error_happy')).toBe(
      'tuningOverride.maxSegmentDurationMs',
    );
    expect(displayScopedPath(undefined, 'candidate', pool, 'cand_error_happy')).toBe('');
  });
});

describe('台词模板辅助', () => {
  const project = withTemplates(createValidProject(), [
    makeTemplate('line_success', { text: '{name} 已完成：{fileName}，共 {count} 项。' }),
    makeTemplate('line_dup', { text: '  {name} 已完成：{fileName}，共 {count} 项。  ' }),
    makeTemplate('line_other_level', { minLevel: 'trusted', text: '高阶段' }),
    makeTemplate('line_other_mood', { mood: 'happy', text: '开心' }),
  ]);

  it('splitPlaceholderSegments：区分文本、已定义占位符与未知占位符（含已移除的 reason/time）', () => {
    const segments = splitPlaceholderSegments('你好 {name}，{query}，{time}，{reason}！');
    expect(segments).toEqual([
      { text: '你好 ', kind: 'text' },
      { text: '{name}', kind: 'known', name: 'name' },
      { text: '，', kind: 'text' },
      { text: '{query}', kind: 'known', name: 'query' },
      { text: '，', kind: 'text' },
      { text: '{time}', kind: 'unknown', name: 'time' },
      { text: '，', kind: 'text' },
      { text: '{reason}', kind: 'unknown', name: 'reason' },
      { text: '！', kind: 'text' },
    ]);
    expect(splitPlaceholderSegments('')).toEqual([]);
    expect(splitPlaceholderSegments('纯文本')).toEqual([{ text: '纯文本', kind: 'text' }]);
  });

  it('insertPlaceholderAt：光标处插入、替换选区、越界与非法位置处理', () => {
    expect(insertPlaceholderAt('hello world', 'name', 5, 5)).toEqual({
      text: 'hello{name} world',
      cursor: 11,
    });
    expect(insertPlaceholderAt('hello world', 'count', 0, 5)).toEqual({ text: '{count} world', cursor: 7 });
    expect(insertPlaceholderAt('abc', 'name', 99, 120)).toEqual({ text: 'abc{name}', cursor: 9 });
    expect(insertPlaceholderAt('abc', 'name', -5, -1)).toEqual({ text: '{name}abc', cursor: 6 });
    expect(insertPlaceholderAt('abc', 'name', Number.NaN, Number.NaN)).toEqual({
      text: 'abc{name}',
      cursor: 9,
    });
    expect(insertPlaceholderAt('abcdef', 'name', 4, 2)).toEqual({ text: 'abcd{name}ef', cursor: 10 });
  });

  it('findDuplicateTemplates：同分组文本去空白比较，支持排除自身', () => {
    const draft = {
      eventType: 'success' as const,
      mood: 'neutral' as const,
      minLevel: 'stranger' as const,
      text: ' {name} 已完成：{fileName}，共 {count} 项。 ',
    };
    expect(findDuplicateTemplates(project, draft).map((item) => item.id)).toEqual([
      'line_success',
      'line_dup',
    ]);
    expect(findDuplicateTemplates(project, draft, 'line_success').map((item) => item.id)).toEqual(['line_dup']);
    expect(
      findDuplicateTemplates(project, { ...draft, minLevel: 'trusted', text: '高阶段' }).map((item) => item.id),
    ).toEqual(['line_other_level']);
    expect(
      findDuplicateTemplates(project, { ...draft, mood: 'happy', text: '开心' }).map((item) => item.id),
    ).toEqual(['line_other_mood']);
    expect(findDuplicateTemplates(project, { ...draft, text: '   ' })).toEqual([]);
    expect(findDuplicateTemplates(project, { ...draft, text: '不存在的文本' })).toEqual([]);
  });

  it('lineTemplateReferenceCandidates 返回绑定该模板的候选', () => {
    expect(lineTemplateReferenceCandidates(project, 'line_success').map((item) => item.id)).toEqual([
      'cand_success',
    ]);
    const rebound = updateCandidate(project, 'cand_success', { lineTemplateId: 'line_dup' });
    expect(lineTemplateReferenceCandidates(rebound, 'line_dup').map((item) => item.id)).toEqual(['cand_success']);
    expect(lineTemplateReferenceCandidates(rebound, 'line_success')).toEqual([]);
  });

  it('truncateText 压缩空白并截断超长文本', () => {
    expect(truncateText('  a   b\n c  ', 10)).toBe('a b c');
    expect(truncateText('abcdefghij', 5)).toBe('abcd…');
    expect(truncateText('abc', 0)).toBe('…');
  });

  it('issuesForTemplate / displayScopedPath 与 flattenTemplateGroups', () => {
    const issues: ValidationIssue[] = [
      { severity: 'warn', code: 'LINE_EMPTY', message: '空文本', path: 'lineTemplates[1].text' },
      { severity: 'error', code: 'PLACEHOLDER_UNKNOWN', message: '未知占位', path: 'lineTemplates[0].text' },
    ];
    expect(issuesForTemplate(issues, project, 'line_dup').map((issue) => issue.code)).toEqual(['LINE_EMPTY']);
    expect(issuesForTemplate(issues, project, 'line_success').map((issue) => issue.code)).toEqual([
      'PLACEHOLDER_UNKNOWN',
    ]);
    expect(displayScopedPath('lineTemplates[1].text', 'template', project, 'line_dup')).toBe(
      'lineTemplates[line_dup].text',
    );

    const groups = flattenTemplateGroups(groupTemplates(project.lineTemplates));
    const successNeutral = groups.find((group) => group.eventType === 'success' && group.mood === 'neutral');
    expect(successNeutral?.total).toBe(3);
    expect(successNeutral?.levelCounts).toEqual({ stranger: 2, familiar: 0, trusted: 1, close: 0 });
    expect(successNeutral?.levelGroups.find((item) => item.level === 'trusted')?.templates.map((t) => t.id)).toEqual([
      'line_other_level',
    ]);
  });
});

describe('素材映射与解析辅助', () => {
  it('resolveCandidateAssets：直接映射、回退链与未解析', () => {
    const base = createValidProject();
    const direct = base.candidates[0];
    if (!direct) throw new Error('缺少候选');
    const directRows = resolveCandidateAssets(base, direct, 'calm');
    expect(directRows.map((row) => row.kind)).toEqual(['action', 'emotion', 'effect']);
    expect(directRows[0]).toMatchObject({
      kind: 'action',
      name: 'idle',
      directMapped: true,
      resolvedKey: 'idle',
      usedFallback: false,
    });
    expect(directRows[1]).toMatchObject({
      kind: 'emotion',
      name: 'neutral',
      directMapped: true,
      resolvedKey: 'neutral',
      usedFallback: false,
    });
    expect(directRows[2]).toMatchObject({
      kind: 'effect',
      name: 'sparkle',
      directMapped: true,
      resolvedKey: 'sparkle',
      usedFallback: false,
    });

    const fallbackCandidate = makeCandidate('cand_fallback', {
      action: 'wave',
      emotion: 'shy',
      effects: ['missing_fx'],
    });
    const fallbackRows = resolveCandidateAssets(base, fallbackCandidate, 'happy');
    expect(fallbackRows[0]).toMatchObject({ name: 'wave', directMapped: false, usedFallback: true });
    expect(fallbackRows[0]?.resolvedKey).toBe('idle');
    expect(fallbackRows[1]).toMatchObject({ name: 'shy', directMapped: false, usedFallback: true });
    expect(fallbackRows[1]?.resolvedKey).toBeUndefined();
    expect(fallbackRows[2]).toMatchObject({ name: 'missing_fx', directMapped: false, usedFallback: true });
    expect(fallbackRows[2]?.resolvedKey).toBeUndefined();
  });

  it('analyzeMappingRow：按动画标签、帧名与候选引用判断匹配', () => {
    const project = createValidProject();
    const action = analyzeMappingRow(project, 'actions', 'idle', 'idle');
    expect(action.matched).toBe(true);
    expect(action.matchedAnimations).toContain('idle');
    expect(action.matchedCandidates).toContain('cand_success');

    const emotion = analyzeMappingRow(project, 'emotions', 'neutral', 'neutral');
    expect(emotion.matched).toBe(true);
    expect(emotion.matchedAnimations).toContain('idle');

    const effect = analyzeMappingRow(project, 'effects', 'sparkle', 'sparkle');
    expect(effect.matched).toBe(true);
    expect(effect.matchedCandidates).toContain('cand_success');

    const frameEffect = analyzeMappingRow(project, 'effects', 'idle_1', 'idle_1');
    expect(frameEffect.matched).toBe(true);
    expect(frameEffect.matchedFrames).toEqual(['idle_1']);

    const unknown = analyzeMappingRow(project, 'actions', 'dance', 'dance');
    expect(unknown).toEqual({
      matched: false,
      matchedAnimations: [],
      matchedCandidates: [],
      matchedFrames: [],
    });
  });

  it('fallbackChainIssues：空链、空行与缺失必需模式', () => {
    expect(fallbackChainIssues(DEFAULT_ASSET_FALLBACK_CHAIN)).toEqual([]);
    expect(fallbackChainIssues([])).toEqual(['素材回退链至少保留一项']);
    const blank = fallbackChainIssues(['{kind}:{mood}:{name}', '   ', '{kind}:idle']);
    expect(blank.some((item) => item.includes('第 2 项不能为空'))).toBe(true);
    expect(blank.some((item) => item.includes('{kind}:neutral:{name}'))).toBe(true);
    const missingAll = fallbackChainIssues(['custom:foo']);
    expect(missingAll).toHaveLength(3);
    expect(missingAll.some((item) => item.includes('当前心情模式'))).toBe(true);
    expect(missingAll.some((item) => item.includes('基础 idle 回退模式'))).toBe(true);
    expect(fallbackChainIssues(['custom', ...ALL_FALLBACK_PATTERNS])).toEqual([]);
  });

  it('moveChainItem 上下移动并在越界时返回副本', () => {
    expect(moveChainItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveChainItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    const original = ['a', 'b'];
    const boundary = moveChainItem(original, 0, -1);
    expect(boundary).toEqual(['a', 'b']);
    expect(boundary).not.toBe(original);
    expect(moveChainItem(original, 1, 1)).toEqual(['a', 'b']);
    expect(moveChainItem(original, 9, 1)).toEqual(['a', 'b']);
  });

  it('expandFallbackPattern 展开 kind / mood / name', () => {
    expect(expandFallbackPattern('{kind}:{mood}:{name}', 'action', 'happy', 'wave')).toBe('action:happy:wave');
    expect(expandFallbackPattern('{kind}:idle', 'effect', 'sad', 'sparkle')).toBe('effect:idle');
    expect(expandFallbackPattern('idle', 'action', 'happy', 'wave')).toBe('idle');
  });

  it('explainSampleResolution：直接键、链模式首选、neutral 回退、基础 idle、未解析', () => {
    const base = createValidProject();

    const direct = explainSampleResolution(base, 'action', 'idle', 'calm');
    expect(direct).toMatchObject({
      resolvedKey: 'idle',
      resourceValue: 'idle',
      matchedLabel: '直接键映射',
      usedFallback: true,
    });
    expect(direct.matchedPattern).toBeUndefined();

    let project = base;
    project = { ...project, assetMapping: { ...project.assetMapping, actions: { ...project.assetMapping.actions, 'action:happy:wave': 'wave_happy', 'action:neutral:wave': 'wave_neutral' } } };
    const primary = explainSampleResolution(project, 'action', 'wave', 'happy');
    expect(primary).toMatchObject({
      resolvedKey: 'action:happy:wave',
      resourceValue: 'wave_happy',
      matchedPattern: '{kind}:{mood}:{name}',
      usedFallback: false,
    });
    expect(primary.matchedLabel).toContain('回退链模式');

    const neutral = explainSampleResolution(project, 'action', 'wave', 'sad');
    expect(neutral).toMatchObject({
      resolvedKey: 'action:neutral:wave',
      resourceValue: 'wave_neutral',
      matchedPattern: '{kind}:neutral:{name}',
      usedFallback: true,
    });

    const idleProject: EditorProject = {
      ...base,
      assetMapping: { ...base.assetMapping, actions: { idle: 'idle', 'action:idle': 'idle_anim' } },
    };
    const idle = explainSampleResolution(idleProject, 'action', 'wave', 'happy');
    expect(idle).toMatchObject({
      resolvedKey: 'action:idle',
      resourceValue: 'idle_anim',
      matchedPattern: '{kind}:idle',
      usedFallback: true,
    });

    const unresolved = explainSampleResolution(base, 'effect', 'nope', 'happy');
    expect(unresolved).toEqual({ matchedLabel: '未解析（回退 idle）', usedFallback: true });
  });

  it('effectReferenceList：合并候选引用、映射键与常见特效名，引用优先', () => {
    const base = createValidProject();
    const project = withCandidates(base, [
      makeCandidate('cand_a', { effects: ['sparkle', 'zzz_unmapped'] }),
      makeCandidate('cand_b', { effects: ['sparkle'] }),
    ]);
    const refs = effectReferenceList(project);
    const sparkle = refs.find((item) => item.name === 'sparkle');
    expect(sparkle).toMatchObject({ mapped: true, known: true, candidateIds: ['cand_a', 'cand_b'] });
    const unmapped = refs.find((item) => item.name === 'zzz_unmapped');
    expect(unmapped).toMatchObject({ mapped: false, known: false, candidateIds: ['cand_a'] });
    expect(refs[0]?.candidateIds.length ?? 0).toBeGreaterThan(0);
    for (const known of KNOWN_EFFECT_NAMES) {
      expect(refs.some((item) => item.name === known)).toBe(true);
    }
  });

  it('mappingSampleNameOptions：枚举、映射键与候选引用去重保序', () => {
    const base = createValidProject();
    const project = withCandidates(base, [makeCandidate('cand_wave', { action: 'wave', effects: ['zzz_fx'] })]);
    const actions = mappingSampleNameOptions(project, 'action');
    expect(actions).toContain('idle');
    expect(actions).toContain('wave');
    expect(new Set(actions).size).toBe(actions.length);
    const effects = mappingSampleNameOptions(project, 'effect');
    expect(effects).toContain('sparkle');
    expect(effects).toContain('zzz_fx');
    const first = mappingSampleNameOptions(base, 'effect')[0];
    expect(first).toBe(KNOWN_EFFECT_NAMES[0]);
  });
});

import { describe, expect, it } from 'vitest';
import type { PerformanceBeat } from '@deskbuddy/types';
import {
  DEFAULT_ASSET_FALLBACK_CHAIN,
  EXPORT_PATHS,
  addAnimation,
  addLineTemplate,
  simulatePerformance,
  updateAnimation,
  updateTuningOverride,
} from '../src/lib';
import type { AnimationAsset, EditorProject, ExportFile, SimulationResult, ValidationIssue } from '../src/lib';
import {
  CLIP_DURATION_OPTIONS,
  CLIP_FPS,
  CLIP_HEIGHT,
  CLIP_SAMPLE_VARS,
  CLIP_WIDTH,
  EXPORT_LEVELS,
  EXPORT_TARGET_HINTS,
  basenameOfPath,
  bubbleActiveAt,
  clipFrameCount,
  clipFrameTimes,
  clipProgress,
  effectActiveAt,
  evaluateExportGate,
  exportFileBlob,
  exportFileMime,
  exportFileSizeBytes,
  exportTargetHintFor,
  exportTargetLabel,
  formatByteSize,
  frameIndexAtTime,
  levelLabel,
  mappingCountSummary,
  moodLabel,
  pickPreviewAnimation,
  prepareClipScene,
  previewLineForCandidate,
  summarizeExportManifest,
} from '../src/modules/export/exportHelpers';
import {
  createValidProject,
  makeCandidate,
  makeTemplate,
  withCandidates,
  withTemplates,
} from './helpers';

const BEAT: PerformanceBeat = { lineDelayMs: 200, actionStartMs: 160, effectStartMs: 160, holdMs: 1500 };
const DEFAULT_SUCCESS_BEAT: PerformanceBeat = { lineDelayMs: 0, actionStartMs: 160, effectStartMs: 0, holdMs: 1500 };

function issue(severity: 'error' | 'warn', code: string): ValidationIssue {
  return { severity, code, message: code };
}

function file(path: string, kind: ExportFile['kind'], content: ExportFile['content']): ExportFile {
  return { path, kind, content, description: path };
}

function withBeat(project: EditorProject, event: 'success', beat: Partial<PerformanceBeat>): EditorProject {
  const base = project.tuningOverride.defaultBeats?.[event] ?? DEFAULT_SUCCESS_BEAT;
  return updateTuningOverride(project, {
    defaultBeats: { [event]: { ...base, ...beat } },
  });
}

describe('导出物清单与字节统计', () => {
  it('EXPORT_TARGET_HINTS 与 EXPORT_PATHS 一一对应', () => {
    expect(EXPORT_TARGET_HINTS).toHaveLength(7);
    expect(EXPORT_TARGET_HINTS.map((hint) => hint.key)).toEqual([
      'pool',
      'lines',
      'tuning',
      'assetMapping',
      'performanceContent',
      'atlasJson',
      'atlasImage',
    ]);
    for (const hint of EXPORT_TARGET_HINTS) {
      expect(hint.path).toBe(EXPORT_PATHS[hint.key]);
      expect(hint.label.length).toBeGreaterThan(0);
      expect(hint.description.length).toBeGreaterThan(0);
      expect(exportTargetHintFor(hint.path)).toEqual(hint);
      expect(exportTargetLabel(hint.path)).toBe(`${hint.label}（${hint.path}）`);
    }
    expect(exportTargetHintFor('unknown/path.json')).toBeUndefined();
    expect(exportTargetLabel('unknown/path.json')).toBe('unknown/path.json');
  });

  it('basenameOfPath 兼容 / 与 \\ 并忽略尾部斜杠', () => {
    expect(basenameOfPath(EXPORT_PATHS.pool)).toBe('performance-pool.json');
    expect(basenameOfPath('C:\\work\\desk\\atlas.png')).toBe('atlas.png');
    expect(basenameOfPath('a/b/c/')).toBe('c');
    expect(basenameOfPath('plain.json')).toBe('plain.json');
    expect(basenameOfPath('')).toBe('');
  });

  it('exportFileSizeBytes 按 UTF-8 统计文本、按 byteLength 统计二进制', () => {
    expect(exportFileSizeBytes(file('a.json', 'json', 'abc'))).toBe(3);
    expect(exportFileSizeBytes(file('a.json', 'json', '你好'))).toBe(6);
    expect(exportFileSizeBytes(file('a.json', 'json', ''))).toBe(0);
    expect(exportFileSizeBytes(file('a.png', 'png', new Uint8Array([1, 2, 3, 4])))).toBe(4);
    expect(exportFileSizeBytes(file('a.png', 'png', new Uint8Array(0)))).toBe(0);
  });

  it('formatByteSize 输出 B / KB / MB，非法值归零', () => {
    expect(formatByteSize(0)).toBe('0 B');
    expect(formatByteSize(-10)).toBe('0 B');
    expect(formatByteSize(Number.NaN)).toBe('0 B');
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(1024)).toBe('1.0 KB');
    expect(formatByteSize(1536)).toBe('1.5 KB');
    expect(formatByteSize(1024 * 1024)).toBe('1.00 MB');
    expect(formatByteSize(1024 * 1024 * 1.5)).toBe('1.50 MB');
  });

  it('summarizeExportManifest 汇总文件数与总字节', () => {
    const files = [
      file('a.json', 'json', '{"a":1}'),
      file('b.png', 'png', new Uint8Array([1, 2, 3])),
    ];
    expect(summarizeExportManifest(files)).toEqual({
      fileCount: 2,
      totalBytes: 10,
      totalLabel: '10 B',
    });
    expect(summarizeExportManifest([])).toEqual({ fileCount: 0, totalBytes: 0, totalLabel: '0 B' });
    const big = [file('big.json', 'json', 'x'.repeat(2048))];
    expect(summarizeExportManifest(big)).toEqual({
      fileCount: 1,
      totalBytes: 2048,
      totalLabel: '2.0 KB',
    });
  });

  it('evaluateExportGate：错误阻断、告警需勾选、确认后放行', () => {
    const errorsAndWarning = [issue('error', 'E1'), issue('error', 'E2'), issue('warn', 'W1')];
    const blockedByError = evaluateExportGate(errorsAndWarning, true);
    expect(blockedByError.errors.map((item) => item.code)).toEqual(['E1', 'E2']);
    expect(blockedByError.warnings.map((item) => item.code)).toEqual(['W1']);
    expect(blockedByError.needsAck).toBe(true);
    expect(blockedByError.allowed).toBe(false);
    expect(blockedByError.blockReason).toBe('存在 2 个错误，已阻断导出');

    const warnings = [issue('warn', 'W1'), issue('warn', 'W2')];
    const unacked = evaluateExportGate(warnings, false);
    expect(unacked.errors).toEqual([]);
    expect(unacked.warnings).toHaveLength(2);
    expect(unacked.needsAck).toBe(true);
    expect(unacked.allowed).toBe(false);
    expect(unacked.blockReason).toBe('存在 2 条告警，请先勾选「我已确认告警并继续导出」');

    const acked = evaluateExportGate(warnings, true);
    expect(acked.allowed).toBe(true);
    expect(acked.needsAck).toBe(true);
    expect(acked.blockReason).toBeUndefined();

    const clean = evaluateExportGate([], false);
    expect(clean.allowed).toBe(true);
    expect(clean.needsAck).toBe(false);
    expect(clean.blockReason).toBeUndefined();
    expect(evaluateExportGate([], true).allowed).toBe(true);
  });

  it('exportFileMime 按 kind 返回 MIME', () => {
    expect(exportFileMime(file('a.json', 'json', '{}'))).toBe('application/json');
    expect(exportFileMime(file('a.png', 'png', new Uint8Array()))).toBe('image/png');
    expect(exportFileMime(file('a.txt', 'text', 'hi'))).toBe('text/plain');
  });

  it('exportFileBlob：文本带 utf-8 charset，二进制保持原始字节且不复用原引用', async () => {
    const jsonBlob = exportFileBlob(file('a.json', 'json', '{"name":"Sylvie"}'));
    expect(jsonBlob.type).toBe('application/json;charset=utf-8');
    expect(jsonBlob.size).toBe(exportFileSizeBytes(file('a.json', 'json', '{"name":"Sylvie"}')));
    expect(await jsonBlob.text()).toBe('{"name":"Sylvie"}');

    const textBlob = exportFileBlob(file('a.txt', 'text', '你好'));
    expect(textBlob.type).toBe('text/plain;charset=utf-8');
    expect(textBlob.size).toBe(6);
    expect(await textBlob.text()).toBe('你好');

    const source = new Uint8Array([137, 80, 78, 71]);
    const pngBlob = exportFileBlob(file('a.png', 'png', source));
    expect(pngBlob.type).toBe('image/png');
    expect(pngBlob.size).toBe(4);
    source[0] = 0;
    expect(Array.from(new Uint8Array(await pngBlob.arrayBuffer()))).toEqual([137, 80, 78, 71]);
  });
});

describe('预览成片：台词与动画选择', () => {
  it('previewLineForCandidate 优先候选绑定模板并渲染示例变量', () => {
    const project = createValidProject();
    const candidate = project.candidates[0];
    if (!candidate) throw new Error('缺少候选');
    const result = previewLineForCandidate(project, candidate, 'calm');
    expect(result.lineMissing).toBe(false);
    expect(result.templateId).toBe('line_success');
    expect(result.lineText).toBe('Sylvie 已完成：示例文档.pdf，共 3 项。');
    expect(CLIP_SAMPLE_VARS.name).toBe('Sylvie');
  });

  it('previewLineForCandidate 绑定缺失时按同心情高阶段优先回退 neutral', () => {
    let project = createValidProject();
    project = addLineTemplate(project, makeTemplate('line_happy_low', {
      eventType: 'success',
      mood: 'happy',
      minLevel: 'stranger',
      text: '开心低阶段 {name}',
    }));
    project = addLineTemplate(project, makeTemplate('line_happy_high', {
      eventType: 'success',
      mood: 'happy',
      minLevel: 'familiar',
      text: '开心高阶段 {name}',
    }));
    const candidate = makeCandidate('cand_unbound', { event: 'success', lineTemplateId: 'not_exists' });
    const happyAtClose = previewLineForCandidate(project, candidate, 'happy', 'close');
    expect(happyAtClose).toMatchObject({
      lineText: '开心高阶段 Sylvie',
      lineMissing: false,
      templateId: 'line_happy_high',
    });
    const happyAtStranger = previewLineForCandidate(project, candidate, 'happy', 'stranger');
    expect(happyAtStranger.templateId).toBe('line_happy_low');
    const sadAtClose = previewLineForCandidate(project, candidate, 'sad', 'close');
    expect(sadAtClose).toMatchObject({
      lineText: 'Sylvie 已完成：示例文档.pdf，共 3 项。',
      lineMissing: false,
      templateId: 'line_success',
    });
  });

  it('previewLineForCandidate 没有任何可用模板时标记缺失', () => {
    const project = withTemplates(createValidProject(), []);
    const candidate = makeCandidate('cand_unbound', { event: 'success', lineTemplateId: '' });
    const result = previewLineForCandidate(project, candidate, 'neutral');
    expect(result.lineMissing).toBe(true);
    expect(result.templateId).toBeUndefined();
    expect(result.lineText).toBe('（未绑定台词模板，显示通用气泡）');
  });

  it('pickPreviewAnimation 按动作标签优先，其次名称/情绪，带帧优先', () => {
    const base = createValidProject();
    const idle = base.animations[0];
    if (!idle) throw new Error('缺少动画');
    const wave: AnimationAsset = {
      id: 'anim_wave',
      name: 'wave',
      frameIds: [],
      fps: 8,
      loop: true,
      tags: { event: 'success', mood: 'happy', minLevel: 'stranger', action: 'wave', emotion: 'happy' },
    };
    const celebrate: AnimationAsset = {
      id: 'anim_celebrate',
      name: 'celebrate',
      frameIds: ['frame_idle_1'],
      fps: 8,
      loop: true,
      tags: { event: 'success', mood: 'neutral', minLevel: 'stranger', action: 'celebrate' },
    };
    const project: EditorProject = { ...base, animations: [idle, wave, celebrate] };
    expect(pickPreviewAnimation(project, makeCandidate('c1', { action: 'wave', emotion: 'happy' }))?.id).toBe(
      'anim_wave',
    );
    expect(pickPreviewAnimation(project, makeCandidate('c2', { action: 'celebrate', emotion: 'happy' }))?.id).toBe(
      'anim_celebrate',
    );
    expect(pickPreviewAnimation(project, makeCandidate('c3', { action: 'idle', emotion: 'neutral' }))?.id).toBe(
      idle.id,
    );
    expect(pickPreviewAnimation(project, makeCandidate('c4', { action: 'search', emotion: 'sad' }))?.id).toBe(
      idle.id,
    );
    expect(pickPreviewAnimation({ ...project, animations: [] }, makeCandidate('c5'))).toBeUndefined();
  });
});

describe('prepareClipScene 场景准备', () => {
  it('默认取候选时长、节拍、动画帧与事件优先级', () => {
    const project = createValidProject();
    const candidate = project.candidates[0];
    if (!candidate) throw new Error('缺少候选');
    const scene = prepareClipScene(project, candidate);
    expect(scene.event).toBe('success');
    expect(scene.mood).toBe('neutral');
    expect(scene.durationMs).toBe(2400);
    expect(scene.durationTruncated).toBe(false);
    expect(scene.maxSegmentMs).toBe(6000);
    expect(scene.bubbleDurationMs).toBe(4000);
    expect(scene.beat).toEqual(DEFAULT_SUCCESS_BEAT);
    expect(scene.effects).toEqual(['sparkle']);
    expect(scene.lineFromSimulation).toBe(false);
    expect(scene.lineMissing).toBe(false);
    expect(scene.lineText).toBe('Sylvie 已完成：示例文档.pdf，共 3 项。');
    expect(scene.animation?.name).toBe('idle');
    expect(scene.frames).toHaveLength(2);
    expect(scene.frames.every((item) => item.dataUrl !== null)).toBe(true);
    expect(scene.frames[0]?.frame.name).toBe('idle_1');
    expect(scene.priority).toBeGreaterThan(0);
    expect(scene.interruptible).toBe(true);
    expect(scene.fallbackUsed).toBe(false);
    expect(scene.actionLabel.length).toBeGreaterThan(0);
    expect(scene.emotionLabel.length).toBeGreaterThan(0);
  });

  it('候选时长超过单段上限时截断并标记 durationTruncated', () => {
    const project = createValidProject();
    const candidate = makeCandidate('cand_long', { durationMs: 9000 });
    const scene = prepareClipScene(project, candidate);
    expect(scene.durationMs).toBe(6000);
    expect(scene.durationTruncated).toBe(true);
    expect(scene.beat.holdMs).toBe(1500);

    const tuned = updateTuningOverride(project, { maxSegmentDurationMs: 3000 });
    const shorter = prepareClipScene(tuned, candidate);
    expect(shorter.durationMs).toBe(3000);
    expect(shorter.durationTruncated).toBe(true);
    expect(shorter.maxSegmentMs).toBe(3000);
    expect(shorter.beat.actionStartMs).toBe(160);

    const shortCandidate = makeCandidate('cand_short', { durationMs: 1000 });
    const shortScene = prepareClipScene(project, shortCandidate);
    expect(shortScene.durationMs).toBe(1000);
    expect(shortScene.durationTruncated).toBe(false);
    expect(shortScene.beat.holdMs).toBe(1000);
  });

  it('error / waiting 保持候选自身可打断性；候选 interruptible=false 保持不可打断', () => {
    const base = createValidProject();
    for (const event of ['error', 'waiting'] as const) {
      const candidate = makeCandidate(`cand_${event}`, { event, interruptible: true });
      const scene = prepareClipScene(base, candidate);
      expect(scene.interruptible).toBe(true);
      expect(scene.priority).toBeGreaterThan(0);
    }
    const errorScene = prepareClipScene(base, makeCandidate('cand_error', { event: 'error' }));
    const successScene = prepareClipScene(base, makeCandidate('cand_success', { event: 'success' }));
    expect(errorScene.priority).toBeGreaterThan(successScene.priority);
    const waitingScene = prepareClipScene(base, makeCandidate('cand_waiting', { event: 'waiting' }));
    expect(waitingScene.priority).toBeGreaterThan(successScene.priority);
    const locked = prepareClipScene(base, makeCandidate('cand_locked', { event: 'success', interruptible: false }));
    expect(locked.interruptible).toBe(false);
  });

  it('模拟抽中同一候选时采用模拟台词、心情与回退标记', () => {
    const project = createValidProject();
    const candidate = project.candidates[0];
    if (!candidate) throw new Error('缺少候选');
    const simulation: SimulationResult = simulatePerformance(project, {
      event: 'success',
      mood: 'calm',
      level: 'close',
      seed: 7,
    });
    expect(simulation.picked?.id).toBe(candidate.id);
    const scene = prepareClipScene(project, candidate, simulation);
    expect(scene.lineFromSimulation).toBe(true);
    expect(scene.mood).toBe('calm');
    expect(scene.lineText.length).toBeGreaterThan(0);
    expect(scene.fallbackUsed).toBe(Boolean(simulation.fallbackUsed));

    const other = makeCandidate('cand_other', { event: 'success', emotion: 'happy', moods: ['happy'] });
    const otherScene = prepareClipScene(project, other, simulation);
    expect(otherScene.lineFromSimulation).toBe(false);
    expect(otherScene.mood).toBe('happy');
    expect(otherScene.fallbackUsed).toBe(false);
    const noSimulation = prepareClipScene(project, candidate, null);
    expect(noSimulation.lineFromSimulation).toBe(false);
    expect(noSimulation.mood).toBe('neutral');
  });

  it('无可用动画时帧为空，缺失原画时 dataUrl 为 null', () => {
    const project = createValidProject();
    const noAnim: EditorProject = { ...project, animations: [] };
    const scene = prepareClipScene(noAnim, makeCandidate('c1'));
    expect(scene.animation).toBeUndefined();
    expect(scene.frames).toEqual([]);
    const brokenSources: EditorProject = { ...project, sources: [] };
    const broken = prepareClipScene(brokenSources, makeCandidate('c2'));
    expect(broken.frames).toHaveLength(2);
    expect(broken.frames.every((item) => item.dataUrl === null)).toBe(true);
  });

  it('候选 moods 首项作为默认心情，缺失时回退 neutral', () => {
    const project = createValidProject();
    expect(prepareClipScene(project, makeCandidate('c1', { moods: ['happy', 'calm'] })).mood).toBe('happy');
    expect(prepareClipScene(project, makeCandidate('c2', { moods: [] })).mood).toBe('neutral');
  });
});

describe('预览成片：帧时序与窗口判定', () => {
  it('裁剪/帧率/画布常量与 lib 口径一致', () => {
    expect(CLIP_WIDTH).toBe(480);
    expect(CLIP_HEIGHT).toBe(360);
    expect(CLIP_FPS).toBe(10);
    expect(CLIP_DURATION_OPTIONS).toEqual([2000, 3000, 5000]);
    expect(EXPORT_LEVELS).toEqual(['stranger', 'familiar', 'trusted', 'close']);
    expect(levelLabel('familiar')).toBe('熟悉');
    expect(moodLabel('happy')).toBe('开心');
  });

  it('clipFrameCount / clipFrameTimes 按 10fps 捕获且忽略非法输入', () => {
    expect(clipFrameCount(2400)).toBe(24);
    expect(clipFrameCount(2000)).toBe(20);
    expect(clipFrameCount(3000)).toBe(30);
    expect(clipFrameCount(3001)).toBe(31);
    expect(clipFrameCount(250)).toBe(3);
    expect(clipFrameCount(0)).toBe(1);
    expect(clipFrameCount(-100)).toBe(1);
    expect(clipFrameCount(Number.NaN)).toBe(1);
    expect(clipFrameCount(1000, 0)).toBe(1);
    expect(clipFrameCount(1000, Number.NaN)).toBe(1);
    expect(clipFrameCount(1000, 4)).toBe(4);

    expect(clipFrameTimes(2400)).toEqual(Array.from({ length: 24 }, (_, index) => index * 100));
    expect(clipFrameTimes(2000)).toHaveLength(20);
    expect(clipFrameTimes(2000).at(-1)).toBe(1900);
    expect(clipFrameTimes(1000, 4)).toEqual([0, 250, 500, 750]);
    expect(clipFrameTimes(250)).toEqual([0, 100, 200]);
    expect(clipFrameTimes(0)).toEqual([0]);
    expect(clipFrameTimes(-50)).toEqual([0]);
    expect(clipFrameTimes(Number.NaN)).toEqual([0]);
  });

  it('frameIndexAtTime 支持 frameDurations 覆盖与非法输入', () => {
    const animation: AnimationAsset = {
      id: 'anim',
      name: 'anim',
      frameIds: ['f1', 'f2'],
      fps: 10,
      frameDurations: [100, 200],
      loop: false,
      tags: { event: 'success', mood: 'neutral', minLevel: 'stranger' },
    };
    expect(frameIndexAtTime(animation, 2, -10)).toBe(0);
    expect(frameIndexAtTime(animation, 2, 0)).toBe(0);
    expect(frameIndexAtTime(animation, 2, 99)).toBe(0);
    expect(frameIndexAtTime(animation, 2, 100)).toBe(1);
    expect(frameIndexAtTime(animation, 2, 299)).toBe(1);
    expect(frameIndexAtTime(animation, 2, 300)).toBe(1);
    expect(frameIndexAtTime(animation, 2, 9999)).toBe(1);
    expect(frameIndexAtTime(animation, 2, Number.NaN)).toBe(0);
    expect(frameIndexAtTime(animation, 0, 50)).toBe(0);
    expect(frameIndexAtTime(undefined, 2, 50)).toBe(0);
    expect(frameIndexAtTime({ ...animation, frameDurations: undefined }, 2, 100)).toBe(1);
    expect(frameIndexAtTime({ ...animation, frameDurations: undefined }, 2, 150)).toBe(1);
    expect(frameIndexAtTime({ ...animation, frameDurations: undefined }, 2, 200)).toBe(1);
  });

  it('frameIndexAtTime 循环与循环次数边界', () => {
    const looping: AnimationAsset = {
      id: 'anim_loop',
      name: 'anim_loop',
      frameIds: ['f1', 'f2'],
      fps: 10,
      frameDurations: [100, 200],
      loop: true,
      tags: { event: 'success', mood: 'neutral', minLevel: 'stranger' },
    };
    expect(frameIndexAtTime(looping, 2, 300)).toBe(0);
    expect(frameIndexAtTime(looping, 2, 350)).toBe(0);
    expect(frameIndexAtTime(looping, 2, 500)).toBe(1);
    expect(frameIndexAtTime(looping, 2, 600)).toBe(0);

    const limited: AnimationAsset = { ...looping, loopCount: 2 };
    expect(frameIndexAtTime(limited, 2, 300)).toBe(0);
    expect(frameIndexAtTime(limited, 2, 599)).toBe(1);
    expect(frameIndexAtTime(limited, 2, 600)).toBe(1);
    expect(frameIndexAtTime(limited, 2, 900)).toBe(1);

    const onePlay: AnimationAsset = { ...looping, loopCount: 1 };
    expect(frameIndexAtTime(onePlay, 2, 299)).toBe(1);
    expect(frameIndexAtTime(onePlay, 2, 300)).toBe(1);
  });

  it('bubbleActiveAt 起止均含端点并限制在演出时长内', () => {
    expect(bubbleActiveAt(BEAT, 2400, 1000, 199)).toBe(false);
    expect(bubbleActiveAt(BEAT, 2400, 1000, 200)).toBe(true);
    expect(bubbleActiveAt(BEAT, 2400, 1000, 1200)).toBe(true);
    expect(bubbleActiveAt(BEAT, 2400, 1000, 1201)).toBe(false);
    expect(bubbleActiveAt(BEAT, 2400, 5000, 2400)).toBe(true);
    expect(bubbleActiveAt(BEAT, 2400, 5000, 2401)).toBe(false);
    expect(bubbleActiveAt(BEAT, 2400, 0, 300)).toBe(false);
    expect(bubbleActiveAt(BEAT, 2400, -1, 300)).toBe(false);
    expect(bubbleActiveAt(BEAT, 0, 1000, 0)).toBe(false);
    expect(bubbleActiveAt(BEAT, 2400, 1000, Number.NaN)).toBe(false);
    const late: PerformanceBeat = { ...BEAT, lineDelayMs: 2500 };
    expect(bubbleActiveAt(late, 2400, 1000, 2400)).toBe(false);
    expect(bubbleActiveAt({ ...BEAT, lineDelayMs: -100 }, 2400, 1000, 0)).toBe(true);
    expect(bubbleActiveAt({ ...BEAT, lineDelayMs: Number.NaN }, 2400, 1000, 0)).toBe(true);
  });

  it('effectActiveAt 从特效起始到演出结束，无特效时始终隐藏', () => {
    expect(effectActiveAt(BEAT, 2400, 1, 159)).toBe(false);
    expect(effectActiveAt(BEAT, 2400, 1, 160)).toBe(true);
    expect(effectActiveAt(BEAT, 2400, 1, 2400)).toBe(true);
    expect(effectActiveAt(BEAT, 2400, 1, 2401)).toBe(false);
    expect(effectActiveAt(BEAT, 2400, 0, 500)).toBe(false);
    expect(effectActiveAt(BEAT, 0, 1, 0)).toBe(false);
    expect(effectActiveAt(BEAT, 2400, 1, Number.NaN)).toBe(false);
    expect(effectActiveAt({ ...BEAT, effectStartMs: -20 }, 2400, 2, 0)).toBe(true);
  });

  it('clipProgress 限制在 0~1 并处理非法值', () => {
    expect(clipProgress(0, 3000)).toBe(0);
    expect(clipProgress(-100, 3000)).toBe(0);
    expect(clipProgress(1500, 3000)).toBe(0.5);
    expect(clipProgress(3000, 3000)).toBe(1);
    expect(clipProgress(5000, 3000)).toBe(1);
    expect(clipProgress(100, 0)).toBe(0);
    expect(clipProgress(Number.NaN, 3000)).toBe(0);
    expect(clipProgress(100, Number.NaN)).toBe(0);
  });
});

describe('映射概览与节拍调优辅助', () => {
  it('mappingCountSummary 统计各映射表键数与回退链长度', () => {
    const project = createValidProject();
    expect(mappingCountSummary(project.assetMapping)).toEqual({
      actions: 1,
      emotions: 1,
      effects: 1,
      fallbackChain: DEFAULT_ASSET_FALLBACK_CHAIN.length,
    });
    const custom = {
      ...project.assetMapping,
      actions: { a: '1', b: '2' },
      fallbackChain: ['{kind}:idle'],
    };
    expect(mappingCountSummary(custom)).toEqual({
      actions: 2,
      emotions: 1,
      effects: 1,
      fallbackChain: 1,
    });
    const empty = {
      ...project.assetMapping,
      actions: {},
      emotions: {},
      effects: {},
      fallbackChain: [],
    };
    expect(mappingCountSummary(empty)).toEqual({ actions: 0, emotions: 0, effects: 0, fallbackChain: 0 });
  });

  it('updateTuningOverride 写入 defaultBeats 后影响成片节拍', () => {
    const project = createValidProject();
    const tuned = withBeat(project, 'success', { lineDelayMs: 50, holdMs: 1200 });
    const candidate = project.candidates[0];
    if (!candidate) throw new Error('缺少候选');
    const scene = prepareClipScene(tuned, candidate);
    expect(scene.beat).toEqual({ lineDelayMs: 50, actionStartMs: 160, effectStartMs: 0, holdMs: 1200 });
    expect(scene.beat.effectStartMs).toBeLessThan(scene.beat.actionStartMs);
  });

  it('动画改动会反映到成片帧序列', () => {
    const base = createValidProject();
    let project = addAnimation(base, 'wave');
    const wave = project.animations.find((item) => item.name === 'wave');
    if (!wave) throw new Error('缺少 wave 动画');
    project = updateAnimation(project, wave.id, {
      frameIds: ['frame_idle_2'],
      tags: { event: 'success', mood: 'neutral', minLevel: 'stranger', action: 'wave' },
    });
    const scene = prepareClipScene(project, makeCandidate('cand_wave', { action: 'wave' }));
    expect(scene.animation?.id).toBe(wave.id);
    expect(scene.frames.map((item) => item.frame.id)).toEqual(['frame_idle_2']);
    expect(withCandidates(project, project.candidates).candidates).toHaveLength(1);
  });
});

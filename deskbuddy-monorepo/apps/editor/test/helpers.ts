import type {
  AffinityLevel,
  LineTemplate,
  MoodLabel,
  PerformanceCandidate,
  PerformanceEvent,
} from '@deskbuddy/types';
import {
  addAnimation,
  addCandidate,
  addFrame,
  addFrameToAnimation,
  addLineTemplate,
  addSource,
  createEmptyProject,
  setMappingEntry,
  updateAnimation,
  type EditorProject,
  type FrameAsset,
} from '../src/lib/project';
import { DEFAULT_ASSET_FALLBACK_CHAIN } from '../src/lib/constants';

export const TEST_SOURCE = {
  id: 'src_main',
  name: 'sylvie',
  width: 256,
  height: 256,
  dataUrl: 'data:image/png;base64,AAAA',
};

export function makeFrame(id: string, name: string, overrides: Partial<FrameAsset> = {}): FrameAsset {
  const { anchor, ...rest } = overrides;
  return {
    id,
    name,
    sourceId: TEST_SOURCE.id,
    x: 0,
    y: 0,
    w: 64,
    h: 64,
    ...rest,
    anchor: anchor ? { ...anchor } : { x: 0.5, y: 1 },
  };
}

/**
 * 生成一份完全合法的工程（validateProject 无 error 且无 warning）：
 * 2 帧 idle 动画、1 个 success 候选、1 条 success 台词模板、完整最小映射。
 */
export function createValidProject(): EditorProject {
  let project = createEmptyProject('测试工程', 1720000000000);
  project = addSource(project, { ...TEST_SOURCE });
  project = addFrame(project, makeFrame('frame_idle_1', 'idle_1', { x: 0, y: 0 }));
  project = addFrame(project, makeFrame('frame_idle_2', 'idle_2', { x: 64, y: 0 }));

  project = addAnimation(project, 'idle');
  const animation = project.animations[0];
  if (!animation) throw new Error('测试数据缺少 idle 动画');
  project = addFrameToAnimation(project, animation.id, 'frame_idle_1');
  project = addFrameToAnimation(project, animation.id, 'frame_idle_2');
  project = updateAnimation(project, animation.id, {
    tags: {
      event: 'idle',
      mood: 'calm',
      minLevel: 'stranger',
      action: 'idle',
      emotion: 'neutral',
    },
  });

  project = setMappingEntry(project, 'actions', 'idle', 'idle');
  project = setMappingEntry(project, 'emotions', 'neutral', 'neutral');
  project = setMappingEntry(project, 'effects', 'sparkle', 'sparkle');

  project = addLineTemplate(project, {
    id: 'line_success',
    eventType: 'success',
    mood: 'neutral',
    minLevel: 'stranger',
    text: '{name} 已完成：{fileName}，共 {count} 项。',
  });

  project = addCandidate(project, {
    id: 'cand_success',
    event: 'success',
    action: 'idle',
    emotion: 'neutral',
    effects: ['sparkle'],
    lineTemplateId: 'line_success',
    durationMs: 2400,
    weight: 2,
    minLevel: 'stranger',
    cooldownKey: 'success',
    interruptible: true,
  });

  return project;
}

export function makeCandidate(
  id: string,
  overrides: Partial<PerformanceCandidate> = {},
): PerformanceCandidate {
  return {
    id,
    event: 'success',
    action: 'idle',
    emotion: 'neutral',
    effects: [],
    lineTemplateId: 'line_success',
    durationMs: 2400,
    weight: 1,
    minLevel: 'stranger',
    cooldownKey: overrides.cooldownKey ?? overrides.event ?? 'success',
    interruptible: true,
    ...overrides,
  };
}

export function makeTemplate(
  id: string,
  overrides: Partial<LineTemplate> = {},
): LineTemplate {
  return {
    id,
    eventType: 'success',
    mood: 'neutral',
    minLevel: 'stranger',
    text: '{name} 好了',
    ...overrides,
  };
}

export function withCandidates(project: EditorProject, candidates: PerformanceCandidate[]): EditorProject {
  return { ...project, candidates };
}

export function withTemplates(project: EditorProject, lineTemplates: LineTemplate[]): EditorProject {
  return { ...project, lineTemplates };
}

export function withCandidateEvent(
  candidate: PerformanceCandidate,
  event: string,
): PerformanceCandidate {
  return { ...candidate, event: event as unknown as PerformanceEvent };
}

export function withCandidateMood(
  candidate: PerformanceCandidate,
  mood: string,
): PerformanceCandidate {
  return { ...candidate, moods: [mood as unknown as MoodLabel] };
}

export function withMinLevel(candidate: PerformanceCandidate, level: string): PerformanceCandidate {
  return { ...candidate, minLevel: level as unknown as AffinityLevel };
}

/** 深拷贝 JSON 兼容对象（用于构造被篡改的图集/导出文件） */
export function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const ALL_FALLBACK_PATTERNS = [...DEFAULT_ASSET_FALLBACK_CHAIN];

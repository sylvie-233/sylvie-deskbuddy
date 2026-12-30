import type { EditorProject, ValidationIssue } from '../lib';
import type { ActiveTab, Selection } from '../store/editorStore';

export interface IssueNavigation {
  tab: ActiveTab;
  selection: Selection | null;
}

type IndexedCollection = 'sources' | 'frames' | 'animations' | 'candidates' | 'lineTemplates';

const COLLECTION_TAB: Record<IndexedCollection, ActiveTab> = {
  sources: 'sprite',
  frames: 'sprite',
  animations: 'sprite',
  candidates: 'performance',
  lineTemplates: 'performance',
};

const INDEXED_PATTERN = /^(sources|frames|animations|candidates|lineTemplates)\[(\d+)\]/;
const FRIENDLY_PATTERN = /^(sources|frames|animations|candidates|lineTemplates|templates)\/(.+)$/;

function resolveByIndex(rawPath: string, project: EditorProject): IssueNavigation | null {
  const match = INDEXED_PATTERN.exec(rawPath);
  if (!match) return null;
  const collection = match[1] as IndexedCollection;
  const index = Number(match[2]);
  const tab = COLLECTION_TAB[collection];
  switch (collection) {
    case 'sources': {
      const source = project.sources[index];
      return { tab, selection: source ? { kind: 'source', id: source.id } : null };
    }
    case 'frames': {
      const frame = project.frames[index];
      return { tab, selection: frame ? { kind: 'frame', id: frame.id } : null };
    }
    case 'animations': {
      const animation = project.animations[index];
      return { tab, selection: animation ? { kind: 'animation', id: animation.id } : null };
    }
    case 'candidates': {
      const candidate = project.candidates[index];
      return { tab, selection: candidate ? { kind: 'candidate', id: candidate.id } : null };
    }
    case 'lineTemplates': {
      const template = project.lineTemplates[index];
      return { tab, selection: template ? { kind: 'template', id: template.id } : null };
    }
    default:
      return null;
  }
}

function resolveFriendly(rawPath: string, project: EditorProject): IssueNavigation | null {
  const match = FRIENDLY_PATTERN.exec(rawPath);
  if (!match) return null;
  const collection = match[1];
  const id = match[2]?.trim();
  if (!collection || !id) return null;

  if (collection === 'templates' || collection === 'lineTemplates') {
    const template = project.lineTemplates.find((item) => item.id === id);
    return { tab: 'performance', selection: template ? { kind: 'template', id: template.id } : null };
  }
  if (collection === 'sources') {
    const source = project.sources.find((item) => item.id === id);
    return { tab: 'sprite', selection: source ? { kind: 'source', id: source.id } : null };
  }
  if (collection === 'frames') {
    const frame = project.frames.find((item) => item.id === id);
    return { tab: 'sprite', selection: frame ? { kind: 'frame', id: frame.id } : null };
  }
  if (collection === 'animations') {
    const animation = project.animations.find((item) => item.id === id);
    return { tab: 'sprite', selection: animation ? { kind: 'animation', id: animation.id } : null };
  }
  if (collection === 'candidates') {
    const candidate = project.candidates.find((item) => item.id === id);
    return { tab: 'performance', selection: candidate ? { kind: 'candidate', id: candidate.id } : null };
  }
  return null;
}

/**
 * 将校验问题的 path 解析为可定位的页签与选中对象。
 * 支持校验器产出的索引路径（如 candidates[2].weight、frames[0].anchor）以及
 * 友好路径（如 candidates/cand_success、frames/frame_idle_1、templates/line_x）。
 */
export function resolveIssueNavigation(
  issue: ValidationIssue,
  project: EditorProject,
): IssueNavigation | null {
  const rawPath = issue.path?.trim();
  if (!rawPath) return null;

  const byIndex = resolveByIndex(rawPath, project);
  if (byIndex) return byIndex;

  const friendly = resolveFriendly(rawPath, project);
  if (friendly) return friendly;

  if (rawPath === 'frames' || rawPath === 'animations' || rawPath === 'sources') {
    return { tab: 'sprite', selection: null };
  }
  if (
    rawPath === 'candidates' ||
    rawPath === 'candidates.' ||
    rawPath === 'lineTemplates' ||
    rawPath === 'tuningOverride' ||
    rawPath.startsWith('tuningOverride.')
  ) {
    return { tab: 'performance', selection: null };
  }
  if (rawPath === 'assetMapping' || rawPath.startsWith('assetMapping.')) {
    return { tab: 'mapping', selection: null };
  }
  return null;
}

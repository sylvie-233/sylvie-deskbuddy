import { describe, expect, it } from 'vitest';
import type { ValidationIssue } from '../src/lib';
import { resolveIssueNavigation } from '../src/components/issueNavigation';
import { createValidProject } from './helpers';

const project = createValidProject();
const animationId = project.animations[0]?.id ?? '';

function makeIssue(path?: string): ValidationIssue {
  return { severity: 'error', code: 'TEST_CODE', message: '测试问题', path };
}

describe('resolveIssueNavigation · 索引路径（validateProject 产出格式）', () => {
  it('frames[i] 定位到精灵表并选中帧', () => {
    expect(resolveIssueNavigation(makeIssue('frames[0].anchor'), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'frame', id: 'frame_idle_1' },
    });
    expect(resolveIssueNavigation(makeIssue('frames[1].name'), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'frame', id: 'frame_idle_2' },
    });
    expect(resolveIssueNavigation(makeIssue('frames[0]'), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'frame', id: 'frame_idle_1' },
    });
  });

  it('animations[i] 定位到精灵表并选中动画', () => {
    expect(resolveIssueNavigation(makeIssue('animations[0].tags.action'), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'animation', id: animationId },
    });
    expect(resolveIssueNavigation(makeIssue('animations[0].frameIds'), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'animation', id: animationId },
    });
  });

  it('sources[i] 定位到精灵表并选中原画', () => {
    expect(resolveIssueNavigation(makeIssue('sources[0].width'), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'source', id: 'src_main' },
    });
  });

  it('candidates[i] 定位到演出编排并选中候选', () => {
    expect(resolveIssueNavigation(makeIssue('candidates[0].weight'), project)).toEqual({
      tab: 'performance',
      selection: { kind: 'candidate', id: 'cand_success' },
    });
  });

  it('lineTemplates[i] 定位到演出编排并选中台词模板', () => {
    expect(resolveIssueNavigation(makeIssue('lineTemplates[0].text'), project)).toEqual({
      tab: 'performance',
      selection: { kind: 'template', id: 'line_success' },
    });
  });

  it('索引越界 / 对象不存在时仍切换页签但不选中', () => {
    expect(resolveIssueNavigation(makeIssue('frames[5].name'), project)).toEqual({
      tab: 'sprite',
      selection: null,
    });
    expect(resolveIssueNavigation(makeIssue('animations[99].fps'), project)).toEqual({
      tab: 'sprite',
      selection: null,
    });
    expect(resolveIssueNavigation(makeIssue('candidates[7].weight'), project)).toEqual({
      tab: 'performance',
      selection: null,
    });
    expect(resolveIssueNavigation(makeIssue('lineTemplates[2].text'), project)).toEqual({
      tab: 'performance',
      selection: null,
    });
    expect(resolveIssueNavigation(makeIssue('sources[1].dataUrl'), project)).toEqual({
      tab: 'sprite',
      selection: null,
    });
  });

  it('索引前缀边界：animations[1] 与 animations[10] 不混淆', () => {
    expect(resolveIssueNavigation(makeIssue('animations[10].fps'), project)).toEqual({
      tab: 'sprite',
      selection: null,
    });
    expect(resolveIssueNavigation(makeIssue('candidates[1].moods'), project)).toEqual({
      tab: 'performance',
      selection: null,
    });
  });
});

describe('resolveIssueNavigation · 友好路径', () => {
  it('candidates/<id> 定位候选', () => {
    expect(resolveIssueNavigation(makeIssue('candidates/cand_success'), project)).toEqual({
      tab: 'performance',
      selection: { kind: 'candidate', id: 'cand_success' },
    });
    expect(resolveIssueNavigation(makeIssue('candidates/missing_candidate'), project)).toEqual({
      tab: 'performance',
      selection: null,
    });
  });

  it('templates/<id> 与 lineTemplates/<id> 定位台词模板', () => {
    expect(resolveIssueNavigation(makeIssue('templates/line_success'), project)).toEqual({
      tab: 'performance',
      selection: { kind: 'template', id: 'line_success' },
    });
    expect(resolveIssueNavigation(makeIssue('lineTemplates/line_success'), project)).toEqual({
      tab: 'performance',
      selection: { kind: 'template', id: 'line_success' },
    });
    expect(resolveIssueNavigation(makeIssue('templates/nope'), project)).toEqual({
      tab: 'performance',
      selection: null,
    });
  });

  it('frames/<id>、animations/<id>、sources/<id> 定位精灵表对象', () => {
    expect(resolveIssueNavigation(makeIssue('frames/frame_idle_2'), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'frame', id: 'frame_idle_2' },
    });
    expect(resolveIssueNavigation(makeIssue(`animations/${animationId}`), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'animation', id: animationId },
    });
    expect(resolveIssueNavigation(makeIssue('sources/src_main'), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'source', id: 'src_main' },
    });
    expect(resolveIssueNavigation(makeIssue('frames/ghost'), project)).toEqual({
      tab: 'sprite',
      selection: null,
    });
  });
});

describe('resolveIssueNavigation · 集合级路径与未知路径', () => {
  it('bare frames / animations / sources 切到精灵表不选中', () => {
    for (const path of ['frames', 'animations', 'sources']) {
      expect(resolveIssueNavigation(makeIssue(path), project)).toEqual({
        tab: 'sprite',
        selection: null,
      });
    }
  });

  it('bare candidates / lineTemplates → 演出编排', () => {
    for (const path of ['candidates', 'lineTemplates']) {
      expect(resolveIssueNavigation(makeIssue(path), project)).toEqual({
        tab: 'performance',
        selection: null,
      });
    }
  });

  it('tuningOverride 路径 → 演出编排（不选中）', () => {
    for (const path of ['tuningOverride', 'tuningOverride.bond.initial', 'tuningOverride.mood.step']) {
      expect(resolveIssueNavigation(makeIssue(path), project)).toEqual({
        tab: 'performance',
        selection: null,
      });
    }
  });

  it('assetMapping 路径 → 素材映射（不选中）', () => {
    for (const path of ['assetMapping', 'assetMapping.actions.idle', 'assetMapping.fallbackChain']) {
      expect(resolveIssueNavigation(makeIssue(path), project)).toEqual({
        tab: 'mapping',
        selection: null,
      });
    }
  });

  it('工程级字段与未知路径返回 null', () => {
    for (const path of ['name', 'formatVersion', 'deform.enabled', 'unknown[0].x', 'foo/bar', '']) {
      expect(resolveIssueNavigation(makeIssue(path), project)).toBeNull();
    }
    expect(resolveIssueNavigation(makeIssue(undefined), project)).toBeNull();
  });

  it('path 首尾空白会被忽略', () => {
    expect(resolveIssueNavigation(makeIssue('  frames[1].name  '), project)).toEqual({
      tab: 'sprite',
      selection: { kind: 'frame', id: 'frame_idle_2' },
    });
    expect(resolveIssueNavigation(makeIssue('  '), project)).toBeNull();
  });

  it('不修改传入的 issue 或 project', () => {
    const issue = makeIssue('frames[0].anchor');
    const snapshot = JSON.stringify(issue);
    resolveIssueNavigation(issue, project);
    expect(JSON.stringify(issue)).toBe(snapshot);
  });
});

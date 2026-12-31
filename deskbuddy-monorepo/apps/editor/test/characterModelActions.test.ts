import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  EDITOR_FORMAT_VERSION,
  buildExport,
  getAvailableActionNames,
  getEditorActionCatalog,
  getModelActionInfoMap,
  getModelActionInfos,
  getModelActionNameSet,
  getModelMotionIdsForAction,
  parseModelPackageFiles,
  setMappingEntry,
  simulatePerformance,
  validatePerformancePoolFile,
  validateProject,
  type CharacterModelProject,
  type EditorProject,
  type ModelPackageFile,
} from '../src/lib';
import type { PerformancePoolFile } from '@deskbuddy/types';
import {
  mappingKeyOptions,
  mappingSampleNameOptions,
} from '../src/modules/performance/performanceHelpers';
import { createValidProject, makeCandidate, withCandidates } from './helpers';

const DEMO_DIR = fileURLToPath(new URL('../../desktop/config/demo-model/', import.meta.url));

function loadDemoModel(): CharacterModelProject {
  const modelJson = readFileSync(`${DEMO_DIR}model.json`);
  const files: ModelPackageFile[] = [{ path: 'model.json', data: new Uint8Array(modelJson) }];
  const parsed = JSON.parse(modelJson.toString('utf8')) as { images: { file: string }[] };
  for (const image of parsed.images) {
    files.push({ path: image.file, data: new Uint8Array(readFileSync(`${DEMO_DIR}${image.file}`)) });
  }
  const result = parseModelPackageFiles(files);
  if (!result.ok) throw new Error(result.error);
  return result.model;
}

function projectWithModel(): EditorProject {
  return { ...createValidProject(), characterModel: loadDemoModel() };
}

function errorCodes(issues: readonly { severity: string; code: string }[]): string[] {
  return issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code);
}

describe('模型动作目录辅助', () => {
  it('从示例模型 Motion 汇总动作与 Motion id', () => {
    const model = loadDemoModel();
    const infos = getModelActionInfos(model.document);
    const lookAround = infos.find((info) => info.action === 'look_around');
    expect(lookAround).toEqual({
      action: 'look_around',
      name: '左右张望',
      motionIds: ['look_around'],
    });
    const wave = infos.find((info) => info.action === 'wave');
    expect(wave?.motionIds).toEqual(['wave']);

    const map = getModelActionInfoMap(model.document);
    expect(map.get('look_around')?.name).toBe('左右张望');
    expect(getModelActionNameSet(model.document).has('look_around')).toBe(true);
    expect(getModelMotionIdsForAction(model.document, 'look_around')).toEqual(['look_around']);
    expect(getModelMotionIdsForAction(model.document, 'not_exists')).toBeUndefined();

    // 无模型时为空，动作目录退回内置动作
    expect(getModelActionInfos(null)).toEqual([]);
    expect(getModelActionNameSet(undefined).size).toBe(0);
    expect(getAvailableActionNames(null)).toContain('idle');
    expect(getAvailableActionNames(model.document)).toContain('look_around');
    const catalog = getEditorActionCatalog(model.document);
    expect(catalog.has('look_around')).toBe(true);
    expect(catalog.isPlayable('look_around')).toBe(true);
  });
});

describe('模型动作与候选校验、导出打通', () => {
  it('带模型动作的候选无需素材映射即可通过工程校验', () => {
    const project = withCandidates(projectWithModel(), [
      makeCandidate('cand_look', { action: 'look_around' }),
    ]);
    expect(errorCodes(validateProject(project))).toEqual([]);

    // 模型未提供的自定义动作仍报 DANGLING_ACTION
    const unknown = withCandidates(projectWithModel(), [
      makeCandidate('cand_unknown', { action: 'moonwalk' }),
    ]);
    expect(errorCodes(validateProject(unknown))).toContain('DANGLING_ACTION');

    // 无非模型工程的旧行为保持不变
    const legacy = withCandidates(createValidProject(), [
      makeCandidate('cand_look', { action: 'look_around' }),
    ]);
    expect(errorCodes(validateProject(legacy))).toContain('DANGLING_ACTION');
  });

  it('validatePerformancePoolFile 接受传入的模型动作集合', () => {
    const file: PerformancePoolFile = {
      formatVersion: EDITOR_FORMAT_VERSION,
      candidates: [makeCandidate('pool_look', { action: 'look_around' })],
    };
    expect(validatePerformancePoolFile(file, { modelActions: ['look_around'] })).toEqual([]);
  });

  it('buildExport 用内置 + 模型合并动作目录校验候选池', () => {
    const project = withCandidates(projectWithModel(), [
      makeCandidate('cand_look', { action: 'look_around' }),
    ]);
    const result = buildExport(project);
    expect(result.ok).toBe(true);
    expect(result.issues.some((issue) => issue.code === 'CANDIDATE_ACTION_UNAVAILABLE')).toBe(false);
  });
});

describe('模型动作与演出模拟打通', () => {
  it('无素材映射的模型动作候选解析到模型 Motion 并在结果中标注', () => {
    const base = withCandidates(projectWithModel(), [
      makeCandidate('cand_look', { action: 'look_around', emotion: 'neutral', effects: [] }),
    ]);
    const project: EditorProject = {
      ...base,
      assetMapping: {
        actions: {},
        emotions: { neutral: 'neutral' },
        effects: {},
        fallbackChain: [...base.assetMapping.fallbackChain],
      },
    };
    const result = simulatePerformance(project, {
      event: 'success',
      mood: 'neutral',
      level: 'stranger',
      seed: 3,
    });
    expect(result.fallbackScript).toBe(false);
    expect(result.picked?.id).toBe('cand_look');
    expect(result.script?.action).toBe('look_around');
    expect(result.modelMotionIds).toEqual(['look_around']);
    expect(result.notes.some((note) => note.includes('由角色模型 Motion 提供'))).toBe(true);

    const row = result.candidates.find((item) => item.candidate.id === 'cand_look');
    expect(row).toMatchObject({
      eligible: true,
      assetAvailable: true,
      actionKey: 'look_around',
      modelMotionIds: ['look_around'],
    });
    const actionAsset = result.assets.find((asset) => asset.kind === 'action');
    expect(actionAsset?.resolved).toBe(true);
    expect(actionAsset?.modelMotionIds).toEqual(['look_around']);
  });

  it('已配置映射的模型动作仍优先使用素材映射且同时标注模型 Motion', () => {
    let project = withCandidates(projectWithModel(), [
      makeCandidate('cand_look', { action: 'look_around', emotion: 'neutral', effects: [] }),
    ]);
    project = setMappingEntry(project, 'actions', 'action:neutral:look_around', 'look_around_res');
    const result = simulatePerformance(project, {
      event: 'success',
      mood: 'neutral',
      level: 'stranger',
      seed: 3,
    });
    expect(result.picked?.id).toBe('cand_look');
    const actionAsset = result.assets.find((asset) => asset.kind === 'action');
    expect(actionAsset?.resolvedKey).toBe('action:neutral:look_around');
    expect(actionAsset?.usedFallback).toBe(false);
    expect(actionAsset?.directMapped).toBe(true);
    expect(actionAsset?.modelMotionIds).toEqual(['look_around']);
    expect(result.modelMotionIds).toEqual(['look_around']);
  });

  it('无模型时未映射的自定义动作仍按素材缺失回退', () => {
    const base = withCandidates(createValidProject(), [
      makeCandidate('cand_look', { action: 'look_around', emotion: 'neutral', effects: [] }),
    ]);
    const project: EditorProject = {
      ...base,
      assetMapping: {
        actions: { idle: 'idle' },
        emotions: { neutral: 'neutral' },
        effects: {},
        fallbackChain: [...base.assetMapping.fallbackChain],
      },
    };
    const result = simulatePerformance(project, {
      event: 'success',
      mood: 'neutral',
      level: 'stranger',
      seed: 3,
    });
    const row = result.candidates.find((item) => item.candidate.id === 'cand_look');
    expect(row?.modelMotionIds).toBeUndefined();
    expect(result.modelMotionIds).toBeUndefined();
  });
});

describe('模型动作与映射下拉选项', () => {
  it('mappingKeyOptions 支持追加模型动作，mappingSampleNameOptions 包含模型动作名', () => {
    expect(mappingKeyOptions('actions')).not.toContain('look_around');
    const extended = mappingKeyOptions('actions', ['look_around', 'idle']);
    expect(extended).toContain('look_around');
    expect(extended.filter((name) => name === 'idle')).toHaveLength(1);
    expect(mappingKeyOptions('emotions', ['look_around'])).not.toContain('look_around');

    const project = projectWithModel();
    expect(mappingSampleNameOptions(project, 'action')).toContain('look_around');
  });
});

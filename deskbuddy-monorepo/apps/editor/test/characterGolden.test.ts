import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CharacterModelDocument } from '@deskbuddy/types';
import {
  captureDeformerPoses,
  capturePoseVertices,
  createPreviewPlayer,
  evaluateDocumentPose,
  resolvePreviewParameters,
} from '../src/lib';

interface GoldenFixture {
  schemaVersion: number;
  model: string;
  precision: number;
  meshIds: string[];
  deformerIds: string[];
  poses: {
    id: string;
    parameters: Record<string, number>;
    resolved: Record<string, number>;
    meshVertices: number[][];
    deformerPoses: number[][];
  }[];
  runtime: {
    motionId: string;
    autoBlink: boolean;
    random: number;
    stepMs: number;
    samples: { timeMs: number; parameters: Record<string, number>; meshVertices: number[][] }[];
  };
}

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../packages/core/test/fixtures/character-golden.json', import.meta.url)),
    'utf8',
  ),
) as GoldenFixture;
const modelPath = fileURLToPath(new URL(`../../../${fixture.model}`, import.meta.url));
const document = JSON.parse(readFileSync(modelPath, 'utf8')) as CharacterModelDocument;

function round(value: number): number {
  const factor = 10 ** fixture.precision;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

describe('E-31 黄金姿态与跨端快照（编辑器预览）', () => {
  it('黄金模型网格与变形器顺序与快照一致', () => {
    expect(fixture.schemaVersion).toBe(1);
    expect(document.artMeshes.map((mesh) => mesh.id)).toEqual(fixture.meshIds);
    expect(document.deformers.map((deformer) => deformer.id)).toEqual(fixture.deformerIds);
  });

  it('编辑器预览求值与 core 黄金顶点/变形器快照一致', () => {
    for (const golden of fixture.poses) {
      expect(resolvePreviewParameters(document, golden.parameters), golden.id).toEqual(golden.resolved);
      const { pose } = evaluateDocumentPose(document, golden.parameters);
      expect(capturePoseVertices(pose, fixture.precision), golden.id).toEqual(golden.meshVertices);
      expect(captureDeformerPoses(pose, fixture.precision), golden.id).toEqual(golden.deformerPoses);
    }
  });

  it('预览播放器动作时间序列与 core 快照一致（含混合、物理与口型覆盖）', () => {
    const runtimeDocument: CharacterModelDocument = {
      ...document,
      defaults: { ...(document.defaults ?? {}), autoBlink: fixture.runtime.autoBlink },
    };
    const player = createPreviewPlayer(runtimeDocument, {
      random: () => fixture.runtime.random,
    });
    expect(player.playMotion(fixture.runtime.motionId)).toBe(true);

    for (const golden of fixture.runtime.samples) {
      const update = player.update(fixture.runtime.stepMs);
      const parameters: Record<string, number> = {};
      for (const def of document.parameters) {
        parameters[def.id] = round(update.parameters[def.id] ?? def.default);
      }
      expect(parameters, `time ${golden.timeMs}`).toEqual(golden.parameters);
      expect(capturePoseVertices(update.pose, fixture.precision), `time ${golden.timeMs}`).toEqual(
        golden.meshVertices,
      );
    }
  });

  it('预览播放器播放模型自定义动作 look_around 可再次求值到同一快照', () => {
    const runtimeDocument: CharacterModelDocument = {
      ...document,
      defaults: { ...(document.defaults ?? {}), autoBlink: fixture.runtime.autoBlink },
    };
    const player = createPreviewPlayer(runtimeDocument, {
      random: () => fixture.runtime.random,
    });
    expect(player.playAction('look_around')).toBe(true);
    const first = player.update(fixture.runtime.stepMs);
    const golden = fixture.runtime.samples[0];
    expect(golden).toBeDefined();
    if (!golden) return;
    const parameters: Record<string, number> = {};
    for (const def of document.parameters) {
      parameters[def.id] = round(first.parameters[def.id] ?? def.default);
    }
    expect(parameters).toEqual(golden.parameters);
    expect(capturePoseVertices(player.evaluateCurrentPose(), fixture.precision)).toEqual(
      golden.meshVertices,
    );
  });
});

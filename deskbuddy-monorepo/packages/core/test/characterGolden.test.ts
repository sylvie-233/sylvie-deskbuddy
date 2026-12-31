import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CharacterModelDocument } from '@deskbuddy/types';
import {
  CharacterParameterState,
  PhysicsSimulator,
  clamp,
  compileCharacterModel,
  evaluateCharacterPose,
} from '../src';

interface GoldenPose {
  id: string;
  parameters: Record<string, number>;
  resolved: Record<string, number>;
  meshVertices: number[][];
  deformerPoses: number[][];
}

interface GoldenFixture {
  schemaVersion: number;
  model: string;
  precision: number;
  meshIds: string[];
  deformerIds: string[];
  poses: GoldenPose[];
  physics: {
    entryId: string;
    inputParameter: string;
    outputParameter: string;
    fixedStepMs: number;
    steps: { step: number; input: number; state: { x: number; v: number }; output: number }[];
  };
  runtime: {
    motionId: string;
    autoBlink: boolean;
    random: number;
    stepMs: number;
    samples: { timeMs: number; parameters: Record<string, number>; meshVertices: number[][] }[];
  };
}

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/character-golden.json', import.meta.url)), 'utf8'),
) as GoldenFixture;
const modelPath = fileURLToPath(new URL(`../../../${fixture.model}`, import.meta.url));
const document = JSON.parse(readFileSync(modelPath, 'utf8')) as CharacterModelDocument;

function round(value: number): number {
  const factor = 10 ** fixture.precision;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundGrid(values: readonly Float64Array[]): number[][] {
  return values.map((row) => Array.from(row, (value) => round(value)));
}

describe('E-31 黄金姿态与跨端快照（core）', () => {
  it('黄金模型与快照结构一致', () => {
    expect(fixture.schemaVersion).toBe(1);
    expect(fixture.model).toBe('apps/desktop/config/demo-model/model.json');
    expect(fixture.meshIds).toEqual(document.artMeshes.map((mesh) => mesh.id));
    expect(fixture.deformerIds).toEqual(document.deformers.map((deformer) => deformer.id));
    expect(fixture.physics.entryId).toBe(document.physics[0]?.id);
    expect(fixture.physics.outputParameter).toBe(document.physics[0]?.output);
    expect(fixture.poses.length).toBeGreaterThanOrEqual(6);
    expect(fixture.runtime.motionId).toBe('look_around');
  });

  it('参数组合的关键形与变形器顶点快照与 fixture 一致', () => {
    const compiled = compileCharacterModel(document);
    for (const golden of fixture.poses) {
      const resolved: Record<string, number> = {};
      for (const def of document.parameters) {
        const raw = golden.parameters[def.id];
        const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : def.default;
        resolved[def.id] = clamp(value, def.min, def.max);
      }
      expect(resolved, golden.id).toEqual(golden.resolved);
      const pose = evaluateCharacterPose(compiled, resolved);
      expect(roundGrid(pose.meshVertices), golden.id).toEqual(golden.meshVertices);
      expect(roundGrid(pose.deformerPoses), golden.id).toEqual(golden.deformerPoses);
    }
  });

  it('物理固定步长时间序列快照与 fixture 一致', () => {
    const simulator = new PhysicsSimulator(document.parameters, document.physics);
    expect(simulator.entryCount).toBe(1);
    expect(simulator.outputParameters).toEqual([fixture.physics.outputParameter]);

    for (const golden of fixture.physics.steps) {
      const out: Record<string, number> = {};
      simulator.step(fixture.physics.fixedStepMs, { [fixture.physics.inputParameter]: golden.input }, out);
      const state = simulator.getState(0);
      expect({ x: round(state?.x ?? 0), v: round(state?.v ?? 0) }, `step ${golden.step}`).toEqual(
        golden.state,
      );
      expect(round(out[fixture.physics.outputParameter] ?? 0), `step ${golden.step}`).toBe(golden.output);
    }
  });

  it('动作播放时间序列（待机 + 动作混合 + 物理）参数与顶点快照与 fixture 一致', () => {
    const runtimeDocument: CharacterModelDocument = {
      ...document,
      defaults: { ...(document.defaults ?? {}), autoBlink: fixture.runtime.autoBlink },
    };
    const state = new CharacterParameterState(runtimeDocument, {
      random: () => fixture.runtime.random,
    });
    expect(state.playMotion(fixture.runtime.motionId)).toBe(true);

    for (const golden of fixture.runtime.samples) {
      const update = state.update(fixture.runtime.stepMs);
      const pose = state.evaluatePose();
      const parameters: Record<string, number> = {};
      for (const def of document.parameters) {
        parameters[def.id] = round(update.parameters[def.id] ?? def.default);
      }
      expect(parameters, `time ${golden.timeMs}`).toEqual(golden.parameters);
      expect(roundGrid(pose.meshVertices), `time ${golden.timeMs}`).toEqual(golden.meshVertices);
    }
  });
});

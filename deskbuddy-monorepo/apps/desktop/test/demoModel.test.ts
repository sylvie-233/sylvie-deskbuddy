import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PhysicsSimulator,
  clamp,
  compileCharacterModel,
  evaluateCharacterPose,
} from '@deskbuddy/core';
import { loadCharacterModelFromDirectory } from '../src/main/characterModelLoader';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demoModelDir = path.join(desktopDir, 'config', 'demo-model');
const goldenFixturePath = path.resolve(
  desktopDir,
  '..',
  '..',
  'packages',
  'core',
  'test',
  'fixtures',
  'character-golden.json',
);

interface GoldenFixture {
  model: string;
  precision: number;
  poses: {
    id: string;
    parameters: Record<string, number>;
    resolved: Record<string, number>;
    meshVertices: number[][];
    deformerPoses: number[][];
  }[];
  physics: {
    inputParameter: string;
    outputParameter: string;
    fixedStepMs: number;
    steps: { step: number; input: number; state: { x: number; v: number }; output: number }[];
  };
}

describe('示例模型包 config/demo-model', () => {
  it('可由主进程加载器校验通过并读取全部纹理', async () => {
    const payload = await loadCharacterModelFromDirectory(demoModelDir);
    expect(payload.status).toBe('ready');
    expect(payload.errors).toEqual([]);
    expect(payload.document?.modelId).toBe('demo');
    expect(payload.loadedFrom).toBe(path.join(demoModelDir, 'model.json'));
    expect(Object.keys(payload.images).sort()).toEqual([
      'body',
      'eyes',
      'face',
      'hair',
      'mouth',
    ]);
    for (const dataUrl of Object.values(payload.images)) {
      expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    }
  });

  it('包含自定义动作 look_around、眨眼与待机呼吸配置', async () => {
    const payload = await loadCharacterModelFromDirectory(demoModelDir);
    const document = payload.document;
    expect(document).not.toBeNull();
    if (!document) return;
    const actions = document.motions.map((motion) => motion.action);
    expect(actions).toContain('idle');
    expect(actions).toContain('look_around');
    expect(document.defaults?.autoBlink).toBe(true);
    expect(document.defaults?.idleMotionId).toBe('idle');
    expect(document.physics).toHaveLength(1);
    expect(document.artMeshes.length).toBeGreaterThanOrEqual(6);
  });
});

describe('E-31 黄金姿态与跨端快照（桌面加载器）', () => {
  it('加载器读取的示例模型求值结果与共享黄金快照一致', async () => {
    const payload = await loadCharacterModelFromDirectory(demoModelDir);
    expect(payload.status).toBe('ready');
    const document = payload.document;
    expect(document).not.toBeNull();
    if (!document) return;

    const fixture = JSON.parse(readFileSync(goldenFixturePath, 'utf8')) as GoldenFixture;
    expect(fixture.model).toBe('apps/desktop/config/demo-model/model.json');
    const round = (value: number): number => {
      const factor = 10 ** fixture.precision;
      const rounded = Math.round(value * factor) / factor;
      return Object.is(rounded, -0) ? 0 : rounded;
    };
    const roundGrid = (rows: readonly Float64Array[]): number[][] =>
      rows.map((row) => Array.from(row, round));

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

    const simulator = new PhysicsSimulator(document.parameters, document.physics);
    for (const golden of fixture.physics.steps) {
      const out: Record<string, number> = {};
      simulator.step(
        fixture.physics.fixedStepMs,
        { [fixture.physics.inputParameter]: golden.input },
        out,
      );
      const state = simulator.getState(0);
      expect(
        { x: round(state?.x ?? 0), v: round(state?.v ?? 0) },
        `step ${golden.step}`,
      ).toEqual(golden.state);
      expect(round(out[fixture.physics.outputParameter] ?? 0), `step ${golden.step}`).toBe(
        golden.output,
      );
    }
  });
});

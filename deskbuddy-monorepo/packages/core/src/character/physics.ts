import type {
  CharacterParameterDef,
  CharacterPhysicsEntry,
} from '@deskbuddy/types';
import { clamp } from '../guards';

export const PHYSICS_FIXED_STEP_SECONDS = 1 / 60;
export const PHYSICS_MAX_STEPS_PER_FRAME = 4;

export interface PhysicsState {
  x: number;
  v: number;
}

/** 物理项实时状态快照（编辑器调试面板 / x、v 可视化） */
export interface PhysicsSimulatorSnapshot {
  id: string;
  output: string;
  x: number;
  v: number;
}

interface CompiledPhysicsInput {
  def: CharacterParameterDef;
  weight: number;
}

interface CompiledPhysicsEntry {
  id: string;
  inputs: CompiledPhysicsInput[];
  outputDef: CharacterParameterDef;
  stiffness: number;
  damping: number;
  gravity: number;
  wind: number;
  maxSpeed: number;
}

function normalizeInput(def: CharacterParameterDef, value: number): number {
  const halfRange = (def.max - def.min) / 2;
  if (!(halfRange > 0)) return 0;
  const clamped = clamp(Number.isFinite(value) ? value : def.default, def.min, def.max);
  return (clamped - def.default) / halfRange;
}

/**
 * 角色物理模拟器：固定 1/60s 半隐式欧拉、单帧最多补 4 步（超出丢弃剩余时间）。
 * 输入为第 1~4 层参数最终值；输出参数映射 `min + (x+1)/2*(max-min)`。
 * 完全确定性，不依赖墙钟与随机数。
 */
export class PhysicsSimulator {
  private readonly entries: CompiledPhysicsEntry[];
  private readonly states: PhysicsState[];
  private accumulatorSeconds = 0;

  constructor(
    parameters: readonly CharacterParameterDef[],
    physics: readonly CharacterPhysicsEntry[],
  ) {
    const defs = new Map(parameters.map((def) => [def.id, def]));
    this.entries = [];
    for (const entry of physics) {
      const outputDef = defs.get(entry.output);
      if (!outputDef) continue;
      const inputs: CompiledPhysicsInput[] = [];
      for (const input of entry.inputs) {
        const def = defs.get(input.parameter);
        if (!def) continue;
        inputs.push({ def, weight: input.weight });
      }
      this.entries.push({
        id: entry.id,
        inputs,
        outputDef,
        stiffness: entry.stiffness ?? 4,
        damping: entry.damping ?? 1.5,
        gravity: entry.gravity ?? 0,
        wind: entry.wind ?? 0,
        maxSpeed: entry.maxSpeed ?? 4,
      });
    }
    this.states = this.entries.map(() => ({ x: 0, v: 0 }));
  }

  get entryCount(): number {
    return this.entries.length;
  }

  get outputParameters(): string[] {
    return this.entries.map((entry) => entry.outputDef.id);
  }

  reset(): void {
    for (const state of this.states) {
      state.x = 0;
      state.v = 0;
    }
    this.accumulatorSeconds = 0;
  }

  getState(index: number): Readonly<PhysicsState> | null {
    const state = this.states[index];
    return state ? { x: state.x, v: state.v } : null;
  }

  /** 返回所有物理项的 id/output 与当前 x/v（新数组，供调试展示） */
  snapshot(): PhysicsSimulatorSnapshot[] {
    return this.entries.map((entry, index) => {
      const state = this.states[index];
      return {
        id: entry.id,
        output: entry.outputDef.id,
        x: state?.x ?? 0,
        v: state?.v ?? 0,
      };
    });
  }

  /**
   * 推进模拟并输出参数值（写入 out 并返回）。
   * 单帧 deltaMs 非正/非法时只输出当前状态的映射结果。
   */
  step(
    deltaMs: number,
    parameters: Readonly<Record<string, number>>,
    out: Record<string, number> = {},
  ): Record<string, number> {
    const dtMs = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    let steps = 0;
    if (dtMs > 0 && this.entries.length > 0) {
      this.accumulatorSeconds += dtMs / 1000;
      const due = Math.floor(this.accumulatorSeconds / PHYSICS_FIXED_STEP_SECONDS + 1e-9);
      if (due > PHYSICS_MAX_STEPS_PER_FRAME) {
        steps = PHYSICS_MAX_STEPS_PER_FRAME;
        this.accumulatorSeconds = 0; // 丢弃积压，避免卡顿后爆走
      } else {
        steps = Math.max(0, due);
        this.accumulatorSeconds -= steps * PHYSICS_FIXED_STEP_SECONDS;
        if (this.accumulatorSeconds < 0) this.accumulatorSeconds = 0;
      }
    }

    for (let i = 0; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      const state = this.states[i];
      if (!entry || !state) continue;
      let drive = 0;
      for (const input of entry.inputs) {
        const raw = parameters[input.def.id] ?? input.def.default;
        drive += input.weight * normalizeInput(input.def, raw);
      }
      drive = clamp(drive, -1, 1);
      for (let s = 0; s < steps; s += 1) {
        const acceleration =
          entry.stiffness * (drive + entry.gravity + entry.wind - state.x) - entry.damping * state.v;
        state.v = clamp(
          state.v + acceleration * PHYSICS_FIXED_STEP_SECONDS,
          -entry.maxSpeed,
          entry.maxSpeed,
        );
        state.x = clamp(state.x + state.v * PHYSICS_FIXED_STEP_SECONDS, -1, 1);
      }
      const outputDef = entry.outputDef;
      out[outputDef.id] =
        outputDef.min + ((state.x + 1) / 2) * (outputDef.max - outputDef.min);
    }
    return out;
  }
}

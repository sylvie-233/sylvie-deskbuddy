/**
 * 物理冲突与稳定性分析（E-20）：
 * - 独立检测输出未声明/重复、输入缺失/未声明/重复、权重为 0 或越界、自输入、
 *   物理链/物理环、Motion 轨道与 Expression 驱动物理输出、非对称输出平衡点与稳定性警告；
 * - 输出带 `physics[i]...` 路径的冲突列表，供问题面板定位到物理项；
 * - 与 core validateCharacterModel 的规则口径一致，编辑器只额外叠加 core 未覆盖的
 *   Expression 驱动与稳定性提示（由 projectModel 集成进问题列表）。
 * 不依赖 DOM / WebGL，可在 Node 中单测。
 */
import type { CharacterModelDocument, CharacterPhysicsEntry } from '@deskbuddy/types';
import {
  MAX_PHYSICS_INPUTS,
  PHYSICS_WEIGHT_MAX,
  PHYSICS_WEIGHT_MIN,
  physicsStabilityWarnings,
  physicsToFields,
} from './physicsOps';

export type PhysicsConflictSeverity = 'error' | 'warn';

export type PhysicsConflictCode =
  | 'PHYSICS_OUTPUT_UNDECLARED'
  | 'PHYSICS_OUTPUT_DUPLICATE'
  | 'PHYSICS_NO_INPUTS'
  | 'PHYSICS_TOO_MANY_INPUTS'
  | 'PHYSICS_INPUT_UNDECLARED'
  | 'PHYSICS_INPUT_DUPLICATE'
  | 'PHYSICS_INPUT_WEIGHT_ZERO'
  | 'PHYSICS_INPUT_WEIGHT_INVALID'
  | 'PHYSICS_SELF_INPUT'
  | 'PHYSICS_CHAIN'
  | 'PHYSICS_CYCLE'
  | 'PHYSICS_OUTPUT_DRIVEN_BY_MOTION'
  | 'PHYSICS_OUTPUT_DRIVEN_BY_EXPRESSION'
  | 'PHYSICS_ASYMMETRIC_OUTPUT'
  | 'PHYSICS_STABILITY';

export interface PhysicsConflictIssue {
  severity: PhysicsConflictSeverity;
  code: PhysicsConflictCode;
  physicsId: string;
  /** 文档相对路径（如 `physics[0].inputs[1].weight`） */
  path: string;
  message: string;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function entryLabel(entry: CharacterPhysicsEntry, index: number): string {
  return entry.name || entry.id || `physics[${index}]`;
}

/** 分析整个模型的物理冲突与稳定性（纯函数，确定性输出顺序） */
export function analyzePhysicsConflicts(
  document: CharacterModelDocument,
): PhysicsConflictIssue[] {
  const issues: PhysicsConflictIssue[] = [];
  const defs = new Map(document.parameters.map((def) => [def.id, def]));
  const entries = document.physics ?? [];
  const outputs = new Map<string, number>();
  const push = (
    severity: PhysicsConflictSeverity,
    code: PhysicsConflictCode,
    physicsId: string,
    path: string,
    message: string,
  ): void => {
    issues.push({ severity, code, physicsId, path, message });
  };

  // 输出归属（仅首个声明者作为链/输入的来源；重复输出单独报告）
  entries.forEach((entry, index) => {
    if (typeof entry.output !== 'string' || entry.output.length === 0) return;
    if (!outputs.has(entry.output)) outputs.set(entry.output, index);
  });

  entries.forEach((entry, index) => {
    const base = `physics[${index}]`;
    const id = entry.id || `physics_${index}`;
    const label = entryLabel(entry, index);
    const output = typeof entry.output === 'string' ? entry.output : '';
    const outputDef = defs.get(output);

    if (!outputDef) {
      push(
        'error',
        'PHYSICS_OUTPUT_UNDECLARED',
        id,
        `${base}.output`,
        `物理项「${label}」引用了未声明的输出参数「${output}」`,
      );
    } else {
      const owner = outputs.get(output);
      if (owner !== undefined && owner !== index) {
        push(
          'error',
          'PHYSICS_OUTPUT_DUPLICATE',
          id,
          `${base}.output`,
          `输出参数「${output}」被多个物理项使用`,
        );
      }
      const mid = (outputDef.min + outputDef.max) / 2;
      if (Math.abs(outputDef.default - mid) > 1e-9) {
        push(
          'warn',
          'PHYSICS_ASYMMETRIC_OUTPUT',
          id,
          `${base}.output`,
          `输出参数「${output}」默认值 ${outputDef.default} 不在区间中点 ${mid}，静止平衡点将为区间中点 ${mid}`,
        );
      }
    }

    const inputs = Array.isArray(entry.inputs) ? entry.inputs : [];
    if (inputs.length === 0) {
      push(
        'error',
        'PHYSICS_NO_INPUTS',
        id,
        `${base}.inputs`,
        `物理项「${label}」至少需要 1 个输入参数`,
      );
    } else if (inputs.length > MAX_PHYSICS_INPUTS) {
      push(
        'error',
        'PHYSICS_TOO_MANY_INPUTS',
        id,
        `${base}.inputs`,
        `物理项「${label}」的输入数量 ${inputs.length} 超过上限 ${MAX_PHYSICS_INPUTS}`,
      );
    }

    const seenInputs = new Set<string>();
    inputs.forEach((input, inputIndex) => {
      const inputBase = `${base}.inputs[${inputIndex}]`;
      const parameter =
        input && typeof input.parameter === 'string' ? input.parameter.trim() : '';
      if (!defs.has(parameter)) {
        push(
          'error',
          'PHYSICS_INPUT_UNDECLARED',
          id,
          `${inputBase}.parameter`,
          `物理项「${label}」引用了未声明的输入参数「${parameter}」`,
        );
      } else {
        if (seenInputs.has(parameter)) {
          push(
            'error',
            'PHYSICS_INPUT_DUPLICATE',
            id,
            `${inputBase}.parameter`,
            `物理项「${label}」的输入参数「${parameter}」重复`,
          );
        }
        seenInputs.add(parameter);
        if (parameter === output) {
          push(
            'error',
            'PHYSICS_SELF_INPUT',
            id,
            `${inputBase}.parameter`,
            `物理项「${label}」的输入参数不能与输出参数「${output}」相同`,
          );
        }
      }
      const weight = input ? input.weight : Number.NaN;
      if (!isFiniteNumber(weight) || weight < PHYSICS_WEIGHT_MIN || weight > PHYSICS_WEIGHT_MAX) {
        push(
          'error',
          'PHYSICS_INPUT_WEIGHT_INVALID',
          id,
          `${inputBase}.weight`,
          `weight 必须是 [${PHYSICS_WEIGHT_MIN}, ${PHYSICS_WEIGHT_MAX}] 内且非 0 的有限数字`,
        );
      } else if (weight === 0) {
        push(
          'error',
          'PHYSICS_INPUT_WEIGHT_ZERO',
          id,
          `${inputBase}.weight`,
          `物理项「${label}」的输入「${parameter}」权重为 0，不会驱动物理项（请移除或调整权重）`,
        );
      }
    });

    if (outputDef) {
      const drivenMotions = new Set<string>();
      for (const motion of document.motions) {
        if (!Array.isArray(motion.tracks)) continue;
        if (motion.tracks.some((track) => track && track.parameter === output)) {
          const motionLabel = motion.name || motion.id;
          if (drivenMotions.has(motionLabel)) continue;
          drivenMotions.add(motionLabel);
          push(
            'warn',
            'PHYSICS_OUTPUT_DRIVEN_BY_MOTION',
            id,
            `${base}.output`,
            `动作「${motionLabel}」的轨道驱动了物理输出参数「${output}」，运行时会被物理输出覆盖`,
          );
        }
      }
      for (const expression of document.expressions) {
        if (
          expression.parameters &&
          Object.prototype.hasOwnProperty.call(expression.parameters, output)
        ) {
          const expressionLabel = expression.name || expression.id;
          push(
            'warn',
            'PHYSICS_OUTPUT_DRIVEN_BY_EXPRESSION',
            id,
            `${base}.output`,
            `表情「${expressionLabel}」驱动了物理输出参数「${output}」，运行时会被物理输出覆盖`,
          );
        }
      }
    }
    const fields = physicsToFields({
      ...entry,
      inputs,
      output,
    });
    for (const warning of physicsStabilityWarnings(fields)) {
      push('warn', 'PHYSICS_STABILITY', id, base, `物理项「${label}」：${warning}`);
    }
  });

  // 物理链 / 环：某物理项的输入来自另一个物理项的输出
  interface DependencyEdge {
    fromIndex: number;
    toIndex: number;
    parameter: string;
    path: string;
    fromLabel: string;
    toLabel: string;
  }
  const edges: DependencyEdge[] = [];
  const adjacency = new Map<number, number[]>();
  entries.forEach((entry, index) => {
    const inputs = Array.isArray(entry.inputs) ? entry.inputs : [];
    inputs.forEach((input, inputIndex) => {
      const parameter =
        input && typeof input.parameter === 'string' ? input.parameter.trim() : '';
      const owner = outputs.get(parameter);
      if (owner === undefined || owner === index) return;
      edges.push({
        fromIndex: owner,
        toIndex: index,
        parameter,
        path: `physics[${index}].inputs[${inputIndex}].parameter`,
        fromLabel: entryLabel(entries[owner] ?? ({} as CharacterPhysicsEntry), owner),
        toLabel: entryLabel(entry, index),
      });
      const list = adjacency.get(owner);
      if (list) list.push(index);
      else adjacency.set(owner, [index]);
    });
  });
  const reaches = (start: number, target: number): boolean => {
    if (start === target) return true;
    const visited = new Set<number>();
    const stack = [start];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || visited.has(current)) continue;
      visited.add(current);
      const next = adjacency.get(current);
      if (!next) continue;
      for (const node of next) {
        if (node === target) return true;
        if (!visited.has(node)) stack.push(node);
      }
    }
    return false;
  };
  for (const edge of edges) {
    const inCycle = reaches(edge.toIndex, edge.fromIndex);
    const id = entries[edge.toIndex]?.id || `physics_${edge.toIndex}`;
    if (inCycle) {
      push(
        'error',
        'PHYSICS_CYCLE',
        id,
        edge.path,
        `物理项「${edge.toLabel}」的输入「${edge.parameter}」来自物理项「${edge.fromLabel}」的输出，形成物理环`,
      );
    } else {
      push(
        'error',
        'PHYSICS_CHAIN',
        id,
        edge.path,
        `物理项「${edge.toLabel}」的输入「${edge.parameter}」来自物理项「${edge.fromLabel}」的输出，形成物理链（物理输出不能再作为任何物理项的输入）`,
      );
    }
  }

  return issues;
}

/**
 * 需要叠加到编辑器问题面板（validateCharacterModelProject）的物理冲突：
 * core validateCharacterModel 已覆盖输出/输入/权重/链/环/非对称/Motion 驱动，
 * 这里仅返回 core 未覆盖的 Expression 驱动与稳定性警告。
 */
export function collectEditorPhysicsPanelIssues(
  document: CharacterModelDocument,
): PhysicsConflictIssue[] {
  return analyzePhysicsConflicts(document).filter(
    (issue) =>
      issue.code === 'PHYSICS_OUTPUT_DRIVEN_BY_EXPRESSION' ||
      issue.code === 'PHYSICS_STABILITY',
  );
}

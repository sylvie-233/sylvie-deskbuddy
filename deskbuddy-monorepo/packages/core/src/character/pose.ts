import type {
  CharacterArtMesh,
  CharacterDeformer,
  CharacterModelDocument,
  CharacterParameterDef,
  CharacterRotationDeformer,
  CharacterWarpDeformer,
} from '@deskbuddy/types';
import {
  compileKeyformGrid,
  interpolateNumberArrays,
  sampleKeyformWeights,
  type CompiledKeyformGrid,
} from './keyform';

export interface CompiledArtMesh {
  mesh: CharacterArtMesh;
  vertexCount: number;
  baseVertices: Float64Array;
  keyformVertices: Float64Array[];
  keyformGrid: CompiledKeyformGrid | null;
  /** 父变形器链（由内到外：最近父级 → 根）在 compiled.deformers 中的下标 */
  deformerChain: number[];
}

export interface CompiledWarpDeformer {
  type: 'warp';
  deformer: CharacterWarpDeformer;
  controlCount: number;
  basePoints: Float64Array;
  keyformPoints: Float64Array[];
  keyformGrid: CompiledKeyformGrid | null;
  parentIndex: number | null;
}

export interface CompiledRotationDeformer {
  type: 'rotation';
  deformer: CharacterRotationDeformer;
  restTransform: [number, number, number, number, number];
  keyformTransforms: Float64Array[];
  keyformGrid: CompiledKeyformGrid | null;
  parentIndex: number | null;
}

export type CompiledDeformer = CompiledWarpDeformer | CompiledRotationDeformer;

export interface CompiledCharacterModel {
  document: CharacterModelDocument;
  parameters: Map<string, CharacterParameterDef>;
  parameterDefaults: Record<string, number>;
  deformers: CompiledDeformer[];
  deformerIndexById: Map<string, number>;
  /** 按 zIndex 升序（同 zIndex 保持文档顺序） */
  meshes: CompiledArtMesh[];
  meshById: Map<string, CompiledArtMesh>;
}

export interface PoseBuffers {
  /** 与 compiled.deformers 一一对应：warp 为控制点，rotation 为 [x,y,rotation,scaleX,scaleY] */
  deformerPoses: Float64Array[];
  /** 与 compiled.meshes 一一对应：模型设计坐标（y 向上）的最终顶点 */
  meshVertices: Float64Array[];
}

export interface CharacterPoseResult {
  buffers: PoseBuffers;
  deformerPoses: Float64Array[];
  meshVertices: Float64Array[];
}

function toFloat64(values: readonly number[] | undefined, fallbackLength = 0): Float64Array {
  if (values && values.length > 0) return Float64Array.from(values);
  return new Float64Array(fallbackLength);
}

/** 无 bindings 的 RotationDeformer 静止变换五元组 [x, y, rotation, scaleX, scaleY] */
export function resolveRotationTuple(transform: {
  x?: number;
  y?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
} | undefined): [number, number, number, number, number] {
  return [
    transform?.x ?? 0,
    transform?.y ?? 0,
    transform?.rotation ?? 0,
    transform?.scaleX ?? 1,
    transform?.scaleY ?? 1,
  ];
}

function compileDeformer(
  deformer: CharacterDeformer,
  deformerIndexById: ReadonlyMap<string, number>,
): CompiledDeformer {
  const parentIndex = deformer.parent !== null ? deformerIndexById.get(deformer.parent) ?? null : null;
  const hasBindings = (deformer.bindings?.length ?? 0) > 0;
  if (deformer.type === 'warp') {
    const controlCount = deformer.cols * deformer.rows;
    const keyforms = deformer.keyforms ?? [];
    const keyformPoints = keyforms.map((keyform) => toFloat64(keyform.points, controlCount * 2));
    // 静态规则网格：无 keyforms 时作为基准
    const basePoints = new Float64Array(controlCount * 2);
    for (let row = 0; row < deformer.rows; row += 1) {
      for (let col = 0; col < deformer.cols; col += 1) {
        const index = (row * deformer.cols + col) * 2;
        basePoints[index] = deformer.bounds.x + (deformer.bounds.width * col) / Math.max(1, deformer.cols - 1);
        basePoints[index + 1] = deformer.bounds.y + (deformer.bounds.height * row) / Math.max(1, deformer.rows - 1);
      }
    }
    return {
      type: 'warp',
      deformer,
      controlCount,
      basePoints,
      keyformPoints,
      keyformGrid: hasBindings ? compileKeyformGrid(deformer.bindings ?? [], keyforms) : null,
      parentIndex,
    };
  }
  const restTransform = resolveRotationTuple(deformer.restTransform);
  const keyforms = deformer.keyforms ?? [];
  // 缺省字段按 keyform.transform 优先，其次 restTransform
  const keyformTransforms = keyforms.map((keyform) =>
    Float64Array.from([
      keyform.transform.x ?? restTransform[0],
      keyform.transform.y ?? restTransform[1],
      keyform.transform.rotation ?? restTransform[2],
      keyform.transform.scaleX ?? restTransform[3],
      keyform.transform.scaleY ?? restTransform[4],
    ]),
  );
  return {
    type: 'rotation',
    deformer,
    restTransform,
    keyformTransforms,
    keyformGrid: hasBindings ? compileKeyformGrid(deformer.bindings ?? [], keyforms) : null,
    parentIndex,
  };
}

/** 编译并预分配模型，供每帧姿态求值复用 */
export function compileCharacterModel(document: CharacterModelDocument): CompiledCharacterModel {
  const parameters = new Map<string, CharacterParameterDef>();
  const parameterDefaults: Record<string, number> = {};
  for (const parameter of document.parameters) {
    parameters.set(parameter.id, parameter);
    parameterDefaults[parameter.id] = parameter.default;
  }

  const deformerIndexById = new Map<string, number>();
  document.deformers.forEach((deformer, index) => {
    deformerIndexById.set(deformer.id, index);
  });
  const deformers = document.deformers.map((deformer) => compileDeformer(deformer, deformerIndexById));

  const ordered = document.artMeshes
    .map((mesh, index) => ({ mesh, index }))
    .sort((a, b) => a.mesh.zIndex - b.mesh.zIndex || a.index - b.index);

  const meshes: CompiledArtMesh[] = ordered.map(({ mesh }) => {
    const hasBindings = (mesh.bindings?.length ?? 0) > 0;
    const keyforms = mesh.keyforms ?? [];
    const baseVertices = toFloat64(mesh.vertices);
    const vertexCount = Math.floor(baseVertices.length / 2);
    const keyformVertices = keyforms.map((keyform) => toFloat64(keyform.vertices, baseVertices.length));
    const deformerChain: number[] = [];
    const visited = new Set<number>();
    let current: number | null = mesh.parent !== null ? deformerIndexById.get(mesh.parent) ?? null : null;
    while (current !== null && !visited.has(current)) {
      visited.add(current);
      deformerChain.push(current);
      current = deformers[current]?.parentIndex ?? null;
    }
    return {
      mesh,
      vertexCount,
      baseVertices,
      keyformVertices,
      keyformGrid: hasBindings ? compileKeyformGrid(mesh.bindings ?? [], keyforms) : null,
      deformerChain,
    };
  });

  return {
    document,
    parameters,
    parameterDefaults,
    deformers,
    deformerIndexById,
    meshes,
    meshById: new Map(meshes.map((mesh) => [mesh.mesh.id, mesh])),
  };
}

export function createPoseBuffers(compiled: CompiledCharacterModel): PoseBuffers {
  const deformerPoses = compiled.deformers.map((deformer) =>
    deformer.type === 'warp'
      ? new Float64Array(deformer.controlCount * 2)
      : new Float64Array(5),
  );
  const meshVertices = compiled.meshes.map((mesh) => new Float64Array(mesh.baseVertices.length));
  return { deformerPoses, meshVertices };
}

function interpolateDeformerPose(
  compiled: CompiledDeformer,
  parameters: Readonly<Record<string, number>>,
  defaults: Readonly<Record<string, number>>,
  out: Float64Array,
): void {
  const grid = compiled.keyformGrid;
  if (!grid) {
    if (compiled.type === 'warp') {
      out.set(compiled.basePoints.subarray(0, out.length));
    } else {
      out.set(compiled.restTransform);
    }
    return;
  }
  const corners = sampleKeyformWeights(grid, parameters, defaults);
  if (compiled.type === 'warp') {
    const ok = interpolateNumberArrays(out, corners, (index) => compiled.keyformPoints[index]);
    if (!ok) out.set(compiled.basePoints.subarray(0, out.length));
    return;
  }
  out.fill(0);
  let totalWeight = 0;
  for (const corner of corners) {
    const source = compiled.keyformTransforms[corner.keyformIndex];
    if (!source || source.length !== 5) continue;
    totalWeight += corner.weight;
    for (let i = 0; i < 5; i += 1) {
      out[i] = (out[i] ?? 0) + corner.weight * (source[i] ?? 0);
    }
  }
  if (totalWeight <= 1e-12) {
    out.set(compiled.restTransform);
    return;
  }
  if (Math.abs(totalWeight - 1) > 1e-9) {
    for (let i = 0; i < 5; i += 1) out[i] = (out[i] ?? 0) / totalWeight;
  }
}

function interpolateMeshVertices(
  mesh: CompiledArtMesh,
  parameters: Readonly<Record<string, number>>,
  defaults: Readonly<Record<string, number>>,
  out: Float64Array,
): void {
  const grid = mesh.keyformGrid;
  if (!grid) {
    out.set(mesh.baseVertices.subarray(0, out.length));
    return;
  }
  const corners = sampleKeyformWeights(grid, parameters, defaults);
  const ok = interpolateNumberArrays(out, corners, (index) => mesh.keyformVertices[index]);
  if (!ok) out.set(mesh.baseVertices.subarray(0, out.length));
}

export interface MappedPoint {
  x: number;
  y: number;
}

/**
 * 将输入空间中的点通过单个变形器的当前姿态映射到父级静止空间。
 * warp：bounds 内归一化后双线性插值；rotation：y-up 逆时针仿射。
 */
export function mapPointThroughDeformer(
  compiled: CompiledDeformer,
  pose: Float64Array,
  x: number,
  y: number,
): MappedPoint {
  if (compiled.type === 'warp') {
    const { bounds, cols, rows } = compiled.deformer;
    const u = Math.min(1, Math.max(0, (x - bounds.x) / bounds.width));
    const v = Math.min(1, Math.max(0, (y - bounds.y) / bounds.height));
    const gridX = u * (cols - 1);
    const gridY = v * (rows - 1);
    const col0 = Math.min(cols - 2, Math.floor(gridX));
    const row0 = Math.min(rows - 2, Math.floor(gridY));
    const fx = gridX - col0;
    const fy = gridY - row0;
    const i00 = (row0 * cols + col0) * 2;
    const i10 = (row0 * cols + col0 + 1) * 2;
    const i01 = ((row0 + 1) * cols + col0) * 2;
    const i11 = ((row0 + 1) * cols + col0 + 1) * 2;
    const x00 = pose[i00] ?? 0;
    const y00 = pose[i00 + 1] ?? 0;
    const x10 = pose[i10] ?? 0;
    const y10 = pose[i10 + 1] ?? 0;
    const x01 = pose[i01] ?? 0;
    const y01 = pose[i01 + 1] ?? 0;
    const x11 = pose[i11] ?? 0;
    const y11 = pose[i11 + 1] ?? 0;
    const topX = x00 + (x10 - x00) * fx;
    const topY = y00 + (y10 - y00) * fx;
    const bottomX = x01 + (x11 - x01) * fx;
    const bottomY = y01 + (y11 - y01) * fx;
    return {
      x: topX + (bottomX - topX) * fy,
      y: topY + (bottomY - topY) * fy,
    };
  }
  const { pivot } = compiled.deformer;
  const tx = pose[0] ?? 0;
  const ty = pose[1] ?? 0;
  const rotation = pose[2] ?? 0;
  const scaleX = pose[3] ?? 1;
  const scaleY = pose[4] ?? 1;
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const localX = scaleX * (x - pivot.x);
  const localY = scaleY * (y - pivot.y);
  return {
    x: pivot.x + tx + cos * localX - sin * localY,
    y: pivot.y + ty + sin * localX + cos * localY,
  };
}

/**
 * 求值当前参数下的全部变形器姿态与 ArtMesh 最终顶点（模型设计坐标 y 向上）。
 * 结果写入并返回 buffers；传入已有 buffers 可避免每帧分配。
 */
export function evaluateCharacterPose(
  compiled: CompiledCharacterModel,
  parameters: Readonly<Record<string, number>>,
  buffers?: PoseBuffers,
): CharacterPoseResult {
  const target = buffers ?? createPoseBuffers(compiled);
  const defaults = compiled.parameterDefaults;

  for (let i = 0; i < compiled.deformers.length; i += 1) {
    const deformer = compiled.deformers[i];
    const out = target.deformerPoses[i];
    if (!deformer || !out) continue;
    interpolateDeformerPose(deformer, parameters, defaults, out);
  }

  for (let m = 0; m < compiled.meshes.length; m += 1) {
    const mesh = compiled.meshes[m];
    const out = target.meshVertices[m];
    if (!mesh || !out) continue;
    interpolateMeshVertices(mesh, parameters, defaults, out);
    for (const deformerIndex of mesh.deformerChain) {
      const deformer = compiled.deformers[deformerIndex];
      const pose = target.deformerPoses[deformerIndex];
      if (!deformer || !pose) continue;
      for (let v = 0; v < mesh.vertexCount; v += 1) {
        const index = v * 2;
        const mapped = mapPointThroughDeformer(deformer, pose, out[index] ?? 0, out[index + 1] ?? 0);
        out[index] = mapped.x;
        out[index + 1] = mapped.y;
      }
    }
  }

  return { buffers: target, deformerPoses: target.deformerPoses, meshVertices: target.meshVertices };
}

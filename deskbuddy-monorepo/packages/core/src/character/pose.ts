import type {
  CharacterArtMesh,
  CharacterDeformer,
  CharacterLayerGroup,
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
  /** 最终渲染顺序下标（含图层组展开；0 最底层） */
  renderOrder: number;
  /** 图层组透明度链乘积（与 mesh.opacity 相乘；无分组为 1） */
  groupOpacity: number;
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
  /** 最终渲染顺序（含图层组父子层级展开；无分组时按 zIndex 升序、同 zIndex 保持文档顺序） */
  meshes: CompiledArtMesh[];
  meshById: Map<string, CompiledArtMesh>;
  /** 图层组（缺省为空数组） */
  layerGroups: CharacterLayerGroup[];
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

  const layerGroups = document.layerGroups ?? [];
  const ordered = orderArtMeshes(document.artMeshes, layerGroups);

  const meshes: CompiledArtMesh[] = ordered.map(({ mesh }, renderOrder) => {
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
      renderOrder,
      groupOpacity: resolveLayerGroupOpacity(mesh.group, layerGroups),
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
    layerGroups,
  };
}

interface LayerOrderNode {
  kind: 'group' | 'mesh';
  zIndex: number;
  order: number;
  children: LayerOrderNode[];
  entry?: { mesh: CharacterArtMesh; index: number };
}

/** 沿图层组父链计算组透明度乘积（缺省/无效组按 1；环防护） */
export function resolveLayerGroupOpacity(
  groupId: string | null | undefined,
  layerGroups: readonly CharacterLayerGroup[],
): number {
  if (!groupId) return 1;
  const byId = new Map(layerGroups.map((group) => [group.id, group]));
  let opacity = 1;
  let cursor: string | null | undefined = groupId;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const group = byId.get(cursor);
    if (!group) break;
    const value = Number.isFinite(group.opacity) ? Math.max(0, Math.min(1, group.opacity)) : 1;
    opacity *= value;
    cursor = group.parent;
  }
  return opacity;
}

/**
 * 按图层组父子层级展开 ArtMesh 渲染顺序：
 * - 顶层容器包含顶层图层组与未分组网格，按 zIndex 升序；
 * - 图层组内部包含子图层组与归属网格，按 zIndex 升序；
 * - 同 zIndex 时图层组在前，再按声明顺序（组顺序、网格顺序）；
 * - 先序展开到网格，得到从底到顶的绘制顺序。
 */
export function orderArtMeshes(
  artMeshes: readonly CharacterArtMesh[],
  layerGroups: readonly CharacterLayerGroup[],
): { mesh: CharacterArtMesh; index: number }[] {
  if (layerGroups.length === 0) {
    return artMeshes
      .map((mesh, index) => ({ mesh, index }))
      .sort((a, b) => a.mesh.zIndex - b.mesh.zIndex || a.index - b.index);
  }
  const groupById = new Map(layerGroups.map((group) => [group.id, group]));
  // 计算有效父组（缺省/不存在/自身/成环 → 顶层）
  const parentById = new Map<string, string | null>();
  for (const group of layerGroups) {
    let parent: string | null =
      group.parent && groupById.has(group.parent) && group.parent !== group.id ? group.parent : null;
    if (parent) {
      const visited = new Set<string>([group.id]);
      let cursor: string | null = parent;
      while (cursor) {
        if (visited.has(cursor)) {
          parent = null;
          break;
        }
        visited.add(cursor);
        const next = groupById.get(cursor);
        cursor = next && next.parent && groupById.has(next.parent) && next.parent !== next.id ? next.parent : null;
      }
    }
    parentById.set(group.id, parent);
  }

  const groupNodes = new Map<string, LayerOrderNode>();
  const rootNodes: LayerOrderNode[] = [];
  layerGroups.forEach((group, index) => {
    groupNodes.set(group.id, {
      kind: 'group',
      zIndex: group.zIndex,
      order: index,
      children: [],
    });
  });
  layerGroups.forEach((group) => {
    const node = groupNodes.get(group.id);
    if (!node) return;
    const parentId = parentById.get(group.id) ?? null;
    const parentNode = parentId ? groupNodes.get(parentId) : undefined;
    if (parentNode) parentNode.children.push(node);
    else rootNodes.push(node);
  });
  artMeshes.forEach((mesh, index) => {
    const node: LayerOrderNode = {
      kind: 'mesh',
      zIndex: mesh.zIndex,
      order: layerGroups.length + index,
      children: [],
      entry: { mesh, index },
    };
    const groupNode = mesh.group ? groupNodes.get(mesh.group) : undefined;
    if (groupNode) groupNode.children.push(node);
    else rootNodes.push(node);
  });

  const compare = (left: LayerOrderNode, right: LayerOrderNode): number =>
    left.zIndex - right.zIndex || left.order - right.order;
  const ordered: { mesh: CharacterArtMesh; index: number }[] = [];
  const seen = new Set<number>();
  const visit = (nodes: LayerOrderNode[]): void => {
    nodes.sort(compare);
    for (const node of nodes) {
      if (node.kind === 'mesh') {
        if (node.entry && !seen.has(node.entry.index)) {
          seen.add(node.entry.index);
          ordered.push(node.entry);
        }
      } else {
        visit(node.children);
      }
    }
  };
  visit(rootNodes);
  // 兜底：异常数据（未挂接节点）也不丢网格
  if (ordered.length < artMeshes.length) {
    const rest = artMeshes
      .map((mesh, index) => ({ mesh, index }))
      .filter((item) => !seen.has(item.index))
      .sort((a, b) => a.mesh.zIndex - b.mesh.zIndex || a.index - b.index);
    ordered.push(...rest);
  }
  return ordered;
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

/** 返回变形器祖先下标链（由近到远：父级 → 根），带环保护 */
export function getDeformerAncestorIndices(
  compiled: CompiledCharacterModel,
  deformerIndex: number,
): number[] {
  const chain: number[] = [];
  const visited = new Set<number>();
  let current: number | null = compiled.deformers[deformerIndex]?.parentIndex ?? null;
  while (current !== null && !visited.has(current)) {
    visited.add(current);
    chain.push(current);
    current = compiled.deformers[current]?.parentIndex ?? null;
  }
  return chain;
}

/** 将点沿下标链（由内到外）依次通过对应变形器的当前姿态映射 */
export function mapPointThroughDeformerChain(
  compiled: CompiledCharacterModel,
  pose: { deformerPoses: readonly Float64Array[] },
  indices: readonly number[],
  x: number,
  y: number,
): MappedPoint {
  let point: MappedPoint = { x, y };
  for (const index of indices) {
    const deformer = compiled.deformers[index];
    const deformerPose = pose.deformerPoses[index];
    if (!deformer || !deformerPose) continue;
    point = mapPointThroughDeformer(deformer, deformerPose, point.x, point.y);
  }
  return point;
}

function invertWarpPoint(
  compiled: CompiledWarpDeformer,
  pose: Float64Array,
  x: number,
  y: number,
  guess: MappedPoint,
): MappedPoint | null {
  const { bounds } = compiled.deformer;
  if (!(bounds.width > 0) || !(bounds.height > 0)) return null;
  const forward = (px: number, py: number): MappedPoint =>
    mapPointThroughDeformer(compiled, pose, px, py);
  let current: MappedPoint = { x: guess.x, y: guess.y };
  const epsilon = 1e-4;
  for (let iteration = 0; iteration < 24; iteration += 1) {
    const mapped = forward(current.x, current.y);
    const rx = mapped.x - x;
    const ry = mapped.y - y;
    if (Math.hypot(rx, ry) <= 1e-6) return current;
    const dxPoint = forward(current.x + epsilon, current.y);
    const dyPoint = forward(current.x, current.y + epsilon);
    const j00 = (dxPoint.x - mapped.x) / epsilon;
    const j10 = (dxPoint.y - mapped.y) / epsilon;
    const j01 = (dyPoint.x - mapped.x) / epsilon;
    const j11 = (dyPoint.y - mapped.y) / epsilon;
    const det = j00 * j11 - j01 * j10;
    if (Math.abs(det) < 1e-12) break;
    const stepX = (j11 * rx - j01 * ry) / det;
    const stepY = (-j10 * rx + j00 * ry) / det;
    current = { x: current.x - stepX, y: current.y - stepY };
    if (!Number.isFinite(current.x) || !Number.isFinite(current.y)) return null;
    const u = (current.x - bounds.x) / bounds.width;
    const v = (current.y - bounds.y) / bounds.height;
    if (u < -4 || u > 5 || v < -4 || v > 5) return null;
  }
  const finalMapped = forward(current.x, current.y);
  return Math.hypot(finalMapped.x - x, finalMapped.y - y) <= 1e-4 ? current : null;
}

/**
 * 求单个变形器映射的逆：给定映射后的点，求输入空间（父级静止空间）中的点。
 * rotation 解析求逆；warp 使用牛顿迭代数值求逆（guess 为初始猜测，建议传入当前未变形点）。
 * 超出变形域或不可逆时返回 null。
 */
export function invertPointThroughDeformer(
  compiled: CompiledDeformer,
  pose: Float64Array,
  x: number,
  y: number,
  guess?: MappedPoint,
): MappedPoint | null {
  if (compiled.type === 'warp') {
    const fallbackGuess = guess ?? { x, y };
    return invertWarpPoint(compiled, pose, x, y, fallbackGuess);
  }
  const { pivot } = compiled.deformer;
  const tx = pose[0] ?? 0;
  const ty = pose[1] ?? 0;
  const rotation = pose[2] ?? 0;
  const scaleX = pose[3] ?? 1;
  const scaleY = pose[4] ?? 1;
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || Math.abs(scaleX) < 1e-9 || Math.abs(scaleY) < 1e-9) {
    return null;
  }
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = x - pivot.x - tx;
  const dy = y - pivot.y - ty;
  const rotatedX = cos * dx + sin * dy;
  const rotatedY = -sin * dx + cos * dy;
  return {
    x: pivot.x + rotatedX / scaleX,
    y: pivot.y + rotatedY / scaleY,
  };
}

/** 沿下标链（由内到外）逆序逐级求逆；guess 为最内层输入空间的初始猜测 */
export function invertPointThroughDeformerChain(
  compiled: CompiledCharacterModel,
  pose: { deformerPoses: readonly Float64Array[] },
  indices: readonly number[],
  x: number,
  y: number,
  guess?: MappedPoint,
): MappedPoint | null {
  let point: MappedPoint = { x, y };
  let localGuess = guess;
  for (let cursor = indices.length - 1; cursor >= 0; cursor -= 1) {
    const index = indices[cursor];
    if (index === undefined) continue;
    const deformer = compiled.deformers[index];
    const deformerPose = pose.deformerPoses[index];
    if (!deformer || !deformerPose) continue;
    const inverted = invertPointThroughDeformer(deformer, deformerPose, point.x, point.y, localGuess);
    if (!inverted) return null;
    point = inverted;
    localGuess = undefined;
  }
  return point;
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

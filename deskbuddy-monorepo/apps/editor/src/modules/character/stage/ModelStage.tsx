'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type {
  CharacterModelDocument,
  CharacterMotion,
  CharacterRotationDeformer,
  CharacterWarpBounds,
} from '@deskbuddy/types';
import {
  PhysicsSimulator,
  SpeakingMouthState,
  compileCharacterModel,
  createPoseBuffers,
  getDeformerAncestorIndices,
  invertPointThroughDeformerChain,
  mapPointThroughDeformer,
  mapPointThroughDeformerChain,
  type AutoBlinkState,
  type CharacterParameterLayerSnapshot,
  type CharacterPoseResult,
  type CompiledCharacterModel,
  type PhysicsSimulatorSnapshot,
  type PoseBuffers,
} from '@deskbuddy/core';
import {
  type CharacterPreviewPlayer,
  clampCharacterViewZoom,
  clampPreviewSpeechSpeed,
  composeManualPreview,
  computeCharacterViewTransform,
  createPreviewBlinkState,
  createPreviewPlayer,
  evaluatePreviewPose,
  getDeformerDescendantIds,
  getDeformerImpactedMeshIds,
  modelToScreen,
  resolveActionExpressionAt,
  resolveRotationKeyformTransform,
  resolveRotationRest,
  screenToModel,
  type CharacterViewTransform,
  type ManualPreviewComposeOptions,
  type PreviewDebugSnapshot,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';
import { decodeImage } from '../../sprite/importImages';
import { MeshPreviewRenderer } from './MeshPreviewRenderer';

export interface StageVertexMove {
  index: number;
  x: number;
  y: number;
}

export interface ModelStageProps {
  /** 顶点/变形器拖拽开始前调用（用于开启历史事务） */
  onBeginEdit?: () => void;
  /** 创建 Warp 变形器（模型坐标矩形） */
  onCreateWarp?: (bounds: CharacterWarpBounds) => void;
  /** 创建 Rotation 变形器（模型坐标枢轴） */
  onCreateRotation?: (pivot: { x: number; y: number }) => void;
  /** 拖拽 ArtMesh 顶点（x/y 位于 ArtMesh 局部网格空间） */
  onVerticesMove?: (meshId: string, moves: StageVertexMove[], phase: 'move' | 'end') => void;
  /** 拖拽 Warp 变形器控制点（x/y 位于变形器父级静止空间） */
  onDeformerControlMove?: (
    deformerId: string,
    controlIndex: number,
    x: number,
    y: number,
    phase: 'move' | 'end',
  ) => void;
  /** 拖拽 Rotation 变形器枢轴（x/y 位于变形器父级静止空间） */
  onDeformerPivotMove?: (
    deformerId: string,
    x: number,
    y: number,
    phase: 'move' | 'end',
  ) => void;
  /** 拖拽 Rotation 旋转手柄（绝对旋转角度，度，y-up 逆时针为正） */
  onDeformerRotateMove?: (
    deformerId: string,
    rotation: number,
    phase: 'move' | 'end',
  ) => void;
  /** 在 ArtMesh 上新增顶点（x/y 位于 ArtMesh 局部网格空间） */
  onAddVertex?: (meshId: string, x: number, y: number) => void;
}

interface InteractionState {
  kind:
    | 'pan'
    | 'vertices'
    | 'deformer'
    | 'deformerPivot'
    | 'deformerRotate'
    | 'rubber'
    | 'vertexBox';
  lastX: number;
  lastY: number;
  startModelX: number;
  startModelY: number;
  meshId?: string;
  deformerId?: string;
  controlIndex?: number;
  /** 顶点拖拽：起始顶点位置（ArtMesh 局部空间）与指针起始/最近局部坐标 */
  starts?: StageVertexMove[];
  currentMoves?: StageVertexMove[];
  startLocalPointerX?: number;
  startLocalPointerY?: number;
  lastLocalPointerX?: number;
  lastLocalPointerY?: number;
  lastModelX?: number;
  lastModelY?: number;
  /** Rotation 拖拽起始角度（父级静止空间，弧度）与基准旋转值 */
  startAngleLocal?: number;
  baseRotation?: number;
  lastRotation?: number;
  rubberRect?: CharacterWarpBounds | null;
}

interface StageFrame {
  pose: CharacterPoseResult;
  compiled: CompiledCharacterModel;
  transform: CharacterViewTransform;
}

interface PlaybackHandle {
  player: CharacterPreviewPlayer;
  mode: 'idle' | 'motion';
  motionId: string | null;
}

const VERTEX_HIT_RADIUS = 11;
const DEFORMER_HIT_RADIUS = 12;
const MIN_WARP_SIZE = 4;

/** 当前关键形编辑目标若指向该 ArtMesh 且下标有效则返回下标 */
function activeMeshKeyformIndex(meshId: string, keyformCount: number): number | undefined {
  const active = useCharacterUiStore.getState().activeKeyform;
  if (!active || active.targetKind !== 'mesh' || active.targetId !== meshId) return undefined;
  if (active.index < 0 || active.index >= keyformCount) return undefined;
  return active.index;
}

/** 获取编辑中的 ArtMesh 局部顶点（指定关键形，否则静止 baseVertices） */
function meshLocalVertices(
  compiled: CompiledCharacterModel,
  meshId: string,
  keyformIndex?: number,
): Float64Array | null {
  const compiledMesh = compiled.meshById.get(meshId);
  if (!compiledMesh) return null;
  if (keyformIndex !== undefined) {
    const keyform = compiledMesh.keyformVertices[keyformIndex];
    if (keyform && keyform.length >= compiledMesh.baseVertices.length) return keyform;
  }
  return compiledMesh.baseVertices;
}

/** 将模型根空间点逆变换到 ArtMesh 局部空间（经父变形器链；无父级时恒等） */
function rootToMeshLocalPoint(
  frame: { compiled: CompiledCharacterModel; pose: CharacterPoseResult },
  meshId: string,
  x: number,
  y: number,
  guess?: { x: number; y: number },
): { x: number; y: number } | null {
  const compiledMesh = frame.compiled.meshById.get(meshId);
  if (!compiledMesh) return null;
  if (compiledMesh.deformerChain.length === 0) return { x, y };
  return invertPointThroughDeformerChain(
    frame.compiled,
    frame.pose,
    compiledMesh.deformerChain,
    x,
    y,
    guess,
  );
}

function sameId(a: string | null, b: string | null): boolean {
  return a === b;
}

function pointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function findMeshAtPoint(
  compiled: CompiledCharacterModel,
  pose: CharacterPoseResult,
  transform: CharacterViewTransform,
  screenX: number,
  screenY: number,
  hiddenMeshIds: ReadonlySet<string>,
): string | null {
  for (let index = compiled.meshes.length - 1; index >= 0; index -= 1) {
    const compiledMesh = compiled.meshes[index];
    if (!compiledMesh) continue;
    const mesh = compiledMesh.mesh;
    if (hiddenMeshIds.has(mesh.id)) continue;
    const vertices = pose.meshVertices[index];
    if (!vertices) continue;
    const indices = mesh.indices;
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const i0 = (indices[t] ?? 0) * 2;
      const i1 = (indices[t + 1] ?? 0) * 2;
      const i2 = (indices[t + 2] ?? 0) * 2;
      const p0 = modelToScreen(transform, vertices[i0] ?? 0, vertices[i0 + 1] ?? 0);
      const p1 = modelToScreen(transform, vertices[i1] ?? 0, vertices[i1 + 1] ?? 0);
      const p2 = modelToScreen(transform, vertices[i2] ?? 0, vertices[i2 + 1] ?? 0);
      if (pointInTriangle(screenX, screenY, p0.x, p0.y, p1.x, p1.y, p2.x, p2.y)) {
        return mesh.id;
      }
    }
  }
  return null;
}

function findNearestVertex(
  compiled: CompiledCharacterModel,
  pose: CharacterPoseResult,
  transform: CharacterViewTransform,
  meshId: string,
  screenX: number,
  screenY: number,
  radius = VERTEX_HIT_RADIUS,
): number | null {
  const index = compiled.meshes.findIndex((item) => item.mesh.id === meshId);
  const vertices = index >= 0 ? pose.meshVertices[index] : undefined;
  if (index < 0 || !vertices) return null;
  let best: number | null = null;
  let bestDistance = radius;
  const count = Math.floor(vertices.length / 2);
  for (let v = 0; v < count; v += 1) {
    const point = modelToScreen(transform, vertices[v * 2] ?? 0, vertices[v * 2 + 1] ?? 0);
    const distance = Math.hypot(point.x - screenX, point.y - screenY);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = v;
    }
  }
  return best;
}

function findDeformerControl(
  compiled: CompiledCharacterModel,
  pose: CharacterPoseResult,
  transform: CharacterViewTransform,
  deformerId: string,
  screenX: number,
  screenY: number,
  radius = DEFORMER_HIT_RADIUS,
): number | null {
  const index = compiled.deformers.findIndex((item) => item.deformer.id === deformerId);
  const compiledDeformer = index >= 0 ? compiled.deformers[index] : undefined;
  const points = index >= 0 ? pose.deformerPoses[index] : undefined;
  if (!compiledDeformer || compiledDeformer.type !== 'warp' || !points) return null;
  const ancestorChain = getDeformerAncestorIndices(compiled, index);
  let best: number | null = null;
  let bestDistance = radius;
  for (let c = 0; c < compiledDeformer.controlCount; c += 1) {
    const mapped = mapPointThroughDeformerChain(
      compiled,
      pose,
      ancestorChain,
      points[c * 2] ?? 0,
      points[c * 2 + 1] ?? 0,
    );
    const point = modelToScreen(transform, mapped.x, mapped.y);
    const distance = Math.hypot(point.x - screenX, point.y - screenY);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = c;
    }
  }
  return best;
}

const ROTATION_HANDLE_SCREEN_LENGTH = 28;

function findRotationHandle(
  compiled: CompiledCharacterModel,
  pose: CharacterPoseResult,
  transform: CharacterViewTransform,
  deformerId: string,
  screenX: number,
  screenY: number,
  radius = DEFORMER_HIT_RADIUS,
): 'pivot' | 'handle' | null {
  const index = compiled.deformers.findIndex((item) => item.deformer.id === deformerId);
  const compiledDeformer = index >= 0 ? compiled.deformers[index] : undefined;
  const deformerPose = index >= 0 ? pose.deformerPoses[index] : undefined;
  if (!compiledDeformer || compiledDeformer.type !== 'rotation' || !deformerPose) return null;
  const ancestorChain = getDeformerAncestorIndices(compiled, index);
  const pivotLocal = compiledDeformer.deformer.pivot;
  const pivotShown = mapPointThroughDeformerChain(
    compiled,
    pose,
    ancestorChain,
    pivotLocal.x,
    pivotLocal.y,
  );
  const pivotScreen = modelToScreen(transform, pivotShown.x, pivotShown.y);
  if (Math.hypot(pivotScreen.x - screenX, pivotScreen.y - screenY) <= radius) return 'pivot';
  const handleLength = ROTATION_HANDLE_SCREEN_LENGTH / Math.max(0.01, transform.scale);
  const handleParent = mapPointThroughDeformer(
    compiledDeformer,
    deformerPose,
    pivotLocal.x + handleLength,
    pivotLocal.y,
  );
  const handleShown = mapPointThroughDeformerChain(
    compiled,
    pose,
    ancestorChain,
    handleParent.x,
    handleParent.y,
  );
  const handleScreen = modelToScreen(transform, handleShown.x, handleShown.y);
  if (Math.hypot(handleScreen.x - screenX, handleScreen.y - screenY) <= radius) return 'handle';
  return null;
}

function getBaseRotationForTarget(deformer: CharacterRotationDeformer): number {
  const active = useCharacterUiStore.getState().activeKeyform;
  if (
    active &&
    active.targetKind === 'deformer' &&
    active.targetId === deformer.id &&
    deformer.keyforms &&
    active.index >= 0 &&
    active.index < deformer.keyforms.length
  ) {
    return resolveRotationKeyformTransform(deformer, active.index).rotation;
  }
  return resolveRotationRest(deformer).rotation;
}

function normalizeBounds(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): CharacterWarpBounds {
  const x = Math.min(x0, x1);
  const y = Math.min(y0, y1);
  return { x, y, width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}

function cloneLayerSnapshot(layers: CharacterParameterLayerSnapshot): CharacterParameterLayerSnapshot {
  return {
    base: { ...layers.base },
    idle: { ...layers.idle },
    expression: { ...layers.expression },
    action: { ...layers.action },
    physics: { ...layers.physics },
    mouth: { ...layers.mouth },
    blink: { ...layers.blink },
    final: { ...layers.final },
    clamped: [...layers.clamped],
  };
}

/**
 * 角色模型舞台：WebGL2 实时网格预览 + 手动参数/待机/动作播放 + 视图交互。
 * 图形渲染复用 core 的编译与姿态求值结果（与桌面端同源）。
 */
export default function ModelStage({
  onBeginEdit,
  onCreateWarp,
  onCreateRotation,
  onVerticesMove,
  onDeformerControlMove,
  onDeformerPivotMove,
  onDeformerRotateMove,
  onAddVertex,
}: ModelStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<MeshPreviewRenderer | null>(null);
  const frameRef = useRef<StageFrame | null>(null);
  const interactionRef = useRef<InteractionState | null>(null);
  const playerRef = useRef<PlaybackHandle | null>(null);
  const manualMouthRef = useRef(new SpeakingMouthState());
  const manualBlinkRef = useRef<{ defaults: CharacterModelDocument['defaults']; state: AutoBlinkState } | null>(
    null,
  );
  const physicsSimRef = useRef<{
    parameters: CharacterModelDocument['parameters'];
    physics: CharacterModelDocument['physics'];
    simulator: PhysicsSimulator;
  } | null>(null);
  const lastPhysicsResetRef = useRef(0);
  const lastTimeSyncRef = useRef(0);
  const lastDebugSyncRef = useRef(0);
  const spaceHeldRef = useRef(false);
  const pivotPreviewRef = useRef<{ x: number; y: number } | null>(null);
  const [rendererReady, setRendererReady] = useState(0);
  const [rendererError, setRendererError] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const uploadedNamesRef = useRef<Set<string>>(new Set());

  const document = useEditorStore((state) => state.project.characterModel.document);
  const images = useEditorStore((state) => state.project.characterModel.images);
  const layersMeta = useEditorStore((state) => state.project.characterModel.meta.layers);
  const selection = useEditorStore((state) => state.selection);

  const view = useCharacterUiStore((state) => state.view);
  const showWireframe = useCharacterUiStore((state) => state.showWireframe);
  const showDeformerGrid = useCharacterUiStore((state) => state.showDeformerGrid);
  const selectedVertices = useCharacterUiStore((state) => state.selectedVertices);
  const parameterValues = useCharacterUiStore((state) => state.parameterValues);
  const previewMode = useCharacterUiStore((state) => state.previewMode);
  const activeMotionId = useCharacterUiStore((state) => state.activeMotionId);
  const motionPlaying = useCharacterUiStore((state) => state.motionPlaying);
  const loopPreview = useCharacterUiStore((state) => state.loopPreview);
  const simulateSpeaking = useCharacterUiStore((state) => state.simulateSpeaking);
  const speechSpeed = useCharacterUiStore((state) => state.speechSpeed);
  const showLayerDebug = useCharacterUiStore((state) => state.showLayerDebug);
  const previewExpressionId = useCharacterUiStore((state) => state.previewExpressionId);
  const previewEventNotice = useCharacterUiStore((state) => state.previewEventNotice);
  const tool = useCharacterUiStore((state) => state.tool);
  const resetView = useCharacterUiStore((state) => state.resetView);

  const compiled = useMemo(() => compileCharacterModel(document), [document]);
  const poseBuffersRef = useRef<PoseBuffers | null>(null);
  const poseBuffersModelRef = useRef<CompiledCharacterModel | null>(null);

  const hiddenMeshIds = useMemo(() => {
    const hiddenImages = new Set<string>();
    for (const [name, meta] of Object.entries(layersMeta)) {
      if (meta?.hidden) hiddenImages.add(name);
    }
    const result = new Set<string>();
    for (const mesh of document.artMeshes) {
      if (hiddenImages.has(mesh.image)) result.add(mesh.id);
    }
    return result;
  }, [document.artMeshes, layersMeta]);

  const lockedMeshIds = useMemo(() => {
    const lockedImages = new Set<string>();
    for (const [name, meta] of Object.entries(layersMeta)) {
      if (meta?.locked) lockedImages.add(name);
    }
    const result = new Set<string>();
    for (const mesh of document.artMeshes) {
      if (lockedImages.has(mesh.image)) result.add(mesh.id);
    }
    return result;
  }, [document.artMeshes, layersMeta]);

  const highlightMeshIds = useMemo(() => {
    if (selection.kind !== 'deformer' || !selection.id) return new Set<string>();
    return new Set(getDeformerImpactedMeshIds(document, selection.id));
  }, [document, selection.kind, selection.id]);

  const highlightDeformerIds = useMemo(() => {
    if (selection.kind !== 'deformer' || !selection.id) return new Set<string>();
    return new Set(getDeformerDescendantIds(document, selection.id));
  }, [document, selection.kind, selection.id]);

  const selectedMeshId = selection.kind === 'mesh' ? selection.id : null;
  const selectedDeformerId = selection.kind === 'deformer' ? selection.id : null;

  // 所有最新状态写入 ref，供 rAF 与指针事件使用
  const stateRef = useRef({
    document,
    compiled,
    view,
    showWireframe,
    showDeformerGrid,
    selectedMeshId,
    selectedDeformerId,
    selectedVertices,
    parameterValues,
    previewMode,
    activeMotionId,
    motionPlaying,
    loopPreview,
    simulateSpeaking,
    speechSpeed,
    showLayerDebug,
    previewExpressionId,
    tool,
    hiddenMeshIds,
    lockedMeshIds,
    highlightMeshIds,
    highlightDeformerIds,
    callbacks: {
      onBeginEdit,
      onCreateWarp,
      onCreateRotation,
      onVerticesMove,
      onDeformerControlMove,
      onDeformerPivotMove,
      onDeformerRotateMove,
      onAddVertex,
    },
  });
  stateRef.current = {
    document,
    compiled,
    view,
    showWireframe,
    showDeformerGrid,
    selectedMeshId,
    selectedDeformerId,
    selectedVertices,
    parameterValues,
    previewMode,
    activeMotionId,
    motionPlaying,
    loopPreview,
    simulateSpeaking,
    speechSpeed,
    showLayerDebug,
    previewExpressionId,
    tool,
    hiddenMeshIds,
    lockedMeshIds,
    highlightMeshIds,
    highlightDeformerIds,
    callbacks: {
      onBeginEdit,
      onCreateWarp,
      onCreateRotation,
      onVerticesMove,
      onDeformerControlMove,
      onDeformerPivotMove,
      onDeformerRotateMove,
      onAddVertex,
    },
  };

  const speakingRef = useRef(simulateSpeaking);
  speakingRef.current = simulateSpeaking;
  const speechSpeedRef = useRef(speechSpeed);
  speechSpeedRef.current = speechSpeed;
  const expressionRef = useRef(previewExpressionId);
  expressionRef.current = previewExpressionId;

  // 动作事件提示（特效/表情）自动消失
  useEffect(() => {
    if (!previewEventNotice) return;
    const seq = previewEventNotice.seq;
    const timer = window.setTimeout(() => {
      const ui = useCharacterUiStore.getState();
      if (ui.previewEventNotice?.seq === seq) ui.clearPreviewEventNotice();
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [previewEventNotice]);

  // 初始化解渲染器与尺寸监听
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const renderer = new MeshPreviewRenderer(canvas);
    rendererRef.current = renderer;
    setRendererError(renderer.supported ? null : renderer.error);
    const applySize = (): void => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      renderer.resize(width, height, window.devicePixelRatio || 1);
    };
    applySize();
    setRendererReady((value) => value + 1);

    const observer = new ResizeObserver(() => applySize());
    observer.observe(container);
    return () => {
      observer.disconnect();
      if (rendererRef.current === renderer) rendererRef.current = null;
      renderer.dispose();
    };
  }, []);

  // 解码并上传图层纹理
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !renderer.supported || rendererReady === 0) return;
    let cancelled = false;
    const known = new Set(images.map((image) => image.name));
    for (const image of images) {
      if (renderer.hasImage(image.name)) continue;
      decodeImage(image.dataUrl)
        .then((element) => {
          if (cancelled || rendererRef.current !== renderer) return;
          renderer.setImage(image.name, element);
        })
        .catch(() => {
          if (!cancelled) setImageError(`图层图片「${image.name}」解码失败`);
        });
    }
    for (const uploaded of uploadedNamesRef.current) {
      if (!known.has(uploaded)) renderer.removeImage(uploaded);
    }
    uploadedNamesRef.current = known;
    setImageError(null);
    return () => {
      cancelled = true;
    };
  }, [images, rendererReady]);

  // 播放器生命周期：待机 / 动作播放（手动模式与暂停拖动时不创建）
  useEffect(() => {
    const shouldPlay =
      previewMode === 'idle' ||
      (previewMode === 'motion' && activeMotionId !== null && motionPlaying);
    if (!shouldPlay) {
      playerRef.current = null;
      return;
    }
    const player = createPreviewPlayer(document, {
      speechSpeed: clampPreviewSpeechSpeed(speechSpeedRef.current),
    });
    player.setSpeaking(speakingRef.current);
    if (expressionRef.current) player.setExpression(expressionRef.current);
    if (previewMode === 'motion' && activeMotionId) {
      const ok = player.playMotion(activeMotionId);
      if (!ok) {
        useCharacterUiStore.getState().setMotionPlaying(false);
        playerRef.current = null;
        return;
      }
      playerRef.current = { player, mode: 'motion', motionId: activeMotionId };
    } else {
      playerRef.current = { player, mode: 'idle', motionId: null };
    }
    return () => {
      if (playerRef.current?.player === player) playerRef.current = null;
    };
  }, [document, previewMode, activeMotionId, motionPlaying]);

  // 预览语速实时作用于当前播放器与手动口型
  useEffect(() => {
    const handle = playerRef.current;
    if (!handle) return;
    handle.player.setSpeechSpeed(clampPreviewSpeechSpeed(speechSpeed));
  }, [speechSpeed]);

  // 说话口型与表情切换实时作用于当前播放器
  useEffect(() => {
    const handle = playerRef.current;
    if (!handle) return;
    handle.player.setSpeaking(simulateSpeaking);
    handle.player.setExpression(previewExpressionId);
  }, [simulateSpeaking, previewExpressionId, previewMode, activeMotionId, motionPlaying, rendererReady]);

  // 渲染循环
  useEffect(() => {
    if (rendererReady === 0) return;
    let rafId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const renderer = rendererRef.current;
      if (!renderer || !renderer.supported) return;
      const state = stateRef.current;
      const dt = Math.min(120, Math.max(0, now - last));
      last = now;

      const ensurePoseBuffers = (): PoseBuffers => {
        if (poseBuffersModelRef.current !== state.compiled || !poseBuffersRef.current) {
          poseBuffersModelRef.current = state.compiled;
          poseBuffersRef.current = createPoseBuffers(state.compiled);
        }
        return poseBuffersRef.current;
      };
      const updateManualMouth = (): number | null => {
        if (state.simulateSpeaking) {
          manualMouthRef.current.setSpeaking(true);
          return manualMouthRef.current.update(dt * clampPreviewSpeechSpeed(state.speechSpeed));
        }
        if (manualMouthRef.current.isSpeaking) manualMouthRef.current.setSpeaking(false);
        return null;
      };
      const updateManualBlink = (): { openness: number | null; active: boolean } => {
        const cached = manualBlinkRef.current;
        if (!cached || cached.defaults !== state.document.defaults) {
          manualBlinkRef.current = {
            defaults: state.document.defaults,
            state: createPreviewBlinkState(state.document),
          };
        }
        const blink = manualBlinkRef.current?.state;
        const openness = blink ? blink.update(dt) : null;
        return { openness, active: blink?.blinkActive ?? false };
      };
      // 手动模式物理：按 core PhysicsSimulator 固定步长推进；物理输出层位于动作层之后、口型/眨眼之前
      const composeManualWithPhysics = (
        options: ManualPreviewComposeOptions,
      ): ReturnType<typeof composeManualPreview> => {
        const cached = physicsSimRef.current;
        const simulator =
          cached &&
          cached.parameters === state.document.parameters &&
          cached.physics === state.document.physics
            ? cached.simulator
            : (() => {
                const created = new PhysicsSimulator(
                  state.document.parameters,
                  state.document.physics,
                );
                physicsSimRef.current = {
                  parameters: state.document.parameters,
                  physics: state.document.physics,
                  simulator: created,
                };
                lastPhysicsResetRef.current = useCharacterUiStore.getState().physicsResetNonce;
                return created;
              })();
        if (simulator.entryCount === 0) {
          return composeManualPreview(state.document, state.compiled, state.parameterValues, options);
        }
        const resetNonce = useCharacterUiStore.getState().physicsResetNonce;
        if (resetNonce !== lastPhysicsResetRef.current) {
          lastPhysicsResetRef.current = resetNonce;
          simulator.reset();
        }
        const prePhysics = composeManualPreview(
          state.document,
          state.compiled,
          state.parameterValues,
          {
            expressionId: options.expressionId,
            motionId: options.motionId,
            motionTimeMs: options.motionTimeMs,
          },
        );
        const physicsOutput = simulator.step(dt, prePhysics.parameters);
        return composeManualPreview(state.document, state.compiled, state.parameterValues, {
          ...options,
          physicsOutput,
        });
      };

      let pose: CharacterPoseResult;
      let debugMode: PreviewDebugSnapshot['mode'] = 'manual';
      let debugMotionId: string | null = null;
      let debugTimeMs = 0;
      let debugBlinkActive = false;
      let debugParameters: Record<string, number> | null = null;
      let debugLayers: CharacterParameterLayerSnapshot | null = null;
      let debugPhysicsStates: PhysicsSimulatorSnapshot[] = [];
      const handle = playerRef.current;
      if (handle) {
        const update = handle.player.update(dt);
        pose = update.pose;
        const info = handle.player.activeActionInfo;
        debugMode = handle.mode;
        debugMotionId = handle.motionId;
        debugTimeMs = handle.mode === 'motion' ? (info?.elapsedMs ?? 0) : 0;
        debugBlinkActive = handle.player.blinkActive;
        debugParameters = update.parameters;
        debugLayers = update.layers;
        debugPhysicsStates = handle.player.physicsStates.map((state) => ({ ...state }));
        if (update.events.length > 0) {
          const ui = useCharacterUiStore.getState();
          for (const event of update.events) {
            // 待机循环中只提示特效，避免动作表情事件每轮重复闪烁
            if (handle.mode === 'idle' && event.type !== 'effect') continue;
            if (event.type === 'effect') {
              ui.pushPreviewEventNotice('effect', `特效 ${event.effect}`, event.timeMs);
            } else {
              const expressionName =
                state.document.expressions.find((item) => item.id === event.expressionId)?.name ||
                event.expressionId;
              ui.pushPreviewEventNotice('expression', `表情 ${expressionName}`, event.timeMs);
            }
          }
        }
        if (handle.mode === 'motion' && handle.motionId) {
          const ui = useCharacterUiStore.getState();
          if (info) {
            if (now - lastTimeSyncRef.current > 70) {
              lastTimeSyncRef.current = now;
              ui.setMotionTimeMs(info.elapsedMs);
            }
          } else {
            const motion: CharacterMotion | undefined = state.document.motions.find(
              (item) => item.id === handle.motionId,
            );
            const isIdleMotion = motion !== undefined && handle.player.idleMotionId === motion.id;
            if (!isIdleMotion) {
              if (state.loopPreview || motion?.loop === true) {
                handle.player.playMotion(handle.motionId);
                ui.setMotionTimeMs(0);
              } else {
                ui.setMotionPlaying(false);
                ui.setPreviewMode('idle');
              }
            }
          }
        }
      } else if (state.previewMode === 'motion' && state.activeMotionId) {
        const ui = useCharacterUiStore.getState();
        const pausedMotion = state.document.motions.find(
          (item) => item.id === state.activeMotionId,
        );
        const actionExpressionId = pausedMotion
          ? resolveActionExpressionAt(pausedMotion, ui.motionTimeMs, pausedMotion.loop === true)
          : null;
        const mouth = updateManualMouth();
        const blink = updateManualBlink();
        const composed = composeManualWithPhysics({
          expressionId: actionExpressionId ?? state.previewExpressionId,
          motionId: state.activeMotionId,
          motionTimeMs: ui.motionTimeMs,
          mouthOpenness: mouth,
          eyeOpenness: blink.openness,
        });
        pose = evaluatePreviewPose(state.compiled, composed.parameters, ensurePoseBuffers());
        debugMode = 'paused';
        debugMotionId = state.activeMotionId;
        debugTimeMs = ui.motionTimeMs;
        debugBlinkActive = blink.active;
        debugParameters = composed.parameters;
        debugLayers = composed.layers;
        debugPhysicsStates = (physicsSimRef.current?.simulator.snapshot() ?? []).map((state) => ({
          ...state,
        }));
      } else {
        const mouth = updateManualMouth();
        const blink = updateManualBlink();
        const composed = composeManualWithPhysics({
          expressionId: state.previewExpressionId,
          mouthOpenness: mouth,
          eyeOpenness: blink.openness,
        });
        pose = evaluatePreviewPose(state.compiled, composed.parameters, ensurePoseBuffers());
        debugMode = 'manual';
        debugMotionId = null;
        debugTimeMs = 0;
        debugBlinkActive = blink.active;
        debugParameters = composed.parameters;
        debugLayers = composed.layers;
        debugPhysicsStates = (physicsSimRef.current?.simulator.snapshot() ?? []).map((state) => ({
          ...state,
        }));
      }

      if (
        state.showLayerDebug &&
        debugLayers &&
        debugParameters &&
        now - lastDebugSyncRef.current >= 120
      ) {
        lastDebugSyncRef.current = now;
        useCharacterUiStore.getState().setPreviewDebug({
          mode: debugMode,
          motionId: debugMotionId,
          timeMs: debugTimeMs,
          speaking: state.simulateSpeaking,
          speechSpeed: clampPreviewSpeechSpeed(state.speechSpeed),
          blinkActive: debugBlinkActive,
          parameters: { ...debugParameters },
          layers: cloneLayerSnapshot(debugLayers),
          physicsStates: debugPhysicsStates,
        });
      }

      const canvas = state.document.canvas;
      const transform = computeCharacterViewTransform(
        canvas,
        renderer.viewportCssWidth,
        renderer.viewportCssHeight,
        state.view,
      );
      frameRef.current = { pose, compiled: state.compiled, transform };

      const interaction = interactionRef.current;
      renderer.render({
        compiled: state.compiled,
        pose,
        view: state.view,
        showWireframe: state.showWireframe,
        showDeformerGrid: state.showDeformerGrid,
        selectedMeshId: state.selectedMeshId,
        selectedDeformerId: state.selectedDeformerId,
        selectedVertices: state.selectedVertices,
        hiddenMeshIds: Array.from(state.hiddenMeshIds),
        highlightMeshIds: Array.from(state.highlightMeshIds),
        highlightDeformerIds: Array.from(state.highlightDeformerIds),
        rubberRect:
          (interaction?.kind === 'rubber' || interaction?.kind === 'vertexBox') &&
          interaction.rubberRect
            ? interaction.rubberRect
            : null,
        pivotPreview:
          interaction?.kind === 'rubber' || interaction?.kind === 'vertexBox'
            ? null
            : pivotPreviewRef.current,
      });
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [rendererReady]);

  // 滚轮缩放（围绕光标所在模型点）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      const state = stateRef.current;
      const ui = useCharacterUiStore.getState();
      const currentView = ui.view;
      const before = computeCharacterViewTransform(
        state.document.canvas,
        Math.max(1, rect.width),
        Math.max(1, rect.height),
        currentView,
      );
      const modelPoint = screenToModel(before, sx, sy);
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const factor = Math.exp(-delta * 0.0015);
      const zoom = clampCharacterViewZoom(currentView.zoom * factor);
      const afterBase = computeCharacterViewTransform(
        state.document.canvas,
        Math.max(1, rect.width),
        Math.max(1, rect.height),
        { zoom, panX: currentView.panX, panY: currentView.panY },
      );
      const afterPoint = modelToScreen(afterBase, modelPoint.x, modelPoint.y);
      ui.setView({
        zoom,
        panX: currentView.panX + (sx - afterPoint.x),
        panY: currentView.panY + (sy - afterPoint.y),
      });
    };
    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, []);

  // 空格临时平移
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !isEditableTarget(event.target)) {
        spaceHeldRef.current = true;
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceHeldRef.current = false;
    };
    const handleBlur = () => {
      spaceHeldRef.current = false;
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  // 选择删除/切换时清理交互中间态
  useEffect(() => {
    interactionRef.current = null;
    pivotPreviewRef.current = null;
  }, [selection.kind, selection.id, tool]);

  const eventToCanvasPoint = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      rect,
      sx: event.clientX - rect.left,
      sy: event.clientY - rect.top,
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    };
  };

  const getCurrentTransform = (
    width: number,
    height: number,
  ): CharacterViewTransform => {
    const state = stateRef.current;
    return computeCharacterViewTransform(state.document.canvas, width, height, state.view);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const point = eventToCanvasPoint(event);
    if (!point) return;
    const state = stateRef.current;
    const ui = useCharacterUiStore.getState();
    const transform = getCurrentTransform(point.width, point.height);
    const modelPoint = screenToModel(transform, point.sx, point.sy);
    const canvas = event.currentTarget;

    // 中键 / Alt+左键 / 空格+左键 平移
    if (event.button === 1 || (event.button === 0 && (event.altKey || spaceHeldRef.current))) {
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      interactionRef.current = {
        kind: 'pan',
        lastX: event.clientX,
        lastY: event.clientY,
        startModelX: modelPoint.x,
        startModelY: modelPoint.y,
      };
      return;
    }
    if (event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);

    if (state.tool === 'createWarp') {
      interactionRef.current = {
        kind: 'rubber',
        lastX: event.clientX,
        lastY: event.clientY,
        startModelX: modelPoint.x,
        startModelY: modelPoint.y,
        rubberRect: { x: modelPoint.x, y: modelPoint.y, width: 0, height: 0 },
      };
      return;
    }
    if (state.tool === 'createRotation') {
      state.callbacks.onCreateRotation?.({ x: modelPoint.x, y: modelPoint.y });
      ui.setTool('select');
      pivotPreviewRef.current = null;
      return;
    }
    if (state.tool === 'addVertex') {
      const frame = frameRef.current;
      if (frame) {
        const meshId = findMeshAtPoint(
          frame.compiled,
          frame.pose,
          transform,
          point.sx,
          point.sy,
          state.hiddenMeshIds,
        );
        if (meshId) {
          if (state.lockedMeshIds.has(meshId)) {
            useCharacterUiStore.getState().setStatusMessage('图层已锁定，无法新增顶点');
          } else {
            const local = rootToMeshLocalPoint(frame, meshId, modelPoint.x, modelPoint.y);
            state.callbacks.onAddVertex?.(meshId, local?.x ?? modelPoint.x, local?.y ?? modelPoint.y);
          }
        }
      }
      return;
    }

    const frame = frameRef.current;
    if (!frame) return;

    // 1) 已选 Warp 控制点 / Rotation 枢轴与旋转手柄
    if (state.selectedDeformerId) {
      const compiledDeformerIndex = frame.compiled.deformers.findIndex(
        (item) => item.deformer.id === state.selectedDeformerId,
      );
      const compiledDeformer =
        compiledDeformerIndex >= 0 ? frame.compiled.deformers[compiledDeformerIndex] : undefined;
      if (compiledDeformer?.type === 'warp') {
        const controlIndex = findDeformerControl(
          frame.compiled,
          frame.pose,
          transform,
          state.selectedDeformerId,
          point.sx,
          point.sy,
        );
        if (controlIndex !== null) {
          const points = frame.pose.deformerPoses[compiledDeformerIndex];
          state.callbacks.onBeginEdit?.();
          interactionRef.current = {
            kind: 'deformer',
            lastX: event.clientX,
            lastY: event.clientY,
            startModelX: modelPoint.x,
            startModelY: modelPoint.y,
            deformerId: state.selectedDeformerId,
            controlIndex,
            lastModelX: points?.[controlIndex * 2] ?? 0,
            lastModelY: points?.[controlIndex * 2 + 1] ?? 0,
          };
          return;
        }
      } else if (compiledDeformer?.type === 'rotation') {
        const hit = findRotationHandle(
          frame.compiled,
          frame.pose,
          transform,
          state.selectedDeformerId,
          point.sx,
          point.sy,
        );
        if (hit === 'pivot') {
          const pivot = compiledDeformer.deformer.pivot;
          state.callbacks.onBeginEdit?.();
          interactionRef.current = {
            kind: 'deformerPivot',
            lastX: event.clientX,
            lastY: event.clientY,
            startModelX: modelPoint.x,
            startModelY: modelPoint.y,
            deformerId: state.selectedDeformerId,
            lastModelX: pivot.x,
            lastModelY: pivot.y,
          };
          return;
        }
        if (hit === 'handle') {
          const ancestorChain = getDeformerAncestorIndices(frame.compiled, compiledDeformerIndex);
          const pivot = compiledDeformer.deformer.pivot;
          const localMouse = invertPointThroughDeformerChain(
            frame.compiled,
            frame.pose,
            ancestorChain,
            modelPoint.x,
            modelPoint.y,
            pivot,
          );
          if (localMouse) {
            const baseRotation = getBaseRotationForTarget(compiledDeformer.deformer);
            state.callbacks.onBeginEdit?.();
            interactionRef.current = {
              kind: 'deformerRotate',
              lastX: event.clientX,
              lastY: event.clientY,
              startModelX: modelPoint.x,
              startModelY: modelPoint.y,
              deformerId: state.selectedDeformerId,
              startAngleLocal: Math.atan2(localMouse.y - pivot.y, localMouse.x - pivot.x),
              baseRotation,
              lastRotation: baseRotation,
            };
            return;
          }
        }
      }
    }

    // 2) ArtMesh 顶点 / 命中网格（锁定图层不可编辑顶点）
    if (state.selectedMeshId && !state.lockedMeshIds.has(state.selectedMeshId)) {
      const vertexIndex = findNearestVertex(
        frame.compiled,
        frame.pose,
        transform,
        state.selectedMeshId,
        point.sx,
        point.sy,
      );
      if (vertexIndex !== null) {
        useCharacterUiStore.getState().toggleSelectedVertex(vertexIndex, event.shiftKey);
        const selected = useCharacterUiStore.getState().selectedVertices;
        const compiledMesh = frame.compiled.meshById.get(state.selectedMeshId);
        const keyformIndex = compiledMesh
          ? activeMeshKeyformIndex(state.selectedMeshId, compiledMesh.keyformVertices.length)
          : undefined;
        const vertices = meshLocalVertices(frame.compiled, state.selectedMeshId, keyformIndex);
        if (vertices) {
          const starts: StageVertexMove[] = selected
            .filter((index) => index * 2 + 1 < vertices.length)
            .map((index) => ({
              index,
              x: vertices[index * 2] ?? 0,
              y: vertices[index * 2 + 1] ?? 0,
            }));
          const clickedLocal = {
            x: vertices[vertexIndex * 2] ?? modelPoint.x,
            y: vertices[vertexIndex * 2 + 1] ?? modelPoint.y,
          };
          const localPointer =
            rootToMeshLocalPoint(frame, state.selectedMeshId, modelPoint.x, modelPoint.y, clickedLocal) ??
            clickedLocal;
          state.callbacks.onBeginEdit?.();
          interactionRef.current = {
            kind: 'vertices',
            lastX: event.clientX,
            lastY: event.clientY,
            startModelX: modelPoint.x,
            startModelY: modelPoint.y,
            meshId: state.selectedMeshId,
            starts,
            startLocalPointerX: localPointer.x,
            startLocalPointerY: localPointer.y,
            lastLocalPointerX: localPointer.x,
            lastLocalPointerY: localPointer.y,
          };
        }
        return;
      }
    }

    // 3) Shift + 拖拽框选当前网格顶点
    if (
      event.shiftKey &&
      state.selectedMeshId &&
      state.tool === 'select' &&
      !state.lockedMeshIds.has(state.selectedMeshId)
    ) {
      interactionRef.current = {
        kind: 'vertexBox',
        lastX: event.clientX,
        lastY: event.clientY,
        startModelX: modelPoint.x,
        startModelY: modelPoint.y,
        meshId: state.selectedMeshId,
        rubberRect: { x: modelPoint.x, y: modelPoint.y, width: 0, height: 0 },
      };
      return;
    }

    const hitMeshId = findMeshAtPoint(
      frame.compiled,
      frame.pose,
      transform,
      point.sx,
      point.sy,
      state.hiddenMeshIds,
    );
    if (hitMeshId) {
      if (!sameId(hitMeshId, state.selectedMeshId)) {
        useEditorStore.getState().select({ kind: 'mesh', id: hitMeshId });
        useCharacterUiStore.getState().setSelectedVertices([]);
        useCharacterUiStore.getState().setActiveKeyform(null);
      }
      const vertexIndex = state.lockedMeshIds.has(hitMeshId)
        ? null
        : findNearestVertex(
            frame.compiled,
            frame.pose,
            transform,
            hitMeshId,
            point.sx,
            point.sy,
          );
      if (vertexIndex !== null) {
        useCharacterUiStore.getState().setSelectedVertices([vertexIndex]);
        const compiledMesh = frame.compiled.meshById.get(hitMeshId);
        const keyformIndex = compiledMesh
          ? activeMeshKeyformIndex(hitMeshId, compiledMesh.keyformVertices.length)
          : undefined;
        const vertices = meshLocalVertices(frame.compiled, hitMeshId, keyformIndex);
        if (vertices) {
          const clickedLocal = {
            x: vertices[vertexIndex * 2] ?? modelPoint.x,
            y: vertices[vertexIndex * 2 + 1] ?? modelPoint.y,
          };
          const localPointer =
            rootToMeshLocalPoint(frame, hitMeshId, modelPoint.x, modelPoint.y, clickedLocal) ??
            clickedLocal;
          state.callbacks.onBeginEdit?.();
          interactionRef.current = {
            kind: 'vertices',
            lastX: event.clientX,
            lastY: event.clientY,
            startModelX: modelPoint.x,
            startModelY: modelPoint.y,
            meshId: hitMeshId,
            starts: [
              {
                index: vertexIndex,
                x: clickedLocal.x,
                y: clickedLocal.y,
              },
            ],
            startLocalPointerX: localPointer.x,
            startLocalPointerY: localPointer.y,
            lastLocalPointerX: localPointer.x,
            lastLocalPointerY: localPointer.y,
          };
        }
      }
      return;
    }

    useEditorStore.getState().select({ kind: null, id: null });
    useCharacterUiStore.getState().setSelectedVertices([]);
    useCharacterUiStore.getState().setActiveKeyform(null);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const point = eventToCanvasPoint(event);
    if (!point) return;
    const state = stateRef.current;
    const interaction = interactionRef.current;
    const transform = getCurrentTransform(point.width, point.height);
    const modelPoint = screenToModel(transform, point.sx, point.sy);

    if (!interaction) {
      if (state.tool === 'createRotation') {
        pivotPreviewRef.current = modelPoint;
      }
      return;
    }

    if (interaction.kind === 'pan') {
      const dx = event.clientX - interaction.lastX;
      const dy = event.clientY - interaction.lastY;
      interaction.lastX = event.clientX;
      interaction.lastY = event.clientY;
      const ui = useCharacterUiStore.getState();
      ui.setView({ panX: ui.view.panX + dx, panY: ui.view.panY + dy });
      return;
    }

    if (interaction.kind === 'rubber' || interaction.kind === 'vertexBox') {
      interaction.rubberRect = normalizeBounds(
        interaction.startModelX,
        interaction.startModelY,
        modelPoint.x,
        modelPoint.y,
      );
      return;
    }

    if (interaction.kind === 'vertices' && interaction.meshId && interaction.starts) {
      const frameNow = frameRef.current;
      if (!frameNow) return;
      const guess =
        interaction.lastLocalPointerX !== undefined && interaction.lastLocalPointerY !== undefined
          ? { x: interaction.lastLocalPointerX, y: interaction.lastLocalPointerY }
          : undefined;
      const localPointer = rootToMeshLocalPoint(
        frameNow,
        interaction.meshId,
        modelPoint.x,
        modelPoint.y,
        guess,
      );
      if (!localPointer) return;
      interaction.lastLocalPointerX = localPointer.x;
      interaction.lastLocalPointerY = localPointer.y;
      const dx = localPointer.x - (interaction.startLocalPointerX ?? localPointer.x);
      const dy = localPointer.y - (interaction.startLocalPointerY ?? localPointer.y);
      const moves = interaction.starts.map((start) => ({
        index: start.index,
        x: start.x + dx,
        y: start.y + dy,
      }));
      interaction.currentMoves = moves;
      state.callbacks.onVerticesMove?.(interaction.meshId, moves, 'move');
      return;
    }

    if (
      interaction.kind === 'deformer' &&
      interaction.deformerId &&
      interaction.controlIndex !== undefined
    ) {
      const frameNow = frameRef.current;
      if (!frameNow) return;
      const deformerIndex = frameNow.compiled.deformers.findIndex(
        (item) => item.deformer.id === interaction.deformerId,
      );
      const compiledDeformer =
        deformerIndex >= 0 ? frameNow.compiled.deformers[deformerIndex] : undefined;
      const deformerPose = deformerIndex >= 0 ? frameNow.pose.deformerPoses[deformerIndex] : undefined;
      if (!compiledDeformer || compiledDeformer.type !== 'warp' || !deformerPose) return;
      const ancestorChain = getDeformerAncestorIndices(frameNow.compiled, deformerIndex);
      const guess = {
        x: deformerPose[interaction.controlIndex * 2] ?? 0,
        y: deformerPose[interaction.controlIndex * 2 + 1] ?? 0,
      };
      const local = invertPointThroughDeformerChain(
        frameNow.compiled,
        frameNow.pose,
        ancestorChain,
        modelPoint.x,
        modelPoint.y,
        guess,
      );
      if (!local) return;
      interaction.lastModelX = local.x;
      interaction.lastModelY = local.y;
      state.callbacks.onDeformerControlMove?.(
        interaction.deformerId,
        interaction.controlIndex,
        local.x,
        local.y,
        'move',
      );
      return;
    }

    if (interaction.kind === 'deformerPivot' && interaction.deformerId) {
      const frameNow = frameRef.current;
      if (!frameNow) return;
      const deformerIndex = frameNow.compiled.deformers.findIndex(
        (item) => item.deformer.id === interaction.deformerId,
      );
      const compiledDeformer =
        deformerIndex >= 0 ? frameNow.compiled.deformers[deformerIndex] : undefined;
      if (!compiledDeformer || compiledDeformer.type !== 'rotation') return;
      const ancestorChain = getDeformerAncestorIndices(frameNow.compiled, deformerIndex);
      const pivot = compiledDeformer.deformer.pivot;
      const local = invertPointThroughDeformerChain(
        frameNow.compiled,
        frameNow.pose,
        ancestorChain,
        modelPoint.x,
        modelPoint.y,
        pivot,
      );
      if (!local) return;
      interaction.lastModelX = local.x;
      interaction.lastModelY = local.y;
      state.callbacks.onDeformerPivotMove?.(interaction.deformerId, local.x, local.y, 'move');
      return;
    }

    if (interaction.kind === 'deformerRotate' && interaction.deformerId) {
      const frameNow = frameRef.current;
      if (!frameNow) return;
      const deformerIndex = frameNow.compiled.deformers.findIndex(
        (item) => item.deformer.id === interaction.deformerId,
      );
      const compiledDeformer =
        deformerIndex >= 0 ? frameNow.compiled.deformers[deformerIndex] : undefined;
      if (!compiledDeformer || compiledDeformer.type !== 'rotation') return;
      const ancestorChain = getDeformerAncestorIndices(frameNow.compiled, deformerIndex);
      const pivot = compiledDeformer.deformer.pivot;
      const local = invertPointThroughDeformerChain(
        frameNow.compiled,
        frameNow.pose,
        ancestorChain,
        modelPoint.x,
        modelPoint.y,
        pivot,
      );
      if (!local) return;
      const angle = Math.atan2(local.y - pivot.y, local.x - pivot.x);
      let delta = ((angle - (interaction.startAngleLocal ?? 0)) * 180) / Math.PI;
      while (delta > 180) delta -= 360;
      while (delta <= -180) delta += 360;
      const rotation = (interaction.baseRotation ?? 0) + delta;
      interaction.lastRotation = rotation;
      state.callbacks.onDeformerRotateMove?.(interaction.deformerId, rotation, 'move');
      return;
    }
  };

  const finishInteraction = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const interaction = interactionRef.current;
    if (!interaction) return;
    const canvas = event.currentTarget;
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    const state = stateRef.current;
    if (interaction.kind === 'vertexBox') {
      const rect = interaction.rubberRect;
      const frame = frameRef.current;
      const ui = useCharacterUiStore.getState();
      if (rect && frame && interaction.meshId) {
        const compiledIndex = frame.compiled.meshes.findIndex(
          (item) => item.mesh.id === interaction.meshId,
        );
        const vertices =
          compiledIndex >= 0 ? frame.pose.meshVertices[compiledIndex] : undefined;
        const hits: number[] = [];
        if (vertices) {
          const count = Math.floor(vertices.length / 2);
          for (let index = 0; index < count; index += 1) {
            const vx = vertices[index * 2] ?? 0;
            const vy = vertices[index * 2 + 1] ?? 0;
            if (
              vx >= rect.x &&
              vx <= rect.x + rect.width &&
              vy >= rect.y &&
              vy <= rect.y + rect.height
            ) {
              hits.push(index);
            }
          }
        }
        const isClick = rect.width < 2 && rect.height < 2;
        if (isClick) {
          if (!event.shiftKey) ui.setSelectedVertices([]);
        } else if (event.shiftKey) {
          const merged = new Set<number>([...ui.selectedVertices, ...hits]);
          ui.setSelectedVertices(Array.from(merged).sort((a, b) => a - b));
        } else {
          ui.setSelectedVertices(hits);
        }
      }
      interactionRef.current = null;
      return;
    }
    if (interaction.kind === 'rubber') {
      const rect = interaction.rubberRect;
      if (rect && rect.width >= MIN_WARP_SIZE && rect.height >= MIN_WARP_SIZE) {
        state.callbacks.onCreateWarp?.(rect);
      }
      interactionRef.current = null;
      useCharacterUiStore.getState().setTool('select');
      return;
    }
    if (interaction.kind === 'vertices' && interaction.meshId) {
      const moves = interaction.currentMoves ?? interaction.starts;
      if (moves) state.callbacks.onVerticesMove?.(interaction.meshId, moves, 'end');
    } else if (
      interaction.kind === 'deformer' &&
      interaction.deformerId &&
      interaction.controlIndex !== undefined
    ) {
      state.callbacks.onDeformerControlMove?.(
        interaction.deformerId,
        interaction.controlIndex,
        interaction.lastModelX ?? 0,
        interaction.lastModelY ?? 0,
        'end',
      );
    } else if (interaction.kind === 'deformerPivot' && interaction.deformerId) {
      state.callbacks.onDeformerPivotMove?.(
        interaction.deformerId,
        interaction.lastModelX ?? 0,
        interaction.lastModelY ?? 0,
        'end',
      );
    } else if (interaction.kind === 'deformerRotate' && interaction.deformerId) {
      state.callbacks.onDeformerRotateMove?.(
        interaction.deformerId,
        interaction.lastRotation ?? interaction.baseRotation ?? 0,
        'end',
      );
    }
    interactionRef.current = null;
  };

  const cursorClass =
    tool === 'createWarp'
      ? 'is-crosshair'
      : tool === 'createRotation'
        ? 'is-pivot'
        : tool === 'addVertex'
          ? 'is-add'
          : 'is-select';

  return (
    <div
      ref={containerRef}
      className={`char-stage char-stage--${cursorClass}`}
      data-testid="character-stage"
    >
      <canvas
        ref={canvasRef}
        className="char-stage__canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishInteraction}
        onPointerCancel={finishInteraction}
        onContextMenu={(event) => event.preventDefault()}
      />
      {rendererError ? (
        <div className="char-stage__overlay char-stage__overlay--error" role="alert">
          {rendererError}
        </div>
      ) : null}
      {imageError ? (
        <div className="char-stage__toast char-stage__toast--error" role="alert">
          {imageError}
        </div>
      ) : null}
      {previewEventNotice ? (
        <div
          key={previewEventNotice.seq}
          className={`char-stage__event is-${previewEventNotice.kind}`}
          data-testid="character-stage-event"
          role="status"
        >
          <span className="char-stage__event-kind">
            {previewEventNotice.kind === 'effect' ? '特效' : '表情'}
          </span>
          <span className="char-stage__event-detail">{previewEventNotice.detail}</span>
          <span className="char-stage__event-time">
            {(previewEventNotice.timeMs / 1000).toFixed(2)}s
          </span>
        </div>
      ) : null}
      {document.artMeshes.length === 0 && !rendererError ? (
        <div className="char-stage__hint">
          <strong>角色模型预览</strong>
          <span>导入分层图片自动生成 ArtMesh；选中网格后可拖拽顶点、加顶点，Shift+拖拽框选</span>
        </div>
      ) : null}
      <div className="char-stage__toolbar" aria-label="舞台视图">
        <button
          type="button"
          className="char-stage__btn"
          onClick={() => resetView()}
          title="适配视图"
        >
          适应视图
        </button>
        <span className="char-stage__zoom">{Math.round(view.zoom * 100)}%</span>
      </div>
      <div className="char-stage__legend">
        {tool === 'createWarp'
          ? '拖拽框选创建 Warp 变形器'
          : tool === 'createRotation'
            ? '点击画布放置 Rotation 枢轴'
            : tool === 'addVertex'
              ? '点击网格添加控制顶点'
              : '中键 / 空格拖拽平移 · 滚轮缩放'}
      </div>
    </div>
  );
}

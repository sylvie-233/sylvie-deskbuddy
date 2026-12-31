'use client';

import { useEffect, useMemo } from 'react';
import type { CharacterWarpBounds } from '@deskbuddy/types';
import {
  addVertexToMesh,
  captureExpressionParameters,
  createExpression,
  createRotationDeformer,
  createWarpDeformer,
  deleteMotionKey,
  findDefaultDeformerKeyformIndex,
  findDefaultKeyformIndexForTarget,
  getModelActionNames,
  PHYSICS_PRESETS,
  PREVIEW_SPEECH_SPEED_MAX,
  PREVIEW_SPEECH_SPEED_MIN,
  PREVIEW_SPEECH_SPEED_STEP,
  createPhysicsEntry,
  createPhysicsFromPreset,
  moveMeshVertices,
  replaceDeformer,
  resolveRotationKeyformTransform,
  resolveRotationRest,
  setRotationPivot,
  setRotationTransform,
  setWarpControlPoint,
  summarizeCharacterModel,
  validateCharacterModelProject,
} from '../../lib';
import { useCharacterUiStore } from '../../store/characterUiStore';
import { CHARACTER_SECTIONS } from '../../store/characterUiStore';
import type { CharacterSection } from '../../store/characterUiStore';
import { useEditorStore } from '../../store/editorStore';
import DeformerPanel from './panels/DeformerPanel';
import DeformerPropertiesCard from './panels/DeformerPropertiesCard';
import KeyformPanel from './panels/KeyformPanel';
import LayerPanel from './panels/LayerPanel';
import MeshPropertiesCard from './panels/MeshPropertiesCard';
import ModelSettingsCard from './panels/ModelSettingsCard';
import ExpressionPropertiesCard from './panels/ExpressionPropertiesCard';
import PhysicsPropertiesCard from './panels/PhysicsPropertiesCard';
import ModelExportPanel from './panels/ModelExportPanel';
import PreviewSettingsCard from './panels/PreviewSettingsCard';
import MotionPanel from './panels/MotionPanel';
import MotionPropertiesCard from './panels/MotionPropertiesCard';
import ParameterPanel from './panels/ParameterPanel';
import ParameterPropertiesCard from './panels/ParameterPropertiesCard';
import ParameterSliders from './panels/ParameterSliders';
import ParameterTimeline from './motions/ParameterTimeline';
import { deleteSelectedMeshVertices } from './meshActions';
import ModelStage, { type StageVertexMove } from './stage/ModelStage';
import LayerDebugPanel from './stage/LayerDebugPanel';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function collectParameterDefaults(document: {
  parameters: { id: string; default: number }[];
}): Record<string, number> {
  const defaults: Record<string, number> = {};
  for (const def of document.parameters) defaults[def.id] = def.default;
  return defaults;
}

function activeDeformerKeyformIndex(deformerId: string): number | undefined {
  const active = useCharacterUiStore.getState().activeKeyform;
  if (!active) return undefined;
  if (active.targetKind !== 'deformer' || active.targetId !== deformerId) return undefined;
  return active.index;
}

/** 左侧分区面板：图层 / 变形器 / 参数 / 动作 / 表情 / 物理 / 导出概览 */
function SectionSidebar({ section }: { section: CharacterSection }) {
  const project = useEditorStore((state) => state.project);
  const select = useEditorStore((state) => state.select);
  const model = project.characterModel;
  const document = model.document;
  const previewExpressionId = useCharacterUiStore((state) => state.previewExpressionId);
  const setPreviewExpressionId = useCharacterUiStore((state) => state.setPreviewExpressionId);
  const setPreviewMode = useCharacterUiStore((state) => state.setPreviewMode);
  const setMotionPlaying = useCharacterUiStore((state) => state.setMotionPlaying);
  const setSection = useCharacterUiStore((state) => state.setSection);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);
  const selection = useEditorStore((state) => state.selection);

  if (section === 'model') {
    return <LayerPanel />;
  }

  if (section === 'deformer') {
    return <DeformerPanel />;
  }

  if (section === 'parameter') {
    return (
      <div className="char-sidebar-stack">
        <ParameterPanel />
        <KeyformPanel />
      </div>
    );
  }

  if (section === 'motion') {
    return <MotionPanel />;
  }

  if (section === 'expression') {
    const handleCreateExpression = () => {
      const latestModel = useEditorStore.getState().project.characterModel;
      const captured = captureExpressionParameters(
        latestModel.document,
        useCharacterUiStore.getState().parameterValues,
      );
      const result = createExpression(
        latestModel,
        captured.ok ? { parameters: captured.parameters } : {},
      );
      if (!result.ok) {
        window.alert(result.error);
        return;
      }
      useEditorStore
        .getState()
        .updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
      select({ kind: 'expression', id: result.expression.id });
      setPreviewExpressionId(result.expression.id);
      setMotionPlaying(false);
      setPreviewMode('idle');
    };
    return (
      <div className="char-sidebar">
        <div className="char-card">
          <div className="char-card__head">
            <h3 className="char-card__title">表情 ({document.expressions.length})</h3>
            <div className="char-card__actions">
              <button
                type="button"
                className="btn btn-xs btn-primary"
                onClick={handleCreateExpression}
                title="从当前参数滑杆值新建表情（无覆盖时使用首个参数默认值）"
              >
                新建表情
              </button>
            </div>
          </div>
          {document.expressions.length === 0 ? (
            <p className="char-muted">尚无表情。点击「新建表情」创建预设（override / add 混合），或先在参数滑杆调整后新建以捕获当前取值。</p>
          ) : (
            <ul className="char-list">
              {document.expressions.map((expression) => {
                const active = previewExpressionId === expression.id;
                return (
                  <li key={expression.id} className={active ? 'char-list__item is-active' : 'char-list__item'}>
                    <button
                      type="button"
                      className="char-list__row-btn"
                      onClick={() => select({ kind: 'expression', id: expression.id })}
                    >
                      <span className="char-list__name">
                        {expression.name || expression.id}
                        <span className="char-tag">{expression.mode ?? 'override'}</span>
                        {expression.emotion ? (
                          <span className="char-tag char-tag--ok">{expression.emotion}</span>
                        ) : null}
                      </span>
                      <span className="char-list__meta">
                        {Object.keys(expression.parameters).length} 个参数 · 淡入 {expression.fadeInMs ?? 150}ms
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => {
                        setPreviewExpressionId(active ? null : expression.id);
                        setMotionPlaying(false);
                        setPreviewMode(active ? 'manual' : 'idle');
                      }}
                    >
                      {active ? '取消预览' : '预览'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    );
  }

  if (section === 'physics') {
    const handleCreateCustom = () => {
      const latestModel = useEditorStore.getState().project.characterModel;
      const result = createPhysicsEntry(latestModel);
      if (!result.ok) {
        window.alert(result.error);
        return;
      }
      useEditorStore
        .getState()
        .updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
      select({ kind: 'physics', id: result.entry.id });
      setStatusMessage(`已创建物理项「${result.entry.name || result.entry.id}」`);
    };
    const handleCreatePreset = (kind: (typeof PHYSICS_PRESETS)[number]['kind']) => {
      const latestModel = useEditorStore.getState().project.characterModel;
      const result = createPhysicsFromPreset(latestModel, kind);
      if (!result.ok) {
        window.alert(result.error);
        return;
      }
      useEditorStore
        .getState()
        .updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
      select({ kind: 'physics', id: result.entry.id });
      const warningText = result.warnings.length > 0 ? `（${result.warnings.join('；')}）` : '';
      setStatusMessage(
        `已按预设创建物理项「${result.entry.name || result.entry.id}」${warningText}`,
      );
    };
    const handleResetPhysics = () => {
      useCharacterUiStore.getState().resetPhysicsState();
      setStatusMessage('已重置物理状态（x/v 归零）');
    };
    return (
      <div className="char-sidebar">
        <div className="char-card">
          <div className="char-card__head">
            <h3 className="char-card__title">物理 ({document.physics.length})</h3>
            <div className="char-card__actions">
              <button
                type="button"
                className="btn btn-xs btn-primary"
                onClick={handleCreateCustom}
                title="创建空白物理项（自动选择可用输入/输出参数）"
              >
                新建物理
              </button>
            </div>
          </div>
          <div className="char-form">
            <span className="char-field__label">预设模板</span>
            <div className="char-expr-actions">
              {PHYSICS_PRESETS.map((preset) => (
                <button
                  key={preset.kind}
                  type="button"
                  className="btn btn-xs"
                  title={preset.description}
                  onClick={() => handleCreatePreset(preset.kind)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <span className="char-muted">
              预设按模型已声明参数自动挑选输入/输出（头发 → headAngleX → hairSwayFront 等），创建后可在右侧微调。
            </span>
          </div>
          {document.physics.length === 0 ? (
            <p className="char-muted">
              尚无物理配置。可点击预设模板创建头发/尾巴/配饰物理项，或在参数滑杆与动作播放时实时查看模拟效果。
            </p>
          ) : (
            <ul className="char-list">
              {document.physics.map((entry) => {
                const active = selection.kind === 'physics' && selection.id === entry.id;
                return (
                  <li
                    key={entry.id}
                    className={active ? 'char-list__item is-active' : 'char-list__item'}
                  >
                    <button
                      type="button"
                      className="char-list__row-btn"
                      onClick={() => select({ kind: 'physics', id: entry.id })}
                    >
                      <span className="char-list__name">
                        {entry.name || entry.id}
                        <span className="char-tag">输出 {entry.output}</span>
                      </span>
                      <span className="char-list__meta">
                        {entry.inputs
                          .map((input) => `${input.parameter}×${input.weight}`)
                          .join(' + ') || '无输入'}
                        {' → '}
                        {entry.output} · k {entry.stiffness} / c {entry.damping}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="char-card">
          <div className="char-card__head">
            <h3 className="char-card__title">实时模拟</h3>
            <div className="char-card__actions">
              <button
                type="button"
                className="btn btn-xs"
                onClick={handleResetPhysics}
                title="将 PhysicsSimulator 的 x/v 归零"
              >
                重置物理状态
              </button>
            </div>
          </div>
          <p className="char-muted">
            物理复用 core PhysicsSimulator（固定 1/60s 步长、单帧最多补 4 步）。在手动参数滑杆、暂停时间轴与待机/动作播放下均实时驱动输出参数；修改物理配置后模拟器自动重建。
          </p>
        </div>
      </div>
    );
  }

  // export overview
  const stats = summarizeCharacterModel(model);
  const issues = validateCharacterModelProject(model);
  const actionNames = getModelActionNames(document);
  return (
    <div className="char-sidebar">
      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">模型概览</h3>
        </div>
        <dl className="char-stats">
          <div>
            <dt>图层 / 图片</dt>
            <dd>
              {model.images.length} / {stats.images}
            </dd>
          </div>
          <div>
            <dt>ArtMesh</dt>
            <dd>{stats.artMeshes}</dd>
          </div>
          <div>
            <dt>顶点 / 三角形</dt>
            <dd>
              {stats.vertices} / {stats.triangles}
            </dd>
          </div>
          <div>
            <dt>图层组 / 绘制调用</dt>
            <dd>
              {stats.layerGroups} / {stats.drawCalls}
              {stats.clippedMeshes > 0 ? `（蒙版裁剪 ${stats.clippedMeshes}）` : ''}
            </dd>
          </div>
          <div>
            <dt>变形器</dt>
            <dd>{stats.deformers}</dd>
          </div>
          <div>
            <dt>参数</dt>
            <dd>{document.parameters.length}</dd>
          </div>
          <div>
            <dt>动作 / 表情 / 物理</dt>
            <dd>
              {document.motions.length} / {document.expressions.length} / {document.physics.length}
            </dd>
          </div>
          <div>
            <dt>动作库</dt>
            <dd>{actionNames.join('、') || '无'}</dd>
          </div>
        </dl>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setSection('export')}
        >
          查看校验详情
        </button>
      </div>
      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">校验问题 ({issues.length})</h3>
        </div>
        {issues.length === 0 ? (
          <p className="char-muted">当前模型契约校验通过。</p>
        ) : (
          <ul className="char-issue-list">
            {issues.slice(0, 6).map((issue, index) => (
              <li
                key={`${issue.code}-${issue.path}-${index}`}
                className={issue.severity === 'error' ? 'char-issue is-error' : 'char-issue is-warn'}
              >
                <span className="char-issue__path">{issue.path}</span>
                <span>{issue.message}</span>
              </li>
            ))}
            {issues.length > 6 ? (
              <li className="char-muted">…另有 {issues.length - 6} 条，完整列表将在导出分区显示</li>
            ) : null}
          </ul>
        )}
      </div>
    </div>
  );
}

const PREVIEW_SPEED_OPTIONS: number[] = [];
for (
  let speed = PREVIEW_SPEECH_SPEED_MIN;
  speed <= PREVIEW_SPEECH_SPEED_MAX + 1e-9;
  speed += PREVIEW_SPEECH_SPEED_STEP
) {
  PREVIEW_SPEED_OPTIONS.push(Math.round(speed * 100) / 100);
}

/**
 * 角色模型模块：导航分区 + 左侧列表 + 中央舞台 + 右侧属性/参数滑杆。
 * E-01~E-03 工程模型/预览运行时/模块框架；E-04~E-07 多图层导入、自动 ArtMesh 与顶点编辑；
 * E-08~E-10 Warp / Rotation 变形器创建、变换编辑与父子层级管理；
 * E-11~E-13 参数面板、绑定与关键形编辑；E-14~E-16 动作列表、参数时间轴与待机/动作切换预览。
 */
export default function CharacterModule() {
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);
  const undo = useEditorStore((state) => state.undo);
  const redo = useEditorStore((state) => state.redo);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const beginHistoryTransaction = useEditorStore((state) => state.beginHistoryTransaction);
  const endHistoryTransaction = useEditorStore((state) => state.endHistoryTransaction);
  const pastCount = useEditorStore((state) => state.history.past.length);
  const futureCount = useEditorStore((state) => state.history.future.length);

  const section = useCharacterUiStore((state) => state.section);
  const setSection = useCharacterUiStore((state) => state.setSection);
  const showWireframe = useCharacterUiStore((state) => state.showWireframe);
  const setShowWireframe = useCharacterUiStore((state) => state.setShowWireframe);
  const showDeformerGrid = useCharacterUiStore((state) => state.showDeformerGrid);
  const setShowDeformerGrid = useCharacterUiStore((state) => state.setShowDeformerGrid);
  const previewMode = useCharacterUiStore((state) => state.previewMode);
  const setPreviewMode = useCharacterUiStore((state) => state.setPreviewMode);
  const activeMotionId = useCharacterUiStore((state) => state.activeMotionId);
  const motionTimeMs = useCharacterUiStore((state) => state.motionTimeMs);
  const motionPlaying = useCharacterUiStore((state) => state.motionPlaying);
  const setMotionPlaying = useCharacterUiStore((state) => state.setMotionPlaying);
  const setMotionTimeMs = useCharacterUiStore((state) => state.setMotionTimeMs);
  const loopPreview = useCharacterUiStore((state) => state.loopPreview);
  const setLoopPreview = useCharacterUiStore((state) => state.setLoopPreview);
  const simulateSpeaking = useCharacterUiStore((state) => state.simulateSpeaking);
  const setSimulateSpeaking = useCharacterUiStore((state) => state.setSimulateSpeaking);
  const speechSpeed = useCharacterUiStore((state) => state.speechSpeed);
  const setSpeechSpeed = useCharacterUiStore((state) => state.setSpeechSpeed);
  const showLayerDebug = useCharacterUiStore((state) => state.showLayerDebug);
  const setShowLayerDebug = useCharacterUiStore((state) => state.setShowLayerDebug);
  const previewExpressionId = useCharacterUiStore((state) => state.previewExpressionId);
  const setPreviewExpressionId = useCharacterUiStore((state) => state.setPreviewExpressionId);
  const statusMessage = useCharacterUiStore((state) => state.statusMessage);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);
  const setTool = useCharacterUiStore((state) => state.setTool);
  const tool = useCharacterUiStore((state) => state.tool);
  const selectedVertices = useCharacterUiStore((state) => state.selectedVertices);
  const setSelectedVertices = useCharacterUiStore((state) => state.setSelectedVertices);
  const activeKeyform = useCharacterUiStore((state) => state.activeKeyform);
  const setActiveKeyform = useCharacterUiStore((state) => state.setActiveKeyform);

  const document = project.characterModel.document;
  const model = project.characterModel;
  const current = CHARACTER_SECTIONS.find((item) => item.id === section);
  const stats = useMemo(() => summarizeCharacterModel(model), [model]);
  const activeMotion = activeMotionId
    ? document.motions.find((motion) => motion.id === activeMotionId)
    : undefined;

  // 全局快捷键：撤销/重做/Esc 取消工具
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (modifier && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (modifier && key === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === 'Escape') {
        setTool('select');
        return;
      }
      if (event.code === 'Space' && !event.repeat && !modifier) {
        const uiState = useCharacterUiStore.getState();
        if (uiState.section !== 'motion' || !uiState.activeMotionId) return;
        const latestMotion = useEditorStore
          .getState()
          .project.characterModel.document.motions.find(
            (motion) => motion.id === uiState.activeMotionId,
          );
        if (!latestMotion) return;
        event.preventDefault();
        if (uiState.motionPlaying) {
          uiState.setMotionPlaying(false);
          return;
        }
        if (uiState.motionTimeMs >= latestMotion.durationMs - 1) uiState.setMotionTimeMs(0);
        uiState.setPreviewMode('motion');
        uiState.setMotionPlaying(true);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        const editorState = useEditorStore.getState();
        const uiState = useCharacterUiStore.getState();
        if (
          editorState.selection.kind === 'mesh' &&
          uiState.section === 'model' &&
          uiState.selectedVertices.length > 0
        ) {
          event.preventDefault();
          deleteSelectedMeshVertices();
          return;
        }
        if (uiState.section === 'motion' && uiState.selectedTimelineKey && uiState.activeMotionId) {
          event.preventDefault();
          const result = deleteMotionKey(
            editorState.project.characterModel,
            uiState.activeMotionId,
            uiState.selectedTimelineKey.trackIndex,
            uiState.selectedTimelineKey.keyIndex,
          );
          if (!result.ok) {
            uiState.setStatusMessage(result.error);
            return;
          }
          useEditorStore.getState().updateProject(
            (state) => ({ ...state, characterModel: result.project }),
            { history: true },
          );
          uiState.setSelectedTimelineKey(null);
          uiState.setStatusMessage('已删除关键帧');
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [undo, redo, setTool]);

  // 状态消息自动消失
  useEffect(() => {
    if (!statusMessage) return;
    const timer = window.setTimeout(() => setStatusMessage(null), 3200);
    return () => window.clearTimeout(timer);
  }, [statusMessage, setStatusMessage]);

  // 选择切换时清理顶点选择与不匹配的关键形编辑目标（选中参数时保留当前关键形目标）
  useEffect(() => {
    if (selection.kind !== 'mesh') setSelectedVertices([]);
    const currentKeyform = useCharacterUiStore.getState().activeKeyform;
    if (!currentKeyform || selection.kind === 'parameter') return;
    const matches =
      (currentKeyform.targetKind === 'mesh' && selection.kind === 'mesh') ||
      (currentKeyform.targetKind === 'deformer' && selection.kind === 'deformer');
    if (!matches || selection.id !== currentKeyform.targetId) setActiveKeyform(null);
  }, [selection.kind, selection.id, setSelectedVertices, setActiveKeyform]);

  // 动作被删除/切换后清理
  useEffect(() => {
    if (activeMotionId && !document.motions.some((motion) => motion.id === activeMotionId)) {
      useCharacterUiStore.getState().setActiveMotionId(null);
    }
  }, [document.motions, activeMotionId]);

  const togglePlayMotion = () => {
    if (!activeMotionId) return;
    if (motionPlaying) {
      setMotionPlaying(false);
      return;
    }
    if (activeMotion && motionTimeMs >= activeMotion.durationMs - 1) setMotionTimeMs(0);
    setPreviewMode('motion');
    setMotionPlaying(true);
  };

  const stopMotion = () => {
    setMotionPlaying(false);
    setMotionTimeMs(0);
    setPreviewMode('idle');
  };

  const selectManualMode = () => {
    setMotionPlaying(false);
    setPreviewMode('manual');
  };

  const selectIdleMode = () => {
    setMotionPlaying(false);
    setPreviewMode('idle');
  };

  // 拖拽 ArtMesh 顶点：静态编辑同步默认关键形；若正在编辑关键形则只改该关键形
  const handleVerticesMove = (
    meshId: string,
    moves: StageVertexMove[],
    phase: 'move' | 'end',
  ) => {
    const ui = useCharacterUiStore.getState();
    const currentModel = useEditorStore.getState().project.characterModel;
    const mesh = currentModel.document.artMeshes.find((item) => item.id === meshId);
    if (!mesh) {
      if (phase === 'end') endHistoryTransaction();
      return;
    }
    if (currentModel.meta.layers[mesh.image]?.locked) {
      if (phase === 'end') endHistoryTransaction();
      return;
    }
    const active = ui.activeKeyform;
    const rawActiveIndex =
      active && active.targetKind === 'mesh' && active.targetId === meshId ? active.index : undefined;
    const keyformCount = mesh.keyforms?.length ?? 0;
    const activeIndex =
      rawActiveIndex !== undefined && rawActiveIndex >= 0 && rawActiveIndex < keyformCount
        ? rawActiveIndex
        : undefined;
    const defaultIndex = findDefaultKeyformIndexForTarget(mesh, currentModel.document.parameters);
    const isDefaultKeyform = activeIndex !== undefined && activeIndex === defaultIndex;
    const keyformIndex =
      activeIndex !== undefined && activeIndex !== defaultIndex ? activeIndex : undefined;
    const parameterDefaults: Record<string, number> = {};
    for (const def of currentModel.document.parameters) {
      parameterDefaults[def.id] = def.default;
    }
    const nextMesh = moveMeshVertices(mesh, moves, { keyformIndex, parameterDefaults });
    updateProject((state) => {
      const model = state.characterModel;
      return {
        ...state,
        characterModel: {
          ...model,
          document: {
            ...model.document,
            artMeshes: model.document.artMeshes.map((item) =>
              item.id === meshId ? nextMesh : item,
            ),
          },
        },
      };
    });
    if (phase === 'end') {
      endHistoryTransaction();
      setStatusMessage(
        keyformIndex !== undefined
          ? `关键形 #${keyformIndex} 顶点已更新`
          : isDefaultKeyform
            ? `默认关键形 #${activeIndex} 与静止网格已同步更新`
            : '顶点位置已更新（绑定网格同步默认关键形）',
      );
    }
  };

  const handleAddVertex = (meshId: string, x: number, y: number) => {
    const currentModel = useEditorStore.getState().project.characterModel;
    const mesh = currentModel.document.artMeshes.find((item) => item.id === meshId);
    if (!mesh) return;
    if (currentModel.meta.layers[mesh.image]?.locked) {
      setStatusMessage(`图层「${mesh.image}」已锁定，请先解锁再编辑顶点`);
      return;
    }
    const result = addVertexToMesh(mesh, x, y);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    const nextMesh = result.mesh;
    updateProject(
      (state) => {
        const model = state.characterModel;
        return {
          ...state,
          characterModel: {
            ...model,
            document: {
              ...model.document,
              artMeshes: model.document.artMeshes.map((item) =>
                item.id === meshId ? nextMesh : item,
              ),
            },
          },
        };
      },
      { history: true },
    );
    setSelectedVertices([result.vertexIndex]);
    setStatusMessage(
      `已在「${mesh.name || mesh.id}」新增顶点 #${result.vertexIndex}（${nextMesh.vertices.length / 2} 顶点）`,
    );
  };

  // 在舞台框选区域创建 Warp 变形器
  const handleCreateWarp = (bounds: CharacterWarpBounds) => {
    const ui = useCharacterUiStore.getState();
    const currentProject = useEditorStore.getState().project;
    const result = createWarpDeformer(currentProject.characterModel, bounds, {
      cols: ui.warpCols,
      rows: ui.warpRows,
    });
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: 'deformer', id: result.deformer.id });
    setSelectedVertices([]);
    setActiveKeyform(null);
    ui.setTool('select');
    const warning = result.warnings[0] ? `（${result.warnings[0]}）` : '';
    setStatusMessage(
      `已创建 Warp「${result.deformer.id}」${result.deformer.cols}×${result.deformer.rows}${warning}`,
    );
  };

  // 在舞台点击位置创建 Rotation 变形器
  const handleCreateRotation = (pivot: { x: number; y: number }) => {
    const currentProject = useEditorStore.getState().project;
    const result = createRotationDeformer(currentProject.characterModel, pivot);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: 'deformer', id: result.deformer.id });
    setSelectedVertices([]);
    setActiveKeyform(null);
    useCharacterUiStore.getState().setTool('select');
    setStatusMessage(`已创建 Rotation「${result.deformer.id}」，枢轴位于 (${result.deformer.pivot.x}, ${result.deformer.pivot.y})`);
  };

  // 拖拽 Warp 控制点（坐标位于父级静止空间）；仅非默认关键形可自由编辑
  const handleDeformerControlMove = (
    deformerId: string,
    controlIndex: number,
    x: number,
    y: number,
    phase: 'move' | 'end',
  ) => {
    const currentModel = useEditorStore.getState().project.characterModel;
    const deformer = currentModel.document.deformers.find((item) => item.id === deformerId);
    if (!deformer || deformer.type !== 'warp') {
      if (phase === 'end') endHistoryTransaction();
      return;
    }
    const keyformIndex = activeDeformerKeyformIndex(deformerId);
    const result = setWarpControlPoint(deformer, controlIndex, x, y, {
      ...(keyformIndex !== undefined ? { keyformIndex } : {}),
      parameterDefaults: collectParameterDefaults(currentModel.document),
    });
    if (!result.ok) {
      if (phase === 'end') {
        endHistoryTransaction();
        setStatusMessage(result.error);
      }
      return;
    }
    const targetKeyformIndex =
      keyformIndex ??
      findDefaultDeformerKeyformIndex(
        deformer.bindings,
        deformer.keyforms,
        collectParameterDefaults(currentModel.document),
      );
    const beforeKeyform = deformer.keyforms?.[targetKeyformIndex];
    const afterKeyform = result.deformer.keyforms?.[targetKeyformIndex];
    const unchanged =
      (beforeKeyform?.points[controlIndex * 2] ?? 0) === (afterKeyform?.points[controlIndex * 2] ?? 0) &&
      (beforeKeyform?.points[controlIndex * 2 + 1] ?? 0) ===
        (afterKeyform?.points[controlIndex * 2 + 1] ?? 0);
    if (!unchanged) {
      updateProject((state) => {
        const model = state.characterModel;
        if (!model.document.deformers.some((item) => item.id === deformerId)) return state;
        return { ...state, characterModel: replaceDeformer(model, result.deformer) };
      });
    }
    if (phase === 'end') {
      endHistoryTransaction();
      if (!unchanged) {
        setStatusMessage(
          keyformIndex !== undefined
            ? `Warp 关键形 #${keyformIndex} 控制点 #${controlIndex} 已更新`
            : 'Warp 控制点已更新',
        );
      }
    }
  };

  // 拖拽 Rotation 枢轴（父级静止空间坐标）
  const handleDeformerPivotMove = (
    deformerId: string,
    x: number,
    y: number,
    phase: 'move' | 'end',
  ) => {
    const currentModel = useEditorStore.getState().project.characterModel;
    const deformer = currentModel.document.deformers.find((item) => item.id === deformerId);
    if (!deformer || deformer.type !== 'rotation') {
      if (phase === 'end') endHistoryTransaction();
      return;
    }
    const result = setRotationPivot(deformer, { x, y });
    if (!result.ok) {
      if (phase === 'end') {
        endHistoryTransaction();
        setStatusMessage(result.error);
      }
      return;
    }
    const pivotUnchanged =
      deformer.pivot.x === result.deformer.pivot.x && deformer.pivot.y === result.deformer.pivot.y;
    if (!pivotUnchanged) {
      updateProject((state) => {
        const model = state.characterModel;
        if (!model.document.deformers.some((item) => item.id === deformerId)) return state;
        return { ...state, characterModel: replaceDeformer(model, result.deformer) };
      });
    }
    if (phase === 'end') {
      endHistoryTransaction();
      if (!pivotUnchanged) {
        setStatusMessage(
          `Rotation「${deformerId}」枢轴 → (${result.deformer.pivot.x}, ${result.deformer.pivot.y})`,
        );
      }
    }
  };

  // 拖拽 Rotation 旋转手柄（绝对旋转角，y-up 逆时针为正）
  const handleDeformerRotateMove = (
    deformerId: string,
    rotation: number,
    phase: 'move' | 'end',
  ) => {
    const currentModel = useEditorStore.getState().project.characterModel;
    const deformer = currentModel.document.deformers.find((item) => item.id === deformerId);
    if (!deformer || deformer.type !== 'rotation') {
      if (phase === 'end') endHistoryTransaction();
      return;
    }
    const keyformIndex = activeDeformerKeyformIndex(deformerId);
    const result = setRotationTransform(
      deformer,
      { rotation },
      {
        ...(keyformIndex !== undefined ? { keyformIndex } : {}),
        parameterDefaults: collectParameterDefaults(currentModel.document),
      },
    );
    if (!result.ok) {
      if (phase === 'end') {
        endHistoryTransaction();
        setStatusMessage(result.error);
      }
      return;
    }
    const previousRotation =
      keyformIndex !== undefined
        ? resolveRotationKeyformTransform(deformer, keyformIndex).rotation
        : resolveRotationRest(deformer).rotation;
    const rotationUnchanged = Math.abs(previousRotation - rotation) < 1e-9;
    if (!rotationUnchanged) {
      updateProject((state) => {
        const model = state.characterModel;
        if (!model.document.deformers.some((item) => item.id === deformerId)) return state;
        return { ...state, characterModel: replaceDeformer(model, result.deformer) };
      });
    }
    if (phase === 'end') {
      endHistoryTransaction();
      if (!rotationUnchanged) {
        setStatusMessage(
          result.warnings[0] ??
            (keyformIndex !== undefined
              ? `Rotation 关键形 #${keyformIndex} 旋转 → ${Math.round(rotation * 100) / 100}°`
              : `Rotation restTransform 旋转 → ${Math.round(rotation * 100) / 100}°（默认关键形已同步）`),
        );
      }
    }
  };

  return (
    <div className="char-module" role="region" aria-label="角色模型">
      <header className="module-header char-module__header">
        <div className="module-heading">
          <h2 className="module-title">角色模型</h2>
          <p className="module-subtitle">
            {current?.hint ?? ''} · 图层 {model.images.length} · 网格 {stats.artMeshes} · 变形器{' '}
            {stats.deformers} · 参数 {document.parameters.length} · 动作 {document.motions.length}
          </p>
        </div>
        <div className="char-module__actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={undo}
            disabled={pastCount === 0}
            title="撤销 (Ctrl+Z)"
          >
            撤销
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={redo}
            disabled={futureCount === 0}
            title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
          >
            重做
          </button>
        </div>
        <div className="module-tabs" role="tablist" aria-label="角色模型分区">
          {CHARACTER_SECTIONS.map((item) => {
            const active = item.id === section;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? 'module-tab module-tab-active' : 'module-tab'}
                onClick={() => setSection(item.id)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      <div className="char-module__layout">
        <aside className="char-panel char-panel--left" aria-label="角色结构">
          <SectionSidebar section={section} />
        </aside>

        <section className="char-stage-wrap" aria-label="角色舞台">
          <div className="char-stage-bar">
            <div className="char-stage-bar__group">
              <span className="char-stage-bar__label">预览</span>
              <div className="char-segmented" role="group" aria-label="预览模式">
                <button
                  type="button"
                  className={previewMode === 'manual' ? 'is-active' : ''}
                  onClick={selectManualMode}
                >
                  手动
                </button>
                <button
                  type="button"
                  className={previewMode === 'idle' ? 'is-active' : ''}
                  onClick={selectIdleMode}
                >
                  待机
                </button>
                <button
                  type="button"
                  className={previewMode === 'motion' && activeMotionId ? 'is-active' : ''}
                  onClick={() => {
                    if (!activeMotionId) return;
                    setMotionPlaying(false);
                    setPreviewMode('motion');
                  }}
                  disabled={!activeMotionId}
                  title={activeMotionId ? '查看当前动作时间点' : '请先在左侧选择一个动作'}
                >
                  动作
                </button>
              </div>
            </div>

            {section === 'model' ? (
              <div className="char-stage-bar__group">
                <span className="char-stage-bar__label">工具</span>
                <div className="char-segmented" role="group" aria-label="网格工具">
                  <button
                    type="button"
                    className={tool === 'select' ? 'is-active' : ''}
                    onClick={() => setTool('select')}
                    title="选择网格/顶点并拖拽移动；Shift+拖拽框选顶点"
                  >
                    选择
                  </button>
                  <button
                    type="button"
                    className={tool === 'addVertex' ? 'is-active' : ''}
                    onClick={() => setTool('addVertex')}
                    title="在 ArtMesh 三角形内部点击插入顶点"
                  >
                    加顶点
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => deleteSelectedMeshVertices()}
                  disabled={selectedVertices.length === 0}
                  title="删除选中的顶点（Delete / Backspace）"
                >
                  删除顶点 ({selectedVertices.length})
                </button>
              </div>
            ) : null}

            {activeMotion && section !== 'motion' ? (
              <div className="char-stage-bar__group char-motion-transport">
                <button type="button" className="btn btn-sm btn-primary" onClick={togglePlayMotion}>
                  {motionPlaying ? '暂停' : '播放'}
                </button>
                <button type="button" className="btn btn-sm" onClick={stopMotion}>
                  停止
                </button>
                <label className="char-check">
                  <input
                    type="checkbox"
                    checked={loopPreview}
                    onChange={(event) => setLoopPreview(event.target.checked)}
                  />
                  循环
                </label>
                <span className="char-motion-time">
                  {(motionTimeMs / 1000).toFixed(2)}s / {(activeMotion.durationMs / 1000).toFixed(2)}s
                </span>
              </div>
            ) : null}

            <div className="char-stage-bar__group">
              <label className="char-check">
                <input
                  type="checkbox"
                  checked={showWireframe}
                  onChange={(event) => setShowWireframe(event.target.checked)}
                />
                线框
              </label>
              <label className="char-check">
                <input
                  type="checkbox"
                  checked={showDeformerGrid}
                  onChange={(event) => setShowDeformerGrid(event.target.checked)}
                />
                变形器网格
              </label>
              <label className="char-check">
                <input
                  type="checkbox"
                  checked={simulateSpeaking}
                  onChange={(event) => setSimulateSpeaking(event.target.checked)}
                />
                模拟口型
              </label>
              <label className="char-inline-field" title="预览口型语速倍率（桌面运行时为 1x）">
                <span>语速</span>
                <select
                  className="select"
                  aria-label="预览说话语速"
                  value={String(speechSpeed)}
                  disabled={!simulateSpeaking}
                  onChange={(event) => setSpeechSpeed(Number(event.target.value))}
                >
                  {PREVIEW_SPEED_OPTIONS.map((option) => (
                    <option key={option} value={String(option)}>
                      {option}x
                    </option>
                  ))}
                </select>
              </label>
              <label className="char-check" title="显示参数层调试面板（每层参数来源）">
                <input
                  type="checkbox"
                  checked={showLayerDebug}
                  onChange={(event) => setShowLayerDebug(event.target.checked)}
                />
                层级调试
              </label>
            </div>

            <div className="char-stage-bar__group">
              <label className="char-inline-field">
                <span>表情</span>
                <select
                  className="select"
                  value={previewExpressionId ?? ''}
                  onChange={(event) => setPreviewExpressionId(event.target.value || null)}
                >
                  <option value="">无</option>
                  {document.expressions.map((expression) => (
                    <option key={expression.id} value={expression.id}>
                      {expression.name || expression.id}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {statusMessage ? (
              <span className="char-status" role="status">
                {statusMessage}
              </span>
            ) : null}
          </div>

          <div className="char-stage-host">
            <ModelStage
              onBeginEdit={beginHistoryTransaction}
              onCreateWarp={handleCreateWarp}
              onCreateRotation={handleCreateRotation}
              onVerticesMove={handleVerticesMove}
              onDeformerControlMove={handleDeformerControlMove}
              onDeformerPivotMove={handleDeformerPivotMove}
              onDeformerRotateMove={handleDeformerRotateMove}
              onAddVertex={handleAddVertex}
            />
            <LayerDebugPanel />
          </div>

          {section === 'motion' && activeMotion ? <ParameterTimeline /> : null}
        </section>

        <aside className="char-panel char-panel--right" aria-label="角色属性">
          {section === 'model' && selection.kind === 'mesh' ? <MeshPropertiesCard /> : null}
          {section === 'model' && selection.kind !== 'mesh' && !activeKeyform ? (
            <ModelSettingsCard />
          ) : null}
          {section === 'deformer' && selection.kind === 'deformer' ? (
            <DeformerPropertiesCard />
          ) : null}
          {section === 'parameter' && selection.kind === 'parameter' ? (
            <ParameterPropertiesCard />
          ) : null}
          {section === 'motion' && activeMotion ? <MotionPropertiesCard /> : null}
          {section === 'expression' && selection.kind === 'expression' ? (
            <ExpressionPropertiesCard />
          ) : null}
          {section === 'physics' && selection.kind === 'physics' ? (
            <PhysicsPropertiesCard />
          ) : null}
          {section === 'export' ? <ModelExportPanel /> : null}
          {section !== 'export' ? <PreviewSettingsCard /> : null}
          {section !== 'export' ? <ParameterSliders /> : null}
        </aside>
      </div>
    </div>
  );
}


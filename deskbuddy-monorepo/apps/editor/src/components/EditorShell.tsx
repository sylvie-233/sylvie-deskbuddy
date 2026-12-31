'use client';

import { useEffect } from 'react';
import type { EditorProject } from '../lib';
import { parseProject, serializeProject } from '../lib';
import CharacterModule from '../modules/character/CharacterModule';
import ExportPanel from '../modules/export/ExportPanel';
import MappingPanel from '../modules/performance/MappingPanel';
import PerformanceModule from '../modules/performance/PerformanceModule';
import SpriteModule from '../modules/sprite/SpriteModule';
import type { Selection } from '../store/editorStore';
import { useEditorStore } from '../store/editorStore';
import Toolbar from './Toolbar';
import ValidationPanel from './ValidationPanel';
import { projectHasContent } from '../store/editorUtils';

const AUTOSAVE_KEY = 'deskbuddy.editor.autosave.v1';

function describeSelection(selection: Selection, project: EditorProject): string {
  if (selection.kind === null || selection.id === null) return '未选中对象';
  switch (selection.kind) {
    case 'source': {
      const item = project.sources.find((source) => source.id === selection.id);
      return item ? `原画：${item.name}` : '原画（已删除）';
    }
    case 'frame': {
      const item = project.frames.find((frame) => frame.id === selection.id);
      return item ? `帧：${item.name}` : '帧（已删除）';
    }
    case 'animation': {
      const item = project.animations.find((animation) => animation.id === selection.id);
      return item ? `动画：${item.name}` : '动画（已删除）';
    }
    case 'candidate': {
      const item = project.candidates.find((candidate) => candidate.id === selection.id);
      return item ? `候选：${item.id}` : '候选（已删除）';
    }
    case 'template': {
      const item = project.lineTemplates.find((template) => template.id === selection.id);
      return item ? `台词模板：${item.id}` : '台词模板（已删除）';
    }
    case 'mesh': {
      const item = project.characterModel.document.artMeshes.find((mesh) => mesh.id === selection.id);
      return item ? `ArtMesh：${item.name || item.id}` : 'ArtMesh（已删除）';
    }
    case 'deformer': {
      const item = project.characterModel.document.deformers.find((deformer) => deformer.id === selection.id);
      return item ? `变形器：${item.name || item.id}` : '变形器（已删除）';
    }
    case 'parameter': {
      const item = project.characterModel.document.parameters.find((parameter) => parameter.id === selection.id);
      return item ? `参数：${item.label || item.id}` : '参数（已删除）';
    }
    case 'motion': {
      const item = project.characterModel.document.motions.find((motion) => motion.id === selection.id);
      return item ? `动作：${item.name || item.id}` : '动作（已删除）';
    }
    case 'expression': {
      const item = project.characterModel.document.expressions.find((expression) => expression.id === selection.id);
      return item ? `表情：${item.name || item.id}` : '表情（已删除）';
    }
    case 'physics': {
      const item = project.characterModel.document.physics.find((entry) => entry.id === selection.id);
      return item ? `物理：${item.name || item.id}` : '物理（已删除）';
    }
    default:
      return '未选中对象';
  }
}

function formatUpdatedAt(updatedAt: number): string | null {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return null;
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 编辑器外壳：顶部工具栏 + 主工作区（按 activeTab 切换模块）+ 底部状态栏 + 校验抽屉。
 */
export default function EditorShell() {
  const activeTab = useEditorStore((state) => state.activeTab);
  const project = useEditorStore((state) => state.project);
  const selection = useEditorStore((state) => state.selection);

  const setProject = useEditorStore((state) => state.setProject);
  const updatedAtText = formatUpdatedAt(project.updatedAt);

  // 首次挂载：恢复浏览器本地自动保存（仅当初始工程无内容时）
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(AUTOSAVE_KEY);
      if (!raw) return;
      const state = useEditorStore.getState();
      if (projectHasContent(state.project) || state.project.updatedAt !== 0) return;
      const parsed = parseProject(raw);
      if (parsed.ok && projectHasContent(parsed.project)) {
        setProject(parsed.project);
      }
    } catch {
      // 本地自动保存损坏时忽略
    }
  }, [setProject]);

  // 工程变更后延迟写入自动保存
  useEffect(() => {
    if (project.updatedAt === 0) return;
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(AUTOSAVE_KEY, serializeProject(project));
      } catch {
        // 超出 localStorage 配额时静默跳过（不影响当前编辑）
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [project]);

  return (
    <div className="editor-root">
      <Toolbar />
      <main className="editor-main" aria-label="编辑器工作区">
        {activeTab === 'performance' ? (
          <PerformanceModule />
        ) : activeTab === 'character' ? (
          <CharacterModule />
        ) : activeTab === 'mapping' ? (
          <MappingPanel />
        ) : activeTab === 'export' ? (
          <ExportPanel />
        ) : (
          <SpriteModule />
        )}
      </main>
      <footer className="status-bar" aria-label="状态栏">
        <span className="status-item status-project" title={project.name}>
          <span className="status-dot" aria-hidden="true" />
          {project.name}
        </span>
        <span className="status-sep" aria-hidden="true">
          |
        </span>
        <span className="status-item">
          角色 图层 {project.characterModel.images.length} · 网格{' '}
          {project.characterModel.document.artMeshes.length} · 动作 {project.characterModel.document.motions.length} ·
          原画 {project.sources.length} · 帧 {project.frames.length} · 动画 {project.animations.length} · 候选{' '}
          {project.candidates.length} · 台词模板 {project.lineTemplates.length}
        </span>
        <span className="status-sep" aria-hidden="true">
          |
        </span>
        <span className="status-item status-selection">{describeSelection(selection, project)}</span>
        <span className="status-spacer" />
        <span className="status-item status-updated">
          {updatedAtText ? `最后修改 ${updatedAtText}` : '本地编辑模式 · 尚未修改（updatedAt=0）'}
        </span>
      </footer>
      <ValidationPanel />
    </div>
  );
}

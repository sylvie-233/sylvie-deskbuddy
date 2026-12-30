'use client';

import { useEditorStore } from '../../store/editorStore';
import AnimationTimeline from './AnimationTimeline';
import PropertiesPanel from './AssetTagForm';
import CanvasStage from './CanvasStage';
import ResourceLibrary from './ResourceLibrary';
import SourceSlicer from './SourceSlicer';

/**
 * 精灵表模块：左侧资源库、中央画布 / 切帧工具、右侧属性面板、底部帧时间线。
 * 所有编辑操作直接写入编辑器 store，校验结果即时更新。
 */
export default function SpriteModule() {
  const selection = useEditorStore((state) => state.selection);
  const project = useEditorStore((state) => state.project);

  const selectedSource =
    selection.kind === 'source'
      ? project.sources.find((source) => source.id === selection.id)
      : undefined;

  return (
    <div className="sprite-grid">
      <ResourceLibrary />
      <section className="center-panel" aria-label="画布与切帧">
        {selectedSource ? (
          <SourceSlicer key={selectedSource.id} source={selectedSource} />
        ) : (
          <CanvasStage />
        )}
      </section>
      <PropertiesPanel />
      <div className="timeline-area">
        <AnimationTimeline />
      </div>
    </div>
  );
}

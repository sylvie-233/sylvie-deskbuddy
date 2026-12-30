'use client';

import { useEffect, useMemo, useRef } from 'react';
import type { AnimationAsset, FrameAsset } from '../../lib';
import { useEditorStore } from '../../store/editorStore';
import { useLoadedImage } from './imageLoader';
import { clampFrameIndex, frameDurationAt, resolveAnimationFrames } from './spriteLogic';

const MAX_CANVAS_DIM = 4096;

function loopLabel(animation: AnimationAsset): string {
  if (!animation.loop) return '单次播放';
  if (animation.loopCount !== undefined) return `循环 ${animation.loopCount} 次`;
  return '无限循环';
}

export default function CanvasStage() {
  const selection = useEditorStore((state) => state.selection);
  const project = useEditorStore((state) => state.project);
  const preview = useEditorStore((state) => state.preview);
  const setPreview = useEditorStore((state) => state.setPreview);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const animation =
    selection.kind === 'animation'
      ? project.animations.find((item) => item.id === selection.id)
      : undefined;
  const selectedFrame =
    selection.kind === 'frame' ? project.frames.find((item) => item.id === selection.id) : undefined;

  const animationFrames = useMemo(
    () => (animation ? resolveAnimationFrames(project, animation) : []),
    [project, animation],
  );
  const frames: FrameAsset[] = animation ? animationFrames : selectedFrame ? [selectedFrame] : [];
  const framesLength = frames.length;
  const safeIndex =
    framesLength > 0 ? clampFrameIndex(preview.frameIndex, framesLength, animation?.loop ?? true) : 0;
  const currentFrame = framesLength > 0 ? frames[safeIndex] : undefined;
  const prevFrame = animation && preview.onionSkin && safeIndex > 0 ? frames[safeIndex - 1] : undefined;
  const baselineFrame = preview.baselineFrameId
    ? project.frames.find((item) => item.id === preview.baselineFrameId)
    : undefined;

  const currentSource = currentFrame
    ? project.sources.find((item) => item.id === currentFrame.sourceId)
    : undefined;
  const prevSource = prevFrame ? project.sources.find((item) => item.id === prevFrame.sourceId) : undefined;
  const baselineSource = baselineFrame
    ? project.sources.find((item) => item.id === baselineFrame.sourceId)
    : undefined;

  const currentImage = useLoadedImage(currentSource?.dataUrl ?? null);
  const prevImage = useLoadedImage(prevFrame ? (prevSource?.dataUrl ?? null) : null);
  const baselineImage = useLoadedImage(baselineFrame ? (baselineSource?.dataUrl ?? null) : null);

  const baseW = currentFrame?.w ?? 0;
  const baseH = currentFrame?.h ?? 0;
  const scale = preview.zoom / 100;
  const cssW = Math.max(1, Math.round(baseW * scale));
  const cssH = Math.max(1, Math.round(baseH * scale));
  const internalRatio = Math.min(2, MAX_CANVAS_DIM / Math.max(cssW, cssH, 1));
  const internalW = Math.max(1, Math.round(cssW * internalRatio));
  const internalH = Math.max(1, Math.round(cssH * internalRatio));

  // 播放循环：按各帧时长（frameDurations 覆盖或 1000/fps）推进，支持无限循环 / 指定次数 / 单次
  useEffect(() => {
    if (!preview.playing || !animation || framesLength === 0) return;

    let rafId = 0;
    let lastTs = performance.now();
    let accumulated = 0;
    let completedLoops = 0;
    let index = clampFrameIndex(
      useEditorStore.getState().preview.frameIndex,
      framesLength,
      animation.loop,
    );

    const tick = (now: number) => {
      accumulated += Math.max(0, now - lastTs);
      lastTs = now;
      let changed = false;
      let guard = 0;
      while (guard < 1000) {
        const duration = frameDurationAt(animation, index);
        if (accumulated < duration) break;
        accumulated -= duration;
        if (index + 1 < framesLength) {
          index += 1;
          changed = true;
        } else if (animation.loop) {
          if (animation.loopCount !== undefined && completedLoops + 1 >= animation.loopCount) {
            setPreview({ playing: false, frameIndex: index });
            return;
          }
          completedLoops += 1;
          index = 0;
          changed = true;
        } else {
          setPreview({ playing: false, frameIndex: index });
          return;
        }
        guard += 1;
      }
      if (changed) setPreview({ frameIndex: index });
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [preview.playing, animation, framesLength, setPreview]);

  // 绘制：洋葱皮（上一帧 35%）→ 基准帧（50%，按当前帧缩放居中）→ 当前帧
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, internalW, internalH);

    const paintStretched = (frame: FrameAsset | undefined, image: HTMLImageElement | null, alpha: number) => {
      if (!frame || !image) return;
      ctx.globalAlpha = alpha;
      ctx.drawImage(image, frame.x, frame.y, frame.w, frame.h, 0, 0, internalW, internalH);
    };
    const paintCentered = (frame: FrameAsset | undefined, image: HTMLImageElement | null, alpha: number) => {
      if (!frame || !image || !currentFrame) return;
      const ratio = currentFrame.w > 0 ? internalW / currentFrame.w : 1;
      const w = frame.w * ratio;
      const h = frame.h * ratio;
      ctx.globalAlpha = alpha;
      ctx.drawImage(
        image,
        frame.x,
        frame.y,
        frame.w,
        frame.h,
        (internalW - w) / 2,
        (internalH - h) / 2,
        w,
        h,
      );
    };

    paintStretched(prevFrame, prevImage, 0.35);
    paintCentered(baselineFrame, baselineImage, 0.5);
    paintStretched(currentFrame, currentImage, 1);
    ctx.globalAlpha = 1;
  }, [currentFrame, currentImage, prevFrame, prevImage, baselineFrame, baselineImage, internalW, internalH]);

  const stepFrame = (delta: number) => {
    if (!animation || framesLength === 0) return;
    const next = clampFrameIndex(safeIndex + delta, framesLength, animation.loop);
    setPreview({ frameIndex: next, playing: false });
  };

  const togglePlay = () => {
    if (!animation || framesLength === 0) return;
    if (preview.playing) {
      setPreview({ playing: false });
      return;
    }
    const atEnd =
      !animation.loop || (animation.loopCount !== undefined && safeIndex >= framesLength - 1);
    setPreview({ playing: true, frameIndex: atEnd ? 0 : safeIndex });
  };

  const loopText = animation ? loopLabel(animation) : '';
  const isPerformanceSelection = selection.kind === 'candidate' || selection.kind === 'template';

  return (
    <div className="stage">
      <div className="canvas-header">
        <div className="canvas-title">
          {animation ? (
            <>
              <span className="badge badge-accent">动画</span>
              <strong className="canvas-name" title={animation.name}>
                {animation.name}
              </strong>
              <span className="hint">
                {animationFrames.length} 帧 · {animation.fps} fps · {loopText}
              </span>
            </>
          ) : selectedFrame ? (
            <>
              <span className="badge badge-muted">帧</span>
              <strong className="canvas-name" title={selectedFrame.name}>
                {selectedFrame.name}
              </strong>
              <span className="hint">
                {selectedFrame.w}×{selectedFrame.h} · 锚点 ({selectedFrame.anchor.x.toFixed(2)},{' '}
                {selectedFrame.anchor.y.toFixed(2)})
              </span>
            </>
          ) : (
            <span className="hint">预览画布</span>
          )}
        </div>
        {animation && framesLength > 0 ? (
          <div className="frame-readout">
            <span>
              帧 {safeIndex + 1} / {framesLength}
            </span>
            <span className="frame-readout-dur">{frameDurationAt(animation, safeIndex)} ms</span>
          </div>
        ) : null}
      </div>

      <div className="canvas-viewport">
        {!currentFrame ? (
          <div className="canvas-empty">
            {isPerformanceSelection ? (
              <>
                <strong>当前选中项属于演出编排</strong>
                <p>请切换到「演出编排」标签页继续编辑，或在左侧选择动画或帧。</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setActiveTab('performance')}
                >
                  前往演出编排
                </button>
              </>
            ) : selection.kind === 'animation' && animation ? (
              <>
                <strong>动画「{animation.name}」还没有帧</strong>
                <p>在下方时间线选择可用帧并点击「添加帧」，或先在左侧导入原画并切帧。</p>
              </>
            ) : selection.kind === 'frame' ? (
              <>
                <strong>选中的帧不存在</strong>
                <p>该帧可能已被删除，请在左侧重新选择。</p>
              </>
            ) : (
              <>
                <strong>预览画布</strong>
                <p>从左侧选择动画预览播放，或选择帧查看静态画面；选择原画可进入切帧工具。</p>
                <p className="canvas-empty-tips">
                  播放 / 单帧步进 · 缩放 25%–400% · 透明棋盘格 · 洋葱皮 · 基准帧对照
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="stage-canvas-wrap" style={{ width: cssW, height: cssH }}>
            <canvas
              ref={canvasRef}
              className={
                preview.transparentBg ? 'stage-canvas checkerboard' : 'stage-canvas stage-canvas-solid'
              }
              width={internalW}
              height={internalH}
              style={{ width: cssW, height: cssH }}
              aria-label="角色动画预览画布"
            />
            {!currentImage ? (
              <div className="stage-canvas-overlay">
                {currentSource ? '图片加载中…' : '缺少原画资源'}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div className="canvas-controls">
        <div className="control-group">
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => stepFrame(-1)}
            disabled={!animation || framesLength <= 1}
            title="上一帧"
            aria-label="上一帧"
          >
            ◀
          </button>
          <button
            type="button"
            className="btn btn-primary btn-play"
            onClick={togglePlay}
            disabled={!animation || framesLength === 0}
            title={preview.playing ? '暂停' : '播放'}
            aria-label={preview.playing ? '暂停' : '播放'}
          >
            {preview.playing ? '暂停' : '播放'}
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => stepFrame(1)}
            disabled={!animation || framesLength <= 1}
            title="下一帧"
            aria-label="下一帧"
          >
            ▶
          </button>
          <label className="inline-field zoom-field">
            <span className="inline-label">缩放</span>
            <input
              type="range"
              min={25}
              max={400}
              step={5}
              value={preview.zoom}
              onChange={(event) => setPreview({ zoom: Number(event.target.value) })}
              aria-label="预览缩放百分比"
            />
            <span className="mono zoom-value">{preview.zoom}%</span>
          </label>
        </div>

        <div className="control-group">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={preview.transparentBg}
              onChange={(event) => setPreview({ transparentBg: event.target.checked })}
            />
            <span>透明棋盘格</span>
          </label>
          <label className="checkbox" title="以 35% 不透明度叠加显示上一帧">
            <input
              type="checkbox"
              checked={preview.onionSkin}
              onChange={(event) => setPreview({ onionSkin: event.target.checked })}
              disabled={!animation}
            />
            <span>洋葱皮</span>
          </label>
          <label className="inline-field">
            <span className="inline-label">基准帧</span>
            <select
              className="select select-sm"
              value={baselineFrame ? baselineFrame.id : ''}
              onChange={(event) => setPreview({ baselineFrameId: event.target.value || null })}
              aria-label="基准帧比对"
            >
              <option value="">无</option>
              {project.frames.map((frame, index) => (
                <option key={`${frame.id}-${index}`} value={frame.id}>
                  {frame.name}（{frame.w}×{frame.h}）
                </option>
              ))}
            </select>
          </label>
          {baselineFrame ? <span className="badge badge-info">基准叠加 50%</span> : null}
        </div>
      </div>
    </div>
  );
}

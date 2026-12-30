'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { Rect, SpriteSource } from '../../lib';
import { clampRect, sliceGridRects } from '../../lib';
import NumberField from '../../components/NumberField';
import { useEditorStore } from '../../store/editorStore';
import { useLoadedImage } from './imageLoader';
import { addManualFrame, rectFromPoints, sliceSourceByGrid } from './spriteLogic';

interface Point {
  x: number;
  y: number;
}

interface StatusMessage {
  tone: 'ok' | 'error' | 'info';
  text: string;
}

interface SourceSlicerProps {
  source: SpriteSource;
}

export default function SourceSlicer({ source }: SourceSlicerProps) {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const image = useLoadedImage(source.dataUrl);

  const [columns, setColumns] = useState(4);
  const [rows, setRows] = useState(1);
  const [margin, setMargin] = useState(0);
  const [spacing, setSpacing] = useState(0);
  const [manualRect, setManualRect] = useState<Rect | null>(null);
  const [drag, setDrag] = useState<{ start: Point; current: Point } | null>(null);
  const [status, setStatus] = useState<StatusMessage | null>(null);

  const validSource = source.width > 0 && source.height > 0;

  const grid = useMemo(() => {
    if (!validSource) return { rects: [] as Rect[], error: '原画尺寸无效' as string | null };
    try {
      const rects = sliceGridRects(source.width, source.height, { columns, rows, margin, spacing });
      return { rects, error: null as string | null };
    } catch (error) {
      return {
        rects: [] as Rect[],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [source.width, source.height, validSource, columns, rows, margin, spacing]);

  const existingFrames = useMemo(
    () => project.frames.filter((frame) => frame.sourceId === source.id),
    [project.frames, source.id],
  );

  const dragRect = useMemo<Rect | null>(() => {
    if (!drag) return null;
    return rectFromPoints(drag.start, drag.current);
  }, [drag]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const lineWidth = Math.max(1, Math.round(canvas.width / 640));

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (image) ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    // 已有帧：琥珀色虚线
    if (existingFrames.length > 0) {
      ctx.save();
      ctx.lineWidth = lineWidth;
      ctx.setLineDash([lineWidth * 4, lineWidth * 3]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)';
      for (const frame of existingFrames) {
        ctx.strokeRect(frame.x + lineWidth / 2, frame.y + lineWidth / 2, Math.max(0, frame.w - lineWidth), Math.max(0, frame.h - lineWidth));
      }
      ctx.restore();
    }

    // 网格预览：青色
    if (grid.rects.length > 0) {
      ctx.save();
      ctx.lineWidth = lineWidth;
      ctx.strokeStyle = 'rgba(94, 234, 212, 0.9)';
      for (const rect of grid.rects) {
        ctx.strokeRect(rect.x + lineWidth / 2, rect.y + lineWidth / 2, Math.max(0, rect.w - lineWidth), Math.max(0, rect.h - lineWidth));
      }
      ctx.restore();
    }

    // 手动框选：天蓝色半透明填充
    const activeRect = dragRect ?? manualRect;
    if (activeRect && activeRect.w > 0 && activeRect.h > 0) {
      ctx.save();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 1)';
      ctx.lineWidth = lineWidth * 2;
      ctx.fillRect(activeRect.x, activeRect.y, activeRect.w, activeRect.h);
      ctx.strokeRect(
        activeRect.x + lineWidth,
        activeRect.y + lineWidth,
        Math.max(0, activeRect.w - lineWidth * 2),
        Math.max(0, activeRect.h - lineWidth * 2),
      );
      ctx.restore();
    }
  }, [image, existingFrames, grid, manualRect, dragRect]);

  const toSourcePoint = (event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    const x = Math.floor((event.clientX - rect.left) * scaleX);
    const y = Math.floor((event.clientY - rect.top) * scaleY);
    return {
      x: Math.min(source.width, Math.max(0, x)),
      y: Math.min(source.height, Math.max(0, y)),
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = toSourcePoint(event);
    setDrag({ start: point, current: point });
    setManualRect(null);
    setStatus(null);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drag) return;
    const point = toSourcePoint(event);
    setDrag({ start: drag.start, current: point });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drag) return;
    const point = toSourcePoint(event);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 指针捕获可能已由浏览器释放，忽略即可
    }
    const raw = rectFromPoints(drag.start, point);
    const clamped = clampRect(raw, source.width, source.height);
    setDrag(null);
    if (clamped.w >= 2 && clamped.h >= 2) {
      setManualRect(clamped);
      setStatus({ tone: 'info', text: '已框选区域，点击「添加为帧」生成帧。' });
    } else {
      setManualRect(null);
    }
  };

  const handlePointerCancel = () => {
    setDrag(null);
  };

  const handleSliceGrid = () => {
    if (grid.error) {
      setStatus({ tone: 'error', text: `网格参数无效：${grid.error}` });
      return;
    }
    const base = useEditorStore.getState().project;
    const result = sliceSourceByGrid(base, source.id, { columns, rows, margin, spacing });
    if (result.error) {
      setStatus({ tone: 'error', text: result.error });
      return;
    }
    updateProject(() => result.project);
    const previewNames = result.added.slice(0, 3).map((frame) => frame.name).join('、');
    setStatus({
      tone: 'ok',
      text: `已按网格添加 ${result.added.length} 个帧：${previewNames}${result.added.length > 3 ? ' 等' : ''}`,
    });
  };

  const handleAddManual = () => {
    if (!manualRect) return;
    const base = useEditorStore.getState().project;
    const result = addManualFrame(base, source.id, manualRect);
    if (result.error || !result.frame) {
      setStatus({ tone: 'error', text: result.error ?? '添加帧失败' });
      return;
    }
    updateProject(() => result.project);
    setManualRect(null);
    setStatus({
      tone: 'ok',
      text: `已添加帧「${result.frame.name}」（${result.frame.w}×${result.frame.h}，x=${result.frame.x}，y=${result.frame.y}）`,
    });
  };

  const firstRect = grid.rects[0];

  return (
    <div className="slicer">
      <div className="slicer-header">
        <div className="canvas-title">
          <span className="badge badge-accent">切帧工具</span>
          <strong className="canvas-name" title={source.name}>
            {source.name}
          </strong>
          <span className="hint">
            {source.width}×{source.height} · 已有 {existingFrames.length} 帧
          </span>
        </div>
        <div className="slicer-grid-controls">
          <label className="field-inline">
            <span>列</span>
            <NumberField
              value={columns}
              onChange={(value) => {
                if (value !== null) setColumns(Math.max(1, Math.round(value)));
              }}
              min={1}
              max={64}
              step={1}
              ariaLabel="网格列数"
            />
          </label>
          <label className="field-inline">
            <span>行</span>
            <NumberField
              value={rows}
              onChange={(value) => {
                if (value !== null) setRows(Math.max(1, Math.round(value)));
              }}
              min={1}
              max={64}
              step={1}
              ariaLabel="网格行数"
            />
          </label>
          <label className="field-inline">
            <span>边距</span>
            <NumberField
              value={margin}
              onChange={(value) => {
                if (value !== null) setMargin(Math.max(0, Math.round(value)));
              }}
              min={0}
              max={4096}
              step={1}
              ariaLabel="网格外边距（像素）"
            />
          </label>
          <label className="field-inline">
            <span>间距</span>
            <NumberField
              value={spacing}
              onChange={(value) => {
                if (value !== null) setSpacing(Math.max(0, Math.round(value)));
              }}
              min={0}
              max={4096}
              step={1}
              ariaLabel="网格单元间距（像素）"
            />
          </label>
          <button type="button" className="btn btn-primary" onClick={handleSliceGrid} disabled={Boolean(grid.error)}>
            按网格切分
          </button>
        </div>
      </div>

      <div className="canvas-viewport">
        {validSource ? (
          <canvas
            ref={canvasRef}
            className="slicer-canvas"
            width={source.width}
            height={source.height}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            aria-label="原画切帧画布"
          />
        ) : (
          <div className="canvas-empty">
            <strong>原画尺寸无效</strong>
            <p>该原画宽高必须大于 0，请重新导入。</p>
          </div>
        )}
        {validSource && !image ? <div className="canvas-viewport-overlay">图片加载中…</div> : null}
      </div>

      <div className="slicer-footer">
        <div className="slicer-info">
          <span className="hint">在画布上按住拖拽可手动框选；琥珀色虚线为已有帧，青色为网格预览。</span>
          <span className="badge badge-muted">
            网格 {grid.rects.length} 格
            {firstRect ? ` · 单元 ${firstRect.w}×${firstRect.h}` : ''}
          </span>
          {grid.error ? <span className="badge badge-error">{grid.error}</span> : null}
          {manualRect ? (
            <span className="badge badge-accent">
              框选 x={manualRect.x} y={manualRect.y} · {manualRect.w}×{manualRect.h}
            </span>
          ) : null}
        </div>
        <div className="slicer-actions">
          {manualRect ? (
            <button type="button" className="btn btn-sm" onClick={() => setManualRect(null)}>
              清除框选
            </button>
          ) : null}
          <button type="button" className="btn btn-sm btn-primary" onClick={handleAddManual} disabled={!manualRect}>
            添加为帧
          </button>
        </div>
      </div>

      {status ? (
        <div className={`slicer-status ${status.tone === 'error' ? 'slicer-status-error' : status.tone === 'ok' ? 'slicer-status-ok' : 'slicer-status-info'}`}>
          {status.text}
        </div>
      ) : null}
    </div>
  );
}

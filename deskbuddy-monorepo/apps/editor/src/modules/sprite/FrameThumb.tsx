'use client';

import { useEffect, useRef } from 'react';
import type { FrameAsset, SpriteSource } from '../../lib';
import { useLoadedImage } from './imageLoader';

export interface FrameThumbProps {
  frame: FrameAsset;
  source?: SpriteSource;
  className?: string;
}

const MAX_INTERNAL_DIM = 160;

/** 帧缩略图：从缓存原画中裁剪帧区域绘制到小 canvas */
export default function FrameThumb({ frame, source, className }: FrameThumbProps) {
  const image = useLoadedImage(source?.dataUrl ?? null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const ratio = frame.w > 0 && frame.h > 0 ? frame.w / frame.h : 1;
  const width = ratio >= 1 ? MAX_INTERNAL_DIM : Math.max(1, Math.round(MAX_INTERNAL_DIM * ratio));
  const height = ratio >= 1 ? Math.max(1, Math.round(MAX_INTERNAL_DIM / ratio)) : MAX_INTERNAL_DIM;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!image) return;
    if (frame.w <= 0 || frame.h <= 0) return;
    ctx.drawImage(image, frame.x, frame.y, frame.w, frame.h, 0, 0, canvas.width, canvas.height);
  }, [image, frame.x, frame.y, frame.w, frame.h]);

  return (
    <span className={className ? `frame-thumb ${className}` : 'frame-thumb'}>
      <canvas ref={canvasRef} width={width} height={height} aria-hidden="true" />
    </span>
  );
}

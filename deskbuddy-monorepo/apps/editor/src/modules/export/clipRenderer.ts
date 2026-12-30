/**
 * 预览成片 Canvas 绘制（仅在浏览器端由组件调用；纯绘制逻辑不依赖 React）。
 * 绘制背景、角色动画帧/占位、气泡台词、特效星形与底部时间线进度。
 */
import type { ClipScene } from './exportHelpers';
import { bubbleActiveAt, clipProgress, effectActiveAt, frameIndexAtTime } from './exportHelpers';

const FONT_SANS =
  "'Inter', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif";
const FONT_MONO = "'JetBrains Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace";

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  const paragraphs = text.split(/\r?\n/);
  for (const paragraph of paragraphs) {
    if (lines.length >= maxLines) break;
    if (paragraph.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const char of Array.from(paragraph)) {
      const candidate = current + char;
      if (current.length > 0 && ctx.measureText(candidate).width > maxWidth) {
        lines.push(current);
        current = char;
        if (lines.length >= maxLines) break;
      } else {
        current = candidate;
      }
    }
    if (lines.length < maxLines && current.length > 0) lines.push(current);
  }
  if (lines.length > maxLines) lines.length = maxLines;
  if (lines.length === maxLines) {
    const original = text.replace(/\s+/g, '');
    const rendered = lines.join('');
    if (rendered.length < original.length && lines.length > 0) {
      const lastIndex = lines.length - 1;
      const last = lines[lastIndex] ?? '';
      lines[lastIndex] = `${last.slice(0, Math.max(0, last.length - 1))}…`;
    }
  }
  return lines;
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  rotation: number,
): void {
  const points = 5;
  ctx.beginPath();
  for (let index = 0; index < points * 2; index += 1) {
    const radius = index % 2 === 0 ? outer : inner;
    const angle = rotation + (Math.PI * index) / points;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

function effectColor(name: string, index: number): string {
  const lower = name.toLowerCase();
  if (lower.includes('heart') || lower.includes('love')) return '#fb7185';
  if (lower.includes('sparkle') || lower.includes('star') || lower.includes('confetti')) return '#fde68a';
  if (lower.includes('question') || lower.includes('dots')) return '#93c5fd';
  if (lower.includes('anger') || lower.includes('exclaim')) return '#f87171';
  const palette = ['#5eead4', '#fde68a', '#f9a8d4', '#93c5fd', '#c4b5fd'];
  return palette[index % palette.length] ?? '#5eead4';
}

function drawBackground(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, '#0c111b');
  gradient.addColorStop(0.6, '#121b2a');
  gradient.addColorStop(1, '#0e1522');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  // 柔光与网格，避免纯色背景
  const glow = ctx.createRadialGradient(width * 0.5, height * 0.56, 10, width * 0.5, height * 0.56, 190);
  glow.addColorStop(0, 'rgba(94, 234, 212, 0.14)');
  glow.addColorStop(1, 'rgba(94, 234, 212, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
  ctx.lineWidth = 1;
  for (let x = 24; x < width; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
    ctx.stroke();
  }
  for (let y = 24; y < height; y += 24) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
    ctx.stroke();
  }
}

function drawPlaceholderCharacter(
  ctx: CanvasRenderingContext2D,
  scene: ClipScene,
  cx: number,
  groundY: number,
): void {
  const bodyW = 150;
  const bodyH = 150;
  const x = cx - bodyW / 2;
  const y = groundY - bodyH;
  ctx.save();
  ctx.fillStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.strokeStyle = 'rgba(94, 234, 212, 0.5)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  roundRectPath(ctx, x, y, bodyW, bodyH, 26);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);

  // 简化头像轮廓
  ctx.fillStyle = 'rgba(94, 234, 212, 0.2)';
  ctx.beginPath();
  ctx.arc(cx, y + 56, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(94, 234, 212, 0.5)';
  ctx.beginPath();
  ctx.arc(cx - 12, y + 52, 4, 0, Math.PI * 2);
  ctx.arc(cx + 12, y + 52, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(94, 234, 212, 0.55)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(cx, y + 58, 14, 0.2 * Math.PI, 0.8 * Math.PI);
  ctx.stroke();

  ctx.fillStyle = '#cbd5e1';
  ctx.font = `600 13px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`动作：${scene.actionLabel}`, cx, y + 112);
  ctx.fillStyle = '#94a3b8';
  ctx.font = `11.5px ${FONT_SANS}`;
  ctx.fillText(`表情：${scene.emotionLabel} · 暂无可播放帧（占位）`, cx, y + 132);
  ctx.restore();
}

function drawCharacter(
  ctx: CanvasRenderingContext2D,
  scene: ClipScene,
  images: ReadonlyMap<string, HTMLImageElement>,
  elapsedMs: number,
  width: number,
  height: number,
): void {
  const cx = width / 2;
  const groundY = height - 66;
  const maxW = 250;
  const maxH = 205;

  // 地面阴影
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
  ctx.beginPath();
  ctx.ellipse(cx, groundY + 4, 86, 14, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const frameElapsed = scene.durationMs > 0 && elapsedMs > scene.durationMs
    ? elapsedMs - scene.durationMs
    : elapsedMs;
  const frameIndex = frameIndexAtTime(scene.animation, scene.frames.length, frameElapsed);
  const frameRef = scene.frames[frameIndex];
  const image = frameRef?.dataUrl ? images.get(frameRef.dataUrl) : undefined;

  if (!frameRef || !image) {
    drawPlaceholderCharacter(ctx, scene, cx, groundY);
    return;
  }

  const scale = Math.min(maxW / Math.max(1, image.naturalWidth), maxH / Math.max(1, image.naturalHeight), 2.4);
  const drawW = Math.max(1, image.naturalWidth * scale);
  const drawH = Math.max(1, image.naturalHeight * scale);
  const dx = cx - drawW / 2;
  const dy = groundY - drawH;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(image, dx, dy, drawW, drawH);
  ctx.restore();
}

function drawBubble(
  ctx: CanvasRenderingContext2D,
  scene: ClipScene,
  elapsedMs: number,
  width: number,
): void {
  if (!bubbleActiveAt(scene.beat, scene.durationMs, scene.bubbleDurationMs, elapsedMs)) return;
  const text = scene.lineText.trim().length > 0 ? scene.lineText : '（无台词）';
  const maxBubbleW = width - 48;
  const paddingX = 14;
  const paddingY = 10;
  const lineHeight = 20;
  const fontSize = 14;

  ctx.save();
  ctx.font = `500 ${fontSize}px ${FONT_SANS}`;
  const lines = wrapText(ctx, text, maxBubbleW - paddingX * 2, 3);
  const textWidth = lines.reduce((max, line) => Math.max(max, ctx.measureText(line).width), 0);
  const bubbleW = Math.min(maxBubbleW, Math.max(120, Math.ceil(textWidth) + paddingX * 2));
  const bubbleH = paddingY * 2 + Math.max(1, lines.length) * lineHeight;
  const bubbleX = (width - bubbleW) / 2;
  const bubbleY = 18;

  // 出现时的轻微淡入
  const start = Math.max(0, scene.beat.lineDelayMs);
  const fade = Math.min(1, Math.max(0, (elapsedMs - start) / 100));
  ctx.globalAlpha = fade;

  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = scene.lineMissing ? 'rgba(24, 30, 42, 0.94)' : 'rgba(17, 24, 36, 0.95)';
  roundRectPath(ctx, bubbleX, bubbleY, bubbleW, bubbleH, 12);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = scene.lineMissing ? 'rgba(251, 191, 36, 0.55)' : 'rgba(94, 234, 212, 0.62)';
  if (scene.lineMissing) ctx.setLineDash([5, 4]);
  roundRectPath(ctx, bubbleX, bubbleY, bubbleW, bubbleH, 12);
  ctx.stroke();
  ctx.setLineDash([]);

  // 气泡尾巴
  const tailX = bubbleX + bubbleW / 2;
  ctx.beginPath();
  ctx.moveTo(tailX - 8, bubbleY + bubbleH - 1);
  ctx.lineTo(tailX, bubbleY + bubbleH + 10);
  ctx.lineTo(tailX + 8, bubbleY + bubbleH - 1);
  ctx.closePath();
  ctx.fillStyle = scene.lineMissing ? 'rgba(24, 30, 42, 0.94)' : 'rgba(17, 24, 36, 0.95)';
  ctx.fill();
  ctx.strokeStyle = scene.lineMissing ? 'rgba(251, 191, 36, 0.55)' : 'rgba(94, 234, 212, 0.62)';
  ctx.beginPath();
  ctx.moveTo(tailX - 8, bubbleY + bubbleH - 1);
  ctx.lineTo(tailX, bubbleY + bubbleH + 10);
  ctx.lineTo(tailX + 8, bubbleY + bubbleH - 1);
  ctx.stroke();

  ctx.fillStyle = scene.lineMissing ? '#fde68a' : '#e6edf6';
  ctx.font = `500 ${fontSize}px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, index) => {
    ctx.fillText(line, bubbleX + bubbleW / 2, bubbleY + paddingY + lineHeight * (index + 0.5));
  });
  ctx.restore();
}

function drawEffects(
  ctx: CanvasRenderingContext2D,
  scene: ClipScene,
  elapsedMs: number,
  width: number,
  height: number,
): void {
  if (!effectActiveAt(scene.beat, scene.durationMs, scene.effects.length, elapsedMs)) return;
  const cx = width / 2;
  const cy = height * 0.55;
  const count = Math.min(8, 4 + scene.effects.length * 2);
  ctx.save();
  for (let index = 0; index < count; index += 1) {
    const effectName = scene.effects[index % scene.effects.length] ?? 'sparkle';
    const color = effectColor(effectName, index);
    const baseAngle = (Math.PI * 2 * index) / count;
    const orbit = 108 + ((index * 13) % 30);
    const angle = baseAngle + elapsedMs * 0.0016;
    const x = cx + Math.cos(angle) * orbit;
    const y = cy + Math.sin(angle) * orbit * 0.62;
    const pulse = 0.75 + 0.25 * Math.sin(elapsedMs * 0.008 + index * 1.7);
    const size = (7 + (index % 3) * 2.5) * pulse;

    ctx.globalAlpha = 0.55 + 0.35 * pulse;
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    drawStar(ctx, x, y, size, size * 0.45, angle * 0.8 + index);
  }
  ctx.restore();
}

function drawProgress(
  ctx: CanvasRenderingContext2D,
  scene: ClipScene,
  elapsedMs: number,
  clipDurationMs: number,
  width: number,
  height: number,
): void {
  const x = 24;
  const barW = width - 48;
  const barY = height - 20;
  const barH = 6;
  const progress = clipProgress(elapsedMs, clipDurationMs);

  ctx.save();
  // 状态行
  const effectSummary = scene.effects.length > 0 ? ` · 特效 ${scene.effects.join('/')}` : '';
  ctx.fillStyle = '#a8b5c8';
  ctx.font = `11.5px ${FONT_SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const statusText = `${scene.actionLabel} · ${scene.emotionLabel}${effectSummary}`;
  ctx.fillText(statusText, x, barY - 14);

  const timeText = elapsedMs > scene.durationMs && scene.durationMs > 0
    ? `已回落待机 · ${Math.round(elapsedMs)} / ${Math.round(clipDurationMs)} ms`
    : `${Math.min(Math.round(elapsedMs), Math.round(scene.durationMs))} / ${Math.round(scene.durationMs)} ms`;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#74839a';
  ctx.font = `11px ${FONT_MONO}`;
  ctx.fillText(timeText, width - 24, barY - 14);

  // 轨道
  ctx.fillStyle = 'rgba(148, 163, 184, 0.2)';
  roundRectPath(ctx, x, barY, barW, barH, 3);
  ctx.fill();

  // 节拍刻度（按 clipDuration 映射）
  const markers: Array<{ ms: number; color: string }> = [
    { ms: scene.beat.lineDelayMs, color: '#5eead4' },
    { ms: scene.beat.actionStartMs, color: '#38bdf8' },
    { ms: scene.beat.effectStartMs, color: '#fbbf24' },
  ];
  if (clipDurationMs > 0) {
    for (const marker of markers) {
      if (marker.ms <= 0 || marker.ms > clipDurationMs) continue;
      const mx = x + (Math.min(clipDurationMs, marker.ms) / clipDurationMs) * barW;
      ctx.fillStyle = marker.color;
      ctx.fillRect(mx - 1, barY - 2, 2, barH + 4);
    }
  }

  // 进度
  if (progress > 0) {
    const gradient = ctx.createLinearGradient(x, 0, x + barW, 0);
    gradient.addColorStop(0, '#2dd4bf');
    gradient.addColorStop(1, '#38bdf8');
    ctx.fillStyle = gradient;
    roundRectPath(ctx, x, barY, Math.max(3, barW * progress), barH, 3);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * 绘制预览成片某一时刻的画面（480×360 逻辑尺寸；调用方可按需缩放 canvas 但保持同一坐标系）。
 * 纯绘制函数，不读写全局状态。
 */
export function drawClipFrame(
  ctx: CanvasRenderingContext2D,
  scene: ClipScene,
  images: ReadonlyMap<string, HTMLImageElement>,
  elapsedMs: number,
  clipDurationMs: number,
  width: number,
  height: number,
): void {
  const safeElapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  drawBackground(ctx, width, height);
  drawCharacter(ctx, scene, images, safeElapsed, width, height);
  drawEffects(ctx, scene, safeElapsed, width, height);
  drawBubble(ctx, scene, safeElapsed, width);
  drawProgress(ctx, scene, safeElapsed, clipDurationMs, width, height);
  ctx.restore();
}

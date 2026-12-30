'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EVENT_LABEL_TEXT, encodeGifFrames } from '../../lib';
import type { GifFrame } from '../../lib';
import { downloadBlob } from '../../components/download';
import { useEditorStore } from '../../store/editorStore';
import { errorMessage } from '../../store/editorUtils';
import { loadImage } from '../sprite/imageLoader';
import { drawClipFrame } from './clipRenderer';
import {
  CLIP_DURATION_OPTIONS,
  CLIP_FPS,
  CLIP_HEIGHT,
  CLIP_WIDTH,
  clipFrameTimes,
  formatByteSize,
  prepareClipScene,
} from './exportHelpers';
import type { ClipScene } from './exportHelpers';

/** WebM 不支持时的固定提示文案（保持与验收口径一致） */
const WEBM_UNSUPPORTED_MESSAGE = '当前浏览器不支持 WebM 录制，请使用 GIF 导出';

/** 非播放状态下展示“台词/动作同时可见”的静帧时间点 */
function previewStillTime(scene: ClipScene, clipDurationMs: number): number {
  const middle = scene.durationMs > 0 ? scene.durationMs * 0.5 : clipDurationMs * 0.5;
  return Math.min(clipDurationMs, Math.max(middle, scene.beat.lineDelayMs + 150));
}

function durationOptionLabel(durationMs: number): string {
  return `${durationMs / 1000} 秒`;
}

/**
 * 导出预览成片：480×360 Canvas 预览、所选时长播放、
 * GIF（10fps 逐帧捕获）与 WebM（MediaRecorder 实时录制）导出。
 */
export default function PreviewClipExporter() {
  const project = useEditorStore((state) => state.project);
  const simulation = useEditorStore((state) => state.simulation);
  const simulationPickedId = simulation?.picked?.id ?? null;

  const [candidateId, setCandidateId] = useState<string>(() => {
    const state = useEditorStore.getState();
    const pickedId = state.simulation?.picked?.id;
    if (pickedId && state.project.candidates.some((item) => item.id === pickedId)) return pickedId;
    return state.project.candidates[0]?.id ?? '';
  });
  const [clipDuration, setClipDuration] = useState<number>(3000);
  const [playing, setPlaying] = useState(false);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [imagesVersion, setImagesVersion] = useState(0);
  const [busy, setBusy] = useState<'gif' | 'webm' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [webmSupported, setWebmSupported] = useState<boolean | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const playheadRef = useRef(0);
  const playingRef = useRef(false);
  const recordingRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timersRef = useRef<Set<number>>(new Set());
  const mountedRef = useRef(true);

  const effectiveCandidate = useMemo(() => {
    return (
      project.candidates.find((item) => item.id === candidateId) ??
      (simulationPickedId ? project.candidates.find((item) => item.id === simulationPickedId) : undefined) ??
      project.candidates[0]
    );
  }, [project.candidates, candidateId, simulationPickedId]);

  const scene = useMemo(() => {
    if (!effectiveCandidate) return null;
    return prepareClipScene(project, effectiveCandidate, simulation);
  }, [project, effectiveCandidate, simulation]);

  // 浏览器端能力检测（仅在 effect 中访问 MediaRecorder）
  useEffect(() => {
    if (typeof MediaRecorder === 'undefined') {
      setWebmSupported(false);
      return;
    }
    if (typeof HTMLCanvasElement === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') {
      setWebmSupported(false);
      return;
    }
    const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    setWebmSupported(candidates.some((type) => MediaRecorder.isTypeSupported(type)));
  }, []);

  const drawAt = useCallback(
    (elapsedMs: number) => {
      const canvas = canvasRef.current;
      if (!canvas || !scene) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      drawClipFrame(ctx, scene, imagesRef.current, elapsedMs, clipDuration, CLIP_WIDTH, CLIP_HEIGHT);
    },
    [scene, clipDuration],
  );

  const stopPlayback = useCallback(() => {
    playingRef.current = false;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setPlaying(false);
  }, []);

  // 为场景中的帧加载原画（失败时保留占位绘制）
  useEffect(() => {
    if (!scene) return;
    let cancelled = false;
    const urls = Array.from(
      new Set(
        scene.frames
          .map((item) => item.dataUrl)
          .filter((url): url is string => typeof url === 'string' && url.length > 0),
      ),
    );
    const missing = urls.filter((url) => !imagesRef.current.has(url));
    if (missing.length === 0) {
      setImagesVersion((version) => version + 1);
      return;
    }
    Promise.all(
      missing.map(async (url) => {
        try {
          const image = await loadImage(url);
          if (!cancelled) imagesRef.current.set(url, image);
        } catch {
          // 单帧加载失败不阻断预览：绘制层会显示占位
        }
      }),
    ).then(() => {
      if (!cancelled) setImagesVersion((version) => version + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [scene]);

  // 场景或成片时长变化：停止播放并回到静帧
  useEffect(() => {
    stopPlayback();
    const still = scene ? previewStillTime(scene, clipDuration) : 0;
    playheadRef.current = still;
    setPlayheadMs(still);
    if (scene) drawAt(still);
  }, [scene, clipDuration, drawAt, stopPlayback]);

  // 图片加载完成后，在暂停状态下重绘当前静帧
  useEffect(() => {
    if (scene && !playingRef.current) drawAt(playheadRef.current);
  }, [imagesVersion, scene, drawAt]);

  // 卸载清理：停止 rAF、录制器、媒体流与计时器
  useEffect(() => {
    mountedRef.current = true;
    const timerIds = timersRef.current;
    return () => {
      mountedRef.current = false;
      playingRef.current = false;
      recordingRef.current = false;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // 卸载阶段忽略停止异常
        }
      }
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) stream.getTracks().forEach((track) => track.stop());
      timerIds.forEach((id) => window.clearTimeout(id));
      timerIds.clear();
    };
  }, []);

  const startPlayback = () => {
    if (!scene || busy) return;
    stopPlayback();
    const activeDuration = clipDuration;
    const startTime = performance.now();
    let lastUi = 0;
    playingRef.current = true;
    setPlaying(true);
    playheadRef.current = 0;
    drawAt(0);
    const tick = (now: number) => {
      if (!playingRef.current) return;
      const elapsed = activeDuration > 0 ? (now - startTime) % activeDuration : 0;
      playheadRef.current = elapsed;
      drawAt(elapsed);
      if (now - lastUi > 80) {
        lastUi = now;
        setPlayheadMs(elapsed);
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const handleTogglePlay = () => {
    if (!scene || busy) return;
    if (playingRef.current) {
      stopPlayback();
      drawAt(playheadRef.current);
      return;
    }
    setError(null);
    setMessage(null);
    startPlayback();
  };

  const handleCandidateChange = (id: string) => {
    if (busy) return;
    setCandidateId(id);
    setError(null);
    setMessage(null);
  };

  const handleDurationChange = (durationMs: number) => {
    if (busy) return;
    setClipDuration(durationMs);
    setError(null);
    setMessage(null);
  };

  const handleExportGif = async () => {
    if (!scene || busy) return;
    const activeScene = scene;
    const activeDuration = clipDuration;
    stopPlayback();
    setBusy('gif');
    setError(null);
    setMessage('正在逐帧渲染并编码 GIF…');
    try {
      // 让浏览器先绘制“编码中”状态，再开始同步逐帧捕获
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      });
      if (!mountedRef.current) return;
      const offscreen = document.createElement('canvas');
      offscreen.width = CLIP_WIDTH;
      offscreen.height = CLIP_HEIGHT;
      const ctx = offscreen.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('无法创建离屏 Canvas 2D 上下文');
      const times = clipFrameTimes(activeDuration, CLIP_FPS);
      const frames: GifFrame[] = [];
      for (const time of times) {
        if (!mountedRef.current) return;
        drawClipFrame(ctx, activeScene, imagesRef.current, time, activeDuration, CLIP_WIDTH, CLIP_HEIGHT);
        const imageData = ctx.getImageData(0, 0, CLIP_WIDTH, CLIP_HEIGHT);
        frames.push({ width: CLIP_WIDTH, height: CLIP_HEIGHT, data: imageData.data });
      }
      const bytes = encodeGifFrames(frames, { delayMs: 100, loop: 0 });
      if (!mountedRef.current) return;
      const buffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buffer).set(bytes);
      const blob = new Blob([buffer], { type: 'image/gif' });
      downloadBlob('preview.gif', blob);
      setMessage(
        `已导出 preview.gif（${frames.length} 帧 · ${activeDuration}ms · ${CLIP_FPS}fps · ${formatByteSize(bytes.byteLength)}）`,
      );
    } catch (err) {
      if (mountedRef.current) {
        setError(`GIF 导出失败：${errorMessage(err)}`);
        setMessage(null);
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleExportWebm = () => {
    if (!scene || busy) return;
    setError(null);
    setMessage(null);
    if (
      typeof MediaRecorder === 'undefined' ||
      typeof HTMLCanvasElement === 'undefined' ||
      typeof HTMLCanvasElement.prototype.captureStream !== 'function'
    ) {
      setError(WEBM_UNSUPPORTED_MESSAGE);
      return;
    }
    const mimeCandidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = mimeCandidates.find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) {
      setError(WEBM_UNSUPPORTED_MESSAGE);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      setError('预览画布尚未就绪，无法录制 WebM，请稍后重试或使用 GIF 导出。');
      return;
    }
    const activeDuration = clipDuration;
    stopPlayback();
    let activeStream: MediaStream | null = null;
    try {
      activeStream = canvas.captureStream(30);
      const recorder = new MediaRecorder(activeStream, { mimeType });
      const chunks: Blob[] = [];
      let failed = false;
      let finalized = false;
      let timeoutId: number | null = null;
      const finalize = (failureText?: string) => {
        if (finalized) return;
        finalized = true;
        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
          timersRef.current.delete(timeoutId);
          timeoutId = null;
        }
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        recordingRef.current = false;
        activeStream?.getTracks().forEach((track) => track.stop());
        if (streamRef.current === activeStream) streamRef.current = null;
        if (mediaRecorderRef.current === recorder) mediaRecorderRef.current = null;
        if (!mountedRef.current) return;
        setPlaying(false);
        setBusy(null);
        if (failureText) {
          setError(failureText);
          setMessage(null);
          return;
        }
        const blob = new Blob(chunks, { type: mimeType });
        if (blob.size === 0) {
          setError('WebM 录制未产生数据，请重试或使用 GIF 导出。');
          setMessage(null);
          return;
        }
        downloadBlob('preview.webm', blob);
        setMessage(
          `已导出 preview.webm（${mimeType} · ${activeDuration}ms · ${formatByteSize(blob.size)}）`,
        );
        playheadRef.current = activeDuration;
        setPlayheadMs(activeDuration);
        drawAt(activeDuration);
      };
      mediaRecorderRef.current = recorder;
      streamRef.current = activeStream;
      setBusy('webm');
      setPlaying(true);
      setMessage('正在实时录制 WebM…');
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = () => {
        failed = true;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            finalize('WebM 录制失败，请重试或使用 GIF 导出');
          }
        } else {
          finalize('WebM 录制失败，请重试或使用 GIF 导出');
        }
      };
      recorder.onstop = () => {
        finalize(failed ? 'WebM 录制失败，请重试或使用 GIF 导出' : undefined);
      };
      recorder.start();
      recordingRef.current = true;
      playheadRef.current = 0;
      drawAt(0);
      const startTime = performance.now();
      let lastUi = 0;
      const recordTick = (now: number) => {
        if (!mountedRef.current || !recordingRef.current) return;
        const elapsed = Math.min(activeDuration, now - startTime);
        playheadRef.current = elapsed;
        drawAt(elapsed);
        if (now - lastUi > 80) {
          lastUi = now;
          setPlayheadMs(elapsed);
        }
        if (elapsed < activeDuration) {
          rafRef.current = requestAnimationFrame(recordTick);
          return;
        }
        rafRef.current = null;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            finalize('WebM 录制失败，请重试或使用 GIF 导出');
          }
        }
      };
      rafRef.current = requestAnimationFrame(recordTick);
      // 后台标签页 rAF 可能暂停：超时后兜底停止录制
      timeoutId = window.setTimeout(() => {
        if (timeoutId !== null) {
          timersRef.current.delete(timeoutId);
          timeoutId = null;
        }
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            finalize('WebM 录制失败，请重试或使用 GIF 导出');
          }
        }
      }, activeDuration + 600);
      timersRef.current.add(timeoutId);
    } catch (err) {
      if (activeStream) activeStream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      mediaRecorderRef.current = null;
      recordingRef.current = false;
      if (mountedRef.current) {
        setBusy(null);
        setPlaying(false);
        setError(`WebM 录制失败：${errorMessage(err)}`);
        setMessage(null);
      }
    }
  };

  const pickedFromSimulation = Boolean(simulation && effectiveCandidate && simulation.picked?.id === effectiveCandidate.id);
  const stillTime = scene ? previewStillTime(scene, clipDuration) : 0;
  const displayMs = Math.round(playheadMs);

  return (
    <section className="export-section clip-section" aria-label="导出预览成片">
      <div className="export-section-head">
        <div>
          <h3 className="panel-title">导出预览成片</h3>
          <p className="hint">
            480×360 Canvas 预览：按节拍显示气泡、动画帧、特效星点与进度条；演出结束后回落待机。成片时长可选
            2 / 3 / 5 秒，GIF 固定 10fps 捕获，WebM 通过 MediaRecorder 实时录制。
          </p>
        </div>
      </div>

      {!effectiveCandidate || !scene ? (
        <p className="empty-note">工程尚无候选，无法生成成片；请先在「演出编排 → 候选池」中新增候选。</p>
      ) : (
        <>
          <div className="clip-layout">
            <div className="clip-stage-wrap">
              <canvas
                ref={canvasRef}
                width={CLIP_WIDTH}
                height={CLIP_HEIGHT}
                className="clip-canvas"
                aria-label="预览成片画布"
              />
              <div className="clip-timebar">
                <span>
                  播放头 <span className="mono">{displayMs}ms</span> / 成片{' '}
                  <span className="mono">{clipDuration}ms</span>
                </span>
                <span>
                  演出时长 <span className="mono">{scene.durationMs}ms</span>
                  {scene.durationTruncated ? '（已按单段上限裁剪）' : ''}
                  {!playing && busy === null ? (
                    <>
                      {' '}
                      · 静帧 <span className="mono">{Math.round(stillTime)}ms</span>
                    </>
                  ) : null}
                </span>
              </div>
              <div className="clip-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleTogglePlay}
                  disabled={busy !== null}
                >
                  {playing ? '停止预览' : '播放预览'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    if (busy) return;
                    stopPlayback();
                    playheadRef.current = stillTime;
                    setPlayheadMs(stillTime);
                    drawAt(stillTime);
                    setError(null);
                    setMessage(null);
                  }}
                  disabled={busy !== null}
                >
                  回到静帧
                </button>
                <button
                  type="button"
                  className="btn btn-accent btn-sm"
                  onClick={() => {
                    void handleExportGif();
                  }}
                  disabled={busy !== null}
                >
                  {busy === 'gif' ? '正在编码 GIF…' : '导出 GIF（preview.gif）'}
                </button>
                <button
                  type="button"
                  className="btn btn-accent btn-sm"
                  onClick={handleExportWebm}
                  disabled={busy !== null}
                >
                  {busy === 'webm' ? '正在录制 WebM…' : '录制 WebM（preview.webm）'}
                </button>
              </div>
              {webmSupported === false ? <p className="hint clip-webm-hint">{WEBM_UNSUPPORTED_MESSAGE}</p> : null}
              {error ? (
                <p className="field-error clip-error" role="alert">
                  {error}
                </p>
              ) : null}
              {message ? (
                <p className={busy ? 'hint clip-status' : 'ok-note clip-status'} role="status">
                  {message}
                </p>
              ) : null}
            </div>

            <div className="clip-controls">
              <label className="field">
                <span className="field-label">预览候选</span>
                <select
                  className="select select-sm"
                  value={effectiveCandidate.id}
                  onChange={(event) => handleCandidateChange(event.target.value)}
                  disabled={busy !== null}
                >
                  {project.candidates.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.id} · {EVENT_LABEL_TEXT[candidate.event]} · {candidate.action} →{' '}
                      {candidate.emotion}
                    </option>
                  ))}
                </select>
              </label>
              <p className="hint">
                默认使用最近一次模拟抽中的候选；未模拟时使用首条候选。所选候选与模拟抽中候选不同时，
                台词按候选绑定模板 / 事件回退规则重新生成。
              </p>
              <div className="field">
                <span className="field-label">成片时长</span>
                <div className="clip-duration-options" role="radiogroup" aria-label="成片时长">
                  {CLIP_DURATION_OPTIONS.map((durationMs) => (
                    <label key={durationMs} className="checkbox clip-duration-option">
                      <input
                        type="radio"
                        name="clip-duration"
                        value={durationMs}
                        checked={clipDuration === durationMs}
                        onChange={() => handleDurationChange(durationMs)}
                        disabled={busy !== null}
                      />
                      <span>{durationOptionLabel(durationMs)}</span>
                    </label>
                  ))}
                </div>
                <p className="hint">
                  成片时长与演出时长相互独立：演出结束后，剩余成片时间显示回落待机与进度收尾。
                </p>
              </div>

              <div className="kv-grid clip-kv">
                <div className="kv-label">台词来源</div>
                <div className="kv-value">
                  {scene.lineMissing ? (
                    <span className="badge badge-warn">缺少模板 · 通用气泡</span>
                  ) : pickedFromSimulation ? (
                    <span className="badge badge-info">来自模拟结果</span>
                  ) : (
                    <span className="badge badge-ok">候选模板 / 事件回退</span>
                  )}
                </div>
                <div className="kv-label">事件 / 心情</div>
                <div className="kv-value">
                  {EVENT_LABEL_TEXT[scene.event]} · {scene.mood}
                </div>
                <div className="kv-label">动画</div>
                <div className="kv-value">
                  {scene.animation ? (
                    <>
                      {scene.animation.name}
                      <span className="hint">（{scene.frames.length} 帧）</span>
                    </>
                  ) : (
                    <span className="hint">无可播放动画（占位绘制）</span>
                  )}
                </div>
                <div className="kv-label">动作 / 情绪</div>
                <div className="kv-value">
                  {scene.actionLabel}（{scene.candidate.action}）· {scene.emotionLabel}（{scene.candidate.emotion}）
                </div>
                <div className="kv-label">特效</div>
                <div className="kv-value">
                  {scene.effects.length > 0 ? (
                    <span className="chip-row">
                      {scene.effects.map((effect) => (
                        <span key={effect} className="badge badge-accent">
                          {effect}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className="hint">无</span>
                  )}
                </div>
                <div className="kv-label">优先级 / 可打断</div>
                <div className="kv-value">
                  优先级 {scene.priority} · {scene.interruptible ? '可打断' : '不可打断'}
                </div>
                <div className="kv-label">预览台词</div>
                <div className="kv-value clip-line-text">
                  {scene.lineText.trim().length > 0 ? scene.lineText : '（空台词）'}
                </div>
              </div>
              {scene.lineMissing ? (
                <p className="field-error">
                  未绑定台词模板且事件/心情无可用模板：预览使用通用气泡占位；请在「台词模板」中补充。
                </p>
              ) : null}
              {scene.durationTruncated ? (
                <p className="hint">
                  候选时长超过单段上限 {scene.maxSegmentMs}ms，预览按上限裁剪（与模拟器一致）。
                </p>
              ) : null}
              {scene.fallbackUsed ? (
                <p className="hint">模拟结果标记了素材回退，预览绘制使用回退后的回退链资源。</p>
              ) : null}
            </div>
          </div>
          <p className="hint clip-export-note">
            导出文件名固定为 <span className="mono">preview.gif</span> / <span className="mono">preview.webm</span>
            ，仅用于预览验收，不写入工程配置；正式产物请使用上方「导出 JSON 与图集」。
          </p>
        </>
      )}
    </section>
  );
}

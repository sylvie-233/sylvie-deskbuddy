'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildExport,
  createAtlasImageFile,
  summarizeIssues,
} from '../../lib';
import type { EditorProject, ExportFile, ExportResult, ValidationIssue } from '../../lib';
import { downloadBlob } from '../../components/download';
import { resolveIssueNavigation } from '../../components/issueNavigation';
import { useEditorStore } from '../../store/editorStore';
import { errorMessage } from '../../store/editorUtils';
import { loadImage } from '../sprite/imageLoader';
import PreviewClipExporter from './PreviewClipExporter';
import {
  EXPORT_TARGET_HINTS,
  basenameOfPath,
  evaluateExportGate,
  exportFileBlob,
  exportFileSizeBytes,
  formatByteSize,
  summarizeExportManifest,
} from './exportHelpers';

const DOWNLOAD_INTERVAL_MS = 450;

function issueKey(issue: ValidationIssue): string {
  return `${issue.severity}|${issue.code}|${issue.path ?? ''}|${issue.message}`;
}

function formatExportTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * 按图集打包布局与原画 dataUrl 在离屏 Canvas 上绘制 atlas.png。
 * 纯浏览器侧操作（仅在导出按钮事件中调用）。
 */
async function renderAtlasPng(
  project: EditorProject,
  atlas: NonNullable<ExportResult['atlas']>,
): Promise<Uint8Array> {
  const { width, height, placements } = atlas.packed;
  if (!(width > 0 && height > 0)) {
    throw new Error('图集为空，无法渲染 PNG（请先添加帧与动画）');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法获取 Canvas 2D 上下文，无法渲染 atlas.png');
  const frameById = new Map(project.frames.map((frame) => [frame.id, frame]));
  const sourceById = new Map(project.sources.map((source) => [source.id, source.dataUrl]));
  for (const placement of placements) {
    const frame = frameById.get(placement.id);
    if (!frame) throw new Error(`图集布局包含未知帧：${placement.id}`);
    const dataUrl = sourceById.get(frame.sourceId);
    if (!dataUrl) throw new Error(`帧「${frame.name}」缺少原画数据（sourceId=${frame.sourceId}）`);
    const image = await loadImage(dataUrl);
    if (frame.w > 0 && frame.h > 0 && placement.w > 0 && placement.h > 0) {
      ctx.drawImage(image, frame.x, frame.y, frame.w, frame.h, placement.x, placement.y, placement.w, placement.h);
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((value) => resolve(value), 'image/png');
  });
  if (!blob) throw new Error('Canvas 导出 PNG 失败（toBlob 返回空）');
  return new Uint8Array(await blob.arrayBuffer());
}

// ─────────────────────────────────────────────────────────────
// 校验问题行（复用全局 issue-* 样式，支持点击定位）
// ─────────────────────────────────────────────────────────────

function ExportIssueRow({ issue, project }: { issue: ValidationIssue; project: EditorProject }) {
  const select = useEditorStore((state) => state.select);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);
  const setValidationOpen = useEditorStore((state) => state.setValidationOpen);
  const navigation = resolveIssueNavigation(issue, project);
  const severityLabel = issue.severity === 'error' ? '错' : '警';

  const content = (
    <>
      <span className="issue-severity" aria-hidden="true">
        {severityLabel}
      </span>
      <span className="issue-content">
        <span className="issue-message">{issue.message}</span>
        <span className="issue-meta">
          <code className="issue-code">{issue.code}</code>
          {issue.path ? <span className="issue-path">{issue.path}</span> : null}
          {navigation ? <span className="issue-go">定位 →</span> : null}
        </span>
      </span>
    </>
  );

  if (!navigation) {
    return <li className={`issue-item issue-${issue.severity}`}>{content}</li>;
  }

  const handleNavigate = () => {
    if (navigation.selection) select(navigation.selection);
    setValidationOpen(false);
    setActiveTab(navigation.tab);
  };

  return (
    <li className={`issue-item issue-item-clickable issue-${issue.severity}`}>
      <button type="button" className="issue-button" onClick={handleNavigate} title="点击定位到对应对象">
        {content}
      </button>
    </li>
  );
}

// ─────────────────────────────────────────────────────────────
// 导出面板
// ─────────────────────────────────────────────────────────────

export default function ExportPanel() {
  const project = useEditorStore((state) => state.project);
  const issues = useEditorStore((state) => state.validationIssues);
  const runValidation = useEditorStore((state) => state.runValidation);

  const [acknowledged, setAcknowledged] = useState(false);
  const [files, setFiles] = useState<ExportFile[]>([]);
  const [buildIssues, setBuildIssues] = useState<ValidationIssue[]>([]);
  const [exportedAt, setExportedAt] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const cancelledRef = useRef(false);
  const downloadRunRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const sleepResolveRef = useRef<(() => void) | null>(null);

  // 工程被修改后，先前的告警确认失效，需要重新确认
  useEffect(() => {
    setAcknowledged(false);
  }, [project.updatedAt]);

  // 卸载清理：取消批量下载、清理延迟计时器并结束等待中的 Promise
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelledRef.current = true;
      downloadRunRef.current += 1;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const resolveSleep = sleepResolveRef.current;
      sleepResolveRef.current = null;
      resolveSleep?.();
    };
  }, []);

  const gate = useMemo(() => evaluateExportGate(issues, acknowledged), [issues, acknowledged]);
  const summary = summarizeIssues(issues);
  const manifest = useMemo(() => summarizeExportManifest(files), [files]);
  const stale = files.length > 0 && exportedAt !== null && project.updatedAt !== exportedAt;
  const busy = exporting || downloadingAll;
  const canDownload = gate.allowed && files.length > 0 && !stale && !busy;

  const buildExtraIssues = useMemo(() => {
    if (buildIssues.length === 0) return [];
    const known = new Set(issues.map(issueKey));
    return buildIssues.filter((issue) => !known.has(issueKey(issue)));
  }, [buildIssues, issues]);

  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      sleepResolveRef.current = resolve;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const done = sleepResolveRef.current;
        sleepResolveRef.current = null;
        done?.();
      }, ms);
    });

  const handleValidate = () => {
    if (busy) return;
    runValidation();
    setAcknowledged(false);
    setBuildIssues([]);
    setError(null);
    setNotice(null);
    setDownloadStatus(null);
  };

  const handleAckChange = (checked: boolean) => {
    setAcknowledged(checked);
    setError(null);
    setNotice(null);
  };

  const handleExportAll = async () => {
    if (busy) return;
    setError(null);
    setNotice(null);
    setDownloadStatus(null);
    setBuildIssues([]);
    if (!gate.allowed) {
      setError(gate.blockReason ?? '当前校验未通过，已阻断导出');
      return;
    }
    setExporting(true);
    try {
      const result = buildExport(project);
      setBuildIssues(result.issues);
      const resultGate = evaluateExportGate(result.issues, acknowledged);
      if (!result.ok || !resultGate.allowed || !result.atlas) {
        setFiles([]);
        setExportedAt(null);
        setError(
          resultGate.blockReason ??
            (result.ok ? '导出失败：缺少图集打包结果，请检查帧与动画' : '导出失败：产物校验未通过'),
        );
        return;
      }
      const pngBytes = await renderAtlasPng(project, result.atlas);
      if (!mountedRef.current) return;
      const atlasImageFile = createAtlasImageFile(pngBytes);
      const merged: ExportFile[] = [
        ...result.files.filter((file) => file.path !== atlasImageFile.path),
        atlasImageFile,
      ];
      const nextManifest = summarizeExportManifest(merged);
      setFiles(merged);
      setExportedAt(project.updatedAt);
      const warningCount = resultGate.warnings.length;
      setNotice(
        `导出完成：共 ${nextManifest.fileCount} 个文件，合计 ${nextManifest.totalLabel}${
          warningCount > 0 ? `（已确认 ${warningCount} 条告警）` : ''
        }`,
      );
    } catch (err) {
      if (mountedRef.current) {
        setFiles([]);
        setExportedAt(null);
        setError(`导出失败：${errorMessage(err)}`);
      }
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  };

  const handleDownloadOne = (file: ExportFile) => {
    if (!canDownload) return;
    try {
      // 下载属性文件名使用 file.path（含目标相对目录），便于按目标路径归档
      downloadBlob(file.path, exportFileBlob(file));
      setError(null);
      setDownloadStatus(`已触发下载：${file.path}（download 文件名：${basenameOfPath(file.path)}）`);
    } catch (err) {
      setError(`下载失败：${errorMessage(err)}`);
    }
  };

  const handleDownloadAll = async () => {
    if (!canDownload || files.length === 0) return;
    const run = ++downloadRunRef.current;
    cancelledRef.current = false;
    setDownloadingAll(true);
    setError(null);
    setNotice(null);
    try {
      for (let index = 0; index < files.length; index += 1) {
        if (cancelledRef.current || !mountedRef.current || downloadRunRef.current !== run) break;
        const file = files[index];
        if (!file) continue;
        setDownloadStatus(`正在下载 ${index + 1} / ${files.length}：${file.path}`);
        downloadBlob(file.path, exportFileBlob(file));
        if (index < files.length - 1) {
          await wait(DOWNLOAD_INTERVAL_MS);
        }
      }
      if (mountedRef.current && !cancelledRef.current && downloadRunRef.current === run) {
        setDownloadStatus(
          `已依次触发 ${files.length} 个文件的下载；如浏览器询问“下载多个文件”，请选择允许。`,
        );
      }
    } catch (err) {
      if (mountedRef.current) setError(`批量下载失败：${errorMessage(err)}`);
    } finally {
      if (mountedRef.current) setDownloadingAll(false);
    }
  };

  const errorIssues = issues.filter((issue) => issue.severity === 'error');
  const warningIssues = issues.filter((issue) => issue.severity === 'warn');

  return (
    <div className="export-panel" role="region" aria-label="导出">
      <header className="module-header export-module-header">
        <div className="module-heading">
          <h2 className="module-title">导出</h2>
          <p className="module-subtitle">
            先完成契约校验，再导出配置 JSON 与图集（atlas.json / atlas.png）；支持逐个下载、顺序全部下载与成片预览。
            导出文件仅生成于浏览器下载，不修改工程。
          </p>
        </div>
        <div className="export-header-stats">
          <span className={summary.errors > 0 ? 'badge badge-error' : 'badge badge-ok'}>
            错误 {summary.errors}
          </span>
          <span className={summary.warnings > 0 ? 'badge badge-warn' : 'badge badge-muted'}>
            告警 {summary.warnings}
          </span>
          <span className="badge badge-info">
            已生成 {manifest.fileCount} / {EXPORT_TARGET_HINTS.length}
          </span>
        </div>
      </header>

      <div className="export-body">
        {/* ── 契约校验 ───────────────────────────────────────── */}
        <section className="export-section export-gate-section" aria-label="契约校验">
          <div className="export-section-head">
            <div>
              <h3 className="panel-title">契约校验</h3>
              <p className="hint">
                校验由 <span className="mono">validateProject</span> 实时执行，「重新校验」会重新运行并清空告警确认；
                错误阻断导出，告警需勾选确认后放行。
              </p>
            </div>
            <div className="export-section-actions">
              <button type="button" className="btn btn-sm" onClick={handleValidate} disabled={busy}>
                重新校验
              </button>
            </div>
          </div>

          <div className="export-gate-summary">
            <span className={summary.errors > 0 ? 'badge badge-error' : 'badge badge-ok'}>
              错误 {summary.errors}
            </span>
            <span className={summary.warnings > 0 ? 'badge badge-warn' : 'badge badge-ok'}>
              告警 {summary.warnings}
            </span>
            <span className="hint">共 {issues.length} 条校验结果</span>
          </div>

          {gate.errors.length > 0 ? (
            <div className="export-banner export-banner-error" role="alert">
              <strong>{gate.blockReason}</strong>
              <span>请先修复下方错误，或点击问题行定位到对应对象。</span>
            </div>
          ) : gate.needsAck && !acknowledged ? (
            <div className="export-banner export-banner-warn" role="status">
              <strong>{gate.blockReason}</strong>
              <span>告警不会阻断导出，但需要你确认已知悉。</span>
            </div>
          ) : summary.warnings > 0 ? (
            <p className="ok-note">已确认 {summary.warnings} 条告警，当前校验允许导出。</p>
          ) : (
            <p className="ok-note">校验通过：未发现错误与告警，可以导出。</p>
          )}

          <label className="checkbox export-ack">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => handleAckChange(event.target.checked)}
              disabled={busy}
            />
            <span>我已确认告警并继续导出</span>
          </label>
          {summary.warnings === 0 ? (
            <p className="hint export-ack-hint">
              当前工程无告警；若导出产物校验产生新的告警，仍需勾选此项后重新导出。
            </p>
          ) : null}

          <div className="export-issue-lists">
            {issues.length === 0 ? (
              <p className="ok-note">未发现校验问题。</p>
            ) : (
              <>
                {errorIssues.length > 0 ? (
                  <div className="export-issue-group">
                    <h4 className="export-issue-group-title">
                      错误 <span className="badge badge-error">{errorIssues.length}</span>
                    </h4>
                    <ul className="issue-list">
                      {errorIssues.map((issue, index) => (
                        <ExportIssueRow
                          key={`err-${issue.code}-${issue.path ?? ''}-${index}`}
                          issue={issue}
                          project={project}
                        />
                      ))}
                    </ul>
                  </div>
                ) : null}
                {warningIssues.length > 0 ? (
                  <div className="export-issue-group">
                    <h4 className="export-issue-group-title">
                      告警 <span className="badge badge-warn">{warningIssues.length}</span>
                    </h4>
                    <ul className="issue-list">
                      {warningIssues.map((issue, index) => (
                        <ExportIssueRow
                          key={`warn-${issue.code}-${issue.path ?? ''}-${index}`}
                          issue={issue}
                          project={project}
                        />
                      ))}
                    </ul>
                  </div>
                ) : null}
              </>
            )}
            {buildExtraIssues.length > 0 ? (
              <div className="export-issue-group export-issue-group-build">
                <h4 className="export-issue-group-title">
                  产物校验补充 <span className="badge badge-warn">{buildExtraIssues.length}</span>
                </h4>
                <p className="hint">
                  来自 buildExport 的产物校验（图集打包告警或生成文件的契约校验），未包含在工程校验中。
                </p>
                <ul className="issue-list">
                  {buildExtraIssues.map((issue, index) => (
                    <ExportIssueRow
                      key={`build-${issue.code}-${issue.path ?? ''}-${index}`}
                      issue={issue}
                      project={project}
                    />
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>

        {/* ── 导出 JSON 与图集 ──────────────────────────────── */}
        <section className="export-section export-files-section" aria-label="导出 JSON 与图集">
          <div className="export-section-head">
            <div>
              <h3 className="panel-title">导出 JSON 与图集</h3>
              <p className="hint">
                点击「导出全部」调用 <span className="mono">buildExport</span> 生成演出池 / 台词模板 / 调参 /
                素材映射 / atlas.json，并用 Canvas 按打包布局绘制 atlas.png。
              </p>
            </div>
            <div className="export-section-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  void handleExportAll();
                }}
                disabled={!gate.allowed || busy}
                title={gate.blockReason ?? (exporting ? '正在生成导出文件' : '生成全部导出文件')}
              >
                {exporting ? '正在导出…' : '导出全部'}
              </button>
              <button
                type="button"
                className="btn btn-accent btn-sm"
                onClick={() => {
                  void handleDownloadAll();
                }}
                disabled={!canDownload}
                title={
                  canDownload
                    ? '按顺序逐个触发下载（间隔 450ms）'
                    : stale
                      ? '工程已修改，请重新导出'
                      : '请先生成可下载的导出文件'
                }
              >
                {downloadingAll ? '正在全部下载…' : '全部下载'}
              </button>
            </div>
          </div>

          {stale ? (
            <div className="export-banner export-banner-warn" role="status">
              <strong>工程在导出后已修改，当前文件可能已过期。</strong>
              <span>请重新点击「导出全部」；过期文件已禁止下载。</span>
            </div>
          ) : null}

          {error ? (
            <p className="field-error export-error" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="ok-note export-notice" role="status">
              {notice}
            </p>
          ) : null}
          {downloadStatus ? (
            <p className="hint export-download-status" role="status">
              {downloadStatus}
            </p>
          ) : null}

          <div className="export-manifest-head">
            <div>
              <strong>导出清单</strong>
              <span className="hint">
                已生成 {manifest.fileCount} / {EXPORT_TARGET_HINTS.length} 个文件 · 合计{' '}
                {manifest.totalLabel}
                {exportedAt !== null ? ` · 导出时间 ${formatExportTime(exportedAt)}` : ''}
              </span>
            </div>
            <p className="hint export-path-note">
              目标路径相对 <span className="mono">apps/desktop</span>；下载按钮使用{' '}
              <span className="mono">file.path</span> 作为 <span className="mono">download</span>{' '}
              文件名（含相对目录），浏览器会按此路径归档或重命名。
            </p>
          </div>

          {files.length === 0 ? (
            <p className="empty-note">
              尚未生成导出文件。通过契约校验后点击「导出全部」，将得到 5 个 JSON 与 1 个图集 PNG。
            </p>
          ) : null}

          <div className="export-table-wrap">
            <table className="export-table">
              <thead>
                <tr>
                  <th>导出物</th>
                  <th>目标路径 / 下载文件名</th>
                  <th>说明</th>
                  <th>格式</th>
                  <th>大小</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {EXPORT_TARGET_HINTS.map((hint) => {
                  const file = files.find((item) => item.path === hint.path);
                  return (
                    <tr
                      key={hint.key}
                      className={file ? 'export-row export-row-ready' : 'export-row export-row-missing'}
                    >
                      <td>
                        <strong>{hint.label}</strong>
                        {file ? (
                          <div className="export-row-desc">{file.description}</div>
                        ) : (
                          <div className="export-row-desc hint">{hint.description}</div>
                        )}
                      </td>
                      <td>
                        <code className="export-path">{hint.path}</code>
                        <div className="export-download-name">
                          download 文件名：<span className="mono">{basenameOfPath(hint.path)}</span>
                        </div>
                      </td>
                      <td>{hint.description}</td>
                      <td>
                        <span className={`badge ${file ? 'badge-info' : 'badge-muted'}`}>
                          {file ? file.kind.toUpperCase() : '未生成'}
                        </span>
                      </td>
                      <td className="mono export-size">
                        {file ? formatByteSize(exportFileSizeBytes(file)) : '—'}
                      </td>
                      <td>
                        {file ? (
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => handleDownloadOne(file)}
                            disabled={!canDownload}
                          >
                            下载
                          </button>
                        ) : (
                          <span className="hint">待导出</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {files.length > 0 ? (
            <p className="hint">
              提示：atlas.png 由原画帧按打包坐标绘制；若浏览器拦截多文件下载，请允许本站点的多文件下载权限，
              或使用每行「下载」逐个保存。
            </p>
          ) : null}
        </section>

        {/* ── 导出预览成片 ─────────────────────────────────── */}
        <PreviewClipExporter />
      </div>
    </div>
  );
}

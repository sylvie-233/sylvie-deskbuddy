'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  buildModelPackage,
  buildModelPackageZip,
  estimateDataUrlBytes,
  estimateModelPackage,
  findProjectImage,
  formatImageBytesLabel,
  imageFileForDataUrl,
  parseModelPackageFiles,
  parseModelPackageZip,
  summarizeCharacterModel,
  validateCharacterModelProject,
} from '../../../lib';
import type {
  CharacterModelValidationIssue,
  ModelPackageFile,
  ParseModelPackageResult,
} from '../../../lib';
import { downloadBlob, downloadTextFile } from '../../../components/download';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import type { CharacterSection } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';
import { decodeLayerPixels } from '../layerImages';

/** E-24 安装指引文本（可复制 / 下载为说明文件） */
export const MODEL_INSTALL_GUIDE = `Sylvie DeskBuddy 角色模型安装指引
====================================

1. 在编辑器「角色模型 → 导出」分区点击「导出模型 ZIP」，确认校验通过（error 阻断，warning 可确认继续）。
   导出的 ZIP 内只包含 model.json 与被 ArtMesh 引用的 textures/* 图片。

2. 解压 ZIP，得到一个包含 model.json 与 textures/ 的文件夹（目录名任意，建议使用模型 modelId）。

3. 将文件夹放入桌面端角色模型目录之一（按优先级从高到低）：
   - 环境变量 DESKBUDDY_MODEL_DIR 指向的目录（最高优先级，便于开发调试）
   - 用户数据目录下的 models/<模型目录>/（Electron userData，Windows 通常为 %APPDATA%/Sylvie DeskBuddy/models/）
   - 打包态 resources/config/models/<模型目录>/
   - 开发态 apps/desktop/config/models/<模型目录>/

4. 桌面端加载与重载：
   - 模型生效时优先于图集（atlas）与程序化占位角色；
   - 宠物窗会监听角色模型更新广播并自动重载；
   - 也可在桌面端开发者控制台执行 window.deskBuddy.agent.reloadCharacterModel() 触发重载，或重启桌面端。

5. 与演出编排联动：
   - 模型 Motion 的 action 会自动加入动作目录，可在演出候选池中直接选择，无需在 assetMapping.actions 中额外配置；
   - 模型动作在演出模拟器中会解析到对应的 Motion id，方便核对参数与姿态。

6. 常见问题：
   - model.json 校验失败：回到导出分区查看问题路径并定位修正；
   - 图片缺失 / 尺寸不一致：确认图片已内嵌且 images[].width/height 与实际像素一致；
   - 动作无法播放：确认 Motion.action 符合 [a-zA-Z][a-zA-Z0-9_]{1,31}，且已在候选池中选择该动作。
`;

type FeedbackTone = 'ok' | 'warn' | 'error';

interface FeedbackState {
  tone: FeedbackTone;
  message: string;
  details?: string[];
}

const LOCATE_SECTION_BY_KEY: Record<string, CharacterSection> = {
  artMeshes: 'model',
  deformers: 'deformer',
  parameters: 'parameter',
  motions: 'motion',
  expressions: 'expression',
  physics: 'physics',
  images: 'model',
  canvas: 'model',
  defaults: 'motion',
};

function safeZipName(modelId: string): string {
  const cleaned = modelId.trim().replace(/[^A-Za-z0-9_-]+/g, '_');
  return `${cleaned.length > 0 ? cleaned : 'character'}.zip`;
}

function textureMime(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return 'image/png';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function ModelExportPanel() {
  const project = useEditorStore((state) => state.project);
  const updateProject = useEditorStore((state) => state.updateProject);
  const select = useEditorStore((state) => state.select);
  const model = project.characterModel;
  const document = model.document;

  const setSection = useCharacterUiStore((state) => state.setSection);
  const resetForNewModel = useCharacterUiStore((state) => state.resetForNewModel);
  const setActiveMotionId = useCharacterUiStore((state) => state.setActiveMotionId);
  const setPreviewMode = useCharacterUiStore((state) => state.setPreviewMode);
  const setMotionTimeMs = useCharacterUiStore((state) => state.setMotionTimeMs);
  const setMotionPlaying = useCharacterUiStore((state) => state.setMotionPlaying);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [busy, setBusy] = useState(false);
  const [preparedFiles, setPreparedFiles] = useState<ModelPackageFile[]>([]);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = dirInputRef.current;
    if (!input) return;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
  }, []);

  const issues = useMemo(() => validateCharacterModelProject(model), [model]);
  const errors = useMemo(() => issues.filter((issue) => issue.severity === 'error'), [issues]);
  const warnings = useMemo(() => issues.filter((issue) => issue.severity === 'warn'), [issues]);
  const stats = useMemo(() => summarizeCharacterModel(model), [model]);
  const estimate = useMemo(() => estimateModelPackage(model), [model]);

  const manifest = useMemo(() => {
    const referenced = new Set(document.artMeshes.map((mesh) => mesh.image));
    const textures: { path: string; fileName: string; bytes: number; missing: boolean }[] = [];
    for (const image of document.images) {
      if (!referenced.has(image.name)) continue;
      const embedded = findProjectImage(model, image.name);
      const path = embedded ? imageFileForDataUrl(image.name, embedded.dataUrl) : image.file;
      textures.push({
        path,
        fileName: path.split('/').pop() ?? path,
        bytes: embedded ? estimateDataUrlBytes(embedded.dataUrl) : 0,
        missing: !embedded,
      });
    }
    return {
      modelJsonBytes: estimate.modelJsonBytes,
      textures,
    };
  }, [document, model, estimate.modelJsonBytes]);

  const pushFeedback = (tone: FeedbackTone, message: string, details?: string[]) => {
    setFeedback({ tone, message, ...(details && details.length > 0 ? { details } : {}) });
    setStatusMessage(message);
  };

  const locateIssue = (issue: CharacterModelValidationIssue): boolean => {
    const rawPath = issue.path.startsWith('characterModel.document.')
      ? issue.path.slice('characterModel.document.'.length)
      : issue.path;
    const match = /^(artMeshes|deformers|parameters|motions|expressions|physics)\[(\d+)\]/.exec(rawPath);
    if (match) {
      const key = match[1] ?? '';
      const index = Number(match[2]);
      const section = LOCATE_SECTION_BY_KEY[key];
      if (!section) return false;
      let id: string | null = null;
      if (key === 'artMeshes') id = document.artMeshes[index]?.id ?? null;
      else if (key === 'deformers') id = document.deformers[index]?.id ?? null;
      else if (key === 'parameters') id = document.parameters[index]?.id ?? null;
      else if (key === 'motions') id = document.motions[index]?.id ?? null;
      else if (key === 'expressions') id = document.expressions[index]?.id ?? null;
      else if (key === 'physics') id = document.physics[index]?.id ?? null;
      setSection(section);
      if (key === 'motions' && id) {
        setMotionPlaying(false);
        setMotionTimeMs(0);
        setPreviewMode('motion');
        setActiveMotionId(id);
      }
      const kind =
        key === 'artMeshes'
          ? 'mesh'
          : key === 'deformers'
            ? 'deformer'
            : key === 'parameters'
              ? 'parameter'
              : key === 'motions'
                ? 'motion'
                : key === 'expressions'
                  ? 'expression'
                  : 'physics';
      if (id) select({ kind, id });
      return true;
    }
    const rootMatch = /^([A-Za-z]+)/.exec(rawPath);
    const rootKey = rootMatch?.[1] ?? '';
    const section = LOCATE_SECTION_BY_KEY[rootKey];
    if (section) {
      setSection(section);
      if (rawPath.startsWith('defaults')) {
        setMotionPlaying(false);
        setPreviewMode('idle');
      }
      return true;
    }
    if (rawPath.length === 0) {
      setSection('model');
      return true;
    }
    return false;
  };

  const handleExportZip = () => {
    const result = buildModelPackageZip(model);
    if (!result.ok || !result.zip) {
      pushFeedback(
        'error',
        `导出失败：${result.errors.length} 项错误需先修复`,
        result.errors,
      );
      setPreparedFiles([]);
      return;
    }
    if (result.warnings.length > 0) {
      const confirmed = window.confirm(
        `模型存在 ${result.warnings.length} 条警告：\n${result.warnings
          .slice(0, 8)
          .join('\n')}${result.warnings.length > 8 ? '\n…' : ''}\n\n仍要继续导出吗？`,
      );
      if (!confirmed) {
        pushFeedback('warn', '已取消导出（存在未处理的校验警告）');
        return;
      }
    }
    downloadBlob(
      safeZipName(document.modelId),
      new Blob([new Uint8Array(result.zip)], { type: 'application/zip' }),
    );
    setPreparedFiles(result.files);
    pushFeedback(
      'ok',
      `已导出 ${safeZipName(document.modelId)}：model.json + ${result.stats.textureFiles} 张纹理（${formatImageBytesLabel(result.totalBytes)}）`,
      result.warnings.length > 0 ? result.warnings : undefined,
    );
  };

  const handleDownloadFile = (path: string) => {
    const built = buildModelPackage(model);
    if (!built.ok) {
      pushFeedback('error', `无法下载：${built.errors.length} 项错误需先修复`, built.errors);
      return;
    }
    let file = built.files.find((item) => item.path === path);
    if (!file && path === 'model.json') file = built.files[0];
    if (!file) {
      // 扩展名与数据实际格式不一致时，回退按纹理名称匹配
      const name = path.replace(/^textures\//, '').replace(/\.[^.]+$/, '');
      file = built.files.find((item) => item.path === `textures/${name}.png` || item.path.startsWith(`textures/${name}.`));
    }
    if (!file) {
      pushFeedback('error', `导出清单中找不到 ${path}，请重新导出 ZIP`);
      return;
    }
    if (file.path === 'model.json') {
      downloadTextFile('model.json', built.modelJson, 'application/json');
    } else {
      downloadBlob(file.path.split('/').pop() ?? file.path, new Blob([new Uint8Array(file.data)], { type: textureMime(file.path) }));
    }
    setPreparedFiles(built.files);
    pushFeedback('ok', `已下载 ${file.path}（${formatImageBytesLabel(file.data.length)}）`);
  };

  const prepareFileList = () => {
    const built = buildModelPackage(model);
    if (!built.ok) {
      setPreparedFiles([]);
      pushFeedback('error', `无法生成文件清单：${built.errors.length} 项错误需先修复`, built.errors);
      return;
    }
    setPreparedFiles(built.files);
    pushFeedback(
      'ok',
      `已生成导出文件清单：${built.files.length} 个文件（${formatImageBytesLabel(built.totalBytes)}）`,
      built.warnings.length > 0 ? built.warnings : undefined,
    );
  };

  const applyImportedModel = async (
    result: ParseModelPackageResult,
    sourceLabel: string,
  ) => {
    if (!result.ok) {
      pushFeedback('error', result.error, result.errors);
      return;
    }
    const hasExistingContent =
      model.images.length > 0 ||
      model.document.images.length > 0 ||
      model.document.artMeshes.length > 0 ||
      model.document.motions.length > 0 ||
      model.document.parameters.length > 0;
    if (hasExistingContent) {
      const confirmed = window.confirm(
        `导入「${sourceLabel}」将替换当前角色模型（保留演出候选池/台词/素材映射等工程配置）。确定继续吗？`,
      );
      if (!confirmed) {
        pushFeedback('warn', '已取消导入');
        return;
      }
    }
    setBusy(true);
    try {
      const images = await Promise.all(
        result.model.images.map(async (image) => {
          const decoded = await decodeLayerPixels(image.dataUrl);
          return { ...image, width: decoded.width, height: decoded.height };
        }),
      );
      const imported = { ...result.model, images };
      updateProject((current) => ({ ...current, characterModel: imported }), { history: true });
      select({ kind: null, id: null });
      resetForNewModel();
      const actionNames = Array.from(
        new Set(
          imported.document.motions
            .map((motion) => (typeof motion.action === 'string' ? motion.action.trim() : ''))
            .filter((action) => action.length > 0),
        ),
      );
      pushFeedback(
        'ok',
        `已导入「${sourceLabel}」：${imported.document.name} · ${imported.document.images.length} 张图片 · ${
          imported.document.motions.length
        } 个动作${actionNames.length > 0 ? `（${actionNames.slice(0, 6).join('、')}${actionNames.length > 6 ? '…' : ''}）` : ''}`,
        result.warnings.length > 0 ? result.warnings : undefined,
      );
    } catch (error) {
      pushFeedback('error', `导入失败：${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleZipPicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const result = parseModelPackageZip(new Uint8Array(buffer));
      await applyImportedModel(result, file.name);
    } catch (error) {
      pushFeedback('error', `读取 ZIP 失败：${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDirPicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0) return;
    setBusy(true);
    try {
      const packageFiles: ModelPackageFile[] = [];
      for (const file of files) {
        const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
        packageFiles.push({
          path: relative && relative.length > 0 ? relative : file.name,
          data: new Uint8Array(await file.arrayBuffer()),
        });
      }
      const root = packageFiles[0]?.path.split('/')[0] ?? '模型目录';
      const result = parseModelPackageFiles(packageFiles);
      await applyImportedModel(result, root);
    } catch (error) {
      pushFeedback('error', `读取目录失败：${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyGuide = async () => {
    try {
      await navigator.clipboard.writeText(MODEL_INSTALL_GUIDE);
      pushFeedback('ok', '已复制安装指引到剪贴板');
    } catch (error) {
      pushFeedback('error', `复制失败：${errorText(error)}`);
    }
  };

  const handleDownloadGuide = () => {
    downloadTextFile('模型安装说明.txt', MODEL_INSTALL_GUIDE, 'text/plain');
    pushFeedback('ok', '已下载模型安装说明.txt');
  };

  const canExport = errors.length === 0;

  return (
    <div className="char-export-panel">
      <section className="char-card" aria-label="模型导出">
        <div className="char-card__head">
          <h3 className="char-card__title">校验与导出</h3>
          <span className={canExport ? 'badge badge-ok' : 'badge badge-error'}>
            {canExport
              ? warnings.length > 0
                ? `${warnings.length} 条警告`
                : '校验通过'
              : `${errors.length} 项错误`}
          </span>
        </div>
        <dl className="char-stats">
          <div>
            <dt>ArtMesh / 顶点 / 三角形</dt>
            <dd>
              {stats.artMeshes} / {stats.vertices} / {stats.triangles}
            </dd>
          </div>
          <div>
            <dt>图层组 / 绘制调用 / 蒙版裁剪</dt>
            <dd>
              {stats.layerGroups} / {stats.drawCalls} / {stats.clippedMeshes}
            </dd>
          </div>
          <div>
            <dt>关键形 / 动作 / 轨道</dt>
            <dd>
              {stats.keyforms} / {stats.motions} / {stats.tracks}
            </dd>
          </div>
          <div>
            <dt>参数 / 变形器 / 表情 / 物理</dt>
            <dd>
              {stats.parameters} / {stats.deformers} / {stats.expressions} / {stats.physics}
            </dd>
          </div>
          <div>
            <dt>导出纹理</dt>
            <dd>
              {estimate.textureFiles} 张
              {estimate.skippedImages > 0 ? `（跳过 ${estimate.skippedImages} 张未引用）` : ''}
            </dd>
          </div>
          <div>
            <dt>预计大小</dt>
            <dd>
              {formatImageBytesLabel(estimate.totalBytes)}
              <span className="char-field__value">
                model.json {formatImageBytesLabel(estimate.modelJsonBytes)} + 纹理{' '}
                {formatImageBytesLabel(estimate.textureBytes)}
              </span>
            </dd>
          </div>
        </dl>
        <div className="char-card__actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={handleExportZip}
            disabled={!canExport}
            title={canExport ? '导出 model.json + textures/*.png 的 ZIP 模型包' : '请先修复校验错误'}
          >
            导出模型 ZIP
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={prepareFileList}
            disabled={!canExport}
            title="生成并校验分文件清单，可逐项下载"
          >
            生成文件清单
          </button>
        </div>
        {!canExport ? (
          <p className="char-hint">存在校验错误，导出已阻断；请在下方问题列表中点击「定位」修复。</p>
        ) : warnings.length > 0 ? (
          <p className="char-hint">存在警告但不阻断导出，导出时会再次确认。</p>
        ) : null}
      </section>

      <section className="char-card" aria-label="校验问题">
        <div className="char-card__head">
          <h3 className="char-card__title">校验问题 ({issues.length})</h3>
          <span className="char-hint">点击定位跳转到对应面板</span>
        </div>
        {issues.length === 0 ? (
          <p className="char-muted">当前模型契约校验通过，可安全导出。</p>
        ) : (
          <ul className="char-issue-list char-export-issues">
            {issues.map((issue, index) => (
              <li
                key={`${issue.code}-${issue.path}-${index}`}
                className={issue.severity === 'error' ? 'char-issue is-error' : 'char-issue is-warn'}
              >
                <div className="char-export-issue__head">
                  <span className="char-issue__path">{issue.path}</span>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() => locateIssue(issue)}
                    title="定位到对应面板"
                  >
                    定位
                  </button>
                </div>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="char-card" aria-label="导出文件清单">
        <div className="char-card__head">
          <h3 className="char-card__title">分文件下载</h3>
          <span className="badge badge-muted">{manifest.textures.length + 1} 个文件</span>
        </div>
        <ul className="char-export-files">
          <li>
            <span className="mono">model.json</span>
            <span className="char-muted">{formatImageBytesLabel(manifest.modelJsonBytes)}</span>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => handleDownloadFile('model.json')}
              disabled={!canExport || busy}
            >
              下载
            </button>
          </li>
          {manifest.textures.map((texture) => (
            <li key={texture.path}>
              <span className="mono">{texture.path}</span>
              <span className="char-muted">
                {texture.missing ? '缺少内嵌数据' : formatImageBytesLabel(texture.bytes)}
              </span>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => handleDownloadFile(texture.path)}
                disabled={!canExport || texture.missing || busy}
              >
                下载
              </button>
            </li>
          ))}
        </ul>
        {preparedFiles.length > 0 ? (
          <p className="char-hint">
            最近一次生成的导出清单共 {preparedFiles.length} 个文件（
            {preparedFiles.map((file) => file.path).join('、')}）。
          </p>
        ) : (
          <p className="char-hint">
            路径按内嵌图片格式自动命名为 textures/&lt;name&gt;.&lt;ext&gt;，与导出 ZIP 内容一致。
          </p>
        )}
      </section>

      <section className="char-card" aria-label="导入模型">
        <div className="char-card__head">
          <h3 className="char-card__title">导入已有模型</h3>
          <span className="badge badge-muted">ZIP / 目录</span>
        </div>
        <p className="char-hint">
          读取桌面端模型包（model.json + textures/*）作为当前角色模型，导入后可继续编辑；仅替换角色模型，保留演出配置。
        </p>
        <div className="char-card__actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => zipInputRef.current?.click()}
            disabled={busy}
          >
            导入模型 ZIP
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => dirInputRef.current?.click()}
            disabled={busy}
          >
            导入模型目录
          </button>
        </div>
        <input
          ref={zipInputRef}
          type="file"
          accept=".zip,application/zip"
          className="char-hidden-input"
          onChange={(event) => void handleZipPicked(event)}
          aria-label="选择模型 ZIP 文件"
        />
        <input
          ref={dirInputRef}
          type="file"
          multiple
          className="char-hidden-input"
          onChange={(event) => void handleDirPicked(event)}
          aria-label="选择模型目录"
        />
        {busy ? <p className="char-hint">正在读取并校验模型包…</p> : null}
      </section>

      {feedback ? (
        <section
          className={`char-card char-export-feedback is-${feedback.tone}`}
          role="status"
          aria-live="polite"
        >
          <p className="char-export-feedback__message">{feedback.message}</p>
          {feedback.details && feedback.details.length > 0 ? (
            <ul className="char-export-feedback__details">
              {feedback.details.slice(0, 12).map((detail, index) => (
                <li key={`${detail}-${index}`}>{detail}</li>
              ))}
              {feedback.details.length > 12 ? <li>…另有 {feedback.details.length - 12} 条</li> : null}
            </ul>
          ) : null}
        </section>
      ) : null}

      <section className="char-card" aria-label="安装指引">
        <div className="char-card__head">
          <h3 className="char-card__title">安装到桌面端</h3>
          <div className="char-card__actions">
            <button type="button" className="btn btn-xs" onClick={() => void handleCopyGuide()}>
              复制指引
            </button>
            <button type="button" className="btn btn-xs" onClick={handleDownloadGuide}>
              下载说明
            </button>
          </div>
        </div>
        <ol className="char-export-guide">
          <li>
            点击「导出模型 ZIP」，解压后目录内应包含 <code className="mono">model.json</code> 与{' '}
            <code className="mono">textures/</code>。
          </li>
          <li>
            放到桌面端模型目录之一：
            <code className="mono">DESKBUDDY_MODEL_DIR</code> 指向的目录、用户数据目录下的{' '}
            <code className="mono">models/&lt;模型目录&gt;/</code>（Windows 通常为{' '}
            <code className="mono">%APPDATA%/Sylvie DeskBuddy/models/</code>），或开发态{' '}
            <code className="mono">apps/desktop/config/models/</code>。
          </li>
          <li>
            桌面端重启后自动加载；宠物窗收到角色模型更新广播时也会自动重载，也可在开发者控制台执行{' '}
            <code className="mono">window.deskBuddy.agent.reloadCharacterModel()</code>。
          </li>
          <li>
            模型 Motion 的 action 会进入演出动作目录，可在候选池直接选择，无需改代码；模型生效时优先于图集与占位角色。
          </li>
        </ol>
      </section>
    </div>
  );
}

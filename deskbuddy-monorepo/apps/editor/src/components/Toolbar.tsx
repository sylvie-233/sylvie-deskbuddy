'use client';

import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import type { SpriteSource } from '../lib';
import { addSource, parseProject, serializeProject, summarizeIssues } from '../lib';
import type { ActiveTab } from '../store/editorStore';
import { useEditorStore } from '../store/editorStore';
import { errorMessage, projectFileName, projectHasContent } from '../store/editorUtils';
import { importImageFile } from '../modules/sprite/importImages';
import { downloadTextFile } from './download';

const TABS: readonly { id: ActiveTab; label: string }[] = [
  { id: 'character', label: '角色模型' },
  { id: 'sprite', label: '精灵表' },
  { id: 'performance', label: '演出编排' },
  { id: 'mapping', label: '素材映射' },
  { id: 'export', label: '导出' },
];

export default function Toolbar() {
  const project = useEditorStore((state) => state.project);
  const activeTab = useEditorStore((state) => state.activeTab);
  const issues = useEditorStore((state) => state.validationIssues);
  const updateProject = useEditorStore((state) => state.updateProject);
  const newProject = useEditorStore((state) => state.newProject);
  const setProject = useEditorStore((state) => state.setProject);
  const select = useEditorStore((state) => state.select);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);
  const runValidation = useEditorStore((state) => state.runValidation);
  const setValidationOpen = useEditorStore((state) => state.setValidationOpen);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  const summary = summarizeIssues(issues);

  const handleNew = () => {
    if (projectHasContent(project)) {
      const confirmed = window.confirm('当前工程已有内容，新建工程将丢弃未保存的修改。确定继续吗？');
      if (!confirmed) return;
    }
    newProject();
  };

  const handleImagesPicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0) return;

    setImporting(true);
    const imported: SpriteSource[] = [];
    const failures: string[] = [];
    for (const file of files) {
      try {
        imported.push(await importImageFile(file));
      } catch (error) {
        failures.push(`${file.name}：${errorMessage(error)}`);
      }
    }
    if (imported.length > 0) {
      updateProject((current) => imported.reduce((acc, source) => addSource(acc, source), current));
      const first = imported[0];
      if (first) {
        setActiveTab('sprite');
        select({ kind: 'source', id: first.id });
      }
    }
    setImporting(false);
    if (failures.length > 0) {
      window.alert(`部分图片导入失败：\n${failures.join('\n')}`);
    }
  };

  const handleProjectPicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = parseProject(text);
      if (!result.ok) {
        window.alert(`打开工程失败：${result.error}`);
        return;
      }
      setProject(result.project);
      setActiveTab('sprite');
    } catch (error) {
      window.alert(`打开工程失败：${errorMessage(error)}`);
    }
  };

  const handleSave = () => {
    try {
      downloadTextFile(projectFileName(project), serializeProject(project));
    } catch (error) {
      window.alert(`保存工程失败：${errorMessage(error)}`);
    }
  };

  const handleValidate = () => {
    runValidation();
    setValidationOpen(true);
  };

  return (
    <header className="toolbar">
      <div className="toolbar-row toolbar-row-top">
        <div className="toolbar-brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="2.5" y="2.5" width="19" height="19" rx="5" stroke="currentColor" strokeWidth="1.6" />
              <path
                d="M7 15.5c1.2-2.8 2.9-4.4 5-4.4 2.1 0 3.8 1.6 5 4.4"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle cx="9.2" cy="9.4" r="1.2" fill="currentColor" />
              <circle cx="14.8" cy="9.4" r="1.2" fill="currentColor" />
            </svg>
          </span>
          <div className="brand-text">
            <span className="brand-title">Sylvie DeskBuddy</span>
            <span className="brand-sub">素材与演出编辑器</span>
          </div>
        </div>

        <div className="toolbar-project">
          <label className="sr-only" htmlFor="project-name-input">
            工程名称
          </label>
          <input
            id="project-name-input"
            className="input project-name-input"
            value={project.name}
            onChange={(event) => updateProject((current) => ({ ...current, name: event.target.value }))}
            placeholder="工程名称"
            spellCheck={false}
          />
        </div>

        <div className="toolbar-spacer" />

        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={handleNew}>
            新建工程
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => imageInputRef.current?.click()}
            disabled={importing}
          >
            {importing ? '导入中…' : '导入原画'}
          </button>
          <button type="button" className="btn" onClick={() => projectInputRef.current?.click()}>
            打开工程
          </button>
          <button type="button" className="btn" onClick={handleSave}>
            保存工程
          </button>
          <span className="toolbar-divider" aria-hidden="true" />
          <button type="button" className="btn btn-accent" onClick={handleValidate}>
            校验
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setActiveTab('export')}>
            导出
          </button>
          <button
            type="button"
            className={summary.errors > 0 ? 'validation-pill has-error' : 'validation-pill'}
            onClick={handleValidate}
            title="打开校验结果面板"
            aria-label={`校验结果：错误 ${summary.errors}，警告 ${summary.warnings}`}
          >
            <span className={summary.errors > 0 ? 'badge badge-error' : 'badge badge-ok'}>
              错误 {summary.errors}
            </span>
            <span className={summary.warnings > 0 ? 'badge badge-warn' : 'badge badge-muted'}>
              警告 {summary.warnings}
            </span>
          </button>
        </div>
      </div>

      <div className="toolbar-row toolbar-row-bottom">
        <nav className="toolbar-tabs" role="tablist" aria-label="编辑器工作区">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={activeTab === tab.id ? 'tab tab-active' : 'tab'}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
        <span className="toolbar-meta">本地编辑 · 修改即时校验 · 保存为 .dbproj.json</span>
      </div>

      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/webp,image/jpeg"
        multiple
        hidden
        onChange={(event) => {
          void handleImagesPicked(event);
        }}
      />
      <input
        ref={projectInputRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          void handleProjectPicked(event);
        }}
      />
    </header>
  );
}

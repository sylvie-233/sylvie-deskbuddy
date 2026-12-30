'use client';

import type { EditorProject, ValidationIssue } from '../lib';
import { summarizeIssues } from '../lib';
import { useEditorStore } from '../store/editorStore';
import { resolveIssueNavigation } from './issueNavigation';

interface IssueRowProps {
  issue: ValidationIssue;
  project: EditorProject;
}

function IssueRow({ issue, project }: IssueRowProps) {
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
    setActiveTab(navigation.tab);
    setValidationOpen(false);
  };

  return (
    <li className={`issue-item issue-item-clickable issue-${issue.severity}`}>
      <button
        type="button"
        className="issue-button"
        onClick={handleNavigate}
        title="点击定位到对应对象"
      >
        {content}
      </button>
    </li>
  );
}

export default function ValidationPanel() {
  const open = useEditorStore((state) => state.validationOpen);
  const issues = useEditorStore((state) => state.validationIssues);
  const project = useEditorStore((state) => state.project);
  const runValidation = useEditorStore((state) => state.runValidation);
  const setValidationOpen = useEditorStore((state) => state.setValidationOpen);

  if (!open) return null;

  const summary = summarizeIssues(issues);
  const errors = issues.filter((issue) => issue.severity === 'error');
  const warnings = issues.filter((issue) => issue.severity === 'warn');
  const close = () => setValidationOpen(false);

  return (
    <div className="validation-layer">
      <button
        type="button"
        className="validation-backdrop"
        aria-label="关闭校验结果面板"
        onClick={close}
      />
      <aside className="validation-drawer" role="dialog" aria-modal="true" aria-label="校验结果">
        <header className="validation-header">
          <div>
            <h2 className="panel-title">校验结果</h2>
            <p className="validation-subtitle">
              错误会阻断导出；告警可确认后继续。点击问题可定位到对应对象。
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={close}
            aria-label="关闭校验结果面板"
          >
            ✕
          </button>
        </header>

        <div className="validation-summary">
          <span className={summary.errors > 0 ? 'badge badge-error' : 'badge badge-ok'}>
            错误 {summary.errors}
          </span>
          <span className={summary.warnings > 0 ? 'badge badge-warn' : 'badge badge-muted'}>
            警告 {summary.warnings}
          </span>
          <span className="toolbar-spacer" />
          <button type="button" className="btn btn-primary btn-sm" onClick={runValidation}>
            重新校验
          </button>
        </div>

        <div className="validation-body">
          {issues.length === 0 ? (
            <div className="validation-empty">
              <strong>全部通过</strong>
              <p>未发现校验问题，可以前往「导出」生成配置与图集。</p>
            </div>
          ) : null}

          {errors.length > 0 ? (
            <section className="validation-group">
              <h3 className="validation-group-title">
                错误 <span className="badge badge-error">{errors.length}</span>
              </h3>
              <ul className="issue-list">
                {errors.map((issue, index) => (
                  <IssueRow key={`err-${issue.code}-${issue.path ?? ''}-${index}`} issue={issue} project={project} />
                ))}
              </ul>
            </section>
          ) : null}

          {warnings.length > 0 ? (
            <section className="validation-group">
              <h3 className="validation-group-title">
                警告 <span className="badge badge-warn">{warnings.length}</span>
              </h3>
              <ul className="issue-list">
                {warnings.map((issue, index) => (
                  <IssueRow key={`warn-${issue.code}-${issue.path ?? ''}-${index}`} issue={issue} project={project} />
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        <footer className="validation-footer">
          <button type="button" className="btn btn-ghost" onClick={close}>
            关闭
          </button>
          {errors.length === 0 ? (
            <span className="hint">无阻断性错误，可继续导出配置。</span>
          ) : (
            <span className="hint">请先修复 {errors.length} 个错误后再导出。</span>
          )}
        </footer>
      </aside>
    </div>
  );
}

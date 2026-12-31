import { useId, useState } from 'react';
import type {
  McpServerConfig,
  McpServerInput,
  McpServerPatch,
  McpServerStatus,
  McpServerView,
  McpTransport,
} from '@deskbuddy/types';
import {
  MCP_LIMITS,
  describeMcpServer,
  parseMcpArgsText,
  parseMcpEnvText,
  parseMcpHeadersText,
} from '@deskbuddy/core';
import { cx } from './shared';

export interface McpSectionProps {
  servers: McpServerView[];
  disabled?: boolean;
  onCreate: (input: McpServerInput) => void | Promise<void>;
  onUpdate: (id: string, patch: McpServerPatch) => void | Promise<void>;
  onRemove: (id: string) => void | Promise<void>;
  onReconnect: (id: string) => void | Promise<void>;
}

/** 阿里云云效 MCP 预设（不包含访问令牌，需用户自行填写） */
export const YUNXIAO_MCP_PRESET = {
  name: '阿里云云效',
  description: '阿里云云效 DevOps MCP 服务器（查询项目、工作项、代码库等）',
  transport: 'stdio' as McpTransport,
  command: 'npx',
  args: ['-y', 'alibabacloud-devops-mcp-server'],
  envKeys: ['YUNXIAO_ACCESS_TOKEN'],
} as const;

const STATUS_LABELS: Record<McpServerStatus, string> = {
  disabled: '已停用',
  connecting: '连接中…',
  connected: '已连接',
  error: '连接失败',
};

function statusLabel(server: McpServerView): string {
  if (server.status === 'connected') {
    return `已连接 · ${server.tools.length} 个工具`;
  }
  return STATUS_LABELS[server.status] ?? server.status;
}

function errorDetail(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const text = raw.trim();
  return text.length > 0 ? text : fallback;
}

function envToText(env: Record<string, string> | undefined): string {
  if (!env) return '';
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

function headersToText(headers: Record<string, string> | undefined): string {
  if (!headers) return '';
  return Object.entries(headers)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
}

interface McpFormState {
  name: string;
  description: string;
  transport: McpTransport;
  command: string;
  argsText: string;
  envText: string;
  cwd: string;
  url: string;
  headersText: string;
  autoApprove: boolean;
  enabled: boolean;
  timeoutSec: string;
}

const EMPTY_FORM: McpFormState = {
  name: '',
  description: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  envText: '',
  cwd: '',
  url: '',
  headersText: '',
  autoApprove: false,
  enabled: true,
  timeoutSec: '',
};

function formFromConfig(config: McpServerConfig): McpFormState {
  return {
    name: config.name,
    description: config.description,
    transport: config.transport,
    command: config.command ?? '',
    argsText: (config.args ?? []).join('\n'),
    envText: envToText(config.env),
    cwd: config.cwd ?? '',
    url: config.url ?? '',
    headersText: headersToText(config.headers),
    autoApprove: config.autoApprove,
    enabled: config.enabled,
    timeoutSec: config.timeoutMs ? String(Math.round(config.timeoutMs / 1000)) : '',
  };
}

/**
 * MCP 接入设置分区：新增/编辑/启停/重连/删除 MCP 服务器（stdio 本地子进程或 Streamable HTTP），
 * 展示连接状态与已发现的工具列表；一个服务器连接成功后其工具会作为动态插件出现在「插件」分区与对话工具中。
 */
export function McpSection({
  servers,
  disabled = false,
  onCreate,
  onUpdate,
  onRemove,
  onReconnect,
}: McpSectionProps) {
  const uid = useId();
  const [form, setForm] = useState<McpFormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const update = (patch: Partial<McpFormState>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    if (error) setError(null);
    if (notice) setNotice(null);
  };

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
  };

  const applyPreset = () => {
    if (disabled || submitting) return;
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      name: YUNXIAO_MCP_PRESET.name,
      description: YUNXIAO_MCP_PRESET.description,
      transport: YUNXIAO_MCP_PRESET.transport,
      command: YUNXIAO_MCP_PRESET.command,
      argsText: YUNXIAO_MCP_PRESET.args.join('\n'),
      envText: `${YUNXIAO_MCP_PRESET.envKeys.map((key) => `${key}=`).join('\n')}`,
      timeoutSec: '60',
    });
    setError(null);
    setNotice('已填入阿里云云效预设，请填写 YUNXIAO_ACCESS_TOKEN 访问令牌后创建');
  };

  const startEdit = (config: McpServerConfig) => {
    if (disabled || submitting) return;
    setForm(formFromConfig(config));
    setEditingId(config.id);
    setError(null);
    setNotice(null);
  };

  const buildInput = (): McpServerInput | null => {
    const name = form.name.trim();
    if (name.length === 0) {
      setError('请填写服务器名称');
      return null;
    }
    if (name.length > MCP_LIMITS.nameMaxChars) {
      setError(`服务器名称不能超过 ${MCP_LIMITS.nameMaxChars} 个字符`);
      return null;
    }
    if (form.description.trim().length > MCP_LIMITS.descriptionMaxChars) {
      setError(`描述不能超过 ${MCP_LIMITS.descriptionMaxChars} 个字符`);
      return null;
    }
    const input: McpServerInput = {
      name,
      description: form.description.trim(),
      enabled: form.enabled,
      transport: form.transport,
      autoApprove: form.autoApprove,
    };
    const timeoutText = form.timeoutSec.trim();
    if (timeoutText.length > 0) {
      const seconds = Number(timeoutText);
      if (!Number.isFinite(seconds) || seconds < 1 || seconds > 120) {
        setError('超时时间需为 1-120 秒');
        return null;
      }
      input.timeoutMs = Math.round(seconds * 1000);
    }
    if (form.transport === 'stdio') {
      const command = form.command.trim();
      if (command.length === 0) {
        setError('请填写启动命令（command）');
        return null;
      }
      input.command = command;
      const args = parseMcpArgsText(form.argsText);
      if (args.length > 0) input.args = args;
      const env = parseMcpEnvText(form.envText);
      if (Object.keys(env).length > 0) input.env = env;
      const cwd = form.cwd.trim();
      if (cwd.length > 0) input.cwd = cwd;
    } else {
      const url = form.url.trim();
      if (url.length === 0) {
        setError('请填写服务器地址（URL）');
        return null;
      }
      input.url = url;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          setError('服务器地址必须以 http:// 或 https:// 开头');
          return null;
        }
      } catch {
        setError('服务器地址格式不正确');
        return null;
      }
      const headers = parseMcpHeadersText(form.headersText);
      if (Object.keys(headers).length > 0) input.headers = headers;
    }
    return input;
  };

  const handleSubmit = async () => {
    if (disabled || submitting) return;
    setError(null);
    setNotice(null);
    const input = buildInput();
    if (!input) return;
    setSubmitting(true);
    try {
      if (editingId) {
        await onUpdate(editingId, input);
        resetForm();
        setNotice('已保存 MCP 服务器配置并重新连接');
      } else {
        await onCreate(input);
        resetForm();
        setNotice('已添加 MCP 服务器，正在连接并发现工具…');
      }
    } catch (err) {
      setError(`${editingId ? '保存失败' : '创建失败'}：${errorDetail(err, '请稍后重试')}`);
    } finally {
      setSubmitting(false);
    }
  };

  const runAction = async (id: string, action: () => void | Promise<void>, fallback: string) => {
    if (disabled || pendingId) return;
    setError(null);
    setPendingId(id);
    try {
      await action();
    } catch (err) {
      setError(`${fallback}：${errorDetail(err, '请稍后重试')}`);
    } finally {
      setPendingId(null);
    }
  };

  const list = Array.isArray(servers) ? servers : [];

  return (
    <div className="db-mcp">
      <div className="db-mcp__intro">
        <h3 className="db-section__title">MCP 接入</h3>
        <p className="db-section__desc db-mcp__hint">
          接入外部 MCP（Model Context Protocol）服务器，把它们的工具提供给对话中的模型使用。支持本地
          stdio 命令（如 npx 启动的服务）与 Streamable HTTP 远程服务；默认每次工具调用都需要确认，可在服务器上开启自动批准。
        </p>
      </div>

      <section className="db-card db-mcp-form" aria-label="新建 MCP 服务器">
        <div className="db-mcp-form__head">
          <h4 className="db-section__subtitle db-mcp-form__title">
            {editingId ? '编辑 MCP 服务器' : '新建 MCP 服务器'}
          </h4>
          <div className="db-mcp-form__presets">
            <button
              type="button"
              className="db-btn db-btn--small"
              onClick={applyPreset}
              disabled={disabled || submitting}
              data-action="preset-yunxiao-mcp"
            >
              阿里云云效（预设）
            </button>
            {editingId ? (
              <button
                type="button"
                className="db-btn db-btn--small"
                onClick={resetForm}
                disabled={submitting}
                data-action="cancel-edit-mcp"
              >
                取消编辑
              </button>
            ) : null}
          </div>
        </div>

        <div className="db-mcp-form__grid">
          <label className="db-field" htmlFor={`${uid}-mcp-name`}>
            <span className="db-field__label">名称</span>
            <input
              id={`${uid}-mcp-name`}
              className="db-input"
              type="text"
              value={form.name}
              maxLength={MCP_LIMITS.nameMaxChars}
              placeholder="例如：阿里云云效"
              onChange={(event) => update({ name: event.target.value })}
              disabled={disabled || submitting}
            />
          </label>
          <label className="db-field" htmlFor={`${uid}-mcp-transport`}>
            <span className="db-field__label">连接方式</span>
            <select
              id={`${uid}-mcp-transport`}
              className="db-select"
              value={form.transport}
              onChange={(event) =>
                update({ transport: event.target.value === 'http' ? 'http' : 'stdio' })
              }
              disabled={disabled || submitting}
            >
              <option value="stdio">stdio（本地命令）</option>
              <option value="http">HTTP（Streamable HTTP）</option>
            </select>
          </label>
          <label className="db-field db-mcp-form__wide" htmlFor={`${uid}-mcp-desc`}>
            <span className="db-field__label">描述（可选）</span>
            <input
              id={`${uid}-mcp-desc`}
              className="db-input"
              type="text"
              value={form.description}
              maxLength={MCP_LIMITS.descriptionMaxChars}
              placeholder="这个 MCP 服务器提供什么能力"
              onChange={(event) => update({ description: event.target.value })}
              disabled={disabled || submitting}
            />
          </label>

          {form.transport === 'stdio' ? (
            <>
              <label className="db-field" htmlFor={`${uid}-mcp-command`}>
                <span className="db-field__label">命令（command）</span>
                <input
                  id={`${uid}-mcp-command`}
                  className="db-input"
                  type="text"
                  value={form.command}
                  maxLength={MCP_LIMITS.commandMaxChars}
                  placeholder="例如：npx 或 node"
                  onChange={(event) => update({ command: event.target.value })}
                  disabled={disabled || submitting}
                />
              </label>
              <label className="db-field" htmlFor={`${uid}-mcp-cwd`}>
                <span className="db-field__label">工作目录（可选）</span>
                <input
                  id={`${uid}-mcp-cwd`}
                  className="db-input"
                  type="text"
                  value={form.cwd}
                  maxLength={MCP_LIMITS.cwdMaxChars}
                  placeholder="默认使用应用工作目录"
                  onChange={(event) => update({ cwd: event.target.value })}
                  disabled={disabled || submitting}
                />
              </label>
              <label className="db-field db-mcp-form__wide" htmlFor={`${uid}-mcp-args`}>
                <span className="db-field__label">参数（每行一个）</span>
                <textarea
                  id={`${uid}-mcp-args`}
                  className="db-textarea"
                  rows={3}
                  value={form.argsText}
                  placeholder={'-y\nalibabacloud-devops-mcp-server'}
                  onChange={(event) => update({ argsText: event.target.value })}
                  disabled={disabled || submitting}
                />
              </label>
              <label className="db-field db-mcp-form__wide" htmlFor={`${uid}-mcp-env`}>
                <span className="db-field__label">环境变量（每行 KEY=VALUE，仅保存在本机）</span>
                <textarea
                  id={`${uid}-mcp-env`}
                  className="db-textarea"
                  rows={3}
                  value={form.envText}
                  placeholder="YUNXIAO_ACCESS_TOKEN=你的访问令牌"
                  onChange={(event) => update({ envText: event.target.value })}
                  disabled={disabled || submitting}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </>
          ) : (
            <>
              <label className="db-field db-mcp-form__wide" htmlFor={`${uid}-mcp-url`}>
                <span className="db-field__label">服务器地址（URL）</span>
                <input
                  id={`${uid}-mcp-url`}
                  className="db-input"
                  type="text"
                  value={form.url}
                  maxLength={MCP_LIMITS.urlMaxChars}
                  placeholder="https://example.com/mcp"
                  onChange={(event) => update({ url: event.target.value })}
                  disabled={disabled || submitting}
                />
              </label>
              <label className="db-field db-mcp-form__wide" htmlFor={`${uid}-mcp-headers`}>
                <span className="db-field__label">请求头（每行 KEY: VALUE，仅保存在本机）</span>
                <textarea
                  id={`${uid}-mcp-headers`}
                  className="db-textarea"
                  rows={3}
                  value={form.headersText}
                  placeholder="Authorization: Bearer 你的令牌"
                  onChange={(event) => update({ headersText: event.target.value })}
                  disabled={disabled || submitting}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </>
          )}

          <label className="db-field" htmlFor={`${uid}-mcp-timeout`}>
            <span className="db-field__label">请求超时秒数（可选，1-120）</span>
            <input
              id={`${uid}-mcp-timeout`}
              className="db-input"
              type="number"
              min={1}
              max={120}
              value={form.timeoutSec}
              placeholder="stdio 默认 15 秒，工具调用默认 60 秒"
              onChange={(event) => update({ timeoutSec: event.target.value })}
              disabled={disabled || submitting}
            />
          </label>
          <div className="db-mcp-form__checks">
            <label className="db-checkbox__label db-mcp-form__check">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(event) => update({ enabled: event.target.checked })}
                disabled={disabled || submitting}
              />
              <span>保存后立即启用</span>
            </label>
            <label className="db-checkbox__label db-mcp-form__check">
              <input
                type="checkbox"
                checked={form.autoApprove}
                onChange={(event) => update({ autoApprove: event.target.checked })}
                disabled={disabled || submitting}
              />
              <span>自动批准工具调用（跳过确认弹窗）</span>
            </label>
          </div>
        </div>

        <div className="db-mcp-form__actions">
          <button
            type="button"
            className="db-btn db-btn--primary"
            onClick={() => {
              void handleSubmit();
            }}
            disabled={disabled || submitting}
            data-action={editingId ? 'update-mcp' : 'create-mcp'}
          >
            {submitting ? (editingId ? '保存中…' : '创建中…') : editingId ? '保存修改' : '添加服务器'}
          </button>
          {!editingId ? (
            <button
              type="button"
              className="db-btn db-btn--small"
              onClick={resetForm}
              disabled={disabled || submitting}
              data-action="reset-mcp-form"
            >
              清空
            </button>
          ) : null}
        </div>

        {error ? (
          <p className="db-section__note db-section__note--warn db-mcp__error" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="db-section__note db-mcp__notice" role="status">
            {notice}
          </p>
        ) : null}
      </section>

      <section className="db-mcp-list" aria-label="MCP 服务器列表">
        <h4 className="db-mcp-list__title">已配置的 MCP 服务器（{list.length}）</h4>
        {list.length === 0 ? (
          <p className="db-mcp-list__empty">
            还没有配置 MCP 服务器。可以点击「阿里云云效（预设）」快速填写，或手动添加本地
            stdio / 远程 HTTP 服务；首次通过 npx 启动的服务器需要联网下载依赖包。
          </p>
        ) : (
          <ul className="db-mcp-list__items">
            {list.map((server) => {
              const config = server.config;
              const id = config.id;
              const busyItem = pendingId === id;
              return (
                <li
                  key={id}
                  className={cx(
                    'db-card',
                    'db-mcp-item',
                    !config.enabled && 'db-mcp-item--disabled',
                    server.status === 'error' && 'db-mcp-item--error',
                  )}
                  data-mcp-id={id}
                >
                  <div className="db-mcp-item__head">
                    <div className="db-mcp-item__title-wrap">
                      <strong className="db-mcp-item__title">{config.name}</strong>
                      <span
                        className={cx(
                          'db-badge',
                          server.status === 'connected'
                            ? 'db-badge--success'
                            : server.status === 'error'
                              ? 'db-badge--error'
                              : server.status === 'connecting'
                                ? 'db-badge--info'
                                : 'db-badge--muted',
                        )}
                      >
                        {statusLabel(server)}
                      </span>
                      <span className="db-badge db-badge--muted">
                        {config.transport === 'http' ? 'HTTP' : 'stdio'}
                      </span>
                    </div>
                    <div className="db-mcp-item__actions">
                      <button
                        type="button"
                        className="db-btn db-btn--small db-btn--ghost"
                        onClick={() =>
                          void runAction(
                            id,
                            () => onUpdate(id, { enabled: !config.enabled }),
                            config.enabled ? '停用失败' : '启用失败',
                          )
                        }
                        disabled={disabled || pendingId !== null}
                        data-action="toggle-mcp"
                      >
                        {config.enabled ? '停用' : '启用'}
                      </button>
                      <button
                        type="button"
                        className="db-btn db-btn--small db-btn--ghost"
                        onClick={() =>
                          void runAction(
                            id,
                            () => onUpdate(id, { autoApprove: !config.autoApprove }),
                            '更新自动批准失败',
                          )
                        }
                        disabled={disabled || pendingId !== null}
                        data-action="toggle-mcp-auto-approve"
                      >
                        {config.autoApprove ? '自动批准：开' : '自动批准：关'}
                      </button>
                      <button
                        type="button"
                        className="db-btn db-btn--small db-btn--ghost"
                        onClick={() => void runAction(id, () => onReconnect(id), '重连失败')}
                        disabled={disabled || pendingId !== null || !config.enabled}
                        data-action="reconnect-mcp"
                      >
                        {busyItem ? '处理中…' : '重连'}
                      </button>
                      <button
                        type="button"
                        className="db-btn db-btn--small db-btn--ghost"
                        onClick={() => startEdit(config)}
                        disabled={disabled || submitting}
                        data-action="edit-mcp"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="db-btn db-btn--small db-btn--danger"
                        onClick={() => void runAction(id, () => onRemove(id), '删除失败')}
                        disabled={disabled || pendingId !== null}
                        data-action="remove-mcp"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  {config.description ? (
                    <p className="db-mcp-item__desc">{config.description}</p>
                  ) : null}
                  <p className="db-mcp-item__command" title={describeMcpServer(config)}>
                    <code>{describeMcpServer(config)}</code>
                  </p>
                  {server.serverName ? (
                    <p className="db-mcp-item__meta">
                      服务端：{server.serverName}
                      {server.serverVersion ? ` v${server.serverVersion}` : ''}
                      {server.protocolVersion ? ` · 协议 ${server.protocolVersion}` : ''}
                    </p>
                  ) : null}
                  {server.error ? (
                    <p className="db-section__note db-section__note--warn db-mcp-item__error" role="alert">
                      {server.error}
                    </p>
                  ) : null}
                  {server.tools.length > 0 ? (
                    <div className="db-mcp-item__tools">
                      <span className="db-mcp-item__tools-label">
                        可用工具（{server.tools.length}）
                      </span>
                      <ul className="db-mcp-item__tool-list">
                        {server.tools.map((tool) => (
                          <li key={tool.name} className="db-mcp-item__tool">
                            <code>{tool.name}</code>
                            {tool.description ? <span>{tool.description}</span> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

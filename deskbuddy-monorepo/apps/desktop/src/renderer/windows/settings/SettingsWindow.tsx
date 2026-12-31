import { useCallback, useEffect, useRef, useState } from 'react';
import { createId, createInitialBond } from '@deskbuddy/core';
import { SettingsPanel, ToastStack } from '@deskbuddy/react';
import type { ToastItem, ToastKind } from '@deskbuddy/react';
import type {
  BondState,
  McpServerInput,
  McpServerPatch,
  McpServerView,
  MemoryEntry,
  MemorySaveInput,
  PerformanceConfigPayload,
  PerformanceConfigReloadResult,
  PluginSummary,
  SaveSettingsRequest,
  ScheduleInput,
  ScheduleItem,
  SchedulePatch,
  SettingsSnapshot,
} from '@deskbuddy/types';
import { asError, messageFromError } from '../../lib/errors';
import { extractPoolCandidates } from '../../lib/performance';
import { readSpeechAvailability } from '../../lib/speech';

const TOAST_DURATION_MS = 4200;

/**
 * 设置窗：
 * - 并行加载设置快照、插件与插件设置、记忆、关系、演出配置与语音能力；
 * - 所有落盘操作失败时给出 toast 并抛出 Error，让面板内联错误同步展示；
 * - 顶栏提供「重载演出配置」并展示结果，底部可折叠查看当前生效的演出配置概要。
 */
export function SettingsWindow() {
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [plugins, setPlugins] = useState<PluginSummary[]>([]);
  const [pluginSettings, setPluginSettings] = useState<Record<string, Record<string, unknown>>>({});
  const [memory, setMemory] = useState<MemoryEntry[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerView[]>([]);
  const [bond, setBond] = useState<BondState>(() => createInitialBond(Date.now()));
  const [speechAvailability] = useState(() => readSpeechAvailability().ui);
  const [perfConfig, setPerfConfig] = useState<PerformanceConfigPayload | null>(null);
  const [reloadResult, setReloadResult] = useState<PerformanceConfigReloadResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const bondRef = useRef<BondState>(bond);
  const loadSeqRef = useRef(0);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const notify = useCallback((text: string, kind: ToastKind = 'info') => {
    const content = typeof text === 'string' ? text : '';
    if (content.trim().length === 0) return;
    const id = createId('settings-toast');
    setToasts((prev) => [...prev.slice(-4), { id, text: content, kind }]);
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((toast) => toast.id !== id));
    }, TOAST_DURATION_MS);
    toastTimersRef.current.set(id, timer);
  }, []);

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  // 卸载时清理 toast 定时器与未完成的加载序号
  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const refreshPerfConfig = useCallback(async () => {
    try {
      const next = await window.deskBuddy.agent.getPerformanceConfig();
      if (next && typeof next === 'object') setPerfConfig(next);
    } catch {
      // 刷新演出配置失败时保留旧概要
    }
  }, []);

  const refreshSchedules = useCallback(async () => {
    try {
      const list = await window.deskBuddy.schedule?.list?.();
      if (Array.isArray(list)) setSchedules(list);
    } catch {
      // 刷新定时任务列表失败时保留旧列表
    }
  }, []);

  const refreshMcpServers = useCallback(async () => {
    try {
      const list = await window.deskBuddy.mcp?.list?.();
      if (Array.isArray(list)) setMcpServers(list);
    } catch {
      // 刷新 MCP 服务器列表失败时保留旧列表
    }
  }, []);

  const refreshMemory = useCallback(async () => {
    try {
      const list = await window.deskBuddy.memory.list();
      if (Array.isArray(list)) setMemory(list);
    } catch {
      // 刷新记忆列表失败时保留旧列表
    }
  }, []);

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [nextSnapshot, nextPlugins, nextMemory, nextSchedules, nextMcp, nextBond, nextPerf] =
        await Promise.all([
          window.deskBuddy.settings.get(),
          window.deskBuddy.agent.getPlugins().catch(() => [] as PluginSummary[]),
          window.deskBuddy.memory.list().catch(() => [] as MemoryEntry[]),
          window.deskBuddy.schedule?.list?.().catch(() => [] as ScheduleItem[]) ??
            Promise.resolve([] as ScheduleItem[]),
          window.deskBuddy.mcp?.list?.().catch(() => [] as McpServerView[]) ??
            Promise.resolve([] as McpServerView[]),
          window.deskBuddy.memory.getBond().catch(() => null),
          window.deskBuddy.agent.getPerformanceConfig().catch(() => null),
        ]);
      if (seq !== loadSeqRef.current) return;
      if (!nextSnapshot || typeof nextSnapshot !== 'object' || !nextSnapshot.settings) {
        throw new Error('设置数据为空');
      }

      const safePlugins = (Array.isArray(nextPlugins) ? nextPlugins : []).filter(
        (plugin): plugin is PluginSummary =>
          Boolean(plugin && typeof plugin === 'object' && typeof plugin.id === 'string'),
      );
      const nextPluginSettings: Record<string, Record<string, unknown>> = {};
      await Promise.all(
        safePlugins.map(async (plugin) => {
          try {
            const values = await window.deskBuddy.agent.getPluginSettings(plugin.id);
            nextPluginSettings[plugin.id] =
              values && typeof values === 'object' ? values : {};
          } catch {
            nextPluginSettings[plugin.id] = {};
          }
        }),
      );
      if (seq !== loadSeqRef.current) return;

      const normalizedBond = nextBond ?? createInitialBond(Date.now());
      bondRef.current = normalizedBond;
      setSnapshot(nextSnapshot);
      setPlugins(safePlugins);
      setPluginSettings(nextPluginSettings);
      setMemory(Array.isArray(nextMemory) ? nextMemory : []);
      setSchedules(Array.isArray(nextSchedules) ? nextSchedules : []);
      setMcpServers(Array.isArray(nextMcp) ? nextMcp : []);
      setBond(normalizedBond);
      setPerfConfig(nextPerf && typeof nextPerf === 'object' ? nextPerf : null);
      setLoading(false);
    } catch (error) {
      if (seq !== loadSeqRef.current) return;
      setLoading(false);
      setLoadError(messageFromError(error, '加载设置失败'));
    }
  }, []);

  useEffect(() => {
    void loadAll();
    return () => {
      // 使卸载后返回的加载结果失效
      loadSeqRef.current += 1;
    };
  }, [loadAll]);

  // 订阅演出配置重载广播，保持配置概要即时更新
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      const maybe = window.deskBuddy?.agent?.onPerformanceConfig?.((payload) => {
        if (payload && typeof payload === 'object') setPerfConfig(payload);
      });
      if (typeof maybe === 'function') unsubscribe = maybe;
    } catch {
      // 订阅不可用时忽略
    }
    return () => {
      try {
        unsubscribe?.();
      } catch {
        // 忽略取消订阅异常
      }
    };
  }, []);

  // 订阅定时任务变更广播（宠物窗/对话窗通过插件增删任务时同步刷新）
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      const maybe = window.deskBuddy?.schedule?.onChanged?.((items) => {
        setSchedules(Array.isArray(items) ? items : []);
      });
      if (typeof maybe === 'function') unsubscribe = maybe;
    } catch {
      // 订阅不可用时忽略
    }
    return () => {
      try {
        unsubscribe?.();
      } catch {
        // 忽略取消订阅异常
      }
    };
  }, []);

  // 订阅 MCP 服务器状态/列表变更（仅设置窗接收）
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      const maybe = window.deskBuddy?.mcp?.onChanged?.((servers) => {
        setMcpServers(Array.isArray(servers) ? servers : []);
      });
      if (typeof maybe === 'function') unsubscribe = maybe;
    } catch {
      // 订阅不可用时忽略
    }
    return () => {
      try {
        unsubscribe?.();
      } catch {
        // 忽略取消订阅异常
      }
    };
  }, []);

  const handleSaveSettings = async (request: SaveSettingsRequest): Promise<void> => {
    setSaving(true);
    try {
      const next = await window.deskBuddy.settings.save(request);
      if (next && typeof next === 'object') setSnapshot(next);
      notify('设置已保存', 'success');
      await refreshPerfConfig();
    } catch (error) {
      const message = messageFromError(error, '保存设置失败');
      notify(`保存设置失败：${message}`, 'error');
      throw asError(error, message);
    } finally {
      setSaving(false);
    }
  };

  const handlePickDirectory = async (): Promise<string | null> => {
    try {
      const picked = await window.deskBuddy.fs.pickDirectory();
      return typeof picked === 'string' ? picked : null;
    } catch (error) {
      const message = messageFromError(error, '选择目录失败');
      notify(`选择目录失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleGetQuickAuthorizeDirs = async (): Promise<string[]> => {
    try {
      const dirs = await window.deskBuddy.fs.getQuickAuthorizeDirs();
      return Array.isArray(dirs)
        ? dirs.filter((dir): dir is string => typeof dir === 'string' && dir.trim().length > 0)
        : [];
    } catch (error) {
      const message = messageFromError(error, '获取可授权目录失败');
      notify(`获取可授权目录失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleTogglePlugin = async (pluginId: string, enabled: boolean): Promise<void> => {
    try {
      const ok = await window.deskBuddy.agent.setPluginEnabled(pluginId, enabled);
      if (ok === false) throw new Error('插件状态未能保存');
      try {
        const nextPlugins = await window.deskBuddy.agent.getPlugins();
        if (Array.isArray(nextPlugins)) setPlugins(nextPlugins);
      } catch {
        // 刷新插件列表失败时保留旧列表
      }
      notify(enabled ? '插件已启用' : '插件已禁用', 'success');
    } catch (error) {
      const message = messageFromError(error, '切换插件状态失败');
      notify(`切换插件状态失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleSavePluginSettings = async (
    pluginId: string,
    values: Record<string, unknown>,
  ): Promise<void> => {
    try {
      const ok = await window.deskBuddy.agent.savePluginSettings(pluginId, values);
      if (ok === false) throw new Error('插件设置未能保存');
      let latest: Record<string, unknown> | null = null;
      try {
        const current = await window.deskBuddy.agent.getPluginSettings(pluginId);
        if (current && typeof current === 'object') latest = current;
      } catch {
        // 读取最新插件设置失败时回退为已保存的值
      }
      setPluginSettings((prev) => ({
        ...prev,
        [pluginId]: latest ?? values,
      }));
      notify('插件设置已保存', 'success');
    } catch (error) {
      const message = messageFromError(error, '保存插件设置失败');
      notify(`保存插件设置失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleSaveMemory = async (input: MemorySaveInput): Promise<void> => {
    try {
      await window.deskBuddy.memory.save(input);
      await refreshMemory();
      notify('记忆已保存', 'success');
    } catch (error) {
      const message = messageFromError(error, '保存记忆失败');
      notify(`保存记忆失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleForgetMemory = async (id: string): Promise<void> => {
    try {
      const ok = await window.deskBuddy.memory.forget(id);
      if (ok === false) throw new Error('记忆条目不存在或已被删除');
      await refreshMemory();
      notify('记忆已删除', 'success');
    } catch (error) {
      const message = messageFromError(error, '删除记忆失败');
      notify(`删除记忆失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleClearMemory = async (): Promise<void> => {
    try {
      const removed = await window.deskBuddy.memory.clear();
      await refreshMemory();
      const count = typeof removed === 'number' && Number.isFinite(removed) ? removed : 0;
      notify(`已清空 ${count} 条记忆`, 'success');
    } catch (error) {
      const message = messageFromError(error, '清空记忆失败');
      notify(`清空记忆失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleCreateSchedule = async (input: ScheduleInput): Promise<void> => {
    try {
      await window.deskBuddy.schedule.create(input);
      await refreshSchedules();
      notify('定时任务已创建', 'success');
    } catch (error) {
      const message = messageFromError(error, '创建定时任务失败');
      notify(`创建定时任务失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleUpdateSchedule = async (id: string, patch: SchedulePatch): Promise<void> => {
    try {
      const updated = await window.deskBuddy.schedule.update(id, patch);
      if (!updated) throw new Error('定时任务不存在或已被删除');
      await refreshSchedules();
      notify(updated.enabled ? '定时任务已更新' : '定时任务已暂停', 'success');
    } catch (error) {
      const message = messageFromError(error, '更新定时任务失败');
      notify(`更新定时任务失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleRemoveSchedule = async (id: string): Promise<void> => {
    try {
      const ok = await window.deskBuddy.schedule.remove(id);
      if (!ok) throw new Error('定时任务不存在或已被删除');
      await refreshSchedules();
      notify('定时任务已删除', 'success');
    } catch (error) {
      const message = messageFromError(error, '删除定时任务失败');
      notify(`删除定时任务失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleRunSchedule = async (id: string): Promise<void> => {
    try {
      const ran = await window.deskBuddy.schedule.runNow(id);
      if (!ran) throw new Error('定时任务不存在或已被删除');
      await refreshSchedules();
      notify('已立即运行，请查看宠物窗或对话窗', 'success');
    } catch (error) {
      const message = messageFromError(error, '运行定时任务失败');
      notify(`运行定时任务失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleCreateMcpServer = async (input: McpServerInput): Promise<void> => {
    try {
      await window.deskBuddy.mcp.create(input);
      await refreshMcpServers();
      notify('MCP 服务器已添加，正在连接并发现工具…', 'success');
    } catch (error) {
      const message = messageFromError(error, '创建 MCP 服务器失败');
      notify(`创建 MCP 服务器失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleUpdateMcpServer = async (id: string, patch: McpServerPatch): Promise<void> => {
    try {
      const updated = await window.deskBuddy.mcp.update(id, patch);
      if (!updated) throw new Error('MCP 服务器不存在或已被删除');
      await refreshMcpServers();
      notify('MCP 服务器配置已更新', 'success');
    } catch (error) {
      const message = messageFromError(error, '更新 MCP 服务器失败');
      notify(`更新 MCP 服务器失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleRemoveMcpServer = async (id: string): Promise<void> => {
    try {
      const ok = await window.deskBuddy.mcp.remove(id);
      if (!ok) throw new Error('MCP 服务器不存在或已被删除');
      await refreshMcpServers();
      notify('MCP 服务器已删除', 'success');
    } catch (error) {
      const message = messageFromError(error, '删除 MCP 服务器失败');
      notify(`删除 MCP 服务器失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleReconnectMcpServer = async (id: string): Promise<void> => {
    try {
      const view = await window.deskBuddy.mcp.reconnect(id);
      if (!view) throw new Error('MCP 服务器不存在或已被删除');
      await refreshMcpServers();
      notify('已发起 MCP 重连', 'info');
    } catch (error) {
      const message = messageFromError(error, '重连 MCP 服务器失败');
      notify(`重连 MCP 服务器失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleRomanceChange = async (enabled: boolean): Promise<void> => {
    const base = bondRef.current;
    const nextBond: BondState = { ...base, romanceEnabled: Boolean(enabled) };
    try {
      const saved = await window.deskBuddy.memory.saveBond(nextBond);
      const applied = saved && typeof saved === 'object' ? saved : nextBond;
      bondRef.current = applied;
      setBond(applied);
      notify(enabled ? '已开启恋爱向附加表达' : '已关闭恋爱向附加表达', 'success');
    } catch (error) {
      const message = messageFromError(error, '保存关系设置失败');
      notify(`保存关系设置失败：${message}`, 'error');
      throw asError(error, message);
    }
  };

  const handleReloadPerformance = async (): Promise<void> => {
    if (reloading) return;
    setReloading(true);
    try {
      const result = await window.deskBuddy.agent.reloadPerformanceConfig();
      if (result && typeof result === 'object') {
        setReloadResult(result);
        if (result.ok) {
          notify(
            `演出配置已重载：${result.candidates} 个候选 / ${result.templates} 个模板`,
            'success',
          );
        } else {
          const detail =
            (Array.isArray(result.errors) && result.errors[0]) || '请检查演出配置内容';
          notify(`演出配置重载失败：${detail}`, 'error');
        }
      } else {
        setReloadResult({
          ok: false,
          candidates: 0,
          templates: 0,
          errors: ['主进程未返回有效结果'],
          warnings: [],
          loadedFrom: '',
        });
        notify('演出配置重载失败：主进程未返回有效结果', 'error');
      }
      await refreshPerfConfig();
    } catch (error) {
      const message = messageFromError(error, '重载演出配置失败');
      setReloadResult({
        ok: false,
        candidates: 0,
        templates: 0,
        errors: [message],
        warnings: [],
        loadedFrom: '',
      });
      notify(`演出配置重载失败：${message}`, 'error');
    } finally {
      setReloading(false);
    }
  };

  const perfCandidates = extractPoolCandidates(perfConfig?.pool).length;
  const perfTemplates =
    perfConfig && Array.isArray(perfConfig.templates) ? perfConfig.templates.length : 0;
  const perfErrors =
    perfConfig && Array.isArray(perfConfig.errors) ? perfConfig.errors : [];
  const perfWarnings =
    perfConfig && Array.isArray(perfConfig.warnings) ? perfConfig.warnings : [];
  let tuningJson = '{}';
  if (perfConfig?.tuning) {
    try {
      tuningJson = JSON.stringify(perfConfig.tuning, null, 2);
    } catch {
      tuningJson = '无法展示调优参数';
    }
  }

  const reloadErrors = reloadResult && Array.isArray(reloadResult.errors) ? reloadResult.errors : [];
  const reloadWarnings =
    reloadResult && Array.isArray(reloadResult.warnings) ? reloadResult.warnings : [];

  return (
    <div className="settings-root">
      <header className="settings-topbar">
        <div className="settings-topbar__left">
          <h1 className="settings-topbar__title">设置</h1>
          <p className="settings-topbar__hint">管理模型、语音、人格、插件、定时任务、MCP 接入与记忆</p>
        </div>
        <div className="settings-topbar__actions">
          <button
            type="button"
            className="db-btn db-btn--small"
            onClick={() => {
              void handleReloadPerformance();
            }}
            disabled={reloading || loading}
            aria-label="重载演出配置"
            title="重载演出配置"
          >
            {reloading ? '重载中…' : '重载演出配置'}
          </button>
        </div>
      </header>

      {reloadResult ? (
        <section
          className={`settings-reload-result ${
            reloadResult.ok
              ? 'settings-reload-result--ok'
              : 'settings-reload-result--error'
          }`}
          role="status"
          aria-live="polite"
        >
          <div className="settings-reload-result__head">
            <strong>演出配置重载{reloadResult.ok ? '成功' : '失败'}</strong>
            <button
              type="button"
              className="db-btn db-btn--small db-btn--ghost"
              onClick={() => setReloadResult(null)}
              aria-label="关闭重载结果"
            >
              关闭
            </button>
          </div>
          <dl className="settings-reload-result__meta">
            <div>
              <dt>状态</dt>
              <dd>{reloadResult.ok ? 'ok' : 'failed'}</dd>
            </div>
            <div>
              <dt>候选数</dt>
              <dd>{reloadResult.candidates}</dd>
            </div>
            <div>
              <dt>模板数</dt>
              <dd>{reloadResult.templates}</dd>
            </div>
            <div>
              <dt>加载来源</dt>
              <dd>{reloadResult.loadedFrom || '内置默认'}</dd>
            </div>
          </dl>
          {reloadErrors.length > 0 ? (
            <div className="settings-reload-result__group settings-reload-result__group--error">
              <span>错误（errors）</span>
              <ul>
                {reloadErrors.map((item, index) => (
                  <li key={`reload-error-${index}`}>{String(item)}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {reloadWarnings.length > 0 ? (
            <div className="settings-reload-result__group settings-reload-result__group--warn">
              <span>警告（warnings）</span>
              <ul>
                {reloadWarnings.map((item, index) => (
                  <li key={`reload-warning-${index}`}>{String(item)}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {loading && !snapshot ? (
        <div className="settings-state" role="status" aria-live="polite">
          <span className="settings-state__spinner" aria-hidden="true" />
          <span>正在加载设置…</span>
        </div>
      ) : null}

      {loadError && !snapshot ? (
        <div className="settings-state settings-state--error" role="alert">
          <p>加载设置失败：{loadError}</p>
          <button
            type="button"
            className="db-btn db-btn--small"
            onClick={() => {
              void loadAll();
            }}
          >
            重试
          </button>
        </div>
      ) : null}

      {snapshot ? (
        <div className="settings-panel-wrap">
          <SettingsPanel
            snapshot={snapshot}
            plugins={plugins}
            pluginSettings={pluginSettings}
            memory={memory}
            schedules={schedules}
            mcpServers={mcpServers}
            bond={bond}
            speechAvailability={speechAvailability}
            onSaveSettings={handleSaveSettings}
            onPickDirectory={handlePickDirectory}
            onQuickAuthorizeDirs={handleGetQuickAuthorizeDirs}
            onTogglePlugin={handleTogglePlugin}
            onSavePluginSettings={handleSavePluginSettings}
            onSaveMemory={handleSaveMemory}
            onForgetMemory={handleForgetMemory}
            onClearMemory={handleClearMemory}
            onCreateSchedule={handleCreateSchedule}
            onUpdateSchedule={handleUpdateSchedule}
            onRemoveSchedule={handleRemoveSchedule}
            onRunSchedule={handleRunSchedule}
            onCreateMcpServer={handleCreateMcpServer}
            onUpdateMcpServer={handleUpdateMcpServer}
            onRemoveMcpServer={handleRemoveMcpServer}
            onReconnectMcpServer={handleReconnectMcpServer}
            onRomanceChange={handleRomanceChange}
            disabled={loading}
            saving={saving}
          />
        </div>
      ) : null}

      {perfConfig ? (
        <details className="settings-perf">
          <summary className="settings-perf__summary">
            <span className="settings-perf__title">当前生效演出配置</span>
            <span className="settings-perf__meta">
              候选 {perfCandidates} · 模板 {perfTemplates} · 来源{' '}
              {perfConfig.loadedFrom || '内置默认'}
            </span>
          </summary>
          <div className="settings-perf__body">
            {perfErrors.length > 0 ? (
              <div className="settings-perf__group settings-perf__group--error">
                <strong>错误（errors）</strong>
                <ul>
                  {perfErrors.map((item, index) => (
                    <li key={`perf-error-${index}`}>{String(item)}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {perfWarnings.length > 0 ? (
              <div className="settings-perf__group settings-perf__group--warn">
                <strong>警告（warnings）</strong>
                <ul>
                  {perfWarnings.map((item, index) => (
                    <li key={`perf-warning-${index}`}>{String(item)}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="settings-perf__tuning">
              <strong>调优参数（tuning）</strong>
              <pre>{tuningJson}</pre>
            </div>
          </div>
        </details>
      ) : (
        <p className="settings-perf-empty">尚未读取到演出配置。</p>
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

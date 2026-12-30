import { useId, useState } from 'react';
import type { PluginSettingDef, PluginSummary } from '@deskbuddy/types';
import { CheckIcon } from '../icons';
import { cx, pluginPermissionLabel } from './shared';

export interface PluginsSectionProps {
  plugins: PluginSummary[];
  pluginSettings: Record<string, Record<string, unknown>>;
  onToggle: (pluginId: string, enabled: boolean) => void | Promise<void>;
  onSaveSettings: (pluginId: string, values: Record<string, unknown>) => void | Promise<void>;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

function defaultValueForDef(def: PluginSettingDef): unknown {
  if (def.default !== undefined) return def.default;
  switch (def.type) {
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'select':
      return def.options && def.options.length > 0 ? def.options[0]?.value : '';
    case 'string':
    default:
      return '';
  }
}

function buildPluginDraft(
  defs: PluginSettingDef[] | undefined,
  saved: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const draft: Record<string, unknown> = { ...(saved ?? {}) };
  const list = Array.isArray(defs) ? defs : [];
  for (const def of list) {
    if (!def || typeof def.key !== 'string' || def.key.length === 0) continue;
    if (draft[def.key] === undefined) {
      draft[def.key] = defaultValueForDef(def);
    }
  }
  return draft;
}

function safeFieldId(prefix: string, key: string): string {
  return `${prefix}-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

interface PluginCardProps {
  plugin: PluginSummary;
  saved: Record<string, unknown>;
  onToggle: (pluginId: string, enabled: boolean) => void | Promise<void>;
  onSaveSettings: (pluginId: string, values: Record<string, unknown>) => void | Promise<void>;
}

function PluginCard({ plugin, saved, onToggle, onSaveSettings }: PluginCardProps) {
  const uid = useId();
  const defs = Array.isArray(plugin.settings) ? plugin.settings : [];
  const permissions = Array.isArray(plugin.permissions) ? plugin.permissions : [];
  const tools = Array.isArray(plugin.tools) ? plugin.tools : [];
  const enabled = plugin.enabled === true;

  const [draft, setDraft] = useState<Record<string, unknown>>(() =>
    buildPluginDraft(defs, saved),
  );
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleToggle = async (nextEnabled: boolean) => {
    if (toggling) return;
    setToggling(true);
    setToggleError(null);
    try {
      await onToggle(plugin.id, nextEnabled);
    } catch (error) {
      const detail = error instanceof Error && error.message ? `：${error.message}` : '';
      setToggleError(`切换插件状态失败${detail}`);
    } finally {
      setToggling(false);
    }
  };

  const setField = (key: string, value: unknown) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    if (saveState !== 'idle') setSaveState('idle');
    if (saveError) setSaveError(null);
  };

  const handleSave = async () => {
    if (saveState === 'saving') return;
    setSaveState('saving');
    setSaveError(null);
    try {
      await onSaveSettings(plugin.id, { ...draft });
      setSaveState('saved');
    } catch (error) {
      const detail = error instanceof Error && error.message ? `：${error.message}` : '';
      setSaveState('error');
      setSaveError(`保存插件设置失败${detail}`);
    }
  };

  return (
    <article
      className={cx('db-card', 'db-plugin-card', !enabled && 'db-plugin-card--disabled')}
      data-plugin-id={plugin.id}
      data-enabled={enabled ? 'true' : 'false'}
    >
      <header className="db-plugin-card__header">
        <div className="db-plugin-card__title-wrap">
          <div className="db-plugin-card__title-row">
            <h4 className="db-plugin-card__name">{plugin.name || plugin.id}</h4>
            <span className="db-badge db-badge--muted">v{plugin.version || '0.0.0'}</span>
            <code className="db-plugin-card__id">{plugin.id}</code>
          </div>
          {plugin.description ? (
            <p className="db-plugin-card__desc">{plugin.description}</p>
          ) : null}
        </div>
        <label className="db-switch db-plugin-card__toggle">
          <input
            type="checkbox"
            name={`enabled-${plugin.id}`}
            checked={enabled}
            disabled={toggling}
            onChange={(event) => {
              void handleToggle(event.target.checked);
            }}
            aria-label={`启用插件 ${plugin.name || plugin.id}`}
          />
          <span className="db-switch__track" aria-hidden="true">
            <span className="db-switch__thumb" />
          </span>
          <span className="db-switch__label">{enabled ? '已启用' : '已禁用'}</span>
        </label>
      </header>

      {toggleError ? (
        <p className="db-plugin-card__error" role="alert">
          {toggleError}
        </p>
      ) : null}

      <div className="db-plugin-card__section">
        <h5 className="db-plugin-card__section-title">权限</h5>
        {permissions.length === 0 ? (
          <span className="db-plugin-card__muted">未声明额外权限</span>
        ) : (
          <div className="db-plugin-card__permissions">
            {permissions.map((permission) => (
              <span
                className="db-badge db-badge--perm"
                key={permission}
                data-permission={permission}
                title={permission}
              >
                {pluginPermissionLabel(permission)}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="db-plugin-card__section">
        <h5 className="db-plugin-card__section-title">工具</h5>
        {tools.length === 0 ? (
          <span className="db-plugin-card__muted">该插件未声明工具</span>
        ) : (
          <ul className="db-plugin-card__tools">
            {tools.map((tool) => (
              <li className="db-plugin-card__tool" key={tool.name}>
                <div className="db-plugin-card__tool-head">
                  <code className="db-plugin-card__tool-name">{tool.name}</code>
                  {tool.requiresConfirmation ? (
                    <span className="db-badge db-badge--warning">需要确认</span>
                  ) : null}
                </div>
                {tool.description ? (
                  <p className="db-plugin-card__tool-desc">{tool.description}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="db-plugin-card__section">
        <h5 className="db-plugin-card__section-title">插件设置</h5>
        {defs.length === 0 ? (
          <span className="db-plugin-card__muted">该插件无可配置项</span>
        ) : (
          <div className="db-plugin-card__settings">
            {defs.map((def) => {
              if (!def || typeof def.key !== 'string' || def.key.length === 0) return null;
              const fieldId = safeFieldId(uid, def.key);
              const rawValue = draft[def.key];

              if (def.type === 'boolean') {
                return (
                  <label className="db-checkbox db-plugin-card__setting-check" key={def.key}>
                    <input
                      type="checkbox"
                      name={def.key}
                      checked={rawValue === true}
                      onChange={(event) => setField(def.key, event.target.checked)}
                    />
                    <span className="db-checkbox__box" aria-hidden="true">
                      <CheckIcon size={12} />
                    </span>
                    <span>{def.label || def.key}</span>
                  </label>
                );
              }

              if (def.type === 'select') {
                const options = Array.isArray(def.options) ? def.options : [];
                const currentStr =
                  rawValue === undefined || rawValue === null ? '' : String(rawValue);
                const matched = options.find((option) => String(option.value) === currentStr);
                return (
                  <div className="db-field" key={def.key}>
                    <label className="db-field__label" htmlFor={fieldId}>
                      {def.label || def.key}
                    </label>
                    <select
                      id={fieldId}
                      name={def.key}
                      className="db-select"
                      value={matched ? currentStr : ''}
                      onChange={(event) => {
                        const raw = event.target.value;
                        const found = options.find((option) => String(option.value) === raw);
                        setField(def.key, found ? found.value : raw);
                      }}
                    >
                      {!matched ? <option value="">请选择</option> : null}
                      {options.map((option, index) => (
                        <option key={`${String(option.value)}-${index}`} value={String(option.value)}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              }

              if (def.type === 'number') {
                const numeric =
                  typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : 0;
                return (
                  <div className="db-field" key={def.key}>
                    <label className="db-field__label" htmlFor={fieldId}>
                      {def.label || def.key}
                    </label>
                    <input
                      id={fieldId}
                      name={def.key}
                      className="db-input"
                      type="number"
                      step="any"
                      value={numeric}
                      onChange={(event) => {
                        const parsed = Number(event.target.value);
                        setField(def.key, Number.isFinite(parsed) ? parsed : 0);
                      }}
                    />
                  </div>
                );
              }

              const textValue =
                rawValue === undefined || rawValue === null ? '' : String(rawValue);
              return (
                <div className="db-field" key={def.key}>
                  <label className="db-field__label" htmlFor={fieldId}>
                    {def.label || def.key}
                  </label>
                  <input
                    id={fieldId}
                    name={def.key}
                    className="db-input"
                    type="text"
                    value={textValue}
                    placeholder={def.placeholder ?? ''}
                    onChange={(event) => setField(def.key, event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              );
            })}
          </div>
        )}

        {defs.length > 0 ? (
          <div className="db-plugin-card__actions">
            <button
              type="button"
              className="db-btn db-btn--small db-btn--primary"
              onClick={() => {
                void handleSave();
              }}
              disabled={saveState === 'saving'}
            >
              {saveState === 'saving' ? '保存中…' : '保存插件设置'}
            </button>
            {saveState === 'saved' ? (
              <span className="db-card__saved" role="status">
                已保存
              </span>
            ) : null}
            {saveError ? (
              <span className="db-plugin-card__error" role="alert">
                {saveError}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

/** 插件管理分区：启用状态、权限徽标、工具列表与插件设置表单 */
export function PluginsSection({
  plugins,
  pluginSettings,
  onToggle,
  onSaveSettings,
}: PluginsSectionProps) {
  const safePlugins = Array.isArray(plugins)
    ? plugins.filter(
        (plugin): plugin is PluginSummary =>
          Boolean(plugin && typeof plugin === 'object' && typeof plugin.id === 'string'),
      )
    : [];
  const settingsMap =
    pluginSettings && typeof pluginSettings === 'object' ? pluginSettings : {};

  return (
    <section className="db-section db-plugins" data-section="plugins" aria-label="插件管理">
      <div className="db-section__head">
        <h3 className="db-section__title">插件管理</h3>
        <p className="db-section__desc">
          查看插件权限与工具，启用或禁用插件，并配置插件提供的设置项。禁用后的插件能力不会进入模型上下文。
        </p>
      </div>

      {safePlugins.length === 0 ? (
        <div className="db-empty">暂无已安装插件</div>
      ) : (
        <div className="db-plugins__list">
          {safePlugins.map((plugin) => {
            const savedRaw = settingsMap[plugin.id];
            const saved =
              savedRaw && typeof savedRaw === 'object' ? savedRaw : {};
            return (
              <PluginCard
                key={plugin.id}
                plugin={plugin}
                saved={saved}
                onToggle={onToggle}
                onSaveSettings={onSaveSettings}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

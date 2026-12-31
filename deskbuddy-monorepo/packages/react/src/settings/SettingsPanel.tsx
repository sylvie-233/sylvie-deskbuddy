import { useId, useState } from 'react';
import type {
  AppSettingsWithoutSecrets,
  BondState,
  McpServerInput,
  McpServerPatch,
  McpServerView,
  MemoryEntry,
  MemorySaveInput,
  PersonalitySettings,
  PetDisplaySettings,
  PluginSummary,
  PrivacySettings,
  SaveSettingsRequest,
  ScheduleInput,
  ScheduleItem,
  SchedulePatch,
  SettingsSnapshot,
  SpeechSettings,
} from '@deskbuddy/types';
import { SettingsIcon } from '../icons';
import {
  AuthorizedDirsSection,
  CharacterSection,
  GeneralSection,
  ModelSettingsSection,
  PersonalitySection,
  PrivacySection,
  SpeechSettingsSection,
} from './basicSections';
import { McpSection } from './McpSection';
import { MemorySection } from './MemorySection';
import { PluginsSection } from './PluginsSection';
import { ScheduleSection } from './ScheduleSection';
import type { ModelConfigWithoutKey, SettingsTab, SpeechAvailability } from './shared';
import {
  buildSaveSettingsRequest,
  buildSettingsDraft,
  cx,
  mergeAuthorizedDirs,
  mergePetDisplay,
  mergePrivacySettings,
  normalizePetDisplay,
} from './shared';

export interface SettingsPanelProps {
  snapshot: SettingsSnapshot;
  plugins: PluginSummary[];
  pluginSettings?: Record<string, Record<string, unknown>>;
  memory?: MemoryEntry[];
  bond?: BondState | null;
  speechAvailability?: SpeechAvailability;
  onSaveSettings: (request: SaveSettingsRequest) => Promise<void> | void;
  onPickDirectory: () => Promise<string | null> | string | null;
  /** 获取「一键放开授权」候选目录（Windows 为可用盘符根目录，其他平台为用户主目录） */
  onQuickAuthorizeDirs?: () => Promise<string[]> | string[];
  onTogglePlugin: (pluginId: string, enabled: boolean) => void | Promise<void>;
  onSavePluginSettings: (pluginId: string, values: Record<string, unknown>) => void | Promise<void>;
  onSaveMemory: (input: MemorySaveInput) => void | Promise<void>;
  onForgetMemory: (id: string) => void | Promise<void>;
  onClearMemory: () => void | Promise<void>;
  onRomanceChange?: (enabled: boolean) => void | Promise<void>;
  /** 定时任务列表（设置页「定时任务」分区） */
  schedules?: ScheduleItem[];
  onCreateSchedule?: (input: ScheduleInput) => void | Promise<void>;
  onUpdateSchedule?: (id: string, patch: SchedulePatch) => void | Promise<void>;
  onRemoveSchedule?: (id: string) => void | Promise<void>;
  onRunSchedule?: (id: string) => void | Promise<void>;
  /** MCP 服务器列表与操作（设置页「MCP 接入」分区） */
  mcpServers?: McpServerView[];
  onCreateMcpServer?: (input: McpServerInput) => void | Promise<void>;
  onUpdateMcpServer?: (id: string, patch: McpServerPatch) => void | Promise<void>;
  onRemoveMcpServer?: (id: string) => void | Promise<void>;
  onReconnectMcpServer?: (id: string) => void | Promise<void>;
  disabled?: boolean;
  saving?: boolean;
  defaultTab?: SettingsTab;
  className?: string;
}

const noop = () => undefined;

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: '通用' },
  { id: 'model', label: '模型' },
  { id: 'speech', label: '语音' },
  { id: 'personality', label: '人格' },
  { id: 'character', label: '角色' },
  { id: 'privacy', label: '隐私' },
  { id: 'dirs', label: '授权目录' },
  { id: 'plugins', label: '插件' },
  { id: 'schedule', label: '定时任务' },
  { id: 'mcp', label: 'MCP 接入' },
  { id: 'memory', label: '记忆' },
];

type SaveStatus =
  | { kind: 'idle'; message: '' }
  | { kind: 'success'; message: string }
  | { kind: 'error'; message: string };

/**
 * 设置面板：组合模型、语音、人格、隐私、授权目录、插件与记忆分区，
 * 维护设置草稿并在保存时一次性提交；不直接访问 window.deskBuddy。
 */
export function SettingsPanel({
  snapshot,
  plugins,
  pluginSettings,
  memory,
  bond,
  speechAvailability,
  onSaveSettings,
  onPickDirectory,
  onQuickAuthorizeDirs,
  onTogglePlugin,
  onSavePluginSettings,
  onSaveMemory,
  onForgetMemory,
  onClearMemory,
  onRomanceChange,
  schedules,
  onCreateSchedule,
  onUpdateSchedule,
  onRemoveSchedule,
  onRunSchedule,
  mcpServers,
  onCreateMcpServer,
  onUpdateMcpServer,
  onRemoveMcpServer,
  onReconnectMcpServer,
  disabled = false,
  saving = false,
  defaultTab = 'model',
  className,
}: SettingsPanelProps) {
  const uid = useId();
  const [activeTab, setActiveTab] = useState<SettingsTab>(defaultTab);
  const [draft, setDraft] = useState<AppSettingsWithoutSecrets>(() => buildSettingsDraft(snapshot));
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [savingInternal, setSavingInternal] = useState(false);
  const [status, setStatus] = useState<SaveStatus>({ kind: 'idle', message: '' });

  const busy = disabled || saving || savingInternal;

  const clearStatus = () => {
    setStatus((prev) => (prev.kind === 'idle' ? prev : { kind: 'idle', message: '' }));
  };

  const updateModel = (patch: Partial<ModelConfigWithoutKey>) => {
    clearStatus();
    setDraft((prev) => ({ ...prev, model: { ...prev.model, ...patch } }));
  };

  const updateSpeech = (patch: Partial<SpeechSettings>) => {
    clearStatus();
    setDraft((prev) => ({ ...prev, speech: { ...prev.speech, ...patch } }));
  };

  const updatePersonality = (patch: Partial<PersonalitySettings>) => {
    clearStatus();
    setDraft((prev) => ({ ...prev, personality: { ...prev.personality, ...patch } }));
  };

  const updatePrivacy = (patch: Partial<PrivacySettings>) => {
    clearStatus();
    setDraft((prev) => ({ ...prev, privacy: mergePrivacySettings(prev.privacy, patch) }));
  };

  const updatePet = (patch: Partial<PetDisplaySettings>) => {
    clearStatus();
    setDraft((prev) => ({ ...prev, pet: mergePetDisplay(prev.pet, patch) }));
  };

  const updateDirs = (dirs: string[]) => {
    clearStatus();
    setDraft((prev) => ({ ...prev, authorizedDirs: dirs }));
  };

  const handleApiKeyChange = (value: string) => {
    clearStatus();
    setApiKeyInput(value);
  };

  const handleClearApiKeyChange = (value: boolean) => {
    clearStatus();
    setClearApiKey(value);
  };

  const handleQuickAuthorizeDirs = async (): Promise<void> => {
    if (busy || !onQuickAuthorizeDirs) return;
    setSavingInternal(true);
    setStatus({ kind: 'idle', message: '' });
    try {
      const rawCandidates = await onQuickAuthorizeDirs();
      const candidates = Array.isArray(rawCandidates)
        ? rawCandidates.filter(
            (dir): dir is string => typeof dir === 'string' && dir.trim().length > 0,
          )
        : [];
      if (candidates.length === 0) {
        setStatus({ kind: 'error', message: '未检测到可授权的目录，请手动添加或选择目录' });
        return;
      }
      const { dirs: merged, added } = mergeAuthorizedDirs(draft.authorizedDirs, candidates);
      const nextDraft: AppSettingsWithoutSecrets = { ...draft, authorizedDirs: merged };
      if (added.length === 0) {
        setDraft(nextDraft);
        setStatus({
          kind: 'success',
          message: `所有可用目录均已在授权列表中（共 ${merged.length} 个）`,
        });
        return;
      }
      setDraft(nextDraft);
      await onSaveSettings(buildSaveSettingsRequest(nextDraft, apiKeyInput, clearApiKey));
      setApiKeyInput('');
      setClearApiKey(false);
      setStatus({
        kind: 'success',
        message: `已放开授权并保存（新增 ${added.length} 个目录，共 ${merged.length} 个）`,
      });
    } catch (error) {
      const detail = error instanceof Error && error.message ? `：${error.message}` : '';
      setStatus({ kind: 'error', message: `一键放开授权失败${detail}，请稍后重试` });
    } finally {
      setSavingInternal(false);
    }
  };

  const handleSave = async () => {
    if (busy) return;
    setSavingInternal(true);
    setStatus({ kind: 'idle', message: '' });
    try {
      const request: SaveSettingsRequest = buildSaveSettingsRequest(
        draft,
        apiKeyInput,
        clearApiKey,
      );
      await onSaveSettings(request);
      setApiKeyInput('');
      setClearApiKey(false);
      setStatus({ kind: 'success', message: '设置已保存' });
    } catch (error) {
      const detail = error instanceof Error && error.message ? `：${error.message}` : '';
      setStatus({ kind: 'error', message: `保存失败${detail}，请稍后重试` });
    } finally {
      setSavingInternal(false);
    }
  };

  const isSaving = saving || savingInternal;
  const apiKeyConfigured = snapshot?.apiKeyConfigured === true;
  const apiKeyMasked = snapshot?.apiKeyMasked;
  const petDisplay = normalizePetDisplay(draft.pet);

  return (
    <section
      className={cx('db-settings', disabled && 'db-settings--disabled', className)}
      aria-label="设置"
    >
      <header className="db-settings__header">
        <div className="db-settings__heading">
          <SettingsIcon size={20} className="db-settings__heading-icon" />
          <h2 className="db-settings__title">设置</h2>
        </div>
        <div className="db-settings__tabs" role="tablist" aria-label="设置分区">
          {TABS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`${uid}-tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`${uid}-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                className={cx('db-settings__tab', selected && 'db-settings__tab--active')}
                onClick={() => setActiveTab(tab.id)}
                data-tab={tab.id}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </header>

      <div
        className="db-settings__content"
        role="tabpanel"
        id={`${uid}-panel-${activeTab}`}
        aria-labelledby={`${uid}-tab-${activeTab}`}
        data-active-tab={activeTab}
      >
        <fieldset className="db-settings__fieldset" disabled={busy}>
          {activeTab === 'general' ? (
            <GeneralSection value={petDisplay} onChange={updatePet} />
          ) : null}

          {activeTab === 'model' ? (
            <ModelSettingsSection
              value={draft.model}
              apiKeyInput={apiKeyInput}
              apiKeyConfigured={apiKeyConfigured}
              apiKeyMasked={apiKeyMasked}
              clearApiKey={clearApiKey}
              onChange={updateModel}
              onApiKeyChange={handleApiKeyChange}
              onClearApiKeyChange={handleClearApiKeyChange}
            />
          ) : null}

          {activeTab === 'speech' ? (
            <SpeechSettingsSection
              value={draft.speech}
              onChange={updateSpeech}
              availability={speechAvailability}
              apiKeyConfigured={apiKeyConfigured}
            />
          ) : null}

          {activeTab === 'personality' ? (
            <PersonalitySection value={draft.personality} onChange={updatePersonality} />
          ) : null}

          {activeTab === 'character' ? (
            <CharacterSection value={petDisplay} onChange={updatePet} />
          ) : null}

          {activeTab === 'privacy' ? (
            <PrivacySection value={draft.privacy} onChange={updatePrivacy} />
          ) : null}

          {activeTab === 'dirs' ? (
            <AuthorizedDirsSection
              dirs={draft.authorizedDirs}
              onPickDirectory={onPickDirectory}
              onQuickAuthorize={onQuickAuthorizeDirs ? handleQuickAuthorizeDirs : undefined}
              onChange={updateDirs}
            />
          ) : null}

          {activeTab === 'plugins' ? (
            <PluginsSection
              plugins={Array.isArray(plugins) ? plugins : []}
              pluginSettings={pluginSettings ?? {}}
              onToggle={onTogglePlugin}
              onSaveSettings={onSavePluginSettings}
            />
          ) : null}

          {activeTab === 'schedule' ? (
            <ScheduleSection
              items={Array.isArray(schedules) ? schedules : []}
              disabled={disabled}
              onCreate={onCreateSchedule ?? noop}
              onUpdate={onUpdateSchedule ?? noop}
              onRemove={onRemoveSchedule ?? noop}
              onRunNow={onRunSchedule ?? noop}
            />
          ) : null}

          {activeTab === 'mcp' ? (
            <McpSection
              servers={Array.isArray(mcpServers) ? mcpServers : []}
              disabled={disabled}
              onCreate={onCreateMcpServer ?? noop}
              onUpdate={onUpdateMcpServer ?? noop}
              onRemove={onRemoveMcpServer ?? noop}
              onReconnect={onReconnectMcpServer ?? noop}
            />
          ) : null}

          {activeTab === 'memory' ? (
            <MemorySection
              entries={Array.isArray(memory) ? memory : []}
              bond={bond ?? null}
              onSave={onSaveMemory}
              onForget={onForgetMemory}
              onClear={onClearMemory}
              onRomanceChange={onRomanceChange}
              onOpenPersonality={() => setActiveTab('personality')}
            />
          ) : null}
        </fieldset>
      </div>

      <footer className="db-settings__footer">
        <div className="db-settings__status" role="status" aria-live="polite">
          {status.kind === 'success' ? (
            <span className="db-settings__status-text db-settings__status-text--success">
              {status.message}
            </span>
          ) : null}
          {status.kind === 'error' ? (
            <span className="db-settings__status-text db-settings__status-text--error" role="alert">
              {status.message}
            </span>
          ) : null}
          {status.kind === 'idle' && disabled ? (
            <span className="db-settings__status-text">当前设置不可编辑</span>
          ) : null}
          {status.kind === 'idle' && !disabled && isSaving ? (
            <span className="db-settings__status-text">正在保存…</span>
          ) : null}
        </div>
        <button
          type="button"
          className="db-btn db-btn--primary db-settings__save"
          onClick={() => {
            void handleSave();
          }}
          disabled={busy}
          data-action="save-settings"
        >
          {isSaving ? '保存中…' : '保存设置'}
        </button>
      </footer>
    </section>
  );
}

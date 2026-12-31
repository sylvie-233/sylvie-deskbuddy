import { useId, useState } from 'react';
import { DEFAULT_PET_DISPLAY } from '@deskbuddy/core';
import type {
  PersonalitySettings,
  PetDisplaySettings,
  PrivacySettings,
  SpeechSettings,
} from '@deskbuddy/types';
import { CheckIcon, PlusIcon, TrashIcon } from '../icons';
import type { ModelConfigWithoutKey, SpeechAvailability } from './shared';
import {
  IDLE_LOW_FREQUENCY_MAX_MS,
  IDLE_LOW_FREQUENCY_MIN_MS,
  clampNumber,
  cx,
  normalizePetDisplay,
} from './shared';

function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1);
}

/* -------------------------------------------------------------------------- */
/*                           ModelSettingsSection                             */
/* -------------------------------------------------------------------------- */

export interface ModelSettingsSectionProps {
  value: ModelConfigWithoutKey;
  apiKeyInput: string;
  apiKeyConfigured: boolean;
  apiKeyMasked?: string;
  clearApiKey: boolean;
  onChange(patch: Partial<ModelConfigWithoutKey>): void;
  onApiKeyChange(value: string): void;
  onClearApiKeyChange(value: boolean): void;
}

/** 模型设置分区：Base URL、模型、温度、最大输出与 API Key 管理 */
export function ModelSettingsSection({
  value,
  apiKeyInput,
  apiKeyConfigured,
  apiKeyMasked,
  clearApiKey,
  onChange,
  onApiKeyChange,
  onClearApiKeyChange,
}: ModelSettingsSectionProps) {
  const uid = useId();
  const baseUrl = typeof value?.baseUrl === 'string' ? value.baseUrl : '';
  const model = typeof value?.model === 'string' ? value.model : '';
  const temperature =
    typeof value?.temperature === 'number' && Number.isFinite(value.temperature)
      ? value.temperature
      : 0.7;
  const maxOutputTokens =
    typeof value?.maxOutputTokens === 'number' && Number.isFinite(value.maxOutputTokens)
      ? Math.round(value.maxOutputTokens)
      : 2048;

  const masked = typeof apiKeyMasked === 'string' ? apiKeyMasked.trim() : '';
  const keyPlaceholder = apiKeyConfigured
    ? masked.length > 0
      ? `已配置 ${masked}`
      : '已配置，留空保持不变'
    : '请输入 API Key';

  return (
    <section className="db-section" data-section="model" aria-label="模型设置">
      <div className="db-section__head">
        <h3 className="db-section__title">模型设置</h3>
        <p className="db-section__desc">配置兼容 OpenAI 接口的云端模型服务。</p>
      </div>

      <div className="db-section__grid">
        <div className="db-field db-field--full">
          <label className="db-field__label" htmlFor={`${uid}-baseUrl`}>
            服务地址（Base URL）
          </label>
          <input
            id={`${uid}-baseUrl`}
            name="baseUrl"
            className="db-input"
            type="url"
            value={baseUrl}
            onChange={(event) => onChange({ baseUrl: event.target.value })}
            placeholder="https://api.deepseek.com/v1"
            autoComplete="off"
            spellCheck={false}
          />
          <span className="db-field__hint">
            以 http:// 或 https:// 开头，通常以 /v1 结尾。
          </span>
        </div>

        <div className="db-field">
          <label className="db-field__label" htmlFor={`${uid}-model`}>
            模型名称（Model）
          </label>
          <input
            id={`${uid}-model`}
            name="model"
            className="db-input"
            type="text"
            value={model}
            onChange={(event) => onChange({ model: event.target.value })}
            placeholder="deepseek-chat"
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <div className="db-field">
          <label className="db-field__label" htmlFor={`${uid}-temperature`}>
            温度（Temperature）
          </label>
          <input
            id={`${uid}-temperature`}
            name="temperature"
            className="db-input"
            type="number"
            min={0}
            max={2}
            step={0.1}
            value={temperature}
            onChange={(event) =>
              onChange({ temperature: clampNumber(event.target.value, 0, 2, 0.7) })
            }
          />
          <span className="db-field__hint">范围 0~2，数值越高回复越随机，默认 0.7。</span>
        </div>

        <div className="db-field">
          <label className="db-field__label" htmlFor={`${uid}-maxOutputTokens`}>
            最大输出 Token 数（Max Output Tokens）
          </label>
          <input
            id={`${uid}-maxOutputTokens`}
            name="maxOutputTokens"
            className="db-input"
            type="number"
            min={1}
            max={32768}
            step={1}
            value={maxOutputTokens}
            onChange={(event) =>
              onChange({
                maxOutputTokens: Math.round(clampNumber(event.target.value, 1, 32768, 2048)),
              })
            }
          />
          <span className="db-field__hint">单次回复的最大生成长度，默认 2048。</span>
        </div>
      </div>

      <div className="db-section__divider" />

      <div className="db-section__head">
        <h4 className="db-section__subtitle">API Key</h4>
        <p className="db-section__desc">API Key 仅保存在本地加密存储中，不会随设置导出。</p>
      </div>

      <div className="db-model-key-status">
        <span
          className={cx(
            'db-badge',
            apiKeyConfigured ? 'db-badge--success' : 'db-badge--muted',
          )}
        >
          {apiKeyConfigured ? 'API Key 已配置' : 'API Key 未配置'}
        </span>
        {apiKeyConfigured && masked.length > 0 ? (
          <code className="db-model-key-mask">{masked}</code>
        ) : null}
      </div>

      <div className="db-field">
        <label className="db-field__label" htmlFor={`${uid}-apiKey`}>
          API Key
        </label>
        <input
          id={`${uid}-apiKey`}
          name="apiKey"
          className="db-input"
          type="password"
          value={apiKeyInput}
          onChange={(event) => onApiKeyChange(event.target.value)}
          placeholder={keyPlaceholder}
          autoComplete="new-password"
          spellCheck={false}
        />
        <span className="db-field__hint">留空表示保持已保存的 API Key 不变。</span>
      </div>

      <label className="db-checkbox db-model-clear-key">
        <input
          type="checkbox"
          name="clearApiKey"
          checked={clearApiKey}
          onChange={(event) => onClearApiKeyChange(event.target.checked)}
        />
        <span className="db-checkbox__box" aria-hidden="true">
          <CheckIcon size={12} />
        </span>
        <span>清除已保存的 API Key</span>
      </label>
      {clearApiKey ? (
        <div className="db-alert db-alert--warning" role="status">
          保存后将清除本地已保存的 API Key，需要重新填写才能继续对话。
        </div>
      ) : null}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                           SpeechSettingsSection                            */
/* -------------------------------------------------------------------------- */

export interface SpeechSettingsSectionProps {
  value: SpeechSettings;
  onChange(patch: Partial<SpeechSettings>): void;
  availability?: SpeechAvailability;
  /** 是否已配置 API Key（DeepSeek 云端语音需要） */
  apiKeyConfigured?: boolean;
}

type AsrProvider = NonNullable<SpeechSettings['asrProvider']>;
type TtsProvider = NonNullable<SpeechSettings['ttsProvider']>;
type TtsVoiceId = NonNullable<SpeechSettings['ttsVoiceId']>;

const ASR_PROVIDERS: { value: AsrProvider; label: string }[] = [
  { value: 'web-speech', label: '系统语音识别（web-speech）' },
  { value: 'deepseek', label: 'DeepSeek 云端语音识别' },
  { value: 'mock', label: '模拟（调试用）' },
];

const TTS_PROVIDERS: { value: TtsProvider; label: string }[] = [
  { value: 'web-speech', label: '系统语音合成（web-speech）' },
  { value: 'deepseek', label: 'DeepSeek 云端语音合成' },
];

const DEEPSEEK_TTS_VOICES: { value: TtsVoiceId; label: string }[] = [
  { value: 'stella', label: '女声（stella）' },
  { value: 'tide', label: '男声（tide）' },
];

/** 语音设置分区：ASR/TTS 开关、提供方、DeepSeek 云端参数与系统语音参数 */
export function SpeechSettingsSection({
  value,
  onChange,
  availability,
  apiKeyConfigured,
}: SpeechSettingsSectionProps) {
  const uid = useId();
  const asrEnabled = value?.asrEnabled !== false;
  const ttsEnabled = value?.ttsEnabled === true;
  const speakChatReplies = value?.speakChatReplies !== false;
  const idleChatterEnabled = value?.idleChatterEnabled !== false;
  const rate =
    typeof value?.rate === 'number' && Number.isFinite(value.rate)
      ? Math.min(2, Math.max(0.5, value.rate))
      : 1;
  const pitch =
    typeof value?.pitch === 'number' && Number.isFinite(value.pitch)
      ? Math.min(2, Math.max(0, value.pitch))
      : 1;
  const volume =
    typeof value?.volume === 'number' && Number.isFinite(value.volume)
      ? Math.min(1, Math.max(0, value.volume))
      : 0.9;
  const voice = typeof value?.voice === 'string' ? value.voice : '';
  const provider: AsrProvider =
    value?.asrProvider === 'deepseek' || value?.asrProvider === 'mock'
      ? value.asrProvider
      : 'web-speech';
  const ttsProvider: TtsProvider = value?.ttsProvider === 'deepseek' ? 'deepseek' : 'web-speech';
  const ttsVoiceId: TtsVoiceId = value?.ttsVoiceId === 'tide' ? 'tide' : 'stella';
  const ttsFilterMarkdown = value?.ttsFilterMarkdown !== false;
  const speechBaseUrl = typeof value?.speechBaseUrl === 'string' ? value.speechBaseUrl : '';
  const voiceShortcut = typeof value?.voiceShortcut === 'string' ? value.voiceShortcut : '';

  const asrUnavailable = availability !== undefined && availability.asr === false;
  const ttsUnavailable = availability !== undefined && availability.tts === false;
  const deepseekAsrBridgeUnavailable =
    availability?.deepseek !== undefined && availability.deepseek.asr === false;
  const deepseekTtsBridgeUnavailable =
    availability?.deepseek !== undefined && availability.deepseek.tts === false;
  const showDeepSeek = provider === 'deepseek' || ttsProvider === 'deepseek';
  const asrMissingKey = provider === 'deepseek' && apiKeyConfigured === false;
  const ttsMissingKey = ttsProvider === 'deepseek' && apiKeyConfigured === false;

  return (
    <section className="db-section" data-section="speech" aria-label="语音设置">
      <div className="db-section__head">
        <h3 className="db-section__title">语音设置</h3>
        <p className="db-section__desc">配置语音输入与角色语音播报。</p>
      </div>

      {provider === 'web-speech' && asrUnavailable ? (
        <div className="db-alert db-alert--warning" role="status">
          当前环境不支持系统语音识别，语音输入可能不可用。
        </div>
      ) : null}
      {provider === 'deepseek' && deepseekAsrBridgeUnavailable ? (
        <div className="db-alert db-alert--warning" role="status">
          当前环境不支持麦克风录音或主进程语音服务，DeepSeek 语音识别不可用。
        </div>
      ) : null}
      {asrMissingKey ? (
        <div className="db-alert db-alert--warning" role="status">
          尚未配置 API Key，DeepSeek 语音识别不可用，请先在“模型”页填写 API Key。
        </div>
      ) : null}
      {ttsProvider === 'web-speech' && ttsUnavailable ? (
        <div className="db-alert db-alert--warning" role="status">
          当前环境不支持系统语音合成，播报功能可能不可用。
        </div>
      ) : null}
      {ttsProvider === 'deepseek' && deepseekTtsBridgeUnavailable ? (
        <div className="db-alert db-alert--warning" role="status">
          当前环境不支持音频播放或主进程语音服务，DeepSeek 语音合成不可用。
        </div>
      ) : null}
      {ttsMissingKey ? (
        <div className="db-alert db-alert--warning" role="status">
          尚未配置 API Key，DeepSeek 语音合成不可用，请先在“模型”页填写 API Key。
        </div>
      ) : null}

      <div className="db-switch-list">
        <label className="db-switch db-switch--card">
          <input
            type="checkbox"
            name="ttsEnabled"
            checked={ttsEnabled}
            onChange={(event) => onChange({ ttsEnabled: event.target.checked })}
          />
          <span className="db-switch__track" aria-hidden="true">
            <span className="db-switch__thumb" />
          </span>
          <span className="db-switch__label">
            <span className="db-switch__title">语音合成（TTS）</span>
            <span className="db-switch__desc">
              开启后角色台词、待机互动与聊天回复会同步语音播报。
            </span>
          </span>
        </label>

        <label className="db-switch db-switch--card">
          <input
            type="checkbox"
            name="speakChatReplies"
            checked={speakChatReplies}
            onChange={(event) => onChange({ speakChatReplies: event.target.checked })}
          />
          <span className="db-switch__track" aria-hidden="true">
            <span className="db-switch__thumb" />
          </span>
          <span className="db-switch__label">
            <span className="db-switch__title">朗读聊天回复</span>
            <span className="db-switch__desc">
              聊天回复会在宠物气泡中展示并朗读（需同时开启语音合成）。
            </span>
          </span>
        </label>

        <label className="db-switch db-switch--card">
          <input
            type="checkbox"
            name="idleChatterEnabled"
            checked={idleChatterEnabled}
            onChange={(event) => onChange({ idleChatterEnabled: event.target.checked })}
          />
          <span className="db-switch__track" aria-hidden="true">
            <span className="db-switch__thumb" />
          </span>
          <span className="db-switch__label">
            <span className="db-switch__title">待机主动搭话与小动作</span>
            <span className="db-switch__desc">
              空闲时会主动说说话、做个小动作；关闭后保持安静待机。
            </span>
          </span>
        </label>

        <label className="db-switch db-switch--card">
          <input
            type="checkbox"
            name="asrEnabled"
            checked={asrEnabled}
            onChange={(event) => onChange({ asrEnabled: event.target.checked })}
          />
          <span className="db-switch__track" aria-hidden="true">
            <span className="db-switch__thumb" />
          </span>
          <span className="db-switch__label">
            <span className="db-switch__title">语音识别（ASR）</span>
            <span className="db-switch__desc">开启后可使用麦克风输入语音消息。</span>
          </span>
        </label>
      </div>

      <div className="db-section__grid">
        <div className="db-field">
          <label className="db-field__label" htmlFor={`${uid}-tts-provider`}>
            语音合成提供方
          </label>
          <select
            id={`${uid}-tts-provider`}
            name="ttsProvider"
            className="db-select"
            value={ttsProvider}
            onChange={(event) => {
              const next = event.target.value;
              if (next === 'web-speech' || next === 'deepseek') {
                onChange({ ttsProvider: next });
              }
            }}
          >
            {TTS_PROVIDERS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div className="db-field">
          <label className="db-field__label" htmlFor={`${uid}-provider`}>
            语音识别提供方
          </label>
          <select
            id={`${uid}-provider`}
            name="asrProvider"
            className="db-select"
            value={provider}
            onChange={(event) => {
              const next = event.target.value;
              if (next === 'web-speech' || next === 'deepseek' || next === 'mock') {
                onChange({ asrProvider: next });
              }
            }}
          >
            {ASR_PROVIDERS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div className="db-field db-field--full">
          <label className="db-field__label" htmlFor={`${uid}-voice-shortcut`}>
            全局语音输入快捷键
          </label>
          <input
            id={`${uid}-voice-shortcut`}
            name="voiceShortcut"
            className="db-input"
            type="text"
            value={voiceShortcut}
            onChange={(event) => onChange({ voiceShortcut: event.target.value })}
            placeholder="Alt+V"
            autoComplete="off"
            spellCheck={false}
          />
          <span className="db-field__hint">
            使用 Electron accelerator 格式，例如 Alt+V：在任意窗口按一下开始录音、再按一下结束并转写发送；
            留空表示禁用全局热键（聊天窗内仍可按住 Alt 说话）。麦克风首次授权需在聊天窗内完成。
          </span>
        </div>

        {ttsProvider === 'web-speech' ? (
          <>
            <div className="db-field">
              <div className="db-field__label-row">
                <label className="db-field__label" htmlFor={`${uid}-rate`}>
                  语速
                </label>
                <span className="db-range__value">{rate.toFixed(1)}</span>
              </div>
              <input
                id={`${uid}-rate`}
                name="rate"
                className="db-range"
                type="range"
                min={0.5}
                max={2}
                step={0.1}
                value={rate}
                onChange={(event) =>
                  onChange({ rate: clampNumber(event.target.value, 0.5, 2, 1) })
                }
              />
              <span className="db-field__hint">范围 0.5~2.0，默认 1.0。</span>
            </div>

            <div className="db-field">
              <div className="db-field__label-row">
                <label className="db-field__label" htmlFor={`${uid}-pitch`}>
                  音调
                </label>
                <span className="db-range__value">{pitch.toFixed(1)}</span>
              </div>
              <input
                id={`${uid}-pitch`}
                name="pitch"
                className="db-range"
                type="range"
                min={0}
                max={2}
                step={0.1}
                value={pitch}
                onChange={(event) =>
                  onChange({ pitch: clampNumber(event.target.value, 0, 2, 1) })
                }
              />
              <span className="db-field__hint">范围 0~2.0，默认 1.0。</span>
            </div>

            <div className="db-field db-field--full">
              <label className="db-field__label" htmlFor={`${uid}-voice`}>
                音色名称
              </label>
              <input
                id={`${uid}-voice`}
                name="voice"
                className="db-input"
                type="text"
                value={voice}
                onChange={(event) => onChange({ voice: event.target.value })}
                placeholder="留空使用系统默认音色"
                autoComplete="off"
              />
            </div>
          </>
        ) : (
          <>
            <div className="db-field">
              <label className="db-field__label" htmlFor={`${uid}-tts-voice`}>
                DeepSeek 音色
              </label>
              <select
                id={`${uid}-tts-voice`}
                name="ttsVoiceId"
                className="db-select"
                value={ttsVoiceId}
                onChange={(event) => {
                  const next = event.target.value;
                  if (next === 'stella' || next === 'tide') {
                    onChange({ ttsVoiceId: next });
                  }
                }}
              >
                {DEEPSEEK_TTS_VOICES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="db-field">
              <label className="db-checkbox" htmlFor={`${uid}-filter-markdown`}>
                <input
                  id={`${uid}-filter-markdown`}
                  type="checkbox"
                  name="ttsFilterMarkdown"
                  checked={ttsFilterMarkdown}
                  onChange={(event) => onChange({ ttsFilterMarkdown: event.target.checked })}
                />
                <span className="db-checkbox__box" aria-hidden="true">
                  <CheckIcon size={12} />
                </span>
                <span>播报前过滤 Markdown 符号</span>
              </label>
              <span className="db-field__hint">关闭后会原样朗读 Markdown 标记。</span>
            </div>
          </>
        )}

        <div className="db-field">
          <div className="db-field__label-row">
            <label className="db-field__label" htmlFor={`${uid}-volume`}>
              音量
            </label>
            <span className="db-range__value">{Math.round(volume * 100)}%</span>
          </div>
          <input
            id={`${uid}-volume`}
            name="volume"
            className="db-range"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(event) =>
              onChange({ volume: clampNumber(event.target.value, 0, 1, 0.9) })
            }
          />
          <span className="db-field__hint">范围 0~100%。</span>
        </div>

        {showDeepSeek ? (
          <div className="db-field db-field--full">
            <label className="db-field__label" htmlFor={`${uid}-speech-base-url`}>
              语音服务 Base URL（可选）
            </label>
            <input
              id={`${uid}-speech-base-url`}
              name="speechBaseUrl"
              className="db-input"
              type="text"
              value={speechBaseUrl}
              onChange={(event) => onChange({ speechBaseUrl: event.target.value })}
              placeholder="留空沿用模型设置的 Base URL（如 https://api.deepseek.com/v1）"
              autoComplete="off"
              spellCheck={false}
            />
            <span className="db-field__hint">
              DeepSeek 语音接口为 /v1/tools/tts 与 /v1/tools/asr，复用「模型」页的 API
              Key；留空时沿用模型 Base URL。
            </span>
          </div>
        ) : null}

        {ttsProvider === 'deepseek' ? (
          <div className="db-field db-field--full">
            <span className="db-field__hint">
              DeepSeek 语音合成不支持调节语速与音调，仅音量在本地生效。
            </span>
          </div>
        ) : null}

        {provider === 'deepseek' ? (
          <div className="db-field db-field--full">
            <span className="db-field__hint">
              点击麦克风开始录音，再次点击结束并整段转写；单次录音最长 120 秒。
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                            PersonalitySection                              */
/* -------------------------------------------------------------------------- */

export interface PersonalitySectionProps {
  value: PersonalitySettings;
  onChange(patch: Partial<PersonalitySettings>): void;
}

/** 人格设定分区：默认只读，需点击“手动编辑人格”后解锁 */
export function PersonalitySection({ value, onChange }: PersonalitySectionProps) {
  const uid = useId();
  const [editing, setEditing] = useState(false);
  const name = typeof value?.name === 'string' ? value.name : '';
  const persona = typeof value?.persona === 'string' ? value.persona : '';
  const greeting = typeof value?.greeting === 'string' ? value.greeting : '';

  return (
    <section className="db-section" data-section="personality" aria-label="人格设定">
      <div className="db-section__head-row">
        <div className="db-section__head">
          <h3 className="db-section__title">人格设定</h3>
          <p className="db-section__desc">定义角色的名字、性格口吻与问候语。</p>
        </div>
        <button
          type="button"
          className={cx(
            'db-btn',
            'db-btn--small',
            editing ? 'db-btn--primary' : 'db-btn--ghost',
          )}
          onClick={() => setEditing((prev) => !prev)}
          aria-pressed={editing}
        >
          {editing ? '完成编辑' : '手动编辑人格'}
        </button>
      </div>

      <div className="db-alert db-alert--info" role="note">
        <span>人格设定只读，仅可在此手动修改，对话与插件无法改写。</span>
      </div>

      <div className="db-section__grid">
        <div className="db-field db-field--full">
          <label className="db-field__label" htmlFor={`${uid}-name`}>
            角色名
          </label>
          <input
            id={`${uid}-name`}
            name="name"
            className="db-input"
            type="text"
            value={name}
            readOnly={!editing}
            onChange={(event) => onChange({ name: event.target.value })}
            placeholder="角色名字"
          />
        </div>

        <div className="db-field db-field--full">
          <label className="db-field__label" htmlFor={`${uid}-persona`}>
            性格口吻
          </label>
          <textarea
            id={`${uid}-persona`}
            name="persona"
            className="db-textarea"
            rows={4}
            value={persona}
            readOnly={!editing}
            onChange={(event) => onChange({ persona: event.target.value })}
            placeholder="描述角色的性格、说话语气与表达习惯"
          />
        </div>

        <div className="db-field db-field--full">
          <label className="db-field__label" htmlFor={`${uid}-greeting`}>
            问候语
          </label>
          <textarea
            id={`${uid}-greeting`}
            name="greeting"
            className="db-textarea"
            rows={2}
            value={greeting}
            readOnly={!editing}
            onChange={(event) => onChange({ greeting: event.target.value })}
            placeholder="角色与你见面时的第一句话"
          />
        </div>
      </div>

      {!editing ? (
        <p className="db-section__note">
          当前为只读状态；点击“手动编辑人格”后可编辑，保存设置后生效。
        </p>
      ) : (
        <p className="db-section__note">
          编辑模式已开启：修改仅作用于本地人格设定，保存设置后生效。
        </p>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                               GeneralSection                               */
/* -------------------------------------------------------------------------- */

export interface GeneralSectionProps {
  value: PetDisplaySettings;
  onChange(patch: Partial<PetDisplaySettings>): void;
}

/** 通用设置分区：唤起快捷键、开机自启与闲置降频阈值 */
export function GeneralSection({ value, onChange }: GeneralSectionProps) {
  const uid = useId();
  const pet = normalizePetDisplay(value);
  const idleSeconds = formatSeconds(pet.idleLowFrequencyMs);

  return (
    <section className="db-section" data-section="general" aria-label="通用设置">
      <div className="db-section__head">
        <h3 className="db-section__title">通用设置</h3>
        <p className="db-section__desc">配置唤起快捷键、开机启动与闲置时的资源占用策略。</p>
      </div>

      <div className="db-section__grid">
        <div className="db-field db-field--full">
          <label className="db-field__label" htmlFor={`${uid}-shortcut`}>
            唤起聊天快捷键
          </label>
          <input
            id={`${uid}-shortcut`}
            name="shortcut"
            className="db-input"
            type="text"
            value={pet.shortcut ?? ''}
            onChange={(event) => onChange({ shortcut: event.target.value })}
            placeholder="CommandOrControl+Shift+D"
            autoComplete="off"
            spellCheck={false}
          />
          <span className="db-field__hint">
            使用 Electron accelerator 格式，例如 CommandOrControl+Shift+D；留空时使用默认快捷键（
            {DEFAULT_PET_DISPLAY.shortcut || 'CommandOrControl+Shift+Space'}）。
          </span>
        </div>

        <div className="db-field db-field--full">
          <label className="db-field__label" htmlFor={`${uid}-idleLowFrequencyMs`}>
            闲置降频阈值（毫秒）
          </label>
          <input
            id={`${uid}-idleLowFrequencyMs`}
            name="idleLowFrequencyMs"
            className="db-input"
            type="number"
            min={IDLE_LOW_FREQUENCY_MIN_MS}
            max={IDLE_LOW_FREQUENCY_MAX_MS}
            step={1000}
            value={pet.idleLowFrequencyMs}
            onChange={(event) =>
              onChange({
                idleLowFrequencyMs: Math.round(
                  clampNumber(
                    event.target.value,
                    IDLE_LOW_FREQUENCY_MIN_MS,
                    IDLE_LOW_FREQUENCY_MAX_MS,
                    DEFAULT_PET_DISPLAY.idleLowFrequencyMs,
                  ),
                ),
              })
            }
          />
          <span className="db-field__hint">
            范围 {IDLE_LOW_FREQUENCY_MIN_MS}~{IDLE_LOW_FREQUENCY_MAX_MS} 毫秒（当前约 {idleSeconds}{' '}
            秒）；闲置超过该时长后降低待机动画刷新频率。
          </span>
        </div>
      </div>

      <div className="db-check-list">
        <label className="db-checkbox db-checkbox--card">
          <input
            type="checkbox"
            name="autoLaunch"
            checked={pet.autoLaunch === true}
            onChange={(event) => onChange({ autoLaunch: event.target.checked })}
          />
          <span className="db-checkbox__box" aria-hidden="true">
            <CheckIcon size={12} />
          </span>
          <span className="db-checkbox__label">开机自启（默认关闭）</span>
        </label>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                              CharacterSection                              */
/* -------------------------------------------------------------------------- */

export interface CharacterSectionProps {
  value: PetDisplaySettings;
  onChange(patch: Partial<PetDisplaySettings>): void;
}

/** 角色设置分区：置顶、缩放、不透明度与气泡显示设置 */
export function CharacterSection({ value, onChange }: CharacterSectionProps) {
  const uid = useId();
  const pet = normalizePetDisplay(value);

  return (
    <section className="db-section" data-section="character" aria-label="角色设置">
      <div className="db-section__head">
        <h3 className="db-section__title">角色设置</h3>
        <p className="db-section__desc">调整角色的显示尺寸、透明度、窗口置顶与气泡表现。</p>
      </div>

      <div className="db-switch-list">
        <label className="db-switch db-switch--card">
          <input
            type="checkbox"
            name="alwaysOnTop"
            checked={pet.alwaysOnTop === true}
            onChange={(event) => onChange({ alwaysOnTop: event.target.checked })}
          />
          <span className="db-switch__track" aria-hidden="true">
            <span className="db-switch__thumb" />
          </span>
          <span className="db-switch__label">
            <span className="db-switch__title">窗口置顶</span>
            <span className="db-switch__desc">默认开启；关闭后角色可被其他窗口遮挡。</span>
          </span>
        </label>

        <label className="db-switch db-switch--card">
          <input
            type="checkbox"
            name="bubblesEnabled"
            checked={pet.bubblesEnabled === true}
            onChange={(event) => onChange({ bubblesEnabled: event.target.checked })}
          />
          <span className="db-switch__track" aria-hidden="true">
            <span className="db-switch__thumb" />
          </span>
          <span className="db-switch__label">
            <span className="db-switch__title">显示气泡</span>
            <span className="db-switch__desc">关闭后角色台词与过程提示气泡不再显示。</span>
          </span>
        </label>
      </div>

      <div className="db-section__grid">
        <div className="db-field">
          <div className="db-field__label-row">
            <label className="db-field__label" htmlFor={`${uid}-scale`}>
              角色缩放
            </label>
            <span className="db-range__value">{pet.scale.toFixed(2)}x</span>
          </div>
          <input
            id={`${uid}-scale`}
            name="scale"
            className="db-range"
            type="range"
            min={0.5}
            max={2}
            step={0.05}
            value={pet.scale}
            onChange={(event) =>
              onChange({ scale: clampNumber(event.target.value, 0.5, 2, DEFAULT_PET_DISPLAY.scale) })
            }
          />
          <span className="db-field__hint">范围 0.5~2.0，默认 1.0。</span>
        </div>

        <div className="db-field">
          <div className="db-field__label-row">
            <label className="db-field__label" htmlFor={`${uid}-opacity`}>
              角色不透明度
            </label>
            <span className="db-range__value">{Math.round(pet.opacity * 100)}%</span>
          </div>
          <input
            id={`${uid}-opacity`}
            name="opacity"
            className="db-range"
            type="range"
            min={0.2}
            max={1}
            step={0.05}
            value={pet.opacity}
            onChange={(event) =>
              onChange({
                opacity: clampNumber(event.target.value, 0.2, 1, DEFAULT_PET_DISPLAY.opacity),
              })
            }
          />
          <span className="db-field__hint">范围 20%~100%，默认 100%。</span>
        </div>

        <div className="db-field">
          <div className="db-field__label-row">
            <label className="db-field__label" htmlFor={`${uid}-bubbleOpacity`}>
              气泡不透明度
            </label>
            <span className="db-range__value">{Math.round(pet.bubbleOpacity * 100)}%</span>
          </div>
          <input
            id={`${uid}-bubbleOpacity`}
            name="bubbleOpacity"
            className="db-range"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={pet.bubbleOpacity}
            onChange={(event) =>
              onChange({
                bubbleOpacity: clampNumber(
                  event.target.value,
                  0,
                  1,
                  DEFAULT_PET_DISPLAY.bubbleOpacity,
                ),
              })
            }
          />
          <span className="db-field__hint">范围 0%~100%，默认 92%。</span>
        </div>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                               PrivacySection                               */
/* -------------------------------------------------------------------------- */

export interface PrivacySectionProps {
  value: PrivacySettings;
  onChange(patch: Partial<PrivacySettings>): void;
}

/** 隐私设置分区：隐私模式、文档上传确认与插件操作日志开关 */
export function PrivacySection({ value, onChange }: PrivacySectionProps) {
  const privacyMode = value?.privacyMode === true;
  const uploadDocumentConfirmed = value?.uploadDocumentConfirmed === true;
  const logSavingEnabled = value?.logSavingEnabled !== false;

  return (
    <section className="db-section" data-section="privacy" aria-label="隐私设置">
      <div className="db-section__head">
        <h3 className="db-section__title">隐私与上传</h3>
        <p className="db-section__desc">控制文档正文与记忆正文是否允许发送给云端模型，以及插件调用日志的落盘。</p>
      </div>

      <div className="db-check-list">
        <label className="db-checkbox db-checkbox--card">
          <input
            type="checkbox"
            name="privacyMode"
            checked={privacyMode}
            onChange={(event) => onChange({ privacyMode: event.target.checked })}
          />
          <span className="db-checkbox__box" aria-hidden="true">
            <CheckIcon size={12} />
          </span>
          <span className="db-checkbox__label">
            隐私模式（开启后文档正文与记忆正文不上传模型）
          </span>
        </label>

        <label className="db-checkbox db-checkbox--card">
          <input
            type="checkbox"
            name="uploadDocumentConfirmed"
            checked={uploadDocumentConfirmed}
            onChange={(event) => onChange({ uploadDocumentConfirmed: event.target.checked })}
          />
          <span className="db-checkbox__box" aria-hidden="true">
            <CheckIcon size={12} />
          </span>
          <span className="db-checkbox__label">
            已确认允许上传文档正文给云端模型（关闭时每次上传前都会询问）
          </span>
        </label>

        <label className="db-checkbox db-checkbox--card">
          <input
            type="checkbox"
            name="logSavingEnabled"
            checked={logSavingEnabled}
            onChange={(event) => onChange({ logSavingEnabled: event.target.checked })}
          />
          <span className="db-checkbox__box" aria-hidden="true">
            <CheckIcon size={12} />
          </span>
          <span className="db-checkbox__label">
            保存插件操作日志
            <span className="db-field__hint">
              关闭后不再写入本地 logs/plugin-calls.jsonl（会话轨迹仍保留）。
            </span>
          </span>
        </label>
      </div>

      {privacyMode ? (
        <div className="db-alert db-alert--success" role="status">
          隐私模式已开启：文档正文与记忆正文不会上传到模型，仅允许文件名、元数据与普通对话。
        </div>
      ) : (
        <div className="db-alert db-alert--info" role="note">
          隐私模式默认关闭；关闭上传确认后，每次上传文档正文前都会弹出确认窗口。
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                          AuthorizedDirsSection                             */
/* -------------------------------------------------------------------------- */

export interface AuthorizedDirsSectionProps {
  dirs: string[];
  onPickDirectory: () => void | Promise<string | null> | string | null;
  /** 一键放开授权：由宿主获取候选磁盘/主目录并合并保存 */
  onQuickAuthorize?: () => void | Promise<void>;
  onChange(dirs: string[]): void;
}

/** 授权目录分区：仅授权目录可被文件检索与读取 */
export function AuthorizedDirsSection({
  dirs,
  onPickDirectory,
  onQuickAuthorize,
  onChange,
}: AuthorizedDirsSectionProps) {
  const uid = useId();
  const [manualPath, setManualPath] = useState('');
  const [picking, setPicking] = useState(false);
  const [quickAuthorizing, setQuickAuthorizing] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const safeDirs = Array.isArray(dirs)
    ? dirs.filter((dir): dir is string => typeof dir === 'string' && dir.trim().length > 0)
    : [];

  const appendDir = (raw: string): boolean => {
    const path = raw.trim();
    if (path.length === 0) return false;
    if (safeDirs.some((dir) => dir.trim() === path)) {
      setFeedback({ kind: 'info', text: '该目录已在授权列表中' });
      return false;
    }
    onChange([...safeDirs, path]);
    setFeedback(null);
    return true;
  };

  const handlePick = async () => {
    if (picking) return;
    setPicking(true);
    setFeedback(null);
    try {
      const picked = await onPickDirectory();
      if (typeof picked === 'string' && picked.trim().length > 0) {
        appendDir(picked);
      }
    } catch {
      setFeedback({ kind: 'error', text: '选择目录失败，请重试' });
    } finally {
      setPicking(false);
    }
  };

  const handleManualAdd = () => {
    if (appendDir(manualPath)) {
      setManualPath('');
    }
  };

  const handleQuickAuthorize = async () => {
    if (!onQuickAuthorize || quickAuthorizing || picking) return;
    setQuickAuthorizing(true);
    setFeedback(null);
    try {
      await onQuickAuthorize();
    } catch {
      setFeedback({ kind: 'error', text: '一键放开授权失败，请重试' });
    } finally {
      setQuickAuthorizing(false);
    }
  };

  const removeAt = (index: number) => {
    onChange(safeDirs.filter((_, itemIndex) => itemIndex !== index));
    setFeedback(null);
  };

  return (
    <section className="db-section" data-section="dirs" aria-label="授权目录">
      <div className="db-section__head">
        <h3 className="db-section__title">授权目录</h3>
        <p className="db-section__desc">
          仅列表中的授权目录可被检索、读取与打开；未授权路径会被拒绝访问，插件无法绕过该边界。
        </p>
      </div>

      {safeDirs.length === 0 ? (
        <div className="db-empty">尚未添加授权目录</div>
      ) : (
        <ul className="db-dirs__list">
          {safeDirs.map((dir, index) => (
            <li className="db-dirs__item" key={`${dir}-${index}`}>
              <span className="db-dirs__path" title={dir}>
                {dir}
              </span>
              <button
                type="button"
                className="db-btn db-btn--small db-btn--ghost"
                onClick={() => removeAt(index)}
                aria-label={`移除授权目录 ${dir}`}
              >
                <TrashIcon size={14} />
                <span>移除</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="db-dirs__actions">
        <button
          type="button"
          className="db-btn db-btn--primary db-btn--small"
          onClick={() => {
            void handlePick();
          }}
          disabled={picking}
        >
          <PlusIcon size={15} />
          <span>{picking ? '选择中…' : '添加授权目录'}</span>
        </button>
        {onQuickAuthorize ? (
          <button
            type="button"
            className="db-btn db-btn--small"
            onClick={() => {
              void handleQuickAuthorize();
            }}
            disabled={quickAuthorizing || picking}
            data-action="quick-authorize"
            title="自动添加本机所有可用磁盘根目录（非 Windows 为用户主目录）并保存"
          >
            {quickAuthorizing ? '授权中…' : '一键放开授权'}
          </button>
        ) : null}
      </div>
      {onQuickAuthorize ? (
        <p className="db-section__note">
          一键放开授权会添加本机所有可用磁盘根目录（非 Windows 为用户主目录）并立即保存；隐藏目录与系统目录仍会被拦截，可随时移除条目后再次保存。
        </p>
      ) : null}

      <div className="db-dirs__manual">
        <label className="db-field__label" htmlFor={`${uid}-manual`}>
          手动添加目录路径
        </label>
        <div className="db-field__row">
          <input
            id={`${uid}-manual`}
            name="manualDir"
            className="db-input"
            type="text"
            value={manualPath}
            onChange={(event) => setManualPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                handleManualAdd();
              }
            }}
            placeholder="例如：D:\\Documents\\项目"
            spellCheck={false}
          />
          <button
            type="button"
            className="db-btn db-btn--small"
            onClick={handleManualAdd}
            disabled={manualPath.trim().length === 0}
          >
            添加
          </button>
        </div>
      </div>

      {feedback ? (
        <div
          className={cx(
            'db-alert',
            feedback.kind === 'error' ? 'db-alert--error' : 'db-alert--info',
          )}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.text}
        </div>
      ) : null}
    </section>
  );
}

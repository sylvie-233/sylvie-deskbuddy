import type {
  AppSettingsWithoutSecrets,
  BondState,
  MemoryEntry,
  PluginSummary,
  SettingsSnapshot,
} from '@deskbuddy/types';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AuthorizedDirsSection,
  CharacterSection,
  GeneralSection,
  McpSection,
  MemorySection,
  ModelSettingsSection,
  PersonalitySection,
  PluginsSection,
  PrivacySection,
  ScheduleSection,
  SettingsPanel,
  YUNXIAO_MCP_PRESET,
  SpeechSettingsSection,
  buildSaveSettingsRequest,
  buildSettingsDraft,
  mergeAuthorizedDirs,
  mergePetDisplay,
  mergePrivacySettings,
  toDateTimeLocalValue,
} from '../src';

const noop = () => undefined;

const settings: AppSettingsWithoutSecrets = {
  model: {
    provider: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    temperature: 0.7,
    maxOutputTokens: 2048,
  },
  speech: {
    asrEnabled: true,
    ttsEnabled: false,
    rate: 1,
    pitch: 1,
    volume: 0.9,
    voice: 'zh-CN-XiaoxiaoNeural',
    asrProvider: 'web-speech',
  },
  personality: {
    name: 'Sylvie',
    persona: '温柔、活泼',
    greeting: '你好呀～',
  },
  privacy: {
    privacyMode: false,
    uploadDocumentConfirmed: false,
  },
  authorizedDirs: ['C:/Docs'],
};

const snapshot: SettingsSnapshot = {
  settings,
  apiKeyConfigured: true,
  apiKeyMasked: 'sk-****abcd',
};

const bond: BondState = {
  score: 42,
  level: 'familiar',
  metAt: new Date(2026, 0, 1, 9, 0).getTime(),
  lastActiveAt: new Date(2026, 0, 2, 10, 30).getTime(),
  lastPromotedAt: 0,
  interactions: 7,
  romanceEnabled: false,
};

const memoryEntries: MemoryEntry[] = [
  {
    id: 'p1',
    category: 'personality',
    content: '性格温柔活泼，偶尔小傲娇',
    tags: ['角色'],
    createdAt: new Date(2026, 0, 1, 9, 0).getTime(),
    updatedAt: new Date(2026, 0, 1, 9, 0).getTime(),
    writable: false,
  },
  {
    id: 'p2',
    category: 'preference',
    content: '喜欢喝少糖的奶茶',
    tags: ['饮品'],
    createdAt: new Date(2026, 0, 2, 9, 0).getTime(),
    updatedAt: new Date(2026, 0, 2, 9, 0).getTime(),
    writable: true,
  },
  {
    id: 'f1',
    category: 'fact',
    content: '项目目录在 D 盘',
    tags: [],
    createdAt: new Date(2026, 0, 2, 9, 0).getTime(),
    updatedAt: new Date(2026, 0, 2, 9, 0).getTime(),
    writable: true,
  },
];

const plugins: PluginSummary[] = [
  {
    id: 'file-search',
    name: '文件检索',
    version: '1.2.0',
    description: '在授权目录中搜索与打开文件。',
    permissions: ['fs:read', 'fs:open-external'],
    tools: [
      {
        name: 'search_files',
        description: '按关键词搜索文件',
        requiresConfirmation: false,
      },
      {
        name: 'open_file',
        description: '打开指定文件',
        requiresConfirmation: true,
      },
    ],
    settings: [
      { key: 'maxResults', label: '最大结果数', type: 'number', default: 20 },
      { key: 'includeHidden', label: '包含隐藏文件', type: 'boolean', default: false },
      {
        key: 'sortBy',
        label: '排序方式',
        type: 'select',
        default: 'modified',
        options: [
          { label: '修改时间', value: 'modified' },
          { label: '文件名', value: 'name' },
        ],
      },
      { key: 'keyword', label: '默认关键词', type: 'string', placeholder: '例如：报告' },
    ],
    cards: ['file-list'],
    enabled: true,
  },
  {
    id: 'note',
    name: '笔记',
    version: '0.9.0',
    description: '',
    permissions: [],
    tools: [],
    cards: ['note'],
    enabled: false,
  },
];

function panelProps() {
  return {
    snapshot,
    plugins,
    pluginSettings: {
      'file-search': { maxResults: 15, sortBy: 'name' },
    },
    memory: memoryEntries,
    bond,
    speechAvailability: { asr: false, tts: false },
    onSaveSettings: noop,
    onPickDirectory: () => null,
    onQuickAuthorizeDirs: () => ['C:\\', 'D:\\'],
    onTogglePlugin: noop,
    onSavePluginSettings: noop,
    onSaveMemory: noop,
    onForgetMemory: noop,
    onClearMemory: noop,
    onRomanceChange: noop,
  };
}

describe('SettingsPanel', () => {
  it('renders the header, all eleven tabs and the default model tab', () => {
    const html = renderToStaticMarkup(<SettingsPanel {...panelProps()} />);
    expect(html).toContain('aria-label="设置"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('data-active-tab="model"');
    for (const tab of [
      '通用',
      '模型',
      '语音',
      '人格',
      '角色',
      '隐私',
      '授权目录',
      '插件',
      '定时任务',
      'MCP 接入',
      '记忆',
    ]) {
      expect(html).toContain(`>${tab}</button>`);
    }
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('模型设置');
    expect(html).toContain('服务地址（Base URL）');
    expect(html).toContain('https://api.deepseek.com/v1');
    expect(html).toContain('deepseek-chat');
    expect(html).toContain('API Key 已配置');
    expect(html).toContain('sk-****abcd');
    expect(html).toContain('已配置 sk-****abcd');
    expect(html).toContain('清除已保存的 API Key');
    expect(html).toContain('保存设置');
    expect(html).not.toContain('插件管理');
  });

  it('switches to the requested default tab', () => {
    const pluginsHtml = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="plugins" />,
    );
    expect(pluginsHtml).toContain('data-active-tab="plugins"');
    expect(pluginsHtml).toContain('插件管理');
    expect(pluginsHtml).not.toContain('模型设置');

    const memoryHtml = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="memory" />,
    );
    expect(memoryHtml).toContain('data-active-tab="memory"');
    expect(memoryHtml).toContain('记忆管理');
    expect(memoryHtml).not.toContain('模型设置');

    const generalHtml = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="general" />,
    );
    expect(generalHtml).toContain('data-active-tab="general"');
    expect(generalHtml).toContain('通用设置');
    expect(generalHtml).not.toContain('模型设置');

    const characterHtml = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="character" />,
    );
    expect(characterHtml).toContain('data-active-tab="character"');
    expect(characterHtml).toContain('角色设置');
    expect(characterHtml).not.toContain('模型设置');

    const scheduleHtml = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="schedule" />,
    );
    expect(scheduleHtml).toContain('data-active-tab="schedule"');
    expect(scheduleHtml).toContain('新建定时任务');
    expect(scheduleHtml).toContain('已有任务（0）');
    expect(scheduleHtml).not.toContain('模型设置');

    const mcpHtml = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="mcp" />,
    );
    expect(mcpHtml).toContain('data-active-tab="mcp"');
    expect(mcpHtml).toContain('新建 MCP 服务器');
    expect(mcpHtml).toContain('已配置的 MCP 服务器（0）');
    expect(mcpHtml).not.toContain('模型设置');
  });

  it('renders general tab fields with core pet defaults', () => {
    const html = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="general" />,
    );
    expect(html).toContain('唤起聊天快捷键');
    expect(html).toContain('name="shortcut"');
    expect(html).toContain('CommandOrControl+Shift+Space');
    expect(html).toContain('Electron accelerator');
    expect(html).toContain('CommandOrControl+Shift+D');
    expect(html).toContain('name="autoLaunch"');
    expect(html).toContain('开机自启（默认关闭）');
    expect(html).toContain('闲置降频阈值（毫秒）');
    expect(html).toContain('name="idleLowFrequencyMs"');
    expect(html).toContain('value="30000"');
    expect(html).toContain('当前约 30 秒');
  });

  it('renders character tab fields with default values', () => {
    const html = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="character" />,
    );
    expect(html).toContain('窗口置顶');
    expect(html).toContain('name="alwaysOnTop"');
    expect(html).toContain('角色缩放');
    expect(html).toContain('name="scale"');
    expect(html).toContain('1.00x');
    expect(html).toContain('角色不透明度');
    expect(html).toContain('name="opacity"');
    expect(html).toContain('100%');
    expect(html).toContain('显示气泡');
    expect(html).toContain('name="bubblesEnabled"');
    expect(html).toContain('气泡不透明度');
    expect(html).toContain('name="bubbleOpacity"');
    expect(html).toContain('92%');
  });

  it('submits pet and privacy log fields assembled from draft updates', () => {
    const draft = buildSettingsDraft(snapshot);
    expect(draft.pet).toEqual({
      alwaysOnTop: true,
      scale: 1,
      opacity: 1,
      idleLowFrequencyMs: 30000,
      bubblesEnabled: true,
      bubbleOpacity: 0.92,
      shortcut: 'CommandOrControl+Shift+Space',
      autoLaunch: false,
    });
    expect(draft.privacy.logSavingEnabled).toBe(true);

    const withGeneral = mergePetDisplay(draft.pet, {
      shortcut: 'CommandOrControl+Shift+D',
      autoLaunch: true,
      idleLowFrequencyMs: 45000,
    });
    const withCharacter = mergePetDisplay(withGeneral, {
      alwaysOnTop: false,
      scale: 1.25,
      opacity: 0.6,
      bubblesEnabled: false,
      bubbleOpacity: 0.5,
    });
    const withPrivacy = mergePrivacySettings(draft.privacy, { logSavingEnabled: false });
    const request = buildSaveSettingsRequest(
      { ...draft, pet: withCharacter, privacy: withPrivacy },
      '  sk-new-key  ',
      false,
    );

    expect(request.apiKey).toBe('sk-new-key');
    expect(request.clearApiKey).toBe(false);
    expect(request.settings.pet).toMatchObject({
      shortcut: 'CommandOrControl+Shift+D',
      autoLaunch: true,
      idleLowFrequencyMs: 45000,
      alwaysOnTop: false,
      scale: 1.25,
      opacity: 0.6,
      bubblesEnabled: false,
      bubbleOpacity: 0.5,
    });
    expect(request.settings.privacy.logSavingEnabled).toBe(false);

    const clearRequest = buildSaveSettingsRequest(
      { ...draft, pet: undefined },
      '',
      true,
    );
    expect(clearRequest.apiKey).toBeUndefined();
    expect(clearRequest.clearApiKey).toBe(true);
    expect(clearRequest.settings.pet?.alwaysOnTop).toBe(true);
    expect(clearRequest.settings.privacy.logSavingEnabled).toBe(true);
  });

  it('renders each settings tab with its section content', () => {
    const speech = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="speech" />,
    );
    expect(speech).toContain('语音设置');
    expect(speech).toContain('语音合成（TTS）');
    expect(speech).toContain('语音识别（ASR）');
    expect(speech).toContain('当前环境不支持系统语音识别，语音输入可能不可用。');
    expect(speech).toContain('当前环境不支持系统语音合成，播报功能可能不可用。');
    expect(speech).toContain('zh-CN-XiaoxiaoNeural');

    const personality = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="personality" />,
    );
    expect(personality).toContain('人格设定');
    expect(personality).toContain('手动编辑人格');
    expect(personality).toContain('人格设定只读，仅可在此手动修改，对话与插件无法改写。');
    expect(personality).toContain('readOnly=""');
    expect(personality).toContain('Sylvie');

    const privacy = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} defaultTab="privacy" />,
    );
    expect(privacy).toContain('隐私与上传');
    expect(privacy).toContain('隐私模式（开启后文档正文与记忆正文不上传模型）');
    expect(privacy).toContain('已确认允许上传文档正文给云端模型（关闭时每次上传前都会询问）');

    const dirs = renderToStaticMarkup(<SettingsPanel {...panelProps()} defaultTab="dirs" />);
    expect(dirs).toContain('授权目录');
    expect(dirs).toContain('C:/Docs');
    expect(dirs).toContain('aria-label="移除授权目录 C:/Docs"');
    expect(dirs).toContain('添加授权目录');
    expect(dirs).toContain('一键放开授权');
    expect(dirs).toContain('data-action="quick-authorize"');
    expect(dirs).toContain('一键放开授权会添加本机所有可用磁盘根目录（非 Windows 为用户主目录）并立即保存；隐藏目录与系统目录仍会被拦截，可随时移除条目后再次保存。');
    expect(dirs).toContain('手动添加目录路径');
  });

  it('renders the plugins tab with permissions, tools and settings fields', () => {
    const html = renderToStaticMarkup(<SettingsPanel {...panelProps()} defaultTab="plugins" />);
    expect(html).toContain('data-plugin-id="file-search"');
    expect(html).toContain('data-plugin-id="note"');
    expect(html).toContain('文件检索');
    expect(html).toContain('v1.2.0');
    expect(html).toContain('读取授权文件');
    expect(html).toContain('调用系统打开');
    expect(html).toContain('data-permission="fs:read"');
    expect(html).toContain('search_files');
    expect(html).toContain('open_file');
    expect(html).toContain('需要确认');
    expect(html).toContain('最大结果数');
    expect(html).toContain('包含隐藏文件');
    expect(html).toContain('排序方式');
    expect(html).toContain('默认关键词');
    expect(html).toContain('保存插件设置');
    expect(html).toContain('已启用');
    expect(html).toContain('已禁用');
    expect(html).toContain('db-plugin-card--disabled');
    expect(html).toContain('未声明额外权限');
    expect(html).toContain('该插件未声明工具');
    expect(html).toContain('该插件无可配置项');
  });

  it('renders the memory tab with bond, personality, groups, add form and clear action', () => {
    const html = renderToStaticMarkup(<SettingsPanel {...panelProps()} defaultTab="memory" />);
    expect(html).toContain('记忆管理');
    expect(html).toContain('关系与陪伴');
    expect(html).toContain('熟悉');
    expect(html).toContain('熟悉度 42 / 100');
    expect(html).toContain('累计互动 7 次');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="42"');
    expect(html).toContain('相遇于 2026-01-01 09:00');
    expect(html).toContain('最近活跃 2026-01-02 10:30');
    expect(html).toContain('恋爱向附加表达（默认关闭）');
    expect(html).toContain('内容红线：保持健康向，不做露骨/色情描写，不带入奴隶、创伤、从属背景，不设计强迫或屈辱向互动。');
    expect(html).not.toContain('人格设定（手动维护）');
    expect(html).not.toContain('编辑人格');
    expect(html).not.toContain('保存人格设定');
    expect(html).not.toContain('性格温柔活泼，偶尔小傲娇');
    expect(html).toContain('统一在「人格」页签维护');
    expect(html).toContain('人格设定已统一到「人格」页签手动编辑并随设置保存，此处不再重复编辑；对话与插件无法改写。');
    expect(html).toContain('前往人格设置');
    expect(html).toContain('人格设定请到「人格」页签维护，不通过此处添加。');
    expect(html).toContain('用户偏好');
    expect(html).toContain('事实约定');
    expect(html).toContain('喜欢喝少糖的奶茶');
    expect(html).toContain('#饮品');
    expect(html).toContain('项目目录在 D 盘');
    expect(html).toContain('添加记忆');
    expect(html).toContain('清空非人格记忆');
    expect(html).toContain('创建于 2026-01-02 09:00');
  });

  it('reflects disabled and saving props', () => {
    const disabled = renderToStaticMarkup(<SettingsPanel {...panelProps()} disabled />);
    expect(disabled).toContain('db-settings--disabled');
    expect(disabled).toContain('当前设置不可编辑');
    expect(disabled).toContain('disabled=""');

    const saving = renderToStaticMarkup(
      <SettingsPanel {...panelProps()} saving className="extra-settings" />,
    );
    expect(saving).toContain('extra-settings');
    expect(saving).toContain('保存中…');
    expect(saving).toContain('正在保存…');
  });

  it('renders unconfigured API key state without masking', () => {
    const html = renderToStaticMarkup(
      <SettingsPanel
        {...panelProps()}
        snapshot={{ settings, apiKeyConfigured: false }}
      />,
    );
    expect(html).toContain('API Key 未配置');
    expect(html).toContain('请输入 API Key');
    expect(html).not.toContain('sk-****abcd');
  });
});

describe('settings sections', () => {
  it('renders ModelSettingsSection states', () => {
    const configured = renderToStaticMarkup(
      <ModelSettingsSection
        value={settings.model}
        apiKeyInput=""
        apiKeyConfigured
        apiKeyMasked="sk-****abcd"
        clearApiKey={false}
        onChange={noop}
        onApiKeyChange={noop}
        onClearApiKeyChange={noop}
      />,
    );
    expect(configured).toContain('API Key 已配置');
    expect(configured).toContain('sk-****abcd');
    expect(configured).toContain('已配置 sk-****abcd');
    expect(configured).toContain('留空表示保持已保存的 API Key 不变。');
    expect(configured).not.toContain('保存后将清除本地已保存的 API Key');

    const fallback = renderToStaticMarkup(
      <ModelSettingsSection
        value={{ ...settings.model, temperature: 5, maxOutputTokens: 0 }}
        apiKeyInput="sk-new"
        apiKeyConfigured={false}
        clearApiKey
        onChange={noop}
        onApiKeyChange={noop}
        onClearApiKeyChange={noop}
      />,
    );
    expect(fallback).toContain('API Key 未配置');
    expect(fallback).toContain('请输入 API Key');
    expect(fallback).toContain('保存后将清除本地已保存的 API Key，需要重新填写才能继续对话。');
    expect(fallback).toContain('value="sk-new"');
  });

  it('renders SpeechSettingsSection switches, ranges and defaults', () => {
    const html = renderToStaticMarkup(
      <SpeechSettingsSection
        value={{ asrEnabled: true, ttsEnabled: true, rate: 1.25, pitch: 0.8, volume: 0.5 }}
        onChange={noop}
        availability={{ asr: true, tts: true }}
      />,
    );
    expect(html).toContain('语音设置');
    expect(html).toContain('语音合成（TTS）');
    expect(html).toContain('语音识别（ASR）');
    expect(html).toContain('朗读聊天回复');
    expect(html).toContain('待机主动搭话与小动作');
    expect(html).toContain('name="speakChatReplies"');
    expect(html).toContain('name="idleChatterEnabled"');
    expect(html).toContain('语音识别提供方');
    expect(html).toContain('语音合成提供方');
    expect(html).toContain('name="voiceShortcut"');
    expect(html).toContain('全局语音输入快捷键');
    expect(html).toContain('按住 Alt 说话');
    expect(html).toContain('系统语音识别（web-speech）');
    expect(html).toContain('DeepSeek 云端语音识别');
    expect(html).toContain('DeepSeek 云端语音合成');
    expect(html).toContain('模拟（调试用）');
    expect(html).toContain('1.3');
    expect(html).toContain('0.8');
    expect(html).toContain('50%');
    expect(html).not.toContain('当前环境不支持系统语音识别');
  });

  it('renders DeepSeek speech configuration and key warnings', () => {
    const html = renderToStaticMarkup(
      <SpeechSettingsSection
        value={{
          asrEnabled: true,
          ttsEnabled: true,
          rate: 1,
          pitch: 1,
          volume: 0.9,
          voice: '',
          asrProvider: 'deepseek',
          ttsProvider: 'deepseek',
          ttsVoiceId: 'tide',
          ttsFilterMarkdown: false,
          speechBaseUrl: 'https://api.deepseek.com/v1',
        }}
        onChange={noop}
        availability={{ asr: true, tts: true, deepseek: { asr: true, tts: true } }}
        apiKeyConfigured={false}
      />,
    );
    expect(html).toContain('DeepSeek 音色');
    expect(html).toContain('女声（stella）');
    expect(html).toContain('男声（tide）');
    expect(html).toContain('播报前过滤 Markdown 符号');
    expect(html).toContain('语音服务 Base URL（可选）');
    expect(html).toContain('https://api.deepseek.com/v1');
    expect(html).toContain('DeepSeek 语音合成不支持调节语速与音调');
    expect(html).toContain('单次录音最长 120 秒');
    expect(html).toContain('尚未配置 API Key，DeepSeek 语音识别不可用');
    expect(html).toContain('尚未配置 API Key，DeepSeek 语音合成不可用');
    expect(html).not.toContain('当前环境不支持系统语音识别');

    const ready = renderToStaticMarkup(
      <SpeechSettingsSection
        value={{ asrEnabled: true, ttsEnabled: true, asrProvider: 'deepseek', ttsProvider: 'deepseek' }}
        onChange={noop}
        availability={{ asr: false, tts: false, deepseek: { asr: true, tts: true } }}
        apiKeyConfigured
      />,
    );
    expect(ready).not.toContain('尚未配置 API Key');
    expect(ready).not.toContain('当前环境不支持系统语音合成');
  });

  it('warns when the DeepSeek speech bridge or microphone is unavailable', () => {
    const html = renderToStaticMarkup(
      <SpeechSettingsSection
        value={{ asrEnabled: true, ttsEnabled: true, asrProvider: 'deepseek', ttsProvider: 'deepseek' }}
        onChange={noop}
        availability={{ asr: true, tts: true, deepseek: { asr: false, tts: false } }}
        apiKeyConfigured
      />,
    );
    expect(html).toContain('当前环境不支持麦克风录音或主进程语音服务，DeepSeek 语音识别不可用。');
    expect(html).toContain('当前环境不支持音频播放或主进程语音服务，DeepSeek 语音合成不可用。');
  });

  it('renders PersonalitySection as read-only by default', () => {
    const html = renderToStaticMarkup(
      <PersonalitySection value={settings.personality} onChange={noop} />,
    );
    expect(html).toContain('人格设定');
    expect(html).toContain('手动编辑人格');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('人格设定只读，仅可在此手动修改，对话与插件无法改写。');
    expect(html).toContain('当前为只读状态；点击“手动编辑人格”后可编辑，保存设置后生效。');
    expect(html).toContain('readOnly=""');
    expect(html).toContain('Sylvie');
  });

  it('renders PrivacySection privacy-mode alert state', () => {
    const enabled = renderToStaticMarkup(
      <PrivacySection
        value={{ privacyMode: true, uploadDocumentConfirmed: true }}
        onChange={noop}
      />,
    );
    expect(enabled).toContain('隐私模式（开启后文档正文与记忆正文不上传模型）');
    expect(enabled).toContain('已确认允许上传文档正文给云端模型（关闭时每次上传前都会询问）');
    expect(enabled).toContain('隐私模式已开启：文档正文与记忆正文不会上传到模型，仅允许文件名、元数据与普通对话。');

    const disabled = renderToStaticMarkup(
      <PrivacySection value={{ privacyMode: false, uploadDocumentConfirmed: false }} onChange={noop} />,
    );
    expect(disabled).toContain('隐私模式默认关闭；关闭上传确认后，每次上传文档正文前都会弹出确认窗口。');
  });

  it('renders PrivacySection log saving switch defaulting to on and reflects off state', () => {
    const defaultOn = renderToStaticMarkup(
      <PrivacySection value={{ privacyMode: false, uploadDocumentConfirmed: false }} onChange={noop} />,
    );
    expect(defaultOn).toContain('保存插件操作日志');
    expect(defaultOn).toContain('关闭后不再写入本地 logs/plugin-calls.jsonl（会话轨迹仍保留）');
    expect(defaultOn).toMatch(/name="logSavingEnabled"[^>]*checked/);

    const turnedOff = renderToStaticMarkup(
      <PrivacySection
        value={{ privacyMode: false, uploadDocumentConfirmed: false, logSavingEnabled: false }}
        onChange={noop}
      />,
    );
    expect(turnedOff).toMatch(/name="logSavingEnabled"(?![^>]*checked)/);
    expect(mergePrivacySettings({ privacyMode: false, uploadDocumentConfirmed: false }, {}).logSavingEnabled).toBe(
      true,
    );
    expect(
      mergePrivacySettings(
        { privacyMode: false, uploadDocumentConfirmed: false, logSavingEnabled: true },
        { logSavingEnabled: false },
      ).logSavingEnabled,
    ).toBe(false);
  });

  it('renders GeneralSection and CharacterSection values and clamps out-of-range input', () => {
    const general = renderToStaticMarkup(
      <GeneralSection
        value={{
          alwaysOnTop: true,
          scale: 1,
          opacity: 1,
          idleLowFrequencyMs: 30000,
          bubblesEnabled: true,
          bubbleOpacity: 0.92,
          shortcut: 'CommandOrControl+Shift+D',
          autoLaunch: true,
        }}
        onChange={noop}
      />,
    );
    expect(general).toContain('通用设置');
    expect(general).toContain('CommandOrControl+Shift+D');
    expect(general).toContain('开机自启（默认关闭）');
    expect(general).toMatch(/name="autoLaunch"[^>]*checked/);
    expect(general).toContain('当前约 30 秒');

    const character = renderToStaticMarkup(
      <CharacterSection
        value={{
          alwaysOnTop: false,
          scale: 1.25,
          opacity: 0.6,
          idleLowFrequencyMs: 45000,
          bubblesEnabled: false,
          bubbleOpacity: 0.5,
          shortcut: '',
          autoLaunch: false,
        }}
        onChange={noop}
      />,
    );
    expect(character).toContain('角色设置');
    expect(character).toContain('1.25x');
    expect(character).toContain('60%');
    expect(character).toContain('50%');
    expect(character).toMatch(/name="alwaysOnTop"(?![^>]*checked)/);
    expect(character).toMatch(/name="bubblesEnabled"(?![^>]*checked)/);

    expect(mergePetDisplay(undefined, { scale: 9, opacity: 0, idleLowFrequencyMs: 1 })).toMatchObject({
      alwaysOnTop: true,
      scale: 2,
      opacity: 0.2,
      idleLowFrequencyMs: 5000,
      bubblesEnabled: true,
      bubbleOpacity: 0.92,
      shortcut: 'CommandOrControl+Shift+Space',
      autoLaunch: false,
    });
  });

  it('renders AuthorizedDirsSection empty and populated states', () => {
    const empty = renderToStaticMarkup(
      <AuthorizedDirsSection dirs={[]} onPickDirectory={noop} onChange={noop} />,
    );
    expect(empty).toContain('尚未添加授权目录');
    expect(empty).toContain('添加授权目录');
    expect(empty).not.toContain('一键放开授权');
    expect(empty).toContain('仅列表中的授权目录可被检索、读取与打开；未授权路径会被拒绝访问，插件无法绕过该边界。');

    const filled = renderToStaticMarkup(
      <AuthorizedDirsSection
        dirs={['C:/Docs', 'D:/Work']}
        onPickDirectory={noop}
        onQuickAuthorize={noop}
        onChange={noop}
      />,
    );
    expect(filled).toContain('C:/Docs');
    expect(filled).toContain('D:/Work');
    expect(filled).toContain('aria-label="移除授权目录 C:/Docs"');
    expect(filled).toContain('aria-label="移除授权目录 D:/Work"');
    expect(filled).toContain('一键放开授权');
  });

  it('merges authorized directories by containment and case-insensitive drive keys', () => {
    expect(mergeAuthorizedDirs(['C:/Docs'], ['C:\\', 'D:\\'])).toEqual({
      dirs: ['C:\\', 'D:\\'],
      added: ['C:\\', 'D:\\'],
    });
    expect(mergeAuthorizedDirs(['C:\\'], ['C:/Users', 'D:/Work'])).toEqual({
      dirs: ['C:\\', 'D:/Work'],
      added: ['D:/Work'],
    });
    expect(mergeAuthorizedDirs([], ['C:\\', 'c:/', 'D:\\', '  '])).toEqual({
      dirs: ['C:\\', 'D:\\'],
      added: ['C:\\', 'D:\\'],
    });
    expect(mergeAuthorizedDirs(['D:/Work', 'C:/Docs'], ['C:/Docs/Sub'])).toEqual({
      dirs: ['D:/Work', 'C:/Docs'],
      added: [],
    });
    expect(mergeAuthorizedDirs(['/home/me/docs'], ['/home/me'])).toEqual({
      dirs: ['/home/me'],
      added: ['/home/me'],
    });
    // 隐藏/系统路径下的显式特例根必须保留，否则并入 C:\ 后会被 pathGuard 拦截
    expect(
      mergeAuthorizedDirs(
        ['C:/Users/me/AppData/Local/MyApp', 'C:/Docs'],
        ['C:/'],
      ),
    ).toEqual({
      dirs: ['C:/Users/me/AppData/Local/MyApp', 'C:/'],
      added: ['C:/'],
    });
  });

  it('renders PluginsSection empty state', () => {
    const html = renderToStaticMarkup(
      <PluginsSection
        plugins={[]}
        pluginSettings={{}}
        onToggle={noop}
        onSaveSettings={noop}
      />,
    );
    expect(html).toContain('暂无已安装插件');
  });

  it('renders MemorySection without bond data and with empty groups', () => {
    const html = renderToStaticMarkup(
      <MemorySection
        entries={[]}
        bond={null}
        onSave={noop}
        onForget={noop}
        onClear={noop}
      />,
    );
    expect(html).toContain('暂无关系数据');
    expect(html).not.toContain('暂无性格设定条目');
    expect(html).toContain('人格设定已统一到「人格」页签手动编辑并随设置保存，此处不再重复编辑；对话与插件无法改写。');
    expect(html).toContain('暂无偏好记忆');
    expect(html).toContain('暂无事实记忆');
    expect(html).toContain('当前环境未提供恋爱向开关回调，开关暂不可用。');
    expect(html).toContain('清空非人格记忆');
  });
});


describe('ScheduleSection', () => {
  const noop = () => undefined;

  it('toDateTimeLocalValue 输出本地 datetime-local 格式', () => {
    const ts = new Date(2026, 0, 5, 9, 7, 30, 0).getTime();
    expect(toDateTimeLocalValue(ts)).toBe('2026-01-05T09:07');
    expect(toDateTimeLocalValue(Number.NaN)).toBe('');
  });

  it('渲染新建表单与空列表提示', () => {
    const html = renderToStaticMarkup(
      <ScheduleSection items={[]} onCreate={noop} onUpdate={noop} onRemove={noop} onRunNow={noop} />,
    );
    expect(html).toContain('定时任务');
    expect(html).toContain('新建定时任务');
    expect(html).toContain('aria-label="新建定时任务"');
    expect(html).toContain('任务标题');
    expect(html).toContain('任务内容');
    expect(html).toContain('触发方式');
    expect(html).toContain('宠物提醒（宠物气泡 + 朗读）');
    expect(html).toContain('自动对话（自动发送消息）');
    expect(html).toContain('重复规则');
    expect(html).toContain('触发时间');
    expect(html).toContain('type="datetime-local"');
    expect(html).toContain('创建定时任务');
    expect(html).toContain('已有任务（0）');
    expect(html).toContain('还没有定时任务');
    expect(html).not.toContain('每周任务');
  });

  it('渲染已有任务：规则、下次触发、上次结果与操作按钮', () => {
    const now = new Date(2026, 0, 5, 10, 0, 0, 0).getTime();
    const items = [
      {
        id: 's1',
        title: '喝水提醒',
        prompt: '该喝水了',
        mode: 'reminder' as const,
        kind: 'interval' as const,
        intervalMinutes: 30,
        enabled: true,
        createdAt: now,
        updatedAt: now,
        nextRunAt: new Date(2026, 0, 5, 10, 30, 0, 0).getTime(),
        lastRunAt: new Date(2026, 0, 5, 10, 0, 0, 0).getTime(),
        lastStatus: 'success' as const,
        lastMessage: '已发送宠物提醒',
      },
      {
        id: 's2',
        title: '周报整理',
        prompt: '帮我整理周报',
        mode: 'agent' as const,
        kind: 'weekly' as const,
        timeOfDay: '18:00',
        weekdays: [1, 5],
        enabled: false,
        createdAt: now,
        updatedAt: now,
        lastStatus: 'error' as const,
        lastError: '应用未运行期间已错过触发时间，任务已停用',
      },
    ];
    const html = renderToStaticMarkup(
      <ScheduleSection
        items={items}
        onCreate={noop}
        onUpdate={noop}
        onRemove={noop}
        onRunNow={noop}
      />,
    );
    expect(html).toContain('已有任务（2）');
    expect(html).toContain('喝水提醒');
    expect(html).toContain('该喝水了');
    expect(html).toContain('每 30 分钟');
    expect(html).toContain('宠物提醒');
    expect(html).toContain('已启用');
    expect(html).toContain('2026-01-05 10:30');
    expect(html).toContain('已发送宠物提醒');
    expect(html).toContain('周报整理');
    expect(html).toContain('每周一、周五 18:00');
    expect(html).toContain('自动对话');
    expect(html).toContain('已暂停');
    expect(html).toContain('应用未运行期间已错过触发时间');
    expect(html).toContain('立即运行');
    expect(html).toContain('data-action="toggle-schedule"');
    expect(html).toContain('启用');
    expect(html).toContain('data-action="remove-schedule"');
    expect(html).toContain('data-schedule-id="s1"');
  });
});


describe('McpSection', () => {
  const noop = () => undefined;

  it('渲染新建表单、预设按钮与空列表提示', () => {
    const html = renderToStaticMarkup(
      <McpSection servers={[]} onCreate={noop} onUpdate={noop} onRemove={noop} onReconnect={noop} />,
    );
    expect(html).toContain('MCP 接入');
    expect(html).toContain('aria-label="新建 MCP 服务器"');
    expect(html).toContain('新建 MCP 服务器');
    expect(html).toContain('阿里云云效（预设）');
    expect(html).toContain('data-action="preset-yunxiao-mcp"');
    expect(html).toContain('data-action="create-mcp"');
    expect(html).toContain('连接方式');
    expect(html).toContain('stdio（本地命令）');
    expect(html).toContain('HTTP（Streamable HTTP）');
    expect(html).toContain('命令（command）');
    expect(html).toContain('环境变量（每行 KEY=VALUE，仅保存在本机）');
    expect(html).toContain('自动批准工具调用（跳过确认弹窗）');
    expect(html).toContain('已配置的 MCP 服务器（0）');
    expect(html).toContain('还没有配置 MCP 服务器');
    expect(html).not.toContain('请求头（每行 KEY: VALUE，仅保存在本机）');
  });

  it('阿里云云效预设只含命令与参数，不预置真实令牌', () => {
    expect(YUNXIAO_MCP_PRESET.command).toBe('npx');
    expect([...YUNXIAO_MCP_PRESET.args]).toEqual(['-y', 'alibabacloud-devops-mcp-server']);
    expect([...YUNXIAO_MCP_PRESET.envKeys]).toEqual(['YUNXIAO_ACCESS_TOKEN']);
    expect(JSON.stringify(YUNXIAO_MCP_PRESET)).not.toContain('pt-');
  });

  it('渲染已有服务器：连接状态、工具列表、错误与操作按钮', () => {
    const views = [
      {
        config: {
          id: 'yunxiao',
          name: '阿里云云效',
          description: '云效 DevOps',
          enabled: true,
          transport: 'stdio' as const,
          command: 'npx',
          args: ['-y', 'alibabacloud-devops-mcp-server'],
          env: { YUNXIAO_ACCESS_TOKEN: 'local-secret-value' },
          autoApprove: false,
          createdAt: 1,
          updatedAt: 2,
        },
        status: 'connected' as const,
        tools: [{ name: 'mcp__yunxiao__list_projects', description: '列出项目' }],
        serverName: 'yunxiao-mcp',
        serverVersion: '1.0.0',
        protocolVersion: '2024-11-05',
      },
      {
        config: {
          id: 'remote',
          name: '远程服务',
          description: '',
          enabled: false,
          transport: 'http' as const,
          url: 'https://example.com/mcp',
          autoApprove: true,
          createdAt: 1,
          updatedAt: 2,
        },
        status: 'error' as const,
        tools: [],
        error: '连接超时',
      },
    ];
    const html = renderToStaticMarkup(
      <McpSection
        servers={views}
        onCreate={noop}
        onUpdate={noop}
        onRemove={noop}
        onReconnect={noop}
      />,
    );
    expect(html).toContain('已配置的 MCP 服务器（2）');
    expect(html).toContain('阿里云云效');
    expect(html).toContain('已连接 · 1 个工具');
    expect(html).toContain('npx -y alibabacloud-devops-mcp-server');
    expect(html).toContain('mcp__yunxiao__list_projects');
    expect(html).toContain('列出项目');
    expect(html).toContain('yunxiao-mcp v1.0.0');
    expect(html).toContain('协议 2024-11-05');
    expect(html).toContain('自动批准：关');
    expect(html).toContain('data-action="toggle-mcp"');
    expect(html).toContain('data-action="toggle-mcp-auto-approve"');
    expect(html).toContain('data-action="reconnect-mcp"');
    expect(html).toContain('data-action="edit-mcp"');
    expect(html).toContain('data-action="remove-mcp"');
    expect(html).toContain('data-mcp-id="yunxiao"');
    expect(html).toContain('远程服务');
    expect(html).toContain('https://example.com/mcp');
    expect(html).toContain('连接失败');
    expect(html).toContain('连接超时');
    expect(html).toContain('自动批准：开');
    expect(html).not.toContain('local-secret-value');
  });
});

# CLAUDE.md

本文件为 Claude Code 在本仓库工作时的开发说明。

## 仓库结构

- Git 根目录是 `sylvie-deskbuddy/`；**业务代码全部位于 `deskbuddy-monorepo/`**，不要在仓根直接新建 apps/packages。
- 仓根：
  - `docs/`：产品功能清单、技术栈与目录结构规范、MVP 任务拆分、编辑器设计、截图（`docs/screenshots/`）与赞助二维码；`docs/README.md` 为文档索引；
  - `README.md`、`CLAUDE.md`、`LICENSE`、`.gitignore`、`manage.ps1`（仓根本地运维脚本：status / install / dev / slides / build / make / test / lint / typecheck / check / e2e / open / logs / backup / clean / help，备份输出到已忽略的 `backups/`；`slides` 在新窗口启动 Slidev 演示，默认 <http://localhost:3030>）。
- `deskbuddy-monorepo/`（pnpm workspace + Turborepo）：
  - `apps/desktop`：Electron Forge 8 + Vite 8 + React 19 + Phaser 4 桌面端（宠物窗 / 聊天窗 / 设置窗）；
  - `apps/editor`：Next.js 16 独立「素材与演出编辑器」（默认 <http://localhost:5180>），不进入桌面运行时；
  - `demos/slidev`：Slidev 产品演示幻灯片（5 页，`slides.md` + `public/screenshots/`），不属于桌面运行时；
  - `apps/desktop/config/`：内置演出配置（`performance-pool.json`、`line-templates.json`、`performance/tuning.json`），也是编辑器导出的目标路径；`config/demo-model/` 为示例角色模型包（`model.json` + 5 张占位 PNG，由 `scripts/generate-demo-model.mjs` 生成）；
  - `apps/desktop/assets/`：应用图标与托盘图标；`apps/desktop/scripts/`：`e2e-smoke.mjs`、`generate-icons.mjs`、`generate-demo-model.mjs`；
  - `packages/types`：跨层共享类型契约（插件、会话、事件、角色状态、心情、关系、演出、记忆、设置、IPC、图集、角色模型包、MCP 服务器配置与状态）；
  - `packages/core`：**纯领域逻辑**（可被编辑器复用）：状态机、心情、关系、演出编排、配置校验与解析、路径安全、文件过滤、设置归一化、MCP 服务器配置归一化/补丁合并/工具名分配；
  - `packages/agent-host`：Agent Harness：插件注册表、工具路由、上下文装配、系统提示词、会话轨迹与确认管理；
  - `packages/llm`：OpenAI 兼容 Chat Completions 客户端（流式解析、Function Calling、统一错误）；
  - `packages/memory`：本地记忆：条目模型、分类、规则召回、人格装配与写入/遗忘规则；
  - `packages/mcp`：MCP 客户端（JSON-RPC 2.0；stdio 子进程换行 JSON 与 Streamable HTTP/SSE；`initialize` → `tools/list` 分页 → `tools/call`、通知与统一错误映射）；
  - `packages/parser`：文档解析（txt/markdown/pdf/docx/xlsx/csv/pptx）；
  - `packages/speech`：语音抽象（ASR/TTS 接口、浏览器 Web Speech 实现、DeepSeek 云端 TTS/ASR 提供方、mock 提供方、SpeechController）；
  - `packages/storage`：本地存储适配（设置、API Key 加密、会话、轨迹、记忆、笔记、待办、定时任务、MCP 服务器配置、日志、演出配置读取）；
  - `packages/phaser`：Phaser 角色表现层（PetGame、PetScene、PetController、演出运行时、占位场景、场景工具）；
  - `packages/react`：React 基础组件（气泡、聊天面板、工具卡片、弹窗、设置表单与 11 个设置分区、主题样式）；
  - `packages/tsconfig` / `packages/eslint-config`：共享 TS 与 ESLint 平面配置；
  - `plugins/file-search`：授权目录内搜索、浏览、打开文件/文件夹；
  - `plugins/document-summary`：读取文档、上传前确认、经宿主模型生成摘要；
  - `plugins/note`：本地 Markdown 笔记；
  - `plugins/todo`：本地待办；
  - `plugins/pet-expression`：角色状态/情绪/动作建议（经宿主校验后驱动表现层）；
  - `plugins/memory`：记忆工具 `remember_fact` / `recall_memory` / `forget_memory` / `list_memories`；
  - `plugins/web-search`：联网搜索 `web_search`（必应 RSS / 可选 SearXNG，免密钥）与网页读取 `fetch_url`（HTML 正文提取、SSRF 防护、大小/重定向限制、隐私模式拒绝）；
  - `plugins/scheduler`：定时任务 `create_schedule` / `list_schedules` / `cancel_schedule`（提醒或自动对话，经宿主 `services.scheduler` 校验并持久化）。

## 常用命令

以下命令在 `deskbuddy-monorepo/` 下执行：

```bash
pnpm install
pnpm dev                 # 启动桌面端（electron-forge start）
pnpm dev:editor          # 启动编辑器 Next.js dev（端口 5180）
pnpm dev:slides          # 启动 Slidev 产品演示（demos/slidev）
pnpm typecheck           # 全仓 tsc --noEmit（turbo）
pnpm test                # 全仓 vitest（turbo）
pnpm lint                # 全仓 ESLint（--max-warnings 0）
pnpm build               # turbo build：desktop package + editor next build
pnpm build:desktop       # electron-forge package → apps/desktop/out/Sylvie DeskBuddy-win32-x64
pnpm build:editor        # 编辑器生产构建
pnpm build:slides        # Slidev 演示静态构建（demos/slidev/dist）
pnpm test:e2e            # Electron Playwright 冒烟（mock LLM，需先打包）
pnpm make                # NSIS 中文安装包
pnpm clean               # turbo clean
pnpm format              # prettier --write
```

- `pnpm test:e2e` 默认在 `apps/desktop/out/` 查找打包产物；可用 `DESKBUDDY_E2E_EXE`、`DESKBUDDY_E2E_NO_RETRY=1`、`DESKBUDDY_E2E_KEEP_TMP=1` 覆盖。截图输出到 `apps/desktop/out/e2e-screenshots/`（已在 `.gitignore` 忽略）。
- 直接运行某个包测试：`pnpm --filter @deskbuddy/core test` 等；`apps/desktop` 自身无单元测试（`vitest run --passWithNoTests`）。
- 仓根 `manage.ps1`（需 PowerShell 7+，在 `sylvie-deskbuddy/` 下执行 `pwsh ./manage.ps1 <Action>`）封装同样的 pnpm 操作：`-Target desktop|editor|all` 过滤目标，`-Force` 用于 build 忽略缓存 / clean 跳过确认，`e2e` 支持 `-NoBuild`、`-KeepTmp`、`-NoRetry`、`-Exe <path>`（分别映射 `DESKBUDDY_E2E_*`），`backup` 默认排除 `config/api-key.enc`（`-IncludeSecrets` 才包含），`status` / `logs` / `backup` 可用 `-UserData <dir>` 或 `DESKBUDDY_USER_DATA` 覆盖用户数据目录。
- 编辑器需要复用 `@deskbuddy/core` 的纯规则，依赖其源码直出（`exports` 指向 `src/index.ts`），`apps/editor/next.config.ts` 已配置 `transpilePackages: ['@deskbuddy/types', '@deskbuddy/core']`。

## 分层与数据流

**进程边界（`docs/技术栈与目录结构规范-v1.md` 第 4 章）**：
- 主进程 `apps/desktop/src/main`：窗口（宠物窗 / 聊天窗 / 设置窗）、托盘、全局快捷键、窗口位置持久化、设置与加密存储、LLM 客户端、AgentHost、插件执行、文件系统与确认流程、演出配置与图集读取；
- Preload `apps/desktop/src/preload/index.ts`：通过 `contextBridge` 暴露 `window.deskBuddy`（`platform` / `versions` / `agent` / `memory` / `settings` / `fs` / `pet` / `speech` / `schedule` / `mcp`），不暴露 Node API；
- 渲染进程 `apps/desktop/src/renderer`：同一 Vite 入口按 `?window=pet|chat|settings` 渲染对应窗口（`renderer.tsx`），`PetWindow` / `ChatWindow` / `SettingsWindow` + Zustand stores（`stores/{chatStore,bubbleStore,confirmStore}.ts`）+ `components/GlobalConfirmDialog.tsx`；
- 插件（`plugins/*`）：只依赖 `types` / `core`（及必要的 `storage` / `parser`），不直接接触 Electron；由主进程注入 `PluginContext`、文件系统与模型能力。

**IPC**（通道常量在 `apps/desktop/src/main/channels.ts`，契约在 `packages/types/src/ipc.ts`）：
- `agent:chat-start` / `agent:chat-cancel` / `agent:stream-event` / `agent:invoke-tool` / `agent:get-plugins` / `agent:set-plugin-enabled` / `agent:get-plugin-settings` / `agent:save-plugin-settings` / `agent:get-sessions` / `agent:create-session` / `agent:delete-session` / `agent:get-session` / `agent:confirm` / `agent:confirm-request` / `agent:confirm-resolved` / `agent:get-trace` / `agent:get-performance-config` / `agent:reload-performance-config` / `agent:get-atlas-assets`；
- `performance:config`、`pet:*`（流式推送 `pet:agent-event` / `pet:state-change` / `pet:mood-change` / `pet:bond-change` / `pet:reminder`，窗口操作 `pet:set-always-on-top` / `set-mouse-passthrough` / `move-by` / `open-settings` / `hide-window` / `show-window` / `minimize-window` / `report-mood` / `toggle-chat` / `show-chat` / `trigger-voice` / `voice-hotkey`）；
- `schedule:*`（list/create/update/remove/run-now/changed）、`chat:run-prompt`（定时任务触发自动对话时由主进程发送到聊天窗）；
- `mcp:*`（list/create/update/remove/reconnect/changed，`mcp:changed` 仅发送到设置窗）；
- `memory:*`（list/save/forget/clear/get-bond/save-bond）、`settings:get` / `settings:save` / `settings:updated`、`fs:*`（pick-directory/get-quick-authorize-dirs/list-directory/search-files/open-file/open-folder）、`speech:synthesize` / `speech:transcribe`（主进程调用 DeepSeek `/v1/tools/tts`、`/v1/tools/asr`，返回 `SpeechServiceResult<T>`，API Key 仅留在主进程）。
- `ipc.ts` 的 `handle/on` 包装会校验 `event.senderFrame.url`（仅信任打包/开发渲染入口），不受信任的 invoke 抛 `untrusted sender`。

**状态流**：
- 主进程 `Services`（`apps/desktop/src/main/services.ts`）持有 `LocalStorage`、插件注册表、`AgentHost`、`MockLlmClient`（仅 `DESKBUDDY_E2E_MOCK_LLM=1`）或 `OpenAICompatibleClient`，向发起窗口发送带 `requestId` 的 `AgentStreamEnvelope` 流式事件；
- 流式事件 `AgentStreamEvent`：文本增量、`phase`（阶段信号）、`tool_call` / `tool_result`、`confirm`、`done`、`error`；阶段信号同时推送到宠物窗驱动演出；
- `PetWindow` 订阅 `pet.onAgentEvent` / `onStateChange` / `onMoodChange` / `onBondChange`，把事件交给 `@deskbuddy/phaser` 的 `PerformanceRuntime`；气泡由 React 覆盖层渲染，角色本体由 Phaser canvas 绘制；
- `SettingsWindow` 保存后主进程广播 `settings:updated`，宠物窗/聊天窗据此热更新缩放、透明度、置顶、语音等设置并实时应用。

**单向状态流（技术规范 9.1）**：底座 → 阶段信号 → 表演层；React 不得 import Phaser / 场景，Phaser 不得承载业务逻辑；随机性只作用于表演层候选抽取，不改变任务结果、不跳过确认、不影响底座决策。

## 核心模块

### `packages/core`（纯领域逻辑，零 Electron/Node 依赖）

- `stateMachine.ts` / `eventBus.ts`：角色状态机与事件总线；
- `character/*`：角色模型包契约校验与上限（`modelValidation.ts`、`limits.ts`）、关键形与 mesh warp/rotation 变形器求值（`keyform.ts`、`pose.ts`）、参数混合/动作/表情/口型/物理与纯逻辑运行时（`characterRuntime.ts`、`motionMixer.ts`、`expressionMixer.ts`、`mouth.ts`、`physics.ts`、`standardParameters.ts`）；`actionCatalog.ts` 合并内置 26 动作与模型 Motion 动作，供演出校验、工具与系统提示词复用；
- `moodModel.ts` / `bondModel.ts`：内在心情（喜怒哀乐 + 强度、惯性、衰减平复）与长期关系/熟悉度阶段（陌生 → 熟悉 → 信赖 → 亲近）；
- `performancePool.ts` / `lineBank.ts` / `assetFallback.ts` / `mapping.ts`：候选池筛选与加权抽取（事件 × 心情 × 关系阶段、冷却去重、优先级）、台词模板渲染（占位符 `{name}` `{count}` `{query}` `{fileName}`，`KNOWN_PLACEHOLDERS`）、素材回退链（默认 `{kind}:{mood}:{name}` → `{kind}:neutral:{name}` → `{kind}:idle`）、动作/情绪/特效映射；
- `performanceDirector.ts`：演出段落导演（阶段节拍、优先级抢占/中断、台词延迟、收尾回落）；
- `commandIntent.ts`：`detectPerformanceCommand` 识别表演短指令（跳舞/唱歌/转圈/比心/挥手/拍手/跳一下/庆祝/睡觉/伸懒腰/鞠躬/点头/思考/害羞/生气/哭/吃东西/敬礼/打喷嚏/摆造型/翻跟头/指向/眨眼等 23 类动作与通用「表演/露一手」，含任务关键词与否定词排除，返回动作/情绪/特效/台词）；
- `schedule.ts`：定时任务纯规则（`normalizeScheduleInput` 校验 title/prompt/mode/kind 与 once/interval/daily/weekly 字段、`mergeSchedulePatch` 合并补丁并支持切换规则、`computeNextRun` 对齐计算下次触发时间、`describeSchedule` 中文描述、`normalizeStoredScheduleItem` 容错反序列化、`parseTimeOfDay` / `formatTimeOfDay` / `formatScheduleTimestamp` 与 `SCHEDULE_LIMITS` 上限）；
- `ambient.ts`：待机主动演出与点击回应素材池（`pickAmbientPerformance` 按心情/关系阶段/时段/最近去重加权抽取 40 条待机演出；`pickClickResponse` 按关系阶段抽取 17 条点击回应，部分附带动作）；
- `speechText.ts`：`stripTextForSpeech`（清洗 Markdown/代码块/链接并按句截断，用于聊天回复朗读）、`bubbleDurationForText`（按文本长度估算气泡展示时长）与朗读进度工具 `estimateSpeechDurationMs`（按文本、标点停顿与语速估算播报时长）、`mapSpeechProgressToRevealChars` / `mapSpokenToRevealChars`（将播报进度/已读字符数映射为气泡显示字符数）；
- `configValidation.ts` / `schemaValidator.ts`：演出配置（候选池/台词模板/调参/图集）校验与归一化、`loadPerformanceConfig`、`mergePerformanceTuning`；
- `settings.ts`：`createDefaultAppSettings`、`normalizeAppSettings`、`cloneAppSettings`、`toPublicSettings`（剥离 `apiKey`）；主进程 `Services` 内另有 `normalizeWithApiKey` 合并加密存储的密钥；
- `authorizedDirs.ts` / `pathGuard.ts` / `fileFilters.ts`：授权目录去重与包含裁剪（保留 AppData 等隐藏/系统路径特例根）、授权目录白名单、真实路径与隐藏/系统路径校验、文件名过滤；
- `constants.ts`：`LIMITS`（`fileSearchLimit: 20`、`memoryInjectCount: 5`、`memoryInjectChars: 800`、`historyKeepCount: 20`、`maxRequestChars: 20000`、`memoryMaxEntries: 200`、`documentMaxChars: 20000`、`traceReadLimit: 2000`）、`DEFAULT_MODEL_CONFIG`（`provider: 'openai-compatible'`、`baseUrl: 'https://api.deepseek.com/v1'`、`model: 'deepseek-chat'`、`temperature: 0.7`、`maxOutputTokens: 2048`）、`DEFAULT_PET_DISPLAY`、`DEFAULT_PERSONALITY`、`DEFAULT_SPEECH`；
- `guards.ts` / `errors.ts` / `id.ts` / `text.ts` / `defaults/*`：通用守卫、`BuddyError`/错误码、ID、文本工具、内置默认候选池与台词。

### `packages/agent-host`

- `registry.ts`：`PluginRegistry`，校验插件清单与权限，按设置过滤启用的工具，生成模型可见工具列表；
- `host.ts`：`AgentHost.runChat` 驱动多轮流式对话与工具调用（默认 `maxToolSteps = 5`），装配系统提示词（人格 + 记忆召回 + 工具说明）、会话历史裁剪、工具结果截断（12000 字符）、阶段信号回调 `onPetHint`；表演短指令经 `detectPerformanceCommand` 本地直出（不调模型/不召回记忆）：发出 `perform` 与台词 `chunk`/`done`，随后 `onPetHint` 携带动作与情绪；系统提示词引导模型在用户要求表演动作时调用 `set_pet_state`；
- 隐私与安全：`privacyMode` 时从工具列表过滤并拒绝 `recall_memory` / `list_memories`（`PERMISSION_DENIED`）；插件上下文使用 `toPublicSettings`；`sanitizeResultForOutput` 递归脱敏工具结果/错误/消息；`logSavingEnabled === false` 时不写插件调用日志（轨迹仍保留）；
- `confirm.ts`：`ConfirmManager` 管理危险操作确认（`resolve` / `abort` / `denyAll` / 重复 ID / 回调异常均会结算），`onConfirmSettled` 回调用于清理与广播 `agent:confirm-resolved`；
- `trace.ts` / `systemPrompt.ts`：JSONL 轨迹（脱敏、摘要、截断）与系统提示词装配。

### `packages/llm`

- `OpenAICompatibleClient`：OpenAI 兼容 `/chat/completions`，SSE 流式解析（`sse.ts`）、文本与 reasoning 增量、增量聚合 Function Calling 工具调用、`AbortSignal` 取消、超时与统一错误（`errors.ts`）、`baseUrl` 归一化（`url.ts`）；
- 默认模型配置见 `DEFAULT_MODEL_CONFIG`（DeepSeek 地址与 `deepseek-chat`）；模型列表由设置页或直接请求 `/models` 获取。

### `packages/memory`

- `LocalMemoryService`：`personality`（只读人格设定）、`preference`、`fact` 三类条目，分类校验、写入/遗忘/清空、规则召回（`recall.ts`）与人格装配（`personality.ts`），跨会话持久化到 `memory/entries.json`；熟悉度/关系阶段持久化到 `memory/bond.json`。

### `packages/parser`

- 统一解析结果 `ParsedDocument`：txt / markdown / pdf（unpdf + pdfjs-dist）/ docx / xlsx / csv / pptx；`zipUtils.ts` 处理 OOXML 压缩包；超限或损坏返回统一错误。

### `packages/speech`

- `AsrProvider` / `TtsProvider` 契约与 `SpeechController`（生命周期、状态机、错误映射）；
- `BrowserSpeechRecognitionAsrProvider`（Web Speech `SpeechRecognition` / `webkitSpeechRecognition`）、`WebSpeechTts`（`speechSynthesis`）、`MockAsrProvider` / `MockTtsProvider`（测试与无麦克风降级）；
- `deepseek.ts`：DeepSeek 语音接口客户端——`synthesizeDeepSeekSpeech`（`POST /v1/tools/tts`，`voice_id` `stella`/`tide`、`format: 'wav'`、`filter_markdown`，≤10000 字符/≤64 KiB，校验 WAV 头）与 `transcribeDeepSeekSpeech`（`POST /v1/tools/asr`，multipart `file`，≤8 MiB，返回 `{ text, duration_ms, request_id }`）；`buildDeepSeekToolsUrl` 兼容 `https://api.deepseek.com` 与带 `/v1`、`/tools` 后缀的地址；HTTP/超时/网络错误按统一 `AppError` 分类；
- `deepseekTts.ts` / `deepseekAsr.ts`：`DeepSeekTtsProvider`（经注入的 `synthesize` 合成 WAV，`URL.createObjectURL` + `HTMLAudioElement` 播放、本地音量、取消/过期令牌保护；订阅 `timeupdate` 将 `currentTime/duration` 换算为估算 `boundary` 事件驱动气泡逐字显示，停止时移除监听）与 `DeepSeekAsrProvider`（经注入的 `recorder` 录音、`transcribe` 整段转写、取消会话号丢弃过期结果，`mapRecorderError` 映射麦克风权限/占用/中断错误）；默认语音提供方仍为 `web-speech`，`asrProvider` 可为 `web-speech` / `deepseek` / `mock`，`ttsProvider` 可为 `web-speech` / `deepseek`；
- 桌面端 `renderer/lib/speech.ts`：环境能力探测（`readSpeechAvailability().ui.deepseek`）、`SettingsAwareTtsProvider` / `SettingsAwareAsrProvider` 按当前设置路由到系统语音或 DeepSeek（经 preload `speech.synthesize` / `speech.transcribe`）；`renderer/lib/audioRecorder.ts` 的 `PcmWavRecorder` 用 Web Audio 采集麦克风、重采样到 16 kHz 单声道并编码 16 位 PCM WAV（单次最长 120 秒）。

### `packages/storage`

- `LocalStorage` 以 userData 为根（`DESKBUDDY_USER_DATA` 可覆盖）；`fsUtils.ts` 原子写入与损坏容错；`pathUtils.ts` 路径与文件名清洗；`guards.ts`；
- 负责设置（含 `authorized-dirs.json` 合并）、API Key 加密存取、会话 CRUD、轨迹追加、记忆/笔记/待办、插件调用日志与演出配置读取。

### `packages/phaser`

- `characterModelRuntime.ts`：`CharacterModelRuntime` 用 Phaser 4.3 `Mesh2D` 渲染模型分层网格（zIndex→depth、opacity、normal/add/multiply/screen 混合、`flipV` 默认 true、要求 WebGL 渲染器），创建/释放 dataURL 纹理，驱动 `CharacterModelRuntimeCore` 参数求值；
- `petGame.ts`：`createPetGame({ parent, scale, placeholderOnly, atlas, characterModel })` 创建 Phaser 4 游戏并返回句柄（销毁/更新方法）；
- `petScene.ts`：程序化占位角色（`placeholderScene.ts` / `sceneUtils.ts`）、图集渲染与角色模型渲染（模型校验/图片加载/运行时初始化失败时清理模型运行时并回退程序化角色，保留待播动作与说话口型循环）；图集含 idle 动画时优先播放并隐藏占位角色，缺失或失败回退程序化角色；非 idle 动作播完后回到 idle；`lowFrequency` 待机时放慢动画并拉长提示间隔；程序化动作涵盖 idle/眨眼/点头/挥手/指向/搜索/庆祝/等待确认/跳舞/唱歌/拍手/思考/害羞/生气/哭/吃东西/敬礼/打喷嚏/摆造型/翻跟头/跳跃/转圈/比心/睡觉/伸懒腰/鞠躬；`sceneUtils.ts` 别名表支持 cheers/party→celebrate、dancing→dance、jumping→jump、spinning→spin、love→heart、sleepy→sleep、yawn→stretch、thanks→bow、singing→sing、clapping→clap、flip→backflip 等；说话口型：`setSpeaking(true)` 启动多档开合帧循环（`SPEAKING_MOUTH_FRAMES` 8 帧，每帧不同开合度与时长），经 `PlaceholderCharacter.setMouthOpenness(0..1)` 覆盖情绪嘴型（开心/兴奋表情下也会张嘴），`setSpeaking(false)` 归零并清理定时器，重复 `setSpeaking(true)` 不重建计时器；`getCharacterModelDebugState()` 返回模型状态/网格数/当前动作/参数快照/错误与最近特效，供调试与 E2E 采样；
- `petController.ts`：动作/表情切换与素材回退；订阅 `pet:perform` 直接表演（清空脚本与定时器、设置情绪、播放特效与动作，支持 `durationMs` 与动作别名）；无可用候选的阶段空回落（`fallback-*` 的 idle 动作）只保留表情/特效/台词节拍，不打断正在播放的模型自定义动作；
- `performanceRuntime.ts`：把 `@deskbuddy/core` 的演出导演接到 Phaser 场景与 React 回调（阶段节拍、气泡台词、情绪/关系更新）。

### `packages/react`

- 组件：`bubbles.tsx`（气泡；`isBubbleAutoExpirable` 判定自动过期，`streaming`、`pinned` 或 `revealing` 的气泡不自动消失，解除 `pinned` 后按 `durationMs` 重新计时；`resolveBubbleDisplayText` 在 `revealing` 时只展示前 `revealChars` 个字符并显示打字光标，文本增长/流式/逐字时通过 ref 自动滚动到底部，`pinned`/`revealing` 字段来自 `BubbleMessage`）、`ChatPanel.tsx`（聊天面板：空内容未聚焦且未聆听时输入区收起为紧凑单行胶囊 `.db-chat__composer--compact`，聚焦/输入/聆听时展开；自动增高输入框、IME 组词/修饰键回车保护、仅停留底部时自动滚动并显示「回到底部」、Esc 清空或收起、发送后收起输入条、空状态与输入区快捷指令 `quickActions`/`onQuickAction`）、`cards.tsx`（工具结果卡片）、`dialogs.tsx`（确认弹窗）、`toolbar.tsx`、`icons.tsx`；
- 设置：`settings/SettingsPanel.tsx` 与 `shared.ts`、`basicSections.tsx`、`ScheduleSection.tsx`、`McpSection.tsx` 等，11 个页签：通用（快捷键、开机自启动、待机低频 5000–600000ms）、模型、语音（ASR/TTS 开关、朗读聊天回复 `speakChatReplies`、待机主动搭话与小动作 `idleChatterEnabled` 开关与提供方、全局语音输入快捷键 `voiceShortcut` 默认 `Alt+V` 留空禁用、DeepSeek 音色 `stella`/`tide`、过滤 Markdown、可选语音 Base URL、系统语音语速/音调/音量/音色；DeepSeek 模式下按可用性与 API Key 显示提示）、人格、角色（置顶、缩放 0.5–2、透明度 0.2–1、气泡开关与透明度）、隐私（隐私模式、上传确认、本地日志开关 `logSavingEnabled` 默认开启）、授权目录（支持一键放开主进程枚举的可用盘符根/主目录，立即合并保存，隐藏与系统目录仍被拦截）、插件、定时任务（新建表单：标题、提示词、模式提醒/自动对话、规则一次性/间隔分钟/每日/每周 + 星期选择；任务列表展示规则、启停状态、下次触发、上次结果，支持立即运行/暂停启用/删除）、MCP 接入（服务器新建/编辑/启停/自动批准/重连/删除；stdio 命令/参数/环境变量/工作目录或 Streamable HTTP URL/请求头；状态徽标、连接错误与工具列表；「阿里云云效（预设）」仅预填 `npx -y alibabacloud-devops-mcp-server` 与空的 `YUNXIAO_ACCESS_TOKEN=`，不内置令牌）、记忆（仅偏好/事实可编辑，人格统一在「人格」页签维护并提供跳转）；导出 `normalizePetDisplay`、`mergePetDisplay`、`normalizePrivacySettings`、`mergePrivacySettings`、`mergeAuthorizedDirs`、`buildSaveSettingsRequest` 等纯函数；导出 `normalizePetDisplay`、`mergePetDisplay`、`normalizePrivacySettings`、`mergePrivacySettings`、`mergeAuthorizedDirs`、`buildSaveSettingsRequest` 等纯函数；
- 样式：`styles.css`（通用主题）。

### `plugins/*`

| 插件 | 工具 | 说明 |
| --- | --- | --- |
| `file-search` | `search_files` / `list_directory` / `open_file` / `open_folder` | 仅在授权目录内操作；搜索前裁剪重叠根并按根公平分配扫描预算；结果卡片 `file-list` / `directory-list` / `file-open`；路径经真实路径与隐藏/系统路径复核 |
| `document-summary` | `read_document` / `summarize_document` | 读取文档（txt/md/pdf/docx/xlsx/csv/pptx）；上传前需用户确认（`privacy.uploadDocumentConfirmed`）；`summarize_document` 走宿主 `services.summarize` 调用当前模型；隐私模式拒绝 |
| `note` | `create_note` / `list_notes` | 写入 `notes/*.md`，文件名清洗与重名去重 |
| `todo` | `create_todo` / `list_todos` / `complete_todo` / `delete_todo` | 读写 `todo/items.json` |
| `pet-expression` | `set_pet_state` | 提交状态/情绪/动作建议，宿主校验后驱动表现层（不直接改变任务结果） |
| `memory` | `remember_fact` / `recall_memory` / `forget_memory` / `list_memories` | `personality` 只读；隐私模式下拒绝召回/列举 |
| `web-search` | `web_search` / `fetch_url` | 默认必应 RSS（免密钥，可选 SearXNG JSON）；网页读取仅 http/https、拒绝本机/内网与重定向到内网地址、限制 2MB 与正文字符数；插件设置可配提供方/地区/条数/超时/SearXNG 地址；隐私模式拒绝；结果卡片 `web-search` / `web-page` |
| `scheduler` | `create_schedule` / `list_schedules` / `cancel_schedule` | 经宿主 `services.scheduler` 创建/列举/取消本地定时任务；支持一次性、间隔分钟、每日、每周（HH:mm 本地时间）；模式 `reminder`（宠物窗气泡提醒）或 `agent`（向聊天窗发送提示词自动对话）；`create_schedule` 需用户确认；结果卡片 `schedule` / `schedule-list` |

### `apps/desktop`

- `src/main/index.ts`：应用启动入口（`DESKBUDDY_USER_DATA` 覆盖需在单实例锁前生效；E2E 禁用 GPU 开关 `DESKBUDDY_E2E_DISABLE_GPU=1`）；
- `src/main/windows.ts`：`WindowManager` 管理宠物窗（无边框透明、置顶、穿透、拖拽）、聊天窗、设置窗、确认弹窗与窗口间广播；`triggerVoiceShortcut()` 拉起并聚焦聊天窗后经 `pet:voice-hotkey` 通知语音输入（首次打开/未就绪时暂存并于就绪后延迟 220ms 补发）；`windowState.ts` 持久化位置到 `userData/window-state.json`；
- `src/main/tray.ts`：托盘菜单（显示/隐藏、打开聊天、设置、退出）；
- `src/main/shortcut.ts`：`ShortcutManager` 注册全局快捷键，`apply(chat, voice)` 同时管理切换聊天窗（`settings.pet.shortcut`）与语音输入（`settings.speech.voiceShortcut`，默认 `Alt+V`，留空禁用，相同则跳过语音），注册失败仅警告；`paths.ts` 中 `DEFAULT_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+D'`，`resolveVoiceShortcutAccelerator` 解析语音快捷键；
- `src/main/security.ts`：CSP、导航/新窗口拦截、渲染入口信任策略；
- `src/main/characterModel.ts` / `characterModelLoader.ts`：读取并校验角色模型包，目录优先级 `DESKBUDDY_MODEL_DIR` → `userData/models` → 打包 `resourcesPath/config/models` → 开发 `config/models` → cwd → `apps/desktop/config/models`；校验/读图失败返回 `status: 'invalid'`（`document: null` + errors），供 `agent:get-character-model` / `agent:reload-character-model` 与 `character:model-updated` 广播使用；
- `src/main/atlasAssets.ts`：读取并校验图集，供 `agent:get-atlas-assets` 返回 `AtlasAssetsPayload`（含 image data URL、`loadedFrom`、errors/warnings）；目录优先级：`DESKBUDDY_ATLAS_DIR` → `userData/atlases`（含 `atlas.json`）→ 打包 `resourcesPath/atlases` → 开发 `app.getAppPath()/src/renderer/phaser/assets/atlases`；校验用 `validateAtlasDocument` + `validateAtlasAgainstConfig`，图片需在目录内且 ≤20MB；配置重载/调参变更后清缓存；
- `src/main/ipc.ts`：所有 IPC handler（sender 校验、pendingConfirms、记住上传确认后持久化并广播设置）；
- `src/main/services.ts`：`Services`（设置/记忆/文件/插件/会话/摘要/导出图集/确认/演出配置/日志/DeepSeek 语音合成与转写）；`getQuickAuthorizeDirs` 委托 `quickAuthorize.ts` 枚举一键放开授权候选；`saveMemory` 拒绝写入人格设定（分类、`allowPersonalityWrite` 与固定 ID）；`synthesizeSpeech` / `transcribeSpeech` 使用加密存储的 API Key 与 `resolveSpeechBaseUrl()`（`settings.speech.speechBaseUrl` 优先，留空沿用 `settings.model.baseUrl`）；`applyAutoLaunch` 用 `app.setLoginItemSettings`；插件调用日志按 `logSavingEnabled` 控制；演出配置与授权目录等业务逻辑在此编排；
- `src/main/mockLlm.ts`：E2E 专用 mock LLM（`DESKBUDDY_E2E_MOCK_LLM=1`，`DESKBUDDY_E2E_SEARCH_ROOT` 指定搜索根，`DESKBUDDY_E2E_NO_OPEN=1` 禁止外部打开，`DESKBUDDY_E2E_DEVTOOLS=1` 打开 DevTools）；
- `src/preload/index.ts`：`window.deskBuddy` 完整 API；
- `src/renderer/windows/pet/PetWindow.tsx`：宠物窗（工具栏、气泡、确认条、Phaser 容器；订阅 `pet.onReminder` 显示「提醒：…」气泡并朗读、挥手+开心+sparkle；并行拉取演出配置/设置/关系/图集，图集缺失或校验失败时回退占位角色；聊天回复流式显示在宠物气泡中并在完成后朗读——开启 TTS 且 `speakChatReplies !== false` 时宠物气泡先显示「正在思考…」占位，回复完成后转为 `revealing` 跟随语音逐字显示，聊天窗仍实时流式展示，关闭朗读时保持流式显示；处理 `perform` 事件与携带动作的 `phase` 直接驱动动作，性能短指令的 `perform` + `chunk` + `done` 合并为 done 后生成气泡；点击回应按关系阶段抽取台词与动作；按设置定时触发待机主动台词/小动作，忙碌/确认弹窗/聊天窗打开/刚交互时自动延后；欢迎语附带挥手与朗读；`speakSafely` 在朗读前将气泡 `pinned: true` 使其在播报期间不自动消失，并在可逐字显示时启动 `BubbleRevealSession`：等待语音开始时显示「…」，`onStart` 后按估算时长每 50ms 推进，收到真实 `onBoundary`（Web Speech 真实边界 / DeepSeek `timeupdate` 估算边界）后改为从真实进度按实测每字时长平滑插值、真实进度落后时暂停等待追上，`onEnd`/`onError`/被抢占/`handle.finished` 时补全全文并解除 `pinned` 按 `speechLingerMs` 重新计时；气泡文本超出最大高度时内部滚动到底部（用户上翻后暂停跟随，回到底部附近恢复）；语音状态经 `speech.onStateChange` → `petBus.emit('pet:speaking')` 驱动嘴型；工具栏麦克风调用 `pet.triggerVoice()` 唤起对话窗语音输入）；
- `src/renderer/windows/chat/ChatWindow.tsx`：聊天窗（会话列表/新建/删除、流式消息、工具卡片、确认弹窗、语音输入 ASR 与状态展示；按 `speech.asrProvider` 路由，DeepSeek 转写期间显示「正在转写语音…」；快捷指令：跳个舞/唱首歌/转个圈/比个心/挥挥手/拍拍手/害羞一下/摆个pose/伸个懒腰/夸夸我；语音交互：点击麦克风录音后回填输入框；窗口内长按 Alt 240ms 开始说话、松开发送（期间按其他键/失焦/Esc 取消，输入法组词时不触发）；订阅 `pet.onVoiceHotkey` 响应全局快捷键或宠物窗麦克风（点击开始、再按结束，自动发送；流式生成中或加载中则回填输入框并 toast）；订阅 `agent.onRunPrompt` 接收定时任务自动对话（流式生成中提示稍后重试）；Web Speech 静音自然结束后同样按模式自动发送；`deliverRef`/`startVoiceRef`/`stopVoiceRef`/`cancelVoiceRef` 保持事件回调读取最新状态）；TTS 统一由宠物窗播报（含回复朗读），避免双声；
- `src/main/mcp.ts`：`McpService`（零 Electron 依赖，可单测）：读写 `mcp/servers.json`、最多 20 个服务器；逐个创建 `@deskbuddy/mcp` 客户端并在后台连接（不阻塞启动），失败记 `error` 状态并注销对应插件；为每个启用服务器动态注册插件 `mcp-<serverId>`（manifest 名称 `MCP · <name>`、权限 `network:custom`、卡片 `mcp-result`），工具暴露名 `mcp__<serverId>__<sanitized>`、描述前缀 `[MCP:<name>] `，每服最多 64 个工具（按 `tools/list` 顺序截断）；默认 `requiresConfirmation: !autoApprove`，调用前确认；工具调用经 `client.callTool`（默认超时 60s、可随 `timeoutMs` 配置、支持取消与远程 `isError`），返回 `mcp-result` 卡片（含 serverName/tool/text 等）；隐私模式拒绝（`PERMISSION_DENIED`），未连接/超时/取消/进程退出按统一错误码返回；处理 `notifications/tools/list_changed` 刷新工具与 `onClose` 自动转错误状态；`stop()` 关闭子进程/会话并注销插件；
- `src/main/scheduler.ts`：`SchedulerService`（零 Electron 依赖，可单测）：从 `schedules/items.json` 加载并校正（过期未触发的一次性任务停用并记录错误、重复任务重算 `nextRunAt`、丢弃非法条目），每 15 秒轮询 `tick(now)` 触发到点任务（单次最多 10 个），串行队列处理 create/update/remove/runNow，上限 50 条，写回存储并广播变更；`reminder` 经 `pet:reminder` 推送宠物窗气泡+朗读+动作，`agent` 经 `windows.runScheduledPrompt` 拉起聊天窗并发送 `chat:run-prompt`（聊天窗忙碌时 toast 提示跳过）；记录 `lastRunAt`/`lastStatus`/`lastError`/`lastMessage`，一次性任务执行后自动停用；
- `src/renderer/windows/settings/SettingsWindow.tsx`：设置窗（加载并订阅定时任务列表与 MCP 服务器列表，提供创建/更新/暂停/删除/立即运行与 MCP 创建/更新/删除/重连回调及 toast）；
- `src/renderer/lib/performance.ts`：`isValidAtlasPayload`、`atlasPayloadSignature`（FNV-1a，用于判断是否需重建 Phaser 场景）；
- `src/renderer/lib/bubbleReveal.ts`：气泡逐字显示进度纯逻辑（`createBubbleRevealPacer`、`resolveBubbleRevealTarget`、`recordBubbleRevealBoundary`、`capBubbleRevealTarget`）：未收到真实边界按估算时长推进，收到后按真实进度与实测每字时长校准插值；
- `forge.config.ts`：打包配置，`extraResource` 包含 `config/`、`assets/` 与 `src/renderer/phaser/assets/atlases`（含 `.gitkeep` 占位目录）。

### `apps/editor`

- 技术栈：Next.js 16 App Router、React 19、Zustand（`store/editorStore.ts`）、Canvas、fflate（GIF 编码）；不引入 Phaser；
- `src/lib/`：
  - `project.ts` / `constants.ts`：`EditorProject` 工程模型（`.dbproj.json`，主版本 1.x）、枚举常量与默认值（`PERFORMANCE_EVENTS`、`MOOD_LABELS`、`DEFAULT_ASSET_FALLBACK_CHAIN`、`DEFAULT_FALLBACK_LINE`、`EXPORT_PATHS`）；
  - `validation.ts`：`validateProject`（枚举、引用、映射、回退链、图集配置等）与问题定位；`ALLOWED_PLACEHOLDERS = ['name', 'count', 'query', 'fileName']` 与 core `KNOWN_PLACEHOLDERS` 对齐；
  - `simulation.ts`：演出模拟器，复用 `@deskbuddy/core` 的 `PerformancePool`、`LineBank`、`AssetFallback`、`PerformanceDirector`、`MoodModel`、`BondModel`、`mergePerformanceTuning` 等纯规则，保证与桌面端口径一致；输出决策/段落/心情/关系/素材/回退脚本与 `fallbackUsed` 等；
  - `export.ts`：`buildExport`、`parseProject`、图集构建与导出文件清单（`EXPORT_PATHS`：`config/performance-pool.json`、`config/line-templates.json`、`config/performance/tuning.json`、`config/performance/asset-mapping.json`、`src/renderer/phaser/assets/atlases/atlas.json`、`.../atlas.png`）；
  - `atlas.ts` / `imageOps.ts` / `deform.ts` / `placeholders.ts` / `gif.ts`：图集打包、图像处理（裁剪/缩放等）、分层变形（P2 预留字段）、占位模板、GIF 编码；
- `src/modules/sprite/*`：原画导入与切帧、帧列表与动画时间轴、播放预览、锚点/透明边裁剪、资源库；
- `src/modules/performance/*`：候选池筛选/编辑、节拍时间线、台词模板、素材映射、演出模拟控制台；
- `src/modules/export/*`：契约校验与问题定位、导出清单与下载、预览成片（480×360 Canvas 预览，GIF 与 WebM 录制，WebM 不支持时提示用 GIF）；
- 编辑器自身不写文件系统：导出以浏览器下载方式进行，下载文件名/路径对应 `EXPORT_PATHS`（桌面端 `apps/desktop` 相对路径）；用户将产物放入桌面端配置目录/图集目录即可生效（或重新加载演出配置）。

## 演出配置与图集加载

- 配置目录解析优先级（`apps/desktop/src/main/paths.ts` `resolveConfigDir`）：`DESKBUDDY_CONFIG_DIR` → 打包态 `resourcesPath/config` → 开发态 `app.getAppPath()/config` → `process.cwd()/config` → `__dirname` 上溯 `apps/desktop/config` → `resourcesPath/config` 兜底；
- 配置读取（`storage.ts` + `core/configValidation.ts`）：`performance-pool.json`、`line-templates.json`、`performance/tuning.json`（损坏/缺失回退 `performance/defaults.json` 与内置默认）；`settings.performance`（`PerformanceTuningOverride`）覆盖合并：内置默认 → 配置目录导出物 → 用户设置；合并后经 `agent:get-performance-config` / `performance:config` 广播；
- 图集：`agent:get-atlas-assets` 返回 `{ document, imageDataUrl, loadedFrom, errors, warnings } | null`；宠物窗校验失败或无图集时以 `placeholderOnly: true` 创建 Phaser 游戏；图集变化（`atlasPayloadSignature` 改变或配置广播）时销毁并重建；
- `config/performance/asset-mapping.json` 目前仅由编辑器导出，桌面主进程尚未消费。

## 本地存储（userData 根）

| 路径 | 内容 |
| --- | --- |
| `config/settings.json` | `AppSettings`（**不含 apiKey**；主进程 `Services` 的 `normalizeWithApiKey` 会合并加密密钥） |
| `config/authorized-dirs.json` | 授权目录（权威文件，缺失/损坏时回退 settings.json） |
| `config/api-key.enc` | API Key（Electron `safeStorage` 加密后 base64，`SafeStorageCipher`） |
| `sessions/<id>.json` | 聊天会话（消息历史、工具调用等） |
| `traces/<sessionId>.jsonl` | 每轮对话轨迹（脱敏、摘要、截断） |
| `memory/entries.json` / `memory/bond.json` | 记忆条目 / 熟悉度与关系阶段 |
| `notes/*.md` | 笔记（文件名清洗、重名追加 `-2` 等） |
| `todo/items.json` | 待办 |
| `schedules/items.json` | 定时任务（`ScheduleItem[]`，含 `lastRunAt` / `lastStatus` / `lastError` / `lastMessage` / `nextRunAt`） |
| `mcp/servers.json` | MCP 服务器配置（`McpServerConfig[]`，README 示例也兼容 `{ servers }`；含 `env` / `headers` 等敏感值，仅存本机，不写入 settings.json） |
| `logs/plugin-calls.jsonl` | 插件调用日志（`privacy.logSavingEnabled === false` 时不写） |
| `window-state.json` | 宠物窗位置与尺寸 |

## 安全与隐私

- `settings:save` 通过 `SaveSettingsRequest`（`apiKey` 留空保持原值，`clearApiKey` 清除）；任何发送到渲染进程的设置使用 `toPublicSettings`（不含密钥，仅 `apiKeyConfigured` / `apiKeyMasked`）；
- 文件访问一律经 `validatePathAccess` / `isPathInside` / `isHiddenOrSystemPath` 与真实路径复核（含符号链接逃逸与 Windows 大小写/短路径场景），仅允许授权目录内；打开外部文件用 `shell.openPath` 且 E2E 下可禁用；
- `privacy.privacyMode`：阻止文档上传（`summarizeDocument` 返回 `PERMISSION_DENIED`）、禁止记忆召回/列举工具（列表过滤 + 调用拒绝）；
- 文档上传前确认：首次需用户在设置中勾选 `uploadDocumentConfirmed`，或在确认弹窗选择「记住」后由主进程写回设置并广播；默认 `false`；
- `privacy.logSavingEnabled` 默认 `true`；为 `false` 时跳过插件调用日志写入，会话轨迹仍保留；
- MCP 服务器配置（含 `env` / `headers` 令牌）只存 `userData/mcp/servers.json`，不进入 `settings.json` 与插件设置；`mcp:changed` 仅推送到设置窗；MCP 工具默认每次调用需用户确认（可对单个服务器开启自动批准），隐私模式下拒绝调用；
- 渲染进程 IPC 发送者校验（`isTrustedRendererUrl`）；CSP 与导航拦截见 `main/security.ts`。

## 测试

- 全仓 121 个测试文件 / **1887 项** Vitest 测试：
  - `packages/core`：382（状态机、心情、关系、候选池/台词/回退、演出导演、配置校验、路径安全、设置归一化、表演指令识别、待机演出、朗读文本与逐字进度映射工具、角色模型校验/关键形/变形器/动作表情混合/口型/物理/动作目录、定时任务规则与下次触发计算、MCP 服务器配置归一化/补丁合并/工具名分配等）；
  - `apps/editor`（`@deskbuddy/editor`）：583（编辑器模型/校验/导出、演出模拟与 core 口径一致性、模型自定义动作、导出辅助等）；
  - `packages/react`：92（气泡自动过期与 pinned、逐字显示文本/光标/emoji 边界/不自动过期与自动滚动、设置分区归一化/合并、DeepSeek 语音与全局语音快捷键设置项、聊天快捷指令、紧凑输入条、联网搜索与网页卡片、MCP 结果卡片、定时任务与 MCP 设置分区、十一页签等）；
  - `packages/phaser`：107（PetController 直接表演与空回落保护、表现运行时、图集 idle 与新动作占位键与场景工具、程序化动作冒烟、说话口型、Mesh2D 角色模型运行时与回退/调试快照）；
  - `packages/agent-host`：99（注册表、Host 流式/工具/隐私/脱敏、表演短指令直出、模型动作目录提示词、ConfirmManager、trace、schema）；
  - `plugins/*`：196（文件检索、文档摘要、笔记、待办、角色表现、记忆、联网搜索与网页读取、定时任务）；
  - `packages/speech`：129（含 DeepSeek TTS/ASR 客户端与提供方、播放进度 boundary 事件）；`packages/llm`：72；`packages/parser`：61；`packages/memory`：50；`packages/storage`：45（含定时任务与 MCP 服务器配置持久化与容错读取）；`packages/mcp`：13（stdio 与 Streamable HTTP 客户端、initialize/tools/list/tools/call、通知与错误）；`apps/desktop`：58（角色模型加载/缓存与示例模型包校验、气泡 store 逐字字段与非法进度过滤、逐字显示进度估算与真实边界校准、定时任务调度服务、MCP 服务注册/工具路由/隐私/重连与错误处理）；
- `apps/desktop/scripts/e2e-smoke.mjs` 为打包产物 Electron Playwright E2E（`DESKBUDDY_E2E_MOCK_LLM=1`，临时 userData/workspace）：宠物窗加载与 canvas、设置读取/保存与广播/不泄露 apiKey、6 个插件与演出配置、会话聊天流式事件（`phase` → `tool_call(search_files)` → `tool_result` → `chunk` → `done`）、`userData` 落盘、角色模型加载/待机呼吸眨眼/自定义 `look_around` 动作（`set_pet_state` 工具触发头转、张嘴、`sparkle` 特效与回待机）/损坏模型回退与截图、聊天窗 DOM 与截图；已在真实 DeepSeek API（`deepseek-flash`）下人工验证全链路（该次验证脚本与密钥未入库）。

## 代码约定

- 全仓 ESM；TypeScript strict + `noUncheckedIndexedAccess` + `noImplicitOverride` + `noUnusedLocals` + `noUnusedParameters` + `verbatimModuleSyntax` + `isolatedModules`；
- 类型导入用 `import type`；ESLint `--max-warnings 0`、禁止 `any`；
- 注释、UI 文案、提交信息用中文；标识符用英文；
- 所有包源码直出（`exports` 指向 `src/index.ts`），由 Vite / Next 直接编译；
- 依赖边界：`types` 不依赖任何包；`editor → types`、`editor → core`（仅复用纯领域规则与校验）允许；`desktop / core / plugins → editor` 禁止；编辑器不得 import Phaser；React 层不得 import Phaser；核心领域规则不要复制到编辑器或桌面端，统一放 `@deskbuddy/core` 并补测试；
- 新增领域逻辑优先放入 `packages/core`（纯函数、可单测），插件能力放 `plugins/*` 并通过 `PluginRegistry` 注册；新增 IPC 需同时更新 `channels.ts`、`ipc.ts`、preload 与 `@deskbuddy/types` 契约；
- 修改共享类型或演出/设置契约后跑全仓 `pnpm typecheck`、`pnpm test`、`pnpm lint`；提交按模块/功能拆分（每完成一个模块即提交），不把无关改动混入同一提交；
- 不提交密钥、`.env`、临时测试脚本与 `out/` / `.next/` 等产物；API Key 仅通过设置页或临时环境变量提供，不得写入仓库文件或日志。

## 已知范围

- 语音：ASR/TTS 支持浏览器 Web Speech、DeepSeek 云端语音（`/v1/tools/tts`、`/v1/tools/asr`，复用模型 API Key，可在语音设置切换提供方/音色/Base URL）与 mock；`openai-compatible` 旧值仍可解析但视为 `web-speech`；DeepSeek 语音合成不支持语速/音调调节（仅本地音量生效），语音识别为整段录音后转写（单次最长 120 秒、≤8 MiB）；真实麦克风/系统语音与云端语音未自动化测试（E2E 不启用真实语音）；全局快捷键默认 `Alt+V`（Windows 无法注册裸 Alt；对话窗内仍支持长按 Alt 说话，松开发送；全局快捷键按一次开始、再按一次结束并转写发送）；
- 系统集成：开机自启动（`app.setLoginItemSettings`）与全局快捷键的实际注册效果因平台/环境未自动化覆盖；默认快捷键配置见 `DEFAULT_PET_DISPLAY.shortcut`，注册失败仅警告；
- 桌面端单元测试覆盖角色模型加载与示例模型包（25 项）、气泡逐字进度、定时任务调度与 MCP 服务（11 项）等；E2E 使用 mock LLM，真实模型链路为人工验证；编辑器未接入自动 E2E（逻辑有 342 项单测）；
- MCP：支持 stdio（命令/参数/环境变量/工作目录）与 Streamable HTTP（URL/请求头）两种传输；最多 20 个服务器，每服务器最多暴露 64 个工具（超出部分不暴露给模型，可在后续版本增加工具筛选）；服务器配置（含 `env`/`headers`）以明文保存在本机 `mcp/servers.json`，请勿提交到仓库或同步到公有位置；未实现 OAuth 授权、Resources/Prompts 能力与工具参数级审批；npx 启动在 Windows 需 `.cmd` shim（缺失时回退 `shell: true`），首次启动需下载依赖，云效预设默认超时 60 秒；
- 编辑器导出通过浏览器逐个下载文件（JSON 与 PNG 图集），无 WebP 导出、文件夹/ZIP 打包导出；`asset-mapping.json` 已导出但桌面主进程尚未消费；分层变形为 P2 预留字段，未实现变形编辑；
- 角色素材：仓库未内置正式图集与立绘，默认使用 Phaser 程序化占位角色；放入符合 `atlas.json` 契约的图集（`DESKBUDDY_ATLAS_DIR`、`userData/atlases` 或图集目录）后自动启用；`apps/desktop/config/demo-model/` 为演示用示例模型包，复制到 `userData/models/` 或设置 `DESKBUDDY_MODEL_DIR` 后加载（E2E 会复制到临时 userData），模型生效时优先于图集/占位角色；
- 未实现云同步、遥测、多语言（界面与提示词为简体中文）。

## 重要文档

- `docs/README.md`：文档索引、阅读顺序、关键口径（演出闭环、心情随机、关系熟悉度、记忆、插件化）与技术栈速查；
- `docs/桌面AI萌宠功能清单-v1.md`：产品定位、分层、功能清单、核心交互流程、存储与上传限制、P0/P1 验收标准；
- `docs/技术栈与目录结构规范-v1.md`：技术选型、进程边界、插件契约与类型契约、依赖方向、目录职责、React/Phaser 通信、情绪/关系/随机演出模型、安全边界、资源目录、配置约定与代码组织规则；
- `docs/MVP任务拆分-v1.md`：六个阶段的阶段目标、任务清单、退出标准与里程碑验收；
- `docs/配套素材与演出编辑器设计-v1.md`：编辑器定位、数据契约（图集 JSON、候选池、台词模板、调参）、界面分区、功能模块、规则口径对齐与导出物；
- `docs/Live2D式数据驱动角色与编辑器方案-v1.md`：Live2D 式分层 2D 角色数据驱动规划（ArtMesh 网格/变形器/参数关键形/动作/表情/物理契约与求值公式、Phaser Mesh2D 运行时与回退、模型包加载与动态动作接入、编辑器功能清单 E-01~E-32 与 M0–M4 路线）；
- 各包与插件内 `README.md`（如有）：模块说明与最小用法。

# Sylvie DeskBuddy

> 桌面 AI 萌宠应用。Electron + React 19 + Phaser 4 + TypeScript 构建，以角色交互与动画演出为核心，附带 Agent Harness、可插拔插件、本地记忆与配套的 Next.js 素材与演出编辑器。

![桌面萌宠](docs/screenshots/pet.png)

## 功能特性

- **透明桌面萌宠**：无边框透明宠物窗常驻桌面，系统托盘显隐/设置/退出，支持拖拽、始终置顶、鼠标穿透、缩放、透明度、气泡开关与待机低频；角色由 Phaser 4 绘制，优先加载图集动画，缺失时逐级回退到程序化占位形象。
- **角色演出闭环**：收到反馈（气泡 + 短动作）→ 阶段表现（思考/搜索/等待确认神态）→ 结果呈现（气泡台词 + TTS 播报 + 情绪动作）→ 收尾回落，底座只输出阶段信号与台词，动作、时机与节奏由表现层编排。
- **三层状态与随机演出**：外在阶段、内在心情（喜怒哀乐 + 强度、惯性、随时间平复）、长期关系（陌生 → 熟悉 → 信赖 → 亲近）叠加驱动；动作/台词/特效从「事件 × 心情 × 关系阶段」候选池先过阶段门槛、再按权重随机抽取并冷却去重，支持优先级抢占与可中断规则；随机性只作用于表演层，不影响任务结果。
- **Agent Harness**：插件注册表与工具路由、OpenAI 兼容 Chat Completions 流式响应与 Function Calling、单轮最多 5 步工具调用、阶段信号拆分、会话持久化、JSONL 轨迹、危险操作确认（可记住选择）、插件启停与独立设置、隐私护栏与工具结果脱敏。
- **内置插件（6 个）**：文件检索（授权目录搜索/浏览/打开）、文档摘要（解析文档、上传前确认、经宿主调用模型生成摘要）、笔记（本地 Markdown）、待办（本地清单）、角色表现（状态/情绪/动作建议经宿主校验后驱动表现层）、记忆（`remember_fact` / `recall_memory` / `forget_memory`）。
- **本地记忆与关系**：`personality`（人格设定，只读）、`preference`（用户偏好）、`fact`（事实约定）三类条目，关键词规则召回并注入上下文（默认最多 5 条 / 800 字）；熟悉度与关系阶段跨会话持久化；设置页可查看、编辑、删除、清空记忆。
- **语音交互**：ASR 与 TTS 播报，语音状态实时展示（语音待机 / 正在聆听 / 正在思考）；可在语音设置中切换系统 Web Speech（浏览器识别/系统语音合成）、DeepSeek 云端语音（`/v1/tools/tts` 与 `/v1/tools/asr`，支持音色 `stella`/`tide`、过滤 Markdown、可选语音 Base URL，复用模型 API Key）或调试用模拟识别；DeepSeek 语音请求由主进程携带加密 API Key 发起。
- **安全与隐私**：API Key 经 Electron `safeStorage` 加密写入 `api-key.enc`，设置快照与持久化不含明文；授权目录白名单与真实路径校验；文档上传前确认；隐私模式阻断文档上传与记忆召回；可关闭插件调用日志；IPC 校验渲染进程来源。
- **完整设置**：通用（快捷键、开机自启动、待机低频）、模型、语音、人格、角色（置顶/缩放/透明度/气泡）、隐私、授权目录、插件、记忆共 9 个页签。
- **配套素材与演出编辑器**：独立 Next.js 应用（<http://localhost:5180>），包含：
  - **精灵表**：导入原画、网格/手动切帧、动画时间轴、帧率/循环/单帧时长、锚点、自动裁剪透明边、资源库与播放预览；
  - **演出编排**：候选池筛选与编辑、节拍时间线、台词模板、素材映射，以及复用 `@deskbuddy/core` 纯领域规则的演出模拟器，保证与桌面端口径一致；
  - **校验与导出**：契约校验与问题定位，一键生成并下载演出池、台词模板、调参、素材映射、`atlas.json` 与 `atlas.png`，目标路径与桌面端配置一一对应；分层变形（P2）预留。
- **质量保障**：74 个测试文件、1264 项 Vitest 单元测试；Electron 打包产物 Playwright E2E 冒烟（mock LLM，覆盖宠物窗、聊天流式事件、工具调用、设置广播与落盘）。

## 页面预览

| 桌面萌宠 | 聊天窗口 |
| --- | --- |
| ![桌面萌宠](docs/screenshots/pet.png) | ![聊天窗口](docs/screenshots/chat.png) |

| 精灵表编辑 | 演出编排 |
| --- | --- |
| ![精灵表编辑](docs/screenshots/editor-sprite.png) | ![演出编排](docs/screenshots/editor-performance.png) |

| 校验与导出 |
| --- |
| ![校验与导出](docs/screenshots/editor-export.png) |

## 技术栈

- **桌面端**：Electron 45、Electron Forge 8、Vite 8、React 19、Phaser 4、Zustand 5、TypeScript strict。
- **编辑器**：Next.js 16 App Router、React 19、Zustand 5、Canvas、fflate、复用 `@deskbuddy/core`。
- **框架包**：`@deskbuddy/types`、`@deskbuddy/core`、`@deskbuddy/agent-host`、`@deskbuddy/llm`、`@deskbuddy/memory`、`@deskbuddy/parser`、`@deskbuddy/speech`、`@deskbuddy/storage`、`@deskbuddy/phaser`、`@deskbuddy/react`。
- **插件**：`plugin-file-search`、`plugin-document-summary`、`plugin-note`、`plugin-todo`、`plugin-pet-expression`、`plugin-memory`。
- **模型接口**：OpenAI 兼容 Chat Completions（流式 + Function Calling），默认 `https://api.deepseek.com/v1`，可在设置中切换服务地址与模型。
- **工程**：pnpm workspace + Turborepo、Vitest、ESLint 9（`--max-warnings 0`）、Prettier、Playwright Core。

## 快速开始

要求 Node.js ≥ 20.11、pnpm ≥ 9。

```bash
cd deskbuddy-monorepo
pnpm install
pnpm dev            # 启动桌面端（electron-forge start）
pnpm dev:editor     # 启动素材与演出编辑器 http://localhost:5180
```

首次使用请在「设置 → 模型」填写 OpenAI 兼容服务地址、模型名称与 API Key（API Key 仅以加密形式保存在本机）。

打包与端到端测试：

```bash
cd deskbuddy-monorepo
pnpm build:desktop   # 生成可执行目录 apps/desktop/out/Sylvie DeskBuddy-win32-x64
pnpm test:e2e        # Electron E2E 冒烟（mock LLM，需先打包）
pnpm make            # 生成 NSIS 中文安装包
pnpm build:editor    # 编辑器生产构建
```

常用质量命令：

```bash
cd deskbuddy-monorepo
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

仓库根目录提供 `manage.ps1` 封装常用本地运维操作（Windows + PowerShell 7+）：

```powershell
pwsh ./manage.ps1 status              # 环境、产物、编辑器服务、配置、用户数据与备份状态
pwsh ./manage.ps1 dev -Target desktop # 新窗口启动桌面端开发
pwsh ./manage.ps1 dev -Target editor  # 新窗口启动编辑器开发
pwsh ./manage.ps1 build -Target all   # 打包桌面端并构建编辑器
pwsh ./manage.ps1 check               # typecheck + lint + test
pwsh ./manage.ps1 e2e                 # 打包产物 E2E 冒烟（缺少产物时自动先打包）
pwsh ./manage.ps1 backup              # 备份演出配置、图集与用户数据到 backups/（默认不含 API Key 密文）
```

完整操作见 `pwsh ./manage.ps1 help`（install / make / open / logs / clean 等）。

编辑器通过工程文件（`.dbproj.json`）保存与打开编辑内容，导出文件对应桌面端配置目录 `apps/desktop/config/`（候选池、台词模板、调参）与图集目录 `apps/desktop/src/renderer/phaser/assets/atlases/`；打包后编辑器配置位于应用资源目录 `resources/config/`。

## 目录结构

```text
sylvie-deskbuddy/
├── deskbuddy-monorepo/
│   ├── apps/
│   │   ├── desktop/           Electron 主应用（主进程 / preload / 渲染层 / 演出配置 / E2E 脚本）
│   │   └── editor/            Next.js 素材与演出编辑器
│   ├── packages/              types、core、agent-host、llm、memory、parser、speech、storage、phaser、react 与共享配置
│   └── plugins/               file-search、document-summary、note、todo、pet-expression、memory
├── docs/                      功能清单、技术规范、MVP 任务拆分、编辑器设计、截图与赞助二维码
├── manage.ps1                 本地开发、构建、测试与备份运维脚本（PowerShell 7+）
├── LICENSE
├── README.md
└── CLAUDE.md
```

依赖方向单向：`types` 不依赖任何包；应用与插件依赖 `core` / `types`；`editor → types`、`editor → core`（仅复用纯领域规则与校验）允许；`desktop / core / plugins → editor` 禁止；React 层禁止 import Phaser。

## 文档

- [文档索引](docs/README.md)：定位、阅读顺序与关键口径
- [桌面 AI 萌宠功能清单](docs/桌面AI萌宠功能清单-v1.md)：产品范围、功能项、优先级与验收标准
- [技术栈与目录结构规范](docs/技术栈与目录结构规范-v1.md)：分层、进程边界、插件契约、IPC 通道、存储模型与依赖规则
- [MVP 任务拆分](docs/MVP任务拆分-v1.md)：阶段、任务、依赖、产出物与验收点
- [配套素材与演出编辑器设计](docs/配套素材与演出编辑器设计-v1.md)：编辑器模块、数据契约、导出物与对接规则
- [CLAUDE.md](CLAUDE.md)：仓库结构、常用命令、核心模块与代码约定

## 赞助支持

如果这个项目对你有帮助，欢迎通过爱发电支持作者。可使用支付宝或微信扫码赞助：

<p align="center">
  <a href="https://ifdian.net/a/sylvie233">
    <img src="docs/afdian-Sylvie.jpg" alt="爱发电赞助二维码（支付宝 / 微信扫码）" width="240">
  </a>
</p>

爱发电主页：<https://ifdian.net/a/sylvie233>

## License

[MIT](LICENSE)

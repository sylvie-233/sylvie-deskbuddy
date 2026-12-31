---
theme: default
title: Sylvie DeskBuddy 产品介绍
info: |
  Sylvie DeskBuddy —— 住在桌面的 AI 萌宠与本地 Agent。
class: text-center
highlighter: shiki
lineNumbers: false
transition: fade
colorSchema: dark
layout: cover
background: '#0f1117'
---

# Sylvie DeskBuddy

<div class="mt-2 text-xl opacity-80">住在桌面的 AI 萌宠 · 会聊天、会记事、会干活的本地 Agent</div>

<div class="mt-10 flex justify-center gap-3 text-sm">
  <span class="px-3 py-1 rounded-full bg-white/10">Electron</span>
  <span class="px-3 py-1 rounded-full bg-white/10">React 19</span>
  <span class="px-3 py-1 rounded-full bg-white/10">Phaser 4</span>
  <span class="px-3 py-1 rounded-full bg-white/10">Live2D 式数据驱动</span>
  <span class="px-3 py-1 rounded-full bg-white/10">MCP</span>
</div>

<div class="mt-12 text-sm opacity-50">桌面端 · 语音交互 · 插件生态 · 演出编辑器</div>

---
layout: two-cols
---

# 一个会「活」在你桌面上的伙伴

- **桌面宠物**：无边框透明置顶窗口，支持拖拽、点击回应、待机主动搭话与小动作
- **自然对话**：流式聊天窗 + 宠物气泡逐字显示，回复跟随语音朗读
- **语音交互**：长按 `Alt` 或全局快捷键 `Alt+V` 说话；支持 Web Speech 与 DeepSeek 云端 TTS / ASR
- **有情绪与关系**：内在心情（喜 / 怒 / 哀 / 乐）随对话变化，熟悉度从「陌生」逐步成长到「亲近」
- **本地优先**：会话、记忆、笔记、待办、定时任务与 API Key 均保存在本机

::right::

<div class="flex flex-row items-end justify-center gap-3 h-full pl-2">
  <img src="/screenshots/pet.png" class="rounded-lg shadow-xl max-h-80 w-auto" alt="宠物窗" />
  <img src="/screenshots/chat.png" class="rounded-lg shadow-xl max-h-80 w-auto" alt="聊天窗" />
</div>

---
layout: default
---

# 不只是卖萌：真正能替你办事

<div class="grid grid-cols-2 gap-x-10 gap-y-5 mt-4 text-sm">
  <div>
    <div class="text-base font-semibold mb-1">🧠 记忆与人格</div>
    <div class="opacity-75 leading-relaxed">偏好、事实长期记忆；人格设定只读保护；按熟悉度阶段调整相处方式</div>
    <div class="text-base font-semibold mt-4 mb-1">🔌 内置插件生态</div>
    <div class="opacity-75 leading-relaxed">文件搜索与开启、文档摘要、Markdown 笔记、待办、角色动作、记忆工具</div>
    <div class="text-base font-semibold mt-4 mb-1">🌐 联网与自动化</div>
    <div class="opacity-75 leading-relaxed">免密钥联网搜索与网页正文读取；一次性 / 间隔 / 每日 / 每周定时任务，支持提醒或自动发起对话</div>
  </div>
  <div>
    <div class="text-base font-semibold mb-1">🧩 MCP 接入</div>
    <div class="opacity-75 leading-relaxed">支持 stdio 与 Streamable HTTP 连接外部 MCP 服务器，工具自动注册给模型；内置阿里云云效预设，可接入项目、工作项、代码库等 200+ 工具</div>
    <div class="text-base font-semibold mt-4 mb-1">🛡️ 隐私与安全</div>
    <div class="opacity-75 leading-relaxed">隐私模式拦截记忆召回、文档上传与 MCP 调用；文件仅限授权目录；危险操作与 MCP 调用默认确认；API Key 加密存储</div>
    <div class="text-base font-semibold mt-4 mb-1">🎭 表演与表现</div>
    <div class="opacity-75 leading-relaxed">26 个内置动作 + 模型自定义动作；舞台演出导演按阶段节拍、优先级与心情编排；说话口型与气泡逐字同步</div>
  </div>
</div>

---
layout: two-cols
---

# 数据驱动的 Live2D 式角色

- **分层网格**：角色拆分为多层网格（ArtMesh），经 Phaser `Mesh2D` 渲染，支持混合模式、透明度与翻转
- **参数系统**：标准参数驱动呼吸、眨眼、眼球转动、张嘴与说话口型
- **关键形与变形器**：参数绑定关键形（Keyform），支持 mesh warp / rotation 变形器求值
- **动作 / 表情 / 物理**：动作混合器、表情混合器与物理摆动，让头发、配饰自然跟随
- **演出闭环**：底座 → 阶段信号 → 表演层；候选池 × 心情 × 关系阶段加权抽取，不改变任务结果
- **平滑回退**：模型校验或渲染失败时自动回退程序化占位角色；无自定义模型也能完整运行

::right::

<div class="flex flex-col justify-center h-full pl-4 text-center text-sm">
  <div class="px-4 py-2 rounded-lg bg-white/10">用户输入 / 事件</div>
  <div class="opacity-40 text-xs my-1">↓</div>
  <div class="px-4 py-2 rounded-lg bg-blue-500/20 border border-blue-400/30">Agent 底座</div>
  <div class="opacity-40 text-xs my-1">↓ 阶段信号 / 动作建议</div>
  <div class="px-4 py-2 rounded-lg bg-white/10">演出导演</div>
  <div class="opacity-40 text-xs my-1">↓ 候选池 × 心情 × 关系</div>
  <div class="px-4 py-2 rounded-lg bg-white/10">Phaser 表演层</div>
  <div class="opacity-40 text-xs my-1">↓</div>
  <div class="px-4 py-2 rounded-lg bg-purple-500/20 border border-purple-400/30">角色模型 + 气泡 + 语音</div>
  <div class="mt-4 text-xs opacity-60">随机性只作用于表演层，不影响底座决策、不跳过确认</div>
</div>

---
layout: two-cols
---

# 配套编辑器（进行中）与工程架构

### 素材与演出编辑器 · Live2D 式工作流

- 当前已具备：原画导入与切帧、帧动画时间轴、候选池 / 台词 / 素材映射编辑、演出模拟控制台、契约校验与导出
- 规划中：分层网格绑定骨骼与变形器、参数关键形、动作 / 表情 / 物理编辑，制作完成即可导出配置给桌面端直接使用
- 目标：**改演出、加动作、换模型不需要改底层代码**

<img src="/screenshots/editor-performance.png" class="rounded-lg shadow-xl w-full mt-4" alt="编辑器界面" />

::right::

### 工程架构

```text
deskbuddy-monorepo/
├─ apps/desktop      桌面端（Electron + React + Phaser）
├─ apps/editor       素材与演出编辑器（Next.js）
├─ packages/         core / agent-host / llm / memory / mcp
│                    speech / storage / phaser / react / types
├─ plugins/          文件、文档、笔记、待办、记忆、联网、定时任务…
└─ demos/slidev      本演示文档
```

<div class="mt-4 text-sm opacity-80 leading-relaxed">
<strong>技术栈</strong>：pnpm workspace + Turborepo，全仓 TypeScript strict，Vitest 1887+ 项测试，Electron Playwright E2E
</div>

<div class="mt-4 text-sm opacity-60">
本地运行：<code>pnpm dev</code> · 编辑器：<code>pnpm dev:editor</code> · 演示：<code>pnpm dev:slides</code>
</div>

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

<div class="mt-2 text-xl opacity-80">住在桌面的 AI 萌宠 · 本地 Agent</div>

<div class="mt-10 flex justify-center gap-3 text-sm">
  <span class="px-3 py-1 rounded-full bg-white/10">Electron</span>
  <span class="px-3 py-1 rounded-full bg-white/10">React 19</span>
  <span class="px-3 py-1 rounded-full bg-white/10">Phaser 4</span>
  <span class="px-3 py-1 rounded-full bg-white/10">Live2D 式数据驱动</span>
  <span class="px-3 py-1 rounded-full bg-white/10">MCP</span>
</div>

---
layout: two-cols
---

# 会「活」在你桌面上的伙伴

- **桌面宠物**：透明置顶、可拖拽、待机主动互动
- **自然对话**：流式聊天，气泡逐字跟随语音
- **语音交互**：长按 `Alt` 或 `Alt+V` 全局说话
- **心情与关系**：心情随对话变化，从陌生到亲近
- **本地优先**：数据与密钥都保存在本机

::right::

<div class="flex flex-row items-end justify-center gap-3 h-full pl-2">
  <img src="/screenshots/pet.png" class="rounded-lg shadow-xl max-h-80 w-auto" alt="宠物窗" />
  <img src="/screenshots/chat.png" class="rounded-lg shadow-xl max-h-80 w-auto" alt="聊天窗" />
</div>

---
layout: default
---

# 不只是卖萌：真正能办事

<div class="grid grid-cols-2 gap-x-10 gap-y-6 mt-6 text-sm">
  <div>
    <div class="text-base font-semibold mb-1">🧠 记忆与人格</div>
    <div class="opacity-75 leading-relaxed">偏好与事实长期记忆，人格只读保护</div>
    <div class="text-base font-semibold mt-5 mb-1">🔌 内置插件</div>
    <div class="opacity-75 leading-relaxed">文件、文档、笔记、待办、联网搜索、定时任务</div>
  </div>
  <div>
    <div class="text-base font-semibold mb-1">🧩 MCP 接入</div>
    <div class="opacity-75 leading-relaxed">stdio / HTTP，可接云效 200+ 工具</div>
    <div class="text-base font-semibold mt-5 mb-1">🛡️ 隐私与安全</div>
    <div class="opacity-75 leading-relaxed">隐私模式、授权目录、危险操作确认、密钥加密</div>
  </div>
</div>

<div class="mt-6 text-base font-semibold">🎭 表演与表现</div>
<div class="mt-1 text-sm opacity-75">26 个内置动作 + 自定义动作 · 演出导演编排 · 说话口型与气泡同步</div>

---
layout: two-cols
---

# 数据驱动的 Live2D 式角色

- **分层网格**：ArtMesh 经 Phaser `Mesh2D` 渲染
- **参数驱动**：呼吸、眨眼、口型、头部转动
- **关键形与物理**：变形器求值 + 头发摆动
- **演出闭环**：底座 → 阶段信号 → 表演层
- **平滑回退**：模型异常自动回退占位角色

::right::

<div class="flex flex-col justify-center h-full pl-4 text-center text-sm">
  <div class="px-4 py-2 rounded-lg bg-white/10">用户输入 / 事件</div>
  <div class="opacity-40 text-xs my-1">↓</div>
  <div class="px-4 py-2 rounded-lg bg-blue-500/20 border border-blue-400/30">Agent 底座</div>
  <div class="opacity-40 text-xs my-1">↓ 阶段信号</div>
  <div class="px-4 py-2 rounded-lg bg-white/10">演出导演</div>
  <div class="opacity-40 text-xs my-1">↓ 候选池 × 心情 × 关系</div>
  <div class="px-4 py-2 rounded-lg bg-white/10">Phaser 表演层</div>
  <div class="opacity-40 text-xs my-1">↓</div>
  <div class="px-4 py-2 rounded-lg bg-purple-500/20 border border-purple-400/30">角色模型 + 气泡 + 语音</div>
  <div class="mt-4 text-xs opacity-60">随机性只作用于表演层，不影响底座决策</div>
</div>

---
layout: two-cols
---

# 配套编辑器与工程架构

### 素材与演出编辑器

可视化编辑素材、演出与角色，导出配置即可生效。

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

<div class="mt-5 text-sm opacity-80 leading-relaxed">
<strong>技术栈</strong>：pnpm workspace + Turborepo · TypeScript strict · Vitest 1887+ 项测试
</div>

<div class="mt-3 text-sm opacity-60">
本地运行：<code>pnpm dev</code> · 演示：<code>pnpm dev:slides</code>
</div>

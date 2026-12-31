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
---

<div class="db-hero">
  <div>
    <div class="db-eyebrow">DESKTOP AI COMPANION</div>
    <h1 class="db-title">Sylvie<br><span class="db-gradient-text">DeskBuddy</span></h1>
    <p class="db-tagline">住在桌面的 AI 萌宠<br>会陪伴 · 有情绪 · 能替你办事</p>
    <div class="db-pills">
      <span>🐾 桌面宠物</span>
      <span>🎙️ 语音对话</span>
      <span>🤖 本地 Agent</span>
    </div>
    <div class="db-meta">Electron · React 19 · Phaser 4 · Live2D 式数据驱动 · MCP</div>
  </div>
  <div class="db-hero-stage">
    <div class="db-glow"></div>
    <img src="/screenshots/chat.png" class="db-hero-chat" alt="聊天窗" />
    <img src="/screenshots/pet.png" class="db-hero-pet" alt="宠物窗" />
  </div>
</div>

---
layout: default
---

<div class="db-slide">
  <div>
    <div class="db-kicker">01 · 陪伴体验</div>
    <h1 class="db-h1">不是又一个聊天框，<br><span class="db-gradient-text">是住在桌面的伙伴</span></h1>
  </div>
  <div class="db-two-col">
    <div class="db-feature-list">
      <div class="db-feature">
        <div class="db-feature-icon">🐾</div>
        <div>
          <div class="db-feature-title">桌面上的陪伴</div>
          <div class="db-feature-desc">透明置顶、可拖拽；待机时会主动搭话、做小动作</div>
        </div>
      </div>
      <div class="db-feature">
        <div class="db-feature-icon">💬</div>
        <div>
          <div class="db-feature-title">像朋友一样聊天</div>
          <div class="db-feature-desc">流式回复、逐字气泡，跟随语音朗读</div>
        </div>
      </div>
      <div class="db-feature">
        <div class="db-feature-icon">🎙️</div>
        <div>
          <div class="db-feature-title">开口就能聊</div>
          <div class="db-feature-desc">长按 Alt 说话，Alt+V 全局唤起，说完自动发送</div>
        </div>
      </div>
      <div class="db-feature">
        <div class="db-feature-icon">💜</div>
        <div>
          <div class="db-feature-title">会成长的关系</div>
          <div class="db-feature-desc">心情随对话变化，从陌生一步步走到亲近</div>
        </div>
      </div>
    </div>
    <div class="db-shot-pair">
      <img src="/screenshots/pet.png" alt="宠物窗" />
      <img src="/screenshots/chat.png" alt="聊天窗" />
    </div>
  </div>
</div>

---
layout: default
---

<div class="db-slide">
  <div>
    <div class="db-kicker">02 · 本地 Agent</div>
    <h1 class="db-h1">不只是陪聊，<span class="db-gradient-text">更能替你办事</span></h1>
    <p class="db-sub">能力都跑在你的电脑上，数据与密钥留在本机。</p>
  </div>
  <div class="db-bento">
    <div class="db-bento-card">
      <div class="db-bento-icon">🔌</div>
      <div class="db-bento-title">内置插件</div>
      <div class="db-bento-desc">文件搜索、文档摘要、笔记、待办、角色动作，开箱即用</div>
    </div>
    <div class="db-bento-card">
      <div class="db-bento-icon">🌐</div>
      <div class="db-bento-title">联网搜索</div>
      <div class="db-bento-desc">免密钥搜索，读取网页正文，信息不再过时</div>
    </div>
    <div class="db-bento-card is-accent">
      <div class="db-bento-icon">🧩</div>
      <div class="db-bento-title">MCP 生态</div>
      <div class="db-bento-desc">接入云效等外部工具，200+ 能力即插即用</div>
    </div>
    <div class="db-bento-card">
      <div class="db-bento-icon">⏰</div>
      <div class="db-bento-title">定时任务</div>
      <div class="db-bento-desc">到点提醒，或自动发起对话，替你盯着时间</div>
    </div>
    <div class="db-bento-card">
      <div class="db-bento-icon">🧠</div>
      <div class="db-bento-title">记忆与人格</div>
      <div class="db-bento-desc">记住偏好与事实，相处越久越懂你</div>
    </div>
    <div class="db-bento-card">
      <div class="db-bento-icon">🛡️</div>
      <div class="db-bento-title">隐私安全</div>
      <div class="db-bento-desc">本地存储、授权目录、危险操作确认、密钥加密</div>
    </div>
  </div>
</div>

---
layout: default
---

<div class="db-slide">
  <div>
    <div class="db-kicker">03 · 角色表现</div>
    <h1 class="db-h1">会呼吸的角色，<span class="db-gradient-text">由数据驱动</span></h1>
  </div>
  <div class="db-stage-grid">
    <div class="db-feature-list">
      <div class="db-feature">
        <div class="db-feature-icon">🧩</div>
        <div>
          <div class="db-feature-title">分层网格</div>
          <div class="db-feature-desc">角色拆成多层 ArtMesh，经 Phaser Mesh2D 渲染</div>
        </div>
      </div>
      <div class="db-feature">
        <div class="db-feature-icon">🎛️</div>
        <div>
          <div class="db-feature-title">参数驱动</div>
          <div class="db-feature-desc">呼吸、眨眼、口型、转头自然联动</div>
        </div>
      </div>
      <div class="db-feature">
        <div class="db-feature-icon">🪄</div>
        <div>
          <div class="db-feature-title">关键形与物理</div>
          <div class="db-feature-desc">变形器求值，头发与配饰自然摆动</div>
        </div>
      </div>
      <div class="db-feature">
        <div class="db-feature-icon">🎬</div>
        <div>
          <div class="db-feature-title">演出导演</div>
          <div class="db-feature-desc">候选池 × 心情 × 关系，随机不干扰任务</div>
        </div>
      </div>
      <div class="db-badge">✓ 模型异常自动回退，无素材也能运行</div>
    </div>
    <div class="db-flow">
      <div class="db-flow-node">用户输入 / 事件</div>
      <div class="db-flow-arrow">↓</div>
      <div class="db-flow-node is-agent">Agent 底座</div>
      <div class="db-flow-arrow">↓ 阶段信号</div>
      <div class="db-flow-node">演出导演</div>
      <div class="db-flow-arrow">↓ 候选池 × 心情 × 关系</div>
      <div class="db-flow-node">Phaser 表演层</div>
      <div class="db-flow-arrow">↓</div>
      <div class="db-flow-node is-out">角色模型 + 气泡 + 语音</div>
    </div>
  </div>
</div>

---
layout: default
---

<div class="db-slide">
  <div>
    <div class="db-kicker">04 · 产品全景</div>
    <h1 class="db-h1">一个伙伴，<span class="db-gradient-text">三种角色</span></h1>
  </div>
  <div class="db-role-grid">
    <div class="db-role-card">
      <div class="db-role-title">🐾 桌面伙伴</div>
      <div class="db-role-desc">陪伴、聊天、语音、心情与关系</div>
      <div class="db-role-visual">
        <img src="/screenshots/pet.png" class="db-role-pet" alt="宠物窗" />
      </div>
    </div>
    <div class="db-role-card">
      <div class="db-role-title">🤖 本地助手</div>
      <div class="db-role-desc">把小事交给它，专注你正在做的事</div>
      <div class="db-role-visual">
        <div class="db-chip-grid">
          <div class="db-chip">📁 文件搜索</div>
          <div class="db-chip">📄 文档摘要</div>
          <div class="db-chip">🌐 联网搜索</div>
          <div class="db-chip">⏰ 定时任务</div>
          <div class="db-chip">📝 笔记待办</div>
          <div class="db-chip">🧩 MCP 云效</div>
        </div>
      </div>
    </div>
    <div class="db-role-card">
      <div class="db-soon">进行中</div>
      <div class="db-role-title">🎨 创作工具</div>
      <div class="db-role-desc">可视化编辑素材、演出与角色，导出即用</div>
      <div class="db-role-visual">
        <img src="/screenshots/editor-performance.png" class="db-role-editor" alt="编辑器界面" />
      </div>
    </div>
  </div>
  <div class="db-footer">
    <div><span class="db-gradient-text db-footer-brand">Sylvie DeskBuddy</span> · 住在桌面的 AI 萌宠</div>
    <div>本地体验：<code>pnpm dev</code> · 演示：<code>pnpm dev:slides</code></div>
  </div>
</div>

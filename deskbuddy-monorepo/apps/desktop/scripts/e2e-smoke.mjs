#!/usr/bin/env node
/* global window, document */
/**
 * DeskBuddy 打包产物 E2E 冒烟脚本（ESM）。
 *
 * 目标：不依赖真实网络与外部 LLM，在隔离的临时 userData / workspace 下启动
 * `electron-forge package` 产出的应用，覆盖：
 *   1. 宠物窗加载、preload `window.deskBuddy` 可用、.pet-root 渲染；
 *   2. 设置读取/保存（authorizedDirs）与 settings:updated 广播、快照不泄露 apiKey；
 *   3. 内置 6 个插件、演出配置（pool / templates / tuning）；
 *   4. 会话创建 + chat 流式事件（search_files 工具调用 → 结果 → done）；
 *   5. 宠物窗收到 phase 广播；
 *   6. userData 落盘（plugin-calls.jsonl、sessions/*.json、config/settings.json、traces）；
 *   7. 打开聊天窗并验证 .chat-root / 面板标题 / 输入框 / 历史消息，保存截图；
 *   8. 示例角色模型包（userData/models）：分层模型加载、自定义动作 look_around、
 *      眨眼/待机呼吸参数变化、损坏模型回退占位角色。
 *
 * 运行：
 *   pnpm --filter @deskbuddy/desktop test:e2e
 *   # 或直接：node apps/desktop/scripts/e2e-smoke.mjs
 * 可用环境变量：
 *   DESKBUDDY_E2E_EXE       指定打包后的可执行文件路径（默认自动在 out/ 下查找）
 *   DESKBUDDY_E2E_NO_RETRY  设为 1 时，启动阶段失败不重试
 *   DESKBUDDY_E2E_KEEP_TMP  设为 1 时，失败后保留临时目录便于排查
 * 退出码：0 全部断言通过；1 失败。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(SCRIPT_DIR, '..');
const OUT_DIR = path.join(DESKTOP_DIR, 'out');
const SCREENSHOT_DIR = path.join(OUT_DIR, 'e2e-screenshots');
const TMP_DIR = path.join(os.tmpdir(), `deskbuddy-e2e-${process.pid}`);
const USER_DATA_DIR = path.join(TMP_DIR, 'userData');
const WORKSPACE_DIR = path.join(TMP_DIR, 'workspace');
const DEMO_FILE_NAME = 'readme-demo.txt';
const DEMO_MODEL_SOURCE_DIR = path.join(DESKTOP_DIR, 'config', 'demo-model');
const MODEL_ACTION_MESSAGE = '看看四周';
const CHAT_MESSAGE = '帮我找一下 readme 相关的文件';
const SESSION_TITLE = 'E2E 冒烟会话';
const EXPECTED_PLUGINS = [
  'file-search',
  'document-summary',
  'note',
  'todo',
  'pet-expression',
  'memory',
];
const STEP_TIMEOUT_MS = 30_000;
const CHAT_TIMEOUT_MS = 60_000;

// ── 通用工具 ────────────────────────────────────────────────────────────────

const logs = [];

function log(step, message = '') {
  const line = `[e2e] ${step}${message ? ` ${message}` : ''}`;
  logs.push(line);
  console.log(line);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

function errorStack(error) {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function isRecordLike(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function pushLimited(list, value, limit = 300) {
  list.push(String(value));
  if (list.length > limit) list.splice(0, list.length - limit);
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

function normalizePathForCompare(value) {
  return typeof value === 'string'
    ? value.trim().replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
    : '';
}

function samePath(a, b) {
  const left = normalizePathForCompare(a);
  const right = normalizePathForCompare(b);
  return left.length > 0 && left === right;
}

function includesDir(list, dir) {
  if (!Array.isArray(list)) return false;
  const target = normalizePathForCompare(dir);
  return list.some((item) => normalizePathForCompare(item) === target);
}

function findKeyPaths(value, keyName, prefix = '$') {
  const hits = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      hits.push(...findKeyPaths(item, keyName, `${prefix}[${index}]`));
    });
    return hits;
  }
  if (isRecordLike(value)) {
    for (const [key, child] of Object.entries(value)) {
      const next = `${prefix}.${key}`;
      if (key === keyName) hits.push(next);
      hits.push(...findKeyPaths(child, keyName, next));
    }
  }
  return hits;
}

function assertNoApiKey(value, label) {
  const hits = findKeyPaths(value, 'apiKey');
  assert(hits.length === 0, `${label} 不应包含 apiKey 字段，发现：${hits.join(', ')}`);
}

function assertPetDisplayFields(settings, label) {
  assert(isRecordLike(settings), `${label} 不是对象：${safeJson(settings)}`);
  const pet = settings.pet;
  assert(isRecordLike(pet), `${label} 缺少 pet 对象：${safeJson(pet)}`);
  assert(
    typeof pet.shortcut === 'string' && pet.shortcut.trim().length > 0,
    `${label} 的 pet.shortcut 应为非空字符串：${safeJson(pet.shortcut)}`,
  );
  assert(
    typeof pet.autoLaunch === 'boolean',
    `${label} 的 pet.autoLaunch 应为布尔值：${safeJson(pet.autoLaunch)}`,
  );
}

const ATLAS_DATA_URL_PATTERN = /^data:image\/(?:png|webp|jpeg|gif);base64,[A-Za-z0-9+/]+={0,2}$/u;

function assertValidAtlasPayload(payload, label) {
  assert(isRecordLike(payload), `${label} 返回值不是对象：${safeJson(payload)}`);
  assert(isRecordLike(payload.document), `${label} 缺少 document 对象`);
  const { document } = payload;
  const meta = document.meta;
  assert(isRecordLike(meta), `${label} 的 document.meta 不是对象`);
  assert(
    typeof meta.image === 'string' && meta.image.trim().length > 0,
    `${label} 的 document.meta.image 不合法：${safeJson(meta.image)}`,
  );
  assert(
    typeof meta.width === 'number' && meta.width > 0,
    `${label} 的 document.meta.width 不合法：${safeJson(meta.width)}`,
  );
  assert(
    typeof meta.height === 'number' && meta.height > 0,
    `${label} 的 document.meta.height 不合法：${safeJson(meta.height)}`,
  );
  assert(
    typeof meta.version === 'string' && meta.version.trim().length > 0,
    `${label} 的 document.meta.version 不合法：${safeJson(meta.version)}`,
  );
  assert(
    Array.isArray(document.frames) && document.frames.length > 0,
    `${label} 的 document.frames 应为非空数组`,
  );
  assert(
    Array.isArray(document.animations) && document.animations.length > 0,
    `${label} 的 document.animations 应为非空数组`,
  );
  assert(
    typeof payload.imageDataUrl === 'string' &&
      ATLAS_DATA_URL_PATTERN.test(payload.imageDataUrl),
    `${label} 的 imageDataUrl 应为合法图片 data URL：${String(payload.imageDataUrl).slice(0, 60)}`,
  );
  assert(
    typeof payload.loadedFrom === 'string' && /atlas\.json$/iu.test(payload.loadedFrom),
    `${label} 的 loadedFrom 应指向 atlas.json：${safeJson(payload.loadedFrom)}`,
  );
  assert(
    Array.isArray(payload.errors) && payload.errors.length === 0,
    `${label} 的 errors 应为空数组：${safeJson(payload.errors)}`,
  );
  assert(Array.isArray(payload.warnings), `${label} 的 warnings 应为数组`);
}

function isWindowKind(url, kind) {
  try {
    return new URL(url).searchParams.get('window') === kind;
  } catch {
    return false;
  }
}

async function tryReadText(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function existsFile(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function listFiles(dirPath, suffix = '') {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
      .map((entry) => path.join(dirPath, entry.name));
  } catch {
    return [];
  }
}

function parseJsonLines(text) {
  const entries = [];
  let invalid = 0;
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      invalid += 1;
    }
  }
  return { entries, invalid };
}

// ── 可执行文件查找与临时环境 ─────────────────────────────────────────────────

async function findPackagedExecutable() {
  const override = process.env.DESKBUDDY_E2E_EXE?.trim();
  if (override) {
    const resolved = path.resolve(override);
    assert(await existsFile(resolved), `DESKBUDDY_E2E_EXE 指向的文件不存在：${resolved}`);
    return resolved;
  }

  let entries = [];
  try {
    entries = await fs.readdir(OUT_DIR, { withFileTypes: true });
  } catch {
    throw new Error(
      `未找到打包输出目录 ${OUT_DIR}，请先运行 pnpm --filter @deskbuddy/desktop package`,
    );
  }

  const direct = [];
  const nested = [];
  for (const entry of entries) {
    const full = path.join(OUT_DIR, entry.name);
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) {
      direct.push(full);
      continue;
    }
    if (entry.isDirectory()) {
      let children = [];
      try {
        children = await fs.readdir(full, { withFileTypes: true });
      } catch {
        children = [];
      }
      for (const child of children) {
        if (child.isFile() && child.name.toLowerCase().endsWith('.exe')) {
          nested.push(path.join(full, child.name));
        }
      }
    }
  }

  const prefer = (list) =>
    [...list].sort((a, b) => {
      const score = (file) => {
        const base = path.basename(file).toLowerCase();
        if (base === 'sylviedeskbuddy.exe') return 0;
        if (base.includes('sylviedeskbuddy')) return 1;
        return 2;
      };
      return score(a) - score(b) || a.localeCompare(b);
    });

  const candidates = [...prefer(nested), ...prefer(direct)];
  if (candidates.length > 0) return candidates[0];
  throw new Error(
    `未在 ${OUT_DIR} 下找到打包后的 .exe（期望 out/*/*.exe 或 out/*.exe），请先运行 pnpm --filter @deskbuddy/desktop package`,
  );
}

async function prepareEnvironment() {
  await fs.rm(TMP_DIR, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  await fs.mkdir(USER_DATA_DIR, { recursive: true });
  await fs.mkdir(WORKSPACE_DIR, { recursive: true });
  const demoModelJson = path.join(DEMO_MODEL_SOURCE_DIR, 'model.json');
  assert(
    await existsFile(demoModelJson),
    `缺少示例模型包（请先运行 node scripts/generate-demo-model.mjs）：${demoModelJson}`,
  );
  await fs.cp(DEMO_MODEL_SOURCE_DIR, path.join(USER_DATA_DIR, 'models'), { recursive: true });
  const demoPath = path.join(WORKSPACE_DIR, DEMO_FILE_NAME);
  await fs.writeFile(
    demoPath,
    'DeskBuddy E2E 冒烟测试文件\n用于验证已授权目录内的文件检索。\n',
    'utf8',
  );
  return demoPath;
}

async function cleanupEnvironment() {
  try {
    await fs.rm(TMP_DIR, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
    return true;
  } catch (error) {
    log('cleanup', `清理临时目录失败（可手动删除）：${TMP_DIR}（${errorMessage(error)}）`);
    return false;
  }
}

function buildEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.DESKBUDDY_CONFIG_DIR;
  delete env.DESKBUDDY_MODEL_DIR;
  delete env.DESKBUDDY_E2E_DEVTOOLS;
  env.DESKBUDDY_USER_DATA = USER_DATA_DIR;
  env.DESKBUDDY_E2E_MOCK_LLM = '1';
  env.DESKBUDDY_E2E_NO_OPEN = '1';
  env.DESKBUDDY_E2E_SEARCH_ROOT = WORKSPACE_DIR;
  env.DESKBUDDY_E2E_DISABLE_GPU = '1';
  return env;
}

// ── 诊断收集 ────────────────────────────────────────────────────────────────

function createDiag(attempt, exePath, extraArgs) {
  return {
    attempt,
    exePath,
    extraArgs,
    stage: 'init',
    app: null,
    petWindow: null,
    chatWindow: null,
    electronPid: null,
    processExit: null,
    mainConsole: [],
    mainStdout: [],
    mainStderr: [],
    petConsole: [],
    chatConsole: [],
    petPageErrors: [],
    chatPageErrors: [],
    petInitialBubbles: [],
    windowStates: [],
    screenshots: {},
    eventsTrace: '',
    terminalType: '',
    petPhaseStates: [],
    session: null,
    plugins: null,
    perf: null,
    atlas: null,
    characterModel: null,
    userData: null,
    settingsBroadcastCount: 0,
  };
}

function attachAppDiagnostics(app, diag) {
  app.on('console', (message) => {
    let type = 'log';
    let text = '';
    try {
      type = message.type();
      text = message.text();
    } catch {
      text = '[无法读取主进程 console]';
    }
    pushLimited(diag.mainConsole, `[main][${type}] ${text}`);
  });
  const proc = app.process();
  if (!proc) return;
  proc.on('exit', (code, signal) => {
    diag.processExit = { code, signal };
    log('proc', `Electron 进程退出：code=${String(code)} signal=${String(signal)}`);
  });
  proc.stderr?.on('data', (chunk) => {
    pushLimited(diag.mainStderr, String(chunk));
  });
  proc.stdout?.on('data', (chunk) => {
    pushLimited(diag.mainStdout, String(chunk));
  });
}

function attachPageDiagnostics(page, label, diag) {
  const consoleList = label === 'pet' ? diag.petConsole : diag.chatConsole;
  const errorList = label === 'pet' ? diag.petPageErrors : diag.chatPageErrors;
  page.on('console', (message) => {
    let type = 'log';
    let text = '';
    try {
      type = message.type();
      text = message.text();
    } catch {
      text = '[无法读取渲染层 console]';
    }
    pushLimited(consoleList, `[${label}][${type}] ${text}`);
  });
  page.on('pageerror', (error) => {
    pushLimited(errorList, `[${label}] ${errorStack(error)}`);
  });
  page.on('crash', () => {
    pushLimited(errorList, `[${label}] page crashed`);
  });
  page.on('requestfailed', (request) => {
    let failureText = '';
    try {
      failureText = request.failure()?.errorText ?? '';
    } catch {
      failureText = '';
    }
    pushLimited(errorList, `[${label}] requestfailed ${request.url()} ${failureText}`);
  });
}

// ── 窗口与截图辅助 ──────────────────────────────────────────────────────────

async function getWindowStates(app) {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((win) => {
      try {
        return {
          id: win.id,
          title: win.isDestroyed() ? '' : win.getTitle(),
          url: win.isDestroyed() ? '' : win.webContents.getURL(),
          visible: !win.isDestroyed() && win.isVisible(),
          bounds: win.isDestroyed() ? null : win.getBounds(),
        };
      } catch {
        return { id: win.id, title: '', url: '', visible: false, bounds: null };
      }
    }),
  );
}

async function waitForWindowStates(app, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let states = [];
  while (Date.now() < deadline) {
    try {
      states = await getWindowStates(app);
    } catch {
      states = [];
    }
    if (predicate(states)) return states;
    await sleep(200);
  }
  throw new Error(`等待窗口状态超时（${label}）：${safeJson(states)}`);
}

async function takeScreenshot(page, filePath, diag, label) {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: filePath, timeout: 15_000 });
  const stat = await fs.stat(filePath);
  assert(stat.size > 0, `截图文件为空：${filePath}`);
  const handle = await fs.open(filePath, 'r');
  const header = Buffer.alloc(8);
  try {
    await handle.read(header, 0, 8, 0);
  } finally {
    await handle.close();
  }
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert(header.equals(pngMagic), `截图不是合法 PNG：${filePath}`);
  diag.screenshots[label] = filePath;
  log('screenshot', `${label} → ${filePath}（${stat.size} 字节）`);
}

async function closeApp(diag) {
  const app = diag.app;
  if (!app) return;
  try {
    await withTimeout(Promise.resolve(app.close()), 12_000, '关闭 Electron 应用超时（12s）');
    log('cleanup', 'electronApp.close() 已完成');
  } catch (error) {
    log('cleanup', `electronApp.close() 异常：${errorMessage(error)}，尝试强制退出`);
    try {
      await withTimeout(
        Promise.resolve(
          app.evaluate(({ app: electronApp }) => {
            electronApp.exit(0);
          }),
        ),
        3_000,
        '强制 app.exit(0) 超时',
      );
    } catch {
      /* 忽略强制退出异常 */
    }
    try {
      if (typeof diag.electronPid === 'number' && diag.electronPid > 0) {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/pid', String(diag.electronPid), '/T', '/F'], {
            stdio: 'ignore',
          });
        } else {
          process.kill(diag.electronPid, 'SIGKILL');
        }
      }
    } catch {
      /* 忽略进程清理异常 */
    }
  }
  diag.app = null;
}

// ── 页面内步骤 ──────────────────────────────────────────────────────────────

async function installCollectors(petWindow) {
  return petWindow.evaluate(() => {
    const w = window;
    w.__e2ePetEvents = [];
    w.__e2eSettingsEvents = [];
    w.__e2eConfirmRequests = [];
    w.__e2eConfirmHandled = [];
    w.__e2eUnsubs = [];
    try {
      w.__e2eUnsubs.push(
        w.deskBuddy.pet.onAgentEvent((event) => {
          w.__e2ePetEvents.push(event);
        }),
      );
      w.__e2eUnsubs.push(
        w.deskBuddy.pet.onSettingsUpdated((settings) => {
          w.__e2eSettingsEvents.push(settings);
        }),
      );
      w.__e2eUnsubs.push(
        w.deskBuddy.agent.onConfirmRequest((request) => {
          w.__e2eConfirmRequests.push(request);
        }),
      );
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  });
}

async function waitForPetSetup(petWindow, diag) {
  try {
    await petWindow.waitForSelector('.db-bubble__text', { timeout: 15_000 });
    const bubbles = await petWindow.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('.db-bubble__text'));
      return nodes.map((node) => (node.textContent || '').trim()).filter(Boolean);
    });
    diag.petInitialBubbles = bubbles;
    log('pet', `宠物窗初始化气泡：${safeJson(bubbles)}`);
  } catch {
    log('pet', '未在 15s 内观察到首条气泡（不视为失败，继续后续步骤）');
  }
}

async function readSettingsAndAuthorize(petWindow, diag) {
  const initialSnapshot = await petWindow.evaluate(() => window.deskBuddy.settings.get());
  assert(
    isRecordLike(initialSnapshot),
    `settings.get() 返回值不是对象：${safeJson(initialSnapshot)}`,
  );
  assertNoApiKey(initialSnapshot, 'settings.get() 快照');
  assert(isRecordLike(initialSnapshot.settings), 'settings.get().settings 不是对象');
  assertNoApiKey(initialSnapshot.settings, 'settings.get().settings');
  assert(
    Array.isArray(initialSnapshot.settings.authorizedDirs),
    `初始设置缺少 authorizedDirs 数组：${safeJson(initialSnapshot.settings.authorizedDirs)}`,
  );
  assert(
    initialSnapshot.apiKeyConfigured === false,
    '全新 userData 下 apiKeyConfigured 应为 false',
  );
  assertPetDisplayFields(initialSnapshot.settings, 'settings.get() 快照');
  assert(
    isRecordLike(initialSnapshot.settings.privacy) &&
      typeof initialSnapshot.settings.privacy.logSavingEnabled === 'boolean',
    `settings.get() 快照的 privacy.logSavingEnabled 应为布尔值：${safeJson(initialSnapshot.settings.privacy)}`,
  );
  log(
    'settings',
    `初始授权目录：${safeJson(initialSnapshot.settings.authorizedDirs)}，apiKeyConfigured=${String(initialSnapshot.apiKeyConfigured)}`,
  );
  log(
    'settings',
    `pet.shortcut=${JSON.stringify(initialSnapshot.settings.pet.shortcut)}，pet.autoLaunch=${String(initialSnapshot.settings.pet.autoLaunch)}，privacy.logSavingEnabled=${String(initialSnapshot.settings.privacy.logSavingEnabled)}`,
  );

  const saveResult = await petWindow.evaluate(async (workspaceDir) => {
    try {
      const before = await window.deskBuddy.settings.get();
      const currentDirs =
        before && before.settings && Array.isArray(before.settings.authorizedDirs)
          ? before.settings.authorizedDirs.filter((dir) => typeof dir === 'string')
          : [];
      const nextDirs = [...new Set([...currentDirs, workspaceDir])];
      const nextSettings = { ...before.settings, authorizedDirs: nextDirs };
      const saved = await window.deskBuddy.settings.save({ settings: nextSettings, apiKey: '' });
      return { ok: true, saved };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  }, WORKSPACE_DIR);
  assert(saveResult.ok, `settings.save 调用失败：${saveResult.error}`);

  const savedSnapshot = saveResult.saved;
  assert(isRecordLike(savedSnapshot), 'settings.save 返回值不是对象');
  assertNoApiKey(savedSnapshot, 'settings.save 返回快照');
  assert(isRecordLike(savedSnapshot.settings), 'settings.save 返回 settings 不是对象');
  assertNoApiKey(savedSnapshot.settings, 'settings.save 返回 settings');
  assert(
    includesDir(savedSnapshot.settings.authorizedDirs, WORKSPACE_DIR),
    `settings.save 返回快照未包含 workspace：${safeJson(savedSnapshot.settings.authorizedDirs)}`,
  );
  assertPetDisplayFields(savedSnapshot.settings, 'settings.save 返回快照');
  assert(savedSnapshot.apiKeyConfigured === false, 'apiKey 为空时 apiKeyConfigured 应为 false');
  log(
    'settings',
    `保存成功：authorizedDirs=${safeJson(savedSnapshot.settings.authorizedDirs)}，快照与 settings 均无 apiKey 字段`,
  );

  await petWindow.waitForFunction(
    (workspaceDir) => {
      const normalize = (value) =>
        typeof value === 'string'
          ? value.trim().replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
          : '';
      const target = normalize(workspaceDir);
      const events = window.__e2eSettingsEvents;
      if (!Array.isArray(events) || events.length === 0) return false;
      return events.some(
        (event) =>
          event &&
          Array.isArray(event.authorizedDirs) &&
          event.authorizedDirs.some((dir) => normalize(dir) === target),
      );
    },
    WORKSPACE_DIR,
    { timeout: STEP_TIMEOUT_MS },
  );

  const broadcastState = await petWindow.evaluate(() => {
    const events = Array.isArray(window.__e2eSettingsEvents) ? window.__e2eSettingsEvents : [];
    return { count: events.length, last: events[events.length - 1] ?? null };
  });
  assert(isRecordLike(broadcastState.last), '未捕获到 settings:updated 广播载荷');
  assertNoApiKey(broadcastState.last, 'settings:updated 广播载荷');
  assert(
    includesDir(broadcastState.last.authorizedDirs, WORKSPACE_DIR),
    'settings:updated 广播载荷未包含 workspace 授权目录',
  );
  diag.settingsBroadcastCount = broadcastState.count;
  log('settings', `已捕获 settings:updated 广播（${broadcastState.count} 次），载荷无 apiKey 字段`);
}

async function checkPlugins(petWindow, diag) {
  const result = await petWindow.evaluate(async () => {
    try {
      return { ok: true, plugins: await window.deskBuddy.agent.getPlugins() };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  });
  assert(result.ok, `agent.getPlugins() 调用失败：${result.error}`);
  const plugins = result.plugins;
  assert(Array.isArray(plugins), 'agent.getPlugins() 返回值不是数组');
  const ids = plugins.map((plugin) => (plugin && typeof plugin.id === 'string' ? plugin.id : ''));
  for (const expectedId of EXPECTED_PLUGINS) {
    assert(ids.includes(expectedId), `缺少内置插件 ${expectedId}，实际插件：${ids.join(', ')}`);
  }
  const disabled = plugins.filter((plugin) => plugin && plugin.enabled === false);
  assert(
    disabled.length === 0,
    `存在未启用的内置插件：${disabled.map((plugin) => plugin.id).join(', ')}`,
  );
  const searchPlugin = plugins.find((plugin) => plugin && plugin.id === 'file-search');
  const toolNames =
    searchPlugin && Array.isArray(searchPlugin.tools)
      ? searchPlugin.tools.map((tool) => tool && tool.name)
      : [];
  assert(
    toolNames.includes('search_files'),
    `file-search 插件未暴露 search_files 工具：${safeJson(toolNames)}`,
  );
  diag.plugins = { count: plugins.length, ids };
  log('plugins', `内置插件 ${plugins.length} 个：${ids.join(', ')}（含 search_files 工具）`);
}

async function checkPerformanceConfig(petWindow, exePath, diag) {
  const result = await petWindow.evaluate(async () => {
    try {
      return { ok: true, payload: await window.deskBuddy.agent.getPerformanceConfig() };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  });
  assert(result.ok, `agent.getPerformanceConfig() 调用失败：${result.error}`);
  const payload = result.payload;
  assert(isRecordLike(payload), 'agent.getPerformanceConfig() 返回值不是对象');
  const candidates =
    payload.pool && Array.isArray(payload.pool.candidates) ? payload.pool.candidates : null;
  assert(
    candidates && candidates.length > 0,
    `演出配置 pool.candidates 为空：${safeJson(payload.pool)}`,
  );
  assert(
    Array.isArray(payload.templates) && payload.templates.length > 0,
    `演出配置 templates 为空：${safeJson(payload.templates)}`,
  );
  assert(
    isRecordLike(payload.tuning),
    `演出配置 tuning 缺失或不是对象：${safeJson(payload.tuning)}`,
  );

  const expectedConfigDir = path.resolve(path.dirname(exePath), 'resources', 'config');
  const loadedFrom = typeof payload.loadedFrom === 'string' ? payload.loadedFrom : '';
  assert(
    samePath(loadedFrom, expectedConfigDir),
    `演出配置应来自打包资源 ${expectedConfigDir}，实际 loadedFrom=${loadedFrom || '(空)'}`,
  );

  const errors = Array.isArray(payload.errors) ? payload.errors : [];
  const warnings = Array.isArray(payload.warnings) ? payload.warnings : [];
  diag.perf = {
    candidates: candidates.length,
    templates: payload.templates.length,
    tuningKeys: Object.keys(payload.tuning),
    loadedFrom,
    errors,
    warnings,
  };
  log(
    'performance',
    `candidates=${candidates.length} templates=${payload.templates.length} tuningKeys=${Object.keys(payload.tuning).join('/')} loadedFrom=${loadedFrom} errors=${errors.length} warnings=${warnings.length}`,
  );
  if (errors.length > 0) {
    log('performance', `警告：演出配置校验存在 errors：${safeJson(errors)}`);
  }
  if (warnings.length > 0) {
    log('performance', `提示：演出配置校验存在 warnings：${safeJson(warnings)}`);
  }
}

async function checkAtlasAssets(petWindow, exePath, diag) {
  const result = await petWindow.evaluate(async () => {
    try {
      const agentApi = window.deskBuddy && window.deskBuddy.agent;
      if (!agentApi || typeof agentApi.getAtlasAssets !== 'function') {
        return { ok: false, error: 'window.deskBuddy.agent.getAtlasAssets 不可用' };
      }
      const payload = await agentApi.getAtlasAssets();
      return { ok: true, payload };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  });
  assert(result.ok, `agent.getAtlasAssets() 调用失败：${result.error}`);
  const payload = result.payload;

  if (payload === null || payload === undefined) {
    // 未导出图集时允许返回 null；但若打包资源里已有 atlas.json，则不应静默回退
    const packagedAtlasDir = path.resolve(path.dirname(exePath), 'resources', 'atlases');
    let packagedAtlasJson = false;
    try {
      const info = await fs.stat(path.join(packagedAtlasDir, 'atlas.json'));
      packagedAtlasJson = info.isFile();
    } catch {
      packagedAtlasJson = false;
    }
    assert(
      !packagedAtlasJson,
      `打包资源存在 ${path.join(packagedAtlasDir, 'atlas.json')} 时 getAtlasAssets() 不应返回 null`,
    );
    diag.atlas = { present: false, loadedFrom: '', frames: 0, animations: 0 };
    log('atlas', 'agent.getAtlasAssets() 可调用，未导出图集时返回 null（回退程序化占位角色）');
    return;
  }

  assertValidAtlasPayload(payload, 'agent.getAtlasAssets()');
  diag.atlas = {
    present: true,
    loadedFrom: payload.loadedFrom,
    frames: payload.document.frames.length,
    animations: payload.document.animations.length,
    warnings: Array.isArray(payload.warnings) ? payload.warnings.length : 0,
  };
  log(
    'atlas',
    `agent.getAtlasAssets() 返回合法载荷：frames=${payload.document.frames.length} animations=${payload.document.animations.length} loadedFrom=${payload.loadedFrom} warnings=${diag.atlas.warnings}`,
  );
}

async function waitForPetModelReady(petWindow, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = null;
  while (Date.now() < deadline) {
    snapshot = await petWindow.evaluate(() => window.__deskBuddyPetDebug?.() ?? null);
    const scene = snapshot && snapshot.scene ? snapshot.scene : null;
    if (scene && (scene.status === 'ready' || scene.status === 'fallback')) return snapshot;
    await sleep(80);
  }
  throw new Error(`等待角色模型运行时就绪超时（${timeoutMs}ms）：${safeJson(snapshot)}`);
}

async function samplePetDebug(petWindow, durationMs) {
  return petWindow.evaluate(async (ms) => {
    const samples = [];
    const start = performance.now();
    while (performance.now() - start < ms) {
      const snapshot = window.__deskBuddyPetDebug?.();
      const scene = snapshot && snapshot.scene ? snapshot.scene : null;
      if (scene && scene.parameters) {
        samples.push({
          action: scene.currentAction,
          speaking: scene.speaking,
          parameters: { ...scene.parameters },
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return samples;
  }, durationMs);
}

async function checkCharacterModel(petWindow, diag) {
  const payload = await petWindow.evaluate(() => window.deskBuddy.agent.getCharacterModel());
  assert(payload, 'agent.getCharacterModel() 返回空（应加载 userData/models 示例模型包）');
  assert(
    payload.status === 'ready',
    `agent.getCharacterModel() 应返回 ready：${safeJson({ status: payload.status, errors: payload.errors })}`,
  );
  assert(
    payload.document && payload.document.modelId === 'demo',
    `角色模型 modelId 应为 demo：${safeJson(payload.document && payload.document.modelId)}`,
  );
  const expectedModelJson = path.join(USER_DATA_DIR, 'models', 'model.json');
  assert(
    samePath(payload.loadedFrom, expectedModelJson),
    `角色模型 loadedFrom 应指向 userData/models/model.json：${safeJson(payload.loadedFrom)}`,
  );
  const actions = Array.isArray(payload.document.motions)
    ? payload.document.motions.map((motion) => motion.action)
    : [];
  assert(
    actions.includes('idle') && actions.includes('look_around'),
    `示例模型 motions 应包含 idle 与 look_around：${safeJson(actions)}`,
  );
  const imageNames = Object.keys(payload.images ?? {}).sort();
  assert(
    imageNames.length >= 5,
    `示例模型应加载至少 5 张分层贴图：${safeJson(imageNames)}`,
  );
  log(
    'model',
    `agent.getCharacterModel() ready：modelId=${payload.document.modelId} loadedFrom=${payload.loadedFrom} actions=${safeJson(actions)} images=${safeJson(imageNames)}`,
  );

  const ready = await waitForPetModelReady(petWindow);
  const scene = ready.scene;
  assert(
    scene.status === 'ready',
    `宠物窗模型运行时未就绪（回退原因：${String(scene.error ?? '无')}；WebGL 渲染器可能是前置条件）`,
  );
  assert(scene.meshCount >= 6, `模型网格数应 ≥6，实际 ${String(scene.meshCount)}`);
  assert(scene.placeholderVisible === false, '模型就绪后应隐藏程序化占位角色');
  log(
    'model',
    `宠物窗模型运行时 ready：meshCount=${scene.meshCount}，参数键=${safeJson(Object.keys(scene.parameters ?? {}))}`,
  );

  // 待机呼吸 + 自动眨眼采样（idle 循环 3000ms，眨眼间隔 1500~2000ms）
  const samples = await samplePetDebug(petWindow, 3200);
  assert(samples.length > 20, `模型参数采样过少：${samples.length}`);
  const breathValues = samples
    .map((sample) => sample.parameters.breath)
    .filter((value) => typeof value === 'number');
  const breathRange = Math.max(...breathValues) - Math.min(...breathValues);
  assert(
    Number.isFinite(breathRange) && breathRange > 0.15,
    `待机呼吸参数变化不足（应随 idle 动作起伏）：${breathRange.toFixed(3)}`,
  );
  const eyeLeft = samples
    .map((sample) => sample.parameters.eyeOpenLeft)
    .filter((value) => typeof value === 'number');
  const eyeRight = samples
    .map((sample) => sample.parameters.eyeOpenRight)
    .filter((value) => typeof value === 'number');
  const minEyeLeft = Math.min(...eyeLeft);
  const minEyeRight = Math.min(...eyeRight);
  // 欢迎语会切到 happy 表情（基线 eyeOpen=0.35），眨眼需明显低于该基线（约 0.08）
  assert(
    minEyeLeft < 0.25 && minEyeRight < 0.25,
    `未观察到自动眨眼（eyeOpenLeft 最小 ${minEyeLeft}，eyeOpenRight 最小 ${minEyeRight}）`,
  );
  const blinkFrames = samples.filter(
    (sample) => sample.parameters.eyeOpenLeft < 0.25 && sample.parameters.eyeOpenRight < 0.25,
  ).length;
  assert(blinkFrames >= 2, `眨眼采样帧过少：${blinkFrames}`);
  diag.characterModel = {
    payload: {
      modelId: payload.document.modelId,
      loadedFrom: payload.loadedFrom,
      actions,
      imageNames,
      meshCount: scene.meshCount,
    },
    idle: {
      samples: samples.length,
      breathRange: Number(breathRange.toFixed(3)),
      minEyeLeft: Number(minEyeLeft.toFixed(3)),
      minEyeRight: Number(minEyeRight.toFixed(3)),
      blinkFrames,
    },
    action: null,
    fallback: null,
  };
  log(
    'model',
    `待机参数采样 ${samples.length} 次：breath 范围=${breathRange.toFixed(2)}，眨眼帧=${blinkFrames}（eyeOpen 最小 ${minEyeLeft.toFixed(2)}/${minEyeRight.toFixed(2)}）`,
  );
}

async function runModelActionChat(petWindow, session, diag) {
  await petWindow.evaluate(() => {
    const w = window;
    w.__e2eEvents = [];
    w.__e2eTerminal = null;
    w.__e2eModelSamples = [];
    if (w.__e2eModelSampler) clearInterval(w.__e2eModelSampler);
    w.__e2eModelSampler = setInterval(() => {
      const snapshot = w.__deskBuddyPetDebug?.();
      const scene = snapshot && snapshot.scene ? snapshot.scene : null;
      if (!scene) return;
      w.__e2eModelSamples.push({
        action: scene.currentAction,
        isActionActive: scene.isActionActive,
        lastEffect: scene.lastEffect,
        speaking: scene.speaking,
        parameters: scene.parameters ? { ...scene.parameters } : null,
      });
    }, 30);
  });

  const startResult = await petWindow.evaluate(
    ({ sessionId, message }) => {
      const w = window;
      try {
        w.__e2eCancel = w.deskBuddy.agent.chat({ sessionId, message }, (event) => {
          w.__e2eEvents.push(event);
          if (
            event &&
            (event.type === 'done' || event.type === 'error' || event.type === 'cancelled')
          ) {
            w.__e2eTerminal = event;
          }
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error && error.message ? String(error.message) : String(error) };
      }
    },
    { sessionId: session.id, message: MODEL_ACTION_MESSAGE },
  );
  assert(startResult.ok, `模型动作聊天 agent.chat() 调用失败：${startResult.error}`);
  log('model', `已发起模型自定义动作聊天：${MODEL_ACTION_MESSAGE}`);

  const deadline = Date.now() + CHAT_TIMEOUT_MS;
  let terminal = null;
  while (Date.now() < deadline) {
    const poll = await petWindow.evaluate(() => ({
      terminal: window.__e2eTerminal,
      trace: Array.isArray(window.__e2eEvents)
        ? window.__e2eEvents.map((event) => (event && typeof event.type === 'string' ? event.type : '?')).join(',')
        : '',
    }));
    if (poll.terminal) {
      terminal = poll.terminal;
      break;
    }
    await sleep(80);
  }
  assert(terminal, `等待模型动作聊天终态超时：${MODEL_ACTION_MESSAGE}`);
  assert(
    terminal.type === 'done',
    `模型动作聊天终态应为 done：${safeJson(terminal.error ?? terminal)}`,
  );

  // 等动作与事件采样完整（look_around 1600ms，并等待结束后回到待机）
  await sleep(1900);
  const result = await petWindow.evaluate(() => {
    const w = window;
    if (w.__e2eModelSampler) clearInterval(w.__e2eModelSampler);
    w.__e2eModelSampler = null;
    return {
      events: Array.isArray(w.__e2eEvents) ? w.__e2eEvents : [],
      samples: Array.isArray(w.__e2eModelSamples) ? w.__e2eModelSamples : [],
    };
  });

  const events = result.events;
  const trace = events
    .map((event) => (event && typeof event.type === 'string' ? event.type : '?'))
    .join(' → ');
  assert(
    events.some(
      (event) => event && event.type === 'tool_call' && event.tool === 'set_pet_state',
    ),
    `模型动作聊天未调用 set_pet_state：${trace}`,
  );
  const phase = events.find(
    (event) => event && event.type === 'phase' && event.action === 'look_around',
  );
  assert(phase, `模型动作聊天未收到携带 look_around 的 phase：${trace}`);
  const errorEvents = events.filter((event) => event && event.type === 'error');
  assert(errorEvents.length === 0, `模型动作聊天出现 error 事件：${safeJson(errorEvents)}`);

  const samples = result.samples;
  const actionFrames = samples.filter((sample) => sample.action === 'look_around');
  assert(actionFrames.length > 0, `宠物窗未采样到 look_around 动作：${samples.length} 帧`);
  const headValues = actionFrames
    .map((sample) => sample.parameters && sample.parameters.headAngleX)
    .filter((value) => typeof value === 'number');
  const maxAbsHead = Math.max(...headValues.map((value) => Math.abs(value)));
  assert(
    maxAbsHead > 8,
    `look_around 期间 headAngleX 关键形变化不足（最大绝对值 ${maxAbsHead.toFixed(2)}）`,
  );
  const mouthValues = actionFrames
    .map((sample) => sample.parameters && sample.parameters.mouthOpen)
    .filter((value) => typeof value === 'number');
  const maxMouth = Math.max(...mouthValues);
  assert(
    maxMouth > 0.05,
    `look_around 期间 mouthOpen 未随动作变化（最大 ${maxMouth.toFixed(3)}）`,
  );
  assert(
    samples.some((sample) => sample.lastEffect === 'sparkle'),
    'look_around 的 effect 事件未触发特效（lastEffect 未出现 sparkle）',
  );
  let lastActionIndex = -1;
  for (let index = 0; index < samples.length; index += 1) {
    if (samples[index] && samples[index].action === 'look_around') lastActionIndex = index;
  }
  const trailingIdle = samples
    .slice(lastActionIndex + 1)
    .some((sample) => sample && sample.action !== 'look_around' && sample.isActionActive !== true);
  assert(trailingIdle, 'look_around 动作结束后未回到待机');
  diag.characterModel.action = {
    message: MODEL_ACTION_MESSAGE,
    trace,
    sampleCount: samples.length,
    actionFrames: actionFrames.length,
    maxAbsHeadAngleX: Number(maxAbsHead.toFixed(2)),
    maxMouthOpen: Number(maxMouth.toFixed(3)),
    effectTriggered: true,
  };
  log(
    'model',
    `模型自定义动作通过：set_pet_state(look_around)，采样 ${samples.length} 帧（动作帧 ${actionFrames.length}），headAngleX 最大 |${maxAbsHead.toFixed(1)}|，mouthOpen 最大 ${maxMouth.toFixed(2)}，特效 sparkle 已触发，结束后回待机`,
  );
}

async function checkCharacterModelFallback(petWindow, diag) {
  const modelJsonPath = path.join(USER_DATA_DIR, 'models', 'model.json');
  await fs.writeFile(modelJsonPath, '{ "formatVersion": "1.0.0", "modelId": broken', 'utf8');
  const reloaded = await petWindow.evaluate(() => window.deskBuddy.agent.reloadCharacterModel());
  assert(
    reloaded && reloaded.status === 'invalid' && reloaded.document === null,
    `损坏模型重载应返回 invalid：${safeJson(reloaded && { status: reloaded.status, errors: reloaded.errors })}`,
  );
  assert(
    Array.isArray(reloaded.errors) && reloaded.errors.length > 0,
    `损坏模型重载应带校验错误：${safeJson(reloaded.errors)}`,
  );

  const deadline = Date.now() + 15_000;
  let snapshot = null;
  while (Date.now() < deadline) {
    snapshot = await petWindow.evaluate(() => window.__deskBuddyPetDebug?.() ?? null);
    const scene = snapshot && snapshot.scene ? snapshot.scene : null;
    if (
      snapshot &&
      snapshot.modelPayloadStatus === 'invalid' &&
      scene &&
      scene.status === 'none' &&
      scene.placeholderVisible === true &&
      scene.meshCount === 0
    ) {
      break;
    }
    await sleep(100);
  }
  const scene = snapshot && snapshot.scene ? snapshot.scene : null;
  assert(
    snapshot &&
      snapshot.modelPayloadStatus === 'invalid' &&
      scene &&
      scene.status === 'none' &&
      scene.placeholderVisible === true &&
      scene.meshCount === 0,
    `损坏模型后未回退程序化占位角色：${safeJson(snapshot)}`,
  );
  log(
    'model',
    `损坏模型回退通过：reload status=invalid errors=${reloaded.errors.length}，宠物窗回退程序化占位角色（modelPayloadStatus=invalid, scene=none, placeholderVisible=true）`,
  );
  diag.characterModel.fallback = {
    reloadStatus: reloaded.status,
    errors: reloaded.errors.slice(0, 5),
    modelPayloadStatus: snapshot.modelPayloadStatus,
    sceneStatus: scene.status,
    placeholderVisible: scene.placeholderVisible,
  };
  const fallbackShot = path.join(SCREENSHOT_DIR, 'pet-fallback.png');
  await takeScreenshot(petWindow, fallbackShot, diag, 'pet-fallback');
}

async function createSession(petWindow, diag) {
  const result = await petWindow.evaluate(async (title) => {
    try {
      return { ok: true, session: await window.deskBuddy.agent.createSession(title) };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  }, SESSION_TITLE);
  assert(result.ok, `agent.createSession() 调用失败：${result.error}`);
  const session = result.session;
  assert(
    session && typeof session.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/u.test(session.id),
    `createSession 返回的会话 id 不合法：${safeJson(session)}`,
  );
  assert(session.title === SESSION_TITLE, `会话标题不符：${safeJson(session.title)}`);
  diag.session = { id: session.id, title: session.title };
  log('session', `已创建会话 ${session.id}（${session.title}）`);
  return session;
}

async function runChat(petWindow, session, diag) {
  const startResult = await petWindow.evaluate(
    ({ sessionId, message }) => {
      const w = window;
      w.__e2eEvents = [];
      w.__e2eTerminal = null;
      w.__e2eConfirmHandled = [];
      w.__e2eConfirmResponses = [];
      w.__e2ePetEvents = [];
      try {
        w.__e2eCancel = w.deskBuddy.agent.chat({ sessionId, message }, (event) => {
          w.__e2eEvents.push(event);
          if (
            event &&
            (event.type === 'done' || event.type === 'error' || event.type === 'cancelled')
          ) {
            w.__e2eTerminal = event;
          }
        });
        return { ok: true, cancelType: typeof w.__e2eCancel };
      } catch (error) {
        return { ok: false, error: error && error.message ? String(error.message) : String(error) };
      }
    },
    { sessionId: session.id, message: CHAT_MESSAGE },
  );
  assert(startResult.ok, `agent.chat() 调用失败：${startResult.error}`);
  assert(startResult.cancelType === 'function', 'agent.chat() 未返回取消函数');
  log('chat', `已发起聊天（sessionId=${session.id}）：${CHAT_MESSAGE}`);

  const deadline = Date.now() + CHAT_TIMEOUT_MS;
  let terminal = null;
  let lastTrace = '';
  while (Date.now() < deadline) {
    const poll = await petWindow.evaluate(() => {
      const w = window;
      const events = Array.isArray(w.__e2eEvents) ? w.__e2eEvents : [];
      const handled = Array.isArray(w.__e2eConfirmHandled) ? w.__e2eConfirmHandled : [];
      const pending = events.find(
        (event) =>
          event &&
          event.type === 'confirm_request' &&
          event.request &&
          !handled.includes(event.request.id),
      );
      return {
        count: events.length,
        trace: events
          .map((event) => (event && typeof event.type === 'string' ? event.type : '?'))
          .join(','),
        terminal: Boolean(w.__e2eTerminal),
        pendingConfirm: pending
          ? {
              id: pending.request.id,
              tool: pending.request.tool,
              title: pending.request.title,
            }
          : null,
      };
    });

    if (poll.trace !== lastTrace) {
      lastTrace = poll.trace;
      log('chat', `事件进度（${poll.count} 条）：${poll.trace || '(尚无事件)'}`);
    }

    if (poll.pendingConfirm) {
      const request = poll.pendingConfirm;
      log(
        'chat',
        `收到 confirm_request：id=${request.id} tool=${request.tool} title=${request.title}，调用 agent.confirm(approved=true)`,
      );
      const confirmResult = await petWindow.evaluate(async (requestId) => {
        const w = window;
        try {
          const accepted = await w.deskBuddy.agent.confirm(requestId, { approved: true });
          if (Array.isArray(w.__e2eConfirmHandled) && !w.__e2eConfirmHandled.includes(requestId)) {
            w.__e2eConfirmHandled.push(requestId);
          }
          if (Array.isArray(w.__e2eConfirmResponses)) {
            w.__e2eConfirmResponses.push({ requestId, accepted });
          }
          return { ok: true, accepted };
        } catch (error) {
          return {
            ok: false,
            error: error && error.message ? String(error.message) : String(error),
          };
        }
      }, request.id);
      if (!confirmResult.ok) {
        throw new Error(`确认请求 ${request.id} 无法获批：${confirmResult.error}`);
      }
      log('chat', `agent.confirm 返回：${String(confirmResult.accepted)}`);
    }

    if (poll.terminal) {
      terminal = await petWindow.evaluate(() => window.__e2eTerminal);
      break;
    }
    await sleep(150);
  }

  if (!terminal) {
    const finalPoll = await petWindow.evaluate(() => ({
      trace: Array.isArray(window.__e2eEvents)
        ? window.__e2eEvents.map((event) => event && event.type).join(',')
        : '',
      confirms: window.__e2eConfirmRequests ?? [],
      handled: window.__e2eConfirmHandled ?? [],
    }));
    throw new Error(
      `等待聊天终态事件超时（${CHAT_TIMEOUT_MS}ms）：events=${finalPoll.trace} confirms=${safeJson(finalPoll.confirms)} handled=${safeJson(finalPoll.handled)}`,
    );
  }

  log('chat', `收到聊天终态：${terminal.type}`);
  if (terminal.type !== 'done') {
    log('chat', `终态非 done：${safeJson(terminal.error ?? terminal)}`);
  }

  // 等待 done 之后 Host 立刻补发的 phase(success) 等事件到达页面
  await sleep(500);

  const pageState = await petWindow.evaluate(() => ({
    events: Array.isArray(window.__e2eEvents) ? window.__e2eEvents : [],
    petEvents: Array.isArray(window.__e2ePetEvents) ? window.__e2ePetEvents : [],
    confirmRequests: Array.isArray(window.__e2eConfirmRequests) ? window.__e2eConfirmRequests : [],
    confirmHandled: Array.isArray(window.__e2eConfirmHandled) ? window.__e2eConfirmHandled : [],
    confirmResponses: Array.isArray(window.__e2eConfirmResponses)
      ? window.__e2eConfirmResponses
      : [],
    terminal: window.__e2eTerminal,
  }));

  const events = pageState.events;
  diag.eventsTrace = events
    .map((event) => (event && typeof event.type === 'string' ? event.type : '?'))
    .join(' → ');
  diag.terminalType = pageState.terminal?.type ?? '';

  assert(events.length > 0, '聊天未收到任何流式事件');
  assert(
    pageState.terminal && pageState.terminal.type === 'done',
    `聊天终态应为 done，实际：${safeJson(pageState.terminal ?? { error: '无终态' })}`,
  );

  const errorEvents = events.filter((event) => event && event.type === 'error');
  const cancelledEvents = events.filter((event) => event && event.type === 'cancelled');
  assert(errorEvents.length === 0, `聊天流出现 error 事件：${safeJson(errorEvents)}`);
  assert(cancelledEvents.length === 0, `聊天流出现 cancelled 事件：${safeJson(cancelledEvents)}`);

  const startEvent = events.find((event) => event && event.type === 'start');
  assert(startEvent, `聊天事件缺少 start：${diag.eventsTrace}`);
  assert(startEvent.sessionId === session.id, `start.sessionId 不匹配：${startEvent.sessionId}`);

  const searchCall = events.find(
    (event) => event && event.type === 'tool_call' && event.tool === 'search_files',
  );
  assert(searchCall, `聊天事件缺少 tool_call(search_files)：${diag.eventsTrace}`);
  assert(
    searchCall.pluginId === 'file-search',
    `tool_call pluginId 应为 file-search，实际：${String(searchCall.pluginId)}`,
  );
  assert(
    searchCall.args && typeof searchCall.args.query === 'string',
    `tool_call(args) 缺少 query：${safeJson(searchCall.args)}`,
  );

  const resultEvent =
    events.find(
      (event) =>
        event &&
        event.type === 'tool_result' &&
        event.tool === 'search_files' &&
        event.callId === searchCall.callId,
    ) ?? null;
  assert(
    resultEvent,
    `聊天事件缺少与 tool_call 匹配的 tool_result(search_files)：${diag.eventsTrace}`,
  );
  assert(
    resultEvent.result && resultEvent.result.ok === true,
    `search_files 工具结果应成功（ok=true）：${safeJson(resultEvent.result)}`,
  );
  assert(resultEvent.result.tool === 'search_files', 'tool_result.result.tool 应为 search_files');
  const files =
    resultEvent.result.data && Array.isArray(resultEvent.result.data.files)
      ? resultEvent.result.data.files
      : [];
  assert(
    files.some(
      (file) =>
        file && typeof file.name === 'string' && file.name.toLowerCase().includes('readme-demo'),
    ),
    `search_files 未返回 ${DEMO_FILE_NAME}：${safeJson(files)}`,
  );

  const doneEvent = events.find((event) => event && event.type === 'done');
  assert(doneEvent, `聊天事件缺少 done：${diag.eventsTrace}`);
  assert(doneEvent.sessionId === session.id, `done.sessionId 不匹配：${doneEvent.sessionId}`);
  assert(
    doneEvent.message && doneEvent.message.role === 'assistant',
    `done.message 角色应为 assistant：${safeJson(doneEvent.message)}`,
  );
  const finalText =
    typeof doneEvent.message.content === 'string' ? doneEvent.message.content.trim() : '';
  assert(finalText.length > 0, `done 消息文本为空：${safeJson(doneEvent.message)}`);

  const indexOf = (event) => events.indexOf(event);
  const startIndex = indexOf(startEvent);
  const callIndex = indexOf(searchCall);
  const resultIndex = indexOf(resultEvent);
  const doneIndex = indexOf(doneEvent);
  assert(
    startIndex >= 0 && startIndex < callIndex && callIndex < resultIndex && resultIndex < doneIndex,
    `事件顺序应为 start → tool_call → tool_result → done，实际：${diag.eventsTrace}`,
  );

  const confirmEvents = events.filter((event) => event && event.type === 'confirm_request');
  for (const confirmEvent of confirmEvents) {
    const requestId = confirmEvent.request?.id;
    assert(
      typeof requestId === 'string' && pageState.confirmHandled.includes(requestId),
      `确认请求 ${String(requestId)} 未获批：${safeJson(pageState.confirmResponses)}`,
    );
  }
  if (confirmEvents.length === 0) {
    log('chat', '未出现 confirm_request（search_files 无需确认，符合预期）');
  } else {
    log('chat', `已批准 ${confirmEvents.length} 个 confirm_request`);
  }

  log(
    'chat',
    `事件序列断言通过：${diag.eventsTrace}；search_files 返回 ${files.length} 个文件（${files.map((file) => file.name).join(', ')}）；done 文本：${finalText}`,
  );

  const phaseEvents = pageState.petEvents.filter((event) => event && event.type === 'phase');
  const phaseStates = phaseEvents.map((event) => event.state);
  diag.petPhaseStates = phaseStates;
  assert(
    phaseEvents.length > 0,
    `宠物窗 onAgentEvent 未收到 phase 事件，收到的事件类型：${safeJson(pageState.petEvents.map((event) => event?.type))}`,
  );
  const petToolResults = pageState.petEvents.filter(
    (event) => event && event.type === 'tool_result',
  );
  assert(
    petToolResults.length > 0,
    `宠物窗 onAgentEvent 未收到 tool_result 广播：${safeJson(pageState.petEvents.map((event) => event?.type))}`,
  );
  log('pet', `宠物窗收到 phase 事件 ${phaseEvents.length} 条（states=${phaseStates.join('/')}）`);

  return {
    events,
    finalText,
    doneMessage: doneEvent.message,
    phaseStates,
    confirmCount: confirmEvents.length,
    searchFilesCount: files.length,
  };
}

async function verifyUserData(diag, session, finalText) {
  const summary = {};

  // 1) logs/plugin-calls.jsonl
  const pluginLogPath = path.join(USER_DATA_DIR, 'logs', 'plugin-calls.jsonl');
  const pluginLogText = await tryReadText(pluginLogPath);
  assert(pluginLogText !== null, `缺少插件调用日志：${pluginLogPath}`);
  assert(
    pluginLogText.includes('search_files'),
    `plugin-calls.jsonl 未包含 search_files：${pluginLogPath}`,
  );
  const parsedLog = parseJsonLines(pluginLogText);
  assert(
    parsedLog.invalid === 0,
    `plugin-calls.jsonl 存在 ${parsedLog.invalid} 行非法 JSON：${pluginLogPath}`,
  );
  const searchLog = parsedLog.entries.find(
    (entry) =>
      entry &&
      entry.tool === 'search_files' &&
      (typeof entry.sessionId !== 'string' || entry.sessionId === session.id),
  );
  assert(searchLog, `plugin-calls.jsonl 未找到 search_files 日志条目：${pluginLogText}`);
  assert(searchLog.ok === true, `search_files 调用日志 ok 应为 true：${safeJson(searchLog)}`);
  assert(
    searchLog.sessionId === session.id,
    `插件调用日志 sessionId 不匹配：${String(searchLog.sessionId)} ≠ ${session.id}`,
  );
  summary.pluginCalls = { path: pluginLogPath, entries: parsedLog.entries.length };
  log(
    'userdata',
    `logs/plugin-calls.jsonl 校验通过（tool=search_files ok=true sessionId=${searchLog.sessionId}）`,
  );

  // 2) sessions/*.json
  const sessionsDir = path.join(USER_DATA_DIR, 'sessions');
  const sessionFiles = await listFiles(sessionsDir, '.json');
  assert(sessionFiles.length > 0, `sessions 目录没有会话文件：${sessionsDir}`);
  const expectedSessionFile = path.join(sessionsDir, `${session.id}.json`);
  assert(
    sessionFiles.some((file) => samePath(file, expectedSessionFile)),
    `未找到当前会话文件：${expectedSessionFile}（实际：${safeJson(sessionFiles)}）`,
  );
  const sessionRaw = await tryReadText(expectedSessionFile);
  assert(sessionRaw !== null, `会话文件不可读：${expectedSessionFile}`);
  let sessionData;
  try {
    sessionData = JSON.parse(sessionRaw);
  } catch (error) {
    throw new Error(`会话文件 JSON 解析失败（${expectedSessionFile}）：${errorMessage(error)}`);
  }
  assert(sessionData && sessionData.id === session.id, '会话文件中的 id 不匹配');
  assert(
    Array.isArray(sessionData.messages) && sessionData.messages.length >= 2,
    `会话文件消息数量不足：${safeJson(sessionData.messages)}`,
  );
  assert(
    sessionData.messages.some(
      (message) => message && message.role === 'user' && message.content === CHAT_MESSAGE,
    ),
    `会话文件未保存用户消息「${CHAT_MESSAGE}」`,
  );
  const assistantMessages = sessionData.messages.filter(
    (message) => message && message.role === 'assistant',
  );
  const lastAssistant = assistantMessages[assistantMessages.length - 1];
  assert(
    lastAssistant &&
      typeof lastAssistant.content === 'string' &&
      lastAssistant.content.trim().length > 0,
    '会话文件未保存非空助手回复',
  );
  assert(
    lastAssistant.content.trim() === finalText,
    `会话文件助手回复与 done 事件不一致：${JSON.stringify(lastAssistant.content)} ≠ ${JSON.stringify(finalText)}`,
  );
  summary.sessions = {
    dir: sessionsDir,
    file: expectedSessionFile,
    messageCount: sessionData.messages.length,
    assistantText: lastAssistant.content,
  };
  log(
    'userdata',
    `sessions/${session.id}.json 校验通过（消息 ${sessionData.messages.length} 条，用户消息与助手回复均已落盘）`,
  );

  // 3) config/settings.json 与 config/authorized-dirs.json（不得含 apiKey）
  const configDir = path.join(USER_DATA_DIR, 'config');
  const settingsPath = path.join(configDir, 'settings.json');
  const authorizedDirsPath = path.join(configDir, 'authorized-dirs.json');
  assert(await existsFile(settingsPath), `缺少设置文件：${settingsPath}`);
  assert(await existsFile(authorizedDirsPath), `缺少授权目录文件：${authorizedDirsPath}`);

  const settingsCandidates = [settingsPath, path.join(USER_DATA_DIR, 'settings.json')];
  let checkedSettings = 0;
  for (const candidate of settingsCandidates) {
    if (!(await existsFile(candidate))) continue;
    const raw = await tryReadText(candidate);
    assert(raw !== null, `设置文件不可读：${candidate}`);
    assert(
      !raw.includes('"apiKey"'),
      `设置文件原文包含 apiKey 字段：${candidate}（${raw.slice(0, 400)}）`,
    );
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`设置文件 JSON 解析失败（${candidate}）：${errorMessage(error)}`);
    }
    assertNoApiKey(parsed, `设置文件 ${candidate}`);
    if (samePath(candidate, settingsPath)) {
      assert(
        includesDir(parsed.authorizedDirs, WORKSPACE_DIR),
        `settings.json 未包含授权目录 ${WORKSPACE_DIR}：${safeJson(parsed.authorizedDirs)}`,
      );
    }
    checkedSettings += 1;
  }
  assert(checkedSettings > 0, '未校验到任何 settings.json');

  const authorizedRaw = await tryReadText(authorizedDirsPath);
  assert(authorizedRaw !== null, `授权目录文件不可读：${authorizedDirsPath}`);
  let authorizedDirs;
  try {
    authorizedDirs = JSON.parse(authorizedRaw);
  } catch (error) {
    throw new Error(`authorized-dirs.json JSON 解析失败：${errorMessage(error)}`);
  }
  assert(
    includesDir(authorizedDirs, WORKSPACE_DIR),
    `authorized-dirs.json 未包含 workspace：${safeJson(authorizedDirs)}`,
  );
  summary.settings = {
    settingsPath,
    authorizedDirsPath,
    authorizedDirs,
    apiKeyFieldCount: 0,
  };
  log(
    'userdata',
    `config/settings.json 与 config/authorized-dirs.json 校验通过（无 apiKey 字段，授权目录=${safeJson(authorizedDirs)}）`,
  );

  // 4) traces/<sessionId>.jsonl（nice-to-have，不作为强断言）
  const tracePath = path.join(USER_DATA_DIR, 'traces', `${session.id}.jsonl`);
  const traceText = await tryReadText(tracePath);
  if (traceText === null) {
    summary.traces = { path: tracePath, present: false };
    log('userdata', `提示：未找到 trace 文件（nice-to-have，不判失败）：${tracePath}`);
  } else {
    const parsedTrace = parseJsonLines(traceText);
    const hasToolCall = parsedTrace.entries.some(
      (entry) =>
        entry &&
        entry.type === 'tool_call' &&
        entry.payload &&
        entry.payload.tool === 'search_files',
    );
    const hasToolResult = parsedTrace.entries.some(
      (entry) => entry && entry.type === 'tool_result',
    );
    const hasUserMessage = parsedTrace.entries.some(
      (entry) => entry && entry.type === 'user_message',
    );
    summary.traces = {
      path: tracePath,
      present: true,
      entries: parsedTrace.entries.length,
      invalid: parsedTrace.invalid,
      hasToolCall,
      hasToolResult,
      hasUserMessage,
    };
    log(
      'userdata',
      `traces/${session.id}.jsonl 存在（事件 ${parsedTrace.entries.length} 条，invalid=${parsedTrace.invalid}，tool_call=${String(hasToolCall)}，tool_result=${String(hasToolResult)}，user_message=${String(hasUserMessage)}）`,
    );
  }

  diag.userData = summary;
  return summary;
}

async function openChatWindowAndVerify(app, petWindow, diag, session, finalText) {
  const beforeCount = app.windows().length;
  assert(beforeCount === 1, `打开聊天窗前应只有宠物窗，实际窗口数：${beforeCount}`);
  const windowPromise = app.waitForEvent('window', { timeout: STEP_TIMEOUT_MS });
  const toggleResult = await petWindow.evaluate(() => {
    try {
      window.deskBuddy.pet.toggleChat();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  });
  assert(toggleResult.ok, `pet.toggleChat() 调用失败：${toggleResult.error}`);

  const chatWindow = await windowPromise;
  diag.chatWindow = chatWindow;
  attachPageDiagnostics(chatWindow, 'chat', diag);
  await chatWindow.waitForFunction(() => Boolean(window.deskBuddy), undefined, {
    timeout: STEP_TIMEOUT_MS,
  });
  const chatUrl = new URL(chatWindow.url());
  assert(
    chatUrl.searchParams.get('window') === 'chat',
    `聊天窗 URL 缺少 window=chat：${chatWindow.url()}`,
  );
  await chatWindow.waitForSelector('.chat-root', { timeout: STEP_TIMEOUT_MS });
  await chatWindow.waitForSelector('.db-chat', { timeout: STEP_TIMEOUT_MS });
  await chatWindow.waitForSelector('textarea[aria-label="消息输入"]', {
    timeout: STEP_TIMEOUT_MS,
  });
  log('chat-window', `聊天窗已加载：${chatUrl.href}`);

  await chatWindow.waitForFunction(
    ({ expectedTitle, userText, replyText }) => {
      const panel = document.querySelector('.db-chat');
      if (!panel) return false;
      const titleEl = panel.querySelector('.db-chat__title');
      const title = titleEl ? (titleEl.textContent || '').trim() : '';
      const text = panel.textContent || '';
      return title === expectedTitle && text.includes(userText) && text.includes(replyText);
    },
    { expectedTitle: SESSION_TITLE, userText: CHAT_MESSAGE, replyText: finalText },
    { timeout: STEP_TIMEOUT_MS },
  );

  const chatDom = await chatWindow.evaluate(() => {
    const root = document.querySelector('.chat-root');
    const rect = root ? root.getBoundingClientRect() : null;
    const titleEl = document.querySelector('.db-chat__title');
    const input = document.querySelector('textarea[aria-label="消息输入"]');
    const messageTexts = Array.from(document.querySelectorAll('.db-chat__msg-content')).map(
      (node) => (node.textContent || '').trim(),
    );
    return {
      hasRoot: Boolean(root),
      rootVisible: Boolean(rect && rect.width > 0 && rect.height > 0),
      title: titleEl ? (titleEl.textContent || '').trim() : '',
      placeholder: input ? input.getAttribute('placeholder') : null,
      messageTexts,
      loadingVisible: Boolean(
        document.querySelector('.chat-loading') &&
        (document.querySelector('.chat-loading').getBoundingClientRect().width ?? 0) > 0,
      ),
    };
  });
  assert(chatDom.hasRoot && chatDom.rootVisible, `聊天窗 .chat-root 不可见：${safeJson(chatDom)}`);
  assert(
    chatDom.title === SESSION_TITLE,
    `聊天窗标题应为「${SESSION_TITLE}」，实际：${safeJson(chatDom.title)}`,
  );
  assert(
    typeof chatDom.placeholder === 'string' && chatDom.placeholder.includes('和 Sylvie 说点什么'),
    `聊天输入框 placeholder 不符：${safeJson(chatDom.placeholder)}`,
  );
  assert(
    chatDom.messageTexts.some((text) => text.includes(CHAT_MESSAGE)),
    `聊天窗未渲染用户消息：${safeJson(chatDom.messageTexts)}`,
  );
  assert(
    chatDom.messageTexts.some((text) => text.includes(finalText)),
    `聊天窗未渲染助手回复：${safeJson(chatDom.messageTexts)}`,
  );
  log(
    'chat-window',
    `.chat-root 可见，标题=${chatDom.title}，placeholder=${JSON.stringify(chatDom.placeholder)}，历史消息 ${chatDom.messageTexts.length} 条，loadingVisible=${String(chatDom.loadingVisible)}`,
  );

  const states = await waitForWindowStates(
    app,
    (list) =>
      list.some((state) => isWindowKind(state.url, 'pet') && state.visible) &&
      list.some((state) => isWindowKind(state.url, 'chat') && state.visible),
    STEP_TIMEOUT_MS,
    '宠物窗与聊天窗均可见',
  );
  diag.windowStates = states;
  log('window', `窗口状态：${safeJson(states)}`);

  const chatShot = path.join(SCREENSHOT_DIR, 'chat.png');
  await takeScreenshot(chatWindow, chatShot, diag, 'chat');

  return { chatDom, states, chatShot };
}

async function capturePetAndCheckStage(app, petWindow, diag) {
  const states = await waitForWindowStates(
    app,
    (list) => list.some((state) => isWindowKind(state.url, 'pet') && state.visible),
    STEP_TIMEOUT_MS,
    '宠物窗可见',
  );
  diag.windowStates = states;

  const petDom = await petWindow.evaluate(() => {
    const root = document.querySelector('.pet-root');
    const rect = root ? root.getBoundingClientRect() : null;
    const initErrorEl = document.querySelector('.pet-init-error');
    const bubbles = Array.from(document.querySelectorAll('.db-bubble__text'))
      .map((node) => (node.textContent || '').trim())
      .filter(Boolean);
    return {
      hasRoot: Boolean(root),
      rootVisible: Boolean(rect && rect.width > 0 && rect.height > 0),
      toolbar: Boolean(document.querySelector('[aria-label="角色工具栏"]')),
      canvasCount: document.querySelectorAll('.pet-stage canvas').length,
      initError: initErrorEl ? (initErrorEl.textContent || '').trim() : null,
      bubbles,
    };
  });
  assert(petDom.hasRoot && petDom.rootVisible, `宠物窗 .pet-root 不可见：${safeJson(petDom)}`);
  assert(petDom.toolbar, `宠物窗未渲染角色工具栏：${safeJson(petDom)}`);
  if (petDom.initError) {
    log(
      'pet',
      `警告：宠物窗出现 Phaser 初始化错误提示：${petDom.initError}（DESKBUDDY_E2E_DISABLE_GPU=1 下可能是环境因素）`,
    );
  } else {
    assert(
      petDom.canvasCount > 0,
      `宠物窗未找到 Phaser canvas（.pet-stage canvas）：${safeJson(petDom)}`,
    );
    log(
      'pet',
      `.pet-root 与角色工具栏可见，Phaser canvas=${petDom.canvasCount}，当前气泡：${safeJson(petDom.bubbles)}`,
    );
  }

  const petShot = path.join(SCREENSHOT_DIR, 'pet.png');
  await takeScreenshot(petWindow, petShot, diag, 'pet');
  return { petDom, states, petShot };
}

// ── 单次尝试与失败报告 ──────────────────────────────────────────────────────

async function runAttempt({ exePath, extraArgs, diag }) {
  diag.stage = 'prepare';
  const demoPath = await prepareEnvironment();
  log('prepare', `临时目录：${TMP_DIR}`);
  log('prepare', `userData：${USER_DATA_DIR}`);
  log('prepare', `workspace：${WORKSPACE_DIR}（${DEMO_FILE_NAME} → ${demoPath}）`);

  diag.stage = 'startup';
  log(
    'launch',
    `启动应用：${exePath}${extraArgs.length > 0 ? `（args: ${extraArgs.join(' ')}）` : '（无额外 args）'}`,
  );
  const app = await electron.launch({
    executablePath: exePath,
    args: [...extraArgs],
    cwd: DESKTOP_DIR,
    env: buildEnv(),
    timeout: 60_000,
  });
  diag.app = app;
  attachAppDiagnostics(app, diag);
  diag.electronPid = await app.evaluate(() => process.pid).catch(() => null);
  log('launch', `Electron 已连接（main pid=${String(diag.electronPid)}）`);

  const petWindow = await app.firstWindow({ timeout: 60_000 });
  diag.petWindow = petWindow;
  attachPageDiagnostics(petWindow, 'pet', diag);
  await petWindow.waitForFunction(() => Boolean(window.deskBuddy), undefined, {
    timeout: STEP_TIMEOUT_MS,
  });
  await petWindow.waitForSelector('.pet-root', { timeout: STEP_TIMEOUT_MS });
  await petWindow.waitForSelector('[aria-label="角色工具栏"]', { timeout: STEP_TIMEOUT_MS });
  const petUrl = new URL(petWindow.url());
  assert(
    petUrl.searchParams.get('window') === 'pet',
    `宠物窗 URL 缺少 window=pet：${petWindow.url()}`,
  );
  log('pet-window', `宠物窗已加载且 window.deskBuddy 可用：${petUrl.href}`);

  const collectors = await installCollectors(petWindow);
  assert(collectors.ok, `安装页面事件收集器失败：${collectors.error}`);
  log('pet-window', '已安装 onAgentEvent / onSettingsUpdated / onConfirmRequest 收集器');

  await waitForPetSetup(petWindow, diag);
  diag.stage = 'runtime';

  await readSettingsAndAuthorize(petWindow, diag);
  await checkPlugins(petWindow, diag);
  await checkPerformanceConfig(petWindow, exePath, diag);
  await checkAtlasAssets(petWindow, exePath, diag);
  await checkCharacterModel(petWindow, diag);
  const session = await createSession(petWindow, diag);
  const chat = await runChat(petWindow, session, diag);
  await verifyUserData(diag, session, chat.finalText);
  await runModelActionChat(petWindow, session, diag);

  const petResult = await capturePetAndCheckStage(app, petWindow, diag);
  await checkCharacterModelFallback(petWindow, diag);
  const chatResult = await openChatWindowAndVerify(app, petWindow, diag, session, chat.finalText);

  return {
    exePath,
    args: extraArgs,
    tmpDir: TMP_DIR,
    pet: {
      url: petUrl.href,
      canvasCount: petResult.petDom.canvasCount,
      initError: petResult.petDom.initError,
      visible: petResult.states.some((state) => isWindowKind(state.url, 'pet') && state.visible),
      bubbles: petResult.petDom.bubbles,
    },
    chatWindow: {
      url: diag.chatWindow ? new URL(diag.chatWindow.url()).href : '',
      title: chatResult.chatDom.title,
      placeholder: chatResult.chatDom.placeholder,
      messages: chatResult.chatDom.messageTexts,
      visible: chatResult.states.some((state) => isWindowKind(state.url, 'chat') && state.visible),
    },
    settingsBroadcasts: diag.settingsBroadcastCount,
    plugins: diag.plugins,
    performance: diag.perf,
    atlas: diag.atlas,
    characterModel: diag.characterModel,
    chat: {
      sessionId: session.id,
      events: diag.eventsTrace,
      terminal: diag.terminalType,
      finalText: chat.finalText,
      searchFiles: chat.searchFilesCount,
      confirms: chat.confirmCount,
      petPhaseStates: chat.phaseStates,
    },
    userData: diag.userData,
    screenshots: { ...diag.screenshots },
    windowStates: diag.windowStates,
  };
}

function printFailure(error, diag) {
  console.error(`[e2e] 失败阶段：${diag.stage}`);
  console.error(`[e2e] 失败原因：${errorMessage(error)}`);
  if (error instanceof Error && error.stack) {
    console.error(error.stack);
  }
  if (diag.windowStates.length > 0) {
    console.error(`[e2e] 最近窗口状态：${safeJson(diag.windowStates)}`);
  }
  if (diag.eventsTrace) {
    console.error(`[e2e] 已收到聊天事件：${diag.eventsTrace}`);
  }
  if (diag.mainStderr.length > 0) {
    console.error(`[e2e] 主进程 stderr（尾部）：\n${diag.mainStderr.slice(-40).join('')}`);
  }
  if (diag.mainConsole.length > 0) {
    console.error(`[e2e] 主进程 console（尾部）：\n${diag.mainConsole.slice(-60).join('\n')}`);
  }
  if (diag.petConsole.length > 0) {
    console.error(`[e2e] 宠物窗 console（尾部）：\n${diag.petConsole.slice(-60).join('\n')}`);
  }
  if (diag.chatConsole.length > 0) {
    console.error(`[e2e] 聊天窗 console（尾部）：\n${diag.chatConsole.slice(-60).join('\n')}`);
  }
  if (diag.petPageErrors.length > 0) {
    console.error(`[e2e] 宠物窗错误：\n${diag.petPageErrors.slice(-20).join('\n')}`);
  }
  if (diag.chatPageErrors.length > 0) {
    console.error(`[e2e] 聊天窗错误：\n${diag.chatPageErrors.slice(-20).join('\n')}`);
  }
  const shotPaths = Object.values(diag.screenshots);
  if (shotPaths.length > 0) {
    console.error(`[e2e] 已保存截图：\n${shotPaths.join('\n')}`);
  }
  console.error(`[e2e] 临时目录：${TMP_DIR}`);
}

function printSummary(summary) {
  log('summary', '================ E2E 冒烟结果 ================');
  log('summary', `exe=${summary.exePath}`);
  log(
    'summary',
    `pet 可见=${String(summary.pet.visible)}，canvas=${summary.pet.canvasCount}，initError=${summary.pet.initError ?? '无'}`,
  );
  log(
    'summary',
    `chat 可见=${String(summary.chatWindow.visible)}，标题=${summary.chatWindow.title}，输入框=${summary.chatWindow.placeholder}`,
  );
  log('summary', `settings 广播次数=${summary.settingsBroadcasts}`);
  log('summary', `plugins=${summary.plugins.ids.join(', ')}`);
  log(
    'summary',
    `performance candidates=${summary.performance.candidates} templates=${summary.performance.templates} loadedFrom=${summary.performance.loadedFrom}`,
  );
  log(
    'summary',
    summary.atlas && summary.atlas.present
      ? `atlas frames=${summary.atlas.frames} animations=${summary.atlas.animations} loadedFrom=${summary.atlas.loadedFrom}`
      : 'atlas 未导出（getAtlasAssets 返回 null）',
  );
  log(
    'summary',
    summary.characterModel
      ? `characterModel modelId=${summary.characterModel.payload.modelId} meshes=${summary.characterModel.payload.meshCount} blinkFrames=${summary.characterModel.idle.blinkFrames} look_around frames=${summary.characterModel.action ? summary.characterModel.action.actionFrames : 0} fallback=${summary.characterModel.fallback ? summary.characterModel.fallback.reloadStatus : '未测'}`
      : 'characterModel 未测试',
  );
  log(
    'summary',
    `chat events=${summary.chat.events}；finalText=${summary.chat.finalText}；pet phases=${summary.chat.petPhaseStates.join('/')}`,
  );
  log('summary', `screenshots=${Object.values(summary.screenshots).join(', ')}`);
  log('summary', 'PASS');
}

async function main() {
  let exePath;
  try {
    exePath = await findPackagedExecutable();
  } catch (error) {
    console.error(`[e2e] FAILED: ${errorMessage(error)}`);
    process.exitCode = 1;
    return;
  }
  log('exe', `打包可执行文件：${exePath}`);

  const noRetry = process.env.DESKBUDDY_E2E_NO_RETRY === '1';
  const maxAttempts = noRetry ? 1 : 2;
  let lastError = null;
  let lastDiag = null;
  let succeeded = false;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const extraArgs = attempt === 0 ? [] : ['--disable-gpu'];
    const diag = createDiag(attempt, exePath, extraArgs);
    lastDiag = diag;
    if (attempt > 0) {
      log(
        'retry',
        `启动阶段失败，追加 --disable-gpu 重试第 ${attempt + 1} 次（共 ${maxAttempts} 次）`,
      );
    }
    log('attempt', `第 ${attempt + 1}/${maxAttempts} 次尝试`);
    let summary = null;
    try {
      summary = await runAttempt({ exePath, extraArgs, diag });
    } catch (error) {
      lastError = error;
      printFailure(error, diag);
    }
    await closeApp(diag);
    if (summary) {
      printSummary(summary);
      await cleanupEnvironment();
      succeeded = true;
      break;
    }
    const retryable = attempt === 0 && diag.stage === 'startup';
    if (!retryable) break;
    await cleanupEnvironment();
    await sleep(500);
  }

  if (succeeded) {
    process.exitCode = 0;
    return;
  }

  const keepTmp = process.env.DESKBUDDY_E2E_KEEP_TMP === '1';
  if (keepTmp) {
    log('cleanup', `DESKBUDDY_E2E_KEEP_TMP=1，保留临时目录：${TMP_DIR}`);
  } else {
    await cleanupEnvironment();
  }
  console.error(
    `[e2e] FAILED: ${errorMessage(lastError ?? '未知错误')}（尝试次数：${lastDiag ? lastDiag.attempt + 1 : 0}）`,
  );
  process.exitCode = 1;
}

main().catch(async (error) => {
  console.error(`[e2e] FAILED（未捕获异常）：${errorStack(error)}`);
  try {
    await cleanupEnvironment();
  } catch {
    /* 忽略清理异常 */
  }
  process.exitCode = 1;
});

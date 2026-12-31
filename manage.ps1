<#
.SYNOPSIS
    Sylvie DeskBuddy 本地开发、构建、测试与数据备份运维脚本（桌面端 + 素材与演出编辑器）。

.DESCRIPTION
    在仓库根目录封装 deskbuddy-monorepo 的常用操作：查看环境与产物状态、安装依赖、
    启动桌面端 / 编辑器 / Slidev 产品演示开发服务、打包桌面端、构建编辑器、生成安装包、运行测试与
    质量检查、Electron E2E 冒烟、打开编辑器或已打包应用、查看插件调用日志、
    备份演出配置 / 图集 / 用户数据以及清理构建产物。
    所有命令均在 deskbuddy-monorepo/ 下通过 pnpm 执行，无需 Docker。

.PARAMETER Action
    默认 status：
      status    查看运行环境、依赖、打包产物、编辑器服务、演出配置、图集、用户数据与最近备份
      install   安装依赖（pnpm install）
      dev       在新 PowerShell 窗口启动桌面端 / 编辑器开发服务
      slides    在新 PowerShell 窗口启动 Slidev 产品演示（demos/slidev，默认端口 3030）
      build     打包桌面端（electron-forge package）与构建编辑器（next build）
      make      生成安装包（Windows 为 NSIS 安装包；macOS/Linux 由 Forge makers 输出）
      test      运行全仓 Vitest 单元测试
      lint      运行全仓 ESLint（--max-warnings 0）
      typecheck 运行全仓 TypeScript 类型检查
      check     依次执行 typecheck、lint、test
      e2e       运行打包产物 Electron Playwright 冒烟（mock LLM；缺少产物时自动先打包）
      open      在浏览器打开编辑器页面 / 启动已打包的桌面应用（编辑器未启动时不打开浏览器）
      logs      查看桌面端用户数据中的插件调用日志（logs/plugin-calls.jsonl）
      backup    打包演出配置、图集与用户数据（默认不含 API Key 密文）到 backups/
      clean     清理构建产物（.vite、out、.next、.turbo、coverage）
      help      显示用法摘要

.PARAMETER Target
    desktop / editor / all，默认 all。
    dev / build / test / lint / typecheck / check / open / clean 按目标过滤；
    make 与 e2e 仅针对桌面端。clean 在 all 时同时清理根目录 Turborepo 缓存（.turbo）。

.PARAMETER Force
    build 时忽略 Turborepo 缓存强制重建；clean 时跳过确认直接清理。

.PARAMETER Follow
    logs 是否持续跟踪新写入的日志（类似 tail -f）。

.PARAMETER Tail
    logs 显示末尾行数，默认 200。

.PARAMETER NoBuild
    e2e 在缺少打包产物时不自动执行桌面端打包，直接报错退出。

.PARAMETER KeepTmp
    e2e 失败后保留临时 userData 与工作目录，便于排查（DESKBUDDY_E2E_KEEP_TMP=1；成功时仍会清理）。

.PARAMETER NoRetry
    e2e 启动阶段失败时不重试（DESKBUDDY_E2E_NO_RETRY=1）。

.PARAMETER Exe
    e2e 指定打包后的可执行文件路径（映射 DESKBUDDY_E2E_EXE）；提供后跳过自动查找。

.PARAMETER IncludeSecrets
    backup 时一并备份 config/api-key.enc（仅当该文件存在时）。该文件由 Electron safeStorage
    加密，通常只能在本机当前系统用户下解密，请谨慎保管备份包。

.PARAMETER UserData
    覆盖桌面端用户数据目录（默认读取 DESKBUDDY_USER_DATA 或 %APPDATA%\<productName>）。
    用于 status / logs / backup，便于排查隔离环境或自定义目录。

.EXAMPLE
    pwsh ./manage.ps1 status

.EXAMPLE
    pwsh ./manage.ps1 install

.EXAMPLE
    pwsh ./manage.ps1 dev -Target desktop

.EXAMPLE
    pwsh ./manage.ps1 dev -Target editor

.EXAMPLE
    pwsh ./manage.ps1 slides

.EXAMPLE
    pwsh ./manage.ps1 build -Target desktop -Force

.EXAMPLE
    pwsh ./manage.ps1 build -Target editor

.EXAMPLE
    pwsh ./manage.ps1 make

.EXAMPLE
    pwsh ./manage.ps1 test -Target editor

.EXAMPLE
    pwsh ./manage.ps1 check

.EXAMPLE
    pwsh ./manage.ps1 e2e

.EXAMPLE
    pwsh ./manage.ps1 e2e -Exe "deskbuddy-monorepo/apps/desktop/out/Sylvie DeskBuddy-win32-x64/SylvieDeskBuddy.exe"

.EXAMPLE
    pwsh ./manage.ps1 open -Target editor

.EXAMPLE
    pwsh ./manage.ps1 logs -Tail 50 -Follow

.EXAMPLE
    pwsh ./manage.ps1 backup

.EXAMPLE
    pwsh ./manage.ps1 backup -IncludeSecrets -UserData "D:\deskbuddy-userdata"

.EXAMPLE
    pwsh ./manage.ps1 clean
#>
#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('status', 'install', 'dev', 'slides', 'build', 'make', 'test', 'lint', 'typecheck', 'check', 'e2e', 'open', 'logs', 'backup', 'clean', 'help')]
    [string]$Action = 'status',

    [ValidateSet('desktop', 'editor', 'all')]
    [string]$Target = 'all',

    [switch]$Force,
    [switch]$Follow,

    [ValidateRange(1, 10000)]
    [int]$Tail = 200,

    [switch]$NoBuild,
    [switch]$KeepTmp,
    [switch]$NoRetry,
    [switch]$IncludeSecrets,

    [string]$UserData = '',
    [string]$Exe = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptRoot = $PSScriptRoot
$MonorepoRoot = Join-Path $ScriptRoot 'deskbuddy-monorepo'
$DesktopRoot = Join-Path $MonorepoRoot 'apps/desktop'
$EditorRoot = Join-Path $MonorepoRoot 'apps/editor'
$ConfigDir = Join-Path $DesktopRoot 'config'
$AtlasDir = Join-Path $DesktopRoot 'src/renderer/phaser/assets/atlases'
$DesktopOutDir = Join-Path $DesktopRoot 'out'
$BackupRoot = Join-Path $ScriptRoot 'backups'
$EditorPort = 5180
$EditorUrl = "http://127.0.0.1:$EditorPort"
$SlidesPort = 3030
$SlidesUrl = "http://localhost:$SlidesPort"
$PackagedExecutableName = if ($IsWindows) { 'SylvieDeskBuddy.exe' } else { 'SylvieDeskBuddy' }

# ── 通用工具 ────────────────────────────────────────────────────────────────

function Assert-NodePrerequisites {
    if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
        throw '未找到 pnpm，请安装 Node.js 后执行 corepack enable。'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $MonorepoRoot 'package.json'))) {
        throw "未找到 monorepo 目录：$MonorepoRoot"
    }
}

function Invoke-Pnpm {
    param([Parameter(Mandatory)][string[]]$PnpmArgs)

    Push-Location -LiteralPath $MonorepoRoot
    try {
        & pnpm @PnpmArgs
        if ($LASTEXITCODE -ne 0) {
            throw "pnpm $($PnpmArgs -join ' ') 执行失败（退出码 $LASTEXITCODE）。"
        }
    }
    finally {
        Pop-Location
    }
}

function Initialize-Dependencies {
    if (-not (Test-Path -LiteralPath (Join-Path $MonorepoRoot 'node_modules'))) {
        Write-Host '未检测到 node_modules，先执行 pnpm install ...' -ForegroundColor Yellow
        Invoke-Pnpm -PnpmArgs @('install')
    }
}

function Get-TargetList {
    switch ($Target) {
        'desktop' { return 'desktop' }
        'editor' { return 'editor' }
        default { return @('desktop', 'editor') }
    }
}

function Get-ProductName {
    $packageJson = Join-Path $DesktopRoot 'package.json'
    try {
        $json = Get-Content -LiteralPath $packageJson -Raw -Encoding utf8 | ConvertFrom-Json
        if ($json.PSObject.Properties['productName'] -and $json.productName) {
            return [string]$json.productName
        }
    }
    catch {
        # 读取失败时使用默认名称
    }
    return 'Sylvie DeskBuddy'
}

function Resolve-FullPath {
    param([Parameter(Mandatory)][string]$Path)
    return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
}

function Get-UserDataEnvOverride {
    $raw = $env:DESKBUDDY_USER_DATA
    if ($raw -and $raw.Trim().Length -gt 0) {
        return (Resolve-FullPath -Path $raw.Trim())
    }
    return $null
}

function Get-UserDataDir {
    if ($UserData.Trim().Length -gt 0) {
        return (Resolve-FullPath -Path $UserData.Trim())
    }
    $envOverride = Get-UserDataEnvOverride
    if ($null -ne $envOverride) {
        return $envOverride
    }

    $productName = Get-ProductName
    $base = ''
    if ($IsWindows) {
        $base = $env:APPDATA
        if (-not $base) { $base = [System.Environment]::GetFolderPath('ApplicationData') }
    }
    elseif ($IsMacOS) {
        $base = Join-Path $HOME 'Library/Application Support'
    }
    elseif ($env:XDG_CONFIG_HOME) {
        $base = $env:XDG_CONFIG_HOME
    }
    else {
        $base = Join-Path $HOME '.config'
    }
    if (-not $base) {
        $base = Join-Path $HOME '.config'
    }
    return (Join-Path $base $productName)
}

function Get-EffectiveConfigDir {
    $fromEnv = $env:DESKBUDDY_CONFIG_DIR
    if ($fromEnv -and $fromEnv.Trim().Length -gt 0) {
        return (Resolve-FullPath -Path $fromEnv.Trim())
    }
    return $ConfigDir
}

function Resolve-PackagedExecutable {
    if (-not (Test-Path -LiteralPath $DesktopOutDir)) {
        return $null
    }
    $candidates = Get-ChildItem -LiteralPath $DesktopOutDir -Recurse -File -Filter $PackagedExecutableName -ErrorAction SilentlyContinue |
        Where-Object {
            # 仅排除应用 resources 目录内的同名文件，避免仓库路径本身含 resources 目录时误过滤
            $relative = [System.IO.Path]::GetRelativePath($DesktopOutDir, $_.FullName)
            $segments = $relative -split '[\\/]'
            return ($segments -notcontains 'resources')
        }
    $first = $candidates | Sort-Object FullName | Select-Object -First 1
    if ($null -eq $first) {
        return $null
    }
    return $first.FullName
}

function Get-AtlasSource {
    $fromEnv = $env:DESKBUDDY_ATLAS_DIR
    if ($fromEnv -and $fromEnv.Trim().Length -gt 0) {
        $envDir = Resolve-FullPath -Path $fromEnv.Trim()
        if (Test-Path -LiteralPath $envDir) {
            return [pscustomobject]@{ Dir = $envDir; Label = 'DESKBUDDY_ATLAS_DIR' }
        }
    }

    $userAtlasDir = Join-Path (Get-UserDataDir) 'atlases'
    if (Test-Path -LiteralPath (Join-Path $userAtlasDir 'atlas.json')) {
        return [pscustomobject]@{ Dir = $userAtlasDir; Label = '用户数据 atlases' }
    }

    if (Test-Path -LiteralPath (Join-Path $AtlasDir 'atlas.json')) {
        return [pscustomobject]@{ Dir = $AtlasDir; Label = '仓库图集目录（开发或重新打包后生效）' }
    }

    $packagedExe = Resolve-PackagedExecutable
    if ($packagedExe) {
        $packagedAtlasDir = Join-Path (Split-Path -Parent $packagedExe) 'resources/atlases'
        if (Test-Path -LiteralPath $packagedAtlasDir) {
            return [pscustomobject]@{ Dir = $packagedAtlasDir; Label = '打包资源 atlases' }
        }
    }

    return $null
}

function Test-TcpPort {
    param(
        [Parameter(Mandatory)][string]$Address,
        [Parameter(Mandatory)][int]$Port,
        [int]$TimeoutMs = 400
    )

    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $task = $client.ConnectAsync($Address, $Port)
        if (-not $task.Wait($TimeoutMs)) {
            return $false
        }
        return $client.Connected
    }
    catch {
        return $false
    }
    finally {
        $client.Dispose()
    }
}

function Get-JsonValue {
    param([Parameter(Mandatory)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) {
        return $null
    }
    try {
        # -NoEnumerate + 一元逗号：避免单元素 JSON 数组被 PowerShell 管道拆包为普通对象
        $value = Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json -NoEnumerate
        return ,$value
    }
    catch {
        return $null
    }
}

function Get-CollectionCount {
    param($Value)

    if ($null -eq $Value) {
        return $null
    }
    if ($Value -is [System.Collections.IList]) {
        return $Value.Count
    }
    foreach ($key in @('entries', 'items')) {
        if ($Value.PSObject.Properties[$key]) {
            $inner = $Value.$key
            if ($null -ne $inner) {
                return @($inner).Count
            }
        }
    }
    return $null
}

function Copy-DirectoryContents {
    param(
        [Parameter(Mandatory)][string]$Source,
        [Parameter(Mandatory)][string]$Destination,
        [string[]]$Exclude = @()
    )

    if (-not (Test-Path -LiteralPath $Source)) {
        return
    }
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    $items = Get-ChildItem -LiteralPath $Source -Force -ErrorAction SilentlyContinue
    foreach ($item in $items) {
        if ($Exclude -contains $item.Name) {
            continue
        }
        Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $Destination $item.Name) -Recurse -Force
    }
}

# ── 状态展示 ────────────────────────────────────────────────────────────────

function Write-AccessUrls {
    $targets = @(Get-TargetList)
    $userDataDir = Get-UserDataDir

    Write-Host ''
    Write-Host '常用地址与目录：' -ForegroundColor Cyan
    if ($targets -contains 'editor') {
        $running = Test-TcpPort -Address '127.0.0.1' -Port $EditorPort
        $state = if ($running) { '运行中' } else { '未启动' }
        $color = if ($running) { 'Green' } else { 'DarkGray' }
        Write-Host "  编辑器       $EditorUrl（$state）" -ForegroundColor $color
    }
    if ($targets -contains 'desktop') {
        $packagedExe = Resolve-PackagedExecutable
        if ($packagedExe) {
            Write-Host "  桌面端产物   $packagedExe"
        }
        else {
            Write-Host "  桌面端产物   未打包（$DesktopOutDir）" -ForegroundColor DarkGray
        }
    }
    Write-Host "  演出配置目录 $(Get-EffectiveConfigDir)"
    Write-Host "  图集目录     $AtlasDir"
    Write-Host "  用户数据目录 $userDataDir"
    Write-Host "  备份目录     $BackupRoot"
}

function Write-Status {
    $targets = @(Get-TargetList)
    Write-Host 'Sylvie DeskBuddy 状态' -ForegroundColor Cyan
    Write-Host ''

    # 运行环境
    Write-Host '运行环境：' -ForegroundColor Cyan
    if (Get-Command node -ErrorAction SilentlyContinue) {
        Write-Host "  Node.js      $(& node --version 2>$null)"
    }
    else {
        Write-Host '  Node.js      未安装' -ForegroundColor Red
    }
    if (Get-Command pnpm -ErrorAction SilentlyContinue) {
        Write-Host "  pnpm         $(& pnpm --version 2>$null)"
    }
    else {
        Write-Host '  pnpm         未安装（请安装 Node.js 后执行 corepack enable）' -ForegroundColor Red
    }
    Write-Host "  PowerShell   $($PSVersionTable.PSVersion)"
    Write-Host "  仓库目录     $ScriptRoot"
    Write-Host ''

    # 依赖
    Write-Host '依赖：' -ForegroundColor Cyan
    if (Test-Path -LiteralPath (Join-Path $MonorepoRoot 'node_modules')) {
        Write-Host '  node_modules 已安装' -ForegroundColor Green
    }
    else {
        Write-Host '  node_modules 未安装（执行：pwsh ./manage.ps1 install）' -ForegroundColor Yellow
    }
    Write-Host ''

    # 桌面端
    if ($targets -contains 'desktop') {
        Write-Host '桌面端：' -ForegroundColor Cyan
        $packagedExe = Resolve-PackagedExecutable
        if ($packagedExe) {
            Write-Host "  打包产物     $packagedExe" -ForegroundColor Green
        }
        else {
            Write-Host '  打包产物     未打包（执行：pwsh ./manage.ps1 build -Target desktop）' -ForegroundColor Yellow
        }

        $atlasSource = Get-AtlasSource
        if ($null -ne $atlasSource) {
            $atlasJsonPath = Join-Path $atlasSource.Dir 'atlas.json'
            if (Test-Path -LiteralPath $atlasJsonPath) {
                Write-Host "  图集         已放置 atlas.json（$($atlasSource.Label)：$($atlasSource.Dir)）" -ForegroundColor Green
            }
            else {
                Write-Host "  图集         $($atlasSource.Label) 未包含 atlas.json（$($atlasSource.Dir)）" -ForegroundColor Yellow
            }
        }
        else {
            Write-Host '  图集         未放置图集（使用程序化占位角色）' -ForegroundColor DarkGray
        }

        $configDir = Get-EffectiveConfigDir
        $configFromEnv = ($env:DESKBUDDY_CONFIG_DIR -and $env:DESKBUDDY_CONFIG_DIR.Trim().Length -gt 0)
        if (-not (Test-Path -LiteralPath $configDir)) {
            Write-Host "  演出配置     目录不存在：$configDir$(if ($configFromEnv) { '（来自 DESKBUDDY_CONFIG_DIR）' } else { '' })" -ForegroundColor Yellow
        }
        else {
            $configParts = @()
            $pool = Get-JsonValue -Path (Join-Path $configDir 'performance-pool.json')
            $poolCount = $null
            if ($null -ne $pool -and $pool.PSObject.Properties['candidates']) {
                $poolCount = @($pool.candidates).Count
            }
            if ($null -ne $poolCount) { $configParts += "候选池 $poolCount 条" }

            $templates = Get-JsonValue -Path (Join-Path $configDir 'line-templates.json')
            $templateCount = $null
            if ($null -ne $templates -and $templates.PSObject.Properties['templates']) {
                $templateCount = @($templates.templates).Count
            }
            if ($null -ne $templateCount) { $configParts += "台词模板 $templateCount 条" }

            $tuningPath = Join-Path $configDir 'performance/tuning.json'
            if (Test-Path -LiteralPath $tuningPath) { $configParts += '调参已配置' }

            if ($configParts.Count -gt 0) {
                $configSuffix = if ($configFromEnv) { "（来自 DESKBUDDY_CONFIG_DIR：$configDir）" } else { '' }
                Write-Host "  演出配置     $($configParts -join ' · ')$configSuffix"
            }
            else {
                Write-Host '  演出配置     未找到内置配置（将回退 core 默认值）' -ForegroundColor Yellow
            }
        }
        Write-Host ''
    }

    # 编辑器
    if ($targets -contains 'editor') {
        Write-Host '编辑器：' -ForegroundColor Cyan
        $editorRunning = Test-TcpPort -Address '127.0.0.1' -Port $EditorPort
        if ($editorRunning) {
            Write-Host "  服务地址     $EditorUrl（运行中）" -ForegroundColor Green
        }
        else {
            Write-Host "  服务地址     $EditorUrl（未启动）" -ForegroundColor DarkGray
        }
        if (Test-Path -LiteralPath (Join-Path $EditorRoot '.next/BUILD_ID')) {
            Write-Host '  生产构建     .next 已构建' -ForegroundColor Green
        }
        else {
            Write-Host '  生产构建     未构建（执行：pwsh ./manage.ps1 build -Target editor）' -ForegroundColor DarkGray
        }
        Write-Host ''
    }

    # 用户数据
    Write-Host '用户数据：' -ForegroundColor Cyan
    $userDataDir = Get-UserDataDir
    if (Test-Path -LiteralPath $userDataDir) {
        Write-Host "  目录         $userDataDir" -ForegroundColor Green
        $sessionCount = @(Get-ChildItem -LiteralPath (Join-Path $userDataDir 'sessions') -Filter '*.json' -File -ErrorAction SilentlyContinue).Count
        $noteCount = @(Get-ChildItem -LiteralPath (Join-Path $userDataDir 'notes') -Filter '*.md' -File -Recurse -ErrorAction SilentlyContinue).Count
        $memoryCount = Get-CollectionCount -Value (Get-JsonValue -Path (Join-Path $userDataDir 'memory/entries.json'))
        $todoCount = Get-CollectionCount -Value (Get-JsonValue -Path (Join-Path $userDataDir 'todo/items.json'))
        $memoryText = if ($null -ne $memoryCount) { "$memoryCount 条" } else { '无数据' }
        $todoText = if ($null -ne $todoCount) { "$todoCount 条" } else { '无数据' }
        Write-Host "  内容         会话 $sessionCount 个 · 笔记 $noteCount 篇 · 记忆 $memoryText · 待办 $todoText"
    }
    else {
        Write-Host "  目录         $userDataDir（未创建，首次运行后生成）" -ForegroundColor DarkGray
    }
    Write-Host ''

    # 最近备份
    Write-Host '备份：' -ForegroundColor Cyan
    $latestBackup = $null
    if (Test-Path -LiteralPath $BackupRoot) {
        $latestBackup = Get-ChildItem -LiteralPath $BackupRoot -Filter '*.zip' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
    }
    if ($null -ne $latestBackup) {
        Write-Host "  最近备份     $($latestBackup.Name)（$($latestBackup.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))）"
    }
    else {
        Write-Host '  最近备份     暂无（执行：pwsh ./manage.ps1 backup）' -ForegroundColor DarkGray
    }

    Write-AccessUrls
}

# ── 各操作 ──────────────────────────────────────────────────────────────────

function Invoke-DevMode {
    Assert-NodePrerequisites
    Initialize-Dependencies

    $targets = @(Get-TargetList)
    $pwshPath = (Get-Process -Id $PID).Path
    if (-not $pwshPath) { $pwshPath = 'pwsh' }

    # 相对路径的 DESKBUDDY_USER_DATA 按调用者当前目录解析后以绝对路径传给子进程，
    # 与 status / logs / backup 的目录口径保持一致（桌面端进程自身 cwd 不同）。
    $previousUserDataEnv = $env:DESKBUDDY_USER_DATA
    $normalizedUserDataEnv = Get-UserDataEnvOverride
    if ($null -ne $normalizedUserDataEnv) {
        $env:DESKBUDDY_USER_DATA = $normalizedUserDataEnv
    }
    $started = 0
    try {
        foreach ($item in $targets) {
            if ($item -eq 'desktop') {
                Write-Host "启动桌面端开发（pnpm dev）：$MonorepoRoot" -ForegroundColor Cyan
                Start-Process -FilePath $pwshPath -WorkingDirectory $MonorepoRoot -ArgumentList @('-NoExit', '-Command', 'pnpm dev') | Out-Null
                $started++
            }
            else {
                if (Test-TcpPort -Address '127.0.0.1' -Port $EditorPort) {
                    Write-Host "编辑器端口 $EditorPort 已被占用，跳过启动编辑器开发服务（如已在运行可忽略）。" -ForegroundColor Yellow
                    continue
                }
                Write-Host "启动编辑器开发（pnpm dev:editor）：$EditorUrl" -ForegroundColor Cyan
                Start-Process -FilePath $pwshPath -WorkingDirectory $MonorepoRoot -ArgumentList @('-NoExit', '-Command', 'pnpm dev:editor') | Out-Null
                $started++
            }
        }
    }
    finally {
        $env:DESKBUDDY_USER_DATA = $previousUserDataEnv
    }

    if ($started -gt 0) {
        Write-Host '已在新 PowerShell 窗口启动开发服务；Ctrl+C 结束对应窗口即可。' -ForegroundColor Green
    }
    else {
        Write-Host '未启动新的开发服务，已有服务继续运行。' -ForegroundColor Yellow
    }
    if ($targets -contains 'editor') {
        Write-Host "编辑器地址：$EditorUrl" -ForegroundColor Cyan
    }
}

function Invoke-Slides {
    Assert-NodePrerequisites
    Initialize-Dependencies

    if (Test-TcpPort -Address '127.0.0.1' -Port $SlidesPort) {
        Write-Host "Slidev 端口 $SlidesPort 已被占用，跳过启动（如演示已在运行可直接访问）。" -ForegroundColor Yellow
        Write-Host "演示地址：$SlidesUrl" -ForegroundColor Cyan
        return
    }

    $pwshPath = (Get-Process -Id $PID).Path
    if (-not $pwshPath) { $pwshPath = 'pwsh' }

    Write-Host "启动 Slidev 产品演示（pnpm dev:slides）：$SlidesUrl" -ForegroundColor Cyan
    Start-Process -FilePath $pwshPath -WorkingDirectory $MonorepoRoot -ArgumentList @('-NoExit', '-Command', 'pnpm dev:slides') | Out-Null
    Write-Host '已在新 PowerShell 窗口启动 Slidev；Ctrl+C 结束对应窗口即可。' -ForegroundColor Green
    Write-Host "演示地址：$SlidesUrl" -ForegroundColor Cyan
}

function Invoke-TurboTask {
    param(
        [Parameter(Mandatory)][string]$Task,
        [string[]]$Targets = @()
    )

    $taskArgs = @('exec', 'turbo', 'run', $Task)
    $taskTargets = @(if ($Targets.Count -gt 0) { $Targets } else { Get-TargetList })
    if ($taskTargets.Count -eq 1) {
        $taskArgs += "--filter=@deskbuddy/$($taskTargets[0])"
    }
    if ($Force) {
        $taskArgs += '--force'
    }
    Invoke-Pnpm -PnpmArgs $taskArgs
}

function Invoke-Build {
    param([string[]]$Targets = @())

    Assert-NodePrerequisites
    Initialize-Dependencies

    $resolvedTargets = @(if ($Targets.Count -gt 0) { $Targets } else { Get-TargetList })
    Invoke-TurboTask -Task 'build' -Targets $resolvedTargets

    if ($resolvedTargets -contains 'editor') {
        Write-Host "编辑器构建完成：$(Join-Path $EditorRoot '.next')" -ForegroundColor Green
    }
    if ($resolvedTargets -contains 'desktop') {
        $packagedExe = Resolve-PackagedExecutable
        if ($packagedExe) {
            Write-Host "桌面端打包完成：$packagedExe" -ForegroundColor Green
        }
        else {
            Write-Host "桌面端打包完成，产物目录：$DesktopOutDir" -ForegroundColor Green
        }
    }
}

function Invoke-Make {
    if ($Target -eq 'editor') {
        throw 'make 仅用于桌面端安装包；请使用 -Target desktop 或 all。'
    }
    Assert-NodePrerequisites
    Initialize-Dependencies

    Invoke-Pnpm -PnpmArgs @('make')

    $makeDir = Join-Path $DesktopOutDir 'make'
    $artifactExtensions = @('.exe', '.msi', '.zip', '.deb', '.rpm', '.dmg')
    $installer = $null
    if (Test-Path -LiteralPath $makeDir) {
        $installer = Get-ChildItem -LiteralPath $makeDir -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object { $artifactExtensions -contains $_.Extension.ToLowerInvariant() } |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
    }
    if ($null -ne $installer) {
        Write-Host "安装包生成完成：$($installer.FullName)" -ForegroundColor Green
    }
    else {
        Write-Host "make 执行完成，输出目录：$makeDir" -ForegroundColor Green
    }
}

function Invoke-Check {
    Assert-NodePrerequisites
    Initialize-Dependencies

    Write-Host '>>> typecheck' -ForegroundColor Cyan
    Invoke-TurboTask -Task 'typecheck'
    Write-Host '>>> lint' -ForegroundColor Cyan
    Invoke-TurboTask -Task 'lint'
    Write-Host '>>> test' -ForegroundColor Cyan
    Invoke-TurboTask -Task 'test'
    Write-Host '质量检查通过（typecheck + lint + test）。' -ForegroundColor Green
}

function Invoke-E2E {
    if ($Target -eq 'editor') {
        throw 'e2e 仅针对桌面端打包产物；请使用 -Target desktop 或 all。'
    }

    # 有效可执行文件：-Exe 优先，其次 DESKBUDDY_E2E_EXE 环境变量；相对路径按调用者当前目录统一解析
    $effectiveExe = $null
    if ($Exe.Trim().Length -gt 0) {
        $effectiveExe = Resolve-FullPath -Path $Exe.Trim()
        if (-not (Test-Path -LiteralPath $effectiveExe -PathType Leaf)) {
            throw "指定的可执行文件不存在：$effectiveExe"
        }
    }
    elseif ($env:DESKBUDDY_E2E_EXE -and $env:DESKBUDDY_E2E_EXE.Trim().Length -gt 0) {
        $effectiveExe = Resolve-FullPath -Path $env:DESKBUDDY_E2E_EXE.Trim()
        if (-not (Test-Path -LiteralPath $effectiveExe -PathType Leaf)) {
            throw "环境变量 DESKBUDDY_E2E_EXE 指向的可执行文件不存在：$effectiveExe"
        }
    }

    Assert-NodePrerequisites
    Initialize-Dependencies

    if ($null -eq $effectiveExe) {
        $packagedExe = Resolve-PackagedExecutable
        if (-not $packagedExe) {
            if ($NoBuild) {
                throw '未找到桌面端打包产物；请先执行 pwsh ./manage.ps1 build -Target desktop，或去掉 -NoBuild。'
            }
            Write-Host '未检测到桌面端打包产物，先执行桌面端打包 ...' -ForegroundColor Yellow
            Invoke-Build -Targets @('desktop')
        }
    }

    # 通过进程环境变量向 e2e-smoke.mjs 传递选项，结束后恢复原值
    $overrides = @{}
    if ($KeepTmp) { $overrides['DESKBUDDY_E2E_KEEP_TMP'] = '1' }
    if ($NoRetry) { $overrides['DESKBUDDY_E2E_NO_RETRY'] = '1' }
    if ($null -ne $effectiveExe) { $overrides['DESKBUDDY_E2E_EXE'] = $effectiveExe }

    $previous = @{}
    foreach ($key in $overrides.Keys) {
        $previous[$key] = [System.Environment]::GetEnvironmentVariable($key, 'Process')
        [System.Environment]::SetEnvironmentVariable($key, $overrides[$key], 'Process')
    }
    try {
        Invoke-Pnpm -PnpmArgs @('test:e2e')
    }
    finally {
        foreach ($key in $overrides.Keys) {
            [System.Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process')
        }
    }

    Write-Host "E2E 冒烟通过；截图与产物位于：$(Join-Path $DesktopOutDir 'e2e-screenshots')" -ForegroundColor Green
}

function Invoke-Open {
    $targets = @(Get-TargetList)
    $packagedExe = $null
    if ($targets -contains 'desktop') {
        $packagedExe = Resolve-PackagedExecutable
        if (-not $packagedExe) {
            throw '未找到桌面端打包产物；请先执行 pwsh ./manage.ps1 build -Target desktop。'
        }
    }

    $editorRunning = $false
    if ($targets -contains 'editor') {
        $editorRunning = Test-TcpPort -Address '127.0.0.1' -Port $EditorPort
        if (-not $editorRunning -and $targets.Count -eq 1) {
            throw "编辑器服务未启动（$EditorUrl）；请先执行：pwsh ./manage.ps1 dev -Target editor。"
        }
        if (-not $editorRunning) {
            Write-Host "编辑器服务未启动（$EditorUrl），跳过打开；可先执行：pwsh ./manage.ps1 dev -Target editor。" -ForegroundColor Yellow
        }
    }

    # 打开桌面端前把相对路径的 DESKBUDDY_USER_DATA 规范化为绝对路径
    $previousUserDataEnv = $env:DESKBUDDY_USER_DATA
    $normalizedUserDataEnv = Get-UserDataEnvOverride
    if ($null -ne $normalizedUserDataEnv) {
        $env:DESKBUDDY_USER_DATA = $normalizedUserDataEnv
    }
    try {
        if ($targets -contains 'editor' -and $editorRunning) {
            Start-Process -FilePath $EditorUrl | Out-Null
            Write-Host "已在浏览器打开编辑器：$EditorUrl" -ForegroundColor Green
        }
        if ($null -ne $packagedExe) {
            Start-Process -FilePath $packagedExe | Out-Null
            Write-Host "已启动桌面端：$packagedExe" -ForegroundColor Green
        }
    }
    finally {
        $env:DESKBUDDY_USER_DATA = $previousUserDataEnv
    }
}

function Invoke-Logs {
    $userDataDir = Get-UserDataDir
    $logPath = Join-Path $userDataDir 'logs/plugin-calls.jsonl'
    if (-not (Test-Path -LiteralPath $logPath)) {
        if ($Follow) {
            Write-Host "尚无插件调用日志，等待文件出现：$logPath（Ctrl+C 取消）" -ForegroundColor Yellow
            while (-not (Test-Path -LiteralPath $logPath)) {
                Start-Sleep -Milliseconds 500
            }
            Write-Host "已检测到日志文件：$logPath" -ForegroundColor Cyan
        }
        else {
            Write-Host "尚无插件调用日志：$logPath" -ForegroundColor Yellow
            Write-Host '首次对话并调用插件后会生成；若在隐私设置中关闭「保存插件操作日志」，则不会写入该文件。' -ForegroundColor DarkGray
            return
        }
    }
    Write-Host "插件调用日志：$logPath（末尾 $Tail 行）" -ForegroundColor Cyan
    if ($Follow) {
        Get-Content -LiteralPath $logPath -Tail $Tail -Wait
    }
    else {
        Get-Content -LiteralPath $logPath -Tail $Tail
    }
}

function Invoke-Backup {
    $configDir = Get-EffectiveConfigDir
    if (-not (Test-Path -LiteralPath $configDir)) {
        throw "未找到演出配置目录：$configDir"
    }

    $userDataDir = Get-UserDataDir
    if ($UserData.Trim().Length -gt 0 -and -not (Test-Path -LiteralPath $userDataDir)) {
        throw "指定的用户数据目录不存在：$userDataDir"
    }

    $envAtlasDir = $null
    $fromEnv = $env:DESKBUDDY_ATLAS_DIR
    if ($fromEnv -and $fromEnv.Trim().Length -gt 0) {
        $atlasCandidate = Resolve-FullPath -Path $fromEnv.Trim()
        if (Test-Path -LiteralPath $atlasCandidate) {
            $envAtlasDir = $atlasCandidate
        }
        else {
            Write-Host "DESKBUDDY_ATLAS_DIR 指向的目录不存在，已忽略：$atlasCandidate" -ForegroundColor Yellow
        }
    }

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $temp = Join-Path ([System.IO.Path]::GetTempPath()) "deskbuddy-backup-$stamp"
    $desktopConfigStage = Join-Path $temp 'desktop-config'
    $atlasStage = Join-Path $temp 'atlases'
    $envAtlasStage = Join-Path $temp 'atlases-env'
    $userDataStage = Join-Path $temp 'user-data'
    $zip = Join-Path $BackupRoot "deskbuddy-backup-$stamp.zip"

    try {
        New-Item -ItemType Directory -Force -Path $temp | Out-Null

        # 演出配置与仓库图集
        Copy-DirectoryContents -Source $configDir -Destination $desktopConfigStage
        New-Item -ItemType Directory -Force -Path $atlasStage | Out-Null
        Copy-DirectoryContents -Source $AtlasDir -Destination $atlasStage -Exclude @('.gitkeep')
        $atlasCount = @(Get-ChildItem -LiteralPath $atlasStage -Force -ErrorAction SilentlyContinue).Count
        if ($atlasCount -eq 0) {
            Set-Content -LiteralPath (Join-Path $atlasStage 'README.txt') -Encoding utf8 -Value '备份时仓库图集目录为空（占位文件 .gitkeep 已排除）。'
        }

        # DESKBUDDY_ATLAS_DIR 指定的图集（存在时单独打包）
        $envAtlasIncluded = $false
        if ($null -ne $envAtlasDir) {
            Copy-DirectoryContents -Source $envAtlasDir -Destination $envAtlasStage -Exclude @('.gitkeep')
            $envAtlasCount = @(Get-ChildItem -LiteralPath $envAtlasStage -Force -ErrorAction SilentlyContinue).Count
            if ($envAtlasCount -gt 0) {
                $envAtlasIncluded = $true
            }
            else {
                Remove-Item -LiteralPath $envAtlasStage -Recurse -Force -ErrorAction SilentlyContinue
            }
        }

        # 用户数据（白名单条目；API Key 密文默认排除）
        $includedUserData = @()
        if (Test-Path -LiteralPath $userDataDir) {
            $userDataItems = @(
                'config/settings.json',
                'config/authorized-dirs.json',
                'sessions',
                'traces',
                'memory',
                'notes',
                'todo',
                'logs',
                'atlases',
                'window-state.json'
            )
            if ($IncludeSecrets) {
                $keyPath = Join-Path $userDataDir 'config/api-key.enc'
                if (Test-Path -LiteralPath $keyPath) {
                    $userDataItems = @('config/api-key.enc') + $userDataItems
                    Write-Host '注意：备份将包含 config/api-key.enc（由系统 safeStorage 加密，通常仅能在本机当前用户下解密）。' -ForegroundColor Yellow
                }
                else {
                    Write-Host '已指定 -IncludeSecrets，但未找到 config/api-key.enc，已跳过。' -ForegroundColor Yellow
                }
            }

            foreach ($relative in $userDataItems) {
                $sourcePath = Join-Path $userDataDir $relative
                if (-not (Test-Path -LiteralPath $sourcePath)) {
                    continue
                }
                $destPath = Join-Path $userDataStage $relative
                New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destPath) | Out-Null
                Copy-Item -LiteralPath $sourcePath -Destination $destPath -Recurse -Force
                $includedUserData += $relative
            }
        }
        else {
            Write-Host "未找到用户数据目录，跳过用户数据：$userDataDir" -ForegroundColor Yellow
            if ($IncludeSecrets) {
                Write-Host '已指定 -IncludeSecrets，但没有可备份的用户数据目录。' -ForegroundColor Yellow
            }
        }

        $userDataIncluded = $includedUserData.Count -gt 0
        $secretsIncluded = $includedUserData -contains 'config/api-key.enc'
        if ((Test-Path -LiteralPath $userDataDir) -and -not $userDataIncluded) {
            Write-Host '用户数据目录中没有可备份的白名单条目，未包含 user-data。' -ForegroundColor Yellow
        }

        $manifest = [ordered]@{
            createdAt = (Get-Date).ToString('o')
            productName = (Get-ProductName)
            userDataDir = $userDataDir
            desktopConfigDir = $configDir
            atlasEnvDir = $envAtlasDir
            userDataIncluded = $userDataIncluded
            secretsIncluded = $secretsIncluded
            userDataEntries = @($includedUserData)
            directories = [ordered]@{
                desktopConfig = 'desktop-config'
                atlases = 'atlases'
                atlasesEnv = if ($envAtlasIncluded) { 'atlases-env' } else { $null }
                userData = if ($userDataIncluded) { 'user-data' } else { $null }
            }
        }
        $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $temp 'manifest.json') -Encoding utf8

        New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
        Compress-Archive -Path (Join-Path $temp '*') -DestinationPath $zip -Force
    }
    catch {
        if (Test-Path -LiteralPath $zip) {
            Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
        }
        throw
    }
    finally {
        if (Test-Path -LiteralPath $temp) {
            Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    Write-Host "备份完成：$zip" -ForegroundColor Green
}

function Remove-BuildDirectory {
    param([Parameter(Mandatory)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) {
        return
    }
    $relative = [System.IO.Path]::GetRelativePath($MonorepoRoot, $Path)
    try {
        Remove-Item -LiteralPath $Path -Recurse -Force
        Write-Host "  已删除 $relative" -ForegroundColor DarkGray
    }
    catch {
        Write-Host "  清理失败 $relative：$($_.Exception.Message)" -ForegroundColor Yellow
    }
}

function Invoke-Clean {
    $targets = @(Get-TargetList)
    if (-not $Force) {
        $answer = Read-Host "将清理构建产物（目标：$Target；.vite、out、.next、.turbo、coverage），继续？[y/N]"
        if ($answer -notmatch '^(y|yes)$') {
            Write-Host '已取消。' -ForegroundColor DarkGray
            return
        }
    }

    if ($targets -contains 'desktop') {
        Remove-BuildDirectory (Join-Path $DesktopRoot '.vite')
        Remove-BuildDirectory (Join-Path $DesktopRoot 'out')
        Remove-BuildDirectory (Join-Path $DesktopRoot '.turbo')
        Remove-BuildDirectory (Join-Path $DesktopRoot 'coverage')
    }
    if ($targets -contains 'editor') {
        Remove-BuildDirectory (Join-Path $EditorRoot '.next')
        Remove-BuildDirectory (Join-Path $EditorRoot '.turbo')
        Remove-BuildDirectory (Join-Path $EditorRoot 'coverage')
    }
    if ($Target -eq 'all') {
        # 根目录 Turborepo 缓存不在 pnpm clean 的 workspace 范围内，需要单独清理
        Remove-BuildDirectory (Join-Path $MonorepoRoot '.turbo')
        foreach ($group in @('packages', 'plugins')) {
            $groupDir = Join-Path $MonorepoRoot $group
            if (-not (Test-Path -LiteralPath $groupDir)) {
                continue
            }
            $packages = Get-ChildItem -LiteralPath $groupDir -Directory -ErrorAction SilentlyContinue
            foreach ($packageDir in $packages) {
                Remove-BuildDirectory (Join-Path $packageDir.FullName '.turbo')
                Remove-BuildDirectory (Join-Path $packageDir.FullName 'coverage')
            }
        }
    }
    Write-Host "构建产物已清理（$($targets -join ' + ')）。" -ForegroundColor Green
}

function Write-Usage {
    Write-Host @'
用法：pwsh ./manage.ps1 <Action> [-Target desktop|editor|all] [选项]

操作：
  status                       查看环境、依赖、打包产物、编辑器服务、配置与用户数据（默认）
  install                      安装依赖（pnpm install）
  dev        [-Target ...]     在新 PowerShell 窗口启动桌面端 / 编辑器开发服务
  slides                       在新 PowerShell 窗口启动 Slidev 产品演示（默认 http://localhost:3030）
  build      [-Target ...] [-Force]  打包桌面端 / 构建编辑器（-Force 忽略缓存）
  make                         生成安装包（Windows NSIS；其他平台由 Forge makers 输出）
  test|lint|typecheck [-Target ...]  单元测试 / ESLint / 类型检查
  check      [-Target ...]     依次执行 typecheck、lint、test
  e2e        [-NoBuild] [-KeepTmp] [-NoRetry] [-Exe <path>]  打包产物 E2E 冒烟
  open       [-Target ...]     浏览器打开编辑器 / 启动已打包桌面应用（编辑器未启动时跳过）
  logs       [-Tail N] [-Follow]  查看插件调用日志（logs/plugin-calls.jsonl）
  backup     [-IncludeSecrets] [-UserData <dir>]  备份演出配置、图集与用户数据到 backups/
  clean      [-Target ...] [-Force]  清理构建产物（all 同时清理根目录 .turbo 缓存）
  help                         显示本帮助

通用选项：
  -UserData <dir>              覆盖桌面端用户数据目录（默认 DESKBUDDY_USER_DATA 或 %APPDATA%\<productName>）

示例：
  pwsh ./manage.ps1 dev -Target desktop
  pwsh ./manage.ps1 dev -Target editor
  pwsh ./manage.ps1 slides
  pwsh ./manage.ps1 build -Target desktop -Force
  pwsh ./manage.ps1 test -Target editor
  pwsh ./manage.ps1 check
  pwsh ./manage.ps1 e2e
  pwsh ./manage.ps1 logs -Tail 50 -Follow
  pwsh ./manage.ps1 backup
'@
}

# ── 入口 ────────────────────────────────────────────────────────────────────

switch ($Action) {
    'status' {
        Write-Status
    }

    'install' {
        Assert-NodePrerequisites
        Invoke-Pnpm -PnpmArgs @('install')
        Write-Host '依赖安装完成。' -ForegroundColor Green
    }

    'dev' {
        Invoke-DevMode
    }

    'slides' {
        Invoke-Slides
    }

    'build' {
        Invoke-Build
    }

    'make' {
        Invoke-Make
    }

    'test' {
        Assert-NodePrerequisites
        Initialize-Dependencies
        Invoke-TurboTask -Task 'test'
    }

    'lint' {
        Assert-NodePrerequisites
        Initialize-Dependencies
        Invoke-TurboTask -Task 'lint'
    }

    'typecheck' {
        Assert-NodePrerequisites
        Initialize-Dependencies
        Invoke-TurboTask -Task 'typecheck'
    }

    'check' {
        Invoke-Check
    }

    'e2e' {
        Invoke-E2E
    }

    'open' {
        Invoke-Open
    }

    'logs' {
        Invoke-Logs
    }

    'backup' {
        Invoke-Backup
    }

    'clean' {
        Invoke-Clean
    }

    'help' {
        Write-Usage
    }
}

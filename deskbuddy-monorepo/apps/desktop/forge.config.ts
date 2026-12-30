import path from 'node:path';

import type { ForgeConfig } from '@electron-forge/shared-types';
import { VitePlugin } from '@electron-forge/plugin-vite';
import MakerDeb from '@electron-forge/maker-deb';
import MakerRpm from '@electron-forge/maker-rpm';
import MakerZIP from '@electron-forge/maker-zip';
import MakerNsis from 'electron-forge-maker-nsis';

const productName = 'Sylvie DeskBuddy';
const executableName = 'SylvieDeskBuddy';

const config: ForgeConfig = {
  packagerConfig: {
    name: productName,
    asar: true,
    executableName,
    icon: path.resolve(__dirname, 'assets/icon'),
    // 首次打包时从国内镜像下载 Electron 运行时
    download: {
      mirrorOptions: {
        mirror: 'https://npmmirror.com/mirrors/electron/',
      },
    },
    extraResource: [
      path.resolve(__dirname, 'assets/icon.png'),
      path.resolve(__dirname, 'assets/tray.png'),
      path.resolve(__dirname, 'config'),
      // 编辑器导出的图集目录（打包后位于 resources/atlases；为空时应用回退程序化占位角色）
      path.resolve(__dirname, 'src/renderer/phaser/assets/atlases'),
    ],
    win32metadata: {
      CompanyName: 'Sylvie',
      FileDescription: 'Sylvie DeskBuddy · 桌面 AI 萌宠',
      ProductName: productName,
    },
  },
  rebuildConfig: {},
  makers: [
    new MakerNsis({
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      perMachine: false,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: productName,
      uninstallDisplayName: productName,
      artifactName: executableName + '-Setup-${version}.${ext}',
      installerIcon: path.resolve(__dirname, 'assets/icon.ico'),
      uninstallerIcon: path.resolve(__dirname, 'assets/icon.ico'),
      language: '2052',
    }),
    // macOS / Linux 预留：在对应平台执行 pnpm make 时生效
    new MakerZIP({}, ['darwin', 'linux']),
    new MakerDeb({}),
    new MakerRpm({}),
  ],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main/index.ts',
          config: 'vite.main.config.ts',
          target: 'main',
        },
        {
          entry: 'src/preload/index.ts',
          config: 'vite.preload.config.ts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.ts',
        },
      ],
    }),
  ],
};

export default config;

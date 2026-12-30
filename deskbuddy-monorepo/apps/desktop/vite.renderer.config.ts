import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Electron Forge 的 renderer 默认启用 preserveSymlinks，pnpm 严格布局下
    // react-dom 通过符号链接解析时找不到其兄弟依赖 scheduler，这里关闭以走真实路径解析
    preserveSymlinks: false,
    // 基础 UI / 表现层包必须单例，避免 React Context、petBus 与 Phaser 被各子包复制
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'phaser', '@deskbuddy/core'],
  },
});

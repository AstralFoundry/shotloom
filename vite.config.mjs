import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readShotloomConfig } from './scripts/shotloom-config.mjs';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const { development } = readShotloomConfig();
const creativeAssets = new Set(['openreel', 'previs-world-app', 'director-desk-app', 'creative-plugins']);
let desktopBuild = false;

export default defineConfig({
  root: path.join(rootDir, 'renderer'),
  plugins: [react(), {
    name: 'shotloom-release-assets',
    apply: 'build',
    configResolved(config) {
      desktopBuild = config.mode === 'desktop';
    },
    writeBundle(options) {
      cpSync(path.join(rootDir, 'renderer/public'), options.dir, {
        recursive: true,
        filter: source => !['provider-plugins', 'plugin-packages'].includes(path.basename(source))
          && !(desktopBuild && creativeAssets.has(path.basename(source)))
          && !source.endsWith('.shotloom-plugin') && !source.endsWith('.slc'),
      });
    },
  }],

  base: './',
  server: {
    host: development.webHost,
    port: development.webPort,
    strictPort: true,
    open: development.openBrowser,
    fs: { allow: [rootDir] },
  },
  build: {
    copyPublicDir: false,
    outDir: path.join(rootDir, 'dist', 'renderer'),
    emptyOutDir: true,
    // 桌面端从本地磁盘加载 dist/renderer，百万字节级的 vendor chunk 不是网络问题；
    // 真正的首屏瓶颈是解析时间，所以这里只按运行时分包，不再用默认 500 kB 阈值报警。
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: path.join(rootDir, 'renderer', 'index.html'),
      },
      output: {
        // React 与 antd 各自独立：组件库升级不会让 React 缓存失效，反之亦然。
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (
            id.includes('/react/')
            || id.includes('/react-dom/')
            || id.includes('/scheduler/')
          ) return 'react';
          if (
            id.includes('/antd/')
            || id.includes('/@ant-design/')
            || id.includes('/@rc-component/')
          ) return 'antd';
          return undefined;
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.join(rootDir, 'renderer', 'src'),
    },
  },
});

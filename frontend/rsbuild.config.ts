import path from 'node:path';
import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';

const apiProxyTarget = process.env.DEV_API_PROXY_TARGET ?? 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [pluginReact()],
  source: {
    entry: {
      index: './src/main.tsx',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  html: {
    title: 'bird-admin',
    favicon: './public/favicon.ico',
    appIcon: {
      name: 'bird-admin',
      icons: [
        { src: './src/common/assets/icons/apple-touch-icon.png', size: 180 },
        { src: './src/common/assets/icons/icon-192.png', size: 192 },
        { src: './src/common/assets/icons/icon-512.png', size: 512 },
      ],
    },
    tags: [
      {
        tag: 'link',
        attrs: {
          rel: 'icon',
          type: 'image/png',
          sizes: '32x32',
          href: '/favicon-32x32.png',
        },
      },
    ],
  },
  server: {
    port: Number(process.env.DEV_PORT ?? 3000),
    proxy: {
      '/api': {
        target: apiProxyTarget,
        changeOrigin: true,
      },
    },
  },
});

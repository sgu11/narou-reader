import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendTarget = process.env.V2_API_ORIGIN || 'http://127.0.0.1:3000';

export default defineConfig({
  base: '/v2/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@v2': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 4182,
    proxy: {
      '/api': { target: backendTarget, changeOrigin: true },
      '/fonts': { target: backendTarget, changeOrigin: true },
      '/_next/image': { target: backendTarget, changeOrigin: true },
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../public/v2'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
});

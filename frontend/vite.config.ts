import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 同域部署：nginx 将 /api/social 反代到后端容器
// 本地开发：Vite dev server 代理到本机 8800
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8800',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
  },
})

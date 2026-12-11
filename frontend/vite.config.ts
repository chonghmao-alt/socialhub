import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 同域部署：nginx 将 /api/social 反代到后端容器，页面挂在 /social/ 子路径
// base 必须 = 部署子路径，否则构建产物用绝对 /assets/ 引用会落错站点
// 本地开发：Vite dev server 代理到本机 8800
export default defineConfig({
  base: '/social/',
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

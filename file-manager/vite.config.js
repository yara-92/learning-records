import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 开发模式：前端 5173，/api 代理到后端 3001
export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } }
  }
})

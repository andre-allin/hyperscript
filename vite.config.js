import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  base: './',
  server: {
    // api.php runs on PHP's built-in server (npm run dev starts both)
    proxy: { '/api.php': 'http://127.0.0.1:8001' }
  }
})

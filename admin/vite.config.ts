import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // Default the proxy to the backend's own PORT from the repo-root .env.
  const backendPort = loadEnv(mode, path.resolve(import.meta.dirname, '..'), '').PORT || '5001'
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { '@': path.resolve(import.meta.dirname, './src') },
    },
    server: {
      port: 5173,
      // Same-origin in dev so the backend's SameSite=Strict refresh cookie is sent.
      proxy: {
        '/api': {
          target: env.VITE_DEV_API_TARGET || `http://localhost:${backendPort}`,
          changeOrigin: true,
        },
      },
    },
  }
})

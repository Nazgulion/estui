import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// `npm run dev` serves the UI with hot reload and forwards API calls to a
// running estui (`ESTUI_URL`, default http://localhost:8080). The Go server
// only accepts same-origin requests, so the proxy presents the backend origin.
const backend = process.env.ESTUI_URL ?? 'http://localhost:8080'

export default defineConfig({
  plugins: [react()],
  build: {
    // Committed and embedded into the Go binary, so `go build` needs no Node.
    outDir: '../internal/web/static',
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    proxy: {
      '/api': {
        target: backend,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (request) => {
            if (request.getHeader('origin')) request.setHeader('origin', backend)
          })
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    restoreMocks: true,
  },
})

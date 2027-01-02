import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Isolated frontend mode is selected only by the process-scoped flag
// GC_ISOLATED_TEST=true. The browser cannot choose the proxy target.
// Future isolated startup, after a separately approved local backend is bound:
//   $env:GC_ISOLATED_TEST="true"; npm run dev
// Non-isolated development keeps the existing localhost:5000 proxy.

const isolatedFrontend = globalThis.process?.env?.GC_ISOLATED_TEST === 'true'
const isolatedBackend = 'http://127.0.0.1:5001'

export default defineConfig({
  base: '/',
  plugins: [react()],
  server: isolatedFrontend
    ? {
        host: '127.0.0.1',
        port: 5173,
        strictPort: true,
        proxy: {
          '/api': isolatedBackend,
          '/images': isolatedBackend,
        },
      }
    : {
        proxy: {
          '/api': 'http://localhost:5000',
          '/images': 'http://localhost:5000',
        },
      },
})

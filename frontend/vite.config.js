import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/
const isolatedFrontend = globalThis.process?.env?.GC_ISOLATED_TEST === "true";
const isolatedBackend = "http://127.0.0.1:5001";

export default defineConfig({
  resolve: {
    preserveSymlinks: true,
  },
  plugins: [react()],
  server: isolatedFrontend
    ? {
        host: "127.0.0.1",
        port: 5174,
        strictPort: true,
        proxy: {
          "/api": {
            target: isolatedBackend,
            changeOrigin: true,
          },
          "/images": {
            target: isolatedBackend,
            changeOrigin: true,
          },
        },
      }
    : {
        host: "127.0.0.1",
        port: 5173,
        proxy: {
          "/api": {
            target: "http://localhost:5000",
            changeOrigin: true,
          },
          "/images": {
            target: "http://localhost:5000",
            changeOrigin: true,
          },
        },
      },
});

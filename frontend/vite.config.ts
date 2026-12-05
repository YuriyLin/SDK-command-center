import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 開發時把 /api 和 /ws 轉給本機後端
export default defineConfig({
  plugins: [react()],
  // 3D 場景（Three.js）是延遲載入的獨立 chunk，壓縮後約 250 KB；大小由 npm run size 把關
  build: { chunkSizeWarningLimit: 1100 },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8700",
      "/ws": { target: "ws://127.0.0.1:8700", ws: true },
    },
  },
});

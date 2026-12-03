import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/auth": "http://localhost:8090",
      "/v1": "http://localhost:8090",
      "/csp-report": "http://localhost:8090",
    },
  },
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        // Rolldown (vite 8) only accepts the function form.
        manualChunks(id: string) {
          if (id.includes("node_modules/react") || id.includes("node_modules/scheduler")) return "vendor";
          return undefined;
        },
      },
    },
  },
});

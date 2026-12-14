import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    plugins: [react()],
    server: {
      proxy: {
        "/api": env.VITE_API_PROXY || "http://localhost:8000",
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes("node_modules/firebase")) return "firebase";
            if (id.includes("node_modules/react-router")) return "router";
            if (id.includes("node_modules/react")) return "react-vendor";
          },
        },
      },
    },
  };
});

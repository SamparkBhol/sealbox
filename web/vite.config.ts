import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/v1": "https://sealbox.sampark-bhol.workers.dev" } },
  build: { outDir: "dist", sourcemap: false },
});

import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Reads the single .env file at the repo root (see CLAUDE.md "Secrets and data").
  envDir: fileURLToPath(new URL("../..", import.meta.url)),
  server: { port: 5173 },
});

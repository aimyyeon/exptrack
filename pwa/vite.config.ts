import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    watch: {
      // Reliable file watching when the repo lives on a Windows drive under WSL.
      usePolling: true,
      interval: 300,
    },
  },
  preview: {
    host: "0.0.0.0",
    port: 4173,
  },
});

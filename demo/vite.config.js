import { defineConfig } from "vite";
import { resolve } from "node:path";
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        paper: resolve(import.meta.dirname, "index.html"),
        explore: resolve(import.meta.dirname, "explore.html"),
      },
    },
  },
});

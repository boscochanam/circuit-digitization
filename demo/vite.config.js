import { defineConfig } from "vite";
import { resolve } from "node:path";

// Relative base: the site works at any path (GitHub Pages serves it under /<repo>/).
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: {
    rollupOptions: {
      input: {
        paper: resolve(import.meta.dirname, "index.html"),
        explore: resolve(import.meta.dirname, "explore.html"),
      },
    },
  },
});

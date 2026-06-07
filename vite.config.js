import { resolve } from "node:path";
import { defineConfig } from "vite";
import chromeHotReload from "./vite-plugin-chrome-hot-reload.js";

export default defineConfig({
  root: resolve(__dirname, "src"),
  base: "./",
  plugins: [
    chromeHotReload({
      log: true,
      backgroundPath: "src/background.js",
      uiPath: "src/app.js",
      uiHtmlPath: "src/app.html",
      uiCssPath: "src/app.css",
    }),
  ],
  build: {
    outDir: resolve(__dirname, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        app: resolve(__dirname, "src/app.html"),
        background: resolve(__dirname, "src/background.js"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
  publicDir: resolve(__dirname, "public"),
});

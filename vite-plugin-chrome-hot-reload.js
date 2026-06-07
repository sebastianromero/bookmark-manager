import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import WebSocket from "ws";

const pluginDir = dirname(fileURLToPath(import.meta.url));
const reloadScriptsDir = resolve(pluginDir, "scripts/hot-reload");
const isDev = process.env.NODE_ENV === "development";
const PORT = process.env.HOT_RELOAD_EXTENSION_VITE_PORT
  ? parseInt(process.env.HOT_RELOAD_EXTENSION_VITE_PORT, 10)
  : 8080;
const HOST = "127.0.0.1";

function log(color, message) {
  const prefix = `[chrome-hot-reload] ${message}`;
  if (color === "green") console.log(`\x1b[42m\x1b[30m ${prefix} \x1b[0m`);
  if (color === "yellow") console.log(`\x1b[43m\x1b[30m ${prefix} \x1b[0m`);
}

function readReloadScript(filename) {
  return fs
    .readFileSync(resolve(reloadScriptsDir, filename), "utf8")
    .replaceAll("__HOT_RELOAD_PORT__", String(PORT));
}

function sendReloadSignal(message) {
  return new Promise((resolve) => {
    const client = new WebSocket(`ws://${HOST}:${PORT}`);

    client.on("open", () => {
      client.send(message);
      client.close();
      resolve(true);
    });

    client.on("error", () => {
      log("yellow", "Dev server not running. Start it with: bun dev");
      resolve(false);
    });
  });
}

export default function chromeHotReload(options) {
  const { log: enableLog = true, backgroundPath, uiPath, uiHtmlPath, uiCssPath } = options;
  let isBackgroundChange = false;
  let isUiChange = false;
  const uiPaths = [uiPath, uiHtmlPath, uiCssPath].filter(Boolean);

  return {
    name: "chrome-hot-reload",
    buildStart() {
      isBackgroundChange = false;
      isUiChange = false;
    },
    transform(code, id) {
      if (!isDev) return;

      if (backgroundPath && id.includes(backgroundPath)) {
        isBackgroundChange = true;
        return { code: code + readReloadScript("background-reload.js") };
      }

      if (uiPath && id.includes(uiPath)) {
        return { code: code + readReloadScript("ui-reload.js") };
      }

      if (uiPaths.some((path) => id.includes(path))) {
        isUiChange = true;
      } else if (id.includes("/src/") && !(backgroundPath && id.includes(backgroundPath))) {
        isUiChange = true;
      }
    },
    closeBundle() {
      if (!isDev) return;

      const message = isBackgroundChange
        ? "file-change"
        : isUiChange
          ? "file-change-side-panel"
          : "file-change";

      setTimeout(async () => {
        const sent = await sendReloadSignal(message);
        if (sent && enableLog) log("green", "Reload signal sent.");
      }, 300);
    },
  };
}

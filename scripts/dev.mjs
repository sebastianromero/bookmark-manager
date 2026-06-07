import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startHotReloadServer } from "./hot-reload-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const viteBin = resolve(root, "node_modules", ".bin", "vite");

const PORT = process.env.HOT_RELOAD_EXTENSION_VITE_PORT
  ? parseInt(process.env.HOT_RELOAD_EXTENSION_VITE_PORT, 10)
  : 8080;

const server = startHotReloadServer(PORT);

const vite = spawn(viteBin, ["build", "--watch"], {
  cwd: root,
  env: { ...process.env, NODE_ENV: "development", HOT_RELOAD_EXTENSION_VITE_PORT: String(PORT) },
  stdio: "inherit",
});

function shutdown() {
  server.close();
  vite.kill("SIGTERM");
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

vite.on("exit", (code) => {
  server.close();
  process.exit(code ?? 0);
});

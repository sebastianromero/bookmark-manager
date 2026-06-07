const HOT_RELOAD_PORT = __HOT_RELOAD_PORT__;
const HOT_RELOAD_HOST = "127.0.0.1";
const INITIAL_RECONNECT_MS = 2000;
const MAX_RECONNECT_MS = 30000;

const keepAlive = () => setInterval(chrome.runtime.getPlatformInfo, 20_000);
chrome.runtime.onStartup.addListener(keepAlive);
keepAlive();

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === chrome.runtime.OnInstalledReason.UPDATE) {
    chrome.tabs.reload();
  }
});

let reconnectDelay = INITIAL_RECONNECT_MS;
let reconnectTimer = null;
let socket = null;

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectHotReload();
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_MS);
  }, reconnectDelay);
}

function connectHotReload() {
  if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) {
    return;
  }

  socket = new WebSocket(`ws://${HOT_RELOAD_HOST}:${HOT_RELOAD_PORT}`);

  socket.addEventListener("open", () => {
    reconnectDelay = INITIAL_RECONNECT_MS;
  });

  socket.addEventListener("message", (event) => {
    if (event.data === "file-change") {
      chrome.runtime.reload();
    }
    if (event.data === "file-change-side-panel") {
      chrome.runtime.sendMessage({ type: "file-change-side-panel" });
    }
  });

  socket.addEventListener("close", () => {
    socket = null;
    scheduleReconnect();
  });

  socket.addEventListener("error", () => {
    socket.close();
  });
}

connectHotReload();

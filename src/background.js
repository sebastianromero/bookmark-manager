import {
  initOrganizeJobManager,
  handleOrganizeJobMessage,
  subscribeOrganizeJobPort,
} from "./lib/organizeJob.js";

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("app.html") });
});

let activeOllamaStreams = new Map();
let nextStreamId = 1;

function registerStream(controller, meta = {}) {
  const id = nextStreamId++;
  activeOllamaStreams.set(id, { controller, startedAt: Date.now(), progress: meta.progress ?? null });
  return id;
}

function unregisterStream(id) {
  if (id != null) activeOllamaStreams.delete(id);
}

function cancelAllStreams() {
  for (const { controller } of activeOllamaStreams.values()) {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  }
  activeOllamaStreams.clear();
}

function getStreamStatus() {
  const first = activeOllamaStreams.values().next().value;
  return {
    active: activeOllamaStreams.size > 0,
    count: activeOllamaStreams.size,
    startedAt: first?.startedAt ?? null,
    progress: first?.progress ?? null,
  };
}

function setStreamProgress(id, patch) {
  const entry = activeOllamaStreams.get(id);
  if (!entry) return;
  entry.progress = { ...entry.progress, ...patch };
}

initOrganizeJobManager({
  registerStream,
  unregisterStream,
  cancelAllStreams,
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (handleOrganizeJobMessage(message, sendResponse)) {
    return true;
  }

  if (message.type === "ollama-fetch") {
    const { url, method = "GET", headers = {}, body, timeoutMs = 300000 } = message;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
    })
      .then(async (res) => {
        clearTimeout(timer);
        const text = await res.text();
        sendResponse({ ok: res.ok, status: res.status, text });
      })
      .catch((err) => {
        clearTimeout(timer);
        const msg = err.name === "AbortError"
          ? `Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s)`
          : err.message;
        sendResponse({ ok: false, error: msg });
      });

    return true;
  }

  if (message.type === "organize-stream-status") {
    sendResponse(getStreamStatus());
    return true;
  }

  if (message.type === "organize-stream-cancel") {
    cancelAllStreams();
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "organize-job") {
    port.onMessage.addListener((message) => {
      if (message.type === "subscribe") {
        subscribeOrganizeJobPort(port);
      }
    });
    return;
  }

  if (port.name !== "ollama-stream") return;

  let controller = null;
  let timer = null;
  let streamId = null;
  let reader = null;
  let abortedByClient = false;

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    unregisterStream(streamId);
    streamId = null;
    controller = null;
    reader = null;
  };

  const abortStream = () => {
    abortedByClient = true;
    try {
      reader?.cancel();
    } catch {
      /* ignore */
    }
    try {
      controller?.abort();
    } catch {
      /* ignore */
    }
  };

  port.onMessage.addListener(async (message) => {
    if (message.type === "abort") {
      abortStream();
      cleanup();
      try {
        port.postMessage({ type: "cancelled" });
      } catch {
        /* port may be gone */
      }
      return;
    }
    if (message.type !== "start") return;

    const { url, headers = {}, body, timeoutMs = 300000, meta = {} } = message;
    controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    streamId = registerStream(controller, meta);

    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      });
      clearTimeout(timer);
      timer = null;

      if (controller.signal.aborted || abortedByClient) {
        try {
          port.postMessage({ type: "cancelled" });
        } catch {
          /* ignore */
        }
        cleanup();
        return;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        port.postMessage({
          type: "error",
          error: `Ollama respondió con ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`,
          cancelled: abortedByClient,
        });
        cleanup();
        return;
      }

      if (!res.body) {
        port.postMessage({ type: "error", error: "Ollama no devolvió un stream de respuesta." });
        cleanup();
        return;
      }

      reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!controller.signal.aborted && !abortedByClient) {
        const { done, value } = await reader.read();
        if (done) break;
        if (controller.signal.aborted || abortedByClient) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const data = JSON.parse(trimmed);
            if (typeof data.eval_count === "number") {
              setStreamProgress(streamId, { tokens: data.eval_count });
            }
            port.postMessage({ type: "chunk", data });
          } catch {
            /* línea JSON incompleta */
          }
        }
      }

      if (!controller.signal.aborted && !abortedByClient) {
        const tail = buffer.trim();
        if (tail) {
          try {
            port.postMessage({ type: "chunk", data: JSON.parse(tail) });
          } catch {
            /* ignorar */
          }
        }
      }

      if (abortedByClient || controller.signal.aborted) {
        try {
          port.postMessage({ type: "cancelled" });
        } catch {
          /* ignore */
        }
      }
      cleanup();
    } catch (err) {
      if (timer) clearTimeout(timer);
      timer = null;
      if (abortedByClient || err.name === "AbortError") {
        try {
          port.postMessage({ type: "cancelled" });
        } catch {
          /* ignore */
        }
      } else {
        const msg = err.name === "AbortError"
          ? `Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s)`
          : err.message;
        try {
          port.postMessage({ type: "error", error: msg });
        } catch {
          /* ignore */
        }
      }
      cleanup();
    }
  });

  port.onDisconnect.addListener(() => {
    abortStream();
    cleanup();
  });
});

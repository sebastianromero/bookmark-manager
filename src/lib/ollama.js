import { OrganizeCancelledError } from "./organizeErrors.js";

export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

const PREFERRED_MODELS = [
  "qwen3.5:latest",
  "qwen3.6:27b",
  "qwen3-coder:30b",
  "llama3.2:latest",
  "gemma4:26b",
  "deepseek-r1:32b",
  "qwen2.5-coder:1.5b",
  "deepseek-r1:1.5b",
];

const EXCLUDED_PATTERNS = [/embed/i, /ocr/i, /vision/i];

export function isUsableChatModel(name) {
  return !EXCLUDED_PATTERNS.some((re) => re.test(name));
}

export function pickDefaultModel(models) {
  const usable = models.filter(isUsableChatModel);
  for (const preferred of PREFERRED_MODELS) {
    if (usable.includes(preferred)) return preferred;
  }
  return usable[0] ?? models[0] ?? "";
}

export function normalizeOllamaUrl(baseUrl) {
  const trimmed = (baseUrl || DEFAULT_OLLAMA_URL).trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname === "localhost") parsed.hostname = "127.0.0.1";
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
  } catch {
    return DEFAULT_OLLAMA_URL;
  }
}

export async function ensureOllamaHostPermission(baseUrl = DEFAULT_OLLAMA_URL) {
  if (!chrome.permissions?.contains) return true;

  const normalized = normalizeOllamaUrl(baseUrl);
  let origin;
  try {
    origin = `${new URL(normalized).origin}/*`;
  } catch {
    origin = "http://127.0.0.1:11434/*";
  }

  const origins = [origin];
  if (await chrome.permissions.contains({ origins })) return true;
  return chrome.permissions.request({ origins });
}

function proxyFetch(url, init = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        type: "ollama-fetch",
        url,
        method: init.method ?? "GET",
        headers: init.headers ?? {},
        body: init.body,
        timeoutMs: init.timeoutMs ?? 300000,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response) {
          reject(new Error("Sin respuesta del service worker. Recarga la extensión."));
          return;
        }
        if (response.error) {
          reject(new Error(response.error));
          return;
        }
        resolve(response);
      }
    );
  });
}

async function ollamaFetch(path, init = {}) {
  const baseUrl = normalizeOllamaUrl(init.baseUrl);
  const granted = await ensureOllamaHostPermission(baseUrl);
  if (!granted) {
    throw new Error("Permission denied to connect to the local Ollama server.");
  }

  const url = `${baseUrl}${path}`;
  const timeoutMs = init.timeoutMs ?? 300000;

  let response;
  try {
    response = await proxyFetch(url, {
      method: init.method ?? "GET",
      headers: init.headers,
      body: init.body,
      timeoutMs,
    });
  } catch (err) {
    if (/failed to fetch|network|abort/i.test(err.message)) {
      throw new Error(
        `No se pudo conectar con Ollama en ${baseUrl}. Verifica que 'ollama serve' esté en ejecución y recarga la extensión. (${err.message})`
      );
    }
    throw err;
  }

  if (!response.ok) {
    throw new Error(
      `Ollama respondió con ${response.status}${response.text ? `: ${response.text.slice(0, 200)}` : ""}`
    );
  }

  return response.text;
}

export async function checkOllama(baseUrl = DEFAULT_OLLAMA_URL) {
  const text = await ollamaFetch("/api/tags", { baseUrl, timeoutMs: 10000 });
  return JSON.parse(text);
}

export async function listModels(baseUrl = DEFAULT_OLLAMA_URL) {
  const data = await checkOllama(baseUrl);
  return (data.models ?? [])
    .map((m) => m.name)
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

export function getOrganizeStreamStatus() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "organize-stream-status" }, (response) => {
      if (chrome.runtime.lastError || !response) {
        resolve({ active: false, startedAt: null, progress: null });
        return;
      }
      resolve(response);
    });
  });
}

export function cancelOrganizeStream() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "organize-stream-cancel" }, () => {
      resolve();
    });
  });
}

function buildChatBody(model, messages, options, stream) {
  const body = {
    model,
    messages,
    stream,
    format: options.format ?? "json",
    options: {
      temperature: options.temperature ?? 0.2,
      num_predict: options.numPredict ?? 4096,
    },
  };
  if (options.think === false) body.think = false;
  return body;
}

function extractChatContent(fullContent, fullThinking) {
  const content = fullContent.trim();
  if (content) return content;
  const thinking = fullThinking.trim();
  if (thinking && /"groups"\s*:/.test(thinking)) return thinking;
  return thinking;
}

export function chatStream(baseUrl, model, messages, options = {}, onStream) {
  const normalizedBase = normalizeOllamaUrl(baseUrl);
  const url = `${normalizedBase}/api/chat`;
  const numPredict = options.numPredict ?? 4096;
  let port = null;
  let cancelled = false;
  let settle = null;

  const promise = new Promise((resolve, reject) => {
    let fullContent = "";
    let fullThinking = "";
    let evalCount = 0;
    let settled = false;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      try {
        port?.disconnect();
      } catch {
        /* ignore */
      }
      port = null;
      if (err) reject(err);
      else resolve(result);
    };

    settle = finish;

    void ensureOllamaHostPermission(normalizedBase).then((granted) => {
      if (!granted) {
        finish(new Error("Permission denied to connect to the local Ollama server."));
        return;
      }

      try {
        port = chrome.runtime.connect({ name: "ollama-stream" });
      } catch (err) {
        finish(err);
        return;
      }

      port.onDisconnect.addListener(() => {
        if (!settled && !cancelled) {
          finish(new OrganizeCancelledError("Conexión con Ollama interrumpida."));
        }
      });

      port.onMessage.addListener((msg) => {
        if (cancelled) return;

        if (msg.type === "chunk") {
          const data = msg.data ?? {};
          const piece = data.message?.content || "";
          const thinkPiece = data.message?.thinking || "";
          if (piece) fullContent += piece;
          if (thinkPiece) fullThinking += thinkPiece;
          if (typeof data.eval_count === "number") evalCount = data.eval_count;

          onStream?.({
            content: fullContent || fullThinking,
            delta: piece || thinkPiece,
            evalCount,
            numPredict,
            done: !!data.done,
          });

          if (data.done) {
            finish(null, extractChatContent(fullContent, fullThinking));
          }
          return;
        }

        if (msg.type === "cancelled") {
          finish(new OrganizeCancelledError());
          return;
        }

        if (msg.type === "error") {
          if (msg.cancelled || cancelled) {
            finish(new OrganizeCancelledError());
          } else {
            finish(new Error(msg.error));
          }
        }
      });

      port.postMessage({
        type: "start",
        url,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildChatBody(model, messages, options, true)),
        timeoutMs: options.timeoutMs ?? 300000,
        meta: { progress: options.progressMeta ?? null },
      });
    }).catch((err) => finish(err));
  });

  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    settle?.(new OrganizeCancelledError());
    try {
      port?.postMessage({ type: "abort" });
    } catch {
      /* ignore */
    }
    cancelOrganizeStream();
  };

  return { promise, cancel };
}

export async function chat(baseUrl, model, messages, options = {}) {
  return chatStream(baseUrl, model, messages, options).promise;
}

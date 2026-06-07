import { OrganizeCancelledError } from "./organizeErrors.js";
import { normalizeOllamaUrl } from "./ollama.js";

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

async function readOllamaStreamBody(body, { onChunk, signal }) {
  if (!body) throw new Error("Ollama no devolvió un stream de respuesta.");

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullContent = "";
  let fullThinking = "";
  let evalCount = 0;

  while (!signal?.aborted) {
    const { done, value } = await reader.read();
    if (done) break;
    if (signal?.aborted) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const data = JSON.parse(trimmed);
        const piece = data.message?.content || "";
        const thinkPiece = data.message?.thinking || "";
        if (piece) fullContent += piece;
        if (thinkPiece) fullThinking += thinkPiece;
        if (typeof data.eval_count === "number") evalCount = data.eval_count;
        onChunk?.({
          data,
          fullContent,
          fullThinking,
          evalCount,
          done: !!data.done,
        });
      } catch {
        /* línea JSON incompleta */
      }
    }
  }

  const tail = buffer.trim();
  if (tail && !signal?.aborted) {
    try {
      const data = JSON.parse(tail);
      const piece = data.message?.content || "";
      const thinkPiece = data.message?.thinking || "";
      if (piece) fullContent += piece;
      if (thinkPiece) fullThinking += thinkPiece;
      if (typeof data.eval_count === "number") evalCount = data.eval_count;
      onChunk?.({
        data,
        fullContent,
        fullThinking,
        evalCount,
        done: !!data.done,
      });
    } catch {
      /* ignorar */
    }
  }

  if (signal?.aborted) {
    throw new OrganizeCancelledError();
  }

  return extractChatContent(fullContent, fullThinking);
}

export function createDirectChatRunner(streamApi) {
  return function directChatRunner(baseUrl, model, messages, options = {}, onStream) {
    const normalizedBase = normalizeOllamaUrl(baseUrl);
    const url = `${normalizedBase}/api/chat`;
    const numPredict = options.numPredict ?? 4096;
    const controller = new AbortController();
    let streamId = null;
    let cancelled = false;
    let settled = false;
    let settle = null;

    const promise = new Promise((resolve, reject) => {
      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        streamApi?.unregisterStream(streamId);
        streamId = null;
        if (err) reject(err);
        else resolve(result);
      };

      settle = finish;

      void (async () => {
        streamId = streamApi?.registerStream(controller, {}) ?? null;
        const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 300000);

        try {
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(buildChatBody(model, messages, options, true)),
            signal: controller.signal,
          });
          clearTimeout(timer);

          if (controller.signal.aborted || cancelled) {
            finish(new OrganizeCancelledError());
            return;
          }

          if (!res.ok) {
            const text = await res.text().catch(() => "");
            finish(
              new Error(
                `Ollama respondió con ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`
              )
            );
            return;
          }

          const content = await readOllamaStreamBody(res.body, {
            signal: controller.signal,
            onChunk: ({ fullContent, fullThinking, evalCount, done }) => {
              onStream?.({
                content: fullContent || fullThinking,
                delta: "",
                evalCount,
                numPredict,
                done,
              });
            },
          });

          finish(null, content);
        } catch (err) {
          clearTimeout(timer);
          if (cancelled || err.name === "AbortError" || err instanceof OrganizeCancelledError) {
            finish(new OrganizeCancelledError());
          } else {
            finish(err);
          }
        }
      })();
    });

    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      settle?.(new OrganizeCancelledError());
      try {
        controller.abort();
      } catch {
        /* ignore */
      }
    };

    return { promise, cancel };
  };
}

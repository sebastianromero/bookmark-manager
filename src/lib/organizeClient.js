export function getOrganizeJobStatus() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "organize-get-status" }, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(response ?? null);
    });
  });
}

export function startOrganizeJob(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: "organize-start", payload }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error || "No se pudo iniciar el análisis."));
        return;
      }
      resolve(response.job);
    });
  });
}

export function cancelOrganizeJob({ silent = false } = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "organize-cancel", silent }, (response) => {
      resolve(response ?? { ok: true });
    });
  });
}

export function dismissOrganizeJob() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "organize-dismiss" }, (response) => {
      resolve(response ?? { ok: true });
    });
  });
}

export function subscribeOrganizeJob(onUpdate) {
  const port = chrome.runtime.connect({ name: "organize-job" });

  port.onMessage.addListener((msg) => {
    if (msg.type === "organize-update") {
      onUpdate(msg.job ?? null);
    }
  });

  port.postMessage({ type: "subscribe" });

  return () => {
    try {
      port.disconnect();
    } catch {
      /* ignore */
    }
  };
}

import { requestOrganizeProposal, getBatchPlan } from "./organize.js";
import { createDirectChatRunner } from "./ollamaDirect.js";
import { isOrganizeCancelled } from "./organizeErrors.js";
import { t } from "./i18n.js";

const STORAGE_KEY = "organizeJobSnapshot";

/** @type {{ registerStream: Function, unregisterStream: Function, cancelAllStreams: Function } | null} */
let streamApi = null;

/** @type {Set<chrome.runtime.Port>} */
const jobSubscribers = new Set();

let activeJob = null;
let runToken = 0;

export function initOrganizeJobManager(api) {
  streamApi = api;
}

function mergeDetectedFolders(job, incomingFolders = []) {
  if (!job.detectedFolders) job.detectedFolders = [];
  for (const name of incomingFolders) {
    if (name && !job.detectedFolders.includes(name)) {
      job.detectedFolders.push(name);
    }
  }
  return job.detectedFolders;
}

function progressWithDetectedFolders(job, progress) {
  if (!progress) return progress;
  const folders = job.detectedFolders ?? progress.stream?.folders ?? [];
  return {
    ...progress,
    stream: {
      ...(progress.stream ?? {}),
      folders: [...folders],
    },
  };
}

export function getJobSnapshot() {
  if (!activeJob) return null;
  return {
    status: activeJob.status,
    progress: progressWithDetectedFolders(activeJob, activeJob.progress),
    detectedFolders: activeJob.detectedFolders ?? [],
    params: activeJob.params,
    proposal: activeJob.proposal,
    proposalBookmarks: activeJob.proposalBookmarks,
    error: activeJob.error,
  };
}

async function persistJobSnapshot() {
  const snapshot = getJobSnapshot();
  if (snapshot) {
    await chrome.storage.session.set({ [STORAGE_KEY]: snapshot });
  } else {
    await chrome.storage.session.remove(STORAGE_KEY);
  }
}

function notifySubscribers() {
  const snapshot = getJobSnapshot();
  void persistJobSnapshot();
  for (const port of jobSubscribers) {
    try {
      port.postMessage({ type: "organize-update", job: snapshot });
    } catch {
      jobSubscribers.delete(port);
    }
  }
}

export function subscribeOrganizeJobPort(port) {
  jobSubscribers.add(port);
  port.postMessage({ type: "organize-update", job: getJobSnapshot() });
  port.onDisconnect.addListener(() => {
    jobSubscribers.delete(port);
  });
}

export async function hydrateOrganizeJobFromStorage() {
  if (activeJob) return getJobSnapshot();

  const stored = (await chrome.storage.session.get(STORAGE_KEY))[STORAGE_KEY];
  if (!stored) return null;

  if (stored.status === "running") {
    const detectedFolders = stored.detectedFolders ?? stored.progress?.stream?.folders ?? [];
    const stale = {
      ...stored,
      status: "error",
      error: t("errors.organize.jobInterrupted"),
      progress: stored.progress
        ? {
            ...stored.progress,
            stream: {
              ...(stored.progress.stream ?? {}),
              folders: detectedFolders,
            },
          }
        : null,
      detectedFolders,
    };
    await chrome.storage.session.set({ [STORAGE_KEY]: stale });
    return stale;
  }

  return {
    ...stored,
    detectedFolders: stored.detectedFolders ?? stored.progress?.stream?.folders ?? [],
    progress: stored.progress
      ? {
          ...stored.progress,
          stream: {
            ...(stored.progress.stream ?? {}),
            folders: stored.detectedFolders ?? stored.progress.stream?.folders ?? [],
          },
        }
      : stored.progress,
  };
}

export async function startOrganizeJob(payload) {
  if (!streamApi) {
    throw new Error(t("errors.organize.managerNotInit"));
  }

  await cancelOrganizeJob({ silent: true });

  const {
    baseUrl,
    model,
    bookmarks,
    contextLabel,
    language,
    meta = {},
  } = payload;

  const token = ++runToken;
  const batchPlan = getBatchPlan(bookmarks);

  activeJob = {
    token,
    status: "running",
    progress: {
      current: 0,
      total: batchPlan.batchCount,
      batchSize: batchPlan.batchSize,
      bookmarkCount: bookmarks.length,
      status: "running",
    },
    params: {
      baseUrl,
      model,
      contextLabel,
      language,
      bookmarkCount: bookmarks.length,
      ...meta,
    },
    proposalBookmarks: bookmarks,
    proposal: null,
    error: null,
    cancelFn: null,
    detectedFolders: [],
  };

  notifySubscribers();

  const chatRunner = createDirectChatRunner(streamApi);
  const session = requestOrganizeProposal(
    baseUrl,
    model,
    bookmarks,
    contextLabel,
    language,
    {
      chatRunner,
      onProgress: (progress) => {
        if (!activeJob || activeJob.token !== token || activeJob.status !== "running") return;
        mergeDetectedFolders(activeJob, progress.stream?.folders);
        activeJob.progress = progressWithDetectedFolders(activeJob, progress);
        notifySubscribers();
      },
    }
  );

  activeJob.cancelFn = session.cancel;

  void session.promise
    .then((proposal) => {
      if (!activeJob || activeJob.token !== token) return;
      activeJob.status = "done";
      activeJob.proposal = proposal;
      activeJob.progress = {
        current: batchPlan.batchCount,
        total: batchPlan.batchCount,
        batchSize: batchPlan.batchSize,
        bookmarkCount: bookmarks.length,
        status: "finalizing",
        stream: {
          ratio: 1,
          chars: 0,
          tokens: null,
          folders: [...(activeJob.detectedFolders ?? [])],
        },
      };
      activeJob.cancelFn = null;
      notifySubscribers();
    })
    .catch((err) => {
      if (!activeJob || activeJob.token !== token) return;
      if (isOrganizeCancelled(err)) {
        activeJob.status = "cancelled";
        activeJob.error = null;
      } else {
        activeJob.status = "error";
        activeJob.error = err.message || String(err);
      }
      activeJob.progress = null;
      activeJob.cancelFn = null;
      notifySubscribers();
      setTimeout(() => {
        if (activeJob?.token === token && activeJob.status !== "running") {
          activeJob = null;
          notifySubscribers();
        }
      }, 500);
    });

  return getJobSnapshot();
}

export async function dismissOrganizeJob() {
  activeJob = null;
  await chrome.storage.session.remove(STORAGE_KEY);
  notifySubscribers();
  return { ok: true };
}

export async function cancelOrganizeJob({ silent = false } = {}) {
  if (!activeJob || activeJob.status !== "running") {
    streamApi?.cancelAllStreams();
    return { ok: true, silent };
  }

  const token = activeJob.token;
  activeJob.cancelFn?.();
  streamApi?.cancelAllStreams();

  if (activeJob?.token === token) {
    activeJob.status = "cancelled";
    activeJob.progress = null;
    activeJob.cancelFn = null;
    notifySubscribers();
    activeJob = null;
    notifySubscribers();
  }

  return { ok: true, silent };
}

export function handleOrganizeJobMessage(message, sendResponse) {
  if (message.type === "organize-get-status") {
    void hydrateOrganizeJobFromStorage().then((job) => {
      sendResponse(job ?? getJobSnapshot());
    });
    return true;
  }

  if (message.type === "organize-start") {
    void startOrganizeJob(message.payload)
      .then((job) => sendResponse({ ok: true, job }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "organize-cancel") {
    void cancelOrganizeJob({ silent: message.silent })
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "organize-dismiss") {
    void dismissOrganizeJob()
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
}

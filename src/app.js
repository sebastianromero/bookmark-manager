import { getTree, move, remove, removeTree, subscribe, create, getChildren, update, get } from "./lib/bookmarks.js";
import {
  buildTreeMap,
  buildBreadcrumb,
  getFolderChildren,
  searchBookmarks,
  isFolder,
  walkTree,
  partitionNodesForDeletion,
  minimizeDeleteTargets,
} from "./lib/tree.js";
import {
  captureForCopy,
  minimizeMoveTargets,
  orderIdsByTree,
  pasteCopyItems,
  pasteCutItems,
} from "./lib/clipboardOps.js";
import {
  findDuplicateBookmarks,
  findEmptyFolders,
  findDuplicateFolders,
} from "./lib/analysis.js";
import { createFaviconImg } from "./lib/favicon.js";
import {
  DEFAULT_OLLAMA_URL,
  listModels,
  pickDefaultModel,
  isUsableChatModel,
  normalizeOllamaUrl,
} from "./lib/ollama.js";
import {
  collectBookmarks,
  applyOrganizeProposal,
  countProposalItems,
  ORGANIZE_LANGUAGES,
  DEFAULT_ORGANIZE_LANGUAGE,
  buildOrganizeContextLabel,
  getBatchPlan,
  filterProposalToExistingIds,
} from "./lib/organize.js";
import {
  startOrganizeJob,
  cancelOrganizeJob,
  dismissOrganizeJob,
  getOrganizeJobStatus,
  subscribeOrganizeJob,
} from "./lib/organizeClient.js";
import { sortFolderAlphabetically, sortFolderTreeAlphabetically } from "./lib/sort.js";
import { mergeFolders, validateFolderMerge } from "./lib/merge.js";
import "./app.css";
import { t, initI18n, applyStaticI18n, setLocale, onLocaleChange } from "./lib/i18n.js";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { setupBookmarkRowDnd, setupFolderDropTarget, setupFolderTreeItemDnd, clearDragDropIndicators } from "./lib/dnd.js";
import {
  canUndo,
  getUndoLabel,
  pushUndo,
  performUndo,
  captureMovePositions,
  captureDeleteSnapshots,
  captureFolderSubtreePositions,
  createMoveUndoEntry,
  createDeleteUndoEntry,
  createRenameUndoEntry,
  createCreateUndoEntry,
} from "./lib/undo.js";

const VALID_VIEWS = new Set(["explore", "duplicates", "empty", "folder-dupes", "organize"]);

let organizeJobUnsubscribe = null;
let exploreDndCleanup = null;
let folderTreeDndCleanup = null;
let panelDndCleanup = null;
let lastOrganizeJobStatus = null;

function saveUiState() {
  localStorage.setItem("app_current_view", state.currentView);
  localStorage.setItem("app_current_folder_id", state.currentFolderId);
  localStorage.setItem("app_search_query", state.searchQuery);
  localStorage.setItem("organize_scope", state.organize.scope);
}

function applyUiState({ view, folderId, searchQuery, organizeScope }) {
  if (view && VALID_VIEWS.has(view)) state.currentView = view;
  if (folderId) state.currentFolderId = folderId;
  if (searchQuery != null) {
    state.searchQuery = searchQuery;
    els.search.value = searchQuery;
  }
  if (organizeScope === "folder" || organizeScope === "all") {
    state.organize.scope = organizeScope;
  }
}

function loadUiState() {
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get("view");
  if (fromUrl && VALID_VIEWS.has(fromUrl)) {
    applyUiState({
      view: fromUrl,
      folderId: params.get("folder") || undefined,
      searchQuery: params.get("q") ?? "",
      organizeScope: localStorage.getItem("organize_scope"),
    });
    return;
  }

  applyUiState({
    view: localStorage.getItem("app_current_view"),
    folderId: localStorage.getItem("app_current_folder_id"),
    searchQuery: localStorage.getItem("app_search_query") || "",
    organizeScope: localStorage.getItem("organize_scope"),
  });
}

function syncHistory(replace = false) {
  const url = new URL(location.href);
  url.searchParams.set("view", state.currentView);
  url.searchParams.set("folder", state.currentFolderId);
  if (state.searchQuery.trim()) url.searchParams.set("q", state.searchQuery.trim());
  else url.searchParams.delete("q");

  const snapshot = {
    view: state.currentView,
    folder: state.currentFolderId,
    q: state.searchQuery,
  };
  if (replace) history.replaceState(snapshot, "", url);
  else history.pushState(snapshot, "", url);
}

function validateFolderId() {
  if (!state.treeMap.has(state.currentFolderId)) {
    state.currentFolderId = state.treeMap.has("1") ? "1" : "0";
  }
}

const state = {
  tree: [],
  treeMap: new Map(),
  currentView: "explore",
  currentFolderId: "0",
  searchQuery: "",
  selectedIds: new Set(),
  selectedFolderIds: new Set(),
  lastClickedFolderId: null,
  dragNodeId: null,
  dragIds: [],
  dragSession: null,
  dropInProgress: false,
  lastClickedId: null,
  editingId: null,
  clipboard: null,
  organize: {
    scope: "folder",
    language: localStorage.getItem("organize_language") || DEFAULT_ORGANIZE_LANGUAGE,
    ollamaUrl: localStorage.getItem("organize_ollama_url") || DEFAULT_OLLAMA_URL,
    models: [],
    selectedModel: localStorage.getItem("organize_model") || "",
    loading: false,
    loadingModels: false,
    proposal: null,
    proposalBookmarks: [],
    selectedGroups: new Set(),
    error: null,
    folderPreviewOpen: null,
    scrollToProposal: false,
    batchProgress: null,
    runId: 0,
  },
  folderMergeSelections: new Map(),
};

const els = {
  sidebar: document.getElementById("sidebar"),
  sidebarToggle: document.getElementById("sidebar-toggle"),
  folderTree: document.getElementById("folder-tree"),
  breadcrumb: document.getElementById("breadcrumb"),
  content: document.getElementById("content"),
  search: document.getElementById("search"),
  refreshBtn: document.getElementById("refresh-btn"),
  tabs: document.querySelectorAll(".tab"),
  toolbar: document.getElementById("toolbar"),
  undoAction: document.getElementById("undo-action"),
  selectionInfo: document.getElementById("selection-info"),
  cutSelected: document.getElementById("cut-selected"),
  copySelected: document.getElementById("copy-selected"),
  pasteItems: document.getElementById("paste-items"),
  deleteSelected: document.getElementById("delete-selected"),
  selectAll: document.getElementById("select-all"),
  sortFolder: document.getElementById("sort-folder"),
  sortFolderRecursive: document.getElementById("sort-folder-recursive"),
  toastContainer: document.getElementById("toast-container"),
  uiLocale: document.getElementById("ui-locale"),
};

function showToast(message, type = "info") {
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

function ensureOrganizeJobSubscription() {
  if (organizeJobUnsubscribe) return;
  organizeJobUnsubscribe = subscribeOrganizeJob((job) => {
    applyOrganizeJobSnapshot(job);
  });
}

function mergeJobProgress(job) {
  if (!job?.progress) return job?.progress ?? null;
  const folders = job.detectedFolders ?? job.progress?.stream?.folders ?? [];
  if (!folders.length) return job.progress;
  return {
    ...job.progress,
    stream: {
      ...(job.progress.stream ?? {}),
      folders: [...folders],
    },
  };
}

function applyOrganizeJobSnapshot(job) {
  const org = state.organize;
  const prevStatus = lastOrganizeJobStatus;
  lastOrganizeJobStatus = job?.status ?? null;

  if (!job) {
    org.loading = false;
    org.batchProgress = null;
    if (state.currentView === "organize") renderOrganize();
    return;
  }

  if (job.params?.baseUrl) org.ollamaUrl = job.params.baseUrl;
  if (job.params?.model) org.selectedModel = job.params.model;
  if (job.params?.language) org.language = job.params.language;

  if (job.status === "running") {
    org.loading = true;
    org.batchProgress = mergeJobProgress(job);
    org.error = null;
    org.proposal = null;

    const panelExists = !!els.content.querySelector(".organize-progress");
    if (prevStatus !== "running" || !panelExists) {
      if (state.currentView === "organize") renderOrganize();
    } else {
      scheduleOrganizeProgress();
      updateOrganizeProgressStreamFolders();
    }
    return;
  }

  org.loading = false;
  org.batchProgress = null;

  if (job.status === "done" && job.proposal) {
    if (!org.proposal && prevStatus !== "running") {
      return;
    }
    org.proposal = job.proposal;
    org.proposalBookmarks = job.proposalBookmarks ?? org.proposalBookmarks;
    org.selectedGroups = new Set(job.proposal.groups.map((_, i) => i));
    org.folderPreviewOpen = false;
    org.error = null;
    if (prevStatus === "running") {
      org.scrollToProposal = true;
      const batchCount = job.progress?.total ?? getBatchPlan(org.proposalBookmarks).batchCount;
      showToast(
        batchCount > 1
          ? t("toast.organize.proposalBatches", { batchCount })
          : t("toast.organize.proposalSingle"),
        "success"
      );
    } else if (prevStatus !== "done") {
      org.scrollToProposal = true;
    }
    renderOrganize();
    return;
  }

  if (job.status === "cancelled") {
    org.error = null;
    if (prevStatus === "running" && !org._cancelAcknowledged) {
      showToast(t("toast.organize.cancelled"), "info");
    }
    org._cancelAcknowledged = false;
    renderOrganize();
    return;
  }

  if (job.status === "error") {
    org.error = job.error || t("errors.organize.unknownProposal");
    if (prevStatus === "running") {
      showToast(t("toast.organize.error", { message: org.error }), "error");
    }
    renderOrganize();
  }
}

async function resumeOrganizeIfActive() {
  ensureOrganizeJobSubscription();
  const job = await getOrganizeJobStatus();
  if (!job) {
    state.organize.loading = false;
    state.organize.batchProgress = null;
    return;
  }

  if (job.status === "running" && lastOrganizeJobStatus !== "running") {
    showToast(t("toast.organize.resuming"), "info");
  }

  applyOrganizeJobSnapshot(job);
}

function resetOrganizeProposalState() {
  state.organize.proposal = null;
  state.organize.proposalBookmarks = [];
  state.organize.selectedGroups = new Set();
  state.organize.scrollToProposal = false;
  lastOrganizeJobStatus = null;
}

async function clearOrganizeProposal() {
  resetOrganizeProposalState();
  await dismissOrganizeJob();
}

async function cancelOrganizeAnalysis({ silent = false } = {}) {
  state.organize.runId += 1;
  state.organize._cancelAcknowledged = !silent;

  state.organize.loading = false;
  state.organize.batchProgress = null;
  state.organize.error = null;
  resetOrganizeProgressAnimation();

  if (state.currentView === "organize") renderOrganize();

  await cancelOrganizeJob({ silent });

  if (!silent) showToast(t("toast.organize.cancelled"), "info");
}

async function loadTree() {
  state.tree = await getTree();
  state.treeMap = buildTreeMap(state.tree);
  validateFolderId();
  render();
}

function render() {
  updateToolbar();
  renderTabs();
  els.content.classList.toggle("content--organize", state.currentView === "organize");
  if (state.currentView === "explore" || state.currentView === "organize") {
    els.sidebar.classList.remove("hidden");
    renderFolderTree();
    if (state.currentView === "explore") renderExploreContent();
    else renderOrganize();
  } else {
    els.sidebar.classList.add("hidden");
    if (state.currentView === "duplicates") renderDuplicates();
    else if (state.currentView === "empty") renderEmptyFolders();
    else if (state.currentView === "folder-dupes") renderFolderDuplicates();
  }
}

function renderTabs() {
  els.tabs.forEach((tab) => {
    const active = tab.dataset.view === state.currentView;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
}

function updateToolbar() {
  const isExplore = state.currentView === "explore";
  const count = state.selectedIds.size;
  const query = state.searchQuery.trim();
  const canSort = isExplore && !query && state.currentFolderId !== "0";
  const folderChildren = canSort
    ? getFolderChildren(state.tree, state.currentFolderId)
    : [];
  const sortable = canSort && folderChildren.length >= 2;
  const canClipboard = isExplore && !query;
  const hasClipboard = !!state.clipboard;
  const undoAvailable = canUndo();
  const undoLabel = getUndoLabel();

  els.undoAction.classList.toggle("hidden", !isExplore);
  els.undoAction.disabled = !undoAvailable;
  els.undoAction.title = undoAvailable && undoLabel
    ? t("toolbar.undoTitle", { action: undoLabel })
    : t("toolbar.undoTitleEmpty");
  els.selectionInfo.classList.toggle("hidden", count === 0);
  els.cutSelected.classList.toggle("hidden", !canClipboard || count === 0);
  els.copySelected.classList.toggle("hidden", !canClipboard || count === 0);
  els.pasteItems.classList.toggle("hidden", !canClipboard || !hasClipboard);
  els.deleteSelected.classList.toggle("hidden", count === 0);
  els.selectAll.classList.toggle("hidden", !isExplore || query);
  els.sortFolder.classList.toggle("hidden", !sortable);
  els.sortFolderRecursive.classList.toggle("hidden", !sortable);

  if (count > 0) {
    els.selectionInfo.textContent = t("toolbar.selected_one", { count });
  }
}

const undoDeps = () => ({
  move,
  create,
  remove,
  removeTree,
  getChildren,
  update,
  get,
});

function recordUndo(entry) {
  if (entry) pushUndo(entry);
  updateToolbar();
}

async function undoLastAction() {
  if (!canUndo()) return;
  try {
    const ok = await performUndo(undoDeps());
    if (!ok) return;
    showToast(t("toast.undoSuccess"), "success");
    await loadTree();
  } catch (err) {
    showToast(t("toast.undoError", { message: err.message }), "error");
  }
}

function isEditableTarget(el) {
  if (!el) return false;
  return (
    el.isContentEditable
    || el.tagName === "INPUT"
    || el.tagName === "TEXTAREA"
    || el.tagName === "SELECT"
  );
}

function getCurrentListItems() {
  const query = state.searchQuery.trim();
  if (query) {
    return searchBookmarks(state.tree, query).map((n) => ({
      ...n,
      breadcrumb: buildBreadcrumb(n.id, state.treeMap),
    }));
  }
  return getFolderChildren(state.tree, state.currentFolderId);
}

function normalizeNodeId(id) {
  return String(id);
}

function getDragIds(primaryId) {
  const pid = normalizeNodeId(primaryId);

  if (!state.selectedIds.has(pid)) {
    return [pid];
  }

  const selected = [...state.selectedIds].map(normalizeNodeId);
  if (selected.length === 1) return [pid];

  const listItems = getCurrentListItems();
  const inView = listItems
    .map((item) => normalizeNodeId(item.id))
    .filter((id) => state.selectedIds.has(id));

  let ordered = inView.length >= 2
    ? inView
    : orderIdsByTree(selected, state.tree);

  if (!ordered.length) ordered = selected;

  const minimized = minimizeMoveTargets(ordered, state.treeMap);
  return minimized.length ? minimized : [pid];
}

function getVisibleFolderItems() {
  const items = [];
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      if (!isFolder(node)) continue;
      items.push(node);
      walk(node.children);
    }
  };
  walk(state.treeMap.get("0")?.children);
  return items;
}

function getFolderDragIds(primaryId) {
  const pid = normalizeNodeId(primaryId);

  if (!state.selectedFolderIds.has(pid)) {
    return [pid];
  }

  const selected = [...state.selectedFolderIds].map(normalizeNodeId);
  if (selected.length === 1) return [pid];

  const visible = getVisibleFolderItems()
    .map((item) => normalizeNodeId(item.id))
    .filter((id) => state.selectedFolderIds.has(id));

  let ordered = visible.length >= 2
    ? visible
    : orderIdsByTree(selected, state.treeMap);

  if (!ordered.length) ordered = selected;

  const minimized = minimizeMoveTargets(ordered, state.treeMap);
  return minimized.length ? minimized : [pid];
}

function toggleFolderSelection(nodeId, btn) {
  if (state.selectedFolderIds.has(nodeId)) {
    state.selectedFolderIds.delete(nodeId);
    btn.classList.remove("selected");
  } else {
    state.selectedFolderIds.add(nodeId);
    btn.classList.add("selected");
  }
}

function selectFolderRangeTo(nodeId) {
  const items = getVisibleFolderItems();
  const anchorId = state.lastClickedFolderId;
  const targetId = normalizeNodeId(nodeId);

  if (!anchorId) {
    state.selectedFolderIds.clear();
    state.selectedFolderIds.add(targetId);
    return;
  }

  const start = items.findIndex((item) => normalizeNodeId(item.id) === normalizeNodeId(anchorId));
  const end = items.findIndex((item) => normalizeNodeId(item.id) === targetId);
  if (start < 0 || end < 0) {
    state.selectedFolderIds.add(targetId);
    return;
  }

  const [from, to] = start < end ? [start, end] : [end, start];
  state.selectedFolderIds.clear();
  for (let i = from; i <= to; i += 1) {
    state.selectedFolderIds.add(normalizeNodeId(items[i].id));
  }
}

function startDragVisual(nodeId) {
  const dragIds = getDragIds(nodeId);
  state.dragNodeId = normalizeNodeId(nodeId);
  state.dragIds = dragIds;
  state.dragSession = { ids: dragIds, primaryId: normalizeNodeId(nodeId) };

  document.querySelectorAll(".item-row.dragging, .folder-item.dragging").forEach((el) => {
    el.classList.remove("dragging");
  });
  for (const id of dragIds) {
    document.querySelectorAll(`.item-row[data-id="${id}"]`).forEach((el) => {
      el.classList.add("dragging");
    });
  }
}

function startFolderDragVisual(nodeId) {
  const dragIds = getFolderDragIds(nodeId);
  state.dragNodeId = normalizeNodeId(nodeId);
  state.dragIds = dragIds;
  state.dragSession = { ids: dragIds, primaryId: normalizeNodeId(nodeId) };

  document.querySelectorAll(".item-row.dragging, .folder-item.dragging").forEach((el) => {
    el.classList.remove("dragging");
  });
  for (const id of dragIds) {
    document.querySelectorAll(`.folder-item[data-folder-id="${id}"]`).forEach((el) => {
      el.classList.add("dragging");
    });
  }
}

function endDragVisual() {
  state.dragNodeId = null;
  state.dragIds = [];
  state.dragSession = null;
  clearDragDropIndicators();
  document.querySelectorAll(".item-row.drag-over, .folder-item.drag-over").forEach((el) => {
    el.classList.remove("drag-over");
  });
  document.querySelectorAll(".item-row.dragging, .folder-item.dragging").forEach((el) => {
    el.classList.remove("dragging");
  });
}

function destroyExploreDnd() {
  exploreDndCleanup?.();
  exploreDndCleanup = null;
}

function clearDragState() {
  endDragVisual();
}

function selectSingleItem(nodeId) {
  const id = normalizeNodeId(nodeId);
  state.selectedIds.clear();
  state.selectedIds.add(id);
  state.lastClickedId = id;
  renderExploreContent();
  updateToolbar();
}

function toggleRowSelection(nodeId, row) {
  if (state.selectedIds.has(nodeId)) {
    state.selectedIds.delete(nodeId);
    row.classList.remove("selected");
    const cb = row.querySelector(".item-checkbox");
    if (cb) cb.checked = false;
  } else {
    state.selectedIds.add(nodeId);
    row.classList.add("selected");
    const cb = row.querySelector(".item-checkbox");
    if (cb) cb.checked = true;
  }
  updateToolbar();
}

function selectRangeTo(nodeId) {
  const items = getCurrentListItems();
  const anchorId = state.lastClickedId;
  const targetId = normalizeNodeId(nodeId);

  if (!anchorId) {
    state.selectedIds.clear();
    state.selectedIds.add(targetId);
    return;
  }

  const start = items.findIndex((item) => normalizeNodeId(item.id) === normalizeNodeId(anchorId));
  const end = items.findIndex((item) => normalizeNodeId(item.id) === targetId);
  if (start < 0 || end < 0) {
    state.selectedIds.add(targetId);
    return;
  }

  const [from, to] = start < end ? [start, end] : [end, start];
  state.selectedIds.clear();
  for (let i = from; i <= to; i += 1) {
    state.selectedIds.add(normalizeNodeId(items[i].id));
  }
}

function applyCutVisual(row, nodeId) {
  if (
    state.clipboard?.mode === "cut"
    && state.clipboard.sourceIds?.includes(nodeId)
  ) {
    row.classList.add("item-row--cut");
  }
}

async function renameNode(node, newTitle) {
  const title = newTitle.trim();
  if (!title || title === (node.title || "")) return;
  const previousTitle = node.title || "";
  try {
    await update(node.id, { title });
    recordUndo(createRenameUndoEntry(node.id, previousTitle, t("undo.rename")));
    showToast(t("toast.renameSuccess"), "success");
    await loadTree();
  } catch (err) {
    showToast(t("toast.renameError", { message: err.message }), "error");
  }
}

function startRename(node, titleEl, onDone) {
  if (state.editingId) return;
  state.editingId = node.id;

  const input = document.createElement("input");
  input.type = "text";
  input.className = titleEl.classList.contains("folder-name")
    ? "folder-rename-input"
    : "item-rename-input";
  input.value = node.title || "";
  titleEl.replaceWith(input);
  input.focus();
  input.select();

  let finished = false;
  const finish = async (save) => {
    if (finished) return;
    finished = true;
    state.editingId = null;
    if (save) {
      const title = input.value.trim();
      if (title && title !== (node.title || "")) {
        await renameNode(node, title);
        return;
      }
    }
    onDone?.();
  };

  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      void finish(true);
    }
    if (e.key === "Escape") {
      e.preventDefault();
      void finish(false);
    }
  });
  input.addEventListener("blur", () => void finish(true));
}

function startRenameSelected() {
  if (state.selectedIds.size !== 1) return;
  const id = [...state.selectedIds][0];
  const row = document.querySelector(`.item-row[data-id="${id}"]`);
  const titleEl = row?.querySelector(".item-title");
  const node = state.treeMap.get(id);
  if (!titleEl || !node) return;
  startRename(node, titleEl, () => renderExploreContent());
}

async function copySelected() {
  if (state.selectedIds.size === 0) return;
  const sourceIds = minimizeMoveTargets([...state.selectedIds], state.treeMap);
  state.clipboard = {
    mode: "copy",
    sourceIds,
    items: captureForCopy(sourceIds, state.treeMap),
  };
  updateToolbar();
  renderExploreContent();
  showToast(t("toast.copySuccess", { count: sourceIds.length }), "success");
}

async function cutSelected() {
  if (state.selectedIds.size === 0) return;
  const sourceIds = minimizeMoveTargets([...state.selectedIds], state.treeMap);
  state.clipboard = {
    mode: "cut",
    sourceIds,
    items: null,
  };
  updateToolbar();
  renderExploreContent();
  showToast(t("toast.cutSuccess", { count: sourceIds.length }), "success");
}

async function pasteFromClipboard() {
  if (!state.clipboard || state.searchQuery.trim()) return;
  const parentId = state.currentFolderId;
  const deps = { create, move, getChildren };

  try {
    if (state.clipboard.mode === "cut") {
      const sourceIds = minimizeMoveTargets(state.clipboard.sourceIds, state.treeMap);
      const undoPositions = await captureMovePositions(sourceIds, state.treeMap, getChildren);
      const count = await pasteCutItems(
        state.clipboard.sourceIds,
        parentId,
        state.treeMap,
        deps
      );
      state.clipboard = null;
      state.selectedIds.clear();
      if (count === 0) {
        showToast(t("toast.pasteFailed"), "error");
        return;
      }
      recordUndo(createMoveUndoEntry(undoPositions, t("undo.paste")));
      showToast(t("toast.pasteSuccess", { count }), "success");
    } else {
      const result = await pasteCopyItems(state.clipboard.items, parentId, deps);
      if (result.count === 0) {
        showToast(t("toast.pasteFailed"), "error");
        return;
      }
      recordUndo(createCreateUndoEntry(result.createdIds, t("undo.paste")));
      showToast(t("toast.pasteSuccess", { count: result.count }), "success");
    }
    await loadTree();
    updateToolbar();
  } catch (err) {
    showToast(t("toast.pasteError", { message: err.message }), "error");
  }
}

function scrollContentToTop() {
  els.content.scrollTop = 0;
  const organizeBody = els.content.querySelector(".organize-body");
  if (organizeBody) organizeBody.scrollTop = 0;
}

function renderFolderPreviewList(items, emptyTitle, emptyMessage) {
  if (items.length === 0) {
    return emptyState(emptyTitle, emptyMessage);
  }
  const list = document.createElement("div");
  list.className = "item-list item-list--compact";
  for (const item of items) {
    const node = item.breadcrumb
      ? item
      : { ...item, breadcrumb: isFolder(item) ? undefined : buildBreadcrumb(item.id, state.treeMap) };
    list.appendChild(createItemRow(node, { showCheckbox: false, showDelete: false }));
  }
  return list;
}

function createBookmarkDisplay(node) {
  const row = document.createElement("div");
  row.className = "bookmark-display";

  if (node.url) {
    row.appendChild(createFaviconImg(node.url));
  } else {
    const icon = document.createElement("span");
    icon.className = "folder-icon";
    icon.textContent = "📁";
    row.appendChild(icon);
  }

  const content = document.createElement("div");
  content.className = "bookmark-display-content";

  if (node.breadcrumb) {
    const path = document.createElement("div");
    path.className = "bookmark-display-path";
    path.textContent = node.breadcrumb;
    content.appendChild(path);
  }

  const title = document.createElement("div");
  title.className = "bookmark-display-title";
  title.textContent = node.title || node.url || t("common.untitled");
  content.appendChild(title);

  if (node.url) {
    const url = document.createElement("div");
    url.className = "bookmark-display-url";
    url.textContent = node.url;
    content.appendChild(url);
  }

  row.appendChild(content);
  return row;
}

function renderFolderTree() {
  folderTreeDndCleanup?.();
  els.folderTree.innerHTML = "";
  const root = state.treeMap.get("0");
  if (!root?.children) return;

  const folderCleanups = [];

  const renderNode = (node, depth = 0, parentId = "0") => {
    if (!isFolder(node)) return;
    const nodeId = normalizeNodeId(node.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "folder-item";
    btn.style.paddingLeft = `${12 + depth * 16}px`;
    btn.dataset.folderId = nodeId;
    if (nodeId === state.currentFolderId) btn.classList.add("active");
    if (state.selectedFolderIds.has(nodeId)) btn.classList.add("selected");

    const nameSpan = document.createElement("span");
    nameSpan.className = "folder-name";
    nameSpan.textContent = node.title || t("common.untitled");

    const body = document.createElement("span");
    body.className = "folder-item-body";
    body.append(
      Object.assign(document.createElement("span"), {
        className: "folder-icon",
        textContent: "📁",
      }),
      nameSpan
    );
    btn.append(body);

    btn.addEventListener("click", (e) => {
      if (e.target.closest(".folder-rename-input")) return;
      if (e.detail > 1) return;

      if (e.shiftKey) {
        e.preventDefault();
        selectFolderRangeTo(nodeId);
        state.lastClickedFolderId = nodeId;
        renderFolderTree();
        return;
      }

      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        toggleFolderSelection(nodeId, btn);
        state.lastClickedFolderId = nodeId;
        return;
      }

      const folderChanged = nodeId !== state.currentFolderId;
      state.currentFolderId = nodeId;
      state.searchQuery = "";
      els.search.value = "";
      state.selectedIds.clear();
      state.selectedFolderIds.clear();
      state.selectedFolderIds.add(nodeId);
      state.lastClickedFolderId = nodeId;
      if (state.currentView === "organize" && folderChanged) {
        resetOrganizeProposalState();
        void dismissOrganizeJob();
      }
      saveUiState();
      syncHistory();
      scrollContentToTop();
      render();
    });

    nameSpan.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      startRename(node, nameSpan, () => renderFolderTree());
    });

    folderCleanups.push(setupFolderTreeItemDnd({
      element: btn,
      nestTarget: body,
      nodeId,
      dropParentId: parentId,
      getDragIds: getFolderDragIds,
      getDragLabel: (id) => state.treeMap.get(id)?.title || t("common.untitled"),
      canAcceptDrop: (ids, folderId) => ids.some((id) => canDropOnFolder(id, folderId)),
      canAcceptReorder: (ids, targetParentId) => ids.every((id) => canReorderToParent(id, targetParentId)),
      onNestInFolder: handleDropOnFolder,
      onReorderAtIndex: handleReorderDrop,
      onDragStart: startFolderDragVisual,
      onDragEnd: endDragVisual,
    }));

    els.folderTree.appendChild(btn);
    for (const child of node.children ?? []) {
      if (isFolder(child)) renderNode(child, depth + 1, nodeId);
    }
  };

  for (const child of root.children) {
    if (isFolder(child)) renderNode(child, 0, "0");
  }

  if (folderCleanups.length) {
    folderTreeDndCleanup = combine(...folderCleanups);
  } else {
    folderTreeDndCleanup = null;
  }
}

function renderExploreContent() {
  destroyExploreDnd();
  const query = state.searchQuery.trim();
  els.breadcrumb.textContent = query
    ? t("explore.breadcrumbSearch", { query })
    : buildBreadcrumb(state.currentFolderId, state.treeMap) || t("explore.breadcrumbAll");

  let items;
  if (query) {
    items = searchBookmarks(state.tree, query);
    items = items.map((n) => ({
      ...n,
      breadcrumb: buildBreadcrumb(n.id, state.treeMap),
    }));
  } else {
    items = getFolderChildren(state.tree, state.currentFolderId);
  }

  els.content.innerHTML = "";
  if (items.length === 0) {
    els.content.appendChild(emptyState(
      query ? t("explore.emptyNoResultsTitle") : t("common.emptyFolderTitle"),
      query ? t("explore.emptyNoResultsMessage") : t("explore.emptyFolderMessage")
    ));
    return;
  }

  const list = document.createElement("div");
  list.className = "item-list";

  const rowCleanups = [];
  for (let i = 0; i < items.length; i++) {
    const row = createItemRow(items[i], {
      showCheckbox: true,
    });
    list.appendChild(row);
    if (!query) {
      rowCleanups.push(setupBookmarkRowDnd({
        row,
        nodeId: normalizeNodeId(items[i].id),
        isFolder: isFolder(items[i]),
        nestTarget: isFolder(items[i]) ? row.querySelector(".item-main") : null,
        dropParentId: state.currentFolderId,
        getDragIds,
        getDragLabel: (id) => {
          const node = state.treeMap.get(id);
          return node?.title || node?.url || t("common.untitled");
        },
        getDragPreviewIcon: (id) => {
          const node = state.treeMap.get(id);
          if (!node?.url) {
            return Object.assign(document.createElement("span"), {
              className: "drag-preview-stack__icon",
              textContent: "📁",
            });
          }
          return createFaviconImg(node.url, 16);
        },
        onNestInFolder: handleDropOnFolder,
        onReorderAtIndex: handleReorderDrop,
        onDragStart: startDragVisual,
        onDragEnd: endDragVisual,
      }));
    }
  }

  els.content.appendChild(list);
  if (rowCleanups.length) {
    exploreDndCleanup = combine(...rowCleanups);
  }
}

function createItemRow(node, options = {}) {
  const {
    showCheckbox = false,
    showDelete = true,
    extraActions = [],
    selectionSet = null,
    onSelectionChange = null,
  } = options;
  const selection = selectionSet ?? state.selectedIds;
  const row = document.createElement("div");
  row.className = "item-row";
  if (isFolder(node)) row.classList.add("item-row--folder");
  const nodeId = normalizeNodeId(node.id);
  row.dataset.id = nodeId;
  if (selection.has(nodeId)) row.classList.add("selected");
  applyCutVisual(row, nodeId);

  if (showCheckbox) {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "item-checkbox";
    cb.checked = selection.has(nodeId);
    cb.addEventListener("change", () => {
      if (cb.checked) selection.add(nodeId);
      else selection.delete(nodeId);
      row.classList.toggle("selected", cb.checked);
      state.lastClickedId = nodeId;
      if (selectionSet) onSelectionChange?.();
      else updateToolbar();
    });
    row.appendChild(cb);
  }

  const main = document.createElement("div");
  main.className = "item-main";

  if (isFolder(node)) {
    const icon = document.createElement("span");
    icon.className = "folder-icon";
    icon.textContent = "📁";
    main.appendChild(icon);
  } else {
    main.appendChild(createFaviconImg(node.url));
  }

  const text = document.createElement("div");
  text.className = "item-text";

  if (node.breadcrumb) {
    const meta = document.createElement("div");
    meta.className = "item-meta";
    meta.textContent = node.breadcrumb;
    text.appendChild(meta);
  }

  const title = document.createElement("div");
  title.className = "item-title";
  title.textContent = node.title || node.url || t("common.untitled");
  title.addEventListener("dblclick", (e) => {
    e.preventDefault();
    e.stopPropagation();
    startRename(node, title, () => renderExploreContent());
  });
  text.appendChild(title);

  if (node.url) {
    const url = document.createElement("div");
    url.className = "item-url";
    url.textContent = node.url;
    text.appendChild(url);
  }

  main.appendChild(text);
  row.appendChild(main);

  row.addEventListener("click", (e) => {
    if (e.target.closest(".item-actions, button:not(.item-checkbox), .item-rename-input")) return;

    if (showCheckbox) {
      if (e.target.closest(".item-checkbox") && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        return;
      }

      if (e.shiftKey) {
        e.preventDefault();
        selectRangeTo(nodeId);
        state.lastClickedId = nodeId;
        renderExploreContent();
        updateToolbar();
        return;
      }

      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        toggleRowSelection(nodeId, row);
        state.lastClickedId = nodeId;
        return;
      }

      selectSingleItem(nodeId);
      return;
    }

    if (e.target.closest(".item-checkbox")) return;

    state.lastClickedId = nodeId;

    if (isFolder(node) && !state.searchQuery) {
      state.currentFolderId = node.id;
      state.selectedFolderIds.clear();
      state.selectedFolderIds.add(nodeId);
      renderExploreContent();
      renderFolderTree();
      return;
    }

    if (node.url) {
      chrome.tabs.create({ url: node.url });
    }
  });

  main.addEventListener("dblclick", (e) => {
    if (e.target.closest(".item-checkbox, .item-actions, button, .item-title, .item-rename-input")) return;
    e.preventDefault();

    if (isFolder(node) && !state.searchQuery) {
      state.currentFolderId = node.id;
      state.selectedIds.clear();
      renderExploreContent();
      renderFolderTree();
      return;
    }

    if (node.url) {
      chrome.tabs.create({ url: node.url });
    }
  });

  const actions = document.createElement("div");
  actions.className = "item-actions";

  for (const action of extraActions) {
    actions.appendChild(action);
  }

  if (showDelete) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-sm btn-danger";
    delBtn.textContent = t("common.delete");
    delBtn.addEventListener("click", () => deleteNode(node));
    actions.appendChild(delBtn);
  }

  row.appendChild(actions);
  return row;
}

async function handleDropOnFolder(folderId, dragIds) {
  if (state.dropInProgress) return;
  const allDragIds = (dragIds ?? []).map(normalizeNodeId);
  const filtered = allDragIds.filter((id) => canDropOnFolder(id, folderId));
  if (!filtered.length) {
    if (allDragIds.length) {
      showToast(t("explore.moveFolderIntoSelf"), "error");
    }
    return;
  }

  state.dropInProgress = true;
  try {
    const undoPositions = await captureMovePositions(filtered, state.treeMap, getChildren);
    for (const id of filtered) {
      const apiChildren = await getChildren(folderId);
      await move(id, { parentId: folderId, index: apiChildren.length });
    }
    const label = filtered.length > 1
      ? t("toast.moveManySuccess", { count: filtered.length })
      : t("toast.moveOneSuccess");
    recordUndo(createMoveUndoEntry(
      undoPositions,
      filtered.length > 1 ? t("undo.moveMany") : t("undo.moveOne")
    ));
    showToast(label, "success");
    clearDragState();
    await loadTree();
  } catch (err) {
    showToast(t("toast.moveError", { message: err.message }), "error");
  } finally {
    state.dropInProgress = false;
  }
}

async function handleReorderDrop(parentId, targetNodeId, edge, dragIds) {
  const children = await getChildren(parentId);
  const dropIndex = children.findIndex(
    (child) => normalizeNodeId(child.id) === normalizeNodeId(targetNodeId)
  );
  if (dropIndex < 0) return;
  const targetIndex = edge === "bottom" ? dropIndex + 1 : dropIndex;
  await handleDropAtIndex(parentId, targetIndex, dragIds);
}

async function handleDropAtIndex(parentId, targetIndex, dragIds) {
  if (state.dropInProgress) return;
  const normalizedIds = [...new Set((dragIds ?? []).map(normalizeNodeId))];
  if (!normalizedIds.length) return;

  state.dropInProgress = true;

  try {
    const undoPositions = await captureMovePositions(normalizedIds, state.treeMap, getChildren);
    const children = await getChildren(parentId);
    const childIds = children.map((child) => normalizeNodeId(child.id));
    const effectiveIds = minimizeMoveTargets(normalizedIds, state.treeMap);
    const localOrdered = childIds.filter((id) => effectiveIds.includes(id));
    const externalOrdered = orderIdsByTree(
      effectiveIds.filter((id) => !localOrdered.includes(id)),
      state.tree
    );
    const insertIds = [...localOrdered, ...externalOrdered];
    const withoutDragged = childIds.filter((id) => !normalizedIds.includes(id));
    const draggedBeforeTarget = childIds
      .slice(0, Math.min(targetIndex, childIds.length))
      .filter((id) => normalizedIds.includes(id)).length;
    const insertAt = Math.max(
      0,
      Math.min(withoutDragged.length, targetIndex - draggedBeforeTarget)
    );
    const newOrder = [
      ...withoutDragged.slice(0, insertAt),
      ...insertIds,
      ...withoutDragged.slice(insertAt),
    ];

    for (let i = 0; i < newOrder.length; i += 1) {
      const id = newOrder[i];
      const currentChildren = await getChildren(parentId);
      const currentIndex = currentChildren.findIndex(
        (child) => normalizeNodeId(child.id) === id
      );
      if (currentIndex === i) continue;
      await move(id, { parentId, index: i });
    }

    const label = normalizedIds.length > 1
      ? t("toast.reorderManySuccess", { count: normalizedIds.length })
      : t("toast.reorderOneSuccess");
    recordUndo(createMoveUndoEntry(
      undoPositions,
      normalizedIds.length > 1 ? t("undo.reorderMany") : t("undo.reorderOne")
    ));
    showToast(label, "success");
    clearDragState();
    await loadTree();
  } catch (err) {
    showToast(t("toast.moveError", { message: err.message }), "error");
  } finally {
    state.dropInProgress = false;
  }
}

function isDescendant(ancestorId, nodeId) {
  let current = state.treeMap.get(nodeId);
  while (current?.parentId) {
    if (current.parentId === ancestorId) return true;
    current = state.treeMap.get(current.parentId);
  }
  return false;
}

function canDropOnFolder(dragId, folderId) {
  if (dragId === folderId) return false;
  const node = state.treeMap.get(dragId);
  if (!node) return false;
  if (isFolder(node) && isDescendant(dragId, folderId)) return false;
  return true;
}

function canReorderToParent(dragId, parentId) {
  if (normalizeNodeId(dragId) === normalizeNodeId(parentId)) return false;
  const node = state.treeMap.get(dragId);
  if (!node) return false;
  if (isFolder(node) && isDescendant(dragId, parentId)) return false;
  return true;
}

async function deleteNode(node) {
  const label = isFolder(node)
    ? t("confirm.deleteNodeFolder", { title: node.title })
    : t("confirm.deleteNodeBookmark", { title: node.title || node.url });
  if (!confirm(label)) return;
  try {
    const undoSnapshots = await captureDeleteSnapshots([normalizeNodeId(node.id)], state.treeMap, getChildren);
    if (isFolder(node)) await removeTree(node.id);
    else await remove(node.id);
    state.selectedIds.delete(normalizeNodeId(node.id));
    recordUndo(createDeleteUndoEntry(undoSnapshots, t("undo.delete")));
    showToast(t("toast.deleteSuccess"), "success");
    await loadTree();
  } catch (err) {
    showToast(t("toast.deleteError", { message: err.message }), "error");
  }
}

async function deleteSelected() {
  if (state.selectedIds.size === 0) return;
  if (!confirm(t("confirm.deleteSelected", { count: state.selectedIds.size }))) return;
  const ids = [...state.selectedIds];
  try {
    const effectiveIds = minimizeMoveTargets(ids, state.treeMap);
    const undoSnapshots = await captureDeleteSnapshots(effectiveIds, state.treeMap, getChildren);
    for (const id of effectiveIds) {
      const node = state.treeMap.get(id);
      if (!node) continue;
      if (isFolder(node)) await removeTree(id);
      else await remove(id);
    }
    state.selectedIds.clear();
    recordUndo(createDeleteUndoEntry(
      undoSnapshots,
      effectiveIds.length > 1 ? t("undo.deleteMany") : t("undo.delete")
    ));
    showToast(t("toast.deleteSelectedSuccess", { count: effectiveIds.length }), "success");
    await loadTree();
  } catch (err) {
    showToast(t("toast.deleteError", { message: err.message }), "error");
  }
}

function renderDuplicates() {
  els.breadcrumb.textContent = t("duplicates.breadcrumb");
  const duplicates = findDuplicateBookmarks(state.tree);
  els.content.innerHTML = "";

  const stats = document.createElement("div");
  stats.className = "stats-bar";
  stats.textContent = duplicates.length === 0
    ? t("duplicates.statsNone")
    : t("duplicates.statsFound", { count: duplicates.length });
  els.content.appendChild(stats);

  if (duplicates.length === 0) {
    els.content.appendChild(emptyState(t("duplicates.emptyTitle"), t("duplicates.emptyMessage")));
    return;
  }

  const totalToRemove = duplicates.reduce((sum, g) => sum + g.nodes.length - 1, 0);
  if (totalToRemove > 0) {
    const bulkBtn = document.createElement("button");
    bulkBtn.type = "button";
    bulkBtn.className = "btn btn-danger";
    bulkBtn.textContent = t("duplicates.deleteAllButton", { count: totalToRemove });
    bulkBtn.style.marginBottom = "16px";
    bulkBtn.addEventListener("click", () => deleteAllDuplicateBookmarks(duplicates));
    els.content.appendChild(bulkBtn);
  }

  for (const group of duplicates) {
    els.content.appendChild(createDuplicateGroup(group));
  }
}

function createDuplicateGroup(group) {
  const card = document.createElement("div");
  card.className = "group-card";

  const header = document.createElement("div");
  header.className = "group-header";
  const title = document.createElement("div");
  title.className = "group-title";
  title.textContent = group.nodes[0].url;
  header.appendChild(title);

  card.appendChild(header);

  const body = document.createElement("div");
  body.className = "group-body";
  for (const node of group.nodes) {
    body.appendChild(createItemRow(node, { showCheckbox: false }));
  }
  card.appendChild(body);
  return card;
}

async function removeBookmarksSafely(nodes, keepIds = new Set()) {
  const targets = [...new Map(nodes.map((n) => [n.id, n])).values()]
    .filter((n) => !keepIds.has(n.id));
  let deleted = 0;
  for (const node of targets) {
    try {
      await remove(node.id);
      deleted++;
    } catch (err) {
      if (!/can't find bookmark/i.test(err.message)) throw err;
    }
  }
  return deleted;
}

async function deleteAllDuplicateBookmarks(groups) {
  const toDelete = [];
  const toKeep = [];
  for (const group of groups) {
    const { keep, rest } = partitionNodesForDeletion(group.nodes, state.treeMap);
    toKeep.push(keep);
    toDelete.push(...rest);
  }
  const keepIds = new Set(toKeep.map((n) => n.id));
  const targets = toDelete.filter((n) => !keepIds.has(n.id));
  if (targets.length === 0) return;

  const msg = groups.length === 1
    ? t("confirm.deleteDuplicatesOneGroup", { count: targets.length })
    : t("confirm.deleteDuplicatesManyGroups", { count: targets.length, groupCount: groups.length });
  if (!confirm(msg)) return;

  try {
    const deleted = await removeBookmarksSafely(targets, keepIds);
    showToast(t("toast.duplicatesDeleted", { count: deleted }), "success");
    await loadTree();
  } catch (err) {
    showToast(t("toast.organize.error", { message: err.message }), "error");
  }
}

function renderEmptyFolders() {
  els.breadcrumb.textContent = t("empty.breadcrumb");
  const empty = findEmptyFolders(state.tree);
  els.content.innerHTML = "";

  const stats = document.createElement("div");
  stats.className = "stats-bar";
  stats.textContent = empty.length === 0
    ? t("empty.statsNone")
    : t("empty.statsFound", { count: empty.length });
  els.content.appendChild(stats);

  if (empty.length === 0) {
    els.content.appendChild(emptyState(t("empty.emptyTitle"), t("empty.emptyMessage")));
    return;
  }

  if (empty.length > 1) {
    const bulkBtn = document.createElement("button");
    bulkBtn.type = "button";
    bulkBtn.className = "btn btn-danger";
    bulkBtn.textContent = t("empty.deleteAllButton", { count: empty.length });
    bulkBtn.style.marginBottom = "16px";
    bulkBtn.addEventListener("click", () => deleteAllEmpty(empty));
    els.content.appendChild(bulkBtn);
  }

  const list = document.createElement("div");
  list.className = "item-list";
  for (const folder of empty) {
    list.appendChild(createItemRow(folder, { showCheckbox: false }));
  }
  els.content.appendChild(list);
}

async function deleteAllEmpty(folders) {
  if (!confirm(t("confirm.deleteEmptyFolders", { count: folders.length }))) return;
  try {
    for (const folder of folders) await removeTree(folder.id);
    showToast(t("toast.emptyFoldersDeleted", { count: folders.length }), "success");
    await loadTree();
  } catch (err) {
    showToast(t("toast.organize.error", { message: err.message }), "error");
  }
}

function renderFolderDuplicates() {
  els.breadcrumb.textContent = t("folderDupes.breadcrumb");
  const { sameName, sameContent } = findDuplicateFolders(state.tree);
  els.content.innerHTML = "";

  const total = sameName.length + sameContent.length;
  const stats = document.createElement("div");
  stats.className = "stats-bar";
  stats.textContent = total === 0
    ? t("folderDupes.statsNone")
    : t("folderDupes.statsFound", { sameNameCount: sameName.length, sameContentCount: sameContent.length });
  els.content.appendChild(stats);

  if (total === 0) {
    els.content.appendChild(emptyState(t("folderDupes.emptyTitle"), t("folderDupes.emptyMessage")));
    return;
  }

  els.content.appendChild(createFolderDupeHelpBox());

  if (sameName.length) {
    const label = document.createElement("div");
    label.className = "section-label";
    label.textContent = t("folderDupes.sectionSameName");
    els.content.appendChild(label);
    for (const group of sameName) {
      els.content.appendChild(createFolderDupeGroup(group));
    }
  }

  if (sameContent.length) {
    const label = document.createElement("div");
    label.className = "section-label";
    label.textContent = t("folderDupes.sectionSameContent");
    els.content.appendChild(label);

    const totalToRemove = sameContent.reduce((sum, g) => sum + g.folders.length - 1, 0);
    if (totalToRemove > 0) {
      const bulkBtn = document.createElement("button");
      bulkBtn.type = "button";
      bulkBtn.className = "btn btn-danger";
      bulkBtn.textContent = t("folderDupes.deleteAllIdenticalButton", { count: totalToRemove });
      bulkBtn.style.marginBottom = "16px";
      bulkBtn.addEventListener("click", () => deleteAllSameContentDuplicates(sameContent));
      els.content.appendChild(bulkBtn);
    }

    for (const group of sameContent) {
      els.content.appendChild(createFolderDupeGroup(group));
    }
  }
}

function createFolderDupeHelpBox() {
  const box = document.createElement("div");
  box.className = "folder-dupe-help";

  const title = document.createElement("h3");
  title.className = "folder-dupe-help-title";
  title.textContent = t("folderDupes.helpTitle");
  box.appendChild(title);

  const grid = document.createElement("div");
  grid.className = "folder-dupe-help-grid";

  grid.appendChild(createFolderDupeHelpItem(
    t("folderDupes.helpDeleteTitle"),
    t("folderDupes.helpDeleteText")
  ));

  grid.appendChild(createFolderDupeHelpItem(
    t("folderDupes.helpMergeTitle"),
    t("folderDupes.helpMergeText")
  ));

  box.appendChild(grid);
  return box;
}

function createFolderDupeHelpItem(heading, text) {
  const item = document.createElement("div");
  item.className = "folder-dupe-help-item";

  const strong = document.createElement("strong");
  strong.textContent = heading;
  item.appendChild(strong);

  const p = document.createElement("p");
  p.textContent = text;
  item.appendChild(p);

  return item;
}

function getFolderDupeGroupDescription(group) {
  if (group.type === "content") {
    return t("folderDupes.groupDescContent", { count: group.folders.length });
  }
  return t("folderDupes.groupDescName", { count: group.folders.length });
}

function getFolderDupeGroupKey(group) {
  return `${group.type}:${group.folders.map((f) => f.id).sort().join(",")}`;
}

function getFolderMergeState(group) {
  const key = getFolderDupeGroupKey(group);
  if (!state.folderMergeSelections.has(key)) {
    state.folderMergeSelections.set(key, { selected: new Set(), targetId: null });
  }
  return state.folderMergeSelections.get(key);
}

function createFolderDupeGroup(group) {
  const mergeState = getFolderMergeState(group);
  const card = document.createElement("div");
  card.className = "group-card";

  const header = document.createElement("div");
  header.className = "group-header";
  const title = document.createElement("div");
  title.className = "group-title";
  title.textContent = group.label;
  header.appendChild(title);
  card.appendChild(header);

  const description = document.createElement("p");
  description.className = "group-description";
  description.textContent = getFolderDupeGroupDescription(group);
  card.appendChild(description);

  const selectionBar = document.createElement("div");
  selectionBar.className = "group-selection-bar";

  const selectionLabel = document.createElement("span");
  selectionLabel.className = "group-selection-label";
  selectionLabel.textContent = t("folderDupes.selectionCount", {
    selected: mergeState.selected.size,
    total: group.folders.length,
  });
  selectionBar.appendChild(selectionLabel);

  const selectionActions = document.createElement("div");
  selectionActions.className = "group-selection-actions";

  const selectAllBtn = document.createElement("button");
  selectAllBtn.type = "button";
  selectAllBtn.className = "btn btn-sm btn-secondary";
  selectAllBtn.textContent = t("common.selectAll");
  selectAllBtn.disabled = mergeState.selected.size === group.folders.length;
  selectAllBtn.addEventListener("click", () => {
    for (const folder of group.folders) mergeState.selected.add(folder.id);
    if (!mergeState.targetId) mergeState.targetId = group.folders[0]?.id ?? null;
    renderFolderDuplicates();
  });
  selectionActions.appendChild(selectAllBtn);

  const selectNoneBtn = document.createElement("button");
  selectNoneBtn.type = "button";
  selectNoneBtn.className = "btn btn-sm btn-secondary";
  selectNoneBtn.textContent = t("common.selectNone");
  selectNoneBtn.disabled = mergeState.selected.size === 0;
  selectNoneBtn.addEventListener("click", () => {
    mergeState.selected.clear();
    mergeState.targetId = null;
    renderFolderDuplicates();
  });
  selectionActions.appendChild(selectNoneBtn);

  selectionBar.appendChild(selectionActions);
  card.appendChild(selectionBar);

  const body = document.createElement("div");
  body.className = "group-body";
  for (const folder of group.folders) {
    const row = createItemRow(folder, {
      showCheckbox: true,
      showDelete: false,
      selectionSet: mergeState.selected,
      onSelectionChange: () => {
        if (!mergeState.selected.has(mergeState.targetId)) {
          mergeState.targetId = null;
        }
        if (mergeState.selected.size === 1 && !mergeState.targetId) {
          mergeState.targetId = [...mergeState.selected][0];
        }
        renderFolderDuplicates();
      },
    });
    if (folder.urlCount != null) {
      const meta = row.querySelector(".item-meta");
      if (meta) meta.textContent += t("folderDupes.urlCountMeta", { count: folder.urlCount });
    }
    body.appendChild(row);
  }
  card.appendChild(body);

  card.appendChild(createFolderDupeActionsPanel(group, mergeState));

  return card;
}

function createFolderDupeActionsPanel(group, mergeState) {
  const panel = document.createElement("div");
  panel.className = "folder-dupe-actions";

  if (group.type === "content") {
    panel.appendChild(createDeleteCopiesBlock(group));

    const divider = document.createElement("div");
    divider.className = "folder-dupe-actions-divider";
    divider.textContent = t("common.or");
    panel.appendChild(divider);
  }

  panel.appendChild(createCombineBlock(group, mergeState));

  return panel;
}

function createDeleteCopiesBlock(group) {
  const block = document.createElement("div");
  block.className = "folder-dupe-action-block folder-dupe-action-block--delete";

  const title = document.createElement("div");
  title.className = "folder-dupe-action-title";
  title.textContent = t("folderDupes.deleteCopiesTitle");
  block.appendChild(title);

  const desc = document.createElement("p");
  desc.className = "folder-dupe-action-desc";
  desc.textContent = t("folderDupes.deleteCopiesDesc");
  block.appendChild(desc);

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "btn btn-secondary btn-sm";
  deleteBtn.textContent = t("folderDupes.deleteCopiesButton", { count: group.folders.length - 1 });
  deleteBtn.addEventListener("click", () => deleteIdenticalCopies(group));
  block.appendChild(deleteBtn);

  return block;
}

function createCombineBlock(group, mergeState) {
  const block = document.createElement("div");
  block.className = "folder-dupe-action-block folder-dupe-action-block--combine";

  const title = document.createElement("div");
  title.className = "folder-dupe-action-title";
  title.textContent = t("folderDupes.combineTitle");
  block.appendChild(title);

  const desc = document.createElement("p");
  desc.className = "folder-dupe-action-desc";
  desc.textContent = group.type === "content"
    ? t("folderDupes.combineDescContent")
    : t("folderDupes.combineDescName");
  block.appendChild(desc);

  if (mergeState.selected.size < 2) {
    const hint = document.createElement("p");
    hint.className = "folder-dupe-action-hint";
    hint.textContent = t("folderDupes.combineHint", { count: mergeState.selected.size });
    block.appendChild(hint);
    return block;
  }

  const targetLabel = document.createElement("div");
  targetLabel.className = "folder-merge-title";
  targetLabel.textContent = t("folderDupes.mergeTargetLabel");
  block.appendChild(targetLabel);

  const options = document.createElement("div");
  options.className = "folder-merge-options";

  const selectedFolders = group.folders.filter((f) => mergeState.selected.has(f.id));
  if (!mergeState.targetId || !mergeState.selected.has(mergeState.targetId)) {
    mergeState.targetId = selectedFolders[0]?.id ?? null;
  }

  for (const folder of selectedFolders) {
    const label = document.createElement("label");
    label.className = "folder-merge-option";
    if (folder.id === mergeState.targetId) label.classList.add("selected");

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = `merge-target-${getFolderDupeGroupKey(group)}`;
    radio.value = folder.id;
    radio.checked = folder.id === mergeState.targetId;
    radio.addEventListener("change", () => {
      if (radio.checked) {
        mergeState.targetId = folder.id;
        renderFolderDuplicates();
      }
    });

    const text = document.createElement("div");
    text.className = "folder-merge-option-text";

    const name = document.createElement("div");
    name.className = "folder-merge-option-name";
    name.textContent = folder.title || t("common.untitled");
    text.appendChild(name);

    if (folder.breadcrumb) {
      const path = document.createElement("div");
      path.className = "folder-merge-option-path";
      path.textContent = folder.breadcrumb;
      text.appendChild(path);
    }

    label.appendChild(radio);
    label.appendChild(text);
    options.appendChild(label);
  }

  block.appendChild(options);

  const mergeBtn = document.createElement("button");
  mergeBtn.type = "button";
  mergeBtn.className = "btn btn-primary btn-sm";
  mergeBtn.textContent = t("folderDupes.mergeButton", { count: mergeState.selected.size });
  mergeBtn.addEventListener("click", () => mergeSelectedFolders(group, mergeState));
  block.appendChild(mergeBtn);

  return block;
}

async function mergeSelectedFolders(group, mergeState) {
  const selectedIds = [...mergeState.selected];
  const targetId = mergeState.targetId;

  try {
    validateFolderMerge(targetId, selectedIds, state.treeMap);
  } catch (err) {
    showToast(err.message, "error");
    return;
  }

  const targetFolder = group.folders.find((f) => f.id === targetId);
  const sourceCount = selectedIds.filter((id) => id !== targetId).length;
  const targetLabel = targetFolder?.title || t("common.targetFolder");

  if (!confirm(t("confirm.mergeFolders", { sourceCount, targetLabel }))) {
    return;
  }

  try {
    state.tree = await getTree();
    state.treeMap = buildTreeMap(state.tree);

    const result = await mergeFolders(
      targetId,
      selectedIds,
      state.treeMap
    );

    state.folderMergeSelections.delete(getFolderDupeGroupKey(group));
    showToast(
      t("toast.mergeSuccess", {
        mergedSources: result.mergedSources,
        moved: result.moved,
        skippedPart: result.skipped
          ? t("toast.mergeSkippedPart", { skipped: result.skipped })
          : ".",
      }),
      "success"
    );
    await loadTree();
  } catch (err) {
    showToast(t("toast.organize.error", { message: err.message }), "error");
  }
}

async function removeFoldersSafely(folders, keepIds = new Set()) {
  const targets = minimizeDeleteTargets(folders, state.treeMap, keepIds);
  let deleted = 0;
  for (const folder of targets) {
    try {
      await removeTree(folder.id);
      deleted++;
    } catch (err) {
      if (!/can't find bookmark/i.test(err.message)) throw err;
    }
  }
  return deleted;
}

async function deleteIdenticalCopies(group) {
  const { keep, rest } = partitionNodesForDeletion(group.folders, state.treeMap);
  if (!confirm(t("confirm.deleteIdenticalCopies", { count: rest.length, keepTitle: keep.title }))) return;
  try {
    const deleted = await removeFoldersSafely(rest, new Set([keep.id]));
    state.folderMergeSelections.delete(getFolderDupeGroupKey(group));
    showToast(t("toast.identicalCopiesDeleted", { count: deleted }), "success");
    await loadTree();
  } catch (err) {
    showToast(t("toast.organize.error", { message: err.message }), "error");
  }
}

async function deleteAllSameContentDuplicates(groups) {
  const toDelete = [];
  const toKeep = [];
  for (const group of groups) {
    const { keep, rest } = partitionNodesForDeletion(group.folders, state.treeMap);
    toKeep.push(keep);
    toDelete.push(...rest);
  }
  const keepIds = new Set(toKeep.map((f) => f.id));
  const targets = minimizeDeleteTargets(toDelete, state.treeMap, keepIds);
  if (targets.length === 0) return;

  const msg = groups.length === 1
    ? t("confirm.deleteAllIdenticalOneGroup", { count: targets.length })
    : t("confirm.deleteAllIdenticalManyGroups", { count: targets.length, groupCount: groups.length });
  if (!confirm(msg)) return;

  try {
    const deleted = await removeFoldersSafely(targets, keepIds);
    showToast(t("toast.identicalCopiesDeleted", { count: deleted }), "success");
    await loadTree();
  } catch (err) {
    showToast(t("toast.organize.error", { message: err.message }), "error");
  }
}

function emptyState(title, message) {
  const div = document.createElement("div");
  div.className = "empty-state";
  div.innerHTML = `<h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p>`;
  return div;
}

async function loadOrganizeModels() {
  const org = state.organize;
  org.loadingModels = true;
  org.error = null;
  if (state.currentView === "organize") renderOrganizeStatusOnly();

  try {
    const models = await listModels(org.ollamaUrl);
    org.models = models;
    const usable = models.filter(isUsableChatModel);
    if (!org.selectedModel || !models.includes(org.selectedModel)) {
      org.selectedModel = pickDefaultModel(models);
    }
    if (org.selectedModel) {
      localStorage.setItem("organize_model", org.selectedModel);
    }
  } catch (err) {
    org.models = [];
    org.error = t("organize.ollamaConnectError", { message: err.message });
  } finally {
    org.loadingModels = false;
    if (state.currentView === "organize") renderOrganize();
  }
}

function renderOrganizeStatusOnly() {
  const status = els.content.querySelector(".organize-status");
  if (status) {
    status.className = "organize-status loading";
    status.textContent = t("organize.loadingModels");
  }
}

function formatOrganizeProgressDetail(bookmarkCount, percent) {
  return t("organize.progressDetail", { bookmarkCount, percent });
}

function computeRawProgressPercent(progress) {
  const { current, total, status, stream } = progress;
  if (status === "finalizing") return 100;
  const batchTotal = Math.max(1, total);
  const batchIndex = Math.max(0, current - 1);
  const slice = 100 / batchTotal;

  if (status === "done") {
    return (current / batchTotal) * 100;
  }

  const streamRatio = stream?.ratio ?? 0;
  return (batchIndex + streamRatio * 0.98) * slice;
}

function computeOverallProgressPercent(progress) {
  return Math.round(computeRawProgressPercent(progress));
}

let organizeProgressDisplay = 0;
let organizeProgressTarget = 0;
let organizeProgressAnimId = null;

function resetOrganizeProgressAnimation() {
  organizeProgressDisplay = 0;
  organizeProgressTarget = 0;
  if (organizeProgressAnimId != null) {
    cancelAnimationFrame(organizeProgressAnimId);
    organizeProgressAnimId = null;
  }
}

function syncOrganizeProgressTarget(progress) {
  organizeProgressTarget = computeRawProgressPercent(progress);
  ensureOrganizeProgressAnimation();
}

function ensureOrganizeProgressAnimation() {
  if (organizeProgressAnimId != null) return;

  const step = () => {
    let diff = organizeProgressTarget - organizeProgressDisplay;

    if (state.organize.loading && Math.abs(diff) < 0.05 && state.organize.batchProgress) {
      const progress = state.organize.batchProgress;
      const driftCap = computeRawProgressPercent({
        ...progress,
        stream: {
          ...progress.stream,
          ratio: Math.min(0.97, (progress.stream?.ratio ?? 0) + 0.02),
        },
      });
      if (organizeProgressDisplay < driftCap - 0.02) {
        organizeProgressDisplay = Math.min(driftCap, organizeProgressDisplay + 0.035);
        diff = organizeProgressTarget - organizeProgressDisplay;
      }
    }

    if (Math.abs(diff) < 0.03) {
      organizeProgressDisplay = organizeProgressTarget;
    } else {
      organizeProgressDisplay += diff * 0.16;
    }

    const panel = els.content.querySelector(".organize-progress");
    if (panel) {
      const fill = panel.querySelector(".organize-progress-fill");
      const percentText = panel.querySelector(".organize-progress-percent");
      const clamped = Math.min(100, Math.max(0, organizeProgressDisplay));
      if (fill) fill.style.width = `${clamped}%`;
      if (percentText) percentText.textContent = `${Math.round(clamped)}%`;
      const detail = panel.querySelector(".organize-progress-detail");
      const bookmarkCount = state.organize.batchProgress?.bookmarkCount;
      if (detail && bookmarkCount != null) {
        detail.textContent = formatOrganizeProgressDetail(bookmarkCount, Math.round(clamped));
      }
      panel.classList.toggle("organize-progress--determinate", clamped > 0.5);
      panel.setAttribute("aria-valuenow", String(Math.round(clamped)));
    }

    const stillAnimating = Math.abs(organizeProgressTarget - organizeProgressDisplay) > 0.03;
    if (state.organize.loading || stillAnimating) {
      organizeProgressAnimId = requestAnimationFrame(step);
    } else {
      organizeProgressAnimId = null;
    }
  };

  organizeProgressAnimId = requestAnimationFrame(step);
}

function updateOrganizeProgressPanel(panel, progress) {
  if (!panel || !progress) return;

  const label = panel.querySelector(".organize-progress-label");
  const detail = panel.querySelector(".organize-progress-detail");
  const streamRow = panel.querySelector(".organize-progress-stream");
  const streamFolders = panel.querySelector(".organize-progress-folders");
  const { bookmarkCount, status, stream } = progress;

  panel.classList.toggle("organize-progress--active", status !== "finalizing");
  panel.classList.toggle("organize-progress--finalizing", status === "finalizing");

  syncOrganizeProgressTarget(progress);
  panel.setAttribute("aria-valuemin", "0");
  panel.setAttribute("aria-valuemax", "100");

  const percent = Math.round(computeRawProgressPercent(progress));
  label.textContent = status === "finalizing"
    ? t("organize.progressFinalizing")
    : t("organize.progressAnalyzing");
  detail.textContent = formatOrganizeProgressDetail(bookmarkCount, percent);

  if (streamRow && streamFolders) {
    const folders = stream?.folders ?? [];
    if (folders.length > 0 && status !== "finalizing") {
      streamRow.hidden = false;
      streamFolders.textContent = folders.join(", ");
    } else {
      streamRow.hidden = true;
    }
  }
}

function createOrganizeProgressPanel(progress) {
  const panel = document.createElement("div");
  panel.className = "organize-progress";
  panel.setAttribute("role", "progressbar");
  panel.setAttribute("aria-live", "polite");

  const header = document.createElement("div");
  header.className = "organize-progress-header";

  const label = document.createElement("div");
  label.className = "organize-progress-label";
  header.appendChild(label);

  const percentText = document.createElement("div");
  percentText.className = "organize-progress-percent";
  header.appendChild(percentText);

  panel.appendChild(header);

  const track = document.createElement("div");
  track.className = "organize-progress-track";

  const indeterminate = document.createElement("div");
  indeterminate.className = "organize-progress-indeterminate";
  indeterminate.setAttribute("aria-hidden", "true");
  track.appendChild(indeterminate);

  const fill = document.createElement("div");
  fill.className = "organize-progress-fill";
  const fillInner = document.createElement("div");
  fillInner.className = "organize-progress-fill-inner";
  fillInner.setAttribute("aria-hidden", "true");
  fill.appendChild(fillInner);
  track.appendChild(fill);
  panel.appendChild(track);

  const detail = document.createElement("div");
  detail.className = "organize-progress-detail";
  panel.appendChild(detail);

  const streamRow = document.createElement("div");
  streamRow.className = "organize-progress-stream";
  streamRow.hidden = true;
  streamRow.innerHTML = `<span class="organize-progress-stream-label">${escapeHtml(t("organize.detectedFoldersLabel"))}</span>`;
  const streamFolders = document.createElement("span");
  streamFolders.className = "organize-progress-folders";
  streamRow.appendChild(streamFolders);
  panel.appendChild(streamRow);

  updateOrganizeProgressPanel(panel, progress);
  return panel;
}

let organizeProgressRaf = null;

function scheduleOrganizeProgress() {
  if (organizeProgressRaf != null) return;
  organizeProgressRaf = requestAnimationFrame(() => {
    organizeProgressRaf = null;
    renderOrganizeProgress();
  });
}

function renderOrganizeProgress() {
  const panel = els.content.querySelector(".organize-progress");
  if (!panel || !state.organize.batchProgress) return;
  updateOrganizeProgressPanel(panel, state.organize.batchProgress);
}

function updateOrganizeProgressStreamFolders() {
  const panel = els.content.querySelector(".organize-progress");
  if (!panel || !state.organize.batchProgress) return;
  const streamRow = panel.querySelector(".organize-progress-stream");
  const streamFolders = panel.querySelector(".organize-progress-folders");
  const folders = state.organize.batchProgress.stream?.folders ?? [];
  if (!streamRow || !streamFolders) return;
  if (folders.length > 0 && state.organize.batchProgress.status !== "finalizing") {
    streamRow.hidden = false;
    streamFolders.textContent = folders.join(", ");
  }
}

function getOrganizeSourceBookmarks() {
  const scope = state.organize.scope;
  const folderId = state.currentFolderId;
  return collectBookmarks(state.tree, scope === "all" ? "all" : "folder", folderId);
}

function renderOrganize() {
  const existingBody = els.content.querySelector(".organize-body");
  const scrollTop = existingBody?.scrollTop ?? 0;
  const previewEl = els.content.querySelector(".organize-folder-preview");
  if (previewEl) {
    state.organize.folderPreviewOpen = previewEl.open;
  }

  els.breadcrumb.textContent = t("organize.breadcrumb");
  els.content.innerHTML = "";

  const layout = document.createElement("div");
  layout.className = "organize-layout";

  const header = document.createElement("div");
  header.className = "organize-header";

  const form = document.createElement("div");
  form.className = "organize-form";

  const scopeField = document.createElement("div");
  scopeField.className = "organize-field";
  scopeField.innerHTML = `<label>${escapeHtml(t("organize.scopeLabel"))}</label>`;
  const scopeOpts = document.createElement("div");
  scopeOpts.className = "organize-scope";
  for (const [value, labelKey] of [
    ["folder", "organize.scopeFolder"],
    ["all", "organize.scopeAll"],
  ]) {
    const lbl = document.createElement("label");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "organize-scope";
    radio.value = value;
    radio.checked = state.organize.scope === value;
    radio.addEventListener("change", () => {
      state.organize.scope = value;
      resetOrganizeProposalState();
      void dismissOrganizeJob();
      saveUiState();
      renderOrganize();
    });
    lbl.appendChild(radio);
    lbl.appendChild(document.createTextNode(t(labelKey)));
    scopeOpts.appendChild(lbl);
  }
  scopeField.appendChild(scopeOpts);
  form.appendChild(scopeField);

  const destField = document.createElement("div");
  destField.className = "organize-field";
  const destFolder = state.treeMap.get(state.currentFolderId);
  const destLabel = destFolder?.title || t("common.untitled");
  destField.innerHTML = `
    <label>${escapeHtml(t("organize.destLabel"))}</label>
    <div class="organize-status">${escapeHtml(t("organize.destHint", { folderName: destLabel }))}</div>
  `;
  form.appendChild(destField);

  const bookmarks = getOrganizeSourceBookmarks();
  const { batchSize, batchCount } = getBatchPlan(bookmarks);
  const countField = document.createElement("div");
  countField.className = "organize-status";
  countField.textContent = batchCount > 1
    ? t("organize.bookmarkCountBatches", { count: bookmarks.length, batchCount, batchSize })
    : t("organize.bookmarkCountSingle", { count: bookmarks.length });
  form.appendChild(countField);

  const row = document.createElement("div");
  row.className = "organize-field-row";

  const urlField = document.createElement("div");
  urlField.className = "organize-field";
  urlField.innerHTML = `<label for="ollama-url">${escapeHtml(t("organize.ollamaUrlLabel"))}</label>`;
  const urlInput = document.createElement("input");
  urlInput.id = "ollama-url";
  urlInput.type = "url";
  urlInput.value = state.organize.ollamaUrl;
  urlInput.placeholder = DEFAULT_OLLAMA_URL;
  urlField.appendChild(urlInput);
  row.appendChild(urlField);

  const modelField = document.createElement("div");
  modelField.className = "organize-field";
  modelField.innerHTML = `<label for="ollama-model">${escapeHtml(t("organize.modelLabel"))}</label>`;
  const modelSelect = document.createElement("select");
  modelSelect.id = "ollama-model";
  modelSelect.disabled = state.organize.loadingModels || state.organize.models.length === 0;
  if (state.organize.models.length === 0) {
    const opt = document.createElement("option");
    opt.textContent = state.organize.loadingModels
      ? t("organize.modelLoading")
      : t("organize.modelNone");
    modelSelect.appendChild(opt);
  } else {
    for (const name of state.organize.models) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name + (isUsableChatModel(name) ? "" : ` ${t("organize.modelNotRecommended")}`);
      opt.selected = name === state.organize.selectedModel;
      modelSelect.appendChild(opt);
    }
  }
  modelField.appendChild(modelSelect);
  row.appendChild(modelField);

  const langField = document.createElement("div");
  langField.className = "organize-field";
  langField.innerHTML = `<label for="organize-language">${escapeHtml(t("organize.languageLabel"))}</label>`;
  const langSelect = document.createElement("select");
  langSelect.id = "organize-language";
  for (const [code, { label }] of Object.entries(ORGANIZE_LANGUAGES)) {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = label;
    opt.selected = code === state.organize.language;
    langSelect.appendChild(opt);
  }
  langSelect.addEventListener("change", () => {
    state.organize.language = langSelect.value;
    localStorage.setItem("organize_language", state.organize.language);
    resetOrganizeProposalState();
    void dismissOrganizeJob();
    renderOrganize();
  });
  langField.appendChild(langSelect);
  row.appendChild(langField);

  form.appendChild(row);

  const actions = document.createElement("div");
  actions.className = "organize-actions";

  const refreshModelsBtn = document.createElement("button");
  refreshModelsBtn.type = "button";
  refreshModelsBtn.className = "btn btn-secondary";
  refreshModelsBtn.textContent = t("organize.refreshModels");
  refreshModelsBtn.addEventListener("click", () => {
    state.organize.ollamaUrl = normalizeOllamaUrl(urlInput.value.trim() || DEFAULT_OLLAMA_URL);
    localStorage.setItem("organize_ollama_url", state.organize.ollamaUrl);
    loadOrganizeModels();
  });
  actions.appendChild(refreshModelsBtn);

  const generateBtn = document.createElement("button");
  generateBtn.type = "button";
  generateBtn.className = "btn btn-primary";
  generateBtn.textContent = state.organize.loading
    ? t("organize.generateLoading")
    : t("organize.generateIdle");
  generateBtn.disabled = state.organize.loading || bookmarks.length === 0;
  generateBtn.addEventListener("click", () => generateOrganizeProposal(urlInput, modelSelect, langSelect));
  actions.appendChild(generateBtn);

  if (state.organize.loading) {
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-secondary";
    cancelBtn.textContent = t("common.cancelAnalysis");
    cancelBtn.addEventListener("click", () => {
      void cancelOrganizeAnalysis();
    });
    actions.appendChild(cancelBtn);
  }

  form.appendChild(actions);

  if (state.organize.error) {
    const err = document.createElement("div");
    err.className = "organize-status error";
    err.textContent = state.organize.error;
    form.appendChild(err);
  } else if (state.organize.loading) {
    const progress = state.organize.batchProgress ?? {
      current: 0,
      total: batchCount,
      batchSize,
      bookmarkCount: bookmarks.length,
      status: "running",
    };
    form.appendChild(createOrganizeProgressPanel(progress));
  }

  header.appendChild(form);
  layout.appendChild(header);

  const body = document.createElement("div");
  body.className = "organize-body";

  const preview = document.createElement("details");
  preview.className = "organize-folder-preview";
  preview.open = state.organize.folderPreviewOpen ?? true;
  preview.addEventListener("toggle", () => {
    state.organize.folderPreviewOpen = preview.open;
  });

  const summary = document.createElement("summary");
  summary.className = "organize-folder-preview-summary";

  const previewTitle = document.createElement("span");
  previewTitle.className = "organize-folder-preview-title";
  previewTitle.textContent = state.organize.scope === "all"
    ? t("organize.previewTitleAll")
    : t("organize.previewTitleFolder", { folderName: destFolder?.title || t("common.folder") });
  summary.appendChild(previewTitle);

  const previewMeta = document.createElement("span");
  previewMeta.className = "organize-folder-preview-meta";
  if (state.organize.scope === "all") {
    previewMeta.textContent = t("organize.previewMetaAll", { count: bookmarks.length });
  } else {
    const folderItems = getFolderChildren(state.tree, state.currentFolderId);
    previewMeta.textContent = t("organize.previewMetaFolder", {
      itemCount: folderItems.length,
      bookmarkCount: bookmarks.length,
    });
  }
  summary.appendChild(previewMeta);
  preview.appendChild(summary);

  const previewContent = document.createElement("div");
  previewContent.className = "organize-folder-preview-content";

  if (state.organize.scope === "all") {
    previewContent.appendChild(renderFolderPreviewList(
      bookmarks,
      t("organize.previewEmptyAllTitle"),
      t("organize.previewEmptyAllMessage")
    ));
  } else {
    const folderItems = getFolderChildren(state.tree, state.currentFolderId);
    previewContent.appendChild(renderFolderPreviewList(
      folderItems,
      t("common.emptyFolderTitle"),
      t("organize.previewEmptyFolderMessage")
    ));
  }
  preview.appendChild(previewContent);
  body.appendChild(preview);

  if (state.organize.proposal) {
    body.appendChild(renderOrganizeProposal(state.organize.proposal, state.organize.proposalBookmarks));
  }

  layout.appendChild(body);
  els.content.appendChild(layout);

  if (state.organize.loading && state.organize.batchProgress) {
    syncOrganizeProgressTarget(state.organize.batchProgress);
  }

  requestAnimationFrame(() => {
    const bodyEl = els.content.querySelector(".organize-body");
    if (bodyEl && scrollTop > 0) bodyEl.scrollTop = scrollTop;
  });

  if (state.organize.scrollToProposal) {
    state.organize.scrollToProposal = false;
    requestAnimationFrame(() => {
      body.querySelector(".organize-proposal")?.scrollIntoView({ block: "start" });
    });
  }
}

function renderOrganizeProposal(proposal, bookmarks) {
  const bookmarkMap = new Map(bookmarks.map((b) => [b.id, b]));
  const wrap = document.createElement("div");
  wrap.className = "organize-proposal";

  const header = document.createElement("div");
  header.className = "organize-proposal-header";
  const counts = countProposalItems(proposal);
  header.innerHTML = `
    <h3>${escapeHtml(t("organize.proposalTitle"))}</h3>
    <p>${escapeHtml(proposal.summary)}</p>
    <p>${escapeHtml(t("organize.proposalCounts", { folders: counts.folders, bookmarks: counts.bookmarks }))}</p>
  `;
  wrap.appendChild(header);

  const actions = document.createElement("div");
  actions.className = "organize-proposal-actions";

  const selectAllBtn = document.createElement("button");
  selectAllBtn.type = "button";
  selectAllBtn.className = "btn btn-secondary btn-sm";
  selectAllBtn.textContent = t("common.selectAll");
  selectAllBtn.addEventListener("click", () => {
    state.organize.selectedGroups = new Set(proposal.groups.map((_, i) => i));
    renderOrganize();
  });
  actions.appendChild(selectAllBtn);

  const selectNoneBtn = document.createElement("button");
  selectNoneBtn.type = "button";
  selectNoneBtn.className = "btn btn-secondary btn-sm";
  selectNoneBtn.textContent = t("common.selectNone");
  selectNoneBtn.addEventListener("click", () => {
    state.organize.selectedGroups = new Set();
    renderOrganize();
  });
  actions.appendChild(selectNoneBtn);

  const applySelectedBtn = document.createElement("button");
  applySelectedBtn.type = "button";
  applySelectedBtn.className = "btn btn-primary btn-sm";
  applySelectedBtn.textContent = t("organize.applySelection");
  applySelectedBtn.addEventListener("click", () => applyOrganizeSelection(false));
  actions.appendChild(applySelectedBtn);

  const applyAllBtn = document.createElement("button");
  applyAllBtn.type = "button";
  applyAllBtn.className = "btn btn-danger btn-sm";
  applyAllBtn.textContent = t("organize.applyAll");
  applyAllBtn.addEventListener("click", () => applyOrganizeSelection(true));
  actions.appendChild(applyAllBtn);

  wrap.appendChild(actions);

  proposal.groups.forEach((group, index) => {
    wrap.appendChild(renderOrganizeGroup(group, index, bookmarkMap));
  });

  if (proposal.missing?.length) {
    const missing = document.createElement("div");
    missing.className = "organize-missing";
    missing.textContent = t("organize.missingBookmarks", { count: proposal.missing.length });
    wrap.appendChild(missing);
  }

  return wrap;
}

function renderOrganizeGroup(group, index, bookmarkMap) {
  const card = document.createElement("div");
  card.className = "organize-group";
  if (state.organize.selectedGroups.has(index)) {
    card.classList.add("selected");
  }

  const header = document.createElement("div");
  header.className = "organize-group-header";

  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = state.organize.selectedGroups.has(index);
  cb.addEventListener("change", () => {
    if (cb.checked) state.organize.selectedGroups.add(index);
    else state.organize.selectedGroups.delete(index);
    card.classList.toggle("selected", cb.checked);
  });
  header.appendChild(cb);

  const title = document.createElement("div");
  title.className = "organize-group-title";
  title.textContent = `📁 ${group.name}`;
  header.appendChild(title);

  const meta = document.createElement("div");
  meta.className = "organize-group-meta";
  const total = countGroupBookmarks(group);
  meta.textContent = t("organize.groupBookmarkCount", { count: total });
  header.appendChild(meta);

  header.addEventListener("click", (e) => {
    if (e.target === cb) return;
    cb.checked = !cb.checked;
    cb.dispatchEvent(new Event("change"));
  });

  card.appendChild(header);

  const body = document.createElement("div");
  body.className = "organize-group-body";
  body.appendChild(renderGroupPreview(group, bookmarkMap));
  card.appendChild(body);

  return card;
}

function countGroupBookmarks(group) {
  let n = group.bookmarkIds.length;
  for (const sub of group.subfolders ?? []) n += countGroupBookmarks(sub);
  return n;
}

function renderGroupPreview(group, bookmarkMap) {
  const frag = document.createDocumentFragment();

  for (const id of group.bookmarkIds) {
    const bm = bookmarkMap.get(id);
    const row = document.createElement("div");
    row.className = "organize-group-bookmark";
    if (bm) {
      row.appendChild(createBookmarkDisplay(bm));
    } else {
      row.textContent = t("organize.bookmarkMissingId", { id });
    }
    frag.appendChild(row);
  }

  for (const sub of group.subfolders ?? []) {
    const subWrap = document.createElement("div");
    subWrap.className = "organize-preview-subfolder";
    const subName = document.createElement("div");
    subName.className = "organize-preview-subfolder-name";
    subName.textContent = `📁 ${sub.name}`;
    subWrap.appendChild(subName);
    subWrap.appendChild(renderGroupPreview(sub, bookmarkMap));
    frag.appendChild(subWrap);
  }

  return frag;
}

async function generateOrganizeProposal(urlInput, modelSelect, langSelect) {
  const org = state.organize;

  org.ollamaUrl = normalizeOllamaUrl(urlInput.value.trim() || DEFAULT_OLLAMA_URL);
  org.selectedModel = modelSelect.value;
  org.language = langSelect?.value || org.language;
  localStorage.setItem("organize_ollama_url", org.ollamaUrl);
  localStorage.setItem("organize_model", org.selectedModel);
  localStorage.setItem("organize_language", org.language);

  const bookmarks = getOrganizeSourceBookmarks();
  if (bookmarks.length === 0) {
    showToast(t("organize.noBookmarksToAnalyze"), "error");
    return;
  }

  const destFolder = state.treeMap.get(state.currentFolderId);
  const contextLabel = buildOrganizeContextLabel(
    org.scope,
    destFolder?.title,
    org.language
  );

  org.runId += 1;
  resetOrganizeProgressAnimation();
  org.loading = true;
  org.error = null;
  org.proposal = null;
  org.folderPreviewOpen = null;
  const batchPlan = getBatchPlan(bookmarks);
  org.batchProgress = {
    current: 0,
    total: batchPlan.batchCount,
    batchSize: batchPlan.batchSize,
    bookmarkCount: bookmarks.length,
    status: "running",
  };
  renderOrganize();

  ensureOrganizeJobSubscription();

  try {
    await startOrganizeJob({
      baseUrl: org.ollamaUrl,
      model: org.selectedModel,
      bookmarks,
      contextLabel,
      language: org.language,
      meta: {
        scope: org.scope,
        folderId: state.currentFolderId,
        destFolderTitle: destFolder?.title ?? "",
      },
    });
  } catch (err) {
    org.loading = false;
    org.batchProgress = null;
    org.error = err.message;
    renderOrganize();
    showToast(t("toast.organize.error", { message: err.message }), "error");
  }
}

async function applyOrganizeSelection(applyAll) {
  const org = state.organize;
  if (!org.proposal) return;

  const indexes = applyAll
    ? new Set(org.proposal.groups.map((_, i) => i))
    : org.selectedGroups;

  if (indexes.size === 0) {
    showToast(t("organize.selectGroupRequired"), "error");
    return;
  }

  const destFolder = state.treeMap.get(state.currentFolderId);
  const selectedCount = [...indexes].reduce((sum, i) => {
    return sum + countGroupBookmarks(org.proposal.groups[i]);
  }, 0);

  const msg = applyAll
    ? t("confirm.applyOrganizeAll", {
      folderTitle: destFolder?.title,
      count: selectedCount,
    })
    : t("confirm.applyOrganizeSelection", {
      folderTitle: destFolder?.title,
      groupCount: indexes.size,
      count: selectedCount,
    });
  if (!confirm(msg)) return;

  try {
    state.tree = await getTree();
    state.treeMap = buildTreeMap(state.tree);

    const filteredProposal = filterProposalToExistingIds(org.proposal, state.tree);
    const { moved, created, reused, skipped } = await applyOrganizeProposal(
      filteredProposal,
      state.currentFolderId,
      indexes,
      { create, move, tree: state.tree }
    );
    await clearOrganizeProposal();
    const skippedMsg = skipped ? t("toast.organizeApplySkipped", { skipped }) : "";
    const reusedMsg = reused ? t("toast.organizeApplyReused", { reused }) : "";
    showToast(
      t("toast.organizeApplySuccess", { moved, created, reusedMsg, skippedMsg }),
      "success"
    );
    await loadTree();
  } catch (err) {
    showToast(t("toast.organizeApplyError", { message: err.message }), "error");
  }
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function switchView(view) {
  state.currentView = view;
  state.selectedIds.clear();
  state.searchQuery = "";
  els.search.value = "";
  saveUiState();
  syncHistory();
  scrollContentToTop();
  if (view === "organize") loadOrganizeModels();
  render();
}

async function sortCurrentFolder(recursive) {
  const folderId = state.currentFolderId;
  const folder = state.treeMap.get(folderId);
  const folderName = folder?.title || t("common.folder");
  const msg = recursive
    ? t("confirm.sortFolderRecursive", { folderName })
    : t("confirm.sortFolder", { folderName });
  if (!confirm(msg)) return;

  const deps = { getChildren, move };
  try {
    const undoPositions = recursive
      ? await captureFolderSubtreePositions(folderId, getChildren)
      : await captureMovePositions(
        (await getChildren(folderId)).map((child) => String(child.id)),
        state.treeMap,
        getChildren
      );
    const moves = recursive
      ? await sortFolderTreeAlphabetically(folderId, deps)
      : await sortFolderAlphabetically(folderId, deps);
    if (moves > 0) {
      recordUndo(createMoveUndoEntry(undoPositions, t("undo.sort")));
    }
    showToast(
      moves > 0 ? t("toast.sortDone") : t("toast.sortAlreadyDone"),
      "success"
    );
    await loadTree();
  } catch (err) {
    showToast(t("toast.sortError", { message: err.message }), "error");
  }
}

function canAcceptPanelDrop(ids, folderId) {
  if (state.currentView !== "explore" || state.searchQuery.trim()) return false;
  return ids.some((id) => canDropOnFolder(id, folderId));
}

function setupPanelDnd() {
  const panel = document.getElementById("panel");
  panelDndCleanup?.();
  panelDndCleanup = setupFolderDropTarget(panel, () => state.currentFolderId, {
    canAcceptDrop: canAcceptPanelDrop,
    onDrop: (folderId, ids) => handleDropOnFolder(folderId, ids),
    ignoreItemRows: true,
  });
}

els.tabs.forEach((tab) => {
  tab.addEventListener("click", () => switchView(tab.dataset.view));
});

els.search.addEventListener("input", () => {
  if (state.currentView !== "explore") switchView("explore");
  state.searchQuery = els.search.value;
  state.selectedIds.clear();
  saveUiState();
  syncHistory();
  renderExploreContent();
  updateToolbar();
});

els.refreshBtn.addEventListener("click", () => {
  loadTree();
  showToast(t("toast.refreshSuccess"));
});

els.cutSelected.addEventListener("click", () => void cutSelected());
els.copySelected.addEventListener("click", () => void copySelected());
els.undoAction.addEventListener("click", () => void undoLastAction());
els.pasteItems.addEventListener("click", () => void pasteFromClipboard());
els.deleteSelected.addEventListener("click", deleteSelected);

els.selectAll.addEventListener("click", () => {
  for (const item of getCurrentListItems()) state.selectedIds.add(normalizeNodeId(item.id));
  renderExploreContent();
  updateToolbar();
});

els.sortFolder.addEventListener("click", () => sortCurrentFolder(false));
els.sortFolderRecursive.addEventListener("click", () => sortCurrentFolder(true));

els.sidebarToggle.addEventListener("click", () => {
  els.sidebar.classList.toggle("open");
});

document.addEventListener("click", (e) => {
  if (window.innerWidth <= 768 && els.sidebar.classList.contains("open")) {
    if (!els.sidebar.contains(e.target) && e.target !== els.sidebarToggle) {
      els.sidebar.classList.remove("open");
    }
  }
});

document.addEventListener("keydown", (e) => {
  if (state.editingId || isEditableTarget(e.target)) return;

  const meta = e.metaKey || e.ctrlKey;

  if (meta && e.key === "z" && !e.shiftKey) {
    e.preventDefault();
    void undoLastAction();
    return;
  }

  if (state.currentView !== "explore") return;

  if ((e.key === "Backspace" || e.key === "Delete") && state.selectedIds.size > 0) {
    e.preventDefault();
    void deleteSelected();
    return;
  }

  if (meta && e.key === "c" && state.selectedIds.size > 0 && !state.searchQuery.trim()) {
    e.preventDefault();
    void copySelected();
    return;
  }

  if (meta && e.key === "x" && state.selectedIds.size > 0 && !state.searchQuery.trim()) {
    e.preventDefault();
    void cutSelected();
    return;
  }

  if (meta && e.key === "v" && state.clipboard && !state.searchQuery.trim()) {
    e.preventDefault();
    void pasteFromClipboard();
    return;
  }

  if (meta && e.key === "a" && !state.searchQuery.trim()) {
    e.preventDefault();
    for (const item of getCurrentListItems()) state.selectedIds.add(normalizeNodeId(item.id));
    renderExploreContent();
    updateToolbar();
    return;
  }

  if ((e.key === "Enter" || e.key === "F2") && state.selectedIds.size === 1) {
    e.preventDefault();
    startRenameSelected();
  }
});

let reloadTimer = null;

subscribe(() => {
  if (state.organize.loading) return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => loadTree(), 300);
});

window.addEventListener("popstate", (event) => {
  const prevFolder = state.currentFolderId;
  if (event.state) {
    applyUiState({
      view: event.state.view,
      folderId: event.state.folder,
      searchQuery: event.state.q ?? "",
      organizeScope: localStorage.getItem("organize_scope"),
    });
  } else {
    loadUiState();
  }
  if (
    state.currentView === "organize"
    && event.state?.folder
    && event.state.folder !== prevFolder
  ) {
    resetOrganizeProposalState();
    void dismissOrganizeJob();
  }
  if (state.treeMap.size) validateFolderId();
  saveUiState();
  render();
  if (state.currentView === "organize") loadOrganizeModels();
});

initI18n();
applyStaticI18n();
onLocaleChange(() => {
  applyStaticI18n();
  render();
});
els.uiLocale?.addEventListener("change", () => setLocale(els.uiLocale.value));
setupPanelDnd();

loadUiState();

resumeOrganizeIfActive()
  .then(() => loadTree())
  .then(() => {
    syncHistory(true);
    if (state.currentView === "organize") loadOrganizeModels();
  })
  .catch((err) => {
    showToast(t("toast.loadError", { message: err.message }), "error");
  });

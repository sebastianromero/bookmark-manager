import {
  attachClosestEdge,
  extractClosestEdge,
} from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  draggable,
  dropTargetForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { pointerOutsideOfPreview } from "@atlaskit/pragmatic-drag-and-drop/element/pointer-outside-of-preview";
import { setCustomNativeDragPreview } from "@atlaskit/pragmatic-drag-and-drop/element/set-custom-native-drag-preview";
import { createFaviconImg } from "./favicon.js";
import { t } from "./i18n.js";

export const BOOKMARK_DRAG_TYPE = "bookmark-item";

function getDropIndicatorRoot(row) {
  return row.closest(".item-list, .folder-tree") ?? document.body;
}

function clearAllDropIndicators(root = document.body) {
  root.querySelectorAll(".drop-indicator").forEach((el) => el.remove());
}

function placeDropIndicator(row, edge) {
  const root = getDropIndicatorRoot(row);
  clearAllDropIndicators(root);
  const indicator = document.createElement("div");
  indicator.className = "drop-indicator";
  indicator.dataset.edge = edge;
  row.insertAdjacentElement(edge === "top" ? "beforebegin" : "afterend", indicator);
}

function syncDropIndicator(row, self) {
  const edge = extractClosestEdge(self.data);
  if (!edge) {
    clearAllDropIndicators(getDropIndicatorRoot(row));
    return;
  }
  placeDropIndicator(row, edge);
}

function canDropSource(source, targetNodeId) {
  if (source.data.type !== BOOKMARK_DRAG_TYPE) return false;
  const ids = source.data.ids ?? [];
  return !ids.includes(targetNodeId);
}

function isNearVerticalEdge(element, input, threshold = 12) {
  const rect = element.getBoundingClientRect();
  const offsetY = input.clientY - rect.top;
  return offsetY <= threshold || offsetY >= rect.height - threshold;
}

function isPointerOverItemDropRow(input) {
  const target = document.elementFromPoint(input.clientX, input.clientY);
  return !!target?.closest(".item-row, .folder-item, .drop-indicator");
}

function clearNestHighlight(row) {
  row.classList.remove("drag-over");
}

function clearReorderHint(row) {
  clearAllDropIndicators(getDropIndicatorRoot(row));
  row.classList.remove("drag-over-edge");
}

export function clearDragDropIndicators() {
  clearAllDropIndicators(document.body);
}

export function setupBookmarkRowDnd({
  row,
  nodeId,
  isFolder,
  nestTarget = null,
  dropParentId,
  getDragIds,
  getDragLabel,
  getDragPreviewIcon,
  onNestInFolder,
  onReorderAtIndex,
  onDragStart,
  onDragEnd,
}) {
  const parts = [
    draggable({
      element: row,
      getInitialData: () => ({
        type: BOOKMARK_DRAG_TYPE,
        ids: getDragIds(nodeId),
        primaryId: nodeId,
      }),
      onGenerateDragPreview({ nativeSetDragImage, source }) {
        const ids = source.data.ids ?? [nodeId];
        setCustomNativeDragPreview({
          nativeSetDragImage,
          getOffset: pointerOutsideOfPreview({ x: "20px", y: "20px" }),
          render({ container }) {
            container.appendChild(
              buildStackedDragPreview(ids, getDragLabel, getDragPreviewIcon)
            );
          },
        });
      },
      onDragStart: () => onDragStart(nodeId),
      onDrop: () => onDragEnd(),
    }),
  ];

  const nestElement = isFolder ? (nestTarget ?? row) : null;
  if (nestElement) {
    parts.push(dropTargetForElements({
      element: nestElement,
      canDrop: ({ source, input }) => {
        if (!canDropSource(source, nodeId)) return false;
        if (isNearVerticalEdge(row, input)) return false;
        return true;
      },
      onDragEnter: () => {
        clearReorderHint(row);
        row.classList.add("drag-over");
      },
      onDragLeave: () => clearNestHighlight(row),
      onDrop: ({ source }) => {
        clearNestHighlight(row);
        onNestInFolder(nodeId, source.data.ids ?? []);
      },
    }));
  }

  if (dropParentId != null) {
    parts.push(dropTargetForElements({
      element: row,
      canDrop: ({ source }) => canDropSource(source, nodeId),
      getData: ({ input }) => attachClosestEdge(
        {},
        { element: row, input, allowedEdges: ["top", "bottom"] }
      ),
      getIsSticky: () => true,
      onDragEnter: ({ self }) => {
        clearNestHighlight(row);
        syncDropIndicator(row, self);
      },
      onDrag: ({ self }) => syncDropIndicator(row, self),
      onDragLeave: () => clearReorderHint(row),
      onDrop: ({ self, source }) => {
        clearNestHighlight(row);
        clearReorderHint(row);
        const edge = extractClosestEdge(self.data);
        if (!edge) return;
        onReorderAtIndex(dropParentId, nodeId, edge, source.data.ids ?? []);
      },
    }));
  }

  return combine(...parts);
}

export function setupFolderDropTarget(element, getFolderId, { canAcceptDrop, onDrop, ignoreItemRows = false }) {
  return dropTargetForElements({
    element,
    canDrop: ({ source, input }) => {
      if (source.data.type !== BOOKMARK_DRAG_TYPE) return false;
      if (ignoreItemRows && isPointerOverItemDropRow(input)) return false;
      const folderId = getFolderId();
      if (!folderId) return false;
      return canAcceptDrop(source.data.ids ?? [], folderId);
    },
    onDragEnter: () => element.classList.add("drag-over"),
    onDragLeave: () => element.classList.remove("drag-over"),
    onDrop: ({ source }) => {
      element.classList.remove("drag-over");
      onDrop(getFolderId(), source.data.ids ?? []);
    },
  });
}

function buildStackedDragPreview(ids, getLabel, getIcon) {
  const preview = document.createElement("div");
  preview.className = "drag-preview-stack";
  const stackCount = Math.min(ids.length, 4);
  const visibleIds = ids.slice(0, stackCount);

  for (let i = visibleIds.length - 1; i >= 0; i -= 1) {
    const id = visibleIds[i];
    const item = document.createElement("div");
    item.className = "drag-preview-stack__item";
    item.style.setProperty("--stack-index", String(visibleIds.length - 1 - i));

    const icon = getIcon?.(id) ?? Object.assign(document.createElement("span"), {
      className: "drag-preview-stack__icon",
      textContent: "📁",
    });
    if (!icon.classList.contains("drag-preview-stack__icon")) {
      icon.classList.add("drag-preview-stack__icon");
    }

    item.append(
      icon,
      Object.assign(document.createElement("span"), {
        className: "drag-preview-stack__label",
        textContent: getLabel(id),
      })
    );
    preview.appendChild(item);
  }

  if (ids.length > 1) {
    const badge = document.createElement("span");
    badge.className = "drag-preview-stack__badge";
    badge.textContent = String(ids.length);
    preview.appendChild(badge);
  }

  return preview;
}

export function setupFolderTreeItemDnd({
  element,
  nestTarget,
  nodeId,
  dropParentId,
  getDragIds,
  getDragLabel,
  canAcceptDrop,
  canAcceptReorder,
  onNestInFolder,
  onReorderAtIndex,
  onDragStart,
  onDragEnd,
}) {
  const nestElement = nestTarget ?? element;

  const parts = [
    draggable({
      element,
      getInitialData: () => ({
        type: BOOKMARK_DRAG_TYPE,
        ids: getDragIds(nodeId),
        primaryId: nodeId,
      }),
      onGenerateDragPreview({ nativeSetDragImage, source }) {
        const ids = source.data.ids ?? [nodeId];
        setCustomNativeDragPreview({
          nativeSetDragImage,
          getOffset: pointerOutsideOfPreview({ x: "20px", y: "20px" }),
          render({ container }) {
            container.appendChild(
              buildStackedDragPreview(ids, getDragLabel, () => Object.assign(document.createElement("span"), {
                className: "drag-preview-stack__icon",
                textContent: "📁",
              }))
            );
          },
        });
      },
      onDragStart: () => onDragStart(nodeId),
      onDrop: () => onDragEnd(),
    }),
    dropTargetForElements({
      element: nestElement,
      canDrop: ({ source, input }) => {
        if (source.data.type !== BOOKMARK_DRAG_TYPE) return false;
        if (!canAcceptDrop(source.data.ids ?? [], nodeId)) return false;
        if (isNearVerticalEdge(element, input)) return false;
        return true;
      },
      onDragEnter: () => {
        clearReorderHint(element);
        element.classList.add("drag-over");
      },
      onDragLeave: () => clearNestHighlight(element),
      onDrop: ({ source }) => {
        clearNestHighlight(element);
        onNestInFolder(nodeId, source.data.ids ?? []);
      },
    }),
  ];

  if (dropParentId != null) {
    parts.push(dropTargetForElements({
      element,
      canDrop: ({ source }) => {
        if (source.data.type !== BOOKMARK_DRAG_TYPE) return false;
        const ids = source.data.ids ?? [];
        if (ids.includes(nodeId)) return false;
        return canAcceptReorder(ids, dropParentId);
      },
      getData: ({ input }) => attachClosestEdge(
        {},
        { element, input, allowedEdges: ["top", "bottom"] }
      ),
      getIsSticky: () => true,
      onDragEnter: ({ self }) => {
        clearNestHighlight(element);
        syncDropIndicator(element, self);
      },
      onDrag: ({ self }) => syncDropIndicator(element, self),
      onDragLeave: () => clearReorderHint(element),
      onDrop: ({ self, source }) => {
        clearNestHighlight(element);
        clearReorderHint(element);
        const edge = extractClosestEdge(self.data);
        if (!edge) return;
        onReorderAtIndex(dropParentId, nodeId, edge, source.data.ids ?? []);
      },
    }));
  }

  return combine(...parts);
}

import { serializeNode, pasteItemSnapshot } from "./clipboardOps.js";
import { isFolder } from "./tree.js";

const MAX_STACK = 50;

/** @type {Array<{ label: string, undo: (deps: object) => Promise<void> }>} */
let stack = [];
let undoInProgress = false;

export function canUndo() {
  return stack.length > 0 && !undoInProgress;
}

export function getUndoLabel() {
  return stack[stack.length - 1]?.label ?? null;
}

export function pushUndo(entry) {
  if (!entry?.undo) return;
  stack.push(entry);
  if (stack.length > MAX_STACK) {
    stack.shift();
  }
}

export function clearUndoStack() {
  stack = [];
}

export function isUndoInProgress() {
  return undoInProgress;
}

export async function performUndo(deps) {
  if (!canUndo()) return false;
  const entry = stack.pop();
  if (!entry) return false;

  undoInProgress = true;
  try {
    await entry.undo(deps);
    return true;
  } finally {
    undoInProgress = false;
  }
}

function sortPositionsForRestore(positions) {
  return [...positions].sort((a, b) => {
    if (a.parentId !== b.parentId) return a.parentId.localeCompare(b.parentId);
    return b.index - a.index;
  });
}

function sortSnapshotsForRestore(snapshots) {
  return [...snapshots].sort((a, b) => {
    if (a.parentId !== b.parentId) return a.parentId.localeCompare(b.parentId);
    return a.index - b.index;
  });
}

export async function captureMovePositions(ids, treeMap, getChildren) {
  const positions = [];
  for (const id of ids) {
    const node = treeMap.get(String(id));
    if (!node?.parentId) continue;
    const siblings = await getChildren(node.parentId);
    const index = siblings.findIndex((child) => String(child.id) === String(id));
    if (index < 0) continue;
    positions.push({
      id: String(id),
      parentId: String(node.parentId),
      index,
    });
  }
  return positions;
}

export async function captureDeleteSnapshots(ids, treeMap, getChildren) {
  const snapshots = [];
  for (const id of ids) {
    const node = treeMap.get(String(id));
    if (!node?.parentId) continue;
    const siblings = await getChildren(node.parentId);
    const index = siblings.findIndex((child) => String(child.id) === String(id));
    if (index < 0) continue;
    snapshots.push({
      parentId: String(node.parentId),
      index,
      item: serializeNode(node),
    });
  }
  return snapshots;
}

export async function captureFolderSubtreePositions(folderId, getChildren) {
  const positions = [];

  async function walk(parentId) {
    const children = await getChildren(parentId);
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      positions.push({
        id: String(child.id),
        parentId: String(parentId),
        index,
      });
      if (isFolder(child)) {
        await walk(child.id);
      }
    }
  }

  await walk(folderId);
  return positions;
}

export function createMoveUndoEntry(positions, label) {
  if (!positions.length) return null;
  return {
    label,
    undo: async ({ move }) => {
      for (const pos of sortPositionsForRestore(positions)) {
        await move(pos.id, { parentId: pos.parentId, index: pos.index });
      }
    },
  };
}

export function createDeleteUndoEntry(snapshots, label) {
  if (!snapshots.length) return null;
  return {
    label,
    undo: async (deps) => {
      for (const snapshot of sortSnapshotsForRestore(snapshots)) {
        await pasteItemSnapshot(snapshot.item, snapshot.parentId, snapshot.index, deps);
      }
    },
  };
}

export function createRenameUndoEntry(id, previousTitle, label) {
  return {
    label,
    undo: async ({ update }) => {
      await update(String(id), { title: previousTitle });
    },
  };
}

export function createCreateUndoEntry(createdIds, label) {
  if (!createdIds.length) return null;
  return {
    label,
    undo: async ({ remove, removeTree, get }) => {
      for (const id of [...createdIds].reverse()) {
        const nodes = await get(String(id));
        const node = nodes[0];
        if (!node) continue;
        if (node.url) await remove(String(id));
        else await removeTree(String(id));
      }
    },
  };
}

export function createSortUndoEntry(positions, label) {
  return createMoveUndoEntry(positions, label);
}

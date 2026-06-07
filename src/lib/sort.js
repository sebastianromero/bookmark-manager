import { isFolder } from "./tree.js";

function sortKey(node) {
  const title = (node.title || "").trim();
  if (title) return title;
  return node.url ? node.url.trim() : "";
}

export function compareFolderChildren(a, b) {
  const aFolder = isFolder(a);
  const bFolder = isFolder(b);
  if (aFolder !== bFolder) return aFolder ? -1 : 1;
  return sortKey(a).localeCompare(sortKey(b), "es", { sensitivity: "base" });
}

export async function sortFolderAlphabetically(parentId, { getChildren, move }) {
  const children = await getChildren(parentId);
  if (children.length < 2) return 0;

  const sorted = [...children].sort(compareFolderChildren);
  let moves = 0;

  for (let targetIndex = 0; targetIndex < sorted.length; targetIndex++) {
    const current = await getChildren(parentId);
    const currentIndex = current.findIndex((c) => c.id === sorted[targetIndex].id);
    if (currentIndex !== targetIndex) {
      await move(sorted[targetIndex].id, { parentId, index: targetIndex });
      moves++;
    }
  }

  return moves;
}

export async function sortFolderTreeAlphabetically(parentId, { getChildren, move }) {
  let moves = await sortFolderAlphabetically(parentId, { getChildren, move });
  const children = await getChildren(parentId);

  for (const child of children) {
    if (isFolder(child)) {
      moves += await sortFolderTreeAlphabetically(child.id, { getChildren, move });
    }
  }

  return moves;
}

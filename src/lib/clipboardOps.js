import { isDescendantOf } from "./tree.js";

export function serializeNode(node) {
  if (node.url) {
    return { type: "bookmark", title: node.title || "", url: node.url };
  }
  return {
    type: "folder",
    title: node.title || "",
    children: (node.children ?? []).map(serializeNode),
  };
}

export function minimizeMoveTargets(ids, treeMap) {
  const unique = [...new Set(ids)];
  return unique.filter((id) => {
    return !unique.some(
      (other) => other !== id && isDescendantOf(id, other, treeMap)
    );
  });
}

export function captureForCopy(ids, treeMap) {
  const effective = minimizeMoveTargets(ids, treeMap);
  return effective.map((id) => serializeNode(treeMap.get(id))).filter(Boolean);
}

export function orderIdsByTree(ids, tree) {
  const idSet = new Set(ids.map((id) => String(id)));
  const ordered = [];
  const walk = (nodes) => {
    for (const node of nodes) {
      const nodeId = String(node.id);
      if (idSet.has(nodeId)) ordered.push(nodeId);
      if (node.children?.length) walk(node.children);
    }
  };
  walk(tree);
  return ordered;
}

function canMoveToFolder(id, folderId, treeMap) {
  const node = treeMap.get(id);
  if (!node || id === folderId) return false;
  if (!node.url && isDescendantOf(folderId, id, treeMap)) return false;
  return true;
}

export async function pasteCopyItems(items, parentId, deps) {
  const children = await deps.getChildren(parentId);
  let index = children.length;
  const createdIds = [];
  for (const item of items) {
    const created = await pasteItemSnapshot(item, parentId, index, deps);
    createdIds.push(String(created.id));
    index++;
  }
  return { count: items.length, createdIds };
}

async function pasteItemSnapshot(item, parentId, index, deps) {
  if (item.type === "bookmark") {
    return deps.create({ parentId, index, title: item.title, url: item.url });
  }
  const folder = await deps.create({ parentId, index, title: item.title });
  let childIndex = 0;
  for (const child of item.children ?? []) {
    await pasteItemSnapshot(child, folder.id, childIndex, deps);
    childIndex++;
  }
  return folder;
}

export { pasteItemSnapshot };

export async function pasteCutItems(sourceIds, parentId, treeMap, deps) {
  const validIds = minimizeMoveTargets(sourceIds, treeMap).filter((id) =>
    canMoveToFolder(id, parentId, treeMap)
  );
  const children = await deps.getChildren(parentId);
  let index = children.length;
  let moved = 0;
  for (const id of validIds) {
    await deps.move(id, { parentId, index });
    index++;
    moved++;
  }
  return moved;
}

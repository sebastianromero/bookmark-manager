import {
  walkTree,
  isFolder,
  buildTreeMap,
  buildBreadcrumb,
  folderContentKey,
} from "./tree.js";

export function findDuplicateBookmarks(tree) {
  const groups = new Map();
  walkTree(tree, (node) => {
    if (!node.url) return;
    const key = node.url.trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  });

  const treeMap = buildTreeMap(tree);
  const duplicates = [];
  for (const [url, nodes] of groups) {
    if (nodes.length < 2) continue;
    duplicates.push({
      url,
      nodes: nodes.map((n) => ({
        ...n,
        breadcrumb: buildBreadcrumb(n.id, treeMap),
      })),
    });
  }
  return duplicates.sort((a, b) => b.nodes.length - a.nodes.length);
}

export function findEmptyFolders(tree) {
  const treeMap = buildTreeMap(tree);
  const empty = [];
  walkTree(tree, (node) => {
    if (!isFolder(node)) return;
    if (node.id === "0") return;
    if (!node.children || node.children.length === 0) {
      empty.push({
        ...node,
        breadcrumb: buildBreadcrumb(node.id, treeMap),
      });
    }
  });
  return empty;
}

export function findDuplicateFolders(tree) {
  const treeMap = buildTreeMap(tree);
  const byNameAndParent = new Map();
  const byContent = new Map();

  walkTree(tree, (node) => {
    if (!isFolder(node) || node.id === "0") return;

    const nameKey = `${node.parentId}\0${(node.title || "").trim().toLowerCase()}`;
    if (!byNameAndParent.has(nameKey)) byNameAndParent.set(nameKey, []);
    byNameAndParent.get(nameKey).push(node);

    const contentKey = folderContentKey(node);
    if (contentKey) {
      if (!byContent.has(contentKey)) byContent.set(contentKey, []);
      byContent.get(contentKey).push(node);
    }
  });

  const sameName = [];
  for (const folders of byNameAndParent.values()) {
    if (folders.length < 2) continue;
    sameName.push({
      type: "name",
      label: folders[0].title || "(sin título)",
      folders: folders.map((f) => ({
        ...f,
        breadcrumb: buildBreadcrumb(f.id, treeMap),
      })),
    });
  }

  const sameContent = [];
  for (const folders of byContent.values()) {
    if (folders.length < 2) continue;
    const ids = new Set(folders.map((f) => f.id));
    const alreadyInName = sameName.some((g) =>
      g.folders.every((f) => ids.has(f.id)) && g.folders.length === folders.length
    );
    if (alreadyInName) continue;
    sameContent.push({
      type: "content",
      label: `${folders.length} carpetas con el mismo contenido`,
      folders: folders.map((f) => ({
        ...f,
        breadcrumb: buildBreadcrumb(f.id, treeMap),
        urlCount: folderContentKey(f).split("\0").filter(Boolean).length,
      })),
    });
  }

  return { sameName, sameContent };
}

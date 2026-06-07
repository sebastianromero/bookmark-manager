export function normalizeUrl(url) {
  if (!url) return "";
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    let host = parsed.hostname.toLowerCase();
    if (host.startsWith("www.")) host = host.slice(4);
    const path = parsed.pathname.replace(/\/+$/, "") || "";
    const hash = parsed.hash === "#" ? "" : parsed.hash;
    const port =
      parsed.port && !["80", "443"].includes(parsed.port) ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${host}${port}${path}${parsed.search}${hash}`.toLowerCase();
  } catch {
    if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
      try {
        return normalizeUrl(`https://${trimmed}`);
      } catch {
        /* fall through */
      }
    }
    return trimmed.toLowerCase().replace(/\/+$/, "");
  }
}

export function isFolder(node) {
  return !node.url;
}

export function walkTree(nodes, callback, parent = null) {
  for (const node of nodes) {
    callback(node, parent);
    if (node.children?.length) {
      walkTree(node.children, callback, node);
    }
  }
}

export function buildTreeMap(tree) {
  const map = new Map();
  walkTree(tree, (node) => {
    map.set(node.id, node);
  });
  return map;
}

export function buildBreadcrumb(id, treeMap) {
  const parts = [];
  let current = treeMap.get(id);
  while (current?.parentId) {
    parts.unshift(current.title || "(sin título)");
    current = treeMap.get(current.parentId);
  }
  return parts.join(" › ");
}

export function getNodeDepth(id, treeMap) {
  let depth = 0;
  let current = treeMap.get(id);
  while (current?.parentId) {
    depth++;
    current = treeMap.get(current.parentId);
  }
  return depth;
}

export function pickShallowestNode(nodes, treeMap) {
  return [...nodes].sort((a, b) => {
    const depthDiff = getNodeDepth(a.id, treeMap) - getNodeDepth(b.id, treeMap);
    if (depthDiff !== 0) return depthDiff;
    return String(a.id).localeCompare(String(b.id));
  })[0];
}

export function partitionNodesForDeletion(nodes, treeMap) {
  const keep = pickShallowestNode(nodes, treeMap);
  const rest = nodes.filter((n) => n.id !== keep.id);
  return { keep, rest: minimizeDeleteTargets(rest, treeMap) };
}

export function isDescendantOf(nodeId, ancestorId, treeMap) {
  if (nodeId === ancestorId) return false;
  let current = treeMap.get(nodeId);
  while (current?.parentId) {
    if (current.parentId === ancestorId) return true;
    current = treeMap.get(current.parentId);
  }
  return false;
}

export function minimizeDeleteTargets(nodes, treeMap, keepIds = new Set()) {
  const unique = [...new Map(nodes.map((n) => [n.id, n])).values()];
  return unique.filter((node) => {
    for (const keepId of keepIds) {
      if (isDescendantOf(keepId, node.id, treeMap)) return false;
    }
    return !unique.some(
      (other) => other.id !== node.id && isDescendantOf(node.id, other.id, treeMap)
    );
  });
}

export function getFolderChildren(tree, folderId) {
  const treeMap = buildTreeMap(tree);
  const folder = treeMap.get(folderId);
  return folder?.children ?? [];
}

export function searchBookmarks(tree, query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const results = [];
  walkTree(tree, (node) => {
    if (node.url) {
      const title = (node.title || "").toLowerCase();
      const url = (node.url || "").toLowerCase();
      if (title.includes(q) || url.includes(q)) {
        results.push(node);
      }
    }
  });
  return results;
}

export function collectAllFolders(tree) {
  const folders = [];
  walkTree(tree, (node) => {
    if (isFolder(node)) folders.push(node);
  });
  return folders;
}

export function collectFolderUrls(node) {
  const urls = new Set();
  walkTree(node.children ?? [], (n) => {
    if (n.url) urls.add(normalizeUrl(n.url));
  });
  return [...urls].sort();
}

export function folderContentKey(node) {
  return collectFolderUrls(node).join("\0");
}

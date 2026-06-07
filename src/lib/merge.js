import { isDescendantOf } from "./tree.js";
import { safeMove, safeRemove, getChildren } from "./bookmarks.js";
import { t } from "./i18n.js";

function filterTopLevelSources(sourceIds, treeMap) {
  return sourceIds.filter(
    (id) => !sourceIds.some((other) => other !== id && isDescendantOf(id, other, treeMap))
  );
}

export function validateFolderMerge(targetId, sourceIds, treeMap) {
  if (!targetId) {
    throw new Error(t("errors.merge.noTarget"));
  }

  const uniqueSources = [...new Set(sourceIds)].filter((id) => id !== targetId);
  if (uniqueSources.length === 0) {
    throw new Error(t("errors.merge.minTwoFolders"));
  }

  for (const sourceId of uniqueSources) {
    if (isDescendantOf(targetId, sourceId, treeMap)) {
      throw new Error(t("errors.merge.targetInsideSource"));
    }
  }

  return filterTopLevelSources(uniqueSources, treeMap);
}

async function collectSubtreeUrls(folderId, urls = new Set()) {
  let children;
  try {
    children = await getChildren(folderId);
  } catch {
    return urls;
  }

  for (const child of children) {
    if (child.url) urls.add(child.url.trim());
    else await collectSubtreeUrls(child.id, urls);
  }
  return urls;
}

async function mergeOneFolderInto(sourceId, targetId, targetUrls) {
  let moved = 0;
  let skipped = 0;
  let guard = 0;
  const maxSteps = 10_000;

  while (guard++ < maxSteps) {
    let children;
    try {
      children = await getChildren(sourceId);
    } catch {
      break;
    }
    if (children.length === 0) break;

    const child = children[0];

    if (child.url) {
      const url = child.url.trim();
      if (targetUrls.has(url)) {
        if (await safeRemove(child.id)) skipped++;
      } else if (await safeMove(child.id, { parentId: targetId })) {
        targetUrls.add(url);
        moved++;
      }
      continue;
    }

    let targetChildren;
    try {
      targetChildren = await getChildren(targetId);
    } catch {
      break;
    }

    const nameKey = (child.title || "").trim().toLowerCase();
    const match = targetChildren.find(
      (node) => !node.url && (node.title || "").trim().toLowerCase() === nameKey
    );

    if (match) {
      const nested = await mergeOneFolderInto(child.id, match.id, targetUrls);
      moved += nested.moved;
      skipped += nested.skipped;

      let remaining = [];
      try {
        remaining = await getChildren(child.id);
      } catch {
        remaining = [];
      }

      if (remaining.length === 0) {
        await safeRemove(child.id);
      } else if (await safeMove(child.id, { parentId: targetId })) {
        await collectSubtreeUrls(child.id, targetUrls);
        moved++;
      } else {
        break;
      }
    } else if (await safeMove(child.id, { parentId: targetId })) {
      await collectSubtreeUrls(child.id, targetUrls);
      moved++;
    } else {
      break;
    }
  }

  try {
    const remaining = await getChildren(sourceId);
    if (remaining.length === 0) {
      await safeRemove(sourceId);
    }
  } catch {
    /* source already gone */
  }

  return { moved, skipped };
}

export async function mergeFolders(targetId, sourceIds, treeMap) {
  const sources = validateFolderMerge(targetId, sourceIds, treeMap);
  const targetUrls = await collectSubtreeUrls(targetId);
  let moved = 0;
  let skipped = 0;
  let mergedSources = 0;

  for (const sourceId of sources) {
    const result = await mergeOneFolderInto(sourceId, targetId, targetUrls);
    moved += result.moved;
    skipped += result.skipped;
    mergedSources++;
  }

  return { moved, skipped, mergedSources };
}

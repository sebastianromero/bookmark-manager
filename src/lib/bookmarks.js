export function getTree() {
  return chrome.bookmarks.getTree();
}

export function get(id) {
  return chrome.bookmarks.get(String(id));
}

export async function bookmarkExists(id) {
  try {
    const nodes = await get(id);
    return nodes.length > 0;
  } catch {
    return false;
  }
}

export function move(id, destination) {
  return chrome.bookmarks.move(String(id), destination);
}

export function remove(id) {
  return chrome.bookmarks.remove(String(id));
}

export function removeTree(id) {
  return chrome.bookmarks.removeTree(String(id));
}

export function create(bookmark) {
  return chrome.bookmarks.create(bookmark);
}

export function update(id, changes) {
  return chrome.bookmarks.update(String(id), changes);
}

export function getChildren(id) {
  return chrome.bookmarks.getChildren(String(id));
}

export async function safeMove(id, destination) {
  const sid = String(id);
  try {
    await move(sid, destination);
    return true;
  } catch (err) {
    if (/can't find bookmark/i.test(err.message)) return false;
    throw err;
  }
}

export async function safeRemove(id) {
  const sid = String(id);
  try {
    await remove(sid);
    return true;
  } catch (err) {
    if (/can't find bookmark/i.test(err.message)) return false;
    throw err;
  }
}

export async function safeRemoveTree(id) {
  const sid = String(id);
  try {
    await removeTree(sid);
    return true;
  } catch (err) {
    if (/can't find bookmark/i.test(err.message)) return false;
    throw err;
  }
}

export function subscribe(callback) {
  const events = [
    chrome.bookmarks.onCreated,
    chrome.bookmarks.onRemoved,
    chrome.bookmarks.onChanged,
    chrome.bookmarks.onMoved,
  ];
  for (const event of events) {
    event.addListener(callback);
  }
  return () => {
    for (const event of events) {
      event.removeListener(callback);
    }
  };
}

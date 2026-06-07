export function faviconUrl(pageUrl, size = 32) {
  if (!pageUrl) return "";
  return `/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=${size}`;
}

function extensionIconPath(size = 16) {
  if (size >= 128) return "icons/icon128.png";
  if (size >= 48) return "icons/icon48.png";
  if (size >= 32) return "icons/icon32.png";
  return "icons/icon16.png";
}

export function createFaviconImg(pageUrl, size = 16) {
  const img = document.createElement("img");
  img.className = "favicon";
  img.width = size;
  img.height = size;
  img.alt = "";
  img.loading = "lazy";
  const fallback = extensionIconPath(size);
  if (pageUrl) {
    img.src = faviconUrl(pageUrl, size);
  } else {
    img.src = fallback;
  }
  img.onerror = () => {
    img.src = fallback;
  };
  return img;
}

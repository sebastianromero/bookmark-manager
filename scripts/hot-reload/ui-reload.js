chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "file-change-side-panel") {
    window.location.reload();
  }
});

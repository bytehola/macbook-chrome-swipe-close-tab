// Swipe Forward to Close - service worker.

const DEFAULTS = {
  enabled: true,
  protectPinned: true,
  keepLastTab: true
};

const closing = new Set();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "forward-dead-end") return;
  if (sender.frameId !== 0) return;

  const tabId = sender.tab && sender.tab.id;
  if (typeof tabId !== "number") return;

  // Report the outcome so the page can tell the user why nothing happened
  // instead of leaving a silent no-op.
  void closeTab(tabId).then(
    (reason) => sendResponse({ closed: reason === "closed", reason }),
    () => sendResponse({ closed: false, reason: "error" })
  );
  return true;
});

/** @returns {Promise<"closed"|"disabled"|"pinned"|"last-tab"|"gone"|"error">} */
async function closeTab(tabId) {
  if (closing.has(tabId)) return "error";
  closing.add(tabId);

  try {
    const settings = await chrome.storage.sync.get(DEFAULTS);
    if (settings.enabled === false) return "disabled";

    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      return "gone"; // The tab is already gone.
    }

    if (settings.protectPinned && tab.pinned) return "pinned";

    if (settings.keepLastTab) {
      const siblings = await chrome.tabs.query({ windowId: tab.windowId });
      if (siblings.length <= 1) return "last-tab";
    }

    await chrome.tabs.remove(tabId);
    return "closed";
  } catch {
    // The tab was closed, navigated away, or the window disappeared.
    return "error";
  } finally {
    closing.delete(tabId);
  }
}
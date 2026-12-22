/* Reaching the page. Used by the popup and the service worker.
   Chrome only runs a content script in pages loaded after the extension
   arrives, so a tab may have none yet. These find out and fix it. */

const PAGE_CSS = ["content/content.css"];
const PAGE_JS = ["lib/settings.js", "content/content.js"];

/* Is the content script alive in that tab? */
function ping(tabId) {
  return chrome.tabs
    .sendMessage(tabId, { type: "ping" })
    .then((reply) => reply || null, () => null);
}

async function inject(tabId) {
  const target = { tabId };
  await chrome.scripting.insertCSS({ target, files: PAGE_CSS });
  await chrome.scripting.executeScript({ target, files: PAGE_JS });
}

/* True once the content script answers. False on pages Chrome keeps off
   limits to every extension: its own pages, the Web Store, new tabs. */
async function reach(tabId) {
  if (await ping(tabId)) return true;
  try {
    await inject(tabId);
  } catch {
    return false;
  }
  return ping(tabId);
}

/* Sends a one-time action, such as reading aloud. */
async function tell(tabId, message) {
  if (!(await reach(tabId))) return false;
  return chrome.tabs.sendMessage(tabId, message).then(() => true, () => false);
}

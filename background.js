/* ============================================================
   DyslexAid service worker.
   Keyboard shortcuts, the right-click menu, first-install setup,
   and the voice. Feature shortcuts only flip a setting; every tab
   picks the change up from storage.
   ============================================================ */

importScripts("lib/settings.js", "lib/page.js");

/* ---------- keyboard shortcuts ---------- */
const COMMAND_TO_FEATURE = {
  "toggle-ruler": "ruler",
  "toggle-bionic": "bionic",
};

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === "read-aloud") {
    if (tab?.id) tell(tab.id, { type: "speak" });
    return;
  }
  const feature = COMMAND_TO_FEATURE[command];
  if (!feature) return;
  const saved = await chrome.storage.sync.get(feature);
  await chrome.storage.sync.set({ [feature]: !saved[feature] });
});

/* ---------- right-click menu ---------- */
function addMenus() {
  chrome.contextMenus.removeAll(() => {
    const documentUrlPatterns = ["http://*/*", "https://*/*", "file:///*"];
    chrome.contextMenus.create({ id: "speak-selection", title: "Read the selection aloud", contexts: ["selection"], documentUrlPatterns });
    // A right-click on a Mac selects the word under it, so offer this then too.
    chrome.contextMenus.create({ id: "speak-here", title: "Read aloud from here", contexts: ["page", "link", "selection"], documentUrlPatterns });
  });
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  tell(tab.id, { type: "speak", from: info.menuItemId === "speak-here" ? "pointer" : "selection" });
});

/* ---------- the voice ----------
   The page decides what to read and this speaks it, one sentence at a
   time. Speaking from here has two advantages over doing it in the page:
   Chrome refuses to let a page talk before it has been clicked, and
   leaving the page closes the port, which stops the voice.

   Only voices installed on this computer are ever offered. Chrome also
   lists online voices, which send the text to a server. */
async function localVoices() {
  // Windows lists its own voices a moment after Chrome's online ones, so
  // finding none at first does not mean there are none.
  for (let tries = 0; ; tries++) {
    const local = (await chrome.tts.getVoices()).filter((v) => !v.remote && v.voiceName);
    if (local.length || tries === 8) {
      return local.map((v) => ({ name: v.voiceName, lang: v.lang || "", engine: v.extensionId || "" }));
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

let speakingPort = null;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "read-aloud") return;
  let open = true;
  const post = (message) => open && port.postMessage(message);

  port.onMessage.addListener(async (msg) => {
    if (msg.type === "voices") post({ type: "voices", voices: await localVoices() });
    if (msg.type === "stop" && speakingPort === port) chrome.tts.stop();
    if (msg.type !== "speak") return;

    speakingPort = port;
    chrome.tts
      .speak(msg.text, {
        voiceName: msg.voice.name,
        ...(msg.voice.engine && { extensionId: msg.voice.engine }),
        lang: msg.voice.lang,
        rate: msg.rate,
        enqueue: msg.enqueue,
        onEvent: (e) =>
          post({ type: "event", id: msg.id, event: e.type, charIndex: e.charIndex, length: e.length }),
      })
      .catch(() => post({ type: "event", id: msg.id, event: "error" }));
  });

  port.onDisconnect.addListener(() => {
    open = false;
    if (speakingPort === port) {
      speakingPort = null;
      chrome.tts.stop();
    }
  });
});

/* ---------- first install ----------
   Tabs that are already open have no content script yet, so without this
   the first page someone tries would ignore the popup until a reload.
   The welcome page lets them pick a preset and see it work. */
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.allSettled(tabs.map((tab) => inject(tab.id)));
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  addMenus();
  if (reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("welcome/welcome.html") });
  }
  if (reason === "install" || reason === "update") injectIntoOpenTabs();
});

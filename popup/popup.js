/* ============================================================
   DyslexAid popup.
   Draws itself from the saved settings, and every control only
   writes to storage. Pages pick the change up on their own.
   ============================================================ */

const { FEATURES, TINTS, withDefaults, presetSettings, activePreset, countOn } = DyslexAid;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const save = (update) => chrome.storage.sync.set(update);

const ZOOM = { min: 100, max: 160, step: 10 };
const ALT = /Mac/.test(navigator.platform) ? "Option" : "Alt";
for (const el of $$("[data-help]")) el.dataset.help = el.dataset.help.replaceAll("{alt}", ALT);

for (const tint of TINTS) {
  const b = document.createElement("button");
  b.className = "swatch";
  b.dataset.tint = b.dataset.value = tint;
  b.dataset.choice = "tintColor";
  b.dataset.featureOn = "tint";
  b.setAttribute("aria-label", tint);
  b.title = tint;
  $(".swatches").append(b);
}

let settings = withDefaults({});
let host = null; // hostname of the current tab, if it is a normal web page
let tabId = null;
let pointedAt = null; // the feature under the mouse or keyboard focus

/* ---------- the sample ----------
   Shows what is on, plus the feature being pointed at. */
for (const row of $$(".row-of-text")) {
  for (const node of [...row.childNodes].flatMap((n) => (n.nodeType === 3 ? n : [...n.childNodes]))) {
    const frag = document.createDocumentFragment();
    for (const word of node.data.split(/(\s+)/)) {
      const cut = word.trim().length > 1 ? Math.ceil(word.length * 0.4) : 0;
      if (cut) frag.append(Object.assign(document.createElement("b"), { textContent: word.slice(0, cut) }));
      frag.append(word.slice(cut));
    }
    node.replaceWith(frag);
  }
}
function drawSample() {
  const sample = $("#sample");
  const show = (f) => settings[f] || pointedAt === f;
  sample.style.setProperty("--letter", `${settings.letterSpacing}em`);
  for (const f of ["spacing", "bionic", "links", "ruler", "focus"]) sample.toggleAttribute(`data-${f}`, show(f));
  sample.toggleAttribute("data-zoom", settings.textZoom > 100);
  for (const [f, value] of [["font", settings.fontFamily], ["tint", settings.tintColor]]) {
    if (show(f)) sample.setAttribute(`data-${f}`, value);
    else sample.removeAttribute(`data-${f}`);
  }
}

/* ---------- drawing ---------- */
async function render() {
  settings = withDefaults(await chrome.storage.sync.get(null));
  for (const box of $$("input[data-feature]")) box.checked = Boolean(settings[box.dataset.feature]);
  for (const b of $$("[data-choice]")) {
    const chosen = settings[b.dataset.featureOn] && settings[b.dataset.choice] === b.dataset.value;
    b.setAttribute("aria-pressed", String(chosen));
  }
  const preset = activePreset(settings);
  for (const b of $$("[data-preset]")) b.setAttribute("aria-pressed", String(b.dataset.preset === preset));
  $("#zoom-value").textContent = `${settings.textZoom}%`;
  const on = countOn(settings);
  $("#count").textContent = on ? `${on} on` : "";
  if (host) {
    $("#site-row").hidden = false;
    $("#site-host").textContent = host;
    $("#site-toggle").checked = !settings.pausedSites.includes(host);
  }
  drawSample();
}

/* ---------- explaining ----------
   One fixed spot says what the thing you are pointing at does. It stays
   until you point at something else. */
function explain(e) {
  const el = e.target.closest?.("[data-help]");
  if (!el || document.body.classList.contains("blocked")) return;
  $("#help").textContent = el.dataset.help;
  pointedAt = el.querySelector("[data-feature]")?.dataset.feature ?? null;
  drawSample();
}
document.addEventListener("mouseover", explain);
document.addEventListener("focusin", explain);

/* ---------- controls ---------- */
for (const box of $$("input[data-feature]")) {
  box.addEventListener("change", () => save({ [box.dataset.feature]: box.checked }));
}
for (const b of $$("[data-choice]")) {
  b.addEventListener("click", () => save({ [b.dataset.choice]: b.dataset.value, [b.dataset.featureOn]: true }));
}
for (const b of $$("[data-preset]")) {
  b.addEventListener("click", () => save(presetSettings(b.dataset.preset)));
}
function nudgeZoom(by) {
  save({ textZoom: Math.min(ZOOM.max, Math.max(ZOOM.min, settings.textZoom + by)) });
}
$("#zoom-down").addEventListener("click", () => nudgeZoom(-ZOOM.step));
$("#zoom-up").addEventListener("click", () => nudgeZoom(ZOOM.step));

$("#site-toggle").addEventListener("change", (e) => {
  const others = settings.pausedSites.filter((h) => h !== host);
  save({ pausedSites: e.target.checked ? others : [...others, host] });
});
$("#options").addEventListener("click", () => chrome.runtime.openOptionsPage());

/* Closing the popup lets you watch the page being read. */
$("#speak").addEventListener("click", async () => {
  if (tabId !== null) await tell(tabId, { type: "speak" });
  window.close();
});

/* ---------- start ---------- */
(async () => {
  render();
  chrome.storage.onChanged.addListener(render);

  // The smoke test opens this page as a tab and names the tab to control
  // with ?tab=<id>. Normally it is the tab you are looking at.
  const forced = new URLSearchParams(location.search).get("tab");
  const tab = forced
    ? await chrome.tabs.get(Number(forced))
    : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  tabId = tab?.id ?? null;
  const url = URL.canParse(tab?.url ?? "") ? new URL(tab.url) : null;
  const reached = /^(https?|file):$/.test(url?.protocol) && (await reach(tabId));
  if (reached) {
    if (url.protocol !== "file:") host = url.hostname;
    const state = await ping(tabId);
    if (state?.reading) $("#speak").textContent = "Stop reading";
  } else {
    document.body.classList.add("blocked");
    $("#speak").disabled = true;
    $("#help").textContent =
      "DyslexAid can't work on this page. Chrome keeps its own pages, new tabs, and the Web Store closed to extensions. Open any website to use it.";
  }
  render();
})();

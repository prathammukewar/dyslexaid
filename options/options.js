/* ============================================================
   DyslexAid settings page.
   Draws itself from storage and writes to storage. The article
   beside it runs the real content script, so it follows along.
   ============================================================ */

const { TINTS, withDefaults, voicesFor } = DyslexAid;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const save = (update) => chrome.storage.sync.set(update);
let settings = withDefaults({});

for (const tint of TINTS) {
  const b = document.createElement("button");
  b.className = "swatch";
  b.dataset.key = "tintColor";
  b.dataset.value = b.dataset.tint = tint;
  b.setAttribute("aria-label", tint);
  b.title = tint;
  $(".swatches").append(b);
}
const ALT = /Mac/.test(navigator.platform) ? "Option" : "Alt";
for (const el of $$("[data-alt]")) el.textContent = `${ALT}+${el.dataset.alt}`;

/* ---------- voices ---------- */
const VOICE_NOTE = $("#voice-note").textContent;
async function listVoices() {
  const all = (await chrome.tts.getVoices())
    .filter((v) => !v.remote && v.voiceName)
    .map((v) => ({ name: v.voiceName, lang: v.lang || "" }));
  const base = (lang) => lang.split(/[-_]/)[0].toLowerCase();
  const names = new Intl.DisplayNames(["en"], { type: "language" });
  // The languages this browser is set to come first, then the rest by name.
  const mine = [...new Set(navigator.languages.map(base))];
  const rest = [...new Set(all.map((v) => base(v.lang)))].filter((l) => l && !mine.includes(l));
  rest.sort((a, b) => names.of(a).localeCompare(names.of(b)));

  const select = $("#voice");
  select.replaceChildren(new Option("Best match for the page", ""));
  for (const lang of [...mine, ...rest]) {
    const voices = voicesFor(all, lang);
    if (!voices.length) continue;
    const group = document.createElement("optgroup");
    group.label = names.of(lang);
    for (const v of voices) group.append(new Option(v.name, v.name));
    select.append(group);
  }
  select.value = settings.ttsVoice;
  // The list can start out empty and fill in a moment later.
  $("#hear").disabled = !all.length;
  $("#voice-note").textContent = all.length
    ? VOICE_NOTE
    : "This computer has no voices of its own, so reading aloud can't work yet. Add one in your system's speech settings, then reload this page.";
}

/* ---------- drawing ---------- */
function drawPaused() {
  const list = $("#paused-list");
  list.replaceChildren();
  for (const host of settings.pausedSites) {
    const li = document.createElement("li");
    const remove = document.createElement("button");
    remove.className = "quiet";
    remove.textContent = "Turn back on";
    remove.setAttribute("aria-label", `Turn back on for ${host}`);
    remove.addEventListener("click", () => save({ pausedSites: settings.pausedSites.filter((h) => h !== host) }));
    li.append(host, remove);
    list.append(li);
  }
  $("#paused-empty").hidden = settings.pausedSites.length > 0;
}

async function render() {
  settings = withDefaults(await chrome.storage.sync.get(null));
  for (const box of $$("[data-feature]")) box.checked = Boolean(settings[box.dataset.feature]);
  for (const b of $$("[data-key]")) {
    b.setAttribute("aria-pressed", String(String(settings[b.dataset.key]) === b.dataset.value));
  }
  $("#letters").value = settings.letterSpacing;
  $("#rate").value = settings.ttsRate;
  $("#rate-value").textContent = `${settings.ttsRate.toFixed(1)}×`;
  $("#voice").value = settings.ttsVoice;
  drawPaused();
}

/* ---------- controls ---------- */
for (const box of $$("[data-feature]")) {
  box.addEventListener("change", () => save({ [box.dataset.feature]: box.checked }));
}
/* Picking how a feature should look also turns it on, so you see it. */
for (const b of $$("[data-key]")) {
  const feature = b.closest(".setting").querySelector("[data-feature]").dataset.feature;
  b.addEventListener("click", () => {
    const value = Number(b.dataset.value) || b.dataset.value;
    save({ [b.dataset.key]: value, [feature]: true });
  });
}
/* Sliders write when released: synced storage limits how often it can be
   written to. */
$("#letters").addEventListener("change", (e) => save({ letterSpacing: Number(e.target.value), spacing: true }));
$("#rate").addEventListener("input", (e) => {
  $("#rate-value").textContent = `${Number(e.target.value).toFixed(1)}×`;
});
$("#rate").addEventListener("change", (e) => save({ ttsRate: Number(e.target.value) }));
$("#voice").addEventListener("change", (e) => save({ ttsVoice: e.target.value }));

$("#hear").addEventListener("click", () => $("#sample").contentWindow.dyslexaid.readAloud());
$("#shortcuts").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

/* This wipes everything, so it takes a second click to confirm. */
let armed = null;
$("#reset").addEventListener("click", () => {
  if (armed) {
    chrome.storage.sync.clear();
    clearTimeout(armed);
  }
  $("#reset").textContent = armed ? "Reset everything" : "Click again to reset";
  armed = armed ? null : setTimeout(() => {
    armed = null;
    $("#reset").textContent = "Reset everything";
  }, 4000);
});

render().then(listVoices);
setTimeout(listVoices, 1500);
fillShortcuts();
chrome.storage.onChanged.addListener(render);
chrome.tts.onVoicesChanged?.addListener(listVoices);

/* Welcome page. Saves the same settings the popup does. The article
   beside it runs the real content script, so it shows the real result. */
const { withDefaults, presetSettings, activePreset } = DyslexAid;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

async function render() {
  const s = withDefaults(await chrome.storage.sync.get(null));
  const preset = activePreset(s);
  for (const b of $$("[data-preset]")) {
    b.setAttribute("aria-pressed", String(b.dataset.preset === preset && (preset !== "off" || picked)));
  }
  const font = s.font ? s.fontFamily : "off";
  for (const b of $$("[data-font]")) b.setAttribute("aria-pressed", String(b.dataset.font === font));
}

let picked = false; // "leave it as it is" only lights up once it was chosen
for (const b of $$("[data-preset]")) {
  b.addEventListener("click", () => {
    picked = true;
    $("#font-choice").hidden = b.dataset.preset === "off";
    chrome.storage.sync.set(presetSettings(b.dataset.preset)).then(render);
  });
}
for (const b of $$("[data-font]")) {
  b.addEventListener("click", () => {
    const { font } = b.dataset;
    chrome.storage.sync.set(font === "off" ? { font: false } : { font: true, fontFamily: font });
  });
}
$("#speak").addEventListener("click", () => $("#sample").contentWindow.dyslexaid.readAloud());
$("#open-options").addEventListener("click", () => chrome.runtime.openOptionsPage());

render();
fillShortcuts();
chrome.storage.onChanged.addListener(render);

#!/usr/bin/env node
/* Makes the icons, the README and store images, and the demo clip.
   Everything is a picture of the real extension running in real Chrome.
   Runs on GitHub (see .github/workflows/images.yml) or locally.

   Usage:  node tools/images.mjs <output folder>
   Needs ffmpeg for the clip. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch, sleep } from "./chrome.mjs";

const OUT = path.resolve(process.argv[2] || "out");
fs.mkdirSync(OUT, { recursive: true });
const save = (name, data) => {
  fs.writeFileSync(path.join(OUT, name), data);
  console.log("wrote", name);
};
const FONT = `:root { --ui-font: Inter, system-ui, sans-serif; } body { font-family: var(--ui-font); }`;
const dress = (css) => `(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(css)}; document.head.append(s); })()`;

const c = await launch({ width: 1280, height: 800 });
let frameFolder = null;
try {
  const id = await c.install();
  const canvas = await c.open("about:blank");
  const size = (s, width, height, scale = 1) =>
    c.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false }, s);
  async function draw(html, width, height, { scale = 1, clear = false } = {}) {
    await size(canvas, width, height, scale);
    const { frameTree } = await c.send("Page.getFrameTree", {}, canvas);
    await c.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html }, canvas);
    await c.evaluate(canvas, "Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]).then(() => true)");
    if (clear) await c.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } }, canvas);
    await sleep(150);
    return c.screenshot(canvas);
  }
  const url = (png) => `data:image/png;base64,${png.toString("base64")}`;

  /* ---------- icons ---------- */
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="7" fill="#1b1c1e"/>
    <rect x="6" y="6.5" width="20" height="3" rx="1.5" fill="#fff"/>
    <rect x="3" y="12" width="26" height="8" rx="1.5" fill="#ffd43b"/>
    <rect x="6" y="14.5" width="20" height="3" rx="1.5" fill="#1b1c1e"/>
    <rect x="6" y="22.5" width="13" height="3" rx="1.5" fill="#fff"/></svg>`;
  for (const px of [16, 32, 48, 128]) {
    save(`icon${px}.png`, await draw(`<style>body{margin:0}svg{display:block;width:${px}px;height:${px}px}</style>${icon}`, px, px, { clear: true }));
  }
  await c.send("Emulation.setDefaultBackgroundColorOverride", {}, canvas);

  /* ---------- the extension at work ---------- */
  const store = await c.open(`chrome-extension://${id}/options/options.html`);
  const set = (o) => c.evaluate(store, `chrome.storage.sync.clear().then(() => chrome.storage.sync.set(${JSON.stringify(o)})).then(() => true)`);
  const preset = (name, more = {}) => c.evaluate(store, `({ ...DyslexAid.presetSettings("${name}"), ...${JSON.stringify(more)} })`).then(set);
  const article = await c.open(`${c.base}/article`);
  await c.evaluate(article, dress("article { margin: 0 auto; } ::-webkit-scrollbar { display: none; }"));
  await c.send("Page.bringToFront", {}, article);
  async function shootArticle(width, height, at) {
    await size(article, width, height, 2);
    await sleep(300);
    if (at) await c.mouse(article, ...at);
    await sleep(300);
    return c.screenshot(article);
  }
  await preset("off");
  const plain = await shootArticle(560, 640);
  await preset("dyslexia");
  const easier = await shootArticle(560, 640);
  await preset("dyslexia", { focus: true, ruler: true });
  const focused = await shootArticle(1120, 640, [500, 340]);

  // Mark the page as if it were being read, without a voice in the room.
  await preset("dyslexia");
  await sleep(300);
  const sw = await c.worker(id);
  await c.evaluate(sw, `Object.defineProperty(chrome, "tts", { value: {
    getVoices: async () => [{ voiceName: "Samantha", lang: "en-US", remote: false }],
    stop() {},
    speak: async (text, o) => { if (o.enqueue) return; o.onEvent({ type: "start" }); const w = [...text.matchAll(/\\S+/g)][7]; if (w) o.onEvent({ type: "word", charIndex: w.index, length: w[0].length }); },
  } }); 1`);
  const [tab] = await c.evaluate(store, `chrome.tabs.query({ url: "${c.base}/article" }).then((t) => t.map((x) => x.id))`);
  await c.evaluate(store, `chrome.tabs.sendMessage(${tab}, { type: "speak" }).then(() => true)`);
  await c.waitFor(article, '!!document.querySelector("#dyslexaid-player")');
  const press = (label) => c.evaluate(article, `[...document.querySelector("#dyslexaid-player").shadowRoot.querySelectorAll("button")].find((b) => b.textContent === "${label}").click()`);
  for (let i = 0; i < 4; i++) { await press("Skip"); await sleep(120); }
  await c.evaluate(article, `document.querySelector("#dyslexaid-player").shadowRoot.querySelector(".bar").style.fontFamily = "Inter"; scrollTo(0, 0); 1`);
  const heard = await shootArticle(1120, 640);
  await c.evaluate(article, `document.querySelector("#dyslexaid-player").style.display = "none"; 1`);
  const heardNarrow = await shootArticle(560, 640);
  await press("Stop");

  const popup = await c.open(`chrome-extension://${id}/popup/popup.html?tab=${tab}`);
  await c.evaluate(popup, dress(FONT));
  await size(popup, 624, 600, 2);
  await c.waitFor(popup, 'document.querySelector("#count").textContent === "3 on"');
  await c.evaluate(popup, `document.querySelector("#site-host").textContent = "example.com"; document.querySelector("[data-feature=spacing]").closest("[data-help]").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))`);
  await sleep(200);
  const tall = Math.ceil(await c.evaluate(popup, 'document.querySelector(".layout").getBoundingClientRect().bottom'));
  const popupShot = await c.screenshot(popup, { clip: { x: 0, y: 0, width: 624, height: tall, scale: 1 } });
  save("popup.png", popupShot);

  await c.send("Page.bringToFront", {}, store);
  await c.reload(store);
  await c.evaluate(store, dress(FONT));
  await c.evaluate(store, `document.querySelector("#hear").disabled = false; document.querySelector("#voice").replaceChildren(new Option("Best match for the page")); document.querySelector("#voice-note").textContent = "These are the voices on this computer. Chrome has online voices too, but they send the text to a server, so DyslexAid leaves them out."; 1`);
  await size(store, 1120, 640, 2);
  await sleep(300);
  const settings = await c.screenshot(store);

  /* ---------- store pictures, 1280x800 ---------- */
  const sheet = `body { margin: 0; overflow: hidden; font-family: Inter, sans-serif; color: #1b1c1e; background: #f3f3f1; }
    h1 { margin: 0; font-size: 46px; font-weight: 600; line-height: 1.15; letter-spacing: -0.015em; }
    mark { padding: 0 0.12em; margin: 0 -0.12em; color: inherit; background: #ffd43b; border-radius: 4px; }
    p { margin: 12px 0 0; font-size: 22px; line-height: 1.4; color: #4b4e53; }
    img { display: block; } .shot { border: 1px solid rgba(27,28,30,.18); border-radius: 14px; box-shadow: 0 10px 30px rgba(0,0,0,.10); }`;
  const storeShot = (name, title, line, body) =>
    draw(`<style>${sheet} header { padding: 44px 80px 28px; }</style><header><h1>${title}</h1><p>${line}</p></header>${body}`, 1280, 800).then((png) => save(name, png));
  const wide = (png) => `<img class="shot" style="width:1120px;margin:0 80px" src="${url(png)}">`;
  await storeShot("store-1-read-aloud.png", "<mark>Hear any page</mark>", "Each word lights up as it is read, using a voice on your computer.", wide(heard));
  await storeShot("store-2-before-after.png", "Make it easier to look at", "One click gives you more space, a plain font, and a softer page.",
    `<div style="display:flex;gap:24px;margin:0 80px"><img class="shot" style="width:548px" src="${url(plain)}"><img class="shot" style="width:548px" src="${url(easier)}"></div>`);
  await storeShot("store-3-popup.png", "Everything in one place", "Point at anything and it tells you what it does.",
    `<div style="position:relative">${wide(easier).replace("1120px", "900px")}<img class="shot" style="position:absolute;right:80px;top:32px;width:624px" src="${url(popupShot)}"></div>`);
  await storeShot("store-4-keep-your-place.png", "Keep your place", "A ruler and line focus that follow your mouse, your keyboard, or the voice.", wide(focused));
  await storeShot("store-5-settings.png", "Set it up your way", "Pick the voice, the font, the spacing, and the color.", wide(settings));

  const words = (big, small) => `<h1 style="font-size:${big}px"><mark>Hear any page</mark>, or make it easier to look at</h1><p style="font-size:${small}px">DyslexAid, free for Chrome</p>`;
  save("share.png", await draw(`<style>${sheet}</style><div style="position:absolute;left:64px;top:188px;width:500px">${words(58, 26)}</div><img class="shot" style="position:absolute;left:610px;top:56px;width:660px" src="${url(heardNarrow)}">`, 1200, 630));
  save("store-marquee-1400x560.png", await draw(`<style>${sheet}</style><div style="position:absolute;left:80px;top:136px;width:580px">${words(66, 28)}</div><img class="shot" style="position:absolute;left:740px;top:56px;width:760px" src="${url(heardNarrow)}">`, 1400, 560));
  save("store-tile-440x280.png", await draw(`<style>${sheet}</style><div style="position:absolute;left:32px;top:36px;width:376px"><div style="width:56px;margin-bottom:22px">${icon}</div><h1 style="font-size:32px"><mark>Hear any page</mark>, or make it easier to look at</h1></div>`, 440, 280));
  save("before-after.png", await draw(`<style>${sheet} body { background: #fff; }</style><div style="display:flex;gap:20px;padding:4px"><img class="shot" style="width:560px;box-shadow:none" src="${url(plain)}"><img class="shot" style="width:560px;box-shadow:none" src="${url(easier)}"></div>`, 1152, 652, { scale: 1.5 }));

  /* ---------- the clip ----------
     The website demo, used by a cursor drawn on the page. The voice is a
     silent stand-in that moves at reading speed. */
  await preset("off"); // the demo has its own settings; the extension stays out of it
  const site = await c.open(`${c.base}/docs/index.html?preset=off`);
  await c.send("Page.bringToFront", {}, site);
  await size(site, 1280, 720);
  await c.evaluate(site, dress(FONT + " html { scrollbar-width: none; } .demo { padding-top: 8px; }"));
  await c.evaluate(site, `(() => {
    const w = document.querySelector("#sample").contentWindow;
    w.document.documentElement.style.scrollbarWidth = "none";
    let queue = [], busy = false;
    const next = () => { const u = queue.shift(); if (!u) return void (busy = false); busy = true; u.onstart?.({ charIndex: 0 });
      const words = [...u.text.matchAll(/\\S+/g)];
      words.forEach((m, i) => w.setTimeout(() => u.onboundary?.({ name: "word", charIndex: m.index, charLength: m[0].length }), 270 * i));
      w.setTimeout(() => { u.onend?.({ charIndex: u.text.length }); next(); }, 270 * words.length + 120); };
    Object.defineProperty(w, "speechSynthesis", { value: { getVoices: () => [{ name: "Samantha", lang: "en-US", localService: true }], cancel() { queue = []; }, speak(u) { queue.push(u); if (!busy) next(); }, addEventListener() {} } });
    w.SpeechSynthesisUtterance = function (text) { this.text = text; };
    const arrow = document.createElement("div");
    arrow.id = "arrow";
    arrow.innerHTML = '<svg width="28" height="34" viewBox="0 0 28 34"><path d="M3 2l20 17-9 1 5 10-5 2-5-10-6 6z" fill="#1b1c1e" stroke="#fff" stroke-width="2"/></svg>';
    arrow.style.cssText = "position:fixed;left:0;top:0;z-index:99;pointer-events:none;transform:translate(900px,690px)";
    document.body.append(arrow);
  })()`);
  let at = [900, 690];
  async function glide(x, y, ms) {
    const [x0, y0] = at;
    const start = Date.now();
    for (let t = 0; t < 1; ) {
      t = Math.min(1, (Date.now() - start) / ms);
      const ease = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
      const [px, py] = [x0 + (x - x0) * ease, y0 + (y - y0) * ease];
      await c.evaluate(site, `document.querySelector("#arrow").style.transform = "translate(${px}px,${py}px)"`);
      await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py }, site);
      await sleep(16);
    }
    at = [x, y];
  }
  const middle = (sel) => c.evaluate(site, `(r => [r.left + r.width / 2, r.top + r.height / 2 + 4])(document.querySelector('${sel}').getBoundingClientRect())`);
  async function click(sel, ms = 600) {
    await glide(...(await middle(sel)), ms);
    await sleep(120);
    await c.evaluate(site, `document.querySelector('${sel}').click()`);
  }
  const frames = [];
  c.onEvent("Page.screencastFrame", site, (p) => {
    frames.push({ data: Buffer.from(p.data, "base64"), t: p.metadata.timestamp });
    c.send("Page.screencastFrameAck", { sessionId: p.sessionId }, site);
  });
  await c.send("Page.startScreencast", { format: "jpeg", quality: 90, everyNthFrame: 1 }, site);
  await sleep(700);
  await click('[data-preset="dyslexia"]', 700);
  await sleep(1300);
  await click('[data-preset="focus"]', 350);
  await glide(800, 250, 500);
  await glide(860, 430, 1800);
  await click('[data-preset="vision"]', 600);
  await sleep(1100);
  await click('[data-preset="dyslexia"]', 450);
  await click("#hear", 700);
  await sleep(6500);
  await c.send("Page.stopScreencast", {}, site);
  const dir = (frameFolder = fs.mkdtempSync(path.join(os.tmpdir(), "dyslexaid-frames-")));
  const list = frames.map((f, i) => {
    fs.writeFileSync(path.join(dir, `${i}.jpg`), f.data);
    const lasts = i + 1 < frames.length ? frames[i + 1].t - f.t : 0.8;
    return `file '${i}.jpg'\nduration ${Math.max(0.001, lasts).toFixed(4)}`;
  });
  fs.writeFileSync(path.join(dir, "list.txt"), `${list.join("\n")}\nfile '${frames.length - 1}.jpg'\n`);
  const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(dir, "list.txt"), ...args]);
  ffmpeg("-vf", "scale=1280:720,fps=30,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", path.join(OUT, "demo.mp4"));
  ffmpeg("-vf", "scale=960:540:flags=lanczos,fps=12,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", path.join(OUT, "demo.gif"));
  console.log(`clip: ${frames.length} frames over ${(frames.at(-1).t - frames[0].t).toFixed(1)}s`);
} finally {
  if (frameFolder) fs.rmSync(frameFolder, { recursive: true });
  await c.close();
}

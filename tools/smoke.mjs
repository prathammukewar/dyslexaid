#!/usr/bin/env node
/* Loads the unpacked extension into real Chrome and uses it the way a
   person would. No dependencies. GitHub runs the four parts side by side
   on every push; locally, name one to run just that.

   Usage:  node tools/smoke.mjs [setup|pages|reading|site]
   Env:    SMOKE_SHOTS  folder to save screenshots into (optional)
           see chrome.mjs for CHROME and SMOKE_TMP */
import fs from "node:fs";
import path from "node:path";
import { launch, sleep, ROOT } from "./chrome.mjs";
import { demoFiles } from "./sync-site.mjs";

const results = [];
function check(name, ok, detail = "") {
  results.push(Boolean(ok));
  const extra = ok ? "" : `   got: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra}`);
}
const near = (a, b, by) => Math.abs(a - b) <= by;

const ATTR = (f) => `document.documentElement.getAttribute("data-dyslexaid-${f}")`;
const FONT = (sel) => `getComputedStyle(document.querySelector("${sel}")).fontFamily.split(",")[0].replaceAll('"', "")`;
const BOX = (sel) =>
  `(r => ({ top: r.top, bottom: r.bottom, center: r.top + r.height / 2, height: r.height }))(document.querySelector("${sel}").getBoundingClientRect())`;
const MARKS = '(CSS.highlights.get("dyslexaid-bold")?.size ?? 0)';

async function shot(c, s, name, options) {
  if (!process.env.SMOKE_SHOTS) return;
  fs.mkdirSync(process.env.SMOKE_SHOTS, { recursive: true });
  fs.writeFileSync(path.join(process.env.SMOKE_SHOTS, `${name}.png`), await c.screenshot(s, options));
}
/* A settings page tab doubles as a way to read and write storage. */
async function storage(c, id) {
  let s = await c.open(`chrome-extension://${id}/options/options.html`);
  // Right after an install the extension may not be answering yet.
  while (!(await c.waitFor(s, "!!chrome.storage?.sync", 1500))) s = await c.open(`chrome-extension://${id}/options/options.html`);
  return {
    page: s,
    set: (o) => c.evaluate(s, `chrome.storage.sync.set(${JSON.stringify(o)}).then(() => true)`),
    get: () => c.evaluate(s, "chrome.storage.sync.get(null)"),
    clear: () => c.evaluate(s, "chrome.storage.sync.clear().then(() => true)"),
  };
}

/* ============================================================
   Installing it, and every control it has.
   ============================================================ */
async function setup(c) {
  const before = await c.open(`${c.base}/tools/fixture.html?open-before-install`);
  const id = await c.install();

  let target;
  for (let i = 0; i < 100 && !target; i++) {
    const { targetInfos } = await c.send("Target.getTargets");
    target = targetInfos.find((t) => t.url.includes(`${id}/welcome/welcome.html`));
    await sleep(100);
  }
  check("the welcome page opens on install", target);
  const welcome = await c.attach(target.targetId);
  await c.reload(welcome);
  check("the welcome page has no errors", !c.errors.get(welcome).length, c.errors.get(welcome));
  const refused = await c.refusedShortcuts(welcome);
  check("Chrome accepts every shortcut", !refused.length, refused);
  check("it shows the real shortcut", await c.waitFor(welcome, `/\\+|⇧/.test(document.querySelector("kbd").textContent)`, 4000), await c.evaluate(welcome, 'document.querySelector("kbd").textContent'));
  await c.evaluate(welcome, 'document.querySelector("[data-preset=dyslexia]").click()');
  check("picking a preset lights it up",
    await c.waitFor(welcome, 'document.querySelector("[data-preset=dyslexia]").getAttribute("aria-pressed") === "true"'));
  const inSample = (expr) => `(w => { const document = w.document; return ${expr}; })(document.querySelector("#sample").contentWindow)`;
  check("the sample article changes with it", await c.waitFor(welcome, inSample(`${ATTR("font")} === "plain" && ${ATTR("tint")} === "cream"`)));
  await c.evaluate(welcome, 'document.querySelector("[data-font=opendyslexic]").click()');
  check("so does choosing OpenDyslexic", await c.waitFor(welcome, inSample(`${ATTR("font")} === "opendyslexic"`)));
  await shot(c, welcome, "welcome");

  check("a tab opened before the install changes too", await c.waitFor(before, `${ATTR("font")} === "opendyslexic"`));
  check("OpenDyslexic loads on an ordinary page", await c.evaluate(before,
    `document.fonts.load('40px "OpenDyslexic"').then((f) => f.length > 0 && f.every((x) => x.status === "loaded"), () => false)`));

  /* ---------- popup ---------- */
  const page = await c.open(`${c.base}/tools/fixture.html`);
  const [tab] = await c.evaluate(welcome,
    `chrome.tabs.query({}).then((all) => all.filter((t) => t.url === "${c.base}/tools/fixture.html").map((t) => t.id))`);
  const popup = await c.open(`chrome-extension://${id}/popup/popup.html?tab=${tab}`);
  await c.reload(popup);
  const height = () => c.evaluate(popup, 'document.querySelector(".layout").getBoundingClientRect().bottom');
  check("the popup has no errors", !c.errors.get(popup).length, c.errors.get(popup));
  check("it knows which site it is on", await c.waitFor(popup, 'document.querySelector("#site-host").textContent === "127.0.0.1"'));
  check("it counts what is on", await c.waitFor(popup, 'document.querySelector("#count").textContent === "3 on"'), await c.evaluate(popup, 'document.querySelector("#count").textContent'));
  check("it fits Chrome's 600px limit", (await height()) <= 600, await height());
  const features = await c.evaluate(popup, "DyslexAid.FEATURES");
  await c.evaluate(popup, 'document.querySelector("[data-preset=off]").click()');
  await c.waitFor(popup, 'document.querySelector("#count").textContent === ""');
  const dead = [];
  for (const f of features) {
    await c.evaluate(popup, `document.querySelector("input[data-feature=${f}]").click()`);
    if (!(await c.waitFor(page, `${ATTR(f)} !== null`, 4000))) dead.push(f);
  }
  check("every popup switch changes the page", !dead.length, dead);
  check("with everything on it still fits", (await height()) <= 600, await height());
  await c.evaluate(popup, 'document.querySelector("[data-tint=blue]").click()');
  check("a tint can be picked in the popup", await c.waitFor(page, `${ATTR("tint")} === "blue"`));
  await c.evaluate(popup, 'document.querySelector("#zoom-up").click()');
  check("text size works", await c.waitFor(page, "getComputedStyle(document.body).zoom === '1.1'"), await c.evaluate(page, "getComputedStyle(document.body).zoom"));
  await c.evaluate(popup, 'document.querySelector("[data-help*=clutter], [data-feature=calm]").closest("[data-help]").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))');
  check("pointing at something explains it", (await c.evaluate(popup, 'document.querySelector("#help").textContent')).startsWith("Stops moving"));
  await c.evaluate(popup, 'document.querySelector("[data-preset=dyslexia]").click()');
  await sleep(200);
  const whole = { clip: { x: 0, y: 0, width: 624, height: Math.ceil(await height()), scale: 2 } };
  await shot(c, popup, "popup", whole);
  await c.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, popup);
  check("it goes dark with the system", (await c.evaluate(popup, "getComputedStyle(document.body).backgroundColor")) === "rgb(27, 28, 30)");
  await sleep(300); // let the colors finish changing
  const dim = await c.evaluate(popup, `(() => {
    const lum = (rgb) => rgb.match(/[\\d.]+/g).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    return [...document.querySelectorAll(".choice, .button")].filter((b) => { const s = getComputedStyle(b); const [a, z] = [lum(s.color), lum(s.backgroundColor)]; return (Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05) < 4.5; }).map((b) => b.textContent);
  })()`);
  check("every button is readable in the dark", !dim.length, dim);
  await shot(c, popup, "popup-dark", whole);
  await c.evaluate(popup, 'document.querySelector("#site-toggle").click()');
  check("turning it off for one site works", await c.waitFor(page, `${ATTR("font")} === null && ${ATTR("tint")} === null`));

  const blocked = await c.open(`chrome-extension://${id}/popup/popup.html`);
  check("on a page Chrome protects, the popup says so",
    await c.waitFor(blocked, 'document.body.classList.contains("blocked") && /can\'t work on this page/.test(document.querySelector("#help").textContent)'));
  await shot(c, blocked, "popup-blocked", { clip: { x: 0, y: 0, width: 624, height: 560, scale: 1 } });

  /* ---------- settings ---------- */
  const store = await storage(c, id);
  const options = store.page;
  await store.clear();
  await c.reload(options);
  check("the settings page has no errors", !c.errors.get(options).length, c.errors.get(options));
  const pressed = [];
  for (const [selector, key, value] of [
    ["[data-value=opendyslexic]", "fontFamily", "opendyslexic"], ["[data-value='0.55']", "bionicStrength", 0.55],
    ["[data-key=rulerLines][data-value='2']", "rulerLines", 2], ["[data-key=focusLines][data-value='5']", "focusLines", 5],
    ["[data-tint=peach]", "tintColor", "peach"],
  ]) {
    await c.evaluate(options, `document.querySelector("${selector}").click()`);
    await sleep(150);
    if ((await store.get())[key] !== value) pressed.push(key);
  }
  for (const [selector, key, value] of [["#letters", "letterSpacing", 0.2], ["#rate", "ttsRate", 1.5]]) {
    await c.evaluate(options, `(el => { el.value = ${value}; el.dispatchEvent(new Event("change")); })(document.querySelector("${selector}"))`);
    await sleep(150);
    if ((await store.get())[key] !== value) pressed.push(key);
  }
  check("every setting saves", !pressed.length, pressed);
  check("picking a detail turns its feature on", (await store.get()).ruler === true && (await store.get()).tint === true);
  await store.set({ pausedSites: ["127.0.0.1"] });
  await c.waitFor(options, 'document.querySelector("#paused-list button")');
  await c.evaluate(options, 'document.querySelector("#paused-list button").click()');
  check("a website can be turned back on", await c.waitFor(page, `${ATTR("tint")} === "peach"`));
  await shot(c, options, "settings");
  await c.evaluate(options, 'document.querySelector("#reset").click()');
  check("one click does not reset", Object.keys(await store.get()).length > 0);
  await c.evaluate(options, 'document.querySelector("#reset").click()');
  await sleep(200);
  check("a second click does", Object.keys(await store.get()).length === 0, await store.get());

  /* ---------- an update while tabs are open ---------- */
  await c.install();
  await sleep(1200);
  const after = await storage(c, id);
  await after.set({ spacing: true, ruler: true });
  check("open tabs keep working after an update", await c.waitFor(page, `${ATTR("spacing")} === "on"`));
  check("and end up with one ruler", (await c.evaluate(page, 'document.querySelectorAll("#dyslexaid-ruler").length')) === 1);
}

/* ============================================================
   What it does to real-world pages. See fixture.html.
   ============================================================ */
async function pages(c) {
  const id = await c.install();
  const store = await storage(c, id);
  const fresh = async (settings) => {
    await store.clear();
    await store.set(settings);
    const s = await c.open(`${c.base}/tools/fixture.html`);
    await c.send("Page.bringToFront", {}, s);
    await sleep(500);
    return s;
  };
  const ink = async (s, sel) => {
    const clip = await c.evaluate(s, `(r => ({ x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height, scale: 2 }))(document.querySelector("${sel}").getBoundingClientRect())`);
    const png = (await c.screenshot(s, { clip, captureBeyondViewport: false })).toString("base64");
    return c.evaluate(store.page, `(async () => { const i = new Image(); i.src = "data:image/png;base64,${png}"; await i.decode(); const k = new OffscreenCanvas(i.width, i.height).getContext("2d"); k.drawImage(i, 0, 0); const d = k.getImageData(0, 0, i.width, i.height).data; let sum = 0; for (let n = 0; n < d.length; n += 4) sum += 255 - d[n]; return Math.round(sum / 1000); })()`);
  };

  /* ---------- bold word starts ---------- */
  let page = await fresh({});
  const html = await c.evaluate(page, 'document.querySelector("main").innerHTML');
  const plainInk = await ink(page, "#first");
  await c.evaluate(page, 'window.held = document.querySelector("#live").firstChild; 1');
  await store.set({ bionic: true });
  check("bold word starts marks the text", await c.waitFor(page, `${MARKS} > 20`));
  await sleep(300);
  const boldInk = await ink(page, "#first");
  check("and it is visibly heavier", boldInk > plainInk * 1.05, [plainInk, boldInk]);
  check("the page's own HTML is untouched", (await c.evaluate(page, 'document.querySelector("main").innerHTML')) === html);
  const marks = await c.evaluate(page, MARKS);
  for (const links of [true, false, true]) { await store.set({ links }); await sleep(150); }
  check("other switches do not add more bold", (await c.evaluate(page, MARKS)) === marks, [marks, await c.evaluate(page, MARKS)]);
  const marked = (sel) => c.evaluate(page, `[...CSS.highlights.get("dyslexaid-bold")].filter((r) => document.querySelector("${sel}").contains(r.startContainer)).map((r) => r.startContainer.data.slice(r.startOffset, r.endOffset))`);
  check("it starts at letters, not quotes or brackets", (await marked("#quoted")).slice(0, 4).join() === "Quo,wo,brac,wo", await marked("#quoted"));
  check("Chinese is left alone", (await marked("#chinese")).length === 0, await marked("#chinese"));
  check("code is left alone", (await marked("#pre")).length === 0);
  check("a site can still remove its own text", await c.evaluate(page, 'document.querySelector("#live").removeChild(window.held) === window.held'));
  await c.evaluate(page, 'document.querySelector("#live").textContent = "Fresh words arrived"; 1');
  await sleep(500);
  check("text that arrives later is marked", (await marked("#live")).join() === "Fr,wo,arr", await marked("#live"));

  /* ---------- the page is swapped out, as GitHub and others do ---------- */
  await store.set({ ruler: true, textZoom: 120 });
  await c.evaluate(page, `(() => { const b = document.createElement("body"); b.innerHTML = "<p id=n>Fresh content after a page swap.</p>"; document.documentElement.replaceChild(b, document.body); })()`);
  await sleep(600);
  check("everything survives a page swap", await c.evaluate(page, `${MARKS} === 5 && !!document.querySelector("#dyslexaid-ruler") && getComputedStyle(document.body).zoom === "1.2"`),
    await c.evaluate(page, `[${MARKS}, !!document.querySelector("#dyslexaid-ruler"), getComputedStyle(document.body).zoom]`));

  /* ---------- ruler, tint, text size ---------- */
  page = await fresh({ ruler: true, tint: true, spacing: true });
  const first = await c.evaluate(page, BOX("#first"));
  await c.mouse(page, 500, first.top + 12);
  let ruler = await c.evaluate(page, BOX("#dyslexaid-ruler"));
  check("the ruler sits on one line of text", ruler.height < 40 && near(ruler.top, first.top, 4), { ruler, first });
  await c.key(page, "ArrowDown", { modifiers: 1, keyCode: 40 });
  await sleep(150);
  const lower = await c.evaluate(page, BOX("#dyslexaid-ruler"));
  check("Alt+Down moves it one line", near(lower.top - ruler.top, ruler.height, 3), [ruler, lower]);
  await shot(c, page, "page-tint-ruler");
  check("a tint leaves menus solid", (await c.evaluate(page, 'getComputedStyle(document.querySelector("#menu")).backgroundColor')) === "rgb(255, 255, 255)");
  await c.evaluate(page, "scrollTo(0, 1000)");
  await sleep(150);
  await c.mouse(page, 500, 400);
  await sleep(150);
  ruler = await c.evaluate(page, BOX("#dyslexaid-ruler"));
  check("the ruler stays with the mouse after scrolling", near(ruler.center, 400, 30), ruler);
  check("the site's own fixed header stays put", (await c.evaluate(page, BOX("#topbar"))).top === 0);
  for (let i = 0; i < 40; i++) await c.key(page, "ArrowDown", { modifiers: 1, keyCode: 40 });
  await sleep(200);
  ruler = await c.evaluate(page, BOX("#dyslexaid-ruler"));
  check("the keyboard can walk it down a long page", ruler.top >= 0 && ruler.bottom <= 900 && (await c.evaluate(page, "scrollY")) > 1200, [ruler, await c.evaluate(page, "scrollY")]);

  page = await fresh({ spacing: true, ruler: true, links: true, textZoom: 130 });
  const big = await c.evaluate(page, BOX("#first"));
  await c.mouse(page, 600, big.top + 20);
  await sleep(150);
  ruler = await c.evaluate(page, BOX("#dyslexaid-ruler"));
  check("in Low vision the ruler is under the mouse", ruler.top <= big.top + 20 && ruler.bottom >= big.top + 20, { ruler, mouse: big.top + 20 });

  /* ---------- fonts, spacing, images, calm ---------- */
  page = await fresh({ font: true, spacing: true, images: true, calm: true });
  check("text changes font, italics included", (await c.evaluate(page, FONT("#first"))) === "Verdana" && (await c.evaluate(page, FONT("#italic i"))) === "Verdana");
  const kept = {};
  for (const [name, sel, font] of [["code", "#token", "monospace"], ["maths", "#math", "KaTeX_Main"], ["icons", "#symbol", "Material Symbols Outlined"]]) {
    const got = await c.evaluate(page, FONT(sel));
    if (got !== font) kept[name] = got;
  }
  check("code, maths, and icons keep theirs", !Object.keys(kept).length, kept);
  check("letters get more room", parseFloat(await c.evaluate(page, 'getComputedStyle(document.querySelector("#first")).letterSpacing')) > 1.5);
  check("Arabic keeps its side and its joined letters", (await c.evaluate(page, '(s => [s.textAlign, s.letterSpacing].join())(getComputedStyle(document.querySelector("#arabic")))')) === "start,normal",
    await c.evaluate(page, '(s => [s.textAlign, s.letterSpacing].join())(getComputedStyle(document.querySelector("#arabic")))'));
  check("pictures fade, captions and formulas stay", (await c.evaluate(page, '["#photo", "#caption", "#figure", "#formula"].map((s) => getComputedStyle(document.querySelector(s)).opacity).join()')) === "0.1,1,1,1",
    await c.evaluate(page, '["#photo", "#caption", "#figure", "#formula"].map((s) => getComputedStyle(document.querySelector(s)).opacity).join()'));
  check("calm mode shows text that was going to fade in", (await c.evaluate(page, 'getComputedStyle(document.querySelector("#fade")).opacity')) === "1");
  await shot(c, page, "page-everything");

  const { targetId } = await c.send("Target.createTarget", { url: `${c.base}/slow.html` });
  const slow = await c.attach(targetId);
  const finished = Promise.race([c.waitFor(slow, 'document.readyState === "complete"'), sleep(8000).then(() => false)]);
  check("a page that changes <html> right away does not freeze", await finished);
  check("pages change while they load, not after", (await Promise.race([c.evaluate(slow, "window.early"), sleep(2000)])) === true);
}

/* ============================================================
   Reading aloud, with a stand-in voice. Test machines have no voices of
   their own, and nobody wants a test suite that talks.
   ============================================================ */
const FAKE_VOICE = `(() => {
  globalThis.spoken = [];
  globalThis.stops = 0;
  let queue = [], current = null, timers = [];
  const voices = [
    { voiceName: "Google US English", lang: "en-US", remote: true },
    { voiceName: "Albert", lang: "en-US", remote: false },
    { voiceName: "Samantha", lang: "en-US", remote: false },
    { voiceName: "Thomas", lang: "fr-FR", remote: false },
  ];
  globalThis.available = voices;
  const next = () => {
    current = queue.shift();
    if (!current) return;
    const { text, onEvent, pace } = current;
    onEvent({ type: "start", charIndex: 0 });
    const words = [...text.matchAll(/\\S+/g)];
    words.forEach((w, i) => timers.push(setTimeout(() => onEvent({ type: "word", charIndex: w.index, length: w[0].length }), pace * i)));
    timers.push(setTimeout(() => { onEvent({ type: "end", charIndex: text.length }); next(); }, pace * words.length));
  };
  const halt = () => { timers.forEach(clearTimeout); timers = []; queue = []; const was = current; current = null; was?.onEvent({ type: "interrupted" }); };
  const fake = {
    getVoices: async () => globalThis.available,
    speak: async (text, o) => {
      spoken.push({ text, voice: o.voiceName, rate: o.rate });
      if (!o.enqueue) halt();
      queue.push({ text, onEvent: o.onEvent, pace: 150 / o.rate });
      if (!current) next();
    },
    stop: () => { stops++; halt(); },
  };
  Object.defineProperty(chrome, "tts", { value: fake, configurable: true });
  return chrome.tts === fake;
})()`;

async function reading(c) {
  const id = await c.install();
  const store = await storage(c, id);
  const sw = await c.worker(id);
  check("the stand-in voice is in place", await c.evaluate(sw, FAKE_VOICE));
  const spoken = () => c.evaluate(sw, "spoken");
  const forget = () => c.evaluate(sw, "spoken.length = 0; stops = 0; 1");

  const page = await c.open(`${c.base}/tools/fixture.html`);
  await c.send("Page.bringToFront", {}, page);
  const tabs = await c.evaluate(store.page, `chrome.tabs.query({ url: "${c.base}/*" }).then((all) => all.map((t) => t.id))`);
  const speak = (from) => c.evaluate(store.page, `chrome.tabs.sendMessage(${tabs[0]}, { type: "speak", from: ${JSON.stringify(from ?? null)} }).then(() => true)`);
  const press = (label) => c.evaluate(page, `[...document.querySelector("#dyslexaid-player").shadowRoot.querySelectorAll("button")].find((b) => b.textContent === "${label}").click()`);
  const lit = (name) => c.evaluate(page, `[...(CSS.highlights.get("dyslexaid-${name}") ?? [])].map((r) => r.toString()).join("|")`);

  await speak();
  check("it starts without the page being clicked first", await c.waitFor(page, '!!document.querySelector("#dyslexaid-player")'));
  await sleep(400);
  let said = await spoken();
  check("it uses a voice on this computer, and a normal one", said.every((s) => s.voice === "Samantha"), said.map((s) => s.voice));
  check("it starts at the top of the article", said[0]?.text === "A page full of ordinary things", said[0]);
  check("the next sentence is already waiting", said[1]?.text === "Reading comfortably depends on small details.", said[1]);
  await c.waitFor(page, '[...(CSS.highlights.get("dyslexaid-sentence") ?? [])].join("").startsWith("Reading comfortably")');
  await sleep(200);
  check("the sentence lights up", (await lit("sentence")) === "Reading comfortably depends on small details.", await lit("sentence"));
  check("and the word in it", "Reading comfortably depends on small details.".split(" ").includes(await lit("word")), await lit("word"));
  await shot(c, page, "reading");
  await c.send("Emulation.setDeviceMetricsOverride", { width: 560, height: 700, deviceScaleFactor: 1, mobile: false }, page);
  await sleep(150);
  const bar = await c.evaluate(page, 'document.querySelector("#dyslexaid-player").shadowRoot.querySelector(".bar").getBoundingClientRect().height');
  check("the controls stay on one line in a narrow window", bar < 64, bar);
  await c.send("Emulation.clearDeviceMetricsOverride", {}, page);

  await store.set({ ruler: true });
  await sleep(700);
  const [strip, spokenWord] = await c.evaluate(page, `[document.querySelector("#dyslexaid-ruler").getBoundingClientRect(), [...CSS.highlights.get("dyslexaid-word")][0].getBoundingClientRect()].map((r) => ({ top: r.top, bottom: r.bottom }))`);
  check("the ruler follows the voice", strip.top <= spokenWord.top + 2 && strip.bottom >= spokenWord.bottom - 2, [strip, spokenWord]);
  await store.set({ ruler: false });
  await press("Pause");
  await sleep(100);
  const word = await lit("word");
  await forget();
  await press("Play");
  await sleep(200);
  said = await spoken();
  check("pause carries on from the same word", said[0]?.text.startsWith(word) && said[0].text.length < 45, [word, said[0]]);
  const inOrder = ["Reading comfortably depends on small details.", "This paragraph has several sentences in it.",
    "Every one of them should be read in order.", "Some words are set in plain italics and others are not."];
  await forget();
  const reads = await lit("sentence");
  await press("Skip");
  await sleep(150);
  const skippedTo = (await spoken()).at(0)?.text;
  check("skip goes to the next sentence", skippedTo && skippedTo === inOrder[inOrder.indexOf(reads) + 1], [reads, skippedTo]);
  await forget();
  await press("Faster");
  await sleep(200);
  check("faster takes effect right away and is remembered", (await spoken())[0]?.rate === 1.1 && (await store.get()).ttsRate === 1.1, [(await spoken())[0], await store.get()]);
  await press("Stop");
  await sleep(150);
  check("stop clears the page", (await c.evaluate(page, '!document.querySelector("#dyslexaid-player") && !CSS.highlights.has("dyslexaid-sentence") && !CSS.highlights.has("dyslexaid-word")')) && (await c.evaluate(sw, "stops")) > 0);

  await forget();
  await store.set({ ttsRate: 3 });
  await speak();
  await c.waitFor(page, '!document.querySelector("#dyslexaid-player")', 30000);
  const everything = (await spoken()).map((s) => s.text).join(" ");
  check("it reads to the end by itself", everything.includes("far below the first screen"), everything.slice(-120));
  check("it skips menus, footers, code, and footnote numbers", !/Menu item|Footer links|const answer|\d\d|Site header/.test(everything.replace("= 42", "")) && /this one +should not be spoken/.test(everything), everything);
  check("captions are read", everything.includes("Captions are text"));

  await forget();
  await c.evaluate(page, 'getSelection().selectAllChildren(document.querySelector("#quoted")); scrollTo(0, 0); 1');
  await speak();
  await sleep(300);
  said = await spoken();
  check("a selection is read on its own", said.length === 1 && said[0].text.startsWith('"Quoted words,"'), said);
  await press("Stop");
  await c.evaluate(page, "getSelection().removeAllRanges(); 1");

  await forget();
  const at = await c.evaluate(page, `(r => ({ x: r.left + 30, y: r.top + 8 }))(document.querySelector("#fade").getBoundingClientRect())`);
  await c.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "right", clickCount: 1, ...at }, page);
  await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "right", clickCount: 1, ...at }, page);
  await c.evaluate(page, "getSelection().removeAllRanges(); 1");
  await speak("pointer");
  await sleep(300);
  check("it can start from where you right-clicked", (await spoken())[0]?.text === "This paragraph fades in when the page loads.", (await spoken())[0]);

  await forget();
  await c.evaluate(page, 'location.href = "/article"; 1');
  await sleep(700);
  check("leaving the page stops the voice", (await c.evaluate(sw, "stops")) > 0);

  await c.evaluate(sw, "available.splice(0, available.length, { voiceName: 'Google US English', lang: 'en-US', remote: true }); 1");
  await forget();
  await speak();
  check("with only online voices it says so and stays silent",
    (await c.waitFor(page, 'document.querySelector("#dyslexaid-player")?.shadowRoot.textContent.includes("no English voice")')) && !(await spoken()).length, await spoken());
  await shot(c, page, "reading-no-voice");
}

/* ============================================================
   The website.
   ============================================================ */
async function site(c) {
  const stale = Object.entries(demoFiles()).filter(([name, text]) => fs.readFileSync(path.join(ROOT, "docs/try", name), "utf8") !== text);
  check("the demo matches the extension (else run tools/sync-site.mjs)", !stale.length, stale.map(([n]) => n));

  const s = await c.open(`${c.base}/docs/index.html`);
  await c.reload(s);
  check("the website has no errors", !c.errors.get(s).length, c.errors.get(s));
  const inside = (expr) => `(w => { const { document, CSS } = w; return ${expr}; })(document.querySelector("#sample").contentWindow)`;
  check("the article starts with something switched on", await c.waitFor(s, inside(`${ATTR("spacing")} === "on" && !!document.querySelector("#dyslexaid-ruler")`)));
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false }, s);
  await sleep(300);
  await shot(c, s, "site-top");
  await c.evaluate(s, 'document.querySelector("[data-preset=off]").click()');
  check("Original shows the page as it was", await c.waitFor(s, inside(`${ATTR("spacing")} === null && ${ATTR("tint")} === null`)));
  const dead = [];
  for (const f of ["spacing", "ruler", "focus", "tint", "calm", "images", "bionic", "links"]) {
    await c.evaluate(s, `document.querySelector("[data-feature=${f}]").click()`);
    if (!(await c.waitFor(s, inside(`${ATTR(f)} !== null`), 3000))) dead.push(f);
  }
  await c.evaluate(s, 'document.querySelector("[data-font=opendyslexic]").click()');
  if (!(await c.waitFor(s, inside(`${ATTR("font")} === "opendyslexic"`), 3000))) dead.push("font");
  check("every switch changes the article", !dead.length, dead);
  check("OpenDyslexic loads in the demo", await c.evaluate(s, inside(`document.fonts.load('40px "OpenDyslexic"').then((f) => f.length > 0 && f.every((x) => x.status === "loaded"), () => false)`)));
  check("bold word starts shows in the demo", await c.waitFor(s, inside(`(${MARKS}) > 20`)), await c.evaluate(s, inside(MARKS)));

  const linked = await c.open(`${c.base}/docs/index.html?preset=focus`);
  check("?preset= opens with that one on", await c.waitFor(linked, inside(`${ATTR("calm")} === "on" && ${ATTR("tint")} === null`)));
  for (const [name, width, height] of [["site-phone", 375, 1700], ["site-full", 1280, 3400]]) {
    await c.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 }, linked);
    await sleep(400);
    const over = await c.evaluate(linked, "document.documentElement.scrollWidth - innerWidth");
    check(`nothing sticks out sideways at ${width}px`, over <= 0, over);
    await shot(c, linked, name);
  }
}

/* ---------- run ---------- */
const suites = { setup, pages, reading, site };
const wanted = process.argv[2] ? [process.argv[2]] : Object.keys(suites);
for (const name of wanted) {
  console.log(`\n${name}`);
  const c = await launch();
  try {
    // A frozen page answers nothing at all, so waiting has to end somewhere.
    const stuck = new Promise((_, reject) => setTimeout(() => reject(new Error("stuck: a page stopped answering")), 150000).unref());
    await Promise.race([suites[name](c), stuck]);
  } catch (err) {
    check(`${name} ran to the end`, false, err.message);
  } finally {
    await c.close();
  }
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} of ${results.length} passed`);
process.exit(failed ? 1 : 0);

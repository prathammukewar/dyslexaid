#!/usr/bin/env node
/* Reads the sample article with the voices this computer really has, at
   volume zero, and checks that the right one is picked and that words
   light up in step. GitHub runs it on a Mac and on Windows.

   Usage:  node tools/voices.mjs */
import { launch, sleep } from "./chrome.mjs";

const c = await launch();
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `   got: ${JSON.stringify(detail)}`}`);
};
try {
  const id = await c.install();
  const sw = await c.worker(id);
  const muted = await c.evaluate(sw, `(() => {
    const real = chrome.tts;
    globalThis.log = [];
    const quiet = {
      getVoices: () => real.getVoices(),
      stop: () => real.stop(),
      speak: (text, o) => {
        log.push({ type: "speak", voice: o.voiceName });
        return real.speak(text, { ...o, volume: 0, onEvent: (e) => { log.push({ type: e.type }); o.onEvent(e); } });
      },
    };
    Object.defineProperty(chrome, "tts", { value: quiet, configurable: true });
    return chrome.tts === quiet;
  })()`);
  if (!muted) throw new Error("could not turn the volume down, so not speaking");

  const voices = await c.evaluate(sw, "chrome.tts.getVoices()");
  const online = voices.filter((v) => v.remote).map((v) => v.voiceName);
  console.log(`${voices.length} voices, ${online.length} of them online`);
  const page = await c.open(`${c.base}/article`);
  await c.send("Page.bringToFront", {}, page);
  const options = await c.open(`chrome-extension://${id}/options/options.html`);
  const refused = await c.refusedShortcuts(options);
  check("Chrome accepts every shortcut on this system", !refused.length, refused);
  const [tab] = await c.evaluate(options, `chrome.tabs.query({ url: "${c.base}/article" }).then((t) => t.map((x) => x.id))`);
  await c.evaluate(options, `chrome.tabs.sendMessage(${tab}, { type: "speak" }).then(() => true)`);
  const seen = [];
  for (let i = 0; i < 100; i++) {
    const word = await c.evaluate(page, `[...(CSS.highlights.get("dyslexaid-word") ?? [])].map(String).join("")`);
    if (word && word !== seen.at(-1)) seen.push(word);
    await sleep(120);
  }
  const log = await c.evaluate(sw, "log");
  const used = [...new Set(log.filter((l) => l.type === "speak").map((l) => l.voice))];
  const count = (type) => log.filter((l) => l.type === type).length;
  console.log(`voice: ${used.join(", ")} | starts ${count("start")}, words ${count("word")}, ends ${count("end")}`);
  console.log(`lit up: ${seen.slice(0, 16).join(" ")}`);
  check("it finds a voice on this computer, not an online one", used.length === 1 && !online.includes(used[0]), used);
  if (process.env.CI && process.platform === "win32" && !count("start")) {
    console.log("SKIP  the rest: GitHub's Windows machines have no sound card, so Windows voices refuse to start there");
  } else {
    check("it speaks without the page being clicked", count("start") > 0, log.slice(0, 5));
    check("it moves on to the next sentence by itself", count("end") >= 2, log.length);
    // Quick words can fall between two looks at the page, so gaps are fine
    // and going backwards is not.
    const words = await c.evaluate(page, `document.querySelector("article").innerText.split(/\\s+/)`);
    let place = -1;
    const inOrder = seen.every((word) => (place = words.indexOf(word, place + 1)) >= 0);
    check("words light up in order", seen.length >= 12 && inOrder, seen);
  }
} catch (err) {
  check("it ran to the end", false, err.message);
} finally {
  await c.close();
}
process.exit(failed ? 1 : 0);

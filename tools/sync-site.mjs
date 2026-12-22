#!/usr/bin/env node
/* Builds docs/try, the live demo on the website, out of the extension's
   own files, so the demo is the real thing. Run it after changing
   anything in content/ or lib/. The smoke test fails if you forget.

   Usage:  node tools/sync-site.mjs */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

export const demoFiles = () => ({
  "content.js": read("content/content.js"),
  "settings.js": read("lib/settings.js"),
  "shim.js": read("tools/demo-shim.js"),
  "content.css": read("content/content.css").replaceAll("chrome-extension://__MSG_@@extension_id__/fonts/", "fonts/"),
  "ui.css": read("lib/ui.css").replaceAll("../fonts/", "fonts/"),
  "frame.html": read("lib/sample.html")
    .replace("../content/content.css", "content.css")
    .replace('<script src="settings.js">', '<script src="shim.js"></script>\n  <script src="settings.js">')
    .replace("../content/content.js", "content.js"),
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.join(ROOT, "docs/try");
  fs.mkdirSync(path.join(out, "fonts"), { recursive: true });
  for (const [name, text] of Object.entries(demoFiles())) fs.writeFileSync(path.join(out, name), text);
  for (const file of fs.readdirSync(path.join(ROOT, "fonts"))) {
    fs.copyFileSync(path.join(ROOT, "fonts", file), path.join(out, "fonts", file));
  }
  console.log("docs/try matches the extension");
}

/* Drives real Chrome over the DevTools protocol. No dependencies.
   Shared by smoke.mjs and gen-images.mjs.

   Env:  CHROME      path to a Chrome or Chromium binary
         SMOKE_TMP   where to put the throwaway profile */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHROME =
  process.env.CHROME ||
  {
    darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    win32: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  }[process.platform] ||
  "google-chrome";

const MIME = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2",
};

/* A page that takes its time, to see what a reader sees while it loads. */
async function slowPage(res) {
  res.writeHead(200, { "content-type": "text/html" });
  // Wikipedia and others touch <html> in their very first script.
  res.write(`<!DOCTYPE html><html><script>document.documentElement.className = "js";</script><title>Slow page</title><body><p>First paragraph. ${"&nbsp;".repeat(2000)}</p>`);
  await sleep(900);
  res.end("<script>window.early = document.documentElement.hasAttribute('data-dyslexaid-spacing')</script><p>The rest.</p>");
}

/* A static server for the fixture, the sample article, and the website. */
async function serve() {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/slow")) return slowPage(res);
    if (req.url.startsWith("/article")) {
      // The sample article as an ordinary page, with none of our files in it.
      const page = fs.readFileSync(path.join(ROOT, "lib/sample.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html" });
      res.end(page.replace(/\s*<(script src|link)[^>]*>(<\/script>)?/g, ""));
      return;
    }
    let file = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

export async function launch({ width = 1280, height = 900 } = {}) {
  const { server, base } = await serve();
  const profile = fs.mkdtempSync(
    path.join(process.env.SMOKE_TMP || os.tmpdir(), "dyslexaid-chrome-")
  );
  const chrome = spawn(
    CHROME,
    [
      "--headless=new", "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging", `--user-data-dir=${profile}`,
      "--no-first-run", "--no-default-browser-check", "--mute-audio",
      "--disable-background-networking", "--disable-component-update",
      "--disable-sync", "--disk-cache-size=1", `--window-size=${width},${height}`,
      ...(process.env.CI ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
  );
  const [toChrome, fromChrome] = [chrome.stdio[3], chrome.stdio[4]];
  fromChrome.setEncoding("utf8");

  let nextId = 1;
  let buffer = "";
  const pending = new Map();
  const errors = new Map(); // sessionId -> messages
  const worlds = new Map(); // sessionId -> execution contexts
  const listeners = new Map();

  fromChrome.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const msg = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (msg.id) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
        continue;
      }
      const { method, params, sessionId } = msg;
      if (method === "Runtime.exceptionThrown") {
        const d = params.exceptionDetails;
        errors.get(sessionId)?.push(d.exception?.description || d.text);
      } else if (method === "Log.entryAdded" && params.entry.level === "error") {
        errors.get(sessionId)?.push(`${params.entry.text} ${params.entry.url || ""}`);
      } else if (method === "Runtime.executionContextCreated") {
        worlds.get(sessionId)?.push(params.context);
      } else if (method === "Runtime.executionContextDestroyed") {
        const list = worlds.get(sessionId) || [];
        worlds.set(sessionId, list.filter((c) => c.id !== params.executionContextId));
      } else if (method === "Runtime.executionContextsCleared") {
        worlds.set(sessionId, []);
      }
      listeners.get(`${method} ${sessionId}`)?.(params);
    }
  });

  function send(method, params = {}, sessionId) {
    const id = nextId++;
    toChrome.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
  }

  const onEvent = (method, sessionId, fn) => listeners.set(`${method} ${sessionId}`, fn);

  async function attach(targetId) {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    errors.set(sessionId, []);
    worlds.set(sessionId, []);
    await send("Runtime.enable", {}, sessionId);
    await send("Log.enable", {}, sessionId);
    await send("Page.enable", {}, sessionId);
    return sessionId;
  }

  /* Runs in the page, or in the extension's own world with {world: true}. */
  async function evaluate(s, expression, { world = false } = {}) {
    const extra = {};
    if (world) {
      const list = (worlds.get(s) || []).filter((c) => c.auxData?.type === "isolated" && c.name.startsWith("DyslexAid"));
      if (!list.length) throw new Error("the content script is not running in this page");
      extra.contextId = list.at(-1).id;
    }
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true, ...extra }, s);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  async function waitFor(s, expression, ms = 12000, options) {
    const deadline = Date.now() + ms;
    let value;
    do {
      try { value = await evaluate(s, expression, options); } catch { value = undefined; }
      if (value) return value;
      await sleep(100);
    } while (Date.now() < deadline);
    return value;
  }

  const loaded = (s) => waitFor(s, 'document.readyState === "complete"');

  async function open(url) {
    const { targetId } = await send("Target.createTarget", { url });
    const s = await attach(targetId);
    await loaded(s);
    return s;
  }

  /* Reload after attaching, so errors thrown while the page loads are seen. */
  async function reload(s) {
    errors.set(s, []);
    await send("Page.reload", {}, s);
    await sleep(300);
    await loaded(s);
    await sleep(400);
  }

  async function screenshot(s, options = {}) {
    const { data } = await send("Page.captureScreenshot", { format: "png", ...options }, s);
    return Buffer.from(data, "base64");
  }

  async function mouse(s, x, y) {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, s);
    await sleep(80);
  }

  async function key(s, key, { modifiers = 0, code = key, keyCode = 0 } = {}) {
    const base = { key, code, windowsVirtualKeyCode: keyCode, modifiers };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...base }, s);
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, s);
    await sleep(80);
  }

  /* The extension's service worker, started if it was asleep. */
  async function worker(id) {
    for (let i = 0; i < 50; i++) {
      const { targetInfos } = await send("Target.getTargets");
      const found = targetInfos.find((t) => t.type === "service_worker" && t.url.includes(id));
      if (found) {
        const { sessionId } = await send("Target.attachToTarget", { targetId: found.targetId, flatten: true });
        errors.set(sessionId, []);
        await send("Runtime.enable", {}, sessionId);
        // On a slow machine the worker exists a moment before chrome.* does.
        if (await waitFor(sessionId, "typeof chrome === 'object' && !!chrome.tts", 8000)) return sessionId;
        throw new Error("the service worker never got ready");
      }
      await sleep(100);
    }
    throw new Error("the service worker is not running");
  }

  /* Shortcuts Chrome refused. It keeps some keys for itself, a different
     set on each system, and says nothing when an extension asks for one. */
  const refusedShortcuts = (s) =>
    evaluate(s, `chrome.commands.getAll().then((all) => all.filter((x) => !x.name.startsWith("_") && !x.shortcut).map((x) => x.name))`);

  async function install() {
    const { id } = await send("Extensions.loadUnpacked", { path: ROOT });
    return id;
  }

  async function close() {
    chrome.kill();
    server.close();
    await sleep(300);
    fs.rmSync(profile, { recursive: true, force: true });
  }

  return { base, send, attach, open, reload, evaluate, waitFor, screenshot, mouse, key, install, worker, refusedShortcuts, onEvent, errors, close };
}

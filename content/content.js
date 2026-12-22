/* ============================================================
   DyslexAid content script. Runs inside every page.

   Settings live in chrome.storage.sync. The popup, the settings
   page, and the shortcuts only write to it; this file listens and
   applies, so every open tab stays in step. Reading aloud happens
   once and is over, so it arrives as a message instead.

   Two rules keep pages working. The page's own elements are never
   changed, because sites built with React and friends crash when
   something else edits their text. And anything DyslexAid draws hangs
   off <html>, outside <body>, so the page's own layout cannot move it.
   ============================================================ */

(() => {
/* One copy per page. The service worker also injects this file into
   tabs that were open before the extension was installed. */
if (globalThis.dyslexaidLoaded) return;
globalThis.dyslexaidLoaded = true;

const { FEATURES, withDefaults, pickVoice } = DyslexAid;
const root = document.documentElement;

let settings = withDefaults({});
const active = {}; // feature -> is it on for this page right now?

/* After an update Chrome leaves the old copy of this script running but
   cut off from the extension. The new copy tells it to clean up. */
const cleanups = [];
function on(target, type, handler, options) {
  target.addEventListener(type, handler, options);
  cleanups.push(() => target.removeEventListener(type, handler, options));
}
document.dispatchEvent(new CustomEvent("dyslexaid-replaced"));
on(document, "dyslexaid-replaced", () => {
  for (const undo of cleanups.splice(0)) {
    try {
      undo();
    } catch {
      // Cut off from the extension, some calls fail. Keep tidying.
    }
  }
});

function whenReady(fn) {
  if (document.readyState !== "loading") fn();
  else on(document, "DOMContentLoaded", fn, { once: true });
}

/* ============================================================
   Applying settings.
   Most features are an attribute on <html> that content.css reacts
   to. This runs before the page has drawn anything, so there is no
   flash of the original look.
   ============================================================ */
function attributesFor(feature) {
  if (feature === "font") return settings.fontFamily;
  if (feature === "tint") return settings.tintColor;
  return "on";
}

function markRoot() {
  for (const f of FEATURES) {
    const name = `data-dyslexaid-${f}`;
    const value = active[f] ? attributesFor(f) : null;
    if (root.getAttribute(name) === value) continue;
    if (value === null) root.removeAttribute(name);
    else root.setAttribute(name, value);
  }
  // toggleAttribute flips when its second argument is undefined, and this
  // runs again on every change to <html>, so it has to be a real boolean.
  root.toggleAttribute("data-dyslexaid-zoom", Boolean(active.zoom));
}

function apply(saved) {
  settings = withDefaults(saved);
  const paused = settings.pausedSites.includes(location.hostname);
  for (const f of FEATURES) active[f] = !paused && Boolean(settings[f]);
  active.zoom = !paused && settings.textZoom !== 100;

  root.style.setProperty("--dyslexaid-zoom", settings.textZoom / 100);
  root.style.setProperty("--dyslexaid-letter", `${settings.letterSpacing}em`);
  markRoot();

  updateBold();
  updateBands();
  updateCalm();
}

const refresh = () => chrome.storage.sync.get(null, apply);
refresh();
chrome.storage.onChanged.addListener(refresh);

/* Some sites rebuild <html> while loading and drop our attributes. */
const rootWatcher = new MutationObserver(markRoot);
rootWatcher.observe(root, { attributes: true });
cleanups.push(() => rootWatcher.disconnect());

/* ============================================================
   Bold word starts.
   Drawn with the CSS Custom Highlight API: the browser paints the
   first part of each word heavier and the page's HTML stays as it
   was. Only text near the screen is marked, which keeps very long
   pages and endless feeds quick.
   ============================================================ */
const NOT_PROSE = [
  "script", "style", "noscript", "textarea", "input", "select", "button",
  "code", "pre", "kbd", "samp", "svg", "math", "canvas",
  "h1", "h2", "h3", "h4", "h5", "h6", "b", "strong",
  ".katex", ".MathJax", "mjx-container", "[class*='material-symbols']",
  "[contenteditable]:not([contenteditable='false'])",
].join(", ");
const WORD = /\p{L}[\p{L}\p{M}]*(?:['’]\p{L}[\p{L}\p{M}]*)*/gu;
/* Scripts written without spaces: a "word" here would be a whole line. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const canHighlight = "highlights" in CSS && typeof Highlight === "function";
const boldMarks = canHighlight ? new Highlight() : null;
const drawn = new Map(); // element -> the ranges drawn for its own text
let nearScreen = null;
let textWatcher = null;
let boldStrength = null;

function wordStarts(node) {
  const ranges = [];
  for (const { 0: word, index } of node.data.matchAll(WORD)) {
    if (word.length < 2 || UNSPACED.test(word)) continue;
    let end = Math.ceil(word.length * settings.bionicStrength);
    while (/\p{M}/u.test(word[end] ?? "")) end++; // keep accents with their letter
    ranges.push(new StaticRange({
      startContainer: node, startOffset: index,
      endContainer: node, endOffset: index + end,
    }));
  }
  return ranges;
}

function eraseBold(el) {
  for (const range of drawn.get(el) ?? []) boldMarks.delete(range);
  drawn.delete(el);
}

function drawBold(el) {
  eraseBold(el);
  const ranges = [];
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) ranges.push(...wordStarts(node));
  }
  for (const range of ranges) boldMarks.add(range);
  drawn.set(el, ranges);
}

const hasOwnText = (el) =>
  [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /\S/.test(n.data));

function watchText(container) {
  if (container.closest(NOT_PROSE)) return;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT, (el) =>
    el.matches(NOT_PROSE) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  );
  for (let el = container; el; el = walker.nextNode()) {
    if (hasOwnText(el)) nearScreen.observe(el);
  }
}

function startBold() {
  boldStrength = settings.bionicStrength;
  CSS.highlights.set("dyslexaid-bold", boldMarks);
  nearScreen = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        isIntersecting ? drawBold(target) : eraseBold(target);
      }
    },
    { rootMargin: "100% 0px", scrollMargin: "100% 0px" }
  );

  // Text that arrives or changes later: feeds, comments, chat, page swaps.
  const added = new Set();
  const changed = new Set();
  let timer = null;
  textWatcher = new MutationObserver((records) => {
    for (const { type, target, addedNodes } of records) {
      changed.add(type === "characterData" ? target.parentElement : target);
      for (const n of addedNodes) if (n.nodeType === Node.ELEMENT_NODE) added.add(n);
    }
    timer ??= setTimeout(() => {
      timer = null;
      for (const el of added) if (el.isConnected) watchText(el);
      for (const el of changed) {
        if (!el?.isConnected) continue;
        if (drawn.has(el)) drawBold(el);
        else if (hasOwnText(el) && !el.closest(NOT_PROSE)) nearScreen?.observe(el);
      }
      added.clear();
      changed.clear();
    }, 150);
  });
  textWatcher.observe(root, { childList: true, subtree: true, characterData: true });
  if (document.body) watchText(document.body);
}

function stopBold() {
  nearScreen?.disconnect();
  textWatcher?.disconnect();
  nearScreen = textWatcher = null;
  drawn.clear();
  boldMarks?.clear();
}
cleanups.push(stopBold);

function updateBold() {
  if (!canHighlight) return;
  if (!active.bionic) return stopBold();
  if (!nearScreen) return startBold();
  if (boldStrength !== settings.bionicStrength) {
    boldStrength = settings.bionicStrength;
    for (const el of [...drawn.keys()]) drawBold(el);
  }
}

/* ============================================================
   Reading ruler and line focus.
   The ruler is a strip over the line you are on. Line focus is the
   opposite: everything except your lines goes dim. Both snap to the
   actual line of text under the pointer, whatever its size, and
   Alt+Up and Alt+Down step through the page a line at a time for
   people who read without a mouse.
   ============================================================ */
const bands = { ruler: null, focus: null };
let pointer = null; // where the reader is pointing, by mouse or keys
let line = null; // { center, unit }: the current line and its spacing

function caretAt(x, y) {
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    return r && { node: r.startContainer, offset: r.startOffset };
  }
  const p = document.caretPositionFromPoint?.(x, y);
  return p && { node: p.offsetNode, offset: p.offset };
}

/* The line of text nearest to a point, measured on the page. */
function lineAt(x, y) {
  const caret = caretAt(x, y);
  if (caret?.node?.nodeType !== Node.TEXT_NODE) return null;
  const { node, offset } = caret;
  const range = document.createRange();
  let best = null;
  // Where a line wraps, the same caret sits at the end of one line and the
  // start of the next, so measure the letter on each side of it.
  for (const at of [offset, offset - 1]) {
    if (at < 0 || at >= node.length) continue;
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    const box = range.getBoundingClientRect();
    if (!box.height) continue;
    const center = box.top + box.height / 2;
    if (!best || Math.abs(center - y) < Math.abs(best.center - y)) {
      best = { center, height: box.height, left: box.left };
    }
  }
  if (!best) return null;
  const style = getComputedStyle(node.parentElement);
  const pitch =
    (parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2) *
    (node.parentElement.currentCSSZoom ?? 1);
  const [r, g, b] = style.color.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
  const lightText = 0.3 * r + 0.59 * g + 0.11 * b > 150;
  return { ...best, lightText, unit: Math.max(pitch, best.height + 4) };
}

function drawBand(el, lines) {
  if (!el) return;
  const top = line.center - line.unit / 2 - line.unit * Math.floor((lines - 1) / 2);
  el.style.height = `${line.unit * lines}px`;
  el.style.transform = `translateY(${top}px)`;
}
function drawBands() {
  bands.ruler?.toggleAttribute("data-light-text", Boolean(line.lightText));
  drawBand(bands.ruler, settings.rulerLines);
  drawBand(bands.focus, settings.focusLines);
}

/* Before the mouse has moved: a line of text about a third of the way
   down, so the band never starts out on nothing. */
function firstLine() {
  const x = innerWidth / 2;
  for (let y = innerHeight / 3; y < innerHeight; y += 6) {
    const found = lineAt(x, y);
    if (found && Math.abs(found.center - y) < found.unit / 2) return { x, y: found.center };
  }
  return { x, y: innerHeight / 3 };
}

/* Snap to the line under the pointer. In the gap between paragraphs the
   band stays where it was; over pictures and empty space it follows. */
function settle({ keep = true } = {}) {
  pointer ??= firstLine();
  const found = lineAt(pointer.x, pointer.y);
  if (found && Math.abs(found.center - pointer.y) <= found.unit) line = found;
  else if (!keep || !line || Math.abs(line.center - pointer.y) > line.unit * 1.5) {
    line = { center: pointer.y, unit: line?.unit ?? 30 };
  }
  drawBands();
}

function stepLine(direction) {
  if (!line) settle();
  const x = line.left ?? pointer.x;
  const search = (from) => {
    for (let y = from + direction * line.unit * 0.5; y > 0 && y < innerHeight; y += direction * 4) {
      const next = lineAt(x + 2, y);
      if (next && (next.center - from) * direction > next.unit * 0.4) return next;
    }
    return null;
  };
  let next = search(line.center);
  // Keep the line in the middle of the screen, and look past the edge.
  const edge = direction > 0 ? innerHeight * 0.7 : innerHeight * 0.25;
  const past = next ? (next.center - edge) * direction > 0 : true;
  if (past) {
    const before = scrollY;
    scrollBy({ top: direction * innerHeight * 0.4, behavior: "instant" });
    const moved = scrollY - before;
    line = { ...line, center: line.center - moved };
    next = search(line.center);
  }
  line = next ?? {
    ...line,
    center: Math.max(0, Math.min(innerHeight, line.center + direction * line.unit)),
  };
  pointer = { x: x + 2, y: line.center };
  drawBands();
}

const isTyping = (el) =>
  el?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? "");
const bandsOn = () => active.ruler || active.focus;

on(window, "mousemove", (e) => {
  if (!bandsOn()) return;
  pointer = { x: e.clientX, y: e.clientY };
  settle();
}, { capture: true, passive: true });
on(window, "scroll", () => bandsOn() && settle({ keep: false }), { capture: true, passive: true });
on(window, "resize", () => bandsOn() && settle({ keep: false }), { passive: true });
on(window, "keydown", (e) => {
  if (!bandsOn() || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  if (isTyping(e.target)) return;
  e.preventDefault();
  stepLine(e.key === "ArrowDown" ? 1 : -1);
}, { capture: true });

function updateBands() {
  whenReady(() => {
    for (const name of ["ruler", "focus"]) {
      if (active[name] && !bands[name]) {
        bands[name] = document.createElement("div");
        bands[name].id = `dyslexaid-${name}`;
        root.append(bands[name]);
      } else if (!active[name] && bands[name]) {
        bands[name].remove();
        bands[name] = null;
      }
    }
    if (bandsOn()) settle({ keep: false });
  });
}
cleanups.push(() => {
  bands.ruler?.remove();
  bands.focus?.remove();
});

/* ============================================================
   Calm mode.
   CSS ends animations at their last frame. Videos that start by
   themselves need pausing here; one you start yourself keeps playing.
   ============================================================ */
const quieted = new Set();
const playsItself = (el) => el instanceof HTMLVideoElement && el.autoplay && el.muted;

function updateCalm() {
  if (active.calm) {
    for (const video of document.querySelectorAll("video")) quiet(video);
  } else {
    for (const video of quieted) video.play().catch(() => {});
    quieted.clear();
  }
}
function quiet(video) {
  if (!playsItself(video) || video.paused) return;
  video.pause();
  quieted.add(video);
}
on(document, "play", (e) => {
  if (active.calm && !navigator.userActivation?.isActive) quiet(e.target);
}, { capture: true });

/* ============================================================
   Read aloud: choosing what to read.
   Reads the selection, or from the spot that was right-clicked, or
   the article. Skips menus, buttons, footnote numbers, and code.
   ============================================================ */
const NOISE = [
  "nav", "footer", "aside", "button", "select", "input", "textarea",
  "script", "style", "noscript", "template", "pre", "svg", "math",
  "[hidden]", "[aria-hidden='true']", "[role='navigation']", "[role='button']",
  "[role='menu']", "[role='search']", "[role='dialog']", "#toc", ".toc",
  // code examples: blocks of it, and the editors some sites show it in
  "div > code", "figure code", ".cm-editor", "[role='textbox']", "[contenteditable='true']",
  // Wikipedia and sites like it
  "sup.reference", ".mw-editsection", ".mw-jump-link", ".infobox", ".navbox",
  ".reflist", ".references", ".hatnote", ".noprint",
].join(", ");

const paragraphText = (el) =>
  [...el.querySelectorAll("p")].reduce((sum, p) => sum + p.textContent.trim().length, 0);

/* The element that holds the article: whichever has the most paragraph
   text, then the tightest one inside it that still has most of it. */
function findArticle() {
  let best = document.body;
  let most = 0;
  for (const el of document.querySelectorAll("article, main, [role='main'], [itemprop='articleBody']")) {
    const amount = paragraphText(el);
    if (amount > most * (best.contains(el) && best !== document.body ? 0.7 : 1)) {
      best = el;
      most = Math.max(most, amount);
    }
  }
  if (most > 200) return best;
  // No markup to go on: follow the paragraphs down from <body> for as long
  // as one element still holds nearly all of them.
  for (let el = document.body; ; ) {
    const total = paragraphText(el);
    const next = [...el.children].find((child) => paragraphText(child) > total * 0.9);
    if (!total || !next || next.tagName === "P") return el;
    el = next;
  }
}

/* Citations like [13] or [4, 7-9] are left out by blanking them, which
   keeps every other letter at its own position. */
const CITATION = /\[\d+(?:\s*[,\u2013-]\s*\d+)*\]/g;
const ABBREVIATION =
  /(?:\b(?:Dr|Mr|Mrs|Ms|Prof|St|Jr|Sr|vs|Fig|No|pp|Vol|Ch|Sec|Eq|Inc|Ltd|Co|Gen|Col|Sgt|Capt|Lt|Rev|Gov|Sen|Rep|approx|cf|al)|\b(?:e\.g|i\.e)|\b\p{Lu})\.\s*$/u;
const LONGEST = 300; // characters; long sentences are split at a comma

function splitSentences(text, lang) {
  let segments;
  try {
    segments = [...new Intl.Segmenter(lang, { granularity: "sentence" }).segment(text)];
  } catch {
    segments = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)];
  }
  const sentences = [];
  for (const { segment, index } of segments) {
    const last = sentences.at(-1);
    if (last && ABBREVIATION.test(last.text)) last.text += segment;
    else sentences.push({ start: index, text: segment });
  }
  const pieces = [];
  for (let { start, text: rest } of sentences) {
    while (rest.length > LONGEST) {
      const room = rest.slice(0, LONGEST);
      const cut = Math.max(room.lastIndexOf(", "), room.lastIndexOf("; "), room.lastIndexOf(": ")) + 1 ||
        room.lastIndexOf(" ") + 1 || LONGEST;
      pieces.push({ start, text: rest.slice(0, cut) });
      start += cut;
      rest = rest.slice(cut);
    }
    pieces.push({ start, text: rest });
  }
  return pieces
    .map(({ start, text: t }) => ({ start: start + (t.length - t.trimStart().length), text: t.trim() }))
    .filter(({ text: t }) => /[\p{L}\p{N}]/u.test(t));
}

/* Turns part of the page into sentences that remember where each letter
   came from, so the spoken word can be marked on the page. */
function collectSentences(scope, { range = null, noise = NOISE } = {}) {
  const blockOf = new Map();
  const findBlock = (el) => {
    if (blockOf.has(el)) return blockOf.get(el);
    const inline = /^(inline|contents|ruby)/.test(getComputedStyle(el).display);
    const block = inline && el.parentElement ? findBlock(el.parentElement) : el;
    blockOf.set(el, block);
    return block;
  };
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (range && !range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
    if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
    if (node.matches(noise) || !node.checkVisibility?.({ checkVisibilityCSS: true })) {
      // display: contents has no box of its own but its children do.
      return getComputedStyle(node).display === "contents" && !node.matches(noise)
        ? NodeFilter.FILTER_SKIP
        : NodeFilter.FILTER_REJECT;
    }
    return node.tagName === "BR" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
  });

  const sentences = [];
  let block = null;
  let text = "";
  let parts = []; // { node, from, at, length }: where each run of text sits
  const flush = () => {
    if (text.trim()) {
      const lang = block.closest("[lang]")?.lang || "";
      const owner = { parts, lang, element: block };
      const spoken = text.replace(CITATION, (cite) => " ".repeat(cite.length));
      for (const s of splitSentences(spoken, lang || "en")) sentences.push({ ...s, owner });
    }
    text = "";
    parts = [];
  };

  const visit = (node) => {
    if (node.nodeType !== Node.TEXT_NODE) {
      text += " "; // <br>
      return;
    }
    const itsBlock = findBlock(node.parentElement);
    if (itsBlock !== block) {
      flush();
      block = itsBlock;
    }
    const from = range && node === range.startContainer ? range.startOffset : 0;
    const to = range && node === range.endContainer ? range.endOffset : node.length;
    if (to <= from) return;
    parts.push({ node, from, at: text.length, length: to - from });
    text += node.data.slice(from, to).replace(/\s/g, " ");
  };
  if (scope.nodeType === Node.TEXT_NODE) visit(scope);
  while (walker.nextNode()) visit(walker.currentNode);
  flush();
  return sentences;
}

/* The page range for some letters of a sentence. */
function rangeFor(sentence, from = 0, length = sentence.text.length) {
  const start = sentence.start + from;
  const end = start + length;
  const { parts } = sentence.owner;
  const first = parts.find((p) => p.at + p.length > start);
  const last = parts.findLast((p) => p.at < end);
  if (!first?.node.isConnected || !last?.node.isConnected) return null;
  const range = document.createRange();
  try {
    range.setStart(first.node, first.from + Math.max(0, start - first.at));
    range.setEnd(last.node, last.from + Math.min(last.length, end - last.at));
  } catch {
    return null; // the page changed underneath us
  }
  return range;
}

/* ============================================================
   Read aloud: speaking it.
   The service worker owns the voice; see background.js for why. This
   side sends sentences, marks the one being read, and shows controls.
   ============================================================ */
const reader = {
  sentences: [],
  index: 0, // sentence being read
  letter: 0, // where in it the voice has got to
  playing: false,
  turn: 0, // goes up on every restart, so late events are ignored
  voices: [],
  mainLang: "",
  following: true, // scroll along until the reader scrolls themselves
};
let port = null;
let askedForVoices = null;
let rightClicked = null;
on(document, "contextmenu", (e) => { rightClicked = caretAt(e.clientX, e.clientY); }, { capture: true });

function openPort() {
  if (port) return port;
  port = chrome.runtime.connect({ name: "read-aloud" });
  port.onMessage.addListener((msg) => {
    if (msg.type === "voices") askedForVoices?.(msg.voices);
    if (msg.type === "event") onSpeech(msg);
  });
  port.onDisconnect.addListener(() => {
    port = null;
    if (reader.playing) stopReading();
  });
  return port;
}
const getVoices = () =>
  new Promise((resolve, reject) => {
    askedForVoices = resolve;
    setTimeout(reject, 4000);
    openPort().postMessage({ type: "voices" });
  });

/* Chrome puts a service worker to sleep after 30 quiet seconds. A slow
   voice on a long sentence can take longer than that. */
setInterval(() => reader.playing && port?.postMessage({ type: "still-reading" }), 20000);

/* Many pages declare the wrong language, so ask Chrome's own detector
   first. It runs on this computer. */
async function pageLanguage(sample, declared) {
  const guess = await chrome.i18n?.detectLanguage?.(sample)?.catch(() => null);
  const [top] = guess?.languages ?? [];
  if (guess?.isReliable && top?.percentage > 70) {
    const same = declared && declared.toLowerCase().startsWith(top.language);
    return same ? declared : top.language;
  }
  return declared || navigator.language;
}

async function startReading(from) {
  const selection = getSelection();
  const picked = selection.rangeCount && selection.toString().trim().length > 1 ? selection.getRangeAt(0) : null;

  let sentences = [];
  let index = 0;
  if (from === "pointer" && rightClicked) {
    let scope = findArticle();
    if (!scope.contains(rightClicked.node)) scope = document.body;
    sentences = collectSentences(scope);
    index = sentences.findIndex((s) => {
      const r = rangeFor(s);
      return r && r.comparePoint(rightClicked.node, rightClicked.offset) <= 0;
    });
    index = Math.max(0, index);
  } else if (picked) {
    sentences = collectSentences(picked.commonAncestorContainer, { range: picked, noise: "script, style, noscript, template" });
  } else {
    sentences = collectSentences(findArticle());
  }

  if (!sentences.length) return showPlayer("There is no text to read on this page.");
  const sample = sentences.slice(index, index + 20).map((s) => s.text).join(" ");
  const lang = await pageLanguage(sample, sentences[index].owner.lang || root.lang);
  const voices = await getVoices();
  if (!pickVoice(voices, lang)) {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(lang.split(/[-_]/)[0]);
    return showPlayer(`This computer has no ${name} voice. Add one in your system's speech settings, then try again.`);
  }
  Object.assign(reader, { sentences, voices, mainLang: lang, following: true });
  speakFrom(index);
}

function voiceFor(sentence) {
  const { voices, mainLang } = reader;
  const own = sentence.owner.lang;
  const differs = own && own !== root.lang && !own.toLowerCase().startsWith(mainLang.split(/[-_]/)[0].toLowerCase());
  return (differs && pickVoice(voices, own, settings.ttsVoice)) || pickVoice(voices, mainLang, settings.ttsVoice);
}

function send(index, letter, enqueue) {
  const sentence = reader.sentences[index];
  if (!sentence) return;
  openPort().postMessage({
    type: "speak",
    id: { turn: reader.turn, index, letter },
    text: sentence.text.slice(letter),
    voice: voiceFor(sentence),
    rate: settings.ttsRate,
    enqueue,
  });
}

function speakFrom(index, letter = 0) {
  Object.assign(reader, { index, letter, playing: true });
  reader.turn += 1;
  send(index, letter, false);
  mark();
  showPlayer();
}

function onSpeech({ id, event, charIndex, length }) {
  if (id.turn !== reader.turn || !reader.playing) return;
  if (event === "start") {
    Object.assign(reader, { index: id.index, letter: id.letter });
    mark();
    send(id.index + 1, 0, true); // queue the next one so there is no gap
  } else if (event === "word") {
    reader.letter = id.letter + (charIndex ?? 0);
    mark(length);
  } else if (event === "end" && id.index >= reader.sentences.length - 1) {
    stopReading();
  } else if (event === "interrupted" || event === "cancelled") {
    stopReading(); // another tab started reading
  } else if (event === "error") {
    stopReading();
    showPlayer("The voice stopped unexpectedly. Try again, or pick another voice in Settings.");
  }
}

function pauseReading() {
  reader.playing = false;
  reader.turn += 1;
  port?.postMessage({ type: "stop" });
  showPlayer();
}
function resumeReading() {
  speakFrom(reader.index, reader.letter);
}
function skipSentence(by) {
  // "Back" first returns to the start of the current sentence.
  const index = by < 0 && reader.letter > 12 ? reader.index : reader.index + by;
  const target = Math.max(0, Math.min(reader.sentences.length - 1, index));
  if (reader.playing) speakFrom(target);
  else {
    Object.assign(reader, { index: target, letter: 0 });
    mark();
  }
}
function changeRate(by) {
  const ttsRate = Math.min(3, Math.max(0.5, Math.round((settings.ttsRate + by) * 10) / 10));
  settings.ttsRate = ttsRate;
  chrome.storage.sync.set?.({ ttsRate });
  if (reader.playing) speakFrom(reader.index, reader.letter);
  else showPlayer();
}
function stopReading() {
  reader.playing = false;
  reader.turn += 1;
  reader.sentences = [];
  port?.postMessage({ type: "stop" });
  CSS.highlights?.delete("dyslexaid-sentence");
  CSS.highlights?.delete("dyslexaid-word");
  player?.host.remove();
  player = null;
}
cleanups.push(stopReading);

/* ---------- marking the page ---------- */
function mark(length) {
  const sentence = reader.sentences[reader.index];
  if (!sentence || !canHighlight) return;
  const whole = rangeFor(sentence);
  if (!whole) return CSS.highlights.delete("dyslexaid-sentence");
  const rest = sentence.text.slice(reader.letter);
  const word = rangeFor(sentence, reader.letter, length || rest.match(/^\S+/)?.[0].length || 0);
  CSS.highlights.set("dyslexaid-sentence", new Highlight(whole));
  const spoken = new Highlight(...(word ? [word] : []));
  spoken.priority = 1;
  CSS.highlights.set("dyslexaid-word", spoken);
  if (bandsOn() && word) {
    // The ruler follows the voice.
    const box = word.getBoundingClientRect();
    pointer = { x: box.left + 1, y: box.top + box.height / 2 };
    settle();
  }
  keepInView(word ?? whole, sentence.owner.element);
}

function keepInView(range, element) {
  const box = range.getBoundingClientRect();
  const visible = box.top > innerHeight * 0.08 && box.bottom < innerHeight * 0.8;
  if (visible) reader.following = true;
  if (visible || !reader.following) return;
  const quietly = active.calm || matchMedia("(prefers-reduced-motion: reduce)").matches;
  let scroller = element;
  while (scroller && scroller !== document.body) {
    const scrolls = /auto|scroll/.test(getComputedStyle(scroller).overflowY);
    if (scrolls && scroller.scrollHeight > scroller.clientHeight + 1) break;
    scroller = scroller.parentElement;
  }
  const inside = scroller && scroller !== document.body;
  const goal = inside
    ? scroller.getBoundingClientRect().top + scroller.clientHeight * 0.3
    : innerHeight * 0.3;
  (inside ? scroller : window).scrollBy({ top: box.top - goal, behavior: quietly ? "instant" : "smooth" });
}
for (const type of ["wheel", "touchmove"]) {
  on(window, type, () => { reader.following = false; }, { capture: true, passive: true });
}

/* ---------- controls ----------
   In a shadow root, so the page's styles and the friendly font cannot
   reach them. Buttons are words, not symbols. */
let player = null;
const PLAYER_CSS = `
  :host { all: initial; }
  .bar {
    position: fixed; left: 12px; right: 12px; bottom: 20px; width: fit-content; margin: 0 auto; z-index: 2147483647;
    display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px;
    box-sizing: border-box; padding: 8px;
    font: 500 15px/20px system-ui, -apple-system, "Segoe UI", sans-serif;
    color: #1b1c1e; background: #fff; border: 2px solid #1b1c1e; border-radius: 14px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  }
  button {
    font: inherit; color: inherit; min-height: 36px; padding: 0 12px; cursor: pointer;
    background: transparent; border: 0; border-radius: 8px;
  }
  button:hover { background: #eeeeec; }
  button:focus-visible { outline: 3px solid #1b1c1e; outline-offset: 2px; }
  .main { min-width: 72px; background: #ffd43b; }
  .main:hover { background: #ffc917; }
  .rate { min-width: 40px; text-align: center; font-variant-numeric: tabular-nums; }
  .gap { width: 1px; height: 24px; margin: 0 4px; background: rgba(27, 28, 30, 0.2); }
  .note { padding: 0 8px 0 12px; max-width: 420px; }
  @media (prefers-color-scheme: dark) {
    .bar { color: #f1f1ef; background: #232426; border-color: #f1f1ef; }
    button:hover { background: #37383b; }
    button:focus-visible { outline-color: #f1f1ef; }
    .main, .main:hover { color: #1b1c1e; background: #ffd43b; }
    .gap { background: rgba(241, 241, 239, 0.25); }
  }
`;

function showPlayer(note) {
  if (!player) {
    const host = document.createElement("div");
    host.id = "dyslexaid-player";
    const shadow = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(PLAYER_CSS);
    shadow.adoptedStyleSheets = [sheet];
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "DyslexAid read aloud");
    shadow.append(bar);
    root.append(host);
    player = { host, bar, state: "" };
  }
  const { bar } = player;
  const state = note ? `note:${note}` : "controls";
  if (player.state !== state) {
    player.state = state;
    bar.replaceChildren();
    const add = (label, action, className = "") => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.className = className;
      b.addEventListener("click", action);
      bar.append(b);
      return b;
    };
    const gap = () => bar.append(Object.assign(document.createElement("span"), { className: "gap" }));
    if (note) {
      const text = Object.assign(document.createElement("span"), { className: "note", textContent: note });
      text.setAttribute("role", "status");
      bar.append(text);
      add("Close", stopReading, "main");
      return;
    }
    add("Back", () => skipSentence(-1));
    player.main = add("Pause", () => (reader.playing ? pauseReading() : resumeReading()), "main");
    add("Skip", () => skipSentence(1));
    gap();
    add("Slower", () => changeRate(-0.1));
    player.rate = Object.assign(document.createElement("span"), { className: "rate" });
    player.rate.setAttribute("aria-live", "polite");
    bar.append(player.rate);
    add("Faster", () => changeRate(0.1));
    gap();
    add("Stop", stopReading);
  }
  if (note) return;
  player.main.textContent = reader.playing ? "Pause" : "Play";
  player.rate.textContent = `${settings.ttsRate.toFixed(1)}×`;
}

/* The popup, a shortcut, or the menu asked for it. Asking again stops. */
function readAloud(from) {
  if (player && !from) return stopReading();
  if (player) stopReading();
  startReading(from).catch(() => {
    stopReading();
    showPlayer("Reading aloud did not start. Reload the page and try again.");
  });
}

const onMessage = (msg, sender, reply) => {
  if (msg.type === "speak") readAloud(msg.from);
  if (msg.type === "ping") reply({ reading: Boolean(player) });
};
chrome.runtime.onMessage.addListener(onMessage);

// The welcome page and the website demo have their own button for this.
globalThis.dyslexaid = { readAloud };
})();

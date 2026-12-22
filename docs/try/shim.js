/* The website demo runs the extension's real content script in an
   ordinary page. This stands in for the few parts of chrome.* it uses.
   The page around the frame calls applySettings() where the popup would
   write to storage. */
(() => {
  const saved = {};
  const watchers = [];
  const notify = () => watchers.forEach((fn) => fn());

  /* Same rule as the extension: only voices on this device. */
  const localVoices = () => speechSynthesis.getVoices().filter((v) => v.localService);
  function voicesReady() {
    if (!window.speechSynthesis) return Promise.resolve([]);
    if (speechSynthesis.getVoices().length) return Promise.resolve(localVoices());
    return new Promise((resolve) => {
      speechSynthesis.addEventListener("voiceschanged", () => resolve(localVoices()), { once: true });
      setTimeout(() => resolve(localVoices()), 1500);
    });
  }

  function connect() {
    const listeners = [];
    const post = (message) => setTimeout(() => listeners.forEach((fn) => fn(message)));
    const kept = new Set(); // browsers drop an utterance nobody holds on to
    return {
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onDisconnect: { addListener() {} },
      postMessage(msg) {
        if (msg.type === "voices") {
          voicesReady().then((voices) =>
            post({ type: "voices", voices: voices.map(({ name, lang }) => ({ name, lang })) })
          );
        }
        if (msg.type === "stop") speechSynthesis.cancel();
        if (msg.type !== "speak") return;
        if (!msg.enqueue) speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(msg.text);
        u.voice = localVoices().find((v) => v.name === msg.voice.name) ?? null;
        u.lang = msg.voice.lang;
        u.rate = msg.rate;
        const report = (event, e) =>
          post({ type: "event", id: msg.id, event, charIndex: e.charIndex, length: e.charLength });
        u.onstart = (e) => report("start", e);
        u.onboundary = (e) => e.name !== "sentence" && report("word", e);
        u.onend = (e) => { kept.delete(u); report("end", e); };
        u.onerror = (e) => {
          kept.delete(u);
          if (!/cancel|interrupt/.test(e.error)) report("error", e);
        };
        kept.add(u);
        speechSynthesis.speak(u);
      },
    };
  }

  window.chrome = {
    storage: {
      sync: {
        // Answers later, never on the spot, the way the real one does.
        get: (keys, done) => setTimeout(() => done({ ...saved })),
        set: (update) => { Object.assign(saved, update); notify(); },
      },
      onChanged: { addListener: (fn) => watchers.push(fn) },
    },
    runtime: { onMessage: { addListener() {} }, connect },
  };
  window.applySettings = (next) => { Object.assign(saved, next); notify(); };

  /* Some browsers cannot draw a shadow in a highlight, which is how the
     extension thickens letters in Chrome. There the demo uses real bold
     tags. That is safe here because this page is ours. */
  addEventListener("load", () => {
    const probe = getComputedStyle(document.querySelector("p"), "::highlight(dyslexaid-bold)");
    if ("highlights" in CSS && /px/.test(probe.textShadow)) return;
    const style = document.createElement("style");
    style.textContent = ".start { font-weight: inherit; } [data-dyslexaid-bionic] .start { font-weight: 700; }";
    document.head.append(style);
    const texts = [];
    const walker = document.createTreeWalker(document.querySelector("article"), NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (!walker.currentNode.parentElement.closest("h1")) texts.push(walker.currentNode);
    for (const node of texts) {
      const frag = document.createDocumentFragment();
      for (const piece of node.data.split(/(\p{L}{2,})/u)) {
        const cut = /^\p{L}{2,}$/u.test(piece) ? Math.ceil(piece.length * 0.4) : 0;
        if (cut) frag.append(Object.assign(document.createElement("b"), { className: "start", textContent: piece.slice(0, cut) }));
        frag.append(piece.slice(cut));
      }
      node.replaceWith(frag);
    }
  });
})();

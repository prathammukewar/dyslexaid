/* ============================================================
   What every part of DyslexAid agrees on: the features, the
   defaults, the presets, and which voice to use. Loaded by the
   popup, the welcome page, the settings page, the content script,
   the service worker, and the website demo.
   ============================================================ */
globalThis.DyslexAid = (() => {
  /* Each feature is saved as true or false under its own name. */
  const FEATURES = [
    "font", "spacing", "bionic", "ruler", "focus",
    "calm", "images", "tint", "links",
  ];

  /* The finer choices. They keep their value while the feature is off. */
  const DEFAULTS = {
    fontFamily: "plain", // or "opendyslexic"
    letterSpacing: 0.12, // in em; 0.12 is the WCAG text-spacing figure
    bionicStrength: 0.4, // how much of each word is bold
    rulerLines: 1,
    focusLines: 3,
    tintColor: "cream",
    textZoom: 100,
    ttsRate: 1,
    ttsVoice: "", // empty means pick one that fits the page
    pausedSites: [],
  };

  const TINTS = ["cream", "peach", "yellow", "green", "blue", "rose"];

  /* One-click starting points. Anything not listed is turned off. The
     font and tint a person picked before are kept, because those are a
     matter of taste. */
  const PRESETS = {
    dyslexia: { on: ["font", "spacing", "tint"], textZoom: 100 },
    focus: { on: ["ruler", "calm", "images"], textZoom: 100 },
    vision: { on: ["spacing", "ruler", "links"], textZoom: 130 },
    off: { on: [], textZoom: 100 },
  };

  const withDefaults = (saved) => ({ ...DEFAULTS, ...saved });

  function presetSettings(name) {
    const { on, textZoom } = PRESETS[name];
    const update = { textZoom };
    for (const f of FEATURES) update[f] = on.includes(f);
    return update;
  }

  /* The preset that matches the current switches exactly, or null. */
  function activePreset(saved) {
    const s = withDefaults(saved);
    return (
      Object.keys(PRESETS).find(
        (name) =>
          PRESETS[name].textZoom === s.textZoom &&
          FEATURES.every((f) => Boolean(s[f]) === PRESETS[name].on.includes(f))
      ) ?? null
    );
  }

  function countOn(saved) {
    const s = withDefaults(saved);
    return FEATURES.filter((f) => s[f]).length + (s.textZoom === 100 ? 0 : 1);
  }

  /* ---------- voices ----------
     macOS files its joke voices and a robotic set under ordinary names,
     and lists some of them first. */
  const ODD_VOICES =
    /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Kathy|Ralph|Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/;

  const baseLang = (lang) => (lang || "").toLowerCase().split(/[-_]/)[0];

  /* Voices for one language, best guess first. */
  function voicesFor(voices, lang) {
    const exact = (lang || "").toLowerCase().replace("_", "-");
    const score = (v) =>
      (ODD_VOICES.test(v.name) ? 2 : 0) +
      (v.lang.toLowerCase().replace("_", "-") === exact ? 0 : 1);
    return voices
      .filter((v) => baseLang(v.lang) === baseLang(lang))
      .map((v, i) => [score(v), i, v])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .map(([, , v]) => v);
  }

  function pickVoice(voices, lang, preferred) {
    const fitting = voicesFor(voices, lang);
    return fitting.find((v) => v.name === preferred) ?? fitting[0] ?? null;
  }

  return {
    FEATURES, DEFAULTS, TINTS, PRESETS,
    withDefaults, presetSettings, activePreset, countOn,
    voicesFor, pickVoice,
  };
})();

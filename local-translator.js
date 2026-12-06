// Chrome built-in, on-device translation (Translator API, Chrome 138+ desktop).
// Runs in the content script: the API is exposed to page windows, not to the
// extension service worker. When it can't be used yet, callers fall back to Google.
const NzsLocal = (() => {
  const hasApi = typeof self.Translator !== 'undefined';

  // Languages Chrome's on-device translator handles (per Chrome's docs; may change)
  const SUPPORTED = new Set([
    'ar', 'bg', 'bn', 'cs', 'da', 'de', 'el', 'en', 'es', 'fi', 'fr', 'he', 'hi', 'hr',
    'hu', 'id', 'it', 'ja', 'kn', 'ko', 'lt', 'mr', 'nl', 'no', 'pl', 'pt', 'ro', 'ru',
    'sk', 'sl', 'sv', 'ta', 'te', 'th', 'tr', 'uk', 'vi', 'zh', 'zh-Hant'
  ]);

  // Map any BCP 47 tag to the code the translator expects
  function norm(code) {
    const c = String(code || '').replace('_', '-').trim();
    if (!c) return '';
    const lower = c.toLowerCase();
    if (/^zh-(tw|hk|mo|hant)/.test(lower)) return 'zh-Hant';
    if (lower.startsWith('zh')) return 'zh';
    if (lower === 'iw') return 'he';
    if (lower === 'nb' || lower === 'nn') return 'no';
    return lower.split('-')[0];
  }

  // status: idle | ready | needs-click | downloading | unsupported | unsupported-pair | error
  const state = { status: hasApi ? 'idle' : 'unsupported', progress: 0 };
  const ready = new Map();    // "src>tgt" -> translator
  const pending = new Map();  // "src>tgt" -> promise
  const availCache = new Map();
  let armed = null;           // pair waiting for a user click
  let onReady = () => {};

  function create(src, tgt, key) {
    if (pending.has(key)) return pending.get(key);
    state.status = 'downloading';
    state.progress = 0;
    const p = self.Translator.create({
      sourceLanguage: src,
      targetLanguage: tgt,
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => {
          state.progress = Math.round((e.loaded || 0) * 100);
        });
      }
    })
      .then((tr) => {
        ready.set(key, tr);
        state.status = 'ready';
        state.progress = 100;
        onReady();
        return tr;
      })
      .catch(() => {
        state.status = 'error';
        pending.delete(key);
        return null;
      });
    pending.set(key, p);
    return p;
  }

  // Creating a translator whose model isn't on this device needs a user gesture.
  // Wait for the next click or key press on the page (pressing play counts), or for
  // the model to arrive some other way (the popup's "Enable on-device AI" button).
  let poll = null;
  function armForClick(src, tgt, key) {
    state.status = 'needs-click';
    if (armed === key) return;
    armed = key;
    const stop = () => {
      window.removeEventListener('pointerdown', go, true);
      window.removeEventListener('keydown', go, true);
      clearInterval(poll);
      armed = null;
    };
    const go = () => {
      stop();
      create(src, tgt, key);
    };
    window.addEventListener('pointerdown', go, true);
    window.addEventListener('keydown', go, true);
    clearInterval(poll);
    poll = setInterval(async () => {
      let a;
      try {
        a = await self.Translator.availability({ sourceLanguage: src, targetLanguage: tgt });
      } catch {
        return;
      }
      if (a === 'downloading') state.status = 'downloading';
      if (a === 'available') {
        availCache.set(key, a);
        stop();
        create(src, tgt, key);
      }
    }, 3000);
  }

  // Returns a ready translator, or null (caller should fall back for now)
  async function get(source, target) {
    if (!hasApi) {
      state.status = 'unsupported';
      return null;
    }
    const src = norm(source);
    const tgt = norm(target);
    const key = src + '>' + tgt;
    if (!src || !SUPPORTED.has(src) || !SUPPORTED.has(tgt) || src === tgt) {
      state.status = 'unsupported-pair';
      return null;
    }
    if (ready.has(key)) {
      state.status = 'ready';
      return ready.get(key);
    }
    if (pending.has(key)) return null;

    let avail = availCache.get(key);
    if (!avail) {
      try {
        avail = await self.Translator.availability({ sourceLanguage: src, targetLanguage: tgt });
      } catch {
        avail = 'unavailable';
      }
      availCache.set(key, avail);
    }
    if (avail === 'unavailable') {
      state.status = 'unsupported-pair';
      return null;
    }
    if (avail === 'available') return create(src, tgt, key); // already on this device: quick
    if (navigator.userActivation?.isActive) {
      create(src, tgt, key); // download starts now; use the fallback until it finishes
      return null;
    }
    armForClick(src, tgt, key);
    return null;
  }

  async function translateLines(tr, lines) {
    const out = [];
    for (const line of lines) {
      try {
        out.push((await tr.translate(line)).trim());
      } catch {
        out.push('');
      }
    }
    return out;
  }

  // Best-effort source language detection when the subtitle file doesn't say
  async function detect(text) {
    try {
      if (typeof self.LanguageDetector === 'undefined') return '';
      if ((await self.LanguageDetector.availability()) !== 'available') return '';
      const d = await self.LanguageDetector.create();
      const [top] = await d.detect(text);
      return top && top.confidence > 0.5 ? top.detectedLanguage : '';
    } catch {
      return '';
    }
  }

  return {
    hasApi,
    norm,
    state,
    get,
    translateLines,
    detect,
    set onReady(fn) {
      onReady = fn;
    }
  };
})();

if (typeof self !== 'undefined') self.NzsLocal = NzsLocal;

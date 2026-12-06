// Story-aware disambiguation with Chrome's on-device model (Prompt API / Gemini Nano).
//
// Machine translators see one line at a time, so they pick a word's most common
// dictionary sense ("cartel" -> the economics term). Before translating, we let the
// on-device model read the episode once and list words that mean something else in
// this story, each with a clearer rewrite that keeps the original word
// ("cartel" -> "drug cartel"). The rewrites are applied to the source lines before
// they go to the translator. Specialist jargon ("divertee") is replaced by a plain
// phrase with the same meaning ("defendant in the diversion program"). The model only works in en/ja/es/de/fr, which is fine:
// it never writes the translation, only clarifies the original.
const NzsContext = (() => {
  const hasApi = typeof self.LanguageModel !== 'undefined';
  const LANGS = new Set(['en', 'ja', 'es', 'de', 'fr']);
  const MAX_CHARS = 12000; // how much of the episode the model reads
  const MIN_CONFIDENCE = 0.7;
  const MIN_CONFIDENCE_JARGON = 0.8; // replacing a word is a bigger change: be stricter

  // status: idle | ready | needs-click | downloading | reading | unsupported | unsupported-lang | error
  const state = { status: hasApi ? 'idle' : 'unsupported', progress: 0, setting: '', terms: 0 };
  let onReady = () => {};
  let armed = false;
  let downloading = null;

  const base = (code) => String(code || '').toLowerCase().split(/[-_]/)[0];
  const opts = (lang) => ({
    expectedInputs: [{ type: 'text', languages: [lang] }],
    expectedOutputs: [{ type: 'text', languages: [lang] }]
  });

  const SYSTEM =
    'You help a subtitle translator. You read the subtitles of one episode of a show or video. ' +
    'Machine translators translate one line at a time and pick the most common dictionary meaning of a word, ' +
    'so some words get mistranslated. Your job: (1) describe the setting in one short sentence; ' +
    '(2) list two kinds of terms from the subtitles. ' +
    'kind "sense": common words whose meaning HERE differs from their most common meaning, ' +
    'for example "cartel" meaning a drug-trafficking organization, "cook" meaning to manufacture drugs. ' +
    'For these, the rewrite KEEPS the original word and adds a few clarifying words: "cartel" -> "drug cartel", "cook" -> "cook meth". ' +
    'kind "jargon": specialist terms (legal, medical, police, finance, technical, military, slang) that a general translator ' +
    'would likely render literally or wrongly, for example the legal term "divertee" or "plead out". ' +
    'For these, the rewrite is a short plain-language phrase with the same meaning that fits in the sentence: ' +
    '"divertee" -> "defendant in the diversion program", "plead out" -> "accept a plea deal". ' +
    'Rewrites are in the same language as the subtitles. Never list character names or place names. ' +
    'Never list words that are already clear. Only list terms you are confident about, with a confidence from 0 to 1. At most 20 terms.';

  const SCHEMA = {
    type: 'object',
    properties: {
      setting: { type: 'string' },
      terms: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            term: { type: 'string' },
            kind: { type: 'string', enum: ['sense', 'jargon'] },
            rewrite: { type: 'string' },
            confidence: { type: 'number' }
          },
          required: ['term', 'kind', 'rewrite', 'confidence']
        }
      }
    },
    required: ['setting', 'terms']
  };

  function startDownload(lang) {
    if (downloading) return downloading;
    state.status = 'downloading';
    state.progress = 0;
    downloading = self.LanguageModel.create({
      ...opts(lang),
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => {
          state.progress = Math.round((e.loaded || 0) * 100);
        });
      }
    })
      .then((s) => {
        s.destroy?.();
        state.status = 'ready';
        onReady();
        return true;
      })
      .catch(() => {
        state.status = 'error';
        downloading = null;
        return false;
      });
    return downloading;
  }

  // Downloading the model needs a user gesture: the next click or key press on the page
  // (pressing play counts), or the popup's "Enable on-device AI" button. Poll so a
  // download started from the popup is noticed here.
  let poll = null;
  function armForClick(lang) {
    if (state.status !== 'downloading') state.status = 'needs-click';
    if (armed) return;
    armed = true;
    const stop = () => {
      window.removeEventListener('pointerdown', go, true);
      window.removeEventListener('keydown', go, true);
      clearInterval(poll);
      armed = false;
    };
    const go = () => {
      stop();
      startDownload(lang);
    };
    window.addEventListener('pointerdown', go, true);
    window.addEventListener('keydown', go, true);
    poll = setInterval(async () => {
      let a;
      try {
        a = await self.LanguageModel.availability(opts(lang));
      } catch {
        return;
      }
      if (a === 'downloading') state.status = 'downloading';
      if (a === 'available') {
        stop();
        state.status = 'ready';
        onReady();
      }
    }, 3000);
  }

  // Is the model usable for this source language right now? Starts the download when needed.
  async function ensure(source) {
    if (!hasApi) {
      state.status = 'unsupported';
      return false;
    }
    const lang = base(source);
    if (!LANGS.has(lang)) {
      state.status = 'unsupported-lang';
      return false;
    }
    let avail;
    try {
      avail = await self.LanguageModel.availability(opts(lang));
    } catch {
      avail = 'unavailable';
    }
    if (avail === 'available') return true;
    if (avail === 'unavailable') {
      state.status = 'unsupported';
      return false;
    }
    if (avail === 'downloading') state.status = 'downloading';
    if (navigator.userActivation?.isActive) startDownload(lang);
    else armForClick(lang);
    return false;
  }

  // Spread the sample across the whole episode, not just the opening scene
  function sample(lines) {
    const all = lines.join('\n');
    if (all.length <= MAX_CHARS) return all;
    const step = all.length / MAX_CHARS;
    const out = [];
    let used = 0;
    for (let i = 0; i < lines.length && used < MAX_CHARS; i += Math.max(1, Math.round(step))) {
      out.push(lines[i]);
      used += lines[i].length + 1;
    }
    return out.join('\n');
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const isLatin = (s) => /^[\p{Script=Latin}\p{N}\s'’-]+$/u.test(s);

  function termRegex(term) {
    // Latin words: whole words only. CJK: plain substring (no spaces between words).
    return isLatin(term)
      ? new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, 'giu')
      : new RegExp(escapeRe(term), 'gu');
  }

  // Keep only safe, useful rewrites
  function validate(terms, text) {
    const seen = new Set();
    const out = [];
    for (const t of terms || []) {
      const term = String(t.term || '').trim();
      const rewrite = String(t.rewrite || '').trim();
      const key = term.toLowerCase();
      if (!term || !rewrite || seen.has(key)) continue;
      const jargon = t.kind === 'jargon';
      if (!(Number(t.confidence) >= (jargon ? MIN_CONFIDENCE_JARGON : MIN_CONFIDENCE))) continue;
      if (term.length > 40 || rewrite.length > (jargon ? 60 : term.length + 40)) continue;
      if (rewrite.toLowerCase() === key) continue; // nothing changed
      if (!jargon && !rewrite.toLowerCase().includes(key)) continue; // "sense" rewrites keep the word
      const hits = text.match(termRegex(term)) || [];
      if (!hits.length) continue; // must actually be in this episode
      if (isLatin(term) && hits.every((h) => /^\p{Lu}/u.test(h)) && !/^\p{Lu}+$/u.test(term)) continue; // looks like a name
      seen.add(key);
      out.push({ term, rewrite, jargon });
    }
    return out.sort((a, b) => b.term.length - a.term.length);
  }

  // Read the episode once; returns { setting, rewrites } or null
  async function analyze(lines, source, title = '') {
    const lang = base(source);
    state.status = 'reading';
    let session;
    try {
      session = await self.LanguageModel.create({
        ...opts(lang),
        initialPrompts: [{ role: 'system', content: SYSTEM }]
      });
      const text = sample(lines);
      const prompt = (title ? `Title: ${title}\n\n` : '') + `Subtitles:\n${text}`;
      const raw = await session.prompt(prompt, { responseConstraint: SCHEMA });
      const data = JSON.parse(raw);
      const rewrites = validate(data.terms, lines.join('\n'));
      state.status = 'ready';
      state.setting = String(data.setting || '').slice(0, 160);
      state.terms = rewrites.length;
      return { setting: state.setting, rewrites };
    } catch {
      state.status = 'error';
      return null;
    } finally {
      session?.destroy?.();
    }
  }

  // Apply the rewrites to one subtitle line
  function apply(line, rewrites) {
    if (!rewrites?.length) return line;
    let out = line;
    for (const { term, rewrite } of rewrites) {
      if (out.toLowerCase().includes(rewrite.toLowerCase())) continue; // already clear / already applied
      out = out.replace(termRegex(term), (m) =>
        /^\p{Lu}/u.test(m) ? rewrite.charAt(0).toUpperCase() + rewrite.slice(1) : rewrite
      );
    }
    return out;
  }

  return {
    hasApi,
    state,
    ensure,
    analyze,
    apply,
    validate,
    set onReady(fn) {
      onReady = fn;
    }
  };
})();

if (typeof self !== 'undefined') self.NzsContext = NzsContext;

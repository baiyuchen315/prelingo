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
  const PART_CHARS = 3500; // read the episode in parts of this size
  const MAX_PARTS = 16; // ~56k characters: more than a feature film
  const MIN_CONFIDENCE = 0.7;
  const MIN_CONFIDENCE_JARGON = 0.8; // replacing words is a bigger change: be stricter
  const MIN_CONFIDENCE_PRODUCT = 0.85; // names: only when sure it isn't a person or place

  const report = {}; // what the last reading found, for "Copy diagnostics"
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
    'You help a subtitle translator. You read the subtitles of a show or video, one part at a time. ' +
    'Machine translators translate one line at a time and take every word literally, so some lines get mistranslated. ' +
    'Lines like "[Sound: dishes clattering]" are sound descriptions, not dialogue. Use them and the surrounding dialogue to work out ' +
    'what is happening on screen in each scene (where people are, what they are doing: eating dinner, clearing the table, driving). ' +
    'Your job: (1) describe the setting in one short sentence; (2) under "scenes", note in a few words what happens in each scene ' +
    'of this part; (3) using those scenes, list terms from THIS part of the subtitles that a literal, line-by-line translation ' +
    'would get wrong, of four kinds. ' +
    'Also list the names (first names, last names, nicknames) of the people in this part under "people". ' +
    'kind "sense": a common word whose meaning HERE differs from its most common meaning. The rewrite KEEPS the word and adds ' +
    'a few clarifying words: "cartel" -> "drug cartel", "cook" -> "cook meth". ' +
    'kind "jargon": a specialist term (legal, medical, police, finance, technical, military, slang) a general translator would ' +
    'render literally. The rewrite is a short plain phrase with the same meaning: "divertee" -> "defendant in the diversion program". ' +
    'kind "phrase": an idiom or everyday expression in one line that a literal translation would get wrong. Copy the phrase EXACTLY ' +
    'as it appears in the line, and rewrite it in plain words: "the least I can do is the dishes" -> "the least I can do is wash the dishes", ' +
    '"break a leg" -> "good luck". ' +
    'kind "product": the name of a drink, food, dish, product, brand or company that viewers may not recognize. The rewrite KEEPS ' +
    'the name and adds what it is in 1-3 words: "Calvados" -> "Calvados apple brandy", "Cinnabon" -> "Cinnabon bakery". ' +
    'Never list people\'s names or place names. Never list anything already clear. Only list terms you are confident about, ' +
    'with a confidence from 0 to 1. At most 15 terms.';

  const SCHEMA = {
    type: 'object',
    properties: {
      setting: { type: 'string' },
      people: { type: 'array', items: { type: 'string' }, maxItems: 30 },
      scenes: { type: 'array', items: { type: 'string' }, maxItems: 8 },
      terms: {
        type: 'array',
        maxItems: 15,
        items: {
          type: 'object',
          properties: {
            term: { type: 'string' },
            kind: { type: 'string', enum: ['sense', 'jargon', 'phrase', 'product'] },
            rewrite: { type: 'string' },
            confidence: { type: 'number' }
          },
          required: ['term', 'kind', 'rewrite', 'confidence']
        }
      }
    },
    required: ['setting', 'people', 'scenes', 'terms']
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

  // Split the whole episode into parts the on-device model can read in one go
  function parts(lines) {
    const out = [];
    let cur = [];
    let len = 0;
    for (const l of lines) {
      if (len + l.length > PART_CHARS && cur.length) {
        out.push(cur.join('\n'));
        cur = [];
        len = 0;
      }
      cur.push(l);
      len += l.length + 1;
    }
    if (cur.length) out.push(cur.join('\n'));
    return out.slice(0, MAX_PARTS);
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const isLatin = (s) => /^[\p{Script=Latin}\p{N}\s'’-]+$/u.test(s);

  function termRegex(term) {
    // Latin words: whole words only. CJK: plain substring (no spaces between words).
    return isLatin(term)
      ? new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, 'giu')
      : new RegExp(escapeRe(term), 'gu');
  }

  // "Jimmy, the dishes can wait." / "Thanks, Jimmy." -> Jimmy is a person
  function isVocative(term, text) {
    const t = escapeRe(term);
    return new RegExp(`(^|[\\n.!?]\\s*-?\\s*)${t}\\s*,|,\\s*${t}\\s*[.!?]`, 'mu').test(text);
  }

  // Keep only safe, useful rewrites
  // Keep only safe, useful rewrites. Rejected ones (with the reason) go into `rejected` for diagnostics.
  function validate(terms, text, people = [], rejected = []) {
    const names = new Set(people.flatMap((p) => String(p).toLowerCase().split(/\s+/)));
    const seen = new Set();
    const out = [];
    for (const t of terms || []) {
      const term = String(t.term || '').trim();
      const rewrite = String(t.rewrite || '').trim();
      const key = term.toLowerCase();
      const kind = ['jargon', 'phrase', 'product'].includes(t.kind) ? t.kind : 'sense';
      const why = (() => {
        if (!term || !rewrite) return 'empty';
        if (seen.has(key)) return 'duplicate';
        const keepsWord = kind === 'sense' || kind === 'product';
        const minConf = kind === 'sense' ? MIN_CONFIDENCE : kind === 'product' ? MIN_CONFIDENCE_PRODUCT : MIN_CONFIDENCE_JARGON;
        if (!(Number(t.confidence) >= minConf)) return `confidence below ${minConf}`;
        if (term.length > (kind === 'phrase' ? 80 : 40)) return 'term too long';
        if (rewrite.length > (kind === 'jargon' ? 60 : term.length + 40)) return 'rewrite too long';
        if (rewrite.toLowerCase() === key) return 'rewrite is the same';
        if (keepsWord && !rewrite.toLowerCase().includes(key)) return 'rewrite drops the original word';
        if (kind === 'phrase' && !/\s/.test(term)) return 'phrase is a single word';
        if (kind === 'product' && rewrite.split(/\s+/).length - term.split(/\s+/).length > 3) return 'too many words added';
        const hits = text.match(termRegex(term)) || [];
        if (!hits.length) return 'not found in the subtitles';
        if (term.split(/\s+/).some((w) => names.has(w.toLowerCase()))) return "a person's name";
        if (/^\p{Lu}/u.test(term) && isVocative(term, text)) return 'used to address someone (a name)';
        if (kind !== 'product' && !/\s/.test(term) && isLatin(term) && hits.every((h) => /^\p{Lu}/u.test(h)) && !/^\p{Lu}+$/u.test(term))
          return 'looks like a name';
        return '';
      })();
      if (why) {
        rejected.push({ term, kind, rewrite, confidence: t.confidence, reason: why });
        continue;
      }
      seen.add(key);
      out.push({ term, rewrite, kind });
    }
    return out.sort((a, b) => b.term.length - a.term.length);
  }

  // Read the whole episode, part by part, in the background; returns { setting, rewrites } or null
  async function analyze(lines, source, title = '') {
    const lang = base(source);
    state.status = 'reading';
    state.progress = 0;
    // each reading keeps its own report and publishes it, so two readings can't clash
    const rep = { lines: lines.length, soundLines: lines.filter((l) => l.startsWith('[Sound: ')).length, parts: 0, failedParts: [], scenes: [] };
    const publish = () => {
      for (const k of Object.keys(report)) delete report[k];
      Object.assign(report, rep);
    };
    publish();
    let base_;
    try {
      base_ = await self.LanguageModel.create({
        ...opts(lang),
        initialPrompts: [{ role: 'system', content: SYSTEM }]
      });
      const chunks = parts(lines);
      rep.parts = chunks.length;
      const best = new Map(); // term -> highest-confidence entry
      let setting = '';
      const people = [];
      for (let i = 0; i < chunks.length; i++) {
        // fresh context for each part, so earlier parts don't fill up the model's memory
        const session = base_.clone ? await base_.clone() : base_;
        try {
          const prompt =
            (title ? `Title: ${title}\n` : '') +
            (setting ? `Setting: ${setting}\n` : '') +
            `Part ${i + 1} of ${chunks.length}. Subtitles:\n${chunks[i]}`;
          let data;
          try {
            data = JSON.parse(await session.prompt(prompt, { responseConstraint: SCHEMA }));
          } catch (err) {
            // format constraint not accepted, or output cut off: ask again for plain JSON
            rep.failedParts.push({ part: i + 1, retried: true, error: String(err?.name || '') + ': ' + String(err?.message || err).slice(0, 200) });
            const raw = await (base_.clone ? await base_.clone() : base_).prompt(
              prompt + '\n\nReply with only a JSON object with the keys setting, people, scenes and terms ' +
                '(each term: term, kind, rewrite, confidence). No other text.'
            );
            data = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
          }
          if (!setting) setting = String(data.setting || '').slice(0, 160);
          rep.scenes.push(...(data.scenes || []).map((x) => `${i + 1}: ${x}`));
          people.push(...(data.people || []));
          for (const t of data.terms || []) {
            const k = String(t.term || '').trim().toLowerCase();
            if (k && !(Number(best.get(k)?.confidence) >= Number(t.confidence))) best.set(k, t);
          }
        } catch (err) {
          rep.failedParts.push({ part: i + 1, error: String(err?.name || '') + ': ' + String(err?.message || err).slice(0, 200) });
        } finally {
          if (session !== base_) session.destroy?.();
        }
        state.progress = Math.round(((i + 1) / chunks.length) * 100);
        publish();
      }
      const rejected = [];
      const rewrites = validate([...best.values()], lines.join('\n'), people, rejected);
      Object.assign(rep, { setting, people: [...new Set(people)], accepted: rewrites, rejected });
      publish();
      state.status = 'ready';
      state.setting = setting;
      state.terms = rewrites.length;
      return { setting, rewrites };
    } catch (err) {
      state.status = 'error';
      rep.error = String(err?.name || '') + ': ' + String(err?.message || err).slice(0, 200);
      publish();
      return null;
    } finally {
      base_?.destroy?.();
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
    report,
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

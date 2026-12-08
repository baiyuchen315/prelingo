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
  const MIN_CONFIDENCE_PRODUCT = 0.75; // keeps the name, so low risk; people and places are filtered separately

  const report = {}; // what the last reading found, for "Copy diagnostics"
  // status: idle | ready | needs-click | downloading | reading | unsupported | unsupported-lang | error
  const state = { status: hasApi ? 'idle' : 'unsupported', progress: 0, setting: '', terms: 0 };
  let onReady = () => {};
  let armed = false;
  let downloading = null;

  const langBase = (code) => String(code || '').toLowerCase().split(/[-_]/)[0];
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
    'kind "jargon": a rare specialist term (legal, medical, police, finance, technical, military, slang) that a general translator ' +
    'would likely get WRONG. The rewrite is a short plain phrase with the same meaning: "divertee" -> "defendant in the diversion program". ' +
    'Do NOT list common terms that translators already handle well, such as "jail time", "misdemeanor", "felony", "plea", ' +
    '"statute of limitations", "fine", "Your Honor". ' +
    'kind "phrase": an idiom or everyday expression in one line that a literal translation would get wrong. Copy the phrase EXACTLY ' +
    'as it appears in the line, and rewrite it in plain words: "the least I can do is the dishes" -> "the least I can do is wash the dishes", ' +
    '"break a leg" -> "good luck". ' +
    'kind "product": the name of a drink, food, dish, product, brand or company that viewers may not recognize. The rewrite KEEPS ' +
    'the name and adds what it is in 1-3 words: "Calvados" -> "Calvados apple brandy", "Cinnabon" -> "Cinnabon bakery". ' +
    'Rules for every rewrite: prefer keeping the original word and adding a clarifier ("mule" -> "drug mule") over replacing it; ' +
    'the rewrite must drop into the sentence in place of the term and leave it grammatical (same part of speech, no repeated words); ' +
    'write it in lowercase unless it starts with a name. ' +
    'Never list people\'s names or place names. Never list anything already clear. Only list terms you are confident about, ' +
    'with a confidence from 0 to 1. At most 10 terms. Keep every note short.';

  const SCHEMA = {
    type: 'object',
    properties: {
      setting: { type: 'string' },
      people: { type: 'array', items: { type: 'string' }, maxItems: 12 },
      scenes: { type: 'array', items: { type: 'string' }, maxItems: 4 },
      terms: {
        type: 'array',
        maxItems: 10,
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
    const lang = langBase(source);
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

  // Obvious grammar damage a rewrite would cause in the lines it touches
  const GRAMMAR = [
    [/\b(\w+)\s+\1\b/i, 'repeats a word'],
    [/\b(a|an|the|my|your|his|her|its|our|their|this|that|some|any|no)\s+(a|an|the|my|your|his|her|its|our|their|in|on|at|to|of|for|with|from)\b/i, 'two determiners in a row'],
    [/\ban\s+[bcdfgjklmnpqrstvwxz]/i, '"an" before a consonant'],
    [/\ba\s+[aeio]\w/i, '"a" before a vowel']
  ];
  const count = (re, s) => (s.match(new RegExp(re.source, 'gi')) || []).length;
  function breaksGrammar(r, text) {
    let n = 0;
    for (const line of text.split('\n')) {
      if (line.startsWith('[Sound: ')) continue;
      const after = apply(line, [r]);
      if (after === line) continue;
      for (const [re, why] of GRAMMAR) if (count(re, after) > count(re, line)) return 'grammar: ' + why;
      if (++n >= 20) break;
    }
    return '';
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
        const broken = breaksGrammar({ term, rewrite }, text);
        if (broken) return broken;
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
    const lang = langBase(source);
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
        state.progress = Math.min(95, Math.round(((i + 1) / chunks.length) * 100));
        publish();
      }
      const rejected = [];
      rep.rejected = rejected;
      const valid = validate([...best.values()], lines.join('\n'), people, rejected);
      const rewrites = valid;
      Object.assign(rep, { setting, people: [...new Set(people)], accepted: rewrites });
      publish();
      state.status = 'ready';
      state.progress = 100;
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

  // Compare two back-translations of the same line: which keeps the original meaning better?
  // (Checking meaning in English is something the small model does well; judging a translator is not.)
  const JUDGE =
    'You compare machine translations. For each item you get an original English subtitle line, and two versions of its ' +
    'translation, each translated back into English: A (from the original line) and B (from a reworded line). ' +
    'Decide which back-translation keeps the meaning of the ORIGINAL line, as said in this scene, better. ' +
    'Answer "A", "B", or "same" if neither is clearly better.';
  const JUDGE_SCHEMA = {
    type: 'object',
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'number' }, better: { type: 'string', enum: ['A', 'B', 'same'] } },
          required: ['id', 'better']
        }
      }
    },
    required: ['verdicts']
  };

  // items: [{ id, original, backA, backB }] -> Map(id -> 'A' | 'B' | 'same')
  async function judge(items, source, setting = '') {
    const out = new Map();
    let base;
    try {
      base = await self.LanguageModel.create({ ...opts(langBase(source)), initialPrompts: [{ role: 'system', content: JUDGE }] });
      for (let i = 0; i < items.length; i += 10) {
        const batch = items.slice(i, i + 10);
        const text =
          (setting ? `Setting: ${setting}\n\n` : '') +
          batch.map((x) => `Item ${x.id}\noriginal: ${x.original}\nA: ${x.backA}\nB: ${x.backB}`).join('\n\n');
        const session = base.clone ? await base.clone() : base;
        try {
          const r = JSON.parse(await session.prompt(text, { responseConstraint: JUDGE_SCHEMA }));
          for (const v of r.verdicts || []) out.set(Number(v.id), v.better);
        } catch (err) {
          report.judgeError = String(err?.name || '') + ': ' + String(err?.message || err).slice(0, 200);
        } finally {
          if (session !== base) session.destroy?.();
        }
      }
    } catch (err) {
      report.judgeError = String(err?.name || '') + ': ' + String(err?.message || err).slice(0, 200);
    } finally {
      base?.destroy?.();
    }
    return out;
  }

  // Apply the rewrites to one subtitle line
  function apply(line, rewrites) {
    if (!rewrites?.length) return line;
    let out = line;
    for (const { term, rewrite } of rewrites) {
      if (out.toLowerCase().includes(rewrite.toLowerCase())) continue; // already clear / already applied
      out = out.replace(termRegex(term), (m) => {
        if (/^\p{Lu}/u.test(m)) return rewrite.charAt(0).toUpperCase() + rewrite.slice(1);
        // mid-sentence: lowercase the first letter unless it's an acronym or a name kept from the term ("DEA", "Calvados")
        const first = rewrite.split(/\s+/)[0];
        if (/^\p{Lu}{2,}/u.test(first) || term.toLowerCase().startsWith(first.toLowerCase()) && /^\p{Lu}/u.test(term)) return rewrite;
        return rewrite.charAt(0).toLowerCase() + rewrite.slice(1);
      });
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
    judge,
    set onReady(fn) {
      onReady = fn;
    }
  };
})();

if (typeof self !== 'undefined') self.NzsContext = NzsContext;

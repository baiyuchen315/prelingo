(() => {
  const P = NzsSubtitleParser;
  const site = nzsSiteFor(location.hostname);

  let settings = { ...NZS_DEFAULTS };
  let overlay = null;
  let lastText = '';
  let lastTranslation = '';
  let requestId = 0;
  let scheduled = false;
  let errorTimer = null;
  let debounceTimer = null;
  const history = []; // 最近几句原文，给 AI 引擎逐句翻译时当上下文

  // ---------- 整集预翻译 ----------
  const tracks = new Map();      // 字幕文件哈希 -> cues
  const timedByVideo = new Map(); // YouTube：视频 ID -> 最近截到的字幕
  const pre = new Map();         // 规范化原文 -> 译文
  const trackLang = new Map();   // 字幕文件哈希 -> 原文语言
  let sourceLang = 'en';         // 最近一次知道的原文语言（逐句翻译时用）
  const progress = { total: 0, done: 0, failed: 0 };
  let prefetchGen = 0;

  const CHUNK_LINES = 40;
  const CHUNK_CHARS = 1200;
  const CONCURRENCY = 3;
  const STORE_PREFIX = 'nzs-tt-';
  const STORE_INDEX = 'nzs-tt-index';
  const STORE_KEEP = 30;
  const STORE_MIN_CUES = 20; // 分段下载的小字幕文件（如 Disney+）不单独存

  const engineKey = () =>
    `${settings.engine}|${settings.targetLang}|${settings.apiModel}|ctx${settings.contextAware ? 1 : 0}`;

  // ---------- 设置 ----------
  chrome.storage.sync.get(NZS_DEFAULTS).then((s) => {
    settings = { ...NZS_DEFAULTS, ...s };
    applyGlobalClasses();
    schedule();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    const before = engineKey();
    for (const [k, { newValue }] of Object.entries(changes)) settings[k] = newValue;
    applyGlobalClasses();
    if (engineKey() !== before) restartPrefetch(); // 换了引擎/语言/模型，整集重新翻译
    lastText = '';
    schedule();
  });

  function applyGlobalClasses() {
    document.documentElement.classList.toggle(
      'nzs-hide-original',
      Boolean(settings.enabled && settings.hideOriginal)
    );
  }

  // ---------- 接收 page-hook.js 截到的字幕文件 ----------
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== 'nzs-subtitle-file') return;
    onSubtitleFile(e.data.text, e.data.url);
  });

  // 诊断信息（弹窗里“复制诊断信息”）
  const diag = { tracks: {}, cc: 'no closed-caption track seen', refined: [] };

  // Netflix 听障字幕（[CC]）：只用来理解场景，不显示
  const sceneCC = new Map(); // movieId -> { pending } | { lang, cues }
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || d?.source !== 'nzs-context-file') return;
    if (d.diag) {
      diag.pageData = d.diag;
      return;
    }
    if (d.pending) sceneCC.set(d.movieId, { pending: Date.now() });
    else if (d.failed) {
      sceneCC.delete(d.movieId);
      diag.cc = 'closed-caption track found but download failed';
    }
    else {
      try {
        sceneCC.set(d.movieId, { lang: d.lang, cues: P.parse(d.text, d.url) });
        diag.cc = `closed captions loaded for ${d.movieId} (${d.lang})`;
      } catch {
        sceneCC.delete(d.movieId);
      }
    }
  });
  window.postMessage({ source: 'nzs-ready' }, '*'); // 让 page-hook 补发之前截到的文件

  function videoIdFromUrl(url) {
    try {
      return new URL(url, location.href).searchParams.get('v') || '';
    } catch {
      return '';
    }
  }

  async function onSubtitleFile(text, url) {
    const cues = P.parse(text, url);
    if (!cues.length) return;
    const id = P.hash(cues.map((c) => c.text).join('\n'));

    // Source language: from the file if it says, otherwise detect (needed by the offline engine)
    let lang = P.langOf(text, url);
    if (!lang && settings.engine === 'local' && !tracks.has(id)) {
      lang = await NzsLocal.detect(cues.slice(0, 30).map((c) => c.text).join(' '));
    }
    if (lang) sourceLang = lang;

    if (site.timed) {
      const vid = videoIdFromUrl(url) || site.videoId();
      if (vid) timedByVideo.set(vid, cues); // 最近一次截到的就是当前选中的字幕语言
      lastText = '';
      schedule();
    }

    if (tracks.has(id)) return;
    tracks.set(id, cues);
    trackLang.set(id, lang || sourceLang);
    prefetchTrack(id, cues, prefetchGen);
  }

  function restartPrefetch() {
    prefetchGen++;
    pre.clear();
    progress.total = progress.done = progress.failed = progress.stopgap = 0;
    for (const [id, cues] of tracks) prefetchTrack(id, cues, prefetchGen);
  }

  async function loadStored(key) {
    try {
      const got = await chrome.storage.local.get(key);
      return got[key] || null;
    } catch {
      return null;
    }
  }

  async function saveStored(key, map) {
    try {
      const { [STORE_INDEX]: index = [] } = await chrome.storage.local.get(STORE_INDEX);
      const next = index.filter((k) => k !== key);
      next.push(key);
      const drop = next.splice(0, Math.max(0, next.length - STORE_KEEP));
      if (drop.length) await chrome.storage.local.remove(drop);
      await chrome.storage.local.set({ [key]: map, [STORE_INDEX]: next });
    } catch {
      /* 存储失败不影响播放 */
    }
  }

  // 从当前播放位置开始翻译，先翻接下来要看到的
  function orderFromNow(cues) {
    const t = mainVideo()?.currentTime || 0;
    const i = Math.max(0, cues.findIndex((c) => c.begin >= t - 5));
    return cues.slice(i).concat(cues.slice(0, i));
  }

  function makeChunks(lines, maxLines = CHUNK_LINES, maxChars = CHUNK_CHARS) {
    const chunks = [];
    let cur = [];
    let chars = 0;
    for (const l of lines) {
      if (cur.length && (cur.length >= maxLines || chars + l.length > maxChars)) {
        chunks.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(l);
      chars += l.length;
    }
    if (cur.length) chunks.push(cur);
    return chunks;
  }

  // ---------- 翻译：离线引擎优先，不行时交给后台（Google / AI） ----------
  async function translateLines(lines, src, brief) {
    if (settings.engine === 'local') {
      const tr = await NzsLocal.get(src, settings.targetLang);
      if (tr) {
        const out = await NzsLocal.translateLines(tr, lines);
        if (out.every(Boolean)) return { ok: true, translations: out, local: true };
      }
      // 模型还没就绪 / 不支持这对语言：这次先用 Google
      try {
        const r = await chrome.runtime.sendMessage({ type: 'nzs-translate-batch', lines, engine: 'google' });
        return { ...r, local: false };
      } catch {
        return { ok: false };
      }
    }
    try {
      return await chrome.runtime.sendMessage({ type: 'nzs-translate-batch', lines, brief });
    } catch {
      return { ok: false };
    }
  }

  async function translateOne(original, context, src) {
    // same story context as the pre-translation
    const text = settings.engine === 'llm' ? original : NzsContext.apply(original, activeRewrites);
    if (settings.engine === 'local') {
      const tr = await NzsLocal.get(src, settings.targetLang);
      if (tr) {
        const [out] = await NzsLocal.translateLines(tr, [text]);
        if (out) return { ok: true, translation: out };
      }
      return chrome.runtime.sendMessage({ type: 'nzs-translate', text, context, engine: 'google' });
    }
    return chrome.runtime.sendMessage({ type: 'nzs-translate', text, context, brief: activeBrief });
  }

  // ---------- 理解剧情（翻译前先通读整集） ----------
  // 离线 / Google：本地大模型列出有歧义的词并给出更明确的原文说法（cartel -> drug cartel）
  // AI 引擎：让 AI 先读整集，整理剧情背景和人名术语表，翻译时一起带上
  const understood = new Map(); // 字幕哈希|目标语言 -> { rewrites } 或 { brief }
  let activeRewrites = [];
  let activeBrief = null;
  const briefState = { status: 'idle', terms: 0, setting: '' };

  function pageTitle() {
    const t = document.title
      .replace(/^\(\d+\)\s*/, '')
      .replace(/\s*[-|–]\s*(YouTube|Netflix|Prime Video|Disney\+|Udemy|Coursera|Vimeo)\b.*$/i, '')
      .trim();
    return /^(netflix|youtube|prime video|disney\+|udemy|coursera|vimeo)?$/i.test(t) ? '' : t;
  }

  // 把听障字幕里的声音描述按时间插进台词里："[Sound: dishes clattering]"
  async function withSceneClues(cues, src) {
    const plain = cues.map((c) => c.text);
    const id = location.pathname.match(/\/watch\/(\d+)/)?.[1] || '';
    let cc = sceneCC.get(id) || (sceneCC.size === 1 ? [...sceneCC.values()][0] : null);
    // 正在下载：最多等 4 秒
    for (let i = 0; cc?.pending && Date.now() - cc.pending < 4000 && i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      cc = sceneCC.get(id) || (sceneCC.size === 1 ? [...sceneCC.values()][0] : null);
    }
    if (!cc?.cues?.length) {
      diag.ccUsed = cc?.pending ? 'not used: still downloading after 4 s' : 'not used: none for this video';
      return plain;
    }
    const base = (x) => String(x || '').toLowerCase().split(/[-_]/)[0];
    if (base(cc.lang) !== base(src)) {
      diag.ccUsed = `not used: captions are ${cc.lang}, subtitles are ${src}`;
      return plain;
    }
    const items = cues.map((c) => ({ t: c.begin, text: c.text }));
    let last = '';
    for (const c of cc.cues) {
      const sounds = [...c.text.matchAll(/\[([^\]\n]{2,60})\]|\(([^)\n]{2,60})\)/g)]
        .map((m) => (m[1] || m[2]).trim())
        .filter((x) => !/^[\p{Lu}\s.'-]+$/u.test(x) || x.split(/\s+/).length > 2); // skip speaker labels like [JIMMY]
      for (const snd of sounds) {
        if (snd.toLowerCase() === last) continue;
        last = snd.toLowerCase();
        items.push({ t: c.begin - 0.001, text: `[Sound: ${snd}]` });
      }
    }
    items.sort((a, b) => a.t - b.t);
    diag.ccUsed = `used: ${items.length - cues.length} sound descriptions merged`;
    return items.map((x) => x.text);
  }

  // 回译检验：换词的修改（术语、习惯说法）要让译文更贴近原意才保留。
  // 原句和改后的句子都翻译过去再翻回来，让本地 AI 比较哪个回译更接近原意。
  async function verifyRewrites(rewrites, lines, src, setting) {
    const rep = NzsContext.report;
    const safe = rewrites.filter((r) => r.kind === 'sense' || r.kind === 'product'); // 保留原词，风险小
    const risky = rewrites.filter((r) => r.kind === 'jargon' || r.kind === 'phrase');
    rep.verified = [];
    if (!risky.length) return rewrites;
    NzsContext.state.status = 'checking';
    const reject = (r, why) => (rep.rejected = rep.rejected || []).push({ term: r.term, kind: r.kind, rewrite: r.rewrite, reason: why });
    const back = await backTranslator(src);
    if (!back) {
      risky.forEach((r) => reject(r, 'not verified: no translator back to ' + src));
      return finish(safe);
    }
    // 每处修改取最多 2 句例句
    const items = [];
    risky.forEach((r, ri) => {
      for (const l of lines) {
        if (items.filter((x) => x.ri === ri).length >= 2) break;
        const after = NzsContext.apply(l, [r]);
        if (after !== l) items.push({ id: items.length + 1, ri, original: l.replace(/\n/g, ' '), after: after.replace(/\n/g, ' ') });
      }
    });
    try {
      const fwd = await translateLines([...items.map((x) => x.original), ...items.map((x) => x.after)], src);
      if (!fwd?.ok) throw new Error('forward translation failed');
      const backs = await back(fwd.translations);
      if (!backs) throw new Error('back translation failed');
      items.forEach((x, i) => {
        x.backA = backs[i];
        x.backB = backs[i + items.length];
      });
      const verdicts = await NzsContext.judge(items, src, setting);
      const kept = risky.filter((r, ri) => {
        const mine = items.filter((x) => x.ri === ri);
        const ok = mine.length && mine.every((x) => verdicts.get(x.id) === 'B');
        for (const x of mine) rep.verified.push({ term: r.term, original: x.original, backA: x.backA, backB: x.backB, better: verdicts.get(x.id) || '?' });
        if (!ok) reject(r, 'back-translation: no better than the original');
        return ok;
      });
      return finish([...safe, ...kept]);
    } catch (err) {
      rep.verifyError = String(err?.message || err);
      risky.forEach((r) => reject(r, 'not verified: ' + rep.verifyError));
      return finish(safe);
    }
    function finish(list) {
      rep.accepted = list;
      NzsContext.state.status = 'ready';
      NzsContext.state.terms = list.length;
      return list;
    }
  }

  // 把译文翻回原文语言：Google / AI 引擎用 Google；离线引擎只用本机已有的反向模型，没有就不检验（不偷偷联网）
  async function backTranslator(src) {
    if (settings.engine === 'local') {
      const from = NzsLocal.norm(settings.targetLang);
      const to = NzsLocal.norm(src);
      try {
        if (typeof Translator === 'undefined') return null;
        if ((await Translator.availability({ sourceLanguage: from, targetLanguage: to })) !== 'available') return null;
        const tr = await Translator.create({ sourceLanguage: from, targetLanguage: to });
        return (lines) => NzsLocal.translateLines(tr, lines);
      } catch {
        return null;
      }
    }
    return async (lines) => {
      try {
        const r = await chrome.runtime.sendMessage({ type: 'nzs-translate-batch', lines, engine: 'google', target: src });
        return r?.ok ? r.translations : null;
      } catch {
        return null;
      }
    };
  }

  // 返回 { rewrites, brief }；本地模型还在等点击/下载时返回 null
  async function understand(id, cues, src) {
    const key = id + '|' + (settings.engine === 'llm' ? settings.targetLang + '|' + settings.apiModel : '');
    if (understood.has(key)) return understood.get(key);
    // already being read (e.g. translation restarted meanwhile): wait for that reading
    if (inFlight.has(key)) return inFlight.get(key);
    const p = understandNow(id, cues, src, key);
    inFlight.set(key, p);
    try {
      return await p;
    } finally {
      inFlight.delete(key);
    }
  }
  const inFlight = new Map();

  async function understandNow(id, cues, src, key) {
    const texts = await withSceneClues(cues, src);
    let u = {};

    if (settings.engine === 'llm') {
      briefState.status = 'reading';
      try {
        const r = await chrome.runtime.sendMessage({ type: 'nzs-brief', lines: texts, title: pageTitle() });
        if (r?.ok) {
          u = { brief: r.brief };
          briefState.status = 'ready';
          briefState.terms = r.brief.glossary.length;
          briefState.setting = r.brief.setting;
        } else briefState.status = 'error';
      } catch {
        briefState.status = 'error';
      }
    } else {
      if (!(await NzsContext.ensure(src))) {
        if (['needs-click', 'downloading'].includes(NzsContext.state.status)) return null;
        understood.set(key, u); // 不支持：照常翻译
        return u;
      }
      const r = await NzsContext.analyze(texts, src, pageTitle());
      if (r) u = { rewrites: await verifyRewrites(r.rewrites, cues.map((c) => c.text), src, r.setting) };
    }
    understood.set(key, u);
    if (u.rewrites) activeRewrites = u.rewrites;
    if (u.brief) activeBrief = u.brief;
    if (u.brief) toast(t('toastBrief', { n: u.brief.glossary.length }));
    else if (u.rewrites) toast(u.rewrites.length ? t('toastCtx', { n: u.rewrites.length }) : t('toastCtxNone'));
    return u;
  }

  // Small see-through note in the video's top-right corner; fades out by itself
  let toastEl = null;
  let toastTimer = 0;
  function toast(text) {
    const video = mainVideo();
    if (!video || !text) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'nzs-toast';
      toastEl.style.cssText =
        'position:fixed;z-index:2147483647;pointer-events:none;max-width:320px;padding:7px 12px;' +
        'border-radius:8px;background:rgba(20,20,20,.55);color:#fff;font:500 13px/1.4 system-ui,sans-serif;' +
        'backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:0;transition:opacity .4s;';
    }
    const fs = document.fullscreenElement;
    const parent = fs ? fs.shadowRoot || fs : document.body;
    if (toastEl.parentNode !== parent) parent.appendChild(toastEl);
    const r = video.getBoundingClientRect();
    toastEl.style.top = Math.max(8, r.top + 16) + 'px';
    toastEl.style.right = Math.max(8, window.innerWidth - r.right + 16) + 'px';
    toastEl.textContent = text;
    requestAnimationFrame(() => (toastEl.style.opacity = '1'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.style.opacity = '0'), 4500);
  }

  // 离线模型刚就绪：之前用 Google 临时翻的，整集改用离线重新翻
  NzsLocal.onReady = () => {
    if (settings.engine === 'local' && tracks.size) restartPrefetch();
    lastText = '';
    schedule();
  };
  // 本地 AI 读完整集后，只重翻含有歧义词的句子。返回 false 表示模型还没就绪
  async function refineTrack(id, cues, src, gen, lines, refined = new Map()) {
    const u = await understand(id, cues, src);
    if (gen !== prefetchGen) return true;
    if (u === null) return false;
    const todo = (lines || cues.map((c) => c.text)).filter(
      (l) => NzsContext.apply(l, u.rewrites) !== l && !refined.has(P.normalize(l))
    );
    for (const chunk of makeChunks(todo)) {
      const resp = await translateLines(chunk.map((l) => NzsContext.apply(l, u.rewrites)), src);
      if (gen !== prefetchGen) return true;
      if (!resp?.ok) continue;
      chunk.forEach((l, i) => {
        const tr = resp.translations[i];
        if (!tr) return;
        const n = P.normalize(l);
        if (diag.refined.length < 40) diag.refined.push({ track: id, original: l, sentAs: NzsContext.apply(l, u.rewrites), translation: tr });
        refined.set(n, tr);
        pre.set(n, tr);
      });
      lastText = '';
      schedule();
    }
    return true;
  }

  // 本地 AI 刚下载好：读一遍剧情，只改受影响的句子，并更新已存的整集译文
  NzsContext.onReady = async () => {
    if (!settings.contextAware || settings.engine === 'llm') return;
    const gen = prefetchGen;
    for (const [id, cues] of tracks) {
      const refined = new Map();
      if (!(await refineTrack(id, cues, trackLang.get(id) || sourceLang, gen, null, refined))) continue;
      if (gen !== prefetchGen || cues.length < STORE_MIN_CUES) continue;
      const result = {};
      for (const c of cues) {
        const n = P.normalize(c.text);
        if (pre.has(n)) result[n] = pre.get(n);
      }
      if (Object.keys(result).length) saveStored(STORE_PREFIX + P.hash(engineKey() + '|' + id), result);
    }
  };

  async function prefetchTrack(id, cues, gen) {
    const src = trackLang.get(id) || sourceLang;
    if (sameLang(src)) return;
    const storeKey = STORE_PREFIX + P.hash(engineKey() + '|' + id);
    const persist = cues.length >= STORE_MIN_CUES;

    // 去重：同一句只翻一次
    const seen = new Set();
    const lines = [];
    for (const c of orderFromNow(cues)) {
      const n = P.normalize(c.text);
      if (!n || seen.has(n) || pre.has(n)) continue;
      seen.add(n);
      lines.push(c.text);
    }
    if (!lines.length) return;
    progress.total += lines.length;

    // 以前看过：直接用存下来的译文
    const stored = persist ? await loadStored(storeKey) : null;
    if (gen !== prefetchGen) return;
    diag.tracks[id] = { cues: cues.length, lang: src, fromSavedTranslation: !!stored, storeKey };
    if (stored) {
      for (const [n, t] of Object.entries(stored)) pre.set(n, t);
      progress.done += lines.length;
      schedule();
      return;
    }

    // AI 引擎：先让 AI 通读整集拿到术语表（只多一次请求）
    let brief = null;
    let usedFallback = false;
    if (settings.engine === 'llm') { // AI 引擎总是先通读整集整理术语表（实验性开关只管本地 AI）
      brief = (await understand(id, cues, src))?.brief || null;
      if (gen !== prefetchGen) return;
    }
    // 离线 / Google：本地 AI 理解剧情和翻译同时进行，不耽误播放；理解完再改掉受影响的那几句
    const refined = new Map();
    const refining =
      settings.contextAware && settings.engine !== 'llm' ? refineTrack(id, cues, src, gen, lines, refined) : null;
    const result = {};
    // AI 引擎：每次多送一些、少发几次请求（免费额度按每分钟请求数限流）
    const ai = settings.engine === 'llm';
    const chunks = ai ? makeChunks(lines, 40, 1800) : makeChunks(lines);
    const retryLater = []; // 失败的批次：整集跑完后再补翻一轮
    let next = 0;
    let failed = 0;

    async function worker() {
      while (next < chunks.length) {
        if (gen !== prefetchGen) return;
        const chunk = chunks[next++];
        const resp = await translateLines(chunk, src, brief);
        if (gen !== prefetchGen) return;
        if (resp?.local === false) usedFallback = true;
        if (resp?.ok) {
          chunk.forEach((text, i) => {
            const t = resp.translations[i];
            if (!t) return;
            const n = P.normalize(text);
            if (refined.has(n)) return; // 已经按剧情重翻过
            pre.set(n, t);
            result[n] = t;
          });
          progress.done += chunk.length;
        } else {
          progress.failed += chunk.length;
          failed += chunk.length;
          retryLater.push(chunk);
          diag.lastError = { message: String(resp?.error || 'translation request failed').slice(0, 300), at: new Date().toISOString() };
          // AI 暂时不可用：先用 Google 顶上（本机模型除外，不把字幕发到网上），之后再用 AI 补翻
          if (ai && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(settings.apiBaseUrl)) {
            try {
              const g = await chrome.runtime.sendMessage({ type: 'nzs-translate-batch', lines: chunk, engine: 'google' });
              if (g?.ok) {
                chunk.forEach((text, i) => g.translations[i] && pre.set(P.normalize(text), g.translations[i]));
                progress.stopgap = (progress.stopgap || 0) + chunk.length;
              }
            } catch {
              /* ignore */
            }
          }
        }
        schedule(); // 当前这句可能刚好翻好了
      }
    }

    await Promise.all(Array.from({ length: ai ? 2 : CONCURRENCY }, worker));
    // 补翻：等几秒再把失败的批次重翻一次
    if (retryLater.length && gen === prefetchGen) {
      await new Promise((r) => setTimeout(r, 5000));
      for (const chunk of retryLater) {
        if (gen !== prefetchGen) return;
        const resp = await translateLines(chunk, src, brief);
        if (!resp?.ok) continue;
        chunk.forEach((text, i) => {
          const tr = resp.translations[i];
          if (!tr) return;
          const n = P.normalize(text);
          pre.set(n, tr);
          result[n] = tr;
        });
        progress.failed -= chunk.length;
        progress.done += chunk.length;
        failed -= chunk.length;
        if (progress.stopgap) progress.stopgap = Math.max(0, progress.stopgap - chunk.length);
        schedule();
      }
    }
    if (refining && !(await refining)) usedFallback = true; // 本地 AI 还没好：先不存，好了再改
    for (const [n, t] of refined) result[n] = t;
    // 用了 Google 临时代替的不存：下次模型就绪后重新离线翻译
    if (persist && gen === prefetchGen && failed === 0 && !usedFallback) saveStored(storeKey, result);
  }

  // 在预翻译表里查当前字幕
  function lookup(text, parts) {
    const whole = pre.get(P.normalize(text));
    if (whole) return whole;
    // 两个人同时说话时，画面上会同时出现两条字幕
    if (parts.length > 1) {
      const each = parts.map((p) => pre.get(P.normalize(p)));
      if (each.every(Boolean)) return each.join('\n');
    }
    return null;
  }

  // ---------- 弹窗查询进度 ----------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (window !== window.top && !mainVideo()) return false;
    if (msg?.type === 'nzs-diag') {
      buildDiag().then(sendResponse);
      return true;
    }
    if (msg?.type === 'nzs-retranslate') {
      retranslate().then(() => sendResponse({ ok: true }));
      return true;
    }
    return false;
  });

  // 诊断：加上后台 AI 请求的统计
  function diagNow() {
    try {
      return JSON.parse(JSON.stringify({
        version: chrome.runtime.getManifest().version,
        page: location.hostname + location.pathname,
        site: site.name,
        engine: settings.engine,
        targetLang: settings.targetLang,
        contextAware: settings.contextAware,
        sourceLang,
        onDeviceModel: { hasApi: NzsContext.hasApi, ...NzsContext.state },
        ...diag,
        prefetch: { ...progress },
        lastError: diag.lastError || null,
        ai: settings.engine === 'llm'
          ? {
              host: (() => { try { return new URL(settings.apiBaseUrl).host; } catch { return ''; } })(),
              model: settings.apiModel,
              brief: { ...briefState, glossary: activeBrief?.glossary?.slice(0, 40) || [] }
            }
          : undefined,
        reading: NzsContext.report
        }));
    } catch (err) {
      return { error: 'diagnostics failed: ' + String(err?.message || err), version: chrome.runtime.getManifest().version };
    }
  }

  async function buildDiag() {
    const d = diagNow();
    if (settings.engine === 'llm') {
      try {
        d.ai = { ...(d.ai || {}), requests: await chrome.runtime.sendMessage({ type: 'nzs-ai-stats' }) };
      } catch {
        /* background asleep: no stats */
      }
    }
    return d;
  }

  // 重新翻译本集：删掉这一集存下的译文和理解结果，从头再来
  async function retranslate() {
    const keys = [...tracks.keys()].map((id) => STORE_PREFIX + P.hash(engineKey() + '|' + id));
    try {
      await chrome.storage.local.remove(keys);
    } catch {
      /* ignore */
    }
    for (const k of [...understood.keys()]) if (tracks.has(k.split('|')[0])) understood.delete(k);
    activeRewrites = [];
    activeBrief = null;
    diag.refined = [];
    lastText = '';
    restartPrefetch();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'nzs-status') return false;
    if (window !== window.top && !mainVideo()) return false; // 没有视频的 iframe 不回答
    sendResponse({
      site: site.name,
      tracks: tracks.size,
      ...progress,
      engine: settings.engine,
      local: { ...NzsLocal.state, hasApi: NzsLocal.hasApi },
      contextAware: settings.contextAware,
      source: sourceLang,
      sameLang: sameLang(),
      context: settings.engine === 'llm' ? { mode: 'llm', ...briefState } : { mode: 'local', ...NzsContext.state }
    });
    return false;
  });

  // ---------- 查找元素（含 Shadow DOM） ----------
  let shadowRoots = [];
  let shadowScanAt = 0;

  function collectShadowRoots() {
    const now = Date.now();
    if (now - shadowScanAt < 2000) return shadowRoots;
    shadowScanAt = now;
    const found = [];
    const walk = (root) => {
      root.querySelectorAll('*').forEach((el) => {
        if (el.shadowRoot) {
          found.push(el.shadowRoot);
          walk(el.shadowRoot);
        }
      });
    };
    walk(document);
    shadowRoots = found;
    return found;
  }

  function queryAll(selector) {
    if (!selector) return [];
    const out = Array.from(document.querySelectorAll(selector));
    if (site.shadow) collectShadowRoots().forEach((r) => out.push(...r.querySelectorAll(selector)));
    return out;
  }

  function mainVideo() {
    let best = null;
    let bestArea = 0;
    for (const v of site.shadow ? queryAll('video') : document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        best = v;
        bestArea = area;
      }
    }
    return best;
  }

  // ---------- 读取当前字幕 ----------
  function unionRect(elements) {
    let rect = null;
    for (const el of elements) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      rect = rect
        ? { top: Math.min(rect.top, r.top), bottom: Math.max(rect.bottom, r.bottom) }
        : { top: r.top, bottom: r.bottom };
    }
    return rect;
  }

  // 找不到字幕元素时，按视频底部 12% 处放置
  function videoRect() {
    const v = mainVideo();
    if (!v) return null;
    const r = v.getBoundingClientRect();
    if (!r.height) return null;
    const y = r.bottom - r.height * 0.12;
    return { top: y, bottom: y };
  }

  const textOf = (el) => (el.innerText || el.textContent || '').trim();

  function readTimed() {
    if (!site.captionsOn?.() || document.querySelector('.ad-showing')) return { text: '', parts: [], rect: null };
    const cues = timedByVideo.get(site.videoId());
    const v = mainVideo();
    if (!cues || !v) return null;
    const parts = P.activeAt(cues, v.currentTime).map((c) => c.text);
    return {
      text: parts.join('\n'),
      parts,
      rect: unionRect(queryAll(site.parts)) || videoRect()
    };
  }

  function readDom() {
    const els = queryAll(site.parts).filter((el) => textOf(el));
    if (!els.length) return null;
    const parts = els.map(textOf);
    return { text: parts.join('\n'), parts, rect: unionRect(els) || videoRect() };
  }

  // 通用：HTML5 原生字幕轨
  function readTextTracks() {
    const v = mainVideo();
    if (!v) return null;
    for (const track of v.textTracks || []) {
      if (track.mode !== 'showing' && track.mode !== 'hidden') continue;
      const cues = Array.from(track.activeCues || []);
      if (!cues.length) continue;
      const parts = cues.map((c) => (c.text || '').replace(/<[^>]+>/g, '').trim()).filter(Boolean);
      if (parts.length) return { text: parts.join('\n'), parts, rect: videoRect() };
    }
    return null;
  }

  function readSubtitle() {
    if (site.timed) {
      const timed = readTimed();
      if (timed) return timed;
    }
    return readDom() || readTextTracks() || { text: '', parts: [], rect: null };
  }

  // ---------- 叠加层 ----------
  const OVERLAY_STYLE = [
    'position:fixed', 'left:50%', 'transform:translateX(-50%)', 'z-index:2147483647',
    'max-width:82vw', 'padding:2px 10px', 'text-align:center', 'white-space:pre-line',
    'pointer-events:none', 'font-weight:600', 'line-height:1.35',
    // 先用系统界面字体，中日韩、阿拉伯、泰文等再按 lang 属性回落到对应字体
    'font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans","Apple SD Gothic Neo","Noto Sans","Noto Sans CJK SC","Microsoft YaHei",sans-serif',
    'text-shadow:0 0 3px #000,0 0 3px #000,1px 1px 2px #000'
  ].join(';');

  function ensureOverlay() {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'nzs-overlay';
      overlay.style.cssText = OVERLAY_STYLE + ';display:none';
    }
    // 全屏时必须挂在全屏元素里才看得见；全屏元素自带 Shadow DOM 时挂进它的 shadowRoot
    const fs = document.fullscreenElement;
    const host = fs ? fs.shadowRoot || fs : document.body || document.documentElement;
    if (overlay.parentNode !== host) host.appendChild(overlay);
    return overlay;
  }

  function place(el, rect) {
    el.style.top = '';
    el.style.bottom = '';
    const vh = window.innerHeight;
    const offset = Number(settings.offsetY) || 0; // 正数往上，负数往下

    // 水平方向：按视频居中，宽度不超过视频（非全屏时视频不在窗口中间，比如 YouTube 右侧有推荐栏）
    const vr = mainVideo()?.getBoundingClientRect();
    if (vr && vr.width > 0) {
      el.style.left = vr.left + vr.width / 2 + 'px';
      el.style.maxWidth = Math.round(vr.width * 0.92) + 'px';
    } else {
      el.style.left = '50%';
      el.style.maxWidth = '82vw';
    }

    if (!rect) {
      el.style.bottom = `calc(12vh + ${offset}px)`;
      return;
    }
    if (settings.hideOriginal || rect.top === rect.bottom) {
      el.style.bottom = Math.max(vh - rect.bottom + offset, 0) + 'px';
    } else if (settings.position === 'below') {
      el.style.top = Math.max(rect.bottom + 6 - offset, 0) + 'px';
    } else {
      el.style.bottom = Math.max(vh - rect.top + 6 + offset, 0) + 'px';
    }
  }

  function render(text, rect, isError = false) {
    const el = ensureOverlay();
    if (!text) {
      el.style.display = 'none';
      el.textContent = '';
      el.dataset.error = '';
      return;
    }
    el.textContent = text;
    el.lang = isError ? chrome.i18n.getUILanguage() : settings.targetLang; // 让浏览器选对字形（比如中日汉字）
    el.dir = 'auto';                                    // 阿拉伯语、希伯来语从右往左
    el.dataset.error = isError ? '1' : '';
    el.style.fontSize = (isError ? 16 : settings.fontSize) + 'px';
    el.style.color = isError ? '#ff7875' : settings.textColor;
    el.style.opacity = isError ? '0.85' : '1';
    el.style.display = 'block';
    place(el, rect);
  }

  function showError(message, rect) {
    diag.lastError = { message: String(message).slice(0, 300), at: new Date().toISOString() };
    render(t('errPrefix') + ' ' + message, rect, true);
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => {
      if (overlay?.dataset.error) render('', null);
    }, 4000);
  }

  // ---------- 主流程 ----------
  async function translateNow(text, rect) {
    const id = ++requestId;
    const context = history.slice(-4, -1);

    let resp;
    try {
      resp = await translateOne(text, context, sourceLang);
    } catch {
      // 插件刚更新/重载时会出现，刷新页面即可
      if (id === requestId) showError(t('errReload'), rect);
      return;
    }

    if (id !== requestId) return; // 已经换到下一句或预翻译已命中，丢弃

    const current = readSubtitle();
    if (!resp?.ok) {
      showError(resp?.error || t('errUnknown'), current.rect);
      return;
    }
    lastTranslation = resp.translation;
    pre.set(P.normalize(text), resp.translation);
    render(resp.translation, current.rect || rect);
  }

  // 字幕已经是目标语言：不用翻
  const sameLang = (src = sourceLang) => !!src && NzsLocal.norm(src) === NzsLocal.norm(settings.targetLang);

  function update() {
    scheduled = false;

    if (!settings.enabled || sameLang()) {
      if (overlay?.style.display === 'block') render('', null);
      lastText = '';
      return;
    }

    const { text, parts, rect } = readSubtitle();

    if (text === lastText) {
      if (!text) return;
      // 还在等逐句翻译时，预翻译刚好完成：立刻换上
      if (!lastTranslation) {
        const hit = lookup(text, parts);
        if (hit) {
          requestId++;
          clearTimeout(debounceTimer);
          lastTranslation = hit;
          render(hit, rect);
          return;
        }
      }
      // 字幕没变，只跟随位置（进出全屏、控制栏出现等）
      if (lastTranslation && overlay?.style.display === 'block' && !overlay.dataset.error) {
        ensureOverlay();
        place(overlay, rect);
      }
      return;
    }

    lastText = text;
    lastTranslation = '';
    clearTimeout(debounceTimer);

    if (!text) {
      requestId++;
      render('', null);
      return;
    }

    history.push(text);
    if (history.length > 10) history.shift();

    // 1. 预翻译表里有：零延迟
    const hit = lookup(text, parts);
    if (hit) {
      requestId++;
      lastTranslation = hit;
      render(hit, rect);
      return;
    }

    // 2. 没有：逐句实时翻译（逐词滚动的网站等文字稳定后再翻）
    requestId++;
    if (overlay?.style.display === 'block' && !overlay.dataset.error) render('', null);
    if (site.debounceMs) {
      debounceTimer = setTimeout(() => {
        if (lastText === text && !lastTranslation) translateNow(text, rect);
      }, site.debounceMs);
    } else {
      translateNow(text, rect);
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  }

  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true
  });
  // 按时间显示的字幕、Shadow DOM 里的变化，MutationObserver 看不到：定时检查
  setInterval(schedule, 150);

  document.addEventListener('fullscreenchange', () => {
    if (overlay) ensureOverlay();
    schedule();
  });
  window.addEventListener('resize', schedule);
})();

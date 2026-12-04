(() => {
  const P = NzsSubtitleParser;

  let settings = { ...NZS_DEFAULTS };
  let overlay = null;
  let lastText = '';
  let lastTranslation = '';
  let requestId = 0;
  let scheduled = false;
  let errorTimer = null;
  const history = []; // 最近几句原文，给 AI 引擎逐句翻译时当上下文

  // ---------- 整集预翻译 ----------
  const tracks = new Map();      // 字幕文件哈希 -> cues
  const pre = new Map();         // 规范化原文 -> 译文
  const progress = { total: 0, done: 0, failed: 0 };
  let prefetchGen = 0;

  const CHUNK_LINES = 40;
  const CHUNK_CHARS = 1200;
  const CONCURRENCY = 3;
  const STORE_PREFIX = 'nzs-tt-';
  const STORE_INDEX = 'nzs-tt-index';
  const STORE_KEEP = 30;

  const engineKey = () => `${settings.engine}|${settings.targetLang}|${settings.apiModel}`;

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
    onSubtitleFile(e.data.text);
  });
  window.postMessage({ source: 'nzs-ready' }, '*'); // 让 page-hook 补发之前截到的文件

  function onSubtitleFile(text) {
    const cues = P.parse(text);
    if (cues.length < 3) return;
    const id = P.hash(cues.map((c) => c.text).join('\n'));
    if (tracks.has(id)) return;
    tracks.set(id, cues);
    prefetchTrack(id, cues, prefetchGen);
  }

  function restartPrefetch() {
    prefetchGen++;
    pre.clear();
    progress.total = progress.done = progress.failed = 0;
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
    const t = document.querySelector('video')?.currentTime || 0;
    const i = Math.max(0, cues.findIndex((c) => c.begin >= t - 5));
    return cues.slice(i).concat(cues.slice(0, i));
  }

  function makeChunks(lines) {
    const chunks = [];
    let cur = [];
    let chars = 0;
    for (const l of lines) {
      if (cur.length && (cur.length >= CHUNK_LINES || chars + l.length > CHUNK_CHARS)) {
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

  async function prefetchTrack(id, cues, gen) {
    const storeKey = STORE_PREFIX + P.hash(engineKey() + '|' + id);

    // 去重：同一句只翻一次
    const seen = new Set();
    const lines = [];
    for (const c of orderFromNow(cues)) {
      const n = P.normalize(c.text);
      if (!n || seen.has(n) || pre.has(n)) continue;
      seen.add(n);
      lines.push(c.text);
    }
    progress.total += lines.length;

    // 以前看过这一集：直接用存下来的译文
    const stored = await loadStored(storeKey);
    if (gen !== prefetchGen) return;
    if (stored) {
      for (const [n, t] of Object.entries(stored)) pre.set(n, t);
      progress.done += lines.length;
      schedule();
      return;
    }

    const result = {};
    const chunks = makeChunks(lines);
    let next = 0;

    async function worker() {
      while (next < chunks.length) {
        if (gen !== prefetchGen) return;
        const chunk = chunks[next++];
        let resp;
        try {
          resp = await chrome.runtime.sendMessage({ type: 'nzs-translate-batch', lines: chunk });
        } catch {
          resp = null;
        }
        if (gen !== prefetchGen) return;
        if (resp?.ok) {
          chunk.forEach((text, i) => {
            const t = resp.translations[i];
            if (!t) return;
            const n = P.normalize(text);
            pre.set(n, t);
            result[n] = t;
          });
          progress.done += chunk.length;
        } else {
          progress.failed += chunk.length;
        }
        schedule(); // 当前这句可能刚好翻好了
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (gen === prefetchGen && progress.failed === 0) saveStored(storeKey, result);
  }

  // 在预翻译表里查当前画面上的字幕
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
    if (msg?.type !== 'nzs-status') return false;
    sendResponse({ tracks: tracks.size, ...progress });
    return false;
  });

  // ---------- 读取 Netflix 当前字幕 ----------
  function readSubtitle() {
    const root = document.querySelector('.player-timedtext');
    if (!root) return { text: '', parts: [], rect: null };

    const boxes = root.querySelectorAll('.player-timedtext-text-container');
    const parts = [];
    let rect = null;

    boxes.forEach((box) => {
      const t = (box.innerText || box.textContent || '').trim();
      if (!t) return;
      parts.push(t);
      const r = box.getBoundingClientRect();
      if (r.width && r.height) {
        rect = rect
          ? { top: Math.min(rect.top, r.top), bottom: Math.max(rect.bottom, r.bottom) }
          : { top: r.top, bottom: r.bottom };
      }
    });

    return { text: parts.join('\n'), parts, rect };
  }

  // ---------- 叠加层 ----------
  function ensureOverlay() {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'nzs-overlay';
    }
    // 全屏时必须挂在全屏元素里才看得见
    const host = document.fullscreenElement || document.body;
    if (overlay.parentNode !== host) host.appendChild(overlay);
    return overlay;
  }

  function place(el, rect) {
    el.style.top = '';
    el.style.bottom = '';
    const vh = window.innerHeight;

    if (!rect) {
      el.style.bottom = '12vh';
      return;
    }
    if (settings.hideOriginal) {
      el.style.bottom = Math.max(vh - rect.bottom, 0) + 'px';
    } else if (settings.position === 'below') {
      el.style.top = rect.bottom + 6 + 'px';
    } else {
      el.style.bottom = vh - rect.top + 6 + 'px';
    }
  }

  function render(text, rect, isError = false) {
    const el = ensureOverlay();
    if (!text) {
      el.style.display = 'none';
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.classList.toggle('nzs-error', isError);
    el.style.fontSize = settings.fontSize + 'px';
    el.style.color = isError ? '' : settings.textColor;
    el.style.display = 'block';
    place(el, rect);
  }

  function showError(message, rect) {
    render('[翻译失败] ' + message, rect, true);
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => {
      if (overlay?.classList.contains('nzs-error')) render('', null);
    }, 4000);
  }

  // ---------- 主流程 ----------
  async function update() {
    scheduled = false;

    if (!settings.enabled) {
      render('', null);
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
          lastTranslation = hit;
          render(hit, rect);
          return;
        }
      }
      // 字幕没变，只跟随位置（进出全屏、控制栏出现等）
      if (lastTranslation && overlay?.style.display === 'block' && !overlay.classList.contains('nzs-error')) {
        ensureOverlay();
        place(overlay, rect);
      }
      return;
    }

    lastText = text;
    lastTranslation = '';

    if (!text) {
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

    // 2. 没有（还没翻到 / 没截到字幕文件）：逐句实时翻译
    const id = ++requestId;
    const context = history.slice(-4, -1);

    let resp;
    try {
      resp = await chrome.runtime.sendMessage({ type: 'nzs-translate', text, context });
    } catch {
      // 插件刚更新/重载时会出现，刷新页面即可
      if (id === requestId) showError('插件已更新，请刷新页面', rect);
      return;
    }

    if (id !== requestId) return; // 已经换到下一句或预翻译已命中，丢弃

    const current = readSubtitle();
    if (!resp?.ok) {
      showError(resp?.error || '未知错误', current.rect);
      return;
    }
    lastTranslation = resp.translation;
    pre.set(P.normalize(text), resp.translation);
    render(resp.translation, current.rect || rect);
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

  document.addEventListener('fullscreenchange', () => {
    if (overlay) ensureOverlay();
    schedule();
  });
  window.addEventListener('resize', schedule);
})();

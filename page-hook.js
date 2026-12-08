// 运行在页面主环境（MAIN world）。
// Netflix 开启字幕时会一次性下载整集字幕文件（TTML / WebVTT）。
// 这里拦截 XHR 和 fetch 的响应，发现字幕文件就转交给插件的 content script。
(() => {
  if (window.__nzsHooked) return;
  window.__nzsHooked = true;

  const TAG = 'nzs-subtitle-file';
  const MAX_BYTES = 5 * 1024 * 1024;
  const decoder = new TextDecoder('utf-8');

  const clean = (s) => s.replace(/^﻿/, '').trimStart();
  const looksLikeSubtitle = (head) => {
    const s = clean(head);
    return s.startsWith('<?xml') || s.startsWith('<tt') || s.startsWith('WEBVTT');
  };
  // YouTube 的字幕接口：返回 JSON（json3）或 XML（srv3）
  const isTimedTextUrl = (url) => /\/api\/timedtext/.test(String(url || ''));
  const isSubtitle = (text, url) =>
    /<tt[\s>]/.test(text) ||
    clean(text).startsWith('WEBVTT') ||
    (isTimedTextUrl(url) && /"events"|<timedtext/.test(text));

  // 字幕文件可能在插件脚本就绪前就下载完了：先存着，插件就绪时再补发
  const captured = [];

  function post(file) {
    window.postMessage({ source: TAG, text: file.text, url: file.url }, '*');
  }

  function emit(text, url) {
    if (!isSubtitle(text, url)) return;
    const file = { text, url: String(url || '') };
    captured.push(file);
    if (captured.length > 20) captured.shift();
    post(file);
  }

  window.addEventListener('message', (e) => {
    if (e.source === window && e.data?.source === 'nzs-ready') captured.forEach(post);
  });

  function fromBuffer(buf, url) {
    if (!buf || buf.byteLength > MAX_BYTES) return;
    const head = decoder.decode(new Uint8Array(buf, 0, Math.min(256, buf.byteLength)));
    if (looksLikeSubtitle(head) || isTimedTextUrl(url)) emit(decoder.decode(buf), url);
  }

  // ---- Netflix: closed captions as scene clues ----
  // The English [CC] track describes sounds ("[dishes clattering]") that tell what's happening
  // on screen. Netflix sends its playback info encrypted and decodes it in the page with
  // JSON.parse; we read the CC track's address there and download that one file in the
  // background. It's only used to understand scenes, never shown.
  const origFetch = window.fetch;
  const CTX = 'nzs-context-file';
  const ccPosted = [];
  const ccDone = new Set();
  const postCC = (m) => window.postMessage({ source: CTX, ...m }, '*');

  // What we saw, for "Copy diagnostics"
  const hookDiag = { bigJson: 0, withTimedText: 0, manifests: 0, tracks: [], keys: [] };
  const postDiag = () => window.postMessage({ source: CTX, diag: hookDiag }, '*');

  const tracksKey = (o) => Object.keys(o).find((k) => k.toLowerCase() === 'timedtexttracks');
  function findTracks(o, depth = 0) {
    if (!o || typeof o !== 'object' || depth > 5) return null;
    const k = tracksKey(o);
    if (k && Array.isArray(o[k])) return { m: o, list: o[k] };
    for (const v of Object.values(o)) {
      const r = findTracks(v, depth + 1);
      if (r) return r;
    }
    return null;
  }

  function ccUrl(track) {
    const dl = track.ttDownloadables || {};
    const keys = Object.keys(dl).sort((a, b) => /dfxp|imsc|webvtt/.test(b) - /dfxp|imsc|webvtt/.test(a));
    for (const k of keys) {
      const d = dl[k] || {};
      const u = d.urls?.[0]?.url || Object.values(d.downloadUrls || {})[0];
      if (u) return u;
    }
    return '';
  }

  async function onManifest(data) {
    const found = findTracks(data);
    if (!found) {
      if (hookDiag.keys.length < 5) hookDiag.keys.push(Object.keys(data || {}).slice(0, 12).join(','));
      postDiag();
      return;
    }
    const { m, list } = found;
    hookDiag.manifests++;
    hookDiag.tracks = list.slice(0, 20).map((t) =>
      [t?.language, t?.languageDescription, t?.rawTrackType, t?.isForcedNarrative ? 'forced' : '', t?.isNoneTrack ? 'none' : '',
        Object.keys(t?.ttDownloadables || {}).join('/')].filter(Boolean).join(' | ')
    );
    postDiag();
    const movieId = String(m.movieId || m.viewableId || '');
    const cc = list.filter(
      (t) =>
        t && !t.isNoneTrack && !t.isForcedNarrative &&
        (t.rawTrackType === 'closedcaptions' || /\[CC\]|SDH/i.test(t.languageDescription || ''))
    );
    const track = cc.find((t) => /^en\b/i.test(t.language || '')) || cc[0];
    const url = track && ccUrl(track);
    hookDiag.picked = track ? `${track.language} | ${track.languageDescription} | ${url ? 'has address' : 'no address'}` : 'no CC track in list';
    postDiag();
    if (!url || ccDone.has(movieId + url)) return;
    ccDone.add(movieId + url);
    postCC({ pending: true, movieId });
    try {
      const text = await origFetch(url).then((r) => r.text()); // not through our own fetch hook
      if (!isSubtitle(text, url)) throw new Error('not a subtitle');
      const msg = { movieId, lang: track.language || '', text, url };
      ccPosted.push(msg);
      if (ccPosted.length > 3) ccPosted.shift();
      postCC(msg);
    } catch {
      postCC({ failed: true, movieId });
    }
  }

  if (/(^|\.)netflix\.com$/.test(location.hostname)) {
    const origParse = JSON.parse;
    JSON.parse = function (text, reviver) {
      const out = origParse.call(this, text, reviver);
      try {
        if (typeof text === 'string' && text.length > 5000) {
          hookDiag.bigJson++;
          if (/timedtexttracks/i.test(text)) {
            hookDiag.withTimedText++;
            onManifest(out);
          }
        }
      } catch {
        /* never break the player */
      }
      return out;
    };
    // some builds read the response with Response.json() instead
    const origJson = Response.prototype.json;
    Response.prototype.json = async function () {
      const out = await origJson.call(this);
      try {
        hookDiag.responseJson = (hookDiag.responseJson || 0) + 1;
        if (out && typeof out === 'object' && findTracks(out)) onManifest(out);
      } catch {
        /* never break the player */
      }
      return out;
    };
  }
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data?.source === 'nzs-ready') {
      ccPosted.forEach(postCC);
      postDiag();
    }
  });

  // ---- XMLHttpRequest ----
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__nzsUrl = url;
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', () => {
      try {
        const type = this.responseType;
        if (type === '' || type === 'text') {
          const t = this.responseText;
          if (t && t.length < MAX_BYTES && (looksLikeSubtitle(t.slice(0, 256)) || isTimedTextUrl(this.__nzsUrl))) {
            emit(t, this.__nzsUrl);
          }
        } else if (type === 'arraybuffer') {
          fromBuffer(this.response, this.__nzsUrl);
        }
      } catch {
        /* 忽略，不能影响播放器 */
      }
    });
    return origSend.apply(this, args);
  };

  // ---- fetch ----

  async function peek(res, url) {
    try {
      const reader = res.body.getReader();
      const first = await reader.read();
      if (first.done || !first.value) return;
      if (!looksLikeSubtitle(decoder.decode(first.value.slice(0, 256))) && !isTimedTextUrl(url)) {
        reader.cancel();
        return;
      }
      const chunks = [first.value];
      let total = first.value.length;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.length;
        if (total > MAX_BYTES) {
          reader.cancel();
          return;
        }
      }
      const all = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        all.set(c, offset);
        offset += c.length;
      }
      emit(decoder.decode(all), url);
    } catch {
      /* 忽略 */
    }
  }

  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      // fetch(new Request(...)) 时 res.url 可能为空，用请求地址补上
      const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url;
      if (!res.url && reqUrl) Object.defineProperty(res, '__nzsUrl', { value: reqUrl });
      const len = Number(res.headers.get('content-length') || 0);
      if (res.ok && res.body && (!len || len < MAX_BYTES)) peek(res.clone(), res.url || res.__nzsUrl);
    } catch {
      /* 忽略 */
    }
    return res;
  };
})();

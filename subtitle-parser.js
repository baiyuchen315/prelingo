// 解析字幕文件，输出 [{ begin: 秒, end: 秒, text: '多行\n文本' }]
// 支持：TTML / DFXP / IMSC（Netflix、Prime Video）、WebVTT（Disney+ 等）、
//       YouTube 的 json3 与 srv3
const NzsSubtitleParser = (() => {
  function normalize(s) {
    return String(s || '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  const cleanLines = (s) =>
    String(s)
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');

  function parseClock(value, tickRate) {
    if (!value) return null;
    let m = /^(\d+(?:\.\d+)?)t$/.exec(value);
    if (m) return Number(m[1]) / tickRate;
    m = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value);
    if (m) {
      const n = Number(m[1]);
      return { ms: n / 1000, s: n, m: n * 60, h: n * 3600 }[m[2]];
    }
    m = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,:](\d+))?$/.exec(value);
    if (m) {
      const frac = m[4] ? Number('0.' + m[4]) : 0;
      return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
    }
    return null;
  }

  function nodeText(node) {
    let out = '';
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) out += child.nodeValue;
      else if (child.nodeType === 1) out += child.localName === 'br' ? '\n' : nodeText(child);
    });
    return out;
  }

  function parseXml(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) return [];
    const root = doc.documentElement;

    // YouTube srv3：<timedtext><body><p t="毫秒" d="毫秒">
    if (root.localName === 'timedtext') {
      const cues = [];
      const ps = doc.getElementsByTagName('p');
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        const text = cleanLines(nodeText(p));
        const t = Number(p.getAttribute('t') || 0) / 1000;
        const d = Number(p.getAttribute('d') || 0) / 1000;
        if (text) cues.push({ begin: t, end: t + d, text });
      }
      return cues;
    }

    // TTML
    const tickRate =
      Number(
        root.getAttribute('ttp:tickRate') ||
          root.getAttributeNS('http://www.w3.org/ns/ttml#parameter', 'tickRate')
      ) || 10000000;

    const cues = [];
    const ps = doc.getElementsByTagName('p');
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      const text = cleanLines(nodeText(p));
      if (!text) continue;
      const begin = parseClock(p.getAttribute('begin'), tickRate) ?? 0;
      let end = parseClock(p.getAttribute('end'), tickRate);
      if (end == null) {
        const dur = parseClock(p.getAttribute('dur'), tickRate);
        end = dur != null ? begin + dur : begin + 3;
      }
      cues.push({ begin, end, text });
    }
    return cues;
  }

  function parseVtt(vtt) {
    const cues = [];
    const blocks = vtt.replace(/\r/g, '').split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block.split('\n');
      const i = lines.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const [a, b] = lines[i].split('-->');
      const begin = parseClock(a.trim().replace(',', '.'), 1) ?? 0;
      const end = parseClock((b || '').trim().split(/\s+/)[0].replace(',', '.'), 1) ?? begin + 3;
      const text = cleanLines(
        lines
          .slice(i + 1)
          .map((l) => l.replace(/<[^>]+>/g, ''))
          .join('\n')
      );
      if (text) cues.push({ begin, end, text });
    }
    return cues;
  }

  // YouTube json3。自动生成字幕（ASR）是逐词片段，合并成短句再翻译。
  function parseJson3(json, url) {
    let data;
    try {
      data = JSON.parse(json);
    } catch {
      return [];
    }
    const events = (data.events || []).filter((e) => e.segs);
    const isAsr =
      /[?&]kind=asr/.test(url || '') ||
      events.some((e) => e.segs.some((s) => s.tOffsetMs != null));

    const raw = [];
    for (const e of events) {
      const text = cleanLines(e.segs.map((s) => s.utf8 || '').join(''));
      if (!text) continue;
      const begin = (e.tStartMs || 0) / 1000;
      raw.push({ begin, end: begin + (e.dDurationMs || 0) / 1000, text });
    }
    if (!isAsr) return raw;

    // 合并：遇到句末标点、停顿超过 1.2 秒、或累计超过 80 字符/6 秒就断句
    const merged = [];
    let cur = null;
    for (const r of raw) {
      const piece = r.text.replace(/\n/g, ' ');
      const gap = cur ? r.begin - cur.lastBegin : 0;
      if (
        cur &&
        (gap > 1.2 ||
          /[.!?。！？]$/.test(cur.text) ||
          cur.text.length + piece.length > 80 ||
          r.begin - cur.begin > 6)
      ) {
        merged.push(cur);
        cur = null;
      }
      if (!cur) cur = { begin: r.begin, end: r.end, lastBegin: r.begin, text: piece };
      else {
        cur.text += ' ' + piece;
        cur.end = Math.max(cur.end, r.end);
        cur.lastBegin = r.begin;
      }
    }
    if (cur) merged.push(cur);

    // 一句显示到下一句开始为止，避免和 YouTube 的滚动字幕节奏错开太多
    return merged.map((c, i) => ({
      begin: c.begin,
      end: merged[i + 1] ? Math.min(merged[i + 1].begin, c.end + 2) : c.end,
      text: c.text
    }));
  }

  function parse(text, url = '') {
    const s = String(text).replace(/^﻿/, '').trimStart();
    let cues;
    if (s.startsWith('{')) cues = parseJson3(s, url);
    else if (s.startsWith('WEBVTT')) cues = parseVtt(s);
    else cues = parseXml(s);
    return cues.sort((a, b) => a.begin - b.begin);
  }

  // Source language declared by the file itself, if any:
  // TTML <tt xml:lang="en">, YouTube ...&lang=en (or &tlang= for auto-translated tracks)
  function langOf(text, url = '') {
    try {
      const u = new URL(url, 'https://x.invalid/');
      const yt = u.searchParams.get('tlang') || u.searchParams.get('lang');
      if (yt && /\/api\/timedtext/.test(u.pathname)) return yt;
    } catch {
      /* ignore */
    }
    const head = String(text).slice(0, 2000);
    const m = /<tt\b[^>]*\sxml:lang="([^"]+)"/.exec(head);
    return m ? m[1] : '';
  }

  // 当前时间正在显示的字幕（可能同时有两条）
  function activeAt(cues, t) {
    const out = [];
    for (const c of cues) {
      if (c.begin > t) break;
      if (t < c.end) out.push(c);
    }
    return out;
  }

  // FNV-1a，用来给整集字幕生成缓存键
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  return { parse, normalize, hash, activeAt, langOf };
})();

if (typeof self !== 'undefined') self.NzsSubtitleParser = NzsSubtitleParser;

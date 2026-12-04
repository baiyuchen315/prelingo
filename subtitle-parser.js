// 解析字幕文件（TTML / DFXP / IMSC 与 WebVTT），输出 [{ begin: 秒, text: '多行\n文本' }]
const NzsSubtitleParser = (() => {
  function normalize(s) {
    return String(s || '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function parseClock(value, tickRate) {
    if (!value) return 0;
    let m = /^(\d+(?:\.\d+)?)t$/.exec(value);
    if (m) return Number(m[1]) / tickRate;
    m = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value);
    if (m) {
      const n = Number(m[1]);
      return { ms: n / 1000, s: n, m: n * 60, h: n * 3600 }[m[2]];
    }
    m = /^(\d+):(\d{2}):(\d{2})(?:[.,:](\d+))?$/.exec(value);
    if (m) {
      const frac = m[4] ? Number('0.' + m[4]) : 0;
      return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
    }
    return 0;
  }

  function nodeText(node) {
    let out = '';
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) out += child.nodeValue;
      else if (child.nodeType === 1) {
        out += child.localName === 'br' ? '\n' : nodeText(child);
      }
    });
    return out;
  }

  function parseTtml(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) return [];
    const tt = doc.documentElement;
    const tickRate =
      Number(tt.getAttribute('ttp:tickRate') || tt.getAttributeNS('http://www.w3.org/ns/ttml#parameter', 'tickRate')) ||
      10000000;

    const cues = [];
    const ps = doc.getElementsByTagName('p');
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      const text = nodeText(p)
        .split('\n')
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
      if (text) cues.push({ begin: parseClock(p.getAttribute('begin'), tickRate), text });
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
      const start = lines[i].split('-->')[0].trim().replace(',', '.');
      const parts = start.split(':').map(Number);
      const begin = parts.length === 3
        ? parts[0] * 3600 + parts[1] * 60 + parts[2]
        : parts[0] * 60 + parts[1];
      const text = lines
        .slice(i + 1)
        .map((l) => l.replace(/<[^>]+>/g, '').trim())
        .filter(Boolean)
        .join('\n');
      if (text) cues.push({ begin, text });
    }
    return cues;
  }

  function parse(text) {
    const s = String(text).replace(/^﻿/, '').trimStart();
    const cues = s.startsWith('WEBVTT') ? parseVtt(s) : parseTtml(s);
    return cues.sort((a, b) => a.begin - b.begin);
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

  return { parse, normalize, hash };
})();

if (typeof self !== 'undefined') self.NzsSubtitleParser = NzsSubtitleParser;

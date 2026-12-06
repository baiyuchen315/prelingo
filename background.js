importScripts('settings.js', 'i18n.js');

// 内存缓存：同一句字幕只翻译一次
const cache = new Map();
const CACHE_MAX = 3000;

function cacheSet(key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

async function getSettings() {
  const s = await chrome.storage.sync.get(NZS_DEFAULTS);
  const { apiKey = '' } = await chrome.storage.local.get('apiKey');
  return { ...s, apiKey };
}

function langName(code) {
  return nzsLang(code).prompt;
}

function isLocalUrl(url) {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1';
  } catch {
    return false;
  }
}

// 免费引擎：Google 翻译公开接口（非官方，量大时可能被限流）
async function googleTranslate(text, tl) {
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t' +
    '&tl=' + encodeURIComponent(tl) +
    '&q=' + encodeURIComponent(text);
  const res = await fetch(url);
  if (!res.ok) throw new Error(t('errGoogle', { status: res.status }));
  const data = await res.json();
  return (data[0] || []).map((part) => part[0]).join('');
}

// AI 引擎：任意 OpenAI 兼容的 /chat/completions 接口（OpenAI、OpenRouter、DeepSeek、Ollama、LM Studio 等）
async function llmTranslate(text, context, s) {
  if (!s.apiModel) throw new Error(t('errModel'));
  if (!s.apiKey && !isLocalUrl(s.apiBaseUrl)) throw new Error(t('errKey'));

  const system =
    `你是专业的影视字幕翻译。把用户给出的字幕翻译成${langName(s.targetLang)}。` +
    '要求：口语化、简洁、符合剧情语气；人名保持常见译名；保留原有换行；只输出译文，不要解释。';
  const user = context.length
    ? `上文（仅供参考，不要翻译）：\n${context.join('\n')}\n\n需要翻译的字幕：\n${text}`
    : text;

  const headers = { 'Content-Type': 'application/json' };
  if (s.apiKey) headers.Authorization = 'Bearer ' + s.apiKey;

  const res = await fetch(s.apiBaseUrl.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: s.apiModel,
      temperature: 0.2,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    })
  });
  if (!res.ok) throw new Error(t('errApi', { status: res.status }));
  const data = await res.json();
  const out = data?.choices?.[0]?.message?.content;
  if (!out) throw new Error(t('errEmpty'));
  return out.trim();
}

// The on-device engine runs in the content script. When it can't be used yet
// (model not downloaded, unsupported language), the content script asks here
// and we use Google instead.
function effectiveEngine(s, override) {
  const e = override || s.engine;
  return e === 'llm' ? 'llm' : 'google';
}

async function translate(text, context, override) {
  const s = await getSettings();
  s.engine = effectiveEngine(s, override);
  const key = `${s.engine}|${s.targetLang}|${s.apiModel}|${text}`;
  if (cache.has(key)) return cache.get(key);

  const result =
    s.engine === 'llm'
      ? await llmTranslate(text, context || [], s)
      : await googleTranslate(text, s.targetLang);

  cacheSet(key, result);
  return result;
}

// ---------- 批量翻译（整集预翻译用） ----------

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// 一次请求翻译多句：每句占一行，按换行拆回。行数对不上时退回逐句翻译。
async function googleBatch(lines, tl) {
  const flat = lines.map((l) => l.replace(/\s*\n\s*/g, ' '));
  try {
    const out = await googleTranslate(flat.join('\n'), tl);
    const parts = out.split('\n').map((s) => s.trim());
    if (parts.length === flat.length && parts.every(Boolean)) return parts;
  } catch {
    /* 退回逐句 */
  }
  return mapLimit(flat, 4, (l) => googleTranslate(l, tl));
}

async function llmBatch(lines, s) {
  if (!s.apiModel) throw new Error(t('errModel'));
  if (!s.apiKey && !isLocalUrl(s.apiBaseUrl)) throw new Error(t('errKey'));

  const system =
    `你是专业的影视字幕翻译。用户会给出一个 JSON 字符串数组，每个元素是一条按顺序排列的字幕。` +
    `逐条翻译成${langName(s.targetLang)}，口语化、简洁、符合剧情语气，可以参考前后句理解意思。` +
    '只输出一个长度完全相同的 JSON 字符串数组，不要任何解释。';

  const headers = { 'Content-Type': 'application/json' };
  if (s.apiKey) headers.Authorization = 'Bearer ' + s.apiKey;

  const res = await fetch(s.apiBaseUrl.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: s.apiModel,
      temperature: 0.2,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: JSON.stringify(lines) }
      ]
    })
  });
  if (!res.ok) throw new Error(t('errApi', { status: res.status }));
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || '';
  const start = content.indexOf('[');
  const end = content.lastIndexOf(']');
  try {
    const arr = JSON.parse(content.slice(start, end + 1));
    if (Array.isArray(arr) && arr.length === lines.length) return arr.map((x) => String(x).trim());
  } catch {
    /* 退回逐句 */
  }
  return mapLimit(lines, 3, (l) => llmTranslate(l, [], s));
}

async function translateBatch(lines, override) {
  const s = await getSettings();
  s.engine = effectiveEngine(s, override);
  const keyOf = (t) => `${s.engine}|${s.targetLang}|${s.apiModel}|${t}`;

  const result = new Array(lines.length);
  const missing = [];
  lines.forEach((t, i) => {
    const k = keyOf(t);
    if (cache.has(k)) result[i] = cache.get(k);
    else missing.push(i);
  });

  if (missing.length) {
    const todo = missing.map((i) => lines[i]);
    const done = s.engine === 'llm' ? await llmBatch(todo, s) : await googleBatch(todo, s.targetLang);
    missing.forEach((i, j) => {
      result[i] = done[j];
      if (done[j]) cacheSet(keyOf(lines[i]), done[j]);
    });
  }
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'nzs-translate') {
    translate(msg.text, msg.context, msg.engine)
      .then((translation) => sendResponse({ ok: true, translation }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true; // 异步返回
  }
  if (msg?.type === 'nzs-translate-batch') {
    translateBatch(msg.lines || [], msg.engine)
      .then((translations) => sendResponse({ ok: true, translations }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }
  return false;
});

chrome.storage.onChanged.addListener(() => cache.clear());

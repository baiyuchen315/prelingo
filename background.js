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
// What the AI requests have been running into, for "Copy diagnostics"
const aiStats = { requests: 0, ok: 0, rateLimited: 0, serverErrors: 0, networkErrors: 0, statuses: {}, lastStatus: null, lastErrorBody: '', lastWaitSec: 0, spacingSec: 0 };
// Chrome stops the background when idle; keep the stats for this browser session
const statsReady = chrome.storage.session
  .get('aiStats')
  .then((r) => r.aiStats && Object.assign(aiStats, r.aiStats))
  .catch(() => {});
let statsTimer = 0;
function saveStats() {
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => chrome.storage.session.set({ aiStats }).catch(() => {}), 300);
}

// Pace requests to services with per-minute limits (Gemini's free tier): start with a request every
// few seconds, double the spacing after each "too many requests", and ease off again on success.
let nextSlot = 0;
let spacing = 0;
async function pace(url) {
  if (!/generativelanguage\.googleapis\.com/.test(url)) return;
  if (!spacing) spacing = 4000;
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + spacing;
  aiStats.spacingSec = spacing / 1000;
  if (wait) await new Promise((r) => setTimeout(r, wait));
}

// Long requests sometimes drop: retry on 429/5xx, network errors and timeouts;
// keep the service worker awake while waiting.
async function llmFetch(url, init) {
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    for (let attempt = 0; ; attempt++) {
      await statsReady;
      await pace(url);
      aiStats.requests++;
      saveStats();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 90000);
      let res;
      try {
        res = await fetch(url, { ...init, signal: ctrl.signal });
      } catch (err) {
        aiStats.networkErrors++;
        saveStats();
        aiStats.lastStatus = ctrl.signal.aborted ? 'timeout' : 'network: ' + String(err?.message || err);
        if (attempt >= 4) throw new Error(t('errNetwork', { detail: ctrl.signal.aborted ? 'timeout' : String(err?.message || err) }));
        await new Promise((r) => setTimeout(r, [2000, 5000, 10000, 20000][attempt]));
        continue;
      } finally {
        clearTimeout(timer);
      }
      aiStats.lastStatus = res.status;
      aiStats.statuses[res.status] = (aiStats.statuses[res.status] || 0) + 1;
      if (!res.ok) {
        try {
          aiStats.lastErrorBody = (await res.clone().text()).replace(/\s+/g, ' ').slice(0, 300);
        } catch {
          /* ignore */
        }
      }
      saveStats();
      if (res.ok) {
        aiStats.ok++;
        saveStats();
        if (spacing > 4000) spacing = Math.max(4000, spacing * 0.8);
        return res;
      }
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= 4) return res;
      if (res.status === 429) {
        aiStats.rateLimited++;
        spacing = Math.min(30000, (spacing || 4000) * 2);
      } else aiStats.serverErrors++;
      const after = Number(res.headers.get('retry-after'));
      const wait = after > 0 ? Math.min(after, 60) * 1000 : [2000, 5000, 10000, 20000][attempt];
      aiStats.lastWaitSec = Math.round(wait / 1000);
      saveStats();
      await new Promise((r) => setTimeout(r, wait));
    }
  } finally {
    clearInterval(keepAlive);
  }
}

// Story context gathered by reading the whole episode first (see llmBrief)
function briefPrompt(brief) {
  if (!brief) return '';
  const lines = (brief.glossary || []).map((g) => `- ${g.source} → ${g.target}`).join('\n');
  return (
    (brief.setting ? `\n\n剧情背景：${brief.setting}` : '') +
    (lines ? `\n术语表（遇到这些词一律使用对应译法）：\n${lines}` : '')
  );
}

const briefKey = (brief) => (brief ? NzsHash(JSON.stringify(brief)) : '');
function NzsHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

// Read the whole episode once: setting + glossary of names and story-specific terms
async function llmBrief(lines, title, s) {
  if (!s.apiModel) throw new Error(t('errModel'));
  if (!s.apiKey && !isLocalUrl(s.apiBaseUrl)) throw new Error(t('errKey'));
  const lang = langName(s.targetLang);

  let text = lines.join('\n');
  if (text.length > 30000) {
    const step = Math.ceil(text.length / 30000);
    text = lines.filter((_, i) => i % step === 0).join('\n');
  }

  const system =
    `你在为一集影视作品准备字幕翻译，目标语言是${lang}。先通读整集字幕，然后只输出一个 JSON 对象：` +
    `{"setting": "用${lang}一句话概括剧情背景和题材", "glossary": [{"source": "原文中出现的词", "target": "最符合本剧剧情的${lang}译法"}]}。` +
    'glossary 要包含：人名和外号、地名、组织名、反复出现的行话俚语，以及在本剧里意思和常见词义不同的词' +
    '（例如犯罪剧里的 cartel 应译为“贩毒集团”而不是“卡特尔”），以及法律、医学、警务、金融等行业术语的规范译法（例如 divertee 应译为“转处当事人”而不是字面意思），以及酒、食物、品牌等观众可能不认识的名称（例如 Calvados 译为“卡尔瓦多斯苹果白兰地”，让观众知道是什么）。最多 40 条，不要任何解释。';
  const user = (title ? `片名：${title}\n\n` : '') + `字幕：\n${text}`;

  const headers = { 'Content-Type': 'application/json' };
  if (s.apiKey) headers.Authorization = 'Bearer ' + s.apiKey;
  const res = await llmFetch(s.apiBaseUrl.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: s.apiModel,
      temperature: 0.1,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    })
  });
  if (!res.ok) throw new Error(t('errApi', { status: res.status }));
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || '';
  const obj = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
  const glossary = (Array.isArray(obj.glossary) ? obj.glossary : [])
    .map((g) => ({ source: String(g.source || '').trim(), target: String(g.target || '').trim() }))
    .filter((g) => g.source && g.target && g.source.length <= 60 && g.target.length <= 60)
    .slice(0, 40);
  return { setting: String(obj.setting || '').slice(0, 200), glossary };
}

async function llmTranslate(text, context, s, brief) {
  if (!s.apiModel) throw new Error(t('errModel'));
  if (!s.apiKey && !isLocalUrl(s.apiBaseUrl)) throw new Error(t('errKey'));

  const system =
    `你是专业的影视字幕翻译。把用户给出的字幕翻译成${langName(s.targetLang)}。` +
    '要求：口语化、简洁、符合剧情语气；按场景理解习惯说法（例如饭后说 the least I can do is the dishes 是“至少让我洗碗吧”）；人名保持常见译名；保留原有换行；只输出译文，不要解释。' +
    briefPrompt(brief);
  const user = context.length
    ? `上文（仅供参考，不要翻译）：\n${context.join('\n')}\n\n需要翻译的字幕：\n${text}`
    : text;

  const headers = { 'Content-Type': 'application/json' };
  if (s.apiKey) headers.Authorization = 'Bearer ' + s.apiKey;

  const res = await llmFetch(s.apiBaseUrl.replace(/\/+$/, '') + '/chat/completions', {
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

async function translate(text, context, override, brief) {
  const s = await getSettings();
  s.engine = effectiveEngine(s, override);
  const key = `${s.engine}|${s.targetLang}|${s.apiModel}|${s.engine === 'llm' ? briefKey(brief) : ''}|${text}`;
  if (cache.has(key)) return cache.get(key);

  const result =
    s.engine === 'llm'
      ? await llmTranslate(text, context || [], s, brief)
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

async function llmBatch(lines, s, brief) {
  if (!s.apiModel) throw new Error(t('errModel'));
  if (!s.apiKey && !isLocalUrl(s.apiBaseUrl)) throw new Error(t('errKey'));

  const system =
    `你是专业的影视字幕翻译。用户会给出一个 JSON 字符串数组，每个元素是一条按顺序排列的字幕。` +
    `逐条翻译成${langName(s.targetLang)}，口语化、简洁、符合剧情语气，参考前后句按场景理解习惯说法（例如饭后说 the least I can do is the dishes 是“至少让我洗碗吧”）。` +
    '只输出一个长度完全相同的 JSON 字符串数组，不要任何解释。' +
    briefPrompt(brief);

  const headers = { 'Content-Type': 'application/json' };
  if (s.apiKey) headers.Authorization = 'Bearer ' + s.apiKey;

  const res = await llmFetch(s.apiBaseUrl.replace(/\/+$/, '') + '/chat/completions', {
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
  return mapLimit(lines, 3, (l) => llmTranslate(l, [], s, brief));
}

async function translateBatch(lines, override, brief, target) {
  const s = await getSettings();
  s.engine = effectiveEngine(s, override);
  if (target) s.targetLang = target; // e.g. back-translation for checking
  const bk = s.engine === 'llm' ? briefKey(brief) : '';
  const keyOf = (t) => `${s.engine}|${s.targetLang}|${s.apiModel}|${bk}|${t}`;

  const result = new Array(lines.length);
  const missing = [];
  lines.forEach((t, i) => {
    const k = keyOf(t);
    if (cache.has(k)) result[i] = cache.get(k);
    else missing.push(i);
  });

  if (missing.length) {
    const todo = missing.map((i) => lines[i]);
    const done = s.engine === 'llm' ? await llmBatch(todo, s, brief) : await googleBatch(todo, s.targetLang);
    missing.forEach((i, j) => {
      result[i] = done[j];
      if (done[j]) cacheSet(keyOf(lines[i]), done[j]);
    });
  }
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'nzs-translate') {
    translate(msg.text, msg.context, msg.engine, msg.brief)
      .then((translation) => sendResponse({ ok: true, translation }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true; // 异步返回
  }
  if (msg?.type === 'nzs-ai-stats') {
    statsReady.then(() => sendResponse({ ...aiStats }));
    return true;
  }
  if (msg?.type === 'nzs-brief') {
    getSettings()
      .then((s) => llmBrief(msg.lines || [], msg.title || '', s))
      .then((brief) => sendResponse({ ok: true, brief }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }
  if (msg?.type === 'nzs-translate-batch') {
    translateBatch(msg.lines || [], msg.engine, msg.brief, msg.target)
      .then((translations) => sendResponse({ ok: true, translations }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }
  return false;
});

chrome.storage.onChanged.addListener(() => cache.clear());

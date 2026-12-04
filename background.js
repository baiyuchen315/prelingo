importScripts('settings.js');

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
  return code === 'zh-TW' ? '繁体中文' : '简体中文';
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
  if (!res.ok) throw new Error('Google 翻译请求失败（HTTP ' + res.status + '）');
  const data = await res.json();
  return (data[0] || []).map((part) => part[0]).join('');
}

// AI 引擎：任意 OpenAI 兼容的 /chat/completions 接口（OpenAI、OpenRouter、DeepSeek、Ollama、LM Studio 等）
async function llmTranslate(text, context, s) {
  if (!s.apiModel) throw new Error('请在插件设置里填写模型名称');
  if (!s.apiKey && !isLocalUrl(s.apiBaseUrl)) throw new Error('请在插件设置里填写 API Key');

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
  if (!res.ok) throw new Error('AI 接口请求失败（HTTP ' + res.status + '）');
  const data = await res.json();
  const out = data?.choices?.[0]?.message?.content;
  if (!out) throw new Error('AI 接口返回为空');
  return out.trim();
}

async function translate(text, context) {
  const s = await getSettings();
  const key = `${s.engine}|${s.targetLang}|${s.apiModel}|${text}`;
  if (cache.has(key)) return cache.get(key);

  const result =
    s.engine === 'llm'
      ? await llmTranslate(text, context || [], s)
      : await googleTranslate(text, s.targetLang);

  cacheSet(key, result);
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'nzs-translate') return false;
  translate(msg.text, msg.context)
    .then((translation) => sendResponse({ ok: true, translation }))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // 异步返回
});

chrome.storage.onChanged.addListener(() => cache.clear());

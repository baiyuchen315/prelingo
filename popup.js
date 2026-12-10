const $ = (id) => document.getElementById(id);
const simpleFields = ['enabled', 'engine', 'targetLang', 'contextAware', 'position', 'offsetY', 'fontSize', 'textColor', 'hideOriginal'];

// Fill in localized text: data-i18n -> textContent, data-i18n-ph -> placeholder
function localize() {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPh);
  });
}

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}

function readValue(id) {
  const el = $(id);
  if (el.type === 'checkbox') return el.checked;
  if (el.type === 'range') return Number(el.value);
  return el.value;
}

function writeValue(id, value) {
  const el = $(id);
  if (el.type === 'checkbox') el.checked = Boolean(value);
  else el.value = value;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';
const isGemini = (base) => /generativelanguage\.googleapis\.com/.test(base || '');

function refreshUi() {
  $('llmBox').style.display = $('engine').value === 'llm' ? 'grid' : 'none';
  $('geminiSetup').hidden = $('engine').value === 'llm' && isGemini($('apiBaseUrl').value);
  $('geminiSteps').hidden = !($('engine').value === 'llm' && isGemini($('apiBaseUrl').value) && !$('apiKey').value);
  $('fontSizeVal').textContent = $('fontSize').value + 'px';
  const off = Number($('offsetY').value);
  $('offsetYVal').textContent = off === 0 ? '' : off > 0 ? `↑${off}px` : `↓${-off}px`;
}

async function init() {
  localize();
  for (const l of NZS_LANGS) $('targetLang').add(new Option(l.label, l.code));

  const s = await chrome.storage.sync.get(NZS_DEFAULTS);
  const { apiKey = '' } = await chrome.storage.local.get('apiKey');

  for (const id of simpleFields) writeValue(id, s[id]);
  $('apiBaseUrl').value = s.apiBaseUrl;
  $('apiModel').value = s.apiModel;
  $('apiKey').value = apiKey;
  refreshUi();

  // Simple settings save as soon as they change
  for (const id of simpleFields) {
    $(id).addEventListener('input', async () => {
      refreshUi();
      await chrome.storage.sync.set({ [id]: readValue(id) });
      if (id === 'engine' && readValue(id) === 'llm' && !$('apiModel').value) {
        setStatus(t('fillApiFirst'));
      } else {
        setStatus(t('saved'));
      }
    });
  }

  // AI settings: saved with the button, which also asks for access to that API's host
  $('saveApi').addEventListener('click', async () => {
    const btn = $('saveApi');
    const out = $('apiStatus');
    const say = (text, error = false) => {
      out.textContent = text;
      out.style.color = error ? '#cf1322' : '#389e0d';
    };
    const base = $('apiBaseUrl').value.trim() || NZS_DEFAULTS.apiBaseUrl;
    let origin;
    try {
      origin = new URL(base).origin;
    } catch {
      say(t('badUrl'), true);
      return;
    }
    btn.disabled = true;
    btn.textContent = t('saving');
    say('');
    try {
      const granted = await chrome.permissions.request({ origins: [origin + '/*'] });
      if (!granted) {
        say(t('needPermission', { origin }), true);
        return;
      }
      const key = $('apiKey').value.trim();
      // Gemini: check the key, and make sure the model is one this key can use
      if (isGemini(base) && key) {
        const r = await geminiModels(base, key);
        if (!r.ok && [400, 401, 403].includes(r.status)) {
          say(t('badKey'), true);
          return;
        }
        const model = $('apiModel').value.trim();
        if (r.ok && (!model || !r.ids.includes(model.replace(/^models\//, '')))) $('apiModel').value = chooseFlash(r.ids);
        else if (!model) $('apiModel').value = 'gemini-flash-latest';
      }
      await chrome.storage.sync.set({ apiBaseUrl: base, apiModel: $('apiModel').value.trim(), engine: $('engine').value });
      await chrome.storage.local.set({ apiKey: key });
      refreshUi();
      say(t('apiSavedModel', { model: $('apiModel').value.trim() || '—' }));
    } finally {
      btn.disabled = false;
      btn.textContent = t('saveApi');
    }
  });
}

// Ask Gemini which models this key can use (also tells us whether the key works)
async function geminiModels(base, key) {
  try {
    const res = await fetch(base.replace(/\/+$/, '') + '/models', { headers: { Authorization: 'Bearer ' + key } });
    if (!res.ok) return { ok: false, status: res.status, ids: [] };
    const data = await res.json();
    const ids = (data.data || data.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, ''));
    return { ok: true, ids };
  } catch {
    return { ok: false, status: 0, ids: [] };
  }
}

// The newest general-purpose Flash model in the list
function chooseFlash(ids) {
  const flash = ids.filter((id) => /^gemini-[\d.]+-flash$/.test(id));
  const ver = (id) => parseFloat(id.match(/gemini-([\d.]+)/)[1]);
  flash.sort((a, b) => ver(b) - ver(a));
  return flash[0] || 'gemini-flash-latest';
}

async function pickGeminiModel(base, key) {
  return chooseFlash((await geminiModels(base, key)).ids);
}

// One-click setup for Google's free Gemini API
$('geminiSetup').addEventListener('click', async (e) => {
  e.preventDefault();
  $('engine').value = 'llm';
  $('apiBaseUrl').value = GEMINI_BASE;
  if (!/gemini/.test($('apiModel').value)) $('apiModel').value = '';
  refreshUi(); // the engine is saved together with the key
  $('apiKey').focus();
});
$('geminiGetKey').addEventListener('click', () => chrome.tabs.create({ url: 'https://aistudio.google.com/apikey' }));
$('apiKey').addEventListener('input', refreshUi);

function showLine(el, text, color = '') {
  el.textContent = text;
  el.style.color = color;
}

// Download Chrome's on-device models from here: a click in the popup is the user
// gesture Chrome requires. The video page notices when they're ready.
let lastStatus = null;
function trCode(code) {
  const c = String(code || '').toLowerCase().replace('_', '-');
  if (/^zh-(tw|hk|mo|hant)/.test(c)) return 'zh-Hant';
  return c.split('-')[0];
}
async function enableAi() {
  const btn = $('enableAi');
  const s = lastStatus || {};
  const src = trCode(s.source || 'en');
  const { targetLang } = await chrome.storage.sync.get({ targetLang: 'zh-CN' });
  const parts = {};
  const show = () => {
    const v = Object.values(parts);
    btn.textContent = t('enableAiProgress', { pct: Math.round(v.reduce((a, b) => a + b, 0) / v.length) });
  };
  const monitor = (k) => (m) => {
    parts[k] = 0;
    m.addEventListener('downloadprogress', (e) => {
      parts[k] = Math.round((e.loaded || 0) * 100);
      show();
    });
  };
  btn.disabled = true;
  show();
  const jobs = [];
  if (s.engine === 'local' && s.local?.status === 'needs-click' && typeof Translator !== 'undefined') {
    jobs.push(Translator.create({ sourceLanguage: src, targetLanguage: trCode(targetLang), monitor: monitor('tr') }));
  }
  if (s.contextAware && s.context?.status === 'needs-click' && typeof LanguageModel !== 'undefined') {
    const lang = ['en', 'ja', 'es', 'de', 'fr'].includes(src) ? src : 'en';
    jobs.push(
      LanguageModel.create({
        expectedInputs: [{ type: 'text', languages: [lang] }],
        expectedOutputs: [{ type: 'text', languages: [lang] }],
        monitor: monitor('lm')
      })
    );
  }
  const res = await Promise.allSettled(jobs);
  res.forEach((r) => r.value?.destroy?.());
  btn.disabled = false;
  btn.textContent = t('enableAi');
  btn.hidden = res.every((r) => r.status === 'fulfilled');
}

// Status of the current video tab: offline model and pre-translation progress
async function showTabStatus() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    const s = await chrome.tabs.sendMessage(tab.id, { type: 'nzs-status' });
    if (!s) return;

    const eng = $('engineState');
    if (s.engine !== 'local') {
      showLine(eng, '');
    } else {
      const l = s.local || {};
      const states = {
        ready: [t('localReady'), '#389e0d'],
        'needs-click': ['', ''], // the "Enable on-device AI" button says it
        downloading: [t('localDownloading', { pct: l.progress || 0 }), '#1677ff'],
        unsupported: [t('localUnsupported'), '#8c8c8c'],
        'unsupported-pair': [t('localPairUnsupported'), '#8c8c8c'],
        error: [t('localError'), '#d46b08']
      };
      const [text, color] = states[l.status] || ['', ''];
      showLine(eng, text, color);
    }

    // Story understanding (on-device model, or the AI engine reading the episode)
    const ctxEl = $('contextState');
    const c = s.context || {};
    if (!s.contextAware && c.mode !== 'llm') {
      showLine(ctxEl, '');
    } else if (c.mode === 'llm') {
      const m = { reading: [t('ctxReading'), '#1677ff'], ready: [t('ctxBriefReady', { n: c.terms }), '#389e0d'], error: [t('ctxBriefError'), '#d46b08'] };
      const [text, color] = m[c.status] || ['', ''];
      showLine(ctxEl, text, color);
    } else {
      const m = {
        ready: [c.terms ? t('ctxReady', { n: c.terms }) : t('ctxReadyNone'), '#389e0d'],
        reading: [t('ctxReading', { pct: c.progress || 0 }), '#1677ff'],
        checking: [t('ctxChecking'), '#1677ff'],
        'needs-click': ['', ''],
        downloading: [t('ctxDownloading', { pct: c.progress || 0 }), '#1677ff'],
        unsupported: [t('ctxUnsupported'), '#8c8c8c'],
        'unsupported-lang': [t('ctxLangUnsupported'), '#8c8c8c'],
        error: [t('ctxError'), '#d46b08']
      };
      const [text, color] = m[c.status] || ['', ''];
      showLine(ctxEl, text, color);
      ctxEl.title = c.setting || '';
    }

    // One-time model download needs a click; the popup button counts
    const needs =
      (s.engine === 'local' && s.local?.status === 'needs-click') ||
      (s.contextAware && c.mode === 'local' && c.status === 'needs-click');
    const btn = $('enableAi');
    if (!btn.disabled) btn.hidden = !needs;
    lastStatus = s;
    $('episodeTools').hidden = !s.tracks;

    const el = $('prefetch');
    const site = s.site ? s.site + ' · ' : '';
    if (s.sameLang) {
      showLine(el, t('sameLang'), '#d46b08');
    } else if (!s.tracks) {
      showLine(el, t('perLine', { site }), '#8c8c8c');
    } else if (s.failed) {
      showLine(el, t('prefetchFailed', { site, done: s.done, total: s.total, failed: s.failed }), '#d46b08');
    } else if (s.done >= s.total) {
      showLine(el, t('prefetchDone', { site, total: s.total }));
    } else {
      showLine(el, t('prefetching', { site, done: s.done, total: s.total }));
    }
  } catch {
    /* not a supported video page */
  }
}

init();
showTabStatus();
$('enableAi').addEventListener('click', enableAi);

// Ask the video tab (any frame that answers) for something
async function askTab(msg) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;
  try {
    return await chrome.tabs.sendMessage(tab.id, msg);
  } catch {
    return null;
  }
}

$('retranslate').addEventListener('click', async () => {
  const b = $('retranslate');
  b.disabled = true;
  b.textContent = t('retranslating');
  await askTab({ type: 'nzs-retranslate' });
  setTimeout(() => {
    b.disabled = false;
    b.textContent = t('retranslate');
  }, 1500);
});

$('copyDiag').addEventListener('click', async (e) => {
  e.preventDefault();
  let d = await askTab({ type: 'nzs-diag' });
  if (!d) {
    await new Promise((r) => setTimeout(r, 500));
    d = await askTab({ type: 'nzs-diag' });
  }
  if (!d) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    d = {
      error: 'no answer from the video page',
      hint: 'refresh the video page (needed after the extension is updated or reloaded)',
      version: chrome.runtime.getManifest().version,
      page: tab?.url ? new URL(tab.url).hostname : ''
    };
  }
  await navigator.clipboard.writeText(JSON.stringify(d, null, 2));
  const a = $('copyDiag');
  a.textContent = t('copiedDiag');
  setTimeout(() => (a.textContent = t('copyDiag')), 1500);
});

// Shown once: the first time the popup opens with context-aware translation on
// (it's on by default), or the first time the user turns it on
async function ctxNoticeOnce() {
  const { ctxNoticeShown } = await chrome.storage.local.get('ctxNoticeShown');
  if (ctxNoticeShown) return;
  chrome.storage.local.set({ ctxNoticeShown: true });
  const n = $('ctxNotice');
  n.style.opacity = '1';
  n.hidden = false;
  setTimeout(() => (n.style.opacity = '0'), 6000);
  setTimeout(() => (n.hidden = true), 6700);
}
$('contextAware').addEventListener('change', (e) => e.target.checked && ctxNoticeOnce());
chrome.storage.sync.get({ contextAware: true }).then((s) => s.contextAware && ctxNoticeOnce());

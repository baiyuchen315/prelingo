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

function refreshUi() {
  $('llmBox').style.display = $('engine').value === 'llm' ? 'grid' : 'none';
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
    const base = $('apiBaseUrl').value.trim() || NZS_DEFAULTS.apiBaseUrl;
    let origin;
    try {
      origin = new URL(base).origin;
    } catch {
      setStatus(t('badUrl'), true);
      return;
    }

    const granted = await chrome.permissions.request({ origins: [origin + '/*'] });
    if (!granted) {
      setStatus(t('needPermission', { origin }), true);
      return;
    }

    await chrome.storage.sync.set({ apiBaseUrl: base, apiModel: $('apiModel').value.trim() });
    await chrome.storage.local.set({ apiKey: $('apiKey').value.trim() });
    setStatus(t('apiSaved'));
  });
}

function showLine(el, text, color = '') {
  el.textContent = text;
  el.style.color = color;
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
        'needs-click': [t('localNeedsClick'), '#d46b08'],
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
        reading: [t('ctxReading'), '#1677ff'],
        'needs-click': [t('ctxNeedsClick'), '#d46b08'],
        downloading: [t('ctxDownloading', { pct: c.progress || 0 }), '#1677ff'],
        unsupported: [t('ctxUnsupported'), '#8c8c8c'],
        'unsupported-lang': [t('ctxLangUnsupported'), '#8c8c8c'],
        error: [t('ctxError'), '#d46b08']
      };
      const [text, color] = m[c.status] || ['', ''];
      showLine(ctxEl, text, color);
      ctxEl.title = c.setting || '';
    }

    const el = $('prefetch');
    const site = s.site ? s.site + ' · ' : '';
    if (!s.tracks) {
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
setInterval(showTabStatus, 1000);

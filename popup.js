const $ = (id) => document.getElementById(id);
const simpleFields = ['enabled', 'engine', 'targetLang', 'position', 'fontSize', 'textColor', 'hideOriginal'];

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
}

async function init() {
  const s = await chrome.storage.sync.get(NZS_DEFAULTS);
  const { apiKey = '' } = await chrome.storage.local.get('apiKey');

  for (const id of simpleFields) writeValue(id, s[id]);
  $('apiBaseUrl').value = s.apiBaseUrl;
  $('apiModel').value = s.apiModel;
  $('apiKey').value = apiKey;
  refreshUi();

  // 普通设置：改了就保存
  for (const id of simpleFields) {
    $(id).addEventListener('input', async () => {
      refreshUi();
      await chrome.storage.sync.set({ [id]: readValue(id) });
      if (id === 'engine' && readValue(id) === 'llm' && !$('apiModel').value) {
        setStatus('请填写 AI 接口设置后点“保存”');
      } else {
        setStatus('已保存');
      }
    });
  }

  // AI 设置：点按钮保存，并申请访问该接口域名的权限
  $('saveApi').addEventListener('click', async () => {
    const base = $('apiBaseUrl').value.trim() || NZS_DEFAULTS.apiBaseUrl;
    let origin;
    try {
      origin = new URL(base).origin;
    } catch {
      setStatus('接口地址格式不对', true);
      return;
    }

    const granted = await chrome.permissions.request({ origins: [origin + '/*'] });
    if (!granted) {
      setStatus('需要允许访问 ' + origin + ' 才能调用该接口', true);
      return;
    }

    await chrome.storage.sync.set({ apiBaseUrl: base, apiModel: $('apiModel').value.trim() });
    await chrome.storage.local.set({ apiKey: $('apiKey').value.trim() });
    setStatus('AI 设置已保存');
  });
}

init();

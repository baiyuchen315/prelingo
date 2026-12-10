// 默认设置：content script、background、popup 共用
// apiKey 不放在这里，单独存在 chrome.storage.local（不随账号同步）
const NZS_DEFAULTS = {
  enabled: true,
  engine: 'local',           // 'local'（Chrome 离线翻译，不支持时自动用 Google）| 'google'（免费，无需 key）| 'llm'（OpenAI 兼容接口 / 本地模型）
  targetLang: 'zh-CN',       // 见下方 NZS_LANGS
  fontSize: 28,              // 中文字幕字号（px）
  textColor: '#ffd666',      // 中文字幕颜色
  position: 'above',         // 'above' 原字幕上方 | 'below' 原字幕下方
  hideOriginal: false,       // 只显示中文
  offsetY: 0,                // 上下微调（px），正数往上
  contextAware: false,       // 实验性：翻译前先通读整集（本地大模型 / AI 引擎），默认关闭
  apiBaseUrl: 'https://api.openai.com/v1',
  apiModel: ''
};

// 可选的目标语言：code 是 Google 翻译的语言代码，label 显示在设置里，prompt 给 AI 引擎用
const NZS_LANGS = [
  { code: 'zh-CN', label: '简体中文', prompt: '简体中文' },
  { code: 'zh-TW', label: '繁體中文', prompt: '繁体中文（台湾用语）' },
  { code: 'en', label: 'English', prompt: '英语' },
  { code: 'ja', label: '日本語', prompt: '日语' },
  { code: 'ko', label: '한국어', prompt: '韩语' },
  { code: 'es', label: 'Español', prompt: '西班牙语' },
  { code: 'fr', label: 'Français', prompt: '法语' },
  { code: 'de', label: 'Deutsch', prompt: '德语' },
  { code: 'it', label: 'Italiano', prompt: '意大利语' },
  { code: 'pt', label: 'Português', prompt: '葡萄牙语（巴西）' },
  { code: 'ru', label: 'Русский', prompt: '俄语' },
  { code: 'uk', label: 'Українська', prompt: '乌克兰语' },
  { code: 'pl', label: 'Polski', prompt: '波兰语' },
  { code: 'nl', label: 'Nederlands', prompt: '荷兰语' },
  { code: 'tr', label: 'Türkçe', prompt: '土耳其语' },
  { code: 'ar', label: 'العربية', prompt: '阿拉伯语' },
  { code: 'he', label: 'עברית', prompt: '希伯来语' },
  { code: 'hi', label: 'हिन्दी', prompt: '印地语' },
  { code: 'th', label: 'ไทย', prompt: '泰语' },
  { code: 'vi', label: 'Tiếng Việt', prompt: '越南语' },
  { code: 'id', label: 'Bahasa Indonesia', prompt: '印尼语' },
  { code: 'ms', label: 'Bahasa Melayu', prompt: '马来语' },
  { code: 'fil', label: 'Filipino', prompt: '菲律宾语' }
];

function nzsLang(code) {
  return NZS_LANGS.find((l) => l.code === code) || NZS_LANGS[0];
}

// New installs: translate into the browser's own language when we support it
(() => {
  try {
    const ui = (chrome.i18n.getUILanguage() || '').toLowerCase();
    const want = /^zh-(tw|hk|mo|hant)/.test(ui) ? 'zh-TW'
      : ui.startsWith('zh') ? 'zh-CN'
      : ui.startsWith('pt') ? 'pt'
      : ui === 'tl' ? 'fil'
      : ui.split('-')[0];
    if (NZS_LANGS.some((l) => l.code === want)) NZS_DEFAULTS.targetLang = want;
  } catch {
    /* keep zh-CN */
  }
})();

if (typeof self !== 'undefined') {
  self.NZS_DEFAULTS = NZS_DEFAULTS;
  self.NZS_LANGS = NZS_LANGS;
  self.nzsLang = nzsLang;
}

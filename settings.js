// 默认设置：content script、background、popup 共用
// apiKey 不放在这里，单独存在 chrome.storage.local（不随账号同步）
const NZS_DEFAULTS = {
  enabled: true,
  engine: 'google',          // 'google'（免费，无需 key）| 'llm'（OpenAI 兼容接口 / 本地模型）
  targetLang: 'zh-CN',       // 'zh-CN' 简体 | 'zh-TW' 繁体
  fontSize: 28,              // 中文字幕字号（px）
  textColor: '#ffd666',      // 中文字幕颜色
  position: 'above',         // 'above' 原字幕上方 | 'below' 原字幕下方
  hideOriginal: false,       // 只显示中文
  offsetY: 0,                // 上下微调（px），正数往上
  apiBaseUrl: 'https://api.openai.com/v1',
  apiModel: ''
};

if (typeof self !== 'undefined') self.NZS_DEFAULTS = NZS_DEFAULTS;

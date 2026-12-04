// 各网站的字幕适配：字幕显示在页面的哪些元素里
// parts：每个元素是一条（或一块）正在显示的字幕
// hide：开启“只显示中文”时要隐藏的原字幕容器
// shadow：字幕在 Shadow DOM 里（Disney+）
// timed：用截到的字幕文件按播放时间显示（YouTube 自动字幕会逐词滚动，按画面文字匹配不可靠）
// debounceMs：画面文字稳定这么久才逐句翻译，避免逐词滚动时反复请求
const NZS_SITES = [
  {
    id: 'netflix',
    name: 'Netflix',
    match: (h) => /(^|\.)netflix\.com$/.test(h),
    parts: '.player-timedtext-text-container',
    hide: '.player-timedtext'
  },
  {
    id: 'youtube',
    name: 'YouTube',
    match: (h) => /(^|\.)youtube\.com$/.test(h),
    parts: '.caption-window',
    hide: '.ytp-caption-window-container',
    timed: true,
    debounceMs: 600,
    captionsOn: () =>
      document.querySelector('.ytp-subtitles-button')?.getAttribute('aria-pressed') === 'true',
    videoId: () => {
      const v = new URL(location.href).searchParams.get('v');
      if (v) return v;
      const m = location.pathname.match(/\/(?:shorts|embed|live)\/([\w-]{6,})/);
      return m ? m[1] : '';
    }
  },
  {
    id: 'prime',
    name: 'Prime Video',
    match: (h) => /(^|\.)primevideo\.com$/.test(h) || /(^|\.)amazon\.[a-z.]+$/.test(h),
    parts: '.atvwebplayersdk-captions-text',
    hide: '.atvwebplayersdk-captions-overlay'
  },
  {
    id: 'disney',
    name: 'Disney+',
    match: (h) => /(^|\.)disneyplus\.com$/.test(h),
    parts: '.dss-subtitle-renderer-cue, .hive-subtitle-renderer-cue',
    shadow: true
  },
  {
    id: 'udemy',
    name: 'Udemy',
    match: (h) => /(^|\.)udemy\.com$/.test(h),
    parts: '[data-purpose="captions-cue-text"]',
    hide: '[data-purpose="captions-cue-text"]'
  },
  {
    id: 'coursera',
    name: 'Coursera',
    match: (h) => /(^|\.)coursera\.org$/.test(h),
    parts: '.vjs-text-track-display .vjs-text-track-cue',
    hide: '.vjs-text-track-display'
  },
  {
    id: 'vimeo',
    name: 'Vimeo',
    match: (h) => /(^|\.)vimeo\.com$/.test(h),
    parts: '.vp-captions',
    hide: '.vp-captions'
  }
];

// 没有专门适配的页面：只用 HTML5 原生字幕轨（<track>）
const NZS_GENERIC_SITE = { id: 'generic', name: '网页视频', match: () => true, parts: '' };

function nzsSiteFor(hostname) {
  return NZS_SITES.find((s) => s.match(hostname)) || NZS_GENERIC_SITE;
}

if (typeof self !== 'undefined') {
  self.NZS_SITES = NZS_SITES;
  self.nzsSiteFor = nzsSiteFor;
}

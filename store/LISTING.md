# Chrome Web Store listing — copy and paste

## Basics

- **Category**: Tools (or Education)
- **Language**: English (add 中文（简体）, 中文（繁體）, 日本語, 한국어, Español, Français, Deutsch as localized listings — the name and summary are already translated in `_locales/`)
- **Privacy policy URL**: https://github.com/baiyuchen315/prelingo/blob/main/PRIVACY.md
- **Homepage / support URL**: https://github.com/baiyuchen315/prelingo
- **Support**: https://github.com/baiyuchen315/prelingo/issues

---

## Detailed description — English

(Don't list site names here: the store rejects long lists of brand names as keyword spam. The supported sites are on GitHub.)

Prelingo shows a translation right next to the original subtitles on popular streaming and online-course sites — and it translates the whole episode before you get there, so the translation appears the instant each line does.

WHY PRELINGO
• Pre-translated: Prelingo picks up the episode's subtitle file and translates it ahead of time. No waiting for each line.
• Free, no API key: works out of the box. No sign-up, no ads, no account.
• Private by default: uses Chrome's built-in offline translator, so subtitles never leave your computer. If the offline model isn't ready or doesn't cover your language, it uses free Google Translate instead.
• Optional AI translation: one-click setup with a free Gemini key; the AI reads the whole episode first and keeps names and terms consistent.
• Context-aware translation (experimental, off by default): reads the episode first, so words like “cartel” are translated as a drug cartel, not the economics term. Runs on your device with Chrome's built-in AI (needs at least 16 GB of RAM).
• Open source (MIT): every line of code is on GitHub.

FEATURES
• Works on major streaming and online-course sites, including YouTube's auto-generated captions
• Translate into 23 languages, from any source language
• Translation above or below the original, or translation only
• Adjustable size, color and vertical position; works in fullscreen
• Episodes you've watched are cached, so rewatching is instant
• Optional: use your own AI model (OpenAI-compatible API, or a local model like Ollama or LM Studio) for more natural translations

HOW TO USE
1. Turn on the video's subtitles (on YouTube, press CC).
2. Press play. The translation appears automatically.
3. The first time, click “Enable on-device AI” in the popup (or anywhere on the video page) so Chrome can download its offline models once.

Prelingo is an independent open-source project and is not affiliated with any video service.

---

## 详细说明 — 简体中文

Prelingo 会在主流视频和网课网站的原字幕旁边显示翻译，而且会提前把整集字幕翻译好，每句字幕出现的瞬间译文就同时出现。

为什么选择 Prelingo
• 提前翻译：自动获取整集字幕文件并预先翻译，不用一句一句等。
• 免费，无需 API Key：装好即用，不用注册，没有广告。
• 默认保护隐私：使用 Chrome 内置的离线翻译，字幕不会离开你的电脑。离线模型还没就绪或不支持你的语言时，自动改用免费的 Google 翻译。
• 可选 AI 翻译：一键用免费的 Gemini Key 启用，AI 会先通读整集，人名和术语前后一致。
• 结合上下文翻译（实验性，默认关闭）：翻译前先通读整集，cartel 这类词会按剧情译成“贩毒集团”，而不是“卡特尔”。用 Chrome 内置 AI 在本机完成（需要至少 16 GB 内存）。
• 开源（MIT 协议）：全部代码公开在 GitHub。

功能
• 支持主流视频和网课网站，包括 YouTube 自动生成的字幕
• 可翻译成 23 种语言，原字幕语言自动识别
• 译文可显示在原字幕上方或下方，也可只显示译文
• 可调字号、颜色和上下位置；支持全屏
• 看过的剧集会缓存，重看时立即显示
• 可选：接入自己的 AI 模型（OpenAI 兼容接口，或 Ollama、LM Studio 等本地模型），译文更自然

使用方法
1. 打开视频的字幕（YouTube 点 CC 按钮）。
2. 开始播放，译文会自动出现。
3. 第一次使用时，在弹窗里点“启用本地 AI”（或在视频页面任意点一下），让 Chrome 下载一次离线模型。

Prelingo 是独立的开源项目，与任何视频服务均无关联。

---

## Privacy practices tab

**Single purpose**
Show a translation of the subtitles on video sites next to the original subtitles.

**Permission justifications**
- `storage`: Saves the user's settings (translation engine, target language, display style), their optional AI API key, and a cache of translated subtitles so episodes don't need translating again.
- Host permissions for netflix.com, youtube.com, primevideo.com, amazon.com/gp/video, disneyplus.com, udemy.com, coursera.org, vimeo.com: Read the subtitle text shown or downloaded by the video player on these sites and display the translation on top of the video. Nothing else on these pages is read.
- Host permission for translate.googleapis.com: Sends subtitle text to Google Translate when the user chooses that engine, or as a fallback when Chrome's offline translator isn't available.
- Optional host permissions (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`): Requested only when the user saves their own AI model settings, and only for the API address they entered, so the extension can send subtitle text to that API.

**Remote code**: No, I am not using remote code.

**Data usage** — check: "Website content" (subtitle text only).
Certify: data is not sold to third parties; not used or transferred for purposes unrelated to the item's single purpose; not used to determine creditworthiness or for lending.

<img src="icons/icon128.png" width="96" alt="Prelingo">

# Prelingo

[<img src="https://img.shields.io/badge/Chrome%20Web%20Store-Install-4285F4?logo=googlechrome&logoColor=white" alt="Available in the Chrome Web Store" height="28">](https://chromewebstore.google.com/detail/kagmccmfljbdendgccjjgmgmjmnbmodb)
[<img src="https://img.shields.io/github/v/release/baiyuchen315/prelingo?label=Download&color=6d5dfc" alt="Latest release" height="28">](https://github.com/baiyuchen315/prelingo/releases/latest)

**Free, open-source dual subtitles for Netflix, YouTube & more. Whole episodes are pre-translated, so there's zero delay. No API key, no account.**

- **Pre-translated**: grabs the episode's subtitle file and translates it all before you get there
- **Free & private**: translates on your device with Chrome's built-in offline model (Chrome 138+); falls back to free Google Translate when needed — no API key, no sign-up, no ads
- **Context-aware translation**: reads the whole episode first so words like “cartel” come out as *drug cartel*, not the economics term — on-device with Chrome's built-in AI, or as an episode glossary with your own AI model. The on-device model runs on your computer's memory: **at least 16 GB of RAM**, plus about 22 GB of free disk space for a one-time download
- **Open source**: MIT licensed
- **23 target languages**, 7 sites (Netflix, YouTube, Prime Video, Disney+, Udemy, Coursera, Vimeo)
- Interface in English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch
- Optional: plug in any OpenAI-compatible model, including local ones (Ollama, LM Studio)

---

## 中文说明

Prelingo 是一个免费、开源的 Chrome 插件：把 Netflix、YouTube、Prime Video、Disney+ 等网站正在播放的字幕**提前翻译**成中文（也支持其他 20 多种语言），和原字幕一起显示成双语字幕。不用 API key，不用注册。适合在没有中文字幕的地区看剧（比如美区 Netflix 的《绝命毒师》），也适合看外语网课。

## 支持的网站

| 网站 | 提前翻译（零延迟） | 说明 |
|---|---|---|
| Netflix | ✅ | 截取整集 TTML 字幕 |
| YouTube | ✅ | 截取字幕文件，按播放时间显示；自动生成的字幕会合并成短句再翻译 |
| Prime Video | ✅（实验） | 截取 TTML 字幕 |
| Disney+ | ✅（实验） | 截取分段 WebVTT 字幕，支持 Shadow DOM 播放器 |
| Udemy | 逐句 | 读取画面字幕 |
| Coursera | 逐句 | 读取画面字幕 / 原生字幕轨 |
| Vimeo | 逐句 | 读取画面字幕 / 原生字幕轨 |

“实验”表示只在模拟页面上测过，真实网站改版后可能要调整，欢迎反馈。

## 功能

- **整集提前翻译，零延迟**：开启字幕时自动截取整集字幕文件，从当前播放位置开始批量翻译，字幕出现的瞬间直接显示中文
- **结合上下文翻译**：翻译前先通读整集，找出在本剧里有特殊含义的词。比如《风骚律师》里的 cartel 会按“贩毒集团”来译，而不是经济学里的“卡特尔”。不需要为每部剧单独配置：
  - 离线 / Google 引擎：用 Chrome 内置的本地 AI（Gemini Nano）理解上下文，把有歧义的词就地改得更明确（cartel → drug cartel），把法律、医学、警务等行业术语换成同义的通俗说法（divertee → defendant in the diversion program，否则会被直译成“改道人”），把会被直译错的习惯说法换成直白说法（饭后说 the least I can do is the dishes → wash the dishes，否则会译成“菜肴”），给酒、食物、品牌等名称补上类别（Calvados → Calvados apple brandy，译出来观众才知道是苹果白兰地），再交给翻译引擎。人名和地名不会被改动。修改分两种：保留原词补说明的（drug cartel、Calvados apple brandy）直接采用；把词换掉的（术语、习惯说法）要先通过检验：改后句子不能有明显语法错误，而且原句和改后的句子各自翻译过去再翻回来，由本地 AI 比较，改后的回译更接近原意才采用。用离线引擎时，回译只用本机已有的反向翻译模型，没有就跳过这类修改，不会把字幕发到网上整集分段读完，不会漏句。
  - 先理解场景再判断：本地 AI 会根据前后台词推断每个场景在发生什么（比如饭后收拾桌子）。在 Netflix 上，插件还会在后台读取英文听障字幕（[CC]）里的声音描述（如 [dishes clattering]）作为场景线索，这条字幕只用来理解剧情，不会显示。视频画面受版权保护读不到，所以场景只能从文字里推断完全在本机运行。支持英、日、西、德、法语原字幕
  - **硬件要求**：本地模型占用你电脑的内存运行，需要**至少 16 GB 内存**，第一次使用还要下载一次模型（约 22 GB 空闲磁盘），需要电脑版 Chrome。不满足时自动照常翻译。装好插件后第一次打开弹窗（或第一次手动开启这个功能）时，弹窗里会提示一次
  - AI 引擎：先让模型通读整集，整理剧情背景和人名、行业术语表，之后每段翻译都按这张表来，全集译名一致
  - 不耽误播放：先照常翻译，本地 AI 在后台读完后只改受影响的句子，并在视频右上角提示一下
  - 第一次使用需要下载本地 AI（Chrome 的规定，必须由一次点击触发）：在弹窗里点“启用本地 AI”，或者在视频页面随便点一下（比如按播放）都行，之后不再需要
  - 可在弹窗里关掉
- **重看不再翻译**：每集的译文存在本机（最近 30 集），再看同一集直接读取
- 没截到字幕文件时，自动退回逐句实时翻译
- 三种翻译引擎
  - **Chrome 离线翻译（默认）**：用 Chrome 138 以上自带的本地模型，在你的电脑上翻译，不联网、不限流，字幕不会发给任何服务器。第一次用某种语言时，在视频页面点一下就会下载该语言的模型；下载完成前、或遇到离线模型不支持的语言（马来语、菲律宾语）时，自动改用 Google
  - **Google 翻译**：免费，不需要注册或 key，装好即用
  - **AI 模型**：任意 OpenAI 兼容接口，例如 OpenAI、DeepSeek、OpenRouter，或者本地的 Ollama / LM Studio。批量翻译时整段一起送，译文更连贯
- **23 种目标语言**：简体中文、繁體中文、English、日本語、한국어、Español、Français、Deutsch、Italiano、Português、Русский、Українська、Polski、Nederlands、Türkçe、العربية、עברית、हिन्दी、ไทย、Tiếng Việt、Bahasa Indonesia、Bahasa Melayu、Filipino。原字幕语言自动识别。阿拉伯语、希伯来语从右往左显示
- 可调字号、颜色、位置和上下微调；中文按视频居中（不受侧边栏影响）；可以只显示中文
- 支持全屏；同一句只翻译一次（缓存）
- 插件界面支持 8 种语言，跟随浏览器语言自动切换；新安装时，目标语言默认是浏览器的语言

## 安装

**Chrome 网上应用店（推荐）**：点上方的 Install 按钮，一键安装并自动更新。

**手动安装（开发者模式）**：

1. 在 [Releases](https://github.com/baiyuchen315/prelingo/releases/latest) 下载最新的 zip 并解压（或 `git clone`）
2. Chrome 打开 `chrome://extensions/`
3. 打开右上角 **开发者模式**
4. 点 **加载已解压的扩展程序**，选择本项目文件夹
5. 打开视频，**先打开英文字幕**（YouTube 点 CC 按钮），开始播放，中文字幕会自动出现
6. 点插件图标可以看到离线模型状态、当前网站和预翻译进度。显示“逐句翻译”时，刷新一下页面通常就能提前翻译

Edge、Arc、Brave 等 Chromium 浏览器同样适用。

## 使用 AI 引擎

点浏览器工具栏里的插件图标，引擎选“AI 模型”，填写：

| 服务 | 接口地址 | 模型示例 |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | 你账号可用的模型名 |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenRouter | `https://openrouter.ai/api/v1` | 任意模型 ID |
| Ollama（本地） | `http://localhost:11434/v1` | `qwen2.5:7b` 等，Key 留空 |
| LM Studio（本地） | `http://localhost:1234/v1` | 已加载的模型名，Key 留空 |

点“保存 AI 设置”时，浏览器会请求访问该接口域名的权限，允许即可。

## 工作原理

1. `page-hook.js` 在页面里监听播放器自己下载的字幕文件（TTML、WebVTT、YouTube json3/srv3），插件本身不额外请求视频网站
2. `subtitle-parser.js` 把字幕文件解析成带时间的一句句文本，去重后从当前播放位置开始分批（每批最多 40 句）翻译
3. `sites.js` 记录每个网站的字幕显示在哪些元素里。播放时读取画面上的字幕（YouTube 按播放时间取当前字幕），在预翻译表里查到译文后立刻叠加显示；查不到时再逐句翻译
4. 其他网站如果用的是 HTML5 原生字幕轨（`<track>`），也能逐句翻译

插件不下载、不保存视频；字幕文本和译文只存在你自己的浏览器里。

### 添加新网站

在 `sites.js` 里加一项，填上网站域名和字幕元素的 CSS 选择器，再把域名加进 `manifest.json` 的 `matches`。欢迎提 PR。

## 隐私

- 用 Chrome 离线翻译时，字幕完全不出你的电脑
- 用 Google 或 AI 接口时，字幕文字（预翻译时是整集字幕）只发给你选择的那个服务；AI 引擎还会带上网页标题（通常是剧名），方便模型理解剧情
- “结合上下文翻译”用的本地 AI 完全在本机运行
- API Key 只存在本机浏览器（`chrome.storage.local`），不会同步或上传
- 没有统计、没有广告

## 已知限制

- 依赖各网站播放器的页面结构，网站改版后可能需要更新 `sites.js` 里的选择器
- Google 翻译用的是公开的非官方接口，请求过多时可能被临时限流
- 刚打开视频的头几秒，整集还在翻译中，个别字幕会走逐句翻译（Google 一般几百毫秒）
- YouTube 自动生成的字幕是按停顿和长度断句的，和 YouTube 自己的滚动字幕节奏不完全一致
- 只能翻译文字字幕，不支持图片字幕

## 计划

- [x] 预取整集字幕文件，提前翻译，做到零延迟
- [x] 支持 YouTube、Prime Video、Disney+、Udemy、Coursera、Vimeo
- [x] 支持 20 多种目标语言
- [x] Chrome 离线翻译（不联网、不用 API）
- [x] 插件界面多语言
- [x] 结合上下文翻译（本地 AI 消歧义 / AI 引擎整集术语表）
- [ ] 支持 Max、Hulu 等更多网站
- [ ] 单词点击查词
- [x] 发布到 Chrome 网上应用店

欢迎提 Issue 和 PR。

## 免责声明

Prelingo 与 Netflix、YouTube、Amazon、Disney 等公司无关。仅供个人学习和观看辅助使用。

## 许可证

[MIT](LICENSE)

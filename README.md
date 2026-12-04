# Netflix 中文字幕翻译（Netflix ZH Subs）

一个免费、开源的 Chrome 插件：把 Netflix 正在播放的字幕**实时翻译成中文**，和原字幕一起显示成双语字幕。适合在美区等没有中文字幕的地区看剧（比如《绝命毒师》）。

## 功能

- 实时翻译 Netflix 当前显示的字幕，中文显示在原字幕上方或下方
- 两种翻译引擎
  - **Google 翻译**：免费，不需要注册或 key，装好即用
  - **AI 模型**：任意 OpenAI 兼容接口，例如 OpenAI、DeepSeek、OpenRouter，或者本地的 Ollama / LM Studio。会带上前几句字幕当上下文，译文更自然
- 简体 / 繁体可选；可调字号、颜色、位置；可以只显示中文
- 支持全屏；同一句只翻译一次（缓存）

## 安装（开发者模式）

1. 下载本项目并解压（或 `git clone`）
2. Chrome 打开 `chrome://extensions/`
3. 打开右上角 **开发者模式**
4. 点 **加载已解压的扩展程序**，选择本项目文件夹
5. 打开 Netflix，**先打开英文字幕**，开始播放，中文字幕会自动出现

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

插件读取 Netflix 播放器里正在显示的字幕文字（`.player-timedtext`），交给后台翻译，再把译文叠加在画面上。它不下载、不保存视频或字幕文件。

## 隐私

- 字幕文字会发给你选择的翻译服务（Google 或你填写的 AI 接口），除此之外不发给任何地方
- API Key 只存在本机浏览器（`chrome.storage.local`），不会同步或上传
- 没有统计、没有广告

## 已知限制

- 依赖 Netflix 播放器的页面结构，Netflix 改版后可能需要更新选择器
- Google 翻译用的是公开的非官方接口，请求过多时可能被临时限流
- 翻译在字幕出现后才开始，Google 一般几百毫秒；AI 引擎取决于模型速度
- 只能翻译文字字幕，不支持图片字幕

## 计划

- [ ] 预取整集字幕文件，提前翻译，做到零延迟
- [ ] 支持 YouTube、Disney+、Max 等网站
- [ ] 单词点击查词
- [ ] 发布到 Chrome 网上应用店

欢迎提 Issue 和 PR。

## 免责声明

本项目与 Netflix, Inc. 无关。仅供个人学习和观看辅助使用。

## 许可证

[MIT](LICENSE)

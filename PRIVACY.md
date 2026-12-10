# Prelingo Privacy Policy

_Last updated: December 6, 2026_

Prelingo is a free, open-source browser extension that shows translated subtitles next to the original subtitles on video sites. This policy explains what data it handles. The full source code is public at https://github.com/baiyuchen315/prelingo, so every statement here can be checked.

## What Prelingo does not do

- No accounts, no sign-up.
- No analytics, tracking, advertising or telemetry of any kind.
- No data is sold, shared with third parties for their own purposes, or used for anything other than translating subtitles.
- Prelingo does not read your browsing history, passwords, payment details or the content of pages other than subtitles on supported video sites.

## Data Prelingo handles

**Subtitle text.** On supported video sites (Netflix, YouTube, Prime Video, Disney+, Udemy, Coursera, Vimeo), Prelingo reads the subtitle text the video player shows or downloads, so it can translate it. Where it goes depends on the translation engine you choose:

| Engine | Where subtitle text goes |
|---|---|
| Chrome offline (default) | Nowhere. Translation happens on your device using Chrome's built-in model. |
| Google Translate | Sent to Google's translation service (`translate.googleapis.com`) to be translated. Google's privacy policy applies to that request. Prelingo also uses Google Translate temporarily when the offline model isn't available yet or doesn't support your language. |
| AI model | Sent to the API address you enter yourself (for example OpenAI, DeepSeek, OpenRouter, or a model running on your own computer), together with the page title (usually the show or video name) so the model can read the episode and keep names and terms consistent. That provider's privacy policy applies. If you use Google's free Gemini tier, Google's terms may allow it to use submitted text to improve its products. If an online AI service keeps failing, the affected lines are translated with Google Translate in the meantime and retried with the AI later; this never happens with a model on your own computer. |

**Context-aware translation.** With the Chrome offline or Google engine, Prelingo can first let Chrome's built-in on-device AI (Gemini Nano) read the episode's subtitles and the page title to spot words that mean something special in the story. On Netflix it also reads the episode's closed-caption track (sound descriptions such as “[dishes clattering]”), downloaded from Netflix just as the video player would, to understand what is happening in each scene; it is never shown. With the Chrome offline engine this runs entirely on your device; nothing is sent anywhere. With your own AI model, these sound descriptions are included in the subtitle text sent to it. You can turn it off in the extension popup.

Only subtitle text (and, for your own AI model, the page title) is sent — never the video, the page address of what you watch, or anything that identifies you.

**Settings.** Your choices (engine, target language, font size, colors, position) are stored with `chrome.storage.sync`, which Chrome may sync between your own signed-in browsers.

**API key.** If you use an AI model, your API key is stored only on your device with `chrome.storage.local`. It is not synced and is only sent to the API address you entered.

**Translation cache.** Translations of recently watched episodes (up to 30) are stored on your device with `chrome.storage.local` so rewatching doesn't need to translate again. You can clear it by removing the extension or clearing its data in Chrome.

## Permissions

- **storage**: save your settings, API key and translation cache on your device.
- **Access to supported video sites**: read subtitles and show the translation on top of the video.
- **Access to `translate.googleapis.com`**: Google Translate engine.
- **Optional access to an AI API address**: requested only when you save AI settings, and only for the address you entered.

## Children

Prelingo is a general-audience tool and does not knowingly collect any personal information from anyone, including children.

## Changes

Changes to this policy are published in this file, and the full history is visible in the repository.

## Contact

Questions or concerns: open an issue at https://github.com/baiyuchen315/prelingo/issues

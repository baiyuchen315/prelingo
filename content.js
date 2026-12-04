(() => {
  let settings = { ...NZS_DEFAULTS };
  let overlay = null;
  let lastText = '';
  let lastTranslation = '';
  let requestId = 0;
  let scheduled = false;
  let errorTimer = null;
  const history = []; // 最近几句原文，给 AI 引擎当上下文

  // ---------- 设置 ----------
  chrome.storage.sync.get(NZS_DEFAULTS).then((s) => {
    settings = { ...NZS_DEFAULTS, ...s };
    applyGlobalClasses();
    schedule();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [k, { newValue }] of Object.entries(changes)) settings[k] = newValue;
    applyGlobalClasses();
    lastText = ''; // 设置变了，当前这句重新翻译
    schedule();
  });

  function applyGlobalClasses() {
    document.documentElement.classList.toggle(
      'nzs-hide-original',
      Boolean(settings.enabled && settings.hideOriginal)
    );
  }

  // ---------- 读取 Netflix 当前字幕 ----------
  function readSubtitle() {
    const root = document.querySelector('.player-timedtext');
    if (!root) return { text: '', rect: null };

    const boxes = root.querySelectorAll('.player-timedtext-text-container');
    const lines = [];
    let rect = null;

    boxes.forEach((box) => {
      const t = (box.innerText || box.textContent || '').trim();
      if (!t) return;
      lines.push(t);
      const r = box.getBoundingClientRect();
      if (r.width && r.height) {
        rect = rect
          ? {
              top: Math.min(rect.top, r.top),
              bottom: Math.max(rect.bottom, r.bottom)
            }
          : { top: r.top, bottom: r.bottom };
      }
    });

    return { text: lines.join('\n'), rect };
  }

  // ---------- 叠加层 ----------
  function ensureOverlay() {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'nzs-overlay';
    }
    // 全屏时必须挂在全屏元素里才看得见
    const host = document.fullscreenElement || document.body;
    if (overlay.parentNode !== host) host.appendChild(overlay);
    return overlay;
  }

  function place(el, rect) {
    el.style.top = '';
    el.style.bottom = '';
    const vh = window.innerHeight;

    if (!rect) {
      el.style.bottom = '12vh';
      return;
    }
    if (settings.hideOriginal) {
      el.style.bottom = Math.max(vh - rect.bottom, 0) + 'px';
    } else if (settings.position === 'below') {
      el.style.top = rect.bottom + 6 + 'px';
    } else {
      el.style.bottom = vh - rect.top + 6 + 'px';
    }
  }

  function render(text, rect, isError = false) {
    const el = ensureOverlay();
    if (!text) {
      el.style.display = 'none';
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.classList.toggle('nzs-error', isError);
    el.style.fontSize = settings.fontSize + 'px';
    el.style.color = isError ? '' : settings.textColor;
    el.style.display = 'block';
    place(el, rect);
  }

  function showError(message, rect) {
    render('[翻译失败] ' + message, rect, true);
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => {
      if (overlay?.classList.contains('nzs-error')) render('', null);
    }, 4000);
  }

  // ---------- 主流程 ----------
  async function update() {
    scheduled = false;

    if (!settings.enabled) {
      render('', null);
      return;
    }

    const { text, rect } = readSubtitle();

    if (text === lastText) {
      // 字幕没变，只跟随位置（比如进出全屏、控制栏出现）
      if (text && lastTranslation && overlay?.style.display === 'block' &&
          !overlay.classList.contains('nzs-error')) {
        ensureOverlay();
        place(overlay, rect);
      }
      return;
    }

    lastText = text;
    lastTranslation = '';

    if (!text) {
      render('', null);
      return;
    }

    const id = ++requestId;
    const context = history.slice(-3);
    history.push(text);
    if (history.length > 10) history.shift();

    let resp;
    try {
      resp = await chrome.runtime.sendMessage({ type: 'nzs-translate', text, context });
    } catch (e) {
      // 插件刚更新/重载时会出现，刷新页面即可
      if (id === requestId) showError('插件已更新，请刷新页面', rect);
      return;
    }

    if (id !== requestId) return; // 已经切到下一句了，丢弃旧结果

    const current = readSubtitle();
    if (!resp?.ok) {
      showError(resp?.error || '未知错误', current.rect);
      return;
    }
    lastTranslation = resp.translation;
    render(resp.translation, current.rect || rect);
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  }

  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true
  });

  document.addEventListener('fullscreenchange', () => {
    if (overlay) ensureOverlay();
    schedule();
  });
  window.addEventListener('resize', schedule);
})();

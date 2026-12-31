/* Shotloom 首页交互：无依赖、自包含。
   动画参考 BeefTV (beeftv.app) 的 progressive enhancement 做法：
   - 滚动进入的淡入上移动画（400ms，逐项 120ms 错开，主视觉 1000ms）
   - 数据条数字滚动
   - 演示短片用自定义播放按钮 / 声音 / 全屏，离开视口自动暂停
   - 可折叠问答、灯箱、语言切换、复制命令
   所有内容在没有 JS 或 prefers-reduced-motion 下仍然可见。 */
(() => {
  'use strict';

  const doc = document.documentElement;
  const LANG_KEY = 'shotloom-web-lang';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const TITLES = {
    zh: 'Shotloom，新一代 AI 影像工作台',
    en: 'Shotloom, the new AI workspace for moving images',
  };
  const DESCRIPTIONS = {
    zh: 'Shotloom 是面向 AI 影像创作的桌面工作台：无限画布、AI 生成、3D 预演和视频剪辑放进同一个项目。',
    en: 'Shotloom is a desktop workspace for AI filmmaking: an infinite canvas, AI generation, 3D previs and video editing in one project.',
  };

  let currentLang = doc.dataset.lang === 'en' ? 'en' : 'zh';

  /* ------------------------------------------------------------------ *
   * 语言切换
   * ------------------------------------------------------------------ */

  function applyLanguage(lang) {
    currentLang = lang === 'en' ? 'en' : 'zh';
    doc.dataset.lang = currentLang;
    doc.lang = currentLang === 'en' ? 'en' : 'zh-CN';

    document.querySelectorAll('[data-en]').forEach((el) => {
      if (!el.dataset.zhText) el.dataset.zhText = el.textContent;
      el.textContent = currentLang === 'en' ? el.dataset.en : el.dataset.zhText;
    });

    document.querySelectorAll('[data-en-aria]').forEach((el) => {
      if (!el.dataset.zhAria) el.dataset.zhAria = el.getAttribute('aria-label') || '';
      el.setAttribute('aria-label', currentLang === 'en' ? el.dataset.enAria : el.dataset.zhAria);
    });

    document.querySelectorAll('img[data-src-zh][data-src-en]').forEach((img) => {
      const next = currentLang === 'en' ? img.dataset.srcEn : img.dataset.srcZh;
      if (next && img.getAttribute('src') !== next) img.setAttribute('src', next);
      const alt = currentLang === 'en' ? img.dataset.altEn : img.dataset.altZh;
      if (alt) img.setAttribute('alt', alt);
    });

    document.title = TITLES[currentLang];
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTIONS[currentLang]);

    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === currentLang));
    });

    try {
      localStorage.setItem(LANG_KEY, currentLang);
    } catch (error) {}

    refreshLightbox();
    refreshCopyLabels();
    syncDemoLabels();
  }

  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.lang;
      if (next === currentLang) return;
      if (reducedMotion.matches) {
        applyLanguage(next);
        return;
      }
      // Brief fade so the language swap reads as a state change instead of a jump.
      doc.classList.add('lang-swap');
      window.setTimeout(() => {
        applyLanguage(next);
        requestAnimationFrame(() => doc.classList.remove('lang-swap'));
      }, 90);
    });
  });

  /* ------------------------------------------------------------------ *
   * 顶部导航（移动端展开）
   * ------------------------------------------------------------------ */

  const header = document.querySelector('[data-header]');
  const navToggle = document.querySelector('[data-nav-toggle]');
  if (header && navToggle) {
    const closeNav = (restoreFocus = false) => {
      const wasOpen = header.hasAttribute('data-menu-open');
      header.removeAttribute('data-menu-open');
      navToggle.setAttribute('aria-expanded', 'false');
      navToggle.setAttribute('aria-label', currentLang === 'en' ? 'Open navigation' : '打开导航');
      if (wasOpen && !reducedMotion.matches) {
        header.setAttribute('data-menu-closing', '');
        window.setTimeout(() => {
          header.removeAttribute('data-menu-closing');
        }, 140);
      }
      if (wasOpen && restoreFocus) navToggle.focus();
    };
    navToggle.addEventListener('click', () => {
      const open = !header.hasAttribute('data-menu-open');
      header.removeAttribute('data-menu-closing');
      header.toggleAttribute('data-menu-open', open);
      navToggle.setAttribute('aria-expanded', String(open));
      navToggle.setAttribute(
        'aria-label',
        open
          ? currentLang === 'en'
            ? 'Close navigation'
            : '关闭导航'
          : currentLang === 'en'
            ? 'Open navigation'
            : '打开导航',
      );
    });
    header.querySelectorAll('.nav a').forEach((link) => link.addEventListener('click', () => closeNav()));
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeNav(true);
    });
    document.addEventListener('click', (event) => {
      if (!header.contains(event.target)) closeNav();
    });
    window.matchMedia('(min-width: 1024px)').addEventListener('change', () => closeNav());
  }

  /* ------------------------------------------------------------------ *
   * 入场动画 + 数据条数字滚动
   * ------------------------------------------------------------------ */

  const statNumbers = Array.from(document.querySelectorAll('[data-count-to]'));
  const statsFormat = new Intl.NumberFormat(currentLang === 'en' ? 'en-US' : 'zh-CN');

  function animateStats() {
    statNumbers.forEach((el) => {
      const target = Number(el.dataset.countTo);
      if (!Number.isFinite(target)) return;
      if (reducedMotion.matches) {
        el.textContent = statsFormat.format(target);
        return;
      }
      const startedAt = performance.now();
      const duration = 1200;
      const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
      const tick = (now) => {
        const progress = Math.min(1, (now - startedAt) / duration);
        el.textContent = statsFormat.format(Math.round(target * easeOutExpo(progress)));
        if (progress < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  let entryObserver;
  function configureEntries() {
    entryObserver?.disconnect();
    document.body.classList.remove('motion-ready');

    // 主视觉里的文案按顺序错开 120ms
    document.querySelectorAll('.hero-copy [data-enter]').forEach((element, index) => {
      element.style.setProperty('--enter-delay', `${index * 120}ms`);
    });

    // 功能面板：让文案与截图各自入场，先截图后文案（同 BeefTV）
    document.querySelectorAll('.feature').forEach((feature) => {
      feature.removeAttribute('data-enter');
      feature.querySelectorAll('.feature-copy, .visual').forEach((child, index) => {
        child.setAttribute('data-enter', '');
        child.style.setProperty('--enter-delay', `${index * 120}ms`);
      });
    });

    if (reducedMotion.matches || !('IntersectionObserver' in window)) {
      document.querySelectorAll('[data-enter]').forEach((element) => element.classList.add('entered'));
      statNumbers.forEach((el) => {
        el.textContent = statsFormat.format(Number(el.dataset.countTo));
      });
      return;
    }

    let statsAnimated = false;
    entryObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('entered');
          entryObserver.unobserve(entry.target);
          if (entry.target.hasAttribute('data-stats') && !statsAnimated) {
            statsAnimated = true;
            animateStats();
          }
        }
      },
      { threshold: 0.08, rootMargin: '0px 0px -24px 0px' },
    );
    document.querySelectorAll('[data-enter]').forEach((element) => entryObserver.observe(element));
    document.body.classList.add('motion-ready');
  }
  configureEntries();
  reducedMotion.addEventListener('change', configureEntries);

  /* ------------------------------------------------------------------ *
   * 演示短片播放器
   * ------------------------------------------------------------------ */

  const demo = document.querySelector('[data-demo]');
  const demoVideo = document.querySelector('#demo-video');
  const demoToggle = document.querySelector('[data-demo-toggle]');
  const demoSound = document.querySelector('[data-demo-sound]');
  const demoFullscreen = document.querySelector('[data-demo-fullscreen]');
  const demoPlay = document.querySelector('[data-demo-play]');

  function syncDemoLabels() {
    if (!demoVideo) return;
    const playing = !demoVideo.paused && !demoVideo.ended;
    const zh = currentLang !== 'en';
    if (demoToggle) demoToggle.textContent = zh ? (playing ? '暂停' : '播放') : playing ? 'Pause' : 'Play';
    if (demoSound) {
      const soundOn = !demoVideo.muted;
      const label = zh ? (soundOn ? '关闭声音' : '开启声音') : soundOn ? 'Sound off' : 'Sound on';
      demoSound.textContent = label;
      demoSound.setAttribute('aria-pressed', String(soundOn));
    }
    if (demoPlay) {
      demoPlay.setAttribute('aria-label', zh ? '播放演示短片' : 'Play demo film');
    }
    if (demo) demo.dataset.state = playing ? 'playing' : 'idle';
  }

  if (demo && demoVideo) {
    const start = () => {
      const promise = demoVideo.play();
      if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    };
    const toggle = () => {
      if (demoVideo.paused) start();
      else demoVideo.pause();
    };
    demoPlay?.addEventListener('click', start);
    demoToggle?.addEventListener('click', toggle);
    demoVideo.addEventListener('click', toggle);
    demoSound?.addEventListener('click', () => {
      demoVideo.muted = !demoVideo.muted;
      if (!demoVideo.paused && demoVideo.muted) syncDemoLabels();
      else syncDemoLabels();
    });
    demoFullscreen?.addEventListener('click', () => {
      if (document.fullscreenElement) void document.exitFullscreen?.();
      else void (demoVideo.requestFullscreen?.() || demo.requestFullscreen?.());
    });
    demoVideo.addEventListener('play', syncDemoLabels);
    demoVideo.addEventListener('pause', syncDemoLabels);
    demoVideo.addEventListener('ended', syncDemoLabels);
    demoVideo.addEventListener('volumechange', syncDemoLabels);

    // 离开视口时暂停播放，不自动播放下一个
    if ('IntersectionObserver' in window) {
      const mediaObserver = new IntersectionObserver(
        (entries) => {
          for (const { target, isIntersecting } of entries) {
            if (!isIntersecting && !target.paused) target.pause();
          }
        },
        { threshold: 0.15 },
      );
      mediaObserver.observe(demoVideo);
    }
    syncDemoLabels();
  }

  /* ------------------------------------------------------------------ *
   * 图片灯箱（按 data-gallery 分组翻页）
   * ------------------------------------------------------------------ */

  let refreshLightbox = () => {};

  const dialog = document.querySelector('[data-lightbox-dialog]');
  if (dialog && typeof dialog.showModal === 'function') {
    const image = dialog.querySelector('[data-lightbox-image]');
    const video = dialog.querySelector('[data-lightbox-video]');
    const caption = dialog.querySelector('[data-lightbox-caption]');
    const closeBtn = dialog.querySelector('[data-lightbox-close]');
    const prevBtn = dialog.querySelector('[data-lightbox-prev]');
    const nextBtn = dialog.querySelector('[data-lightbox-next]');
    let scope = null;
    let group = [];
    let index = 0;

    const itemOf = (trigger) => {
      const img = trigger.querySelector('img');
      const flagged = currentLang === 'en' ? trigger.dataset.srcEn : trigger.dataset.srcZh;
      const src = img ? img.getAttribute('src') || img.dataset.srcZh || '' : flagged || '';
      const zh = trigger.dataset.captionZh || img?.dataset.altZh || img?.alt || '';
      const en = trigger.dataset.captionEn || img?.dataset.altEn || zh;
      return { src, video: trigger.dataset.video || '', zh, en };
    };

    const captionText = (item) => (currentLang === 'en' ? item.en : item.zh);

    const render = () => {
      const item = group[index];
      if (!item) return;
      const isVideo = Boolean(item.video && video);
      if (image) {
        image.hidden = isVideo;
        if (!isVideo) {
          if (image.getAttribute('src') !== item.src) image.setAttribute('src', item.src);
          image.alt = captionText(item);
        }
      }
      if (video) {
        video.hidden = !isVideo;
        if (isVideo && video.getAttribute('src') !== item.video) {
          video.setAttribute('src', item.video);
          try {
            video.load();
            void video.play().catch(() => {});
          } catch (error) {}
        } else if (!isVideo && !video.paused) {
          video.pause();
        }
      }
      caption.textContent = `${captionText(item)} · ${String(index + 1).padStart(2, '0')} / ${String(group.length).padStart(2, '0')}`;
      const single = group.length < 2;
      if (prevBtn) prevBtn.hidden = single;
      if (nextBtn) nextBtn.hidden = single;
    };

    const collect = (container) =>
      Array.from(container.querySelectorAll('[data-gallery-item]'))
        .map(itemOf)
        .filter((entry) => entry.src || entry.video);

    const open = (trigger) => {
      scope = trigger.closest('[data-gallery]') || document;
      group = collect(scope);
      const own = itemOf(trigger);
      index = Math.max(
        0,
        group.findIndex((entry) => entry.zh === own.zh && entry.en === own.en),
      );
      render();
      if (!dialog.open) dialog.showModal();
    };

    let closeTimer = 0;
    const close = () => {
      if (!dialog.open || dialog.hasAttribute('data-closing')) return;
      if (reducedMotion.matches) {
        if (video && !video.paused) video.pause();
        dialog.close();
        return;
      }
      dialog.setAttribute('data-closing', '');
      closeTimer = window.setTimeout(() => {
        closeTimer = 0;
        dialog.removeAttribute('data-closing');
        if (video && !video.paused) video.pause();
        dialog.close();
      }, 140);
    };

    const step = (delta) => {
      if (group.length < 2) return;
      index = (index + delta + group.length) % group.length;
      render();
    };

    document.querySelectorAll('[data-gallery-item]').forEach((trigger) => {
      trigger.addEventListener('click', () => open(trigger));
    });

    closeBtn?.addEventListener('click', close);
    prevBtn?.addEventListener('click', () => step(-1));
    nextBtn?.addEventListener('click', () => step(1));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });

    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) close();
    });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        step(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        step(1);
      }
    });

    refreshLightbox = () => {
      if (!dialog.open || !scope) return;
      const current = group[index];
      group = collect(scope);
      index = Math.max(
        0,
        group.findIndex((entry) => entry.zh === current?.zh && entry.en === current?.en),
      );
      render();
    };
  }

  /* ------------------------------------------------------------------ *
   * 复制源码运行命令
   * ------------------------------------------------------------------ */

  const copyButtons = document.querySelectorAll('[data-copy-target]');

  function refreshCopyLabels() {
    copyButtons.forEach((button) => {
      const label = button.querySelector('[data-copy-label]');
      if (!label) return;
      label.textContent = button.classList.contains('is-copied')
        ? currentLang === 'en'
          ? 'Copied'
          : '已复制'
        : currentLang === 'en'
          ? 'Copy'
          : '复制';
    });
  }

  copyButtons.forEach((button) => {
    let timer = 0;
    button.addEventListener('click', async () => {
      const target = document.querySelector(button.dataset.copyTarget);
      if (!target) return;
      const text = target.innerText.replace(/^\$\s?/gm, '').trim();
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch (error) {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        try {
          ok = document.execCommand('copy');
        } catch (fallbackError) {
          ok = false;
        }
        area.remove();
      }
      if (!ok) return;
      button.classList.add('is-copied');
      refreshCopyLabels();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        button.classList.remove('is-copied');
        refreshCopyLabels();
      }, 1800);
    });
  });

  /* ------------------------------------------------------------------ *
   * 滚动进度 + 吸顶导航状态
   * ------------------------------------------------------------------ */

  const progressBar = document.querySelector('[data-scroll-progress]');

  function syncScrollChrome() {
    const max = doc.scrollHeight - doc.clientHeight;
    const ratio = max > 0 ? Math.min(1, Math.max(0, doc.scrollTop / max)) : 0;
    if (progressBar) progressBar.style.transform = `scaleX(${ratio})`;
    if (header) header.toggleAttribute('data-scrolled', doc.scrollTop > 8);
  }

  window.addEventListener('scroll', syncScrollChrome, { passive: true });
  window.addEventListener('resize', syncScrollChrome);
  syncScrollChrome();

  /* ------------------------------------------------------------------ *
   * 卡片光标聚光（仅在支持 hover 的设备上启用）
   * ------------------------------------------------------------------ */

  const spotlightTargets = document.querySelectorAll('[data-spotlight]');
  if (spotlightTargets.length && window.matchMedia('(hover: hover)').matches) {
    spotlightTargets.forEach((element) => {
      element.addEventListener('pointermove', (event) => {
        const rect = element.getBoundingClientRect();
        element.style.setProperty('--mx', `${event.clientX - rect.left}px`);
        element.style.setProperty('--my', `${event.clientY - rect.top}px`);
      });
    });
  }

  /* ------------------------------------------------------------------ *
   * 年份与初始化
   * ------------------------------------------------------------------ */

  document.querySelectorAll('[data-year]').forEach((el) => {
    el.textContent = String(new Date().getFullYear());
  });

  if (currentLang === 'en') applyLanguage('en');
  else {
    document.documentElement.lang = 'zh-CN';
    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === 'zh'));
    });
    syncDemoLabels();
  }
})();

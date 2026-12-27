import { detectPlatform, type PlatformTab } from './mode';
import { copyToClipboard, initThemeToggles, showToast } from './ui';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const GUIDE_CHECK_KEY = 'jotmark.guideSteps.v1';

interface GuideProgress {
  step1: boolean;
  step2: boolean;
  step3: boolean;
}

function loadGuideProgress(): GuideProgress {
  try {
    const raw = localStorage.getItem(GUIDE_CHECK_KEY);
    if (!raw) return { step1: false, step2: false, step3: false };
    const parsed = JSON.parse(raw) as Partial<GuideProgress>;
    return {
      step1: Boolean(parsed.step1),
      step2: Boolean(parsed.step2),
      step3: Boolean(parsed.step3),
    };
  } catch {
    return { step1: false, step2: false, step3: false };
  }
}

function saveGuideProgress(progress: GuideProgress): void {
  try {
    localStorage.setItem(GUIDE_CHECK_KEY, JSON.stringify(progress));
  } catch {
    // Ignore storage errors
  }
}

export function initGuide(): void {
  // Strictly strip the installed-app root so browser mode has ZERO capture or token inputs in the DOM
  document.getElementById('app-root')?.remove();

  const guideRoot = document.getElementById('guide-root');
  if (!guideRoot) return;
  guideRoot.hidden = false;

  initThemeToggles();

  // Checklist progress state
  const progress = loadGuideProgress();
  const checkboxes: Array<[keyof GuideProgress, HTMLInputElement | null, HTMLElement | null]> = [
    ['step1', document.getElementById('check-step-1') as HTMLInputElement | null, document.getElementById('guide-step-1')],
    ['step2', document.getElementById('check-step-2') as HTMLInputElement | null, document.getElementById('guide-step-2')],
    ['step3', document.getElementById('check-step-3') as HTMLInputElement | null, document.getElementById('guide-step-3')],
  ];

  const progressBar = document.getElementById('guide-progress-bar');
  const progressFill = document.getElementById('guide-progress-fill') as HTMLElement | null;
  const progressLabel = document.getElementById('guide-progress-label');
  const progressHint = document.getElementById('guide-progress-hint');

  const renderProgress = () => {
    const done = Number(progress.step1) + Number(progress.step2) + Number(progress.step3);
    if (progressLabel) progressLabel.textContent = `${done} of 3 steps ready`;
    if (progressBar) progressBar.setAttribute('aria-valuenow', String(done));
    if (progressFill) progressFill.style.width = `${(done / 3) * 100}%`;
    if (progressHint) {
      progressHint.textContent =
        done === 3
          ? 'All set — open Jotmark from your Home Screen or Apps'
          : done === 0
            ? 'Follow the three steps below'
            : `${3 - done} step${3 - done === 1 ? '' : 's'} remaining`;
    }
    for (const [key, input, card] of checkboxes) {
      if (input) input.checked = progress[key];
      if (card) card.classList.toggle('is-complete', progress[key]);
    }
  };

  for (const [key, input] of checkboxes) {
    input?.addEventListener('change', () => {
      progress[key] = input.checked;
      saveGuideProgress(progress);
      renderProgress();
    });
  }
  renderProgress();

  // Copy starter Markdown
  const copyStarterBtn = document.getElementById('copy-starter-md-btn');
  const starterCode = document.getElementById('starter-md-code');
  copyStarterBtn?.addEventListener('click', async () => {
    const text = starterCode?.textContent ?? '# Jotmark Notebook\n';
    const ok = await copyToClipboard(text);
    showToast(ok ? 'Starter Markdown copied.' : 'Could not access clipboard.');
  });

  // Platform detection & accessible tabs
  const platform = detectPlatform();
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-platform-tab]'));
  const panels: Record<PlatformTab, HTMLElement | null> = {
    ios: document.getElementById('panel-ios'),
    android: document.getElementById('panel-android'),
    desktop: document.getElementById('panel-desktop'),
  };

  const selectTab = (target: PlatformTab, focusTab = false) => {
    for (const tab of tabs) {
      const name = tab.dataset.platformTab as PlatformTab;
      const active = name === target;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focusTab) tab.focus();
    }
    (Object.keys(panels) as PlatformTab[]).forEach((name) => {
      const panel = panels[name];
      if (panel) panel.hidden = name !== target;
    });
  };

  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => {
      selectTab(tab.dataset.platformTab as PlatformTab);
    });
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = e.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
      const nextTab = tabs[next];
      if (nextTab) selectTab(nextTab.dataset.platformTab as PlatformTab, true);
    });
  });
  selectTab(platform.tab);

  // iOS non-Safari warning + copy link helper
  const iosWarn = document.getElementById('ios-browser-warning');
  const copyUrlBtn = document.getElementById('copy-page-url-btn');
  if (platform.isIosNonSafari && iosWarn) {
    iosWarn.hidden = false;
  }
  copyUrlBtn?.addEventListener('click', async () => {
    const ok = await copyToClipboard(window.location.href);
    showToast(ok ? 'Page link copied — open it in Safari.' : 'Could not copy link.');
  });

  // Native install prompt (Chromium browsers)
  let deferredPrompt: BeforeInstallPromptEvent | null = null;
  const promptPanel = document.getElementById('install-prompt-panel');
  const installBtn = document.getElementById('install-pwa-btn') as HTMLButtonElement | null;
  const installSuccess = document.getElementById('install-success-banner');

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    if (promptPanel) promptPanel.hidden = false;
  });

  installBtn?.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    installBtn.disabled = true;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        if (promptPanel) promptPanel.hidden = true;
        if (installSuccess) installSuccess.hidden = false;
        progress.step3 = true;
        saveGuideProgress(progress);
        renderProgress();
        showToast('Jotmark installed. Open it from your Home Screen or Apps.');
      }
    } finally {
      deferredPrompt = null;
      installBtn.disabled = false;
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    if (promptPanel) promptPanel.hidden = true;
    if (installSuccess) installSuccess.hidden = false;
    progress.step3 = true;
    saveGuideProgress(progress);
    renderProgress();
  });
}

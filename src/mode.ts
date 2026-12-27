export type PlatformTab = 'ios' | 'android' | 'desktop';

export interface PlatformInfo {
  tab: PlatformTab;
  isIosNonSafari: boolean;
  browserHint: string;
}

const STANDALONE_QUERIES = [
  '(display-mode: standalone)',
  '(display-mode: minimal-ui)',
  '(display-mode: fullscreen)',
  '(display-mode: window-controls-overlay)',
];

/**
 * Returns true strictly when launched as an installed local web app (PWA / Add to Home Screen / Add to Dock).
 * Regular mobile and desktop browser tabs always return false and display only the setup & install guide.
 */
export function isInstalledAppMode(win: Window = window): boolean {
  try {
    if (typeof win.matchMedia === 'function') {
      for (const query of STANDALONE_QUERIES) {
        if (win.matchMedia(query).matches) return true;
      }
    }
  } catch {
    // Ignore matchMedia errors
  }

  const nav = win.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;

  if (win.document?.referrer?.startsWith('android-app://')) return true;

  return false;
}

/**
 * Detects device platform so Step 3 of the browser guide highlights the right install instructions.
 */
export function detectPlatform(
  ua: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  maxTouchPoints: number = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0
): PlatformInfo {
  const isIPhoneOrIPod = /iPhone|iPod/i.test(ua);
  const isIPad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  const isIos = isIPhoneOrIPod || isIPad;

  if (isIos) {
    const isAltBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|GSA\//i.test(ua);
    const isSafari = /Safari/i.test(ua) && !isAltBrowser;
    return {
      tab: 'ios',
      isIosNonSafari: !isSafari,
      browserHint: isSafari
        ? 'Safari'
        : 'another iOS browser — switch to Safari to add Jotmark to your Home Screen',
    };
  }

  if (/Android/i.test(ua)) {
    return {
      tab: 'android',
      isIosNonSafari: false,
      browserHint: 'Android',
    };
  }

  return {
    tab: 'desktop',
    isIosNonSafari: false,
    browserHint: 'Desktop',
  };
}

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
      // Service worker registration is progressive enhancement; ignore errors in unsupported preview contexts
    });
  });
}

// Conditionally load popover polyfill only when native support is missing
if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  void import('@oddbird/popover-polyfill');
}

let toastCounter = 0;
let lastFocusedBeforeToast: HTMLElement | null = null;

function announce(message: string): void {
  const doc = document as Document & { ariaNotify?: (msg: string) => void };
  if (typeof doc.ariaNotify === 'function') {
    doc.ariaNotify(message);
    return;
  }
  const region = document.getElementById('sr-live-region');
  if (region) {
    region.textContent = '';
    window.setTimeout(() => {
      region.textContent = message;
    }, 25);
  }
}

export function showToast(message: string, durationMs = 3600): void {
  // Suppress toast while a modal dialog is open so announcements are never hidden behind inert page
  if (document.querySelector('dialog:modal')) return;

  const region = document.getElementById('toast-region');
  if (!region) return;

  const toast = document.createElement('div');
  const toastId = `jotmark-toast-${++toastCounter}`;
  toast.id = toastId;
  toast.className = 'toast-item';
  toast.setAttribute('popover', 'manual');

  const text = document.createElement('span');
  text.textContent = message;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close-btn';
  closeBtn.setAttribute('popovertarget', toastId);
  closeBtn.setAttribute('popovertargetaction', 'hide');
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.textContent = '✕';

  toast.append(text, closeBtn);
  region.appendChild(toast);

  if (document.activeElement instanceof HTMLElement) {
    lastFocusedBeforeToast = document.activeElement;
  }

  let timer: number | undefined;
  const dismiss = () => {
    window.clearTimeout(timer);
    if (toast.contains(document.activeElement)) {
      const nextToastBtn = toast.nextElementSibling?.querySelector<HTMLButtonElement>('.toast-close-btn');
      if (nextToastBtn) {
        nextToastBtn.focus();
      } else {
        lastFocusedBeforeToast?.focus();
      }
    }
    try {
      (toast as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
    } catch {
      // Already hidden
    }
    window.setTimeout(() => toast.remove(), 220);
  };

  closeBtn.addEventListener('click', (e) => {
    e.preventDefault();
    dismiss();
  });

  const scheduleDismiss = () => {
    window.clearTimeout(timer);
    if (durationMs > 0) {
      timer = window.setTimeout(() => {
        if (toast.contains(document.activeElement)) {
          scheduleDismiss();
          return;
        }
        dismiss();
      }, durationMs);
    }
  };

  toast.addEventListener('focusin', () => window.clearTimeout(timer));
  toast.addEventListener('focusout', () => scheduleDismiss());

  try {
    (toast as HTMLElement & { showPopover?: () => void }).showPopover?.();
  } catch {
    toast.classList.add(':popover-open');
  }

  announce(message);
  scheduleDismiss();
}

/**
 * Adds outside-pointer light-dismiss fallback for <dialog closedby="any"> when closedBy is missing.
 */
export function initDialogFallbacks(): void {
  if ('closedBy' in HTMLDialogElement.prototype) return;

  const outside = (e: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  document.querySelectorAll<HTMLDialogElement>('dialog[closedby="any"]').forEach((dialog) => {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e, dialog);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  });
}

export function confirmDeleteNote(noteTitle: string): Promise<boolean> {
  const dialog = document.getElementById('delete-dialog') as HTMLDialogElement | null;
  const body = document.getElementById('delete-dialog-body');
  if (!dialog) return Promise.resolve(false);

  if (body) {
    body.textContent = `This removes "${noteTitle}" from your secret GitHub Gist.`;
  }

  return new Promise((resolve) => {
    const onClose = () => {
      const confirmed = dialog.returnValue === 'delete';
      dialog.returnValue = '';
      dialog.removeEventListener('close', onClose);
      resolve(confirmed);
    };
    dialog.addEventListener('close', onClose);
    dialog.showModal();
  });
}

function getSystemScheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function syncThemeColorMeta(): void {
  const metaColorScheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const metaThemeColor = document.getElementById('theme-color-meta') as HTMLMetaElement | null;
  if (!metaThemeColor) return;

  const content = metaColorScheme?.content ?? 'light dark';
  const resolved = content === 'dark' || content === 'light' ? content : getSystemScheme();
  metaThemeColor.content = resolved === 'dark' ? '#161513' : '#F8F6F1';
}

/**
 * Two-state theme toggle matching Modern Web Guidance:
 * toggles between System default (no stored value) and the opposite explicit scheme.
 */
export function initThemeToggles(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) return;

  const applyStored = () => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem('color-scheme');
    } catch {
      stored = null;
    }
    meta.content = stored === 'light' || stored === 'dark' ? stored : 'light dark';
    syncThemeColorMeta();
  };

  applyStored();

  document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sys = getSystemScheme();
      let stored: string | null = null;
      try {
        stored = localStorage.getItem('color-scheme');
      } catch {
        stored = null;
      }
      const rendered = stored === 'light' || stored === 'dark' ? stored : sys;
      const target = rendered === 'dark' ? 'light' : 'dark';

      try {
        if (target === sys) {
          localStorage.removeItem('color-scheme');
          meta.content = 'light dark';
        } else {
          localStorage.setItem('color-scheme', target);
          meta.content = target;
        }
      } catch {
        meta.content = target === sys ? 'light dark' : target;
      }
      syncThemeColorMeta();
    });
  });

  window.addEventListener('storage', (e) => {
    if (e.key === 'color-scheme') applyStored();
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    syncThemeColorMeta();
  });
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const el = document.createElement('textarea');
      el.value = text;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      el.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

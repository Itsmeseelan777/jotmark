import {
  GRAPHML_FILENAME,
  GistApiError,
  clearConfig,
  deleteGistFile,
  extractGraphMLFromGist,
  fetchGist,
  loadConfig,
  loadOfflineQueue,
  loadPinnedFilenames,
  parseGistId,
  saveConfig,
  saveGistFile,
  saveOfflineQueue,
  savePinnedFilenames,
  type GistPayload,
  type JotmarkConfig,
  type QueuedCapture,
} from './gistApi';
import { initGraphView, type GraphViewController } from './graphView';
import {
  buildNoteFilename,
  composeMarkdownWithTitle,
  countWords,
  extractTags,
  extractTitle,
  renderMarkdownPreview,
  stripMarkdownSnippet,
  toggleTaskAtIndex,
} from './markdown';
import {
  confirmDeleteNote,
  copyToClipboard,
  initDialogFallbacks,
  initThemeToggles,
  showToast,
} from './ui';

type ViewMode = 'write' | 'split' | 'preview';
type WorkspaceSection = 'capture' | 'graph';

interface GistNote {
  filename: string;
  content: string;
  title: string;
  snippet: string;
  tags: string[];
  pinned: boolean;
}

const CAPTURE_PROMPTS = [
  'What needs capturing?',
  'Drop a thought.',
  'Capture before it fades.',
  "What's on your mind?",
];

function isNoteFile(filename: string): boolean {
  if (filename.toLowerCase() === GRAPHML_FILENAME.toLowerCase()) return false;
  return /\.(md|markdown|txt)$/i.test(filename) || !filename.includes('.');
}

function getSmartHeading(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return 'Capture your morning thought.';
  if (hour >= 12 && hour < 18) return CAPTURE_PROMPTS[0];
  return CAPTURE_PROMPTS[1];
}

function parseNotesFromGist(gist: GistPayload, pins: Set<string>): GistNote[] {
  const notes: GistNote[] = [];
  for (const [filename, file] of Object.entries(gist.files ?? {})) {
    if (!file || !isNoteFile(filename)) continue;
    const content = file.content ?? '';
    notes.push({
      filename,
      content,
      title: extractTitle(content, filename),
      snippet: stripMarkdownSnippet(content),
      tags: extractTags(content),
      pinned: pins.has(filename),
    });
  }

  // Sort pinned first, then reverse filename order (timestamp-prefixed captures show newest first)
  notes.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.filename.localeCompare(a.filename);
  });
  return notes;
}

function formatFilenameLabel(filename: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})-/.exec(filename);
  if (m) {
    return `${m[1]}-${m[2]}-${m[3]} · ${m[4]}:${m[5]}`;
  }
  return filename;
}

export function initCaptureApp(): void {
  // Strictly remove guide DOM when launched as the installed local app
  document.getElementById('guide-root')?.remove();

  const appRoot = document.getElementById('app-root');
  if (!appRoot) return;
  appRoot.hidden = false;

  initThemeToggles();
  initDialogFallbacks();

  const connectView = document.getElementById('connect-view');
  const workspaceView = document.getElementById('capture-workspace');

  let activeConfig: JotmarkConfig | null = loadConfig();

  const showConnectView = () => {
    if (workspaceView) workspaceView.hidden = true;
    if (connectView) connectView.hidden = false;
    const urlInput = document.getElementById('gist-url-input') as HTMLInputElement | null;
    window.setTimeout(() => urlInput?.focus(), 0);
  };

  const showWorkspace = (config: JotmarkConfig) => {
    activeConfig = config;
    if (connectView) connectView.hidden = true;
    if (workspaceView) workspaceView.hidden = false;
    startWorkspace(config, () => {
      activeConfig = null;
      showConnectView();
    });
  };

  // Wire Connect Secret Gist Form (shown only on first launch of installed app)
  const connectForm = document.getElementById('connect-gist-form') as HTMLFormElement | null;
  const gistUrlInput = document.getElementById('gist-url-input') as HTMLInputElement | null;
  const gistTokenInput = document.getElementById('gist-token-input') as HTMLInputElement | null;
  const toggleTokenBtn = document.getElementById('toggle-token-visibility-btn') as HTMLButtonElement | null;
  const connectError = document.getElementById('connect-error-banner');
  const publicWarn = document.getElementById('public-gist-warning');
  const publicSwapBtn = document.getElementById('public-gist-swap-btn');
  const publicConfirmBtn = document.getElementById('public-gist-confirm-btn');
  const connectSubmitBtn = document.getElementById('connect-submit-btn') as HTMLButtonElement | null;

  let pendingPublicConfig: JotmarkConfig | null = null;

  toggleTokenBtn?.addEventListener('click', () => {
    if (!gistTokenInput) return;
    const isPassword = gistTokenInput.type === 'password';
    gistTokenInput.type = isPassword ? 'text' : 'password';
    toggleTokenBtn.textContent = isPassword ? 'Hide' : 'Show';
    toggleTokenBtn.setAttribute('aria-pressed', String(isPassword));
  });

  const setConnectError = (msg: string | null) => {
    if (!connectError) return;
    if (msg) {
      connectError.textContent = msg;
      connectError.hidden = false;
    } else {
      connectError.textContent = '';
      connectError.hidden = true;
    }
  };

  publicSwapBtn?.addEventListener('click', () => {
    pendingPublicConfig = null;
    if (publicWarn) publicWarn.hidden = true;
    gistUrlInput?.focus();
    gistUrlInput?.select();
  });

  publicConfirmBtn?.addEventListener('click', () => {
    if (!pendingPublicConfig) return;
    saveConfig(pendingPublicConfig);
    if (publicWarn) publicWarn.hidden = true;
    const cfg = pendingPublicConfig;
    pendingPublicConfig = null;
    showWorkspace(cfg);
  });

  connectForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setConnectError(null);
    if (publicWarn) publicWarn.hidden = true;
    pendingPublicConfig = null;

    const rawUrl = gistUrlInput?.value.trim() ?? '';
    const rawToken = gistTokenInput?.value.trim() ?? '';

    const gistId = parseGistId(rawUrl);
    if (!gistId) {
      setConnectError('Enter a valid GitHub Gist URL (e.g. https://gist.github.com/you/...) or hex Gist ID.');
      gistUrlInput?.focus();
      return;
    }
    if (!rawToken) {
      setConnectError('Enter your GitHub personal access token with Gists read & write access.');
      gistTokenInput?.focus();
      return;
    }

    if (connectSubmitBtn) {
      connectSubmitBtn.disabled = true;
      connectSubmitBtn.textContent = 'Verifying…';
    }

    try {
      const gist = await fetchGist(gistId, rawToken);
      const config: JotmarkConfig = {
        gistId: gist.id,
        token: rawToken,
        gistHtmlUrl: gist.html_url,
        isPublic: Boolean(gist.public),
        askOnReturn: true,
      };

      if (gist.public) {
        pendingPublicConfig = config;
        if (publicWarn) publicWarn.hidden = false;
        return;
      }

      saveConfig(config);
      showWorkspace(config);
    } catch (err) {
      const message =
        err instanceof GistApiError
          ? err.message
          : 'Could not reach GitHub right now. Check your connection and try again.';
      setConnectError(message);
    } finally {
      if (connectSubmitBtn) {
        connectSubmitBtn.disabled = false;
        connectSubmitBtn.textContent = 'Verify & connect';
      }
    }
  });

  if (activeConfig) {
    showWorkspace(activeConfig);
  } else {
    showConnectView();
  }
}

let workspaceInitialized = false;
let graphController: GraphViewController | null = null;

function startWorkspace(initialConfig: JotmarkConfig, onDisconnect: () => void): void {
  let config: JotmarkConfig = initialConfig;
  let notes: GistNote[] = [];
  let totalGistFiles = 0;
  let pins = loadPinnedFilenames();
  let queue: QueuedCapture[] = loadOfflineQueue();

  let editingFilename: string | null = null;
  let lastSavedContent = '';
  let lastSavedTitle = '';
  let searchQuery = '';
  let activeTag: string | null = null;
  let currentView: ViewMode = 'write';
  let activeSection: WorkspaceSection = 'capture';
  let isSaving = false;
  let isSyncing = false;
  let previewRenderSeq = 0;

  // Elements
  const sidebar = document.getElementById('notes-sidebar');
  const sidebarBackdrop = document.getElementById('sidebar-backdrop');
  const menuToggleBtn = document.getElementById('menu-toggle-btn');
  const newCaptureBtn = document.getElementById('new-capture-btn');
  const searchInput = document.getElementById('notes-search') as HTMLInputElement | null;
  const tagFilterBar = document.getElementById('tag-filter-bar');
  const notesList = document.getElementById('notes-list');
  const offlineBanner = document.getElementById('offline-queue-banner');
  const offlineQueueText = document.getElementById('offline-queue-text');
  const retryQueueBtn = document.getElementById('retry-queue-btn');
  const syncNowBtn = document.getElementById('sync-now-btn');
  const openGistLink = document.getElementById('open-gist-link') as HTMLAnchorElement | null;
  const settingsBtn = document.getElementById('settings-btn');
  const shortcutsBtn = document.getElementById('shortcuts-btn');

  const navCaptureBtn = document.getElementById('nav-capture-btn');
  const navGraphBtn = document.getElementById('nav-graph-btn');
  const editorViewSwitcher = document.getElementById('editor-view-switcher');
  const graphWorkspace = document.getElementById('graph-workspace');

  const modeLabel = document.getElementById('editor-mode-label');
  const syncStatus = document.getElementById('sync-status');
  const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view-mode]'));

  const noteForm = document.getElementById('note-form') as HTMLFormElement | null;
  const captureHeading = document.getElementById('capture-heading');
  const titleInput = document.getElementById('note-title') as HTMLInputElement | null;
  const contentInput = document.getElementById('note-content') as HTMLTextAreaElement | null;
  const previewPane = document.getElementById('note-preview');
  const captureError = document.getElementById('capture-error');
  const statsEl = document.getElementById('note-stats');
  const detectedTagsEl = document.getElementById('detected-tags');

  const pinBtn = document.getElementById('pin-note-btn') as HTMLButtonElement | null;
  const copyBtn = document.getElementById('copy-note-btn');
  const exportBtn = document.getElementById('export-note-btn');
  const deleteBtn = document.getElementById('delete-note-btn') as HTMLButtonElement | null;
  const clearBtn = document.getElementById('clear-draft-btn');
  const saveBtn = document.getElementById('save-note-btn') as HTMLButtonElement | null;

  const settingsDialog = document.getElementById('settings-dialog') as HTMLDialogElement | null;
  const closeSettingsBtn = document.getElementById('close-settings-btn');
  const settingsGistId = document.getElementById('settings-gist-id');
  const settingsGistVis = document.getElementById('settings-gist-visibility');
  const askOnReturnToggle = document.getElementById('ask-on-return-toggle') as HTMLInputElement | null;
  const disconnectBtn = document.getElementById('disconnect-gist-btn');

  const shortcutsDialog = document.getElementById('shortcuts-dialog') as HTMLDialogElement | null;
  const closeShortcutsBtn = document.getElementById('close-shortcuts-btn');

  const setSyncStatus = (text: string) => {
    if (syncStatus) syncStatus.textContent = text;
  };

  const setCaptureError = (msg: string | null) => {
    if (!captureError) return;
    if (msg) {
      captureError.textContent = msg;
      captureError.hidden = false;
    } else {
      captureError.textContent = '';
      captureError.hidden = true;
    }
  };

  const setSidebarOpen = (open: boolean) => {
    sidebar?.classList.toggle('is-open', open);
    if (sidebarBackdrop) sidebarBackdrop.hidden = !open;
    menuToggleBtn?.setAttribute('aria-expanded', String(open));
  };

  const hasUnsavedChanges = (): boolean => {
    const t = titleInput?.value ?? '';
    const c = contentInput?.value ?? '';
    return t !== lastSavedTitle || c !== lastSavedContent;
  };

  const updateMetaAndPreview = () => {
    const rawContent = contentInput?.value ?? '';
    const words = countWords(rawContent);
    const chars = rawContent.length;
    if (statsEl) {
      statsEl.textContent = `${words} word${words === 1 ? '' : 's'} · ${chars.toLocaleString()} chars`;
    }

    if (detectedTagsEl) {
      const tags = extractTags(rawContent);
      detectedTagsEl.replaceChildren(
        ...tags.slice(0, 6).map((tag) => {
          const pill = document.createElement('span');
          pill.className = 'detected-tag-pill';
          pill.textContent = `#${tag}`;
          return pill;
        })
      );
    }

    if (previewPane && (currentView === 'preview' || currentView === 'split')) {
      const seq = ++previewRenderSeq;
      const previewMd = composeMarkdownWithTitle(titleInput?.value ?? '', rawContent);
      void renderMarkdownPreview(previewPane, previewMd, (taskIndex) => {
        if (!contentInput || seq !== previewRenderSeq) return;
        contentInput.value = toggleTaskAtIndex(contentInput.value, taskIndex);
        updateMetaAndPreview();
      });
    }
  };

  const setViewMode = (mode: ViewMode) => {
    currentView = mode;
    if (noteForm) noteForm.dataset.view = mode;
    viewButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.viewMode === mode));
    });
    updateMetaAndPreview();
    if (mode !== 'preview' && activeSection === 'capture') {
      contentInput?.focus();
    }
  };

  const setSection = (section: WorkspaceSection, focusCapture = false) => {
    activeSection = section;
    const isGraph = section === 'graph';
    if (noteForm) noteForm.hidden = isGraph;
    if (graphWorkspace) graphWorkspace.hidden = !isGraph;
    if (editorViewSwitcher) editorViewSwitcher.hidden = isGraph;
    if (modeLabel) modeLabel.hidden = isGraph;
    navCaptureBtn?.setAttribute('aria-pressed', String(!isGraph));
    navGraphBtn?.setAttribute('aria-pressed', String(isGraph));
    if (isGraph) {
      graphController?.refreshIfLoaded();
    } else if (focusCapture) {
      focusEditorInstant();
    }
  };

  const renderQueueBanner = () => {
    if (!offlineBanner || !offlineQueueText) return;
    if (queue.length === 0) {
      offlineBanner.hidden = true;
      return;
    }
    offlineBanner.hidden = false;
    offlineQueueText.textContent = `${queue.length} note${queue.length === 1 ? '' : 's'} waiting to sync`;
  };

  const renderSidebar = () => {
    // Tags bar
    if (tagFilterBar) {
      const allTags = new Set<string>();
      for (const n of notes) n.tags.forEach((t) => allTags.add(t));
      const sorted = [...allTags].sort();
      if (sorted.length === 0) {
        tagFilterBar.hidden = true;
        tagFilterBar.replaceChildren();
      } else {
        tagFilterBar.hidden = false;
        const buttons: HTMLButtonElement[] = [];
        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = 'tag-chip';
        allBtn.textContent = 'All';
        allBtn.setAttribute('aria-pressed', String(activeTag === null));
        allBtn.addEventListener('click', () => {
          activeTag = null;
          renderSidebar();
        });
        buttons.push(allBtn);

        for (const tag of sorted) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'tag-chip';
          btn.textContent = `#${tag}`;
          btn.setAttribute('aria-pressed', String(activeTag === tag));
          btn.addEventListener('click', () => {
            activeTag = activeTag === tag ? null : tag;
            renderSidebar();
          });
          buttons.push(btn);
        }
        tagFilterBar.replaceChildren(...buttons);
      }
    }

    if (!notesList) return;
    const q = searchQuery.trim().toLowerCase();
    const filtered = notes.filter((note) => {
      if (activeTag && !note.tags.includes(activeTag)) return false;
      if (!q) return true;
      return (
        note.title.toLowerCase().includes(q) ||
        note.content.toLowerCase().includes(q) ||
        note.filename.toLowerCase().includes(q)
      );
    });

    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'notes-empty';
      empty.textContent =
        notes.length === 0
          ? 'Your captured notes will appear here.'
          : 'No matching notes.';
      notesList.replaceChildren(empty);
      return;
    }

    const items = filtered.map((note) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'note-item';
      btn.setAttribute('role', 'listitem');
      btn.setAttribute('aria-current', note.filename === editingFilename ? 'true' : 'false');

      const titleRow = document.createElement('div');
      titleRow.className = 'note-item-title-row';

      const titleEl = document.createElement('span');
      titleEl.className = 'note-item-title';
      titleEl.textContent = note.title;
      titleRow.appendChild(titleEl);

      if (note.pinned) {
        const pinMark = document.createElement('span');
        pinMark.className = 'note-pin-mark';
        pinMark.setAttribute('aria-label', 'Pinned');
        pinMark.textContent = '●';
        titleRow.appendChild(pinMark);
      }

      const snippetEl = document.createElement('span');
      snippetEl.className = 'note-item-snippet';
      snippetEl.textContent = note.snippet || note.filename;

      const metaEl = document.createElement('span');
      metaEl.className = 'note-item-meta';
      metaEl.textContent = formatFilenameLabel(note.filename);

      btn.append(titleRow, snippetEl, metaEl);
      btn.addEventListener('click', () => {
        setSection('capture', false);
        openNote(note);
        setSidebarOpen(false);
      });
      return btn;
    });

    notesList.replaceChildren(...items);
  };

  const focusEditorInstant = () => {
    if (!contentInput) return;
    if (currentView === 'preview') {
      setViewMode('write');
    }
    window.requestAnimationFrame(() => {
      contentInput.focus();
      const len = contentInput.value.length;
      contentInput.setSelectionRange(len, len);
    });
  };

  const enterInstantCapture = (shouldFocus = true) => {
    editingFilename = null;
    lastSavedTitle = '';
    lastSavedContent = '';
    setCaptureError(null);
    if (titleInput) titleInput.value = '';
    if (contentInput) contentInput.value = '';
    if (modeLabel) modeLabel.textContent = 'Instant Capture';
    if (captureHeading) captureHeading.textContent = getSmartHeading();
    if (saveBtn) saveBtn.textContent = 'Save to Gist';
    if (pinBtn) pinBtn.hidden = true;
    if (deleteBtn) deleteBtn.hidden = true;
    if (clearBtn) clearBtn.textContent = 'Clear';
    updateMetaAndPreview();
    renderSidebar();
    if (shouldFocus) focusEditorInstant();
  };

  const openNote = (note: GistNote) => {
    editingFilename = note.filename;
    lastSavedTitle = '';
    lastSavedContent = note.content;
    setCaptureError(null);
    if (titleInput) titleInput.value = '';
    if (contentInput) contentInput.value = note.content;
    if (modeLabel) modeLabel.textContent = note.filename;
    if (captureHeading) captureHeading.textContent = note.title;
    if (saveBtn) saveBtn.textContent = 'Update Gist';
    if (pinBtn) {
      pinBtn.hidden = false;
      pinBtn.setAttribute('aria-pressed', String(note.pinned));
      pinBtn.textContent = note.pinned ? 'Unpin' : 'Pin';
    }
    if (deleteBtn) deleteBtn.hidden = false;
    if (clearBtn) clearBtn.textContent = 'New capture';
    updateMetaAndPreview();
    renderSidebar();
    if (currentView !== 'preview') {
      window.requestAnimationFrame(() => contentInput?.focus());
    }
  };

  const applyGistPayload = (gist: GistPayload) => {
    totalGistFiles = Object.values(gist.files ?? {}).filter(Boolean).length;
    notes = parseNotesFromGist(gist, pins);
    if (config.isPublic !== Boolean(gist.public) || config.gistHtmlUrl !== gist.html_url) {
      config = { ...config, isPublic: Boolean(gist.public), gistHtmlUrl: gist.html_url };
      saveConfig(config);
    }
    if (openGistLink) openGistLink.href = config.gistHtmlUrl;
    if (settingsGistId) settingsGistId.textContent = config.gistId;
    if (settingsGistVis) {
      settingsGistVis.textContent = config.isPublic ? 'Public' : 'Secret';
      settingsGistVis.classList.toggle('is-public', config.isPublic);
    }
    renderSidebar();
  };

  const syncFromGist = async (silent = true) => {
    if (isSyncing) return;
    isSyncing = true;
    setSyncStatus('Syncing…');
    try {
      const gist = await fetchGist(config.gistId, config.token);
      applyGistPayload(gist);
      const savedGraphMl = await extractGraphMLFromGist(gist);
      if (savedGraphMl) {
        graphController?.setGraphMLXml(savedGraphMl, true);
      }
      setSyncStatus('Synced');
      if (!silent) showToast('Notes refreshed from Gist.');
    } catch (err) {
      setSyncStatus('Offline');
      if (!silent) {
        showToast(err instanceof GistApiError ? err.message : 'Could not reach GitHub.');
      }
    } finally {
      isSyncing = false;
    }
  };

  const flushOfflineQueue = async () => {
    if (queue.length === 0 || !navigator.onLine) return;
    setSyncStatus('Syncing queue…');
    const remaining: QueuedCapture[] = [];
    let syncedCount = 0;

    for (const item of queue) {
      try {
        const gist = await saveGistFile(
          config.gistId,
          config.token,
          item.filename,
          item.content,
          item.previousFilename
        );
        applyGistPayload(gist);
        syncedCount++;
      } catch (err) {
        remaining.push(item);
        if (err instanceof GistApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
          showToast(err.message);
          break;
        }
      }
    }

    queue = remaining;
    saveOfflineQueue(queue);
    renderQueueBanner();
    setSyncStatus(queue.length > 0 ? 'Pending sync' : 'Synced');
    if (syncedCount > 0) {
      showToast(`Synced ${syncedCount} queued note${syncedCount === 1 ? '' : 's'} to Gist.`);
    }
  };

  const saveCurrentNote = async () => {
    if (isSaving || !contentInput) return;
    setCaptureError(null);

    const rawBody = contentInput.value;
    const explicitTitle = titleInput?.value.trim() ?? '';
    const finalContent = composeMarkdownWithTitle(explicitTitle, rawBody);

    if (!finalContent.trim()) {
      setCaptureError('Write something first before saving.');
      contentInput.focus();
      return;
    }

    const existingNames = new Set(notes.map((n) => n.filename));
    const isNew = editingFilename === null;
    const filename = isNew
      ? buildNoteFilename(explicitTitle, finalContent, existingNames)
      : editingFilename!;

    isSaving = true;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';
    }
    setSyncStatus('Saving…');

    try {
      const gist = await saveGistFile(config.gistId, config.token, filename, finalContent);
      applyGistPayload(gist);
      setSyncStatus('Synced');

      if (isNew) {
        enterInstantCapture(true);
        showToast('Saved to secret Gist.');
      } else {
        lastSavedTitle = '';
        lastSavedContent = finalContent;
        const updated = notes.find((n) => n.filename === filename);
        if (updated) openNote(updated);
        showToast('Note updated in Gist.');
      }
    } catch (err) {
      // Queue offline if network error (not an auth/validation error)
      if (!(err instanceof GistApiError)) {
        const queued: QueuedCapture = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          filename,
          content: finalContent,
          queuedAt: new Date().toISOString(),
        };
        queue.push(queued);
        saveOfflineQueue(queue);
        renderQueueBanner();
        setSyncStatus('Queued offline');
        if (isNew) enterInstantCapture(true);
        showToast('Offline — saved locally and queued for Gist sync.');
      } else {
        setSyncStatus('Error');
        setCaptureError(err.message);
      }
    } finally {
      isSaving = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = editingFilename ? 'Update Gist' : 'Save to Gist';
      }
    }
  };

  const applyToolbarAction = (action: string) => {
    if (!contentInput) return;
    if (currentView === 'preview') setViewMode('write');

    const start = contentInput.selectionStart;
    const end = contentInput.selectionEnd;
    const value = contentInput.value;
    const selected = value.slice(start, end);

    const wrap = (prefix: string, suffix: string, placeholder: string) => {
      const inner = selected || placeholder;
      const replacement = `${prefix}${inner}${suffix}`;
      contentInput.setRangeText(replacement, start, end, 'select');
      contentInput.setSelectionRange(start + prefix.length, start + prefix.length + inner.length);
    };

    const prefixLine = (prefix: string) => {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      contentInput.setRangeText(prefix, lineStart, lineStart, 'end');
    };

    switch (action) {
      case 'heading':
        prefixLine('## ');
        break;
      case 'bold':
        wrap('**', '**', 'bold text');
        break;
      case 'italic':
        wrap('*', '*', 'italic text');
        break;
      case 'checklist':
        prefixLine('- [ ] ');
        break;
      case 'list':
        prefixLine('- ');
        break;
      case 'code':
        wrap('\n```\n', '\n```\n', 'code');
        break;
      case 'quote':
        prefixLine('> ');
        break;
      case 'link': {
        const label = selected || 'link text';
        const snippet = `[${label}](https://)`;
        contentInput.setRangeText(snippet, start, end, 'end');
        const urlStart = start + label.length + 3;
        contentInput.setSelectionRange(urlStart, urlStart + 8);
        break;
      }
    }
    contentInput.focus();
    updateMetaAndPreview();
  };

  // Update initial Settings UI
  if (openGistLink) openGistLink.href = config.gistHtmlUrl;
  if (settingsGistId) settingsGistId.textContent = config.gistId;
  if (settingsGistVis) {
    settingsGistVis.textContent = config.isPublic ? 'Public' : 'Secret';
    settingsGistVis.classList.toggle('is-public', config.isPublic);
  }
  if (askOnReturnToggle) askOnReturnToggle.checked = config.askOnReturn;

  // Wire Knowledge Graph controller against the active secret Gist
  if (!graphController) {
    graphController = initGraphView({
      getConfig: () => config,
      getFallbackNotes: () => notes.map((n) => ({ filename: n.filename, content: n.content })),
      onOpenNoteByFilename: (filename) => {
        const match = notes.find((n) => n.filename === filename);
        if (match) {
          setSection('capture', false);
          openNote(match);
        } else {
          showToast(`Note "${filename}" is not currently in the synced list.`);
        }
      },
      onGistUpdated: (gist) => {
        applyGistPayload(gist);
      },
    });
  } else {
    graphController.updateConfig(config);
  }

  // Bind listeners once (idempotent if user disconnects and reconnects)
  if (!workspaceInitialized) {
    workspaceInitialized = true;

    navCaptureBtn?.addEventListener('click', () => setSection('capture', true));
    navGraphBtn?.addEventListener('click', () => setSection('graph', false));

    menuToggleBtn?.addEventListener('click', () => {
      setSidebarOpen(!sidebar?.classList.contains('is-open'));
    });
    sidebarBackdrop?.addEventListener('click', () => setSidebarOpen(false));

    newCaptureBtn?.addEventListener('click', () => {
      setSection('capture', false);
      enterInstantCapture(true);
      setSidebarOpen(false);
    });

    searchInput?.addEventListener('input', () => {
      searchQuery = searchInput.value;
      renderSidebar();
    });
    searchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) {
        e.preventDefault();
      }
    });

    syncNowBtn?.addEventListener('click', () => void syncFromGist(false));
    retryQueueBtn?.addEventListener('click', () => void flushOfflineQueue());

    viewButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        setViewMode(btn.dataset.viewMode as ViewMode);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-md-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.mdAction;
        if (action) applyToolbarAction(action);
      });
    });

    titleInput?.addEventListener('input', updateMetaAndPreview);
    titleInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        contentInput?.focus();
      }
    });

    contentInput?.addEventListener('input', () => {
      setCaptureError(null);
      updateMetaAndPreview();
    });

    // Smart IME-safe Markdown list continuation & list-only Tab indent
    contentInput?.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        noteForm?.requestSubmit();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        applyToolbarAction('bold');
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        applyToolbarAction('italic');
        return;
      }

      if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        if (e.isComposing || e.keyCode === 229) return;
        const pos = contentInput.selectionStart;
        if (pos !== contentInput.selectionEnd) return;
        const lineStart = contentInput.value.lastIndexOf('\n', pos - 1) + 1;
        const line = contentInput.value.slice(lineStart, pos);

        const taskMatch = /^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/.exec(line);
        const bulletMatch = /^(\s*[-*+]\s+)(.*)$/.exec(line);
        const numMatch = /^(\s*)(\d+)([.)]\s+)(.*)$/.exec(line);

        if (taskMatch) {
          e.preventDefault();
          if (!taskMatch[2].trim()) {
            contentInput.setRangeText('', lineStart, pos, 'end');
          } else {
            const indent = taskMatch[1].match(/^\s*/)?.[0] ?? '';
            contentInput.setRangeText(`\n${indent}- [ ] `, pos, pos, 'end');
          }
          updateMetaAndPreview();
        } else if (bulletMatch) {
          e.preventDefault();
          if (!bulletMatch[2].trim()) {
            contentInput.setRangeText('', lineStart, pos, 'end');
          } else {
            contentInput.setRangeText(`\n${bulletMatch[1]}`, pos, pos, 'end');
          }
          updateMetaAndPreview();
        } else if (numMatch) {
          e.preventDefault();
          if (!numMatch[4].trim()) {
            contentInput.setRangeText('', lineStart, pos, 'end');
          } else {
            const nextNum = Number(numMatch[2]) + 1;
            contentInput.setRangeText(`\n${numMatch[1]}${nextNum}${numMatch[3]}`, pos, pos, 'end');
          }
          updateMetaAndPreview();
        }
      } else if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const pos = contentInput.selectionStart;
        const lineStart = contentInput.value.lastIndexOf('\n', pos - 1) + 1;
        const line = contentInput.value.slice(lineStart, contentInput.value.indexOf('\n', pos) === -1 ? undefined : contentInput.value.indexOf('\n', pos));
        // Only indent list items so regular Tab preserves normal keyboard focus navigation
        if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
          e.preventDefault();
          if (e.shiftKey) {
            if (line.startsWith('  ')) {
              contentInput.setRangeText('', lineStart, lineStart + 2, 'preserve');
            }
          } else {
            contentInput.setRangeText('  ', lineStart, lineStart, 'preserve');
          }
        }
      }
    });

    noteForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      void saveCurrentNote();
    });

    pinBtn?.addEventListener('click', () => {
      if (!editingFilename) return;
      if (pins.has(editingFilename)) {
        pins.delete(editingFilename);
      } else {
        pins.add(editingFilename);
      }
      savePinnedFilenames(pins);
      const isPinned = pins.has(editingFilename);
      pinBtn.setAttribute('aria-pressed', String(isPinned));
      pinBtn.textContent = isPinned ? 'Unpin' : 'Pin';
      notes = notes.map((n) => (n.filename === editingFilename ? { ...n, pinned: isPinned } : n));
      notes.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.filename.localeCompare(a.filename);
      });
      renderSidebar();
    });

    copyBtn?.addEventListener('click', async () => {
      const md = composeMarkdownWithTitle(titleInput?.value ?? '', contentInput?.value ?? '');
      if (!md.trim()) {
        showToast('Nothing to copy yet.');
        return;
      }
      const ok = await copyToClipboard(md);
      showToast(ok ? 'Markdown copied.' : 'Could not access clipboard.');
    });

    exportBtn?.addEventListener('click', () => {
      const md = composeMarkdownWithTitle(titleInput?.value ?? '', contentInput?.value ?? '');
      if (!md.trim()) {
        showToast('Write something first to export.');
        return;
      }
      const filename = editingFilename ?? buildNoteFilename(titleInput?.value ?? '', md, new Set());
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Downloaded ${filename}`);
    });

    clearBtn?.addEventListener('click', () => {
      enterInstantCapture(true);
    });

    deleteBtn?.addEventListener('click', async () => {
      if (!editingFilename) return;
      const targetNote = notes.find((n) => n.filename === editingFilename);
      const confirmed = await confirmDeleteNote(targetNote?.title ?? editingFilename);
      if (!confirmed) return;

      try {
        const gist = await deleteGistFile(config.gistId, config.token, editingFilename, totalGistFiles);
        pins.delete(editingFilename);
        savePinnedFilenames(pins);
        applyGistPayload(gist);
        enterInstantCapture(true);
        showToast('Note removed from Gist.');
      } catch (err) {
        showToast(err instanceof GistApiError ? err.message : 'Could not delete note.');
      }
    });

    // Settings dialog
    settingsBtn?.addEventListener('click', () => {
      if (askOnReturnToggle) askOnReturnToggle.checked = config.askOnReturn;
      settingsDialog?.showModal();
    });
    closeSettingsBtn?.addEventListener('click', () => settingsDialog?.close());
    askOnReturnToggle?.addEventListener('change', () => {
      config = { ...config, askOnReturn: askOnReturnToggle.checked };
      saveConfig(config);
    });
    disconnectBtn?.addEventListener('click', () => {
      clearConfig();
      graphController?.clear();
      settingsDialog?.close();
      onDisconnect();
      showToast('Disconnected and wiped local token.');
    });

    // Shortcuts dialog
    shortcutsBtn?.addEventListener('click', () => shortcutsDialog?.showModal());
    closeShortcutsBtn?.addEventListener('click', () => shortcutsDialog?.close());

    // Global keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        if (activeSection !== 'capture') return;
        e.preventDefault();
        const order: ViewMode[] = window.innerWidth <= 900 ? ['write', 'preview'] : ['write', 'split', 'preview'];
        const next = order[(order.indexOf(currentView) + 1) % order.length];
        setViewMode(next);
      } else if (e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setSection('capture', false);
        enterInstantCapture(true);
      } else if (
        e.key === '/' &&
        document.activeElement !== contentInput &&
        document.activeElement !== titleInput &&
        document.activeElement !== searchInput &&
        !document.querySelector('dialog:modal')
      ) {
        e.preventDefault();
        setSidebarOpen(true);
        searchInput?.focus();
      }
    });

    // Return-to-app instant capture prompt (only when enabled, in Capture, & no unsaved edits)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (activeSection === 'capture' && config.askOnReturn && !hasUnsavedChanges()) {
          enterInstantCapture(true);
        }
        void flushOfflineQueue();
        void syncFromGist(true);
      }
    });
    window.addEventListener('pageshow', () => {
      if (activeSection === 'capture' && config.askOnReturn && !hasUnsavedChanges()) {
        focusEditorInstant();
      }
    });
    window.addEventListener('online', () => {
      void flushOfflineQueue();
      void syncFromGist(true);
    });
  }

  // Always launch straight into Instant Capture on open
  renderQueueBanner();
  setSection('capture', false);
  enterInstantCapture(true);
  void flushOfflineQueue().then(() => syncFromGist(true));
}

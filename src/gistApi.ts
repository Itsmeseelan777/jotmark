export interface JotmarkConfig {
  gistId: string;
  token: string;
  gistHtmlUrl: string;
  isPublic: boolean;
  askOnReturn: boolean;
}

export interface GistFilePayload {
  filename: string;
  type?: string;
  language?: string | null;
  raw_url?: string;
  size?: number;
  truncated?: boolean;
  content?: string;
}

export interface GistPayload {
  id: string;
  html_url: string;
  description: string | null;
  public: boolean;
  updated_at: string;
  created_at: string;
  files: Record<string, GistFilePayload | null>;
}

export interface QueuedCapture {
  id: string;
  filename: string;
  content: string;
  previousFilename?: string;
  queuedAt: string;
}

export class GistApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GistApiError';
    this.status = status;
  }
}

const CONFIG_KEY = 'jotmark.config.v1';
const QUEUE_KEY = 'jotmark.offlineQueue.v1';
const PINS_KEY = 'jotmark.pins.v1';
const GITHUB_API = 'https://api.github.com';
const GIST_HEX_RE = /^[a-fA-F0-9]{20,64}$/;

/**
 * Extracts a GitHub Gist hex ID from a full URL or bare ID string.
 */
export function parseGistId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (GIST_HEX_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    if (candidate.startsWith('gist.github.com/')) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.hostname !== 'gist.github.com' && parsed.hostname !== 'www.gist.github.com') {
      return null;
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return null;

    // Supports /<id> and /<username>/<id> (and strips trailing /raw, /revisions, etc.)
    for (const seg of segments) {
      if (GIST_HEX_RE.test(seg)) {
        return seg.toLowerCase();
      }
    }
    return null;
  } catch {
    return null;
  }
}

function buildHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

function formatError(status: number, bodyMessage?: string): string {
  if (status === 401) {
    return 'GitHub rejected this token (401). Check that it was copied completely and has not expired.';
  }
  if (status === 403) {
    return 'Access denied (403). Make sure your token grants Gists: Read and write permission (or check rate limits).';
  }
  if (status === 404) {
    return 'Gist not found (404). Double-check the Gist URL and make sure your token belongs to the Gist owner.';
  }
  if (status === 422) {
    return bodyMessage ? `GitHub could not save this file: ${bodyMessage}` : 'GitHub rejected the update (422).';
  }
  return bodyMessage || `GitHub API returned status ${status}.`;
}

async function handleResponse(res: Response): Promise<GistPayload> {
  if (!res.ok) {
    let msg: string | undefined;
    try {
      const errBody = (await res.json()) as { message?: string };
      msg = errBody?.message;
    } catch {
      msg = undefined;
    }
    throw new GistApiError(formatError(res.status, msg), res.status);
  }
  return (await res.json()) as GistPayload;
}

export async function fetchGist(gistId: string, token: string): Promise<GistPayload> {
  const res = await fetch(`${GITHUB_API}/gists/${encodeURIComponent(gistId)}`, {
    method: 'GET',
    headers: buildHeaders(token),
    cache: 'no-store',
  });
  return handleResponse(res);
}

export async function saveGistFile(
  gistId: string,
  token: string,
  filename: string,
  content: string,
  previousFilename?: string
): Promise<GistPayload> {
  const files: Record<string, { filename?: string; content: string }> = {};
  if (previousFilename && previousFilename !== filename) {
    files[previousFilename] = { filename, content };
  } else {
    files[filename] = { content };
  }

  const res = await fetch(`${GITHUB_API}/gists/${encodeURIComponent(gistId)}`, {
    method: 'PATCH',
    headers: buildHeaders(token),
    body: JSON.stringify({ files }),
  });
  return handleResponse(res);
}

export async function deleteGistFile(
  gistId: string,
  token: string,
  filename: string,
  totalFileCount: number
): Promise<GistPayload> {
  // GitHub Gists reject deleting the sole remaining file (422); replace with a clean placeholder instead
  const body =
    totalFileCount <= 1
      ? {
          files: {
            [filename]: {
              filename: 'welcome.md',
              content: '# Jotmark Notebook\n\nReady for your next instant Markdown capture.\n',
            },
          },
        }
      : {
          files: {
            [filename]: null,
          },
        };

  const res = await fetch(`${GITHUB_API}/gists/${encodeURIComponent(gistId)}`, {
    method: 'PATCH',
    headers: buildHeaders(token),
    body: JSON.stringify(body),
  });
  return handleResponse(res);
}

export const GRAPHML_FILENAME = 'knowledge-graph.graphml';

export async function fetchCompleteFileContent(file: GistFilePayload): Promise<string> {
  if (!file.truncated || !file.raw_url) {
    return file.content ?? '';
  }
  const res = await fetch(file.raw_url, { cache: 'no-store' });
  if (!res.ok) {
    return file.content ?? '';
  }
  return res.text();
}

export async function readAllMarkdownNotesInOrder(
  gist: GistPayload
): Promise<Array<{ filename: string; content: string }>> {
  const entries = Object.entries(gist.files ?? {})
    .filter(([filename, file]) => {
      if (!file) return false;
      if (filename.toLowerCase() === GRAPHML_FILENAME.toLowerCase()) return false;
      return /\.(md|markdown|txt)$/i.test(filename) || !filename.includes('.');
    })
    .sort(([a], [b]) => a.localeCompare(b));

  const results: Array<{ filename: string; content: string }> = [];
  for (const [filename, file] of entries) {
    if (!file) continue;
    const content = await fetchCompleteFileContent(file);
    results.push({ filename, content });
  }
  return results;
}

export async function extractGraphMLFromGist(gist: GistPayload): Promise<string | null> {
  const file = gist.files?.[GRAPHML_FILENAME];
  if (!file) return null;
  const text = await fetchCompleteFileContent(file);
  return text.trim() ? text : null;
}

export function loadConfig(): JotmarkConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<JotmarkConfig>;
    if (!parsed.gistId || !parsed.token) return null;
    return {
      gistId: parsed.gistId,
      token: parsed.token,
      gistHtmlUrl: parsed.gistHtmlUrl || `https://gist.github.com/${parsed.gistId}`,
      isPublic: Boolean(parsed.isPublic),
      askOnReturn: parsed.askOnReturn !== false,
    };
  } catch {
    return null;
  }
}

export function saveConfig(config: JotmarkConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore quota errors
  }
}

export function clearConfig(): void {
  try {
    localStorage.removeItem(CONFIG_KEY);
    localStorage.removeItem(QUEUE_KEY);
    localStorage.removeItem(PINS_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function loadOfflineQueue(): QueuedCapture[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedCapture[]) : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(queue: QueuedCapture[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // Ignore quota errors
  }
}

export function loadPinnedFilenames(): Set<string> {
  try {
    const raw = localStorage.getItem(PINS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((s) => typeof s === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

export function savePinnedFilenames(pins: Set<string>): void {
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify([...pins]));
  } catch {
    // Ignore quota errors
  }
}

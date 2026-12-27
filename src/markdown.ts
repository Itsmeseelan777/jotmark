import { marked } from 'marked';

marked.setOptions({
  gfm: true,
  breaks: true,
});

const ALLOWED_ELEMENTS = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'br', 'hr',
  'ul', 'ol', 'li',
  'blockquote', 'pre', 'code',
  'strong', 'b', 'em', 'i', 'del', 's', 'mark', 'sup', 'sub',
  'a',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'input',
];

const ALLOWED_ATTRIBUTES = [
  'href', 'title', 'type', 'checked', 'disabled', 'class', 'start',
];

let domPurifyPromise: Promise<(typeof import('dompurify'))['default']> | null = null;

function loadDOMPurify() {
  domPurifyPromise ??= import('dompurify').then((mod) => mod.default ?? mod);
  return domPurifyPromise;
}

type SanitizerElement = Element & {
  setHTML?: (html: string, options?: { sanitizer?: { elements: string[]; attributes: string[] } }) => void;
};

/**
 * Safely sanitizes and inserts rendered Markdown HTML using the native Sanitizer API
 * when supported, falling back to dynamically imported DOMPurify matched to native behavior.
 */
export async function safeSetHTML(el: HTMLElement, rawHtml: string): Promise<void> {
  const target = el as SanitizerElement;

  if ('setHTML' in Element.prototype && typeof target.setHTML === 'function') {
    target.setHTML(rawHtml, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
  } else {
    const DOMPurify = await loadDOMPurify();
    el.innerHTML = DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: [...ALLOWED_ELEMENTS, '#text'],
      ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: false,
    });
  }

  // Enforce safe link protocols & external link hygiene after sanitization
  el.querySelectorAll('a').forEach((anchor) => {
    const rawHref = anchor.getAttribute('href')?.trim() ?? '';
    let isSafe = false;
    if (rawHref.startsWith('#')) {
      isSafe = true;
    } else {
      try {
        const parsed = new URL(rawHref, window.location.origin);
        isSafe =
          parsed.protocol === 'http:' ||
          parsed.protocol === 'https:' ||
          parsed.protocol === 'mailto:';
      } catch {
        isSafe = false;
      }
    }
    if (!isSafe) {
      anchor.removeAttribute('href');
    } else if (!rawHref.startsWith('#')) {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
    }
  });

  // Restrict <input> solely to interactive task-list checkboxes
  let taskIdx = 0;
  el.querySelectorAll('input').forEach((input) => {
    if (input.getAttribute('type') !== 'checkbox') {
      input.remove();
      return;
    }
    input.removeAttribute('disabled');
    input.dataset.taskIndex = String(taskIdx++);
  });
}

export async function renderMarkdownPreview(
  container: HTMLElement,
  markdown: string,
  onToggleTask?: (taskIndex: number) => void
): Promise<void> {
  if (!markdown.trim()) {
    const empty = document.createElement('p');
    empty.className = 'preview-empty';
    empty.textContent = 'Preview updates live as you write Markdown.';
    container.replaceChildren(empty);
    return;
  }

  const parsed = await marked.parse(markdown);
  await safeSetHTML(container, parsed);

  if (onToggleTask) {
    container.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-task-index]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.taskIndex);
        if (Number.isInteger(idx)) onToggleTask(idx);
      });
    });
  }
}

export function extractTitle(content: string, fallbackFilename = ''): string {
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const cleaned = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
      .replace(/^[-*+>]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/[*_`~]+/g, '')
      .trim();
    if (cleaned) {
      return cleaned.slice(0, 120);
    }
  }
  if (fallbackFilename) {
    return fallbackFilename.replace(/\.md$/i, '').replace(/[-_]+/g, ' ').trim() || 'Untitled Note';
  }
  return 'Untitled Note';
}

export function extractTags(content: string): string[] {
  // Ignore fenced code blocks and inline code spans before scanning for #tags
  const withoutCode = content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');

  const seen = new Set<string>();
  const pattern = /(?:^|[\s,(])#([a-zA-Z][a-zA-Z0-9_-]{0,39})\b/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(withoutCode)) !== null) {
    const tag = match[1].toLowerCase();
    seen.add(tag);
    if (seen.size >= 20) break;
  }
  return [...seen];
}

export function composeMarkdownWithTitle(explicitTitle: string, content: string): string {
  const trimmedTitle = explicitTitle.trim();
  const body = content.replace(/^\r?\n+/, '');
  if (!trimmedTitle) return content;

  const firstNonEmpty = body.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? '';
  if (firstNonEmpty.startsWith('# ')) {
    return content;
  }
  return `# ${trimmedTitle}\n\n${body}`;
}

export function buildNoteFilename(
  explicitTitle: string,
  content: string,
  existingFilenames: Set<string>,
  now: Date = new Date()
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

  const rawLabel = explicitTitle.trim() || extractTitle(content, '');
  const slug = rawLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);

  const base = slug && slug !== 'untitled-note' ? `${stamp}-${slug}` : `${stamp}-note`;
  let candidate = `${base}.md`;
  let counter = 2;
  while (existingFilenames.has(candidate)) {
    candidate = `${base}-${counter++}.md`;
  }
  return candidate;
}

export function toggleTaskAtIndex(content: string, targetIndex: number): string {
  let index = 0;
  return content.replace(
    /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/gm,
    (full, prefix: string, state: string, suffix: string) => {
      if (index++ !== targetIndex) return full;
      return `${prefix}${state === ' ' ? 'x' : ' '}${suffix}`;
    }
  );
}

export function stripMarkdownSnippet(content: string): string {
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Skip first line if it's an H1 heading used as title
  const startIdx = lines.length > 1 && lines[0].startsWith('# ') ? 1 : 0;
  const text = lines
    .slice(startIdx)
    .join(' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\s?[xX]?\s?\]/g, '')
    .replace(/[#>*_~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, 110);
}

export function countWords(content: string): number {
  const trimmed = content.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

import { describe, expect, test } from 'bun:test';
import { parseGistId } from './gistApi';
import {
  buildNoteFilename,
  composeMarkdownWithTitle,
  countWords,
  extractTags,
  extractTitle,
  toggleTaskAtIndex,
} from './markdown';
import { detectPlatform } from './mode';

describe('parseGistId', () => {
  const validId = '0123456789abcdef0123456789abcdef';

  test('accepts bare hex Gist ID and normalizes case', () => {
    expect(parseGistId(`  ${validId.toUpperCase()}  `)).toBe(validId);
  });

  test('extracts ID from full user URL, root URL, and trailing path/query', () => {
    expect(parseGistId(`https://gist.github.com/Itsmeseelan777/${validId}`)).toBe(validId);
    expect(parseGistId(`https://gist.github.com/${validId}/revisions?foo=bar#file-welcome-md`)).toBe(validId);
    expect(parseGistId(`gist.github.com/alice/${validId}`)).toBe(validId);
  });

  test('rejects invalid URLs and short strings', () => {
    expect(parseGistId('')).toBeNull();
    expect(parseGistId('https://github.com/Itsmeseelan777/jotmark')).toBeNull();
    expect(parseGistId('not-a-gist-id')).toBeNull();
    expect(parseGistId('https://gist.github.com/')).toBeNull();
  });
});

describe('markdown helpers', () => {
  test('extractTitle uses first meaningful line or fallback filename', () => {
    expect(extractTitle('\n# Morning Walk\nGreat air today.')).toBe('Morning Walk');
    expect(extractTitle('- [ ] Buy **coffee beans**')).toBe('Buy coffee beans');
    expect(extractTitle('   \n  ', '2026-12-27-quick-idea.md')).toBe('2026 12 27 quick idea');
  });

  test('extractTags ignores code blocks and markdown headings', () => {
    const md = [
      '# NotATag Heading',
      'Working on #ideas and #Writing-Notes today.',
      'Inline `#notatag` and duplicate #ideas.',
      '```css',
      'color: #ff0000; #ignored',
      '```',
    ].join('\n');
    expect(extractTags(md)).toEqual(['ideas', 'writing-notes']);
  });

  test('buildNoteFilename creates timestamped unique .md slug', () => {
    const when = new Date(2026, 11, 27, 9, 5); // Dec 27, 2026 09:05
    const existing = new Set(['2026-12-27-0905-groceries-list.md']);
    expect(buildNoteFilename('Groceries List!', 'milk', existing, when)).toBe(
      '2026-12-27-0905-groceries-list-2.md'
    );
    expect(buildNoteFilename('', '# Ship v1', new Set(), when)).toBe('2026-12-27-0905-ship-v1.md');
  });

  test('composeMarkdownWithTitle prepends H1 only when needed', () => {
    expect(composeMarkdownWithTitle('Standup', 'Finish docs')).toBe('# Standup\n\nFinish docs');
    expect(composeMarkdownWithTitle('Ignored', '# Already titled\nBody')).toBe('# Already titled\nBody');
  });

  test('toggleTaskAtIndex flips only the requested checkbox', () => {
    const md = '- [ ] First\n- [x] Second\n- [ ] Third';
    expect(toggleTaskAtIndex(md, 0)).toBe('- [x] First\n- [x] Second\n- [ ] Third');
    expect(toggleTaskAtIndex(md, 1)).toBe('- [ ] First\n- [ ] Second\n- [ ] Third');
  });

  test('countWords handles empty and multiline text', () => {
    expect(countWords('   ')).toBe(0);
    expect(countWords('One\ntwo   three')).toBe(3);
  });
});

describe('detectPlatform', () => {
  test('detects iOS Safari vs iOS Chrome', () => {
    const safari = detectPlatform(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      5
    );
    expect(safari.tab).toBe('ios');
    expect(safari.isIosNonSafari).toBe(false);

    const iosChrome = detectPlatform(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
      5
    );
    expect(iosChrome.tab).toBe('ios');
    expect(iosChrome.isIosNonSafari).toBe(true);
  });

  test('detects Android and Desktop', () => {
    const android = detectPlatform(
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      5
    );
    expect(android.tab).toBe('android');

    const desktop = detectPlatform(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      0
    );
    expect(desktop.tab).toBe('desktop');
  });
});

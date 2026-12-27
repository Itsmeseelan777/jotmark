import { describe, expect, test } from 'bun:test';
import { parseGistId } from './gistApi';
import {
  analyzeNotesOffline,
  buildKnowledgeGraphFromExtractions,
  buildSequentialChunks,
  parseLlmExtractionJson,
} from './graphAnalyzer';
import { parseGraphML, serializeGraphML } from './graphml';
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
    const when = new Date(2026, 11, 27, 9, 5);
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

describe('graph analyzer & GraphML round-trip', () => {
  test('buildSequentialChunks preserves order and splits long notes on paragraphs', () => {
    const longPara = 'Alpha paragraph with detail. '.repeat(30);
    const notes = [
      { filename: '01-first.md', content: '# First\n\nShort intro.' },
      { filename: '02-long.md', content: `# Long\n\n${longPara}\n\n${longPara}` },
    ];
    const chunks = buildSequentialChunks(notes, 950);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0].filename).toBe('01-first.md');
    expect(chunks[1].filename).toBe('02-long.md');
    expect(chunks[chunks.length - 1].filename).toBe('02-long.md');
  });

  test('parseLlmExtractionJson handles clean JSON, fenced JSON, and invalid text', () => {
    const fenced = '```json\n{"cluster":"Web Architecture","summary":"Covers Vite & PWA.","entities":[{"label":"Vite","type":"tool"},{"label":"PWA","type":"concept"}],"relations":[{"source":"Vite","target":"PWA","relation":"builds"}]}\n```';
    const parsed = parseLlmExtractionJson(fenced, 'arch.md');
    expect(parsed).not.toBeNull();
    expect(parsed?.cluster).toBe('Web Architecture');
    expect(parsed?.entities.length).toBe(2);
    expect(parsed?.relations[0].relation).toBe('builds');
    expect(parseLlmExtractionJson('not json at all', 'bad.md')).toBeNull();
  });

  test('analyzeNotesOffline builds clustered graph across multiple notes', () => {
    const notes = [
      { filename: '2026-12-01-coffee.md', content: '# Espresso Dial-in\n\nTesting Ethiopian beans with #coffee and Baratza Grinder.' },
      { filename: '2026-12-02-pour-over.md', content: '# V60 Recipe\n\nBloom 45s using Ethiopian beans and #coffee.\n- [ ] Weigh 18g dose' },
      { filename: '2026-12-03-graph.md', content: '# GraphML Spec\n\nBuilding cluster maps with #software and TypeScript via https://graphml.graphdrawing.org/' },
    ];
    const graph = analyzeNotesOffline(notes);
    expect(graph.meta.sourceNoteCount).toBe(3);
    expect(graph.nodes.length).toBeGreaterThanOrEqual(6);
    expect(graph.edges.length).toBeGreaterThanOrEqual(5);
    expect(graph.clusters.length).toBeGreaterThanOrEqual(2);
  });

  test('serializeGraphML and parseGraphML preserve XML-escaped labels, edges, and clusters', () => {
    const graph = buildKnowledgeGraphFromExtractions(
      [{ filename: 'a.md', content: '# R&D <Alpha> "Notes"\n\nWorking with #rd and Bob\'s API' }],
      [
        {
          filename: 'a.md',
          cluster: 'R&D & Strategy',
          summary: 'Checks <XML> escaping & "quotes" cleanly.',
          entities: [
            { label: 'Bob\'s API', type: 'tool' },
            { label: 'Q1 <Launch>', type: 'project' },
          ],
          relations: [
            { source: 'Q1 <Launch>', target: 'Bob\'s API', relation: 'uses' },
          ],
        },
      ],
      { analyzer: 'LFM2-350M-Extract (WebGPU · q4f16)', modelId: 'onnx-community/LFM2-350M-Extract-ONNX', generatedAt: '2026-12-27T20:00:00Z' }
    );

    const xml = serializeGraphML(graph);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('xmlns="http://graphml.graphdrawing.org/xmlns"');
    expect(xml).toContain('&lt;Launch&gt;');
    expect(xml).toContain('&amp;');

    const roundTripped = parseGraphML(xml);
    expect(roundTripped.meta.analyzer).toBe('LFM2-350M-Extract (WebGPU · q4f16)');
    expect(roundTripped.meta.sourceNoteCount).toBe(1);
    expect(roundTripped.nodes.length).toBe(graph.nodes.length);
    expect(roundTripped.edges.length).toBe(graph.edges.length);
    expect(roundTripped.clusters.length).toBe(graph.clusters.length);
    expect(roundTripped.nodes.some((n) => n.label === 'Q1 <Launch>')).toBe(true);
    expect(roundTripped.nodes.some((n) => n.label === "Bob's API")).toBe(true);
  });
});

import { extractTags, extractTitle } from './markdown';
import {
  sanitizeXmlId,
  type GraphCluster,
  type GraphEdge,
  type GraphNode,
  type GraphNodeType,
  type KnowledgeGraph,
} from './graphml';

export const LFM2_MODEL_ID = 'onnx-community/LFM2-350M-Extract-ONNX';

export interface NoteSource {
  filename: string;
  content: string;
}

export interface AnalysisChunk {
  index: number;
  filename: string;
  title: string;
  text: string;
}

export interface ExtractedEntity {
  label: string;
  type: GraphNodeType;
}

export interface ExtractedRelation {
  source: string;
  target: string;
  relation: string;
}

export interface ChunkExtraction {
  filename: string;
  cluster?: string;
  summary?: string;
  entities: ExtractedEntity[];
  relations: ExtractedRelation[];
}

const STOPWORDS = new Set([
  'about', 'above', 'after', 'again', 'against', 'always', 'among', 'around', 'because',
  'before', 'being', 'below', 'between', 'both', 'cannot', 'could', 'doing', 'during',
  'either', 'every', 'first', 'found', 'from', 'further', 'getting', 'going', 'great',
  'having', 'here', 'https', 'http', 'into', 'itself', 'just', 'keep', 'know', 'later',
  'like', 'line', 'lines', 'list', 'little', 'local', 'long', 'make', 'makes', 'many',
  'maybe', 'more', 'most', 'much', 'must', 'need', 'needs', 'never', 'next', 'note',
  'notes', 'nothing', 'once', 'only', 'open', 'other', 'over', 'page', 'part', 'really',
  'right', 'same', 'save', 'saved', 'section', 'should', 'since', 'some', 'something',
  'still', 'such', 'sure', 'take', 'text', 'than', 'that', 'their', 'them', 'then',
  'there', 'these', 'they', 'thing', 'things', 'think', 'this', 'those', 'though',
  'through', 'time', 'today', 'together', 'tomorrow', 'under', 'until', 'using', 'very',
  'want', 'well', 'were', 'what', 'when', 'where', 'which', 'while', 'will', 'with',
  'within', 'without', 'word', 'words', 'work', 'working', 'would', 'write', 'your',
  'also', 'back', 'been', 'best', 'come', 'does', 'done', 'each', 'even', 'file',
  'files', 'find', 'full', 'give', 'good', 'have', 'help', 'ideas', 'item', 'items',
  'left', 'look', 'made', 'might', 'more', 'move', 'much', 'name', 'quick', 'read',
  'really', 'remember', 'start', 'step', 'steps', 'that', 'this', 'true', 'false',
  'markdown', 'gist', 'welcome', 'notebook', 'jotmark', 'capture', 'captured', 'instant',
  'add', 'try', 'use', 'set', 'get', 'new', 'old', 'one', 'two', 'three', 'four', 'five',
]);

const KNOWN_ENTITY_TYPES = new Set<GraphNodeType>([
  'note',
  'concept',
  'tag',
  'person',
  'project',
  'tool',
  'task',
]);

function normalizeEntityKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function titleCase(label: string): string {
  const cleaned = label.trim().replace(/^#+/, '').replace(/[-_]+/g, ' ');
  if (!cleaned) return 'General';
  return cleaned
    .split(/\s+/)
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

function normalizeNodeType(raw: unknown): GraphNodeType {
  if (typeof raw !== 'string') return 'concept';
  const low = raw.trim().toLowerCase();
  if (KNOWN_ENTITY_TYPES.has(low as GraphNodeType)) return low as GraphNodeType;
  if (low.includes('person') || low.includes('author') || low.includes('user')) return 'person';
  if (low.includes('project') || low.includes('app') || low.includes('product')) return 'project';
  if (low.includes('tool') || low.includes('tech') || low.includes('lib') || low.includes('service')) return 'tool';
  if (low.includes('task') || low.includes('todo') || low.includes('action')) return 'task';
  if (low.includes('tag') || low.includes('topic')) return 'tag';
  return 'concept';
}

/**
 * Splits every Markdown file sequentially from top to bottom on paragraph boundaries
 * so each chunk fits inside LFM2-350M-Extract's single-turn extraction window.
 */
export function buildSequentialChunks(
  notes: NoteSource[],
  maxCharsPerChunk = 1800
): AnalysisChunk[] {
  const chunks: AnalysisChunk[] = [];
  for (const note of notes) {
    const trimmed = note.content.trim();
    if (!trimmed) continue;
    const title = extractTitle(trimmed, note.filename);

    if (trimmed.length <= maxCharsPerChunk) {
      chunks.push({
        index: chunks.length,
        filename: note.filename,
        title,
        text: trimmed,
      });
      continue;
    }

    const paragraphs = trimmed.split(/\n{2,}/);
    let buffer = '';
    for (const para of paragraphs) {
      const candidate = buffer ? `${buffer}\n\n${para}` : para;
      if (candidate.length > maxCharsPerChunk && buffer) {
        chunks.push({
          index: chunks.length,
          filename: note.filename,
          title,
          text: buffer,
        });
        buffer = para.length > maxCharsPerChunk ? para.slice(0, maxCharsPerChunk) : para;
      } else {
        buffer = candidate;
      }
      if (para.length > maxCharsPerChunk) {
        // Slice very large monolithic blocks cleanly
        for (let offset = maxCharsPerChunk; offset < para.length; offset += maxCharsPerChunk) {
          chunks.push({
            index: chunks.length,
            filename: note.filename,
            title,
            text: para.slice(offset - maxCharsPerChunk, offset),
          });
        }
        buffer = para.slice(Math.floor(para.length / maxCharsPerChunk) * maxCharsPerChunk);
      }
    }
    if (buffer.trim()) {
      chunks.push({
        index: chunks.length,
        filename: note.filename,
        title,
        text: buffer.trim(),
      });
    }
  }
  return chunks;
}

/**
 * Extracts and validates structured JSON from LFM2-350M-Extract output.
 * Handles markdown code fences or stray tokens safely.
 */
export function parseLlmExtractionJson(
  rawText: string,
  filename: string
): ChunkExtraction | null {
  const withoutFences = rawText
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  const start = withoutFences.indexOf('{');
  const end = withoutFences.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(withoutFences.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }

  const entities: ExtractedEntity[] = [];
  if (Array.isArray(parsed.entities)) {
    for (const item of parsed.entities) {
      if (typeof item === 'string' && item.trim()) {
        entities.push({ label: item.trim().slice(0, 60), type: 'concept' });
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const label =
          typeof obj.label === 'string'
            ? obj.label
            : typeof obj.name === 'string'
              ? obj.name
              : '';
        if (label.trim()) {
          entities.push({
            label: label.trim().slice(0, 60),
            type: normalizeNodeType(obj.type),
          });
        }
      }
      if (entities.length >= 16) break;
    }
  }

  const relations: ExtractedRelation[] = [];
  if (Array.isArray(parsed.relations)) {
    for (const item of parsed.relations) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const source = typeof obj.source === 'string' ? obj.source.trim() : '';
      const target = typeof obj.target === 'string' ? obj.target.trim() : '';
      const relation =
        typeof obj.relation === 'string' && obj.relation.trim()
          ? obj.relation.trim().slice(0, 40)
          : 'related_to';
      if (source && target && source.toLowerCase() !== target.toLowerCase()) {
        relations.push({ source: source.slice(0, 60), target: target.slice(0, 60), relation });
      }
      if (relations.length >= 20) break;
    }
  }

  const cluster =
    typeof parsed.cluster === 'string' && parsed.cluster.trim()
      ? parsed.cluster.trim().slice(0, 48)
      : undefined;
  const summary =
    typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim().slice(0, 220)
      : undefined;

  return { filename, cluster, summary, entities, relations };
}

function extractHeuristicTerms(content: string): ExtractedEntity[] {
  const results: ExtractedEntity[] = [];
  const seen = new Set<string>();
  const add = (label: string, type: GraphNodeType) => {
    const key = normalizeEntityKey(label);
    if (!key || key.length < 3 || seen.has(key) || STOPWORDS.has(key)) return;
    seen.add(key);
    results.push({ label: label.trim().slice(0, 52), type });
  };

  // Strip fenced code blocks before phrase extraction
  const prose = content.replace(/```[\s\S]*?```/g, ' ');

  // Tags
  for (const tag of extractTags(content)) {
    add(`#${tag}`, 'tag');
  }

  // Headings (secondary sections become concepts)
  const headingMatches = prose.matchAll(/^#{2,4}\s+(.+)$/gm);
  for (const m of headingMatches) {
    add(m[1].replace(/[*_`~]/g, '').trim(), 'concept');
  }

  // URL hostnames become tools/references
  const urlMatches = prose.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi);
  for (const m of urlMatches) {
    const host = m[1].replace(/^www\./i, '');
    if (host !== 'gist.github.com') add(host, 'tool');
  }

  // Open tasks (keep concise top tasks so graphs stay readable)
  const taskMatches = prose.matchAll(/^[-*+]\s+\[\s\]\s+(.+)$/gm);
  let taskCount = 0;
  for (const m of taskMatches) {
    const cleaned = m[1].replace(/[*_`~]/g, '').replace(/#[a-zA-Z0-9_-]+/g, '').trim();
    if (cleaned.length >= 4 && cleaned.length <= 56 && taskCount < 2) {
      add(cleaned, 'task');
      taskCount++;
    }
  }

  // Capitalized multi-word phrases & notable proper nouns (never match across newlines)
  const phraseMatches = prose.matchAll(/\b([A-Z][a-zA-Z0-9]+(?:[ \t]+[A-Z][a-zA-Z0-9]+){0,2})\b/g);
  const leadingSkip = new Set(['testing', 'using', 'book', 'check', 'turn', 'turning', 'building', 'making', 'quick', 'first', 'order', 'clean', 'pack', 'reference']);
  const counts = new Map<string, { label: string; count: number }>();
  for (const m of phraseMatches) {
    let phrase = m[1].trim();
    const parts = phrase.split(/[ \t]+/).filter((w) => w.length >= 2);
    while (parts.length > 0 && (STOPWORDS.has(parts[0].toLowerCase()) || leadingSkip.has(parts[0].toLowerCase()))) {
      parts.shift();
    }
    if (parts.length === 0) continue;
    phrase = parts.join(' ');
    const key = normalizeEntityKey(phrase);
    if (!key || key.length < 3 || STOPWORDS.has(key) || leadingSkip.has(key)) continue;
    if (/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|TODO|NOTE|FIXME|The|And|For|With|From)$/i.test(phrase)) {
      continue;
    }
    const existing = counts.get(key);
    if (existing) existing.count++;
    else counts.set(key, { label: phrase, count: 1 });
  }

  const rankedPhrases = [...counts.values()]
    .sort((a, b) => b.count - a.count || b.label.length - a.label.length)
    .slice(0, 6);
  for (const item of rankedPhrases) {
    add(item.label, 'concept');
  }

  // Fallback high-frequency domain keywords when notes are lowercase casual thoughts
  if (results.length < 4) {
    const freq = new Map<string, number>();
    const words = prose.toLowerCase().match(/\b[a-z][a-z0-9-]{3,}\b/g) ?? [];
    for (const w of words) {
      if (STOPWORDS.has(w)) continue;
      freq.set(w, (freq.get(w) ?? 0) + 1);
    }
    const topWords = [...freq.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 4);
    for (const [w] of topWords) {
      add(titleCase(w), 'concept');
    }
  }

  return results.slice(0, 12);
}

/**
 * Deterministic community detection using weighted Label Propagation.
 */
function detectCommunities(
  nodes: GraphNode[],
  edges: GraphEdge[],
  seedClusterByNodeId: Map<string, string>
): Map<string, string> {
  const adjacency = new Map<string, Array<{ neighbor: string; weight: number }>>();
  for (const n of nodes) adjacency.set(n.id, []);
  for (const e of edges) {
    adjacency.get(e.source)?.push({ neighbor: e.target, weight: e.weight });
    adjacency.get(e.target)?.push({ neighbor: e.source, weight: e.weight });
  }

  const labels = new Map<string, string>();
  for (const n of nodes) {
    const seed = seedClusterByNodeId.get(n.id);
    labels.set(n.id, seed || n.id);
  }

  // Process higher-degree hubs first for stable, intuitive communities
  const orderedIds = [...nodes]
    .sort((a, b) => (adjacency.get(b.id)?.length ?? 0) - (adjacency.get(a.id)?.length ?? 0) || a.id.localeCompare(b.id))
    .map((n) => n.id);

  for (let iter = 0; iter < 12; iter++) {
    let changed = false;
    for (const id of orderedIds) {
      const neighbors = adjacency.get(id);
      if (!neighbors || neighbors.length === 0) continue;

      const scores = new Map<string, number>();
      // Give seeded explicit cluster names gentle inertia
      const ownSeed = seedClusterByNodeId.get(id);
      if (ownSeed) scores.set(ownSeed, 0.35);

      for (const { neighbor, weight } of neighbors) {
        const lbl = labels.get(neighbor);
        if (!lbl) continue;
        scores.set(lbl, (scores.get(lbl) ?? 0) + weight);
      }

      let bestLabel = labels.get(id) ?? id;
      let bestScore = -1;
      for (const [lbl, score] of scores.entries()) {
        if (score > bestScore || (score === bestScore && lbl < bestLabel)) {
          bestScore = score;
          bestLabel = lbl;
        }
      }
      if (bestLabel !== labels.get(id)) {
        labels.set(id, bestLabel);
        changed = true;
      }
    }
    if (!changed) break;
  }

  return labels;
}

/**
 * Merges structured extractions (either from LFM2-350M-Extract or local heuristics)
 * with Markdown structural anchors, runs community clustering, and produces a KnowledgeGraph.
 */
export function buildKnowledgeGraphFromExtractions(
  notes: NoteSource[],
  extractions: ChunkExtraction[],
  meta: { analyzer: string; modelId: string; generatedAt?: string }
): KnowledgeGraph {
  const nodesById = new Map<string, GraphNode>();
  const entityIdByNormKey = new Map<string, string>();
  const edgeMap = new Map<string, GraphEdge>();
  const seedClusterByNodeId = new Map<string, string>();
  const clusterNameHint = new Map<string, string>();

  const ensureNode = (
    id: string,
    label: string,
    type: GraphNodeType,
    extra: Partial<Pick<GraphNode, 'sourceFile' | 'summary'>> = {}
  ): GraphNode => {
    let node = nodesById.get(id);
    if (!node) {
      node = {
        id,
        label,
        type,
        cluster: 'cluster_general',
        clusterLabel: 'General',
        weight: 1,
        sourceFile: extra.sourceFile,
        summary: extra.summary,
      };
      nodesById.set(id, node);
    } else {
      node.weight += 0.5;
      if (!node.summary && extra.summary) node.summary = extra.summary;
      if (!node.sourceFile && extra.sourceFile) node.sourceFile = extra.sourceFile;
    }
    return node;
  };

  const addEdge = (source: string, target: string, relation: string, weight = 1) => {
    if (!source || !target || source === target) return;
    const [a, b] = source < target ? [source, target] : [target, source];
    const key = `${a}__${b}`;
    const existing = edgeMap.get(key);
    if (existing) {
      existing.weight += weight;
      if (existing.relation === 'mentions' && relation !== 'mentions') {
        existing.relation = relation;
      }
    } else {
      edgeMap.set(key, {
        id: `e_${edgeMap.size + 1}`,
        source: a,
        target: b,
        relation,
        weight,
      });
    }
  };

  // Group extractions by filename
  const byFile = new Map<string, ChunkExtraction[]>();
  for (const ext of extractions) {
    const list = byFile.get(ext.filename) ?? [];
    list.push(ext);
    byFile.set(ext.filename, list);
  }

  for (const note of notes) {
    const noteTitle = extractTitle(note.content, note.filename);
    const noteId = sanitizeXmlId(`note_${note.filename.replace(/\.md$/i, '')}`, 'note');
    const fileExts = byFile.get(note.filename) ?? [];
    const mergedSummary =
      fileExts.find((e) => e.summary)?.summary ||
      note.content
        .replace(/^#+\s+.*$/gm, '')
        .replace(/[#*_`>[\]]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180);

    ensureNode(noteId, noteTitle, 'note', {
      sourceFile: note.filename,
      summary: mergedSummary || undefined,
    });
    entityIdByNormKey.set(normalizeEntityKey(noteTitle), noteId);
    entityIdByNormKey.set(normalizeEntityKey(note.filename), noteId);

    const fileCluster = fileExts.find((e) => e.cluster)?.cluster;
    const tags = extractTags(note.content);
    const primarySeed = fileCluster
      ? sanitizeXmlId(`cluster_${fileCluster}`, 'cluster')
      : tags.length > 0
        ? sanitizeXmlId(`cluster_${tags[0]}`, 'cluster')
        : undefined;

    if (primarySeed) {
      seedClusterByNodeId.set(noteId, primarySeed);
      clusterNameHint.set(primarySeed, titleCase(fileCluster || tags[0]));
    }

    const noteEntities: string[] = [];

    // Combine explicit #tags with extracted entities
    const combinedEntities: ExtractedEntity[] = [
      ...tags.map((t): ExtractedEntity => ({ label: `#${t}`, type: 'tag' })),
      ...fileExts.flatMap((e) => e.entities),
    ];

    // If an LLM chunk returned no entities at all, reinforce with local heuristics
    if (combinedEntities.length === 0) {
      combinedEntities.push(...extractHeuristicTerms(note.content));
    }

    for (const ent of combinedEntities) {
      const norm = normalizeEntityKey(ent.label);
      if (!norm || norm.length < 2) continue;
      let entId = entityIdByNormKey.get(norm);
      if (!entId) {
        entId = sanitizeXmlId(`${ent.type}_${norm}`, ent.type);
        entityIdByNormKey.set(norm, entId);
      }
      if (entId === noteId) continue;

      const displayLabel = ent.type === 'tag' && !ent.label.startsWith('#') ? `#${ent.label}` : ent.label;
      ensureNode(entId, displayLabel, ent.type);
      addEdge(noteId, entId, ent.type === 'tag' ? 'tagged_with' : 'mentions', ent.type === 'tag' ? 1.6 : 1.0);

      if (ent.type === 'tag') {
        const tagSeed = sanitizeXmlId(`cluster_${norm}`, 'cluster');
        if (!seedClusterByNodeId.has(entId)) {
          seedClusterByNodeId.set(entId, tagSeed);
          clusterNameHint.set(tagSeed, titleCase(ent.label));
        }
      } else if (primarySeed && !seedClusterByNodeId.has(entId)) {
        seedClusterByNodeId.set(entId, primarySeed);
      }

      if (!noteEntities.includes(entId)) noteEntities.push(entId);
    }

    // Co-occurrence links between key entities in the same note (capped for clean graphs)
    const keyEnts = noteEntities.slice(0, 6);
    for (let i = 0; i < keyEnts.length; i++) {
      for (let j = i + 1; j < keyEnts.length; j++) {
        addEdge(keyEnts[i], keyEnts[j], 'co_occurs', 0.45);
      }
    }

    // Explicit LLM-extracted semantic relations
    for (const ext of fileExts) {
      for (const rel of ext.relations) {
        const srcNorm = normalizeEntityKey(rel.source);
        const tgtNorm = normalizeEntityKey(rel.target);
        if (!srcNorm || !tgtNorm || srcNorm === tgtNorm) continue;

        let srcId = entityIdByNormKey.get(srcNorm);
        if (!srcId) {
          srcId = sanitizeXmlId(`concept_${srcNorm}`, 'concept');
          entityIdByNormKey.set(srcNorm, srcId);
          ensureNode(srcId, rel.source, 'concept');
        }
        let tgtId = entityIdByNormKey.get(tgtNorm);
        if (!tgtId) {
          tgtId = sanitizeXmlId(`concept_${tgtNorm}`, 'concept');
          entityIdByNormKey.set(tgtNorm, tgtId);
          ensureNode(tgtId, rel.target, 'concept');
        }
        addEdge(srcId, tgtId, rel.relation, 1.4);
      }
    }
  }

  // Keep graph readable on large notebooks by pruning single-mention low-degree noise if > 90 nodes
  let nodes = [...nodesById.values()];
  let edges = [...edgeMap.values()];

  if (nodes.length > 90) {
    const degrees = new Map<string, number>();
    for (const e of edges) {
      degrees.set(e.source, (degrees.get(e.source) ?? 0) + e.weight);
      degrees.set(e.target, (degrees.get(e.target) ?? 0) + e.weight);
    }
    const keepIds = new Set(
      nodes
        .sort((a, b) => {
          if (a.type === 'note' && b.type !== 'note') return -1;
          if (b.type === 'note' && a.type !== 'note') return 1;
          return (degrees.get(b.id) ?? 0) - (degrees.get(a.id) ?? 0);
        })
        .slice(0, 90)
        .map((n) => n.id)
    );
    nodes = nodes.filter((n) => keepIds.has(n.id));
    edges = edges.filter((e) => keepIds.has(e.source) && keepIds.has(e.target));
  }

  // Update node weights from actual graph degree
  const degreeMap = new Map<string, number>();
  for (const e of edges) {
    degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1);
    degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1);
  }
  for (const n of nodes) {
    n.weight = Number(Math.max(1, 1 + (degreeMap.get(n.id) ?? 0) * 0.45).toFixed(2));
  }

  // Detect communities via weighted label propagation
  const communityAssignments = detectCommunities(nodes, edges, seedClusterByNodeId);

  // Build readable cluster names from hint or highest-degree tag/concept/note in each community
  const communityGroups = new Map<string, GraphNode[]>();
  for (const node of nodes) {
    const cid = communityAssignments.get(node.id) ?? 'cluster_general';
    const arr = communityGroups.get(cid) ?? [];
    arr.push(node);
    communityGroups.set(cid, arr);
  }

  const clusters: GraphCluster[] = [];
  const labelUsed = new Map<string, number>();
  const sortedGroups = [...communityGroups.entries()].sort((a, b) => b[1].length - a[1].length);

  for (let i = 0; i < sortedGroups.length; i++) {
    const [rawCid, groupNodes] = sortedGroups[i];
    const hint = clusterNameHint.get(rawCid);
    const exemplar = [...groupNodes].sort((a, b) => {
      const rank = (t: GraphNodeType) =>
        t === 'tag' ? 0 : t === 'project' ? 1 : t === 'concept' ? 2 : t === 'note' ? 3 : 4;
      return rank(a.type) - rank(b.type) || b.weight - a.weight;
    })[0];

    let label = hint || (exemplar ? titleCase(exemplar.label) : `Cluster ${i + 1}`);
    const seenCount = labelUsed.get(label.toLowerCase()) ?? 0;
    labelUsed.set(label.toLowerCase(), seenCount + 1);
    if (seenCount > 0) label = `${label} ${seenCount + 1}`;

    const clusterId = sanitizeXmlId(`cluster_${label}`, `cluster_${i + 1}`);
    const finalId = clusters.some((c) => c.id === clusterId) ? `${clusterId}_${i + 1}` : clusterId;

    for (const n of groupNodes) {
      n.cluster = finalId;
      n.clusterLabel = label;
    }

    clusters.push({
      id: finalId,
      label,
      colorIndex: i % 8,
      nodeIds: groupNodes.map((n) => n.id),
    });
  }

  // Tag intra-cluster edges with their shared cluster ID
  const nodeClusterMap = new Map(nodes.map((n) => [n.id, n.cluster]));
  for (const e of edges) {
    const cSrc = nodeClusterMap.get(e.source);
    const cTgt = nodeClusterMap.get(e.target);
    if (cSrc && cSrc === cTgt) e.cluster = cSrc;
  }

  return {
    nodes,
    edges,
    clusters,
    meta: {
      analyzer: meta.analyzer,
      modelId: meta.modelId,
      generatedAt: meta.generatedAt ?? new Date().toISOString(),
      sourceNoteCount: notes.length,
    },
  };
}

/**
 * Instant, zero-download on-device semantic & community-clustering fallback.
 * Reads every note top to bottom and produces a full clustered KnowledgeGraph.
 */
export function analyzeNotesOffline(notes: NoteSource[]): KnowledgeGraph {
  const extractions: ChunkExtraction[] = notes.map((note) => {
    const tags = extractTags(note.content);
    const entities = extractHeuristicTerms(note.content);
    return {
      filename: note.filename,
      cluster: tags[0] ? titleCase(tags[0]) : undefined,
      entities,
      relations: [],
    };
  });

  return buildKnowledgeGraphFromExtractions(notes, extractions, {
    analyzer: 'Local Semantic Clustering (Offline Fallback)',
    modelId: 'local-heuristic-tfidf-lp',
  });
}

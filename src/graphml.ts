export type GraphNodeType =
  | 'note'
  | 'concept'
  | 'tag'
  | 'person'
  | 'project'
  | 'tool'
  | 'task';

export interface GraphNode {
  id: string;
  label: string;
  type: GraphNodeType;
  cluster: string;
  clusterLabel: string;
  sourceFile?: string;
  weight: number;
  summary?: string;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  relation: string;
  weight: number;
  cluster?: string;
}

export interface GraphCluster {
  id: string;
  label: string;
  colorIndex: number;
  nodeIds: string[];
  summary?: string;
}

export interface GraphMeta {
  analyzer: string;
  modelId: string;
  generatedAt: string;
  sourceNoteCount: number;
}

export interface KnowledgeGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  clusters: GraphCluster[];
  meta: GraphMeta;
}

const VALID_TYPES = new Set<GraphNodeType>([
  'note',
  'concept',
  'tag',
  'person',
  'project',
  'tool',
  'task',
]);

export function sanitizeXmlId(raw: string, prefix = 'n'): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  if (!cleaned) return `${prefix}_item`;
  return /^[a-z_]/.test(cleaned) ? cleaned : `${prefix}_${cleaned}`;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function stableClusterColorIndex(clusterId: string, fallbackIdx: number): number {
  let hash = 0;
  for (let i = 0; i < clusterId.length; i++) {
    hash = (hash * 31 + clusterId.charCodeAt(i)) >>> 0;
  }
  return (hash + fallbackIdx) % 8;
}

/**
 * Serializes a KnowledgeGraph into standards-compliant GraphML 1.0 XML.
 */
export function serializeGraphML(graph: KnowledgeGraph): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<graphml xmlns="http://graphml.graphdrawing.org/xmlns"',
    '         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    '         xsi:schemaLocation="http://graphml.graphdrawing.org/xmlns http://graphml.graphdrawing.org/xmlns/1.0/graphml.xsd">',
    '  <key id="g_analyzer" for="graph" attr.name="analyzer" attr.type="string"/>',
    '  <key id="g_model" for="graph" attr.name="modelId" attr.type="string"/>',
    '  <key id="g_generated" for="graph" attr.name="generatedAt" attr.type="string"/>',
    '  <key id="g_source_count" for="graph" attr.name="sourceNoteCount" attr.type="int"/>',
    '  <key id="n_label" for="node" attr.name="label" attr.type="string"/>',
    '  <key id="n_type" for="node" attr.name="type" attr.type="string"/>',
    '  <key id="n_cluster" for="node" attr.name="cluster" attr.type="string"/>',
    '  <key id="n_cluster_label" for="node" attr.name="clusterLabel" attr.type="string"/>',
    '  <key id="n_source_file" for="node" attr.name="sourceFile" attr.type="string"/>',
    '  <key id="n_weight" for="node" attr.name="weight" attr.type="double"/>',
    '  <key id="n_summary" for="node" attr.name="summary" attr.type="string"/>',
    '  <key id="e_relation" for="edge" attr.name="relation" attr.type="string"/>',
    '  <key id="e_weight" for="edge" attr.name="weight" attr.type="double"/>',
    '  <key id="e_cluster" for="edge" attr.name="cluster" attr.type="string"/>',
    '  <graph id="jotmark_knowledge_graph" edgedefault="undirected">',
    `    <data key="g_analyzer">${escapeXml(graph.meta.analyzer)}</data>`,
    `    <data key="g_model">${escapeXml(graph.meta.modelId)}</data>`,
    `    <data key="g_generated">${escapeXml(graph.meta.generatedAt)}</data>`,
    `    <data key="g_source_count">${Math.max(0, Math.round(graph.meta.sourceNoteCount))}</data>`,
  ];

  for (const node of graph.nodes) {
    lines.push(`    <node id="${escapeXml(node.id)}">`);
    lines.push(`      <data key="n_label">${escapeXml(node.label)}</data>`);
    lines.push(`      <data key="n_type">${escapeXml(node.type)}</data>`);
    lines.push(`      <data key="n_cluster">${escapeXml(node.cluster)}</data>`);
    lines.push(`      <data key="n_cluster_label">${escapeXml(node.clusterLabel)}</data>`);
    if (node.sourceFile) {
      lines.push(`      <data key="n_source_file">${escapeXml(node.sourceFile)}</data>`);
    }
    lines.push(`      <data key="n_weight">${Number(node.weight.toFixed(2))}</data>`);
    if (node.summary) {
      lines.push(`      <data key="n_summary">${escapeXml(node.summary)}</data>`);
    }
    lines.push('    </node>');
  }

  for (const edge of graph.edges) {
    lines.push(
      `    <edge id="${escapeXml(edge.id)}" source="${escapeXml(edge.source)}" target="${escapeXml(edge.target)}">`
    );
    lines.push(`      <data key="e_relation">${escapeXml(edge.relation)}</data>`);
    lines.push(`      <data key="e_weight">${Number(edge.weight.toFixed(2))}</data>`);
    if (edge.cluster) {
      lines.push(`      <data key="e_cluster">${escapeXml(edge.cluster)}</data>`);
    }
    lines.push('    </edge>');
  }

  lines.push('  </graph>');
  lines.push('</graphml>');
  return lines.join('\n') + '\n';
}

function rebuildClusters(nodes: GraphNode[]): GraphCluster[] {
  const map = new Map<string, GraphCluster>();
  for (const node of nodes) {
    const clusterId = node.cluster || 'cluster_general';
    const clusterLabel = node.clusterLabel || clusterId.replace(/^cluster_/, '').replace(/_/g, ' ');
    let cluster = map.get(clusterId);
    if (!cluster) {
      cluster = {
        id: clusterId,
        label: clusterLabel,
        colorIndex: map.size % 8,
        nodeIds: [],
      };
      map.set(clusterId, cluster);
    }
    cluster.nodeIds.push(node.id);
  }
  const clusters = [...map.values()].sort((a, b) => b.nodeIds.length - a.nodeIds.length);
  clusters.forEach((c, idx) => {
    c.colorIndex = idx < 8 ? idx : stableClusterColorIndex(c.id, idx);
  });
  return clusters;
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrText)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function extractDataTags(xmlFragment: string): Record<string, string> {
  const data: Record<string, string> = {};
  const dataRe = /<data\b([^>]*)>([\s\S]*?)<\/data>/gi;
  let m: RegExpExecArray | null;
  while ((m = dataRe.exec(xmlFragment)) !== null) {
    const attrs = parseAttributes(m[1]);
    if (attrs.key) {
      data[attrs.key] = unescapeXml(m[2]);
    }
  }
  return data;
}

function parseGraphMLFallback(xml: string): KnowledgeGraph {
  const graphMatch = /<graph\b[^>]*>([\s\S]*?)<\/graph>/i.exec(xml);
  if (!graphMatch) {
    throw new Error('Invalid GraphML file: missing <graph> element.');
  }
  const body = graphMatch[1];

  // Key map so third-party GraphML files using different key IDs still resolve attr.name
  const keyNames = new Map<string, string>();
  const keyRe = /<key\b([^>]*)\/?>(?:<\/key>)?/gi;
  let km: RegExpExecArray | null;
  while ((km = keyRe.exec(xml)) !== null) {
    const attrs = parseAttributes(km[1]);
    if (attrs.id && attrs['attr.name']) {
      keyNames.set(attrs.id, attrs['attr.name']);
    }
  }

  const resolveKey = (data: Record<string, string>, id: string, attrName: string): string => {
    if (data[id] !== undefined) return data[id];
    for (const [k, v] of Object.entries(data)) {
      if (keyNames.get(k) === attrName) return v;
    }
    return '';
  };

  // Strip node/edge blocks to read direct graph-level <data>
  const graphOnly = body
    .replace(/<node\b[\s\S]*?<\/node>/gi, '')
    .replace(/<edge\b[\s\S]*?<\/edge>/gi, '')
    .replace(/<node\b[^>]*\/>/gi, '')
    .replace(/<edge\b[^>]*\/>/gi, '');
  const gData = extractDataTags(graphOnly);

  const nodes: GraphNode[] = [];
  const nodeIds = new Set<string>();
  const nodeRe = /<node\b([^>]*)(?:\/>|>([\s\S]*?)<\/node>)/gi;
  let nm: RegExpExecArray | null;
  while ((nm = nodeRe.exec(body)) !== null) {
    const attrs = parseAttributes(nm[1]);
    const id = attrs.id;
    if (!id || nodeIds.has(id)) continue;
    nodeIds.add(id);
    const data = nm[2] ? extractDataTags(nm[2]) : {};
    const rawType = resolveKey(data, 'n_type', 'type') as GraphNodeType;
    const weightVal = Number(resolveKey(data, 'n_weight', 'weight'));
    nodes.push({
      id,
      label: resolveKey(data, 'n_label', 'label') || id,
      type: VALID_TYPES.has(rawType) ? rawType : 'concept',
      cluster: resolveKey(data, 'n_cluster', 'cluster') || 'cluster_general',
      clusterLabel: resolveKey(data, 'n_cluster_label', 'clusterLabel') || 'General',
      sourceFile: resolveKey(data, 'n_source_file', 'sourceFile') || undefined,
      weight: Number.isFinite(weightVal) && weightVal > 0 ? weightVal : 1,
      summary: resolveKey(data, 'n_summary', 'summary') || undefined,
    });
  }

  const edges: GraphEdge[] = [];
  const edgeIds = new Set<string>();
  const edgeRe = /<edge\b([^>]*)(?:\/>|>([\s\S]*?)<\/edge>)/gi;
  let em: RegExpExecArray | null;
  let edgeSeq = 0;
  while ((em = edgeRe.exec(body)) !== null) {
    const attrs = parseAttributes(em[1]);
    if (!attrs.source || !attrs.target) continue;
    if (!nodeIds.has(attrs.source) || !nodeIds.has(attrs.target)) continue;
    if (attrs.source === attrs.target) continue;
    const id = attrs.id && !edgeIds.has(attrs.id) ? attrs.id : `e_${++edgeSeq}`;
    edgeIds.add(id);
    const data = em[2] ? extractDataTags(em[2]) : {};
    const weightVal = Number(resolveKey(data, 'e_weight', 'weight'));
    edges.push({
      id,
      source: attrs.source,
      target: attrs.target,
      relation: resolveKey(data, 'e_relation', 'relation') || 'related_to',
      weight: Number.isFinite(weightVal) && weightVal > 0 ? weightVal : 1,
      cluster: resolveKey(data, 'e_cluster', 'cluster') || undefined,
    });
  }

  const sourceCount = Number(resolveKey(gData, 'g_source_count', 'sourceNoteCount'));
  return {
    nodes,
    edges,
    clusters: rebuildClusters(nodes),
    meta: {
      analyzer: resolveKey(gData, 'g_analyzer', 'analyzer') || 'GraphML Import',
      modelId: resolveKey(gData, 'g_model', 'modelId') || 'unknown',
      generatedAt: resolveKey(gData, 'g_generated', 'generatedAt') || '',
      sourceNoteCount: Number.isFinite(sourceCount) ? sourceCount : nodes.filter((n) => n.type === 'note').length,
    },
  };
}

/**
 * Parses a GraphML 1.0 XML string into a typed KnowledgeGraph with rebuilt clusters.
 * Uses native DOMParser in browsers and a pure-TS XML fallback in non-DOM runtimes (e.g. Bun tests).
 */
export function parseGraphML(xml: string): KnowledgeGraph {
  const trimmed = xml.trim();
  if (!trimmed) {
    throw new Error('GraphML content is empty.');
  }

  if (typeof DOMParser === 'undefined') {
    return parseGraphMLFallback(trimmed);
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(trimmed, 'application/xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('Invalid GraphML XML syntax.');
  }

  const graphEl = doc.getElementsByTagName('graph')[0];
  if (!graphEl) {
    throw new Error('Invalid GraphML file: missing <graph> element.');
  }

  const keyNames = new Map<string, string>();
  const keyEls = doc.getElementsByTagName('key');
  for (let i = 0; i < keyEls.length; i++) {
    const k = keyEls[i];
    const id = k.getAttribute('id');
    const name = k.getAttribute('attr.name');
    if (id && name) keyNames.set(id, name);
  }

  const readDirectData = (parent: Element): Record<string, string> => {
    const out: Record<string, string> = {};
    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i];
      if (child.tagName === 'data' || child.localName === 'data') {
        const key = child.getAttribute('key');
        if (key) out[key] = child.textContent ?? '';
      }
    }
    return out;
  };

  const resolveKey = (data: Record<string, string>, id: string, attrName: string): string => {
    if (data[id] !== undefined) return data[id];
    for (const [k, v] of Object.entries(data)) {
      if (keyNames.get(k) === attrName) return v;
    }
    return '';
  };

  const gData = readDirectData(graphEl);
  const nodes: GraphNode[] = [];
  const nodeIds = new Set<string>();
  const nodeEls = graphEl.getElementsByTagName('node');
  for (let i = 0; i < nodeEls.length; i++) {
    const el = nodeEls[i];
    const id = el.getAttribute('id');
    if (!id || nodeIds.has(id)) continue;
    nodeIds.add(id);
    const data = readDirectData(el);
    const rawType = resolveKey(data, 'n_type', 'type') as GraphNodeType;
    const weightVal = Number(resolveKey(data, 'n_weight', 'weight'));
    nodes.push({
      id,
      label: resolveKey(data, 'n_label', 'label') || id,
      type: VALID_TYPES.has(rawType) ? rawType : 'concept',
      cluster: resolveKey(data, 'n_cluster', 'cluster') || 'cluster_general',
      clusterLabel: resolveKey(data, 'n_cluster_label', 'clusterLabel') || 'General',
      sourceFile: resolveKey(data, 'n_source_file', 'sourceFile') || undefined,
      weight: Number.isFinite(weightVal) && weightVal > 0 ? weightVal : 1,
      summary: resolveKey(data, 'n_summary', 'summary') || undefined,
    });
  }

  const edges: GraphEdge[] = [];
  const edgeIds = new Set<string>();
  const edgeEls = graphEl.getElementsByTagName('edge');
  for (let i = 0; i < edgeEls.length; i++) {
    const el = edgeEls[i];
    const source = el.getAttribute('source');
    const target = el.getAttribute('target');
    if (!source || !target || source === target) continue;
    if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
    const rawId = el.getAttribute('id');
    const id = rawId && !edgeIds.has(rawId) ? rawId : `e_${i + 1}`;
    edgeIds.add(id);
    const data = readDirectData(el);
    const weightVal = Number(resolveKey(data, 'e_weight', 'weight'));
    edges.push({
      id,
      source,
      target,
      relation: resolveKey(data, 'e_relation', 'relation') || 'related_to',
      weight: Number.isFinite(weightVal) && weightVal > 0 ? weightVal : 1,
      cluster: resolveKey(data, 'e_cluster', 'cluster') || undefined,
    });
  }

  const sourceCount = Number(resolveKey(gData, 'g_source_count', 'sourceNoteCount'));
  return {
    nodes,
    edges,
    clusters: rebuildClusters(nodes),
    meta: {
      analyzer: resolveKey(gData, 'g_analyzer', 'analyzer') || 'GraphML Import',
      modelId: resolveKey(gData, 'g_model', 'modelId') || 'unknown',
      generatedAt: resolveKey(gData, 'g_generated', 'generatedAt') || '',
      sourceNoteCount: Number.isFinite(sourceCount)
        ? sourceCount
        : nodes.filter((n) => n.type === 'note').length,
    },
  };
}

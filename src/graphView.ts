import {
  GRAPHML_FILENAME,
  GistApiError,
  fetchGist,
  readAllMarkdownNotesInOrder,
  saveGistFile,
  type GistPayload,
  type JotmarkConfig,
} from './gistApi';
import {
  LFM2_MODEL_ID,
  analyzeNotesOffline,
  buildKnowledgeGraphFromExtractions,
  buildSequentialChunks,
  type ChunkExtraction,
  type NoteSource,
} from './graphAnalyzer';
import {
  parseGraphML,
  serializeGraphML,
  type GraphCluster,
  type GraphNode,
  type KnowledgeGraph,
} from './graphml';
import { copyToClipboard, showToast } from './ui';

const SVG_NS = 'http://www.w3.org/2000/svg';
const WORLD_W = 860;
const WORLD_H = 580;
const LOCAL_GRAPHML_CACHE_KEY = 'jotmark.graphml.v1';

interface Point {
  x: number;
  y: number;
}

interface LayoutState {
  positions: Map<string, Point>;
  viewBox: { x: number; y: number; w: number; h: number };
}

export interface GraphViewController {
  setGraphMLXml: (xml: string, persistCache?: boolean) => void;
  updateConfig: (config: JotmarkConfig) => void;
  refreshIfLoaded: () => void;
  clear: () => void;
}

interface GraphViewOptions {
  getConfig: () => JotmarkConfig;
  getFallbackNotes: () => NoteSource[];
  onOpenNoteByFilename: (filename: string) => void;
  onGistUpdated: (gist: GistPayload) => void;
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function seededOffset(seed: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000 - 0.5;
}

function computeConvexHull(pts: Point[]): Point[] {
  if (pts.length <= 2) return pts;
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function buildHullPath(points: Point[], pad: number): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const { x, y } = points[0];
    const r = pad * 1.15;
    return `M ${x - r} ${y} a ${r} ${r} 0 1 0 ${r * 2} 0 a ${r} ${r} 0 1 0 ${-r * 2} 0`;
  }
  if (points.length === 2) {
    const [a, b] = points;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * pad;
    const ny = (dx / len) * pad;
    return [
      `M ${a.x + nx} ${a.y + ny}`,
      `L ${b.x + nx} ${b.y + ny}`,
      `A ${pad} ${pad} 0 0 0 ${b.x - nx} ${b.y - ny}`,
      `L ${a.x - nx} ${a.y - ny}`,
      `A ${pad} ${pad} 0 0 0 ${a.x + nx} ${a.y + ny}`,
      'Z',
    ].join(' ');
  }

  const hull = computeConvexHull(points);
  const cx = hull.reduce((s, p) => s + p.x, 0) / hull.length;
  const cy = hull.reduce((s, p) => s + p.y, 0) / hull.length;

  const expanded = hull.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    return { x: p.x + (dx / len) * pad, y: p.y + (dy / len) * pad };
  });

  // Smooth closed quadratic Bezier loop through edge midpoints
  const n = expanded.length;
  const mid = (i: number) => {
    const a = expanded[i % n];
    const b = expanded[(i + 1) % n];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const start = mid(n - 1);
  const parts: string[] = [`M ${start.x.toFixed(1)} ${start.y.toFixed(1)}`];
  for (let i = 0; i < n; i++) {
    const p = expanded[i];
    const m = mid(i);
    parts.push(`Q ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${m.x.toFixed(1)} ${m.y.toFixed(1)}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

function computeClusteredLayout(graph: KnowledgeGraph): Map<string, Point> {
  const positions = new Map<string, Point>();
  const clusters = graph.clusters;
  const numClusters = Math.max(1, clusters.length);
  const centroids = new Map<string, Point>();

  const ringRx = numClusters === 1 ? 0 : Math.min(260, 130 + numClusters * 22);
  const ringRy = numClusters === 1 ? 0 : Math.min(180, 90 + numClusters * 16);

  clusters.forEach((c, idx) => {
    const angle = (idx / numClusters) * Math.PI * 2 - Math.PI / 2;
    const cx = WORLD_W / 2 + Math.cos(angle) * ringRx;
    const cy = WORLD_H / 2 + Math.sin(angle) * ringRy;
    centroids.set(c.id, { x: cx, y: cy });

    c.nodeIds.forEach((nid, nIdx) => {
      const subAngle = (nIdx / Math.max(1, c.nodeIds.length)) * Math.PI * 2;
      const radius = 38 + Math.min(68, c.nodeIds.length * 6);
      positions.set(nid, {
        x: cx + Math.cos(subAngle) * radius + seededOffset(nid, 1) * 16,
        y: cy + Math.sin(subAngle) * radius + seededOffset(nid, 2) * 16,
      });
    });
  });

  const nodes = graph.nodes;
  const edges = graph.edges;
  if (nodes.length <= 1) return positions;

  const disp = new Map<string, Point>();
  const iterations = Math.min(160, Math.max(85, 190 - nodes.length));
  const idealDist = Math.max(66, Math.min(104, 132 - nodes.length * 1.2));

  for (let iter = 0; iter < iterations; iter++) {
    const temp = 18 * (1 - iter / iterations) + 0.8;
    for (const n of nodes) disp.set(n.id, { x: 0, y: 0 });

    // Pairwise repulsion (keeps intra-cluster labels legible without exploding clusters apart)
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      const pa = positions.get(a.id)!;
      const da = disp.get(a.id)!;
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const pb = positions.get(b.id)!;
        const db = disp.get(b.id)!;
        let dx = pa.x - pb.x;
        let dy = pa.y - pb.y;
        const dist = Math.hypot(dx, dy) || 0.01;
        dx /= dist;
        dy /= dist;

        const sameCluster = a.cluster === b.cluster;
        const minSep = sameCluster ? idealDist * 0.92 : idealDist * 1.35;
        if (dist >= minSep * 1.8) continue;
        const push = sameCluster
          ? ((minSep - dist) > 0 ? (minSep - dist) * 0.35 : 0) + (idealDist * idealDist * 0.14) / Math.max(24, dist)
          : (idealDist * idealDist * 0.22) / Math.max(32, dist);
        const fx = dx * Math.min(push, 18);
        const fy = dy * Math.min(push, 18);
        da.x += fx;
        da.y += fy;
        db.x -= fx;
        db.y -= fy;
      }
    }

    // Spring attraction along edges
    for (const e of edges) {
      const pa = positions.get(e.source);
      const pb = positions.get(e.target);
      const da = disp.get(e.source);
      const db = disp.get(e.target);
      if (!pa || !pb || !da || !db) continue;

      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dist = Math.hypot(dx, dy) || 0.01;
      const sameCluster = Boolean(e.cluster);
      const desired = sameCluster ? idealDist * 0.85 : idealDist * 2.1;
      const force = ((dist - desired) * (sameCluster ? 0.14 : 0.03) * Math.min(1.8, e.weight)) / dist;
      da.x += dx * force;
      da.y += dy * force;
      db.x -= dx * force;
      db.y -= dy * force;
    }

    // Anchor each node warmly around its cluster centroid
    for (const n of nodes) {
      const p = positions.get(n.id)!;
      const d = disp.get(n.id)!;
      const c = centroids.get(n.cluster) ?? { x: WORLD_W / 2, y: WORLD_H / 2 };
      d.x += (c.x - p.x) * 0.16;
      d.y += (c.y - p.y) * 0.16;
    }

    for (const n of nodes) {
      const p = positions.get(n.id)!;
      const d = disp.get(n.id)!;
      const len = Math.hypot(d.x, d.y) || 1;
      const step = Math.min(len, temp);
      p.x += (d.x / len) * step;
      p.y += (d.y / len) * step;
    }
  }

  return positions;
}

function getNodeRadius(node: GraphNode): number {
  const base = node.type === 'note' ? 14 : node.type === 'tag' ? 11.5 : 8.5;
  return Math.min(20, base + (node.weight - 1) * 1.15);
}

function formatBytes(text: string): string {
  const bytes = new Blob([text]).size;
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

function formatNodeTypeLabel(type: GraphNode['type']): string {
  return type[0].toUpperCase() + type.slice(1);
}

function loadCachedGraphML(): string | null {
  try {
    return localStorage.getItem(LOCAL_GRAPHML_CACHE_KEY);
  } catch {
    return null;
  }
}

function saveCachedGraphML(xml: string): void {
  try {
    localStorage.setItem(LOCAL_GRAPHML_CACHE_KEY, xml);
  } catch {
    // Ignore storage quota errors
  }
}

function clearCachedGraphML(): void {
  try {
    localStorage.removeItem(LOCAL_GRAPHML_CACHE_KEY);
  } catch {
    // Ignore
  }
}

export function initGraphView(options: GraphViewOptions): GraphViewController {
  let config = options.getConfig();
  let currentXml = '';
  let currentGraph: KnowledgeGraph | null = null;
  let activeClusterId: string | null = null;
  let selectedNodeId: string | null = null;
  let hoveredNodeId: string | null = null;
  let activeWorker: Worker | null = null;
  let isAnalyzing = false;
  let isSavingXml = false;

  const layout: LayoutState = {
    positions: new Map(),
    viewBox: { x: 0, y: 0, w: WORLD_W, h: WORLD_H },
  };

  // Elements
  const analyzeLfm2Btn = document.getElementById('analyze-lfm2-btn') as HTMLButtonElement | null;
  const analyzeLocalBtn = document.getElementById('analyze-local-btn') as HTMLButtonElement | null;
  const cancelAnalyzeBtn = document.getElementById('cancel-analyze-btn') as HTMLButtonElement | null;
  const engineBadge = document.getElementById('graph-engine-badge');

  const progressPanel = document.getElementById('graph-progress-panel');
  const progressText = document.getElementById('graph-progress-text');
  const progressBar = document.getElementById('graph-progress-bar') as HTMLProgressElement | null;
  const progressDetail = document.getElementById('graph-progress-detail');

  const clusterBar = document.getElementById('graph-cluster-bar');
  const svg = document.getElementById('knowledge-graph-svg') as SVGSVGElement | null;
  const emptyState = document.getElementById('graph-empty-state');
  const emptyScanBtn = document.getElementById('graph-empty-local-btn');

  const zoomInBtn = document.getElementById('graph-zoom-in-btn');
  const zoomOutBtn = document.getElementById('graph-zoom-out-btn');
  const zoomFitBtn = document.getElementById('graph-zoom-fit-btn');

  const inspector = document.getElementById('graph-node-inspector');
  const inspectorCloseBtn = document.getElementById('inspector-close-btn');
  const inspectorTitle = document.getElementById('inspector-node-title');
  const inspectorType = document.getElementById('inspector-node-type');
  const inspectorCluster = document.getElementById('inspector-node-cluster');
  const inspectorSummary = document.getElementById('inspector-node-summary');
  const inspectorLinks = document.getElementById('inspector-node-links');
  const inspectorOpenNoteBtn = document.getElementById('inspector-open-note-btn') as HTMLButtonElement | null;

  const graphmlMeta = document.getElementById('graphml-meta');
  const graphmlCodeWrap = document.getElementById('graphml-code');
  const graphmlCodeEl = graphmlCodeWrap?.querySelector('code') ?? null;
  const copyXmlBtn = document.getElementById('copy-graphml-btn');
  const downloadXmlBtn = document.getElementById('download-graphml-btn');
  const saveXmlBtn = document.getElementById('save-graphml-btn') as HTMLButtonElement | null;
  const wrapXmlBtn = document.getElementById('toggle-wrap-graphml-btn') as HTMLButtonElement | null;

  const applyViewBox = () => {
    if (!svg) return;
    const { x, y, w, h } = layout.viewBox;
    svg.setAttribute('viewBox', `${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`);
  };

  const fitViewToNodes = (nodeIds?: string[]) => {
    if (!currentGraph || currentGraph.nodes.length === 0) {
      layout.viewBox = { x: 0, y: 0, w: WORLD_W, h: WORLD_H };
      applyViewBox();
      return;
    }

    const targets = nodeIds && nodeIds.length > 0
      ? nodeIds.map((id) => layout.positions.get(id)).filter((p): p is Point => Boolean(p))
      : [...layout.positions.values()];

    if (targets.length === 0) {
      layout.viewBox = { x: 0, y: 0, w: WORLD_W, h: WORLD_H };
      applyViewBox();
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of targets) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }

    const pad = 64;
    const spanW = Math.max(260, maxX - minX + pad * 2);
    const spanH = Math.max(200, maxY - minY + pad * 2);
    const aspect = WORLD_W / WORLD_H;

    let w = spanW;
    let h = spanH;
    if (w / h > aspect) {
      h = w / aspect;
    } else {
      w = h * aspect;
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    layout.viewBox = { x: cx - w / 2, y: cy - h / 2, w, h };
    applyViewBox();
  };

  const setProgress = (visible: boolean, text = '', percent = 0, detail = '') => {
    if (progressPanel) progressPanel.hidden = !visible;
    if (progressText) progressText.textContent = text;
    if (progressBar) progressBar.value = Math.max(0, Math.min(100, percent));
    if (progressDetail) progressDetail.textContent = detail;
    if (analyzeLfm2Btn) analyzeLfm2Btn.disabled = visible;
    if (analyzeLocalBtn) analyzeLocalBtn.disabled = visible;
    if (cancelAnalyzeBtn) cancelAnalyzeBtn.hidden = !visible;
  };

  const renderXmlPanel = (highlightNodeId: string | null = null) => {
    if (graphmlMeta) {
      if (!currentGraph || !currentXml) {
        graphmlMeta.textContent = 'No .graphml generated yet';
      } else {
        graphmlMeta.textContent = `${currentGraph.nodes.length} nodes · ${currentGraph.edges.length} edges · ${currentGraph.clusters.length} clusters · ${formatBytes(currentXml)}`;
      }
    }

    if (copyXmlBtn) (copyXmlBtn as HTMLButtonElement).disabled = !currentXml;
    if (downloadXmlBtn) (downloadXmlBtn as HTMLButtonElement).disabled = !currentXml;
    if (saveXmlBtn) saveXmlBtn.disabled = !currentXml || isSavingXml;

    if (!graphmlCodeEl) return;
    if (!currentXml) {
      graphmlCodeEl.textContent = '<!-- Run an analysis above to generate knowledge-graph.graphml from your secret Gist -->';
      return;
    }

    if (!highlightNodeId) {
      graphmlCodeEl.textContent = currentXml;
      return;
    }

    const needle = `<node id="${highlightNodeId}">`;
    const idx = currentXml.indexOf(needle);
    if (idx === -1) {
      graphmlCodeEl.textContent = currentXml;
      return;
    }
    const endTag = '</node>';
    const endIdx = currentXml.indexOf(endTag, idx);
    const sliceEnd = endIdx !== -1 ? endIdx + endTag.length : idx + needle.length;

    const before = document.createTextNode(currentXml.slice(0, idx));
    const mark = document.createElement('mark');
    mark.className = 'xml-highlight';
    mark.textContent = currentXml.slice(idx, sliceEnd);
    const after = document.createTextNode(currentXml.slice(sliceEnd));
    graphmlCodeEl.replaceChildren(before, mark, after);
    mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const renderInspector = () => {
    if (!inspector || !currentGraph || !selectedNodeId) {
      if (inspector) inspector.hidden = true;
      return;
    }

    const node = currentGraph.nodes.find((n) => n.id === selectedNodeId);
    if (!node) {
      inspector.hidden = true;
      return;
    }

    inspector.hidden = false;
    if (inspectorTitle) inspectorTitle.textContent = node.label;
    if (inspectorType) inspectorType.textContent = formatNodeTypeLabel(node.type);

    const cluster = currentGraph.clusters.find((c) => c.id === node.cluster);
    if (inspectorCluster) {
      inspectorCluster.textContent = cluster?.label ?? node.clusterLabel;
      inspectorCluster.dataset.color = String(cluster?.colorIndex ?? 0);
    }

    if (inspectorSummary) {
      if (node.summary) {
        inspectorSummary.textContent = node.summary;
        inspectorSummary.hidden = false;
      } else {
        inspectorSummary.textContent = '';
        inspectorSummary.hidden = true;
      }
    }

    if (inspectorOpenNoteBtn) {
      if (node.sourceFile) {
        inspectorOpenNoteBtn.hidden = false;
        inspectorOpenNoteBtn.dataset.filename = node.sourceFile;
      } else {
        inspectorOpenNoteBtn.hidden = true;
        delete inspectorOpenNoteBtn.dataset.filename;
      }
    }

    if (inspectorLinks) {
      const nodeMap = new Map(currentGraph.nodes.map((n) => [n.id, n]));
      const connected = currentGraph.edges.filter(
        (e) => e.source === node.id || e.target === node.id
      );

      if (connected.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'inspector-link-empty';
        empty.textContent = 'No linked nodes.';
        inspectorLinks.replaceChildren(empty);
      } else {
        const items = connected.slice(0, 12).map((e) => {
          const otherId = e.source === node.id ? e.target : e.source;
          const other = nodeMap.get(otherId);
          const li = document.createElement('li');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'inspector-link-btn';
          const rel = document.createElement('span');
          rel.className = 'inspector-rel';
          rel.textContent = e.relation.replace(/_/g, ' ');
          const targetLabel = document.createElement('span');
          targetLabel.textContent = other?.label ?? otherId;
          btn.append(rel, targetLabel);
          btn.addEventListener('click', () => {
            selectNode(otherId);
          });
          li.appendChild(btn);
          return li;
        });
        inspectorLinks.replaceChildren(...items);
      }
    }
  };

  const selectNode = (nodeId: string | null) => {
    selectedNodeId = nodeId;
    renderInspector();
    renderXmlPanel(nodeId);
    updateHighlightClasses();
  };

  const renderClusterBar = () => {
    if (!clusterBar) return;
    if (!currentGraph || currentGraph.clusters.length === 0) {
      clusterBar.hidden = true;
      clusterBar.replaceChildren();
      return;
    }

    clusterBar.hidden = false;
    const buttons: HTMLButtonElement[] = [];

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'cluster-pill';
    allBtn.textContent = `All clusters (${currentGraph.nodes.length})`;
    allBtn.setAttribute('aria-pressed', String(activeClusterId === null));
    allBtn.addEventListener('click', () => {
      activeClusterId = null;
      renderClusterBar();
      renderGraphSvg();
      fitViewToNodes();
    });
    buttons.push(allBtn);

    for (const c of currentGraph.clusters) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cluster-pill';
      btn.dataset.color = String(c.colorIndex);
      btn.setAttribute('aria-pressed', String(activeClusterId === c.id));
      const dot = document.createElement('span');
      dot.className = 'cluster-dot';
      dot.setAttribute('aria-hidden', 'true');
      const txt = document.createElement('span');
      txt.textContent = `${c.label} (${c.nodeIds.length})`;
      btn.append(dot, txt);
      btn.addEventListener('click', () => {
        activeClusterId = activeClusterId === c.id ? null : c.id;
        renderClusterBar();
        renderGraphSvg();
        fitViewToNodes(activeClusterId ? c.nodeIds : undefined);
      });
      buttons.push(btn);
    }
    clusterBar.replaceChildren(...buttons);
  };

  const getNeighborSet = (nodeId: string | null): Set<string> => {
    const set = new Set<string>();
    if (!nodeId || !currentGraph) return set;
    set.add(nodeId);
    for (const e of currentGraph.edges) {
      if (e.source === nodeId) set.add(e.target);
      if (e.target === nodeId) set.add(e.source);
    }
    return set;
  };

  const updateHighlightClasses = () => {
    if (!svg || !currentGraph) return;
    const focusId = hoveredNodeId ?? selectedNodeId;
    const neighbors = getNeighborSet(focusId);

    svg.querySelectorAll<SVGGElement>('.graph-node').forEach((el) => {
      const id = el.dataset.nodeId ?? '';
      const isDimmed = Boolean(
        (focusId && !neighbors.has(id)) ||
          (activeClusterId && el.dataset.clusterId !== activeClusterId)
      );
      el.classList.toggle('is-dimmed', isDimmed);
      el.classList.toggle('is-selected', id === selectedNodeId);
    });

    svg.querySelectorAll<SVGLineElement>('.graph-edge').forEach((el) => {
      const src = el.dataset.source ?? '';
      const tgt = el.dataset.target ?? '';
      const edgeCluster = el.dataset.clusterId ?? '';
      const touchesFocus = focusId ? src === focusId || tgt === focusId : false;
      const inCluster = !activeClusterId || edgeCluster === activeClusterId || (el.dataset.srcCluster === activeClusterId && el.dataset.tgtCluster === activeClusterId);
      el.classList.toggle('is-dimmed', (focusId ? !touchesFocus : false) || !inCluster);
      el.classList.toggle('is-active', Boolean(focusId && touchesFocus));
    });

    svg.querySelectorAll<SVGGElement>('.graph-cluster-group').forEach((el) => {
      const cid = el.dataset.clusterId ?? '';
      el.classList.toggle('is-dimmed', Boolean(activeClusterId && cid !== activeClusterId));
    });
  };

  const updateClusterHullDom = (cluster: GraphCluster) => {
    if (!svg) return;
    const group = svg.querySelector<SVGGElement>(`.graph-cluster-group[data-cluster-id="${CSS.escape(cluster.id)}"]`);
    if (!group) return;
    const pts = cluster.nodeIds
      .map((id) => layout.positions.get(id))
      .filter((p): p is Point => Boolean(p));
    const pathEl = group.querySelector('path');
    const labelEl = group.querySelector('text');
    if (pathEl) pathEl.setAttribute('d', buildHullPath(pts, 36));
    if (labelEl && pts.length > 0) {
      const minY = Math.min(...pts.map((p) => p.y));
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      labelEl.setAttribute('x', cx.toFixed(1));
      labelEl.setAttribute('y', (minY - 44).toFixed(1));
    }
  };

  let draggingNodeId: string | null = null;
  let draggingPan = false;
  let dragMoved = false;
  let pointerStart = { x: 0, y: 0 };
  let startViewBox = { x: 0, y: 0, w: WORLD_W, h: WORLD_H };

  const clientToWorld = (clientX: number, clientY: number): Point => {
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const rx = (clientX - rect.left) / Math.max(1, rect.width);
    const ry = (clientY - rect.top) / Math.max(1, rect.height);
    return {
      x: layout.viewBox.x + rx * layout.viewBox.w,
      y: layout.viewBox.y + ry * layout.viewBox.h,
    };
  };

  const renderGraphSvg = () => {
    if (!svg) return;
    const hasNodes = Boolean(currentGraph && currentGraph.nodes.length > 0);
    if (emptyState) emptyState.hidden = hasNodes;
    svg.toggleAttribute('hidden', !hasNodes);
    if (!currentGraph || !hasNodes) {
      svg.replaceChildren();
      return;
    }

    const clusterById = new Map(currentGraph.clusters.map((c) => [c.id, c]));
    const nodeById = new Map(currentGraph.nodes.map((n) => [n.id, n]));

    const hullLayer = createSvgEl('g', { class: 'graph-layer-hulls' });
    for (const cluster of currentGraph.clusters) {
      const pts = cluster.nodeIds
        .map((id) => layout.positions.get(id))
        .filter((p): p is Point => Boolean(p));
      if (pts.length === 0) continue;

      const g = createSvgEl('g', {
        class: `graph-cluster-group cluster-color-${cluster.colorIndex}`,
        'data-cluster-id': cluster.id,
      });
      g.appendChild(createSvgEl('path', { class: 'graph-hull', d: buildHullPath(pts, 36) }));

      const minY = Math.min(...pts.map((p) => p.y));
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const lbl = createSvgEl('text', {
        class: 'graph-hull-label',
        x: cx.toFixed(1),
        y: (minY - 44).toFixed(1),
        'text-anchor': 'middle',
      });
      lbl.textContent = cluster.label;
      g.appendChild(lbl);
      hullLayer.appendChild(g);
    }

    const edgeLayer = createSvgEl('g', { class: 'graph-layer-edges' });
    for (const edge of currentGraph.edges) {
      const pa = layout.positions.get(edge.source);
      const pb = layout.positions.get(edge.target);
      const na = nodeById.get(edge.source);
      const nb = nodeById.get(edge.target);
      if (!pa || !pb || !na || !nb) continue;

      const line = createSvgEl('line', {
        class: 'graph-edge',
        x1: pa.x.toFixed(1),
        y1: pa.y.toFixed(1),
        x2: pb.x.toFixed(1),
        y2: pb.y.toFixed(1),
        'stroke-width': Math.min(3, 1 + edge.weight * 0.45).toFixed(2),
        'data-edge-id': edge.id,
        'data-source': edge.source,
        'data-target': edge.target,
        'data-cluster-id': edge.cluster ?? '',
        'data-src-cluster': na.cluster,
        'data-tgt-cluster': nb.cluster,
      });
      const title = createSvgEl('title');
      title.textContent = `${na.label} — ${edge.relation.replace(/_/g, ' ')} — ${nb.label}`;
      line.appendChild(title);
      edgeLayer.appendChild(line);
    }

    const nodeLayer = createSvgEl('g', { class: 'graph-layer-nodes' });
    for (const node of currentGraph.nodes) {
      const p = layout.positions.get(node.id);
      if (!p) continue;
      const cluster = clusterById.get(node.cluster);
      const r = getNodeRadius(node);

      const g = createSvgEl('g', {
        class: `graph-node node-type-${node.type} cluster-color-${cluster?.colorIndex ?? 0}`,
        transform: `translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`,
        tabindex: 0,
        role: 'button',
        'aria-label': `${node.label} (${node.type}, cluster ${node.clusterLabel})`,
        'data-node-id': node.id,
        'data-cluster-id': node.cluster,
      });

      const circle = createSvgEl('circle', {
        class: 'graph-node-circle',
        r: r.toFixed(1),
      });
      g.appendChild(circle);

      // Subtle inner ring for note source nodes so they stand out cleanly
      if (node.type === 'note') {
        g.appendChild(createSvgEl('circle', { class: 'graph-node-ring', r: (r + 3.5).toFixed(1) }));
      }

      const displayLabel = node.label.length > 22 ? `${node.label.slice(0, 20)}…` : node.label;
      const label = createSvgEl('text', {
        class: 'graph-node-label',
        y: (r + 14).toFixed(1),
        'text-anchor': 'middle',
      });
      label.textContent = displayLabel;
      g.appendChild(label);

      g.addEventListener('pointerenter', () => {
        if (draggingNodeId) return;
        hoveredNodeId = node.id;
        updateHighlightClasses();
      });
      g.addEventListener('pointerleave', () => {
        hoveredNodeId = null;
        updateHighlightClasses();
      });
      g.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        draggingNodeId = node.id;
        dragMoved = false;
        pointerStart = { x: e.clientX, y: e.clientY };
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      });
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectNode(node.id);
        }
      });

      nodeLayer.appendChild(g);
    }

    svg.replaceChildren(hullLayer, edgeLayer, nodeLayer);
    updateHighlightClasses();
  };

  const setGraphMLXml = (xml: string, persistCache = true) => {
    try {
      const parsed = parseGraphML(xml);
      currentXml = xml;
      currentGraph = parsed;
      activeClusterId = null;
      selectedNodeId = null;
      hoveredNodeId = null;
      layout.positions = computeClusteredLayout(parsed);
      if (persistCache) saveCachedGraphML(xml);

      if (engineBadge) {
        const isLfm = parsed.meta.analyzer.includes('LFM2');
        engineBadge.textContent = isLfm ? 'LFM2 Hybrid' : 'Local Scan';
        engineBadge.title = `${parsed.meta.analyzer} (${parsed.meta.modelId})`;
        engineBadge.hidden = false;
      }

      renderClusterBar();
      renderGraphSvg();
      fitViewToNodes();
      renderInspector();
      renderXmlPanel();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not parse GraphML file.');
    }
  };

  const saveGraphMLToGist = async (xml: string, silent = false): Promise<boolean> => {
    if (!xml || isSavingXml) return false;
    isSavingXml = true;
    if (saveXmlBtn) {
      saveXmlBtn.disabled = true;
      saveXmlBtn.textContent = 'Saving…';
    }
    try {
      const gist = await saveGistFile(config.gistId, config.token, GRAPHML_FILENAME, xml);
      options.onGistUpdated(gist);
      if (!silent) showToast(`Saved ${GRAPHML_FILENAME} to secret Gist.`);
      return true;
    } catch (err) {
      if (!silent) {
        showToast(
          err instanceof GistApiError
            ? err.message
            : `Generated locally — could not save ${GRAPHML_FILENAME} while offline.`
        );
      }
      return false;
    } finally {
      isSavingXml = false;
      if (saveXmlBtn) {
        saveXmlBtn.disabled = !currentXml;
        saveXmlBtn.textContent = 'Save to Gist';
      }
    }
  };

  const readCompleteNotesForAnalysis = async (): Promise<NoteSource[]> => {
    try {
      const freshGist = await fetchGist(config.gistId, config.token);
      options.onGistUpdated(freshGist);
      return await readAllMarkdownNotesInOrder(freshGist);
    } catch {
      return options.getFallbackNotes();
    }
  };

  const finalizeAndPersistGraph = async (graph: KnowledgeGraph, statusMessage: string) => {
    const xml = serializeGraphML(graph);
    setGraphMLXml(xml, true);
    const saved = await saveGraphMLToGist(xml, true);
    showToast(
      saved
        ? `${statusMessage} Saved ${GRAPHML_FILENAME} to Gist.`
        : `${statusMessage} Kept locally (offline).`
    );
  };

  const runLocalAnalysis = async (reasonPrefix = '') => {
    if (isAnalyzing) return;
    isAnalyzing = true;
    setProgress(true, 'Reading Gist notes…', 20, 'Scanning every Markdown file top to bottom.');

    try {
      const notes = await readCompleteNotesForAnalysis();
      if (notes.length === 0) {
        showToast('No Markdown notes found in your Gist yet.');
        return;
      }
      setProgress(true, 'Clustering concepts…', 75, `Analyzing ${notes.length} note${notes.length === 1 ? '' : 's'} locally.`);
      const graph = analyzeNotesOffline(notes);
      await finalizeAndPersistGraph(
        graph,
        `${reasonPrefix}Mapped ${graph.nodes.length} nodes into ${graph.clusters.length} clusters.`
      );
    } finally {
      isAnalyzing = false;
      setProgress(false);
    }
  };

  const runLfm2Analysis = async () => {
    if (isAnalyzing) return;
    isAnalyzing = true;
    setProgress(true, 'Reading full Gist…', 4, 'Fetching complete Markdown files top to bottom.');

    const notes = await readCompleteNotesForAnalysis();
    if (notes.length === 0) {
      isAnalyzing = false;
      setProgress(false);
      showToast('No Markdown notes found in your Gist yet.');
      return;
    }

    const chunks = buildSequentialChunks(notes);

    try {
      activeWorker?.terminate();
      activeWorker = new Worker(new URL('./llmWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      isAnalyzing = false;
      setProgress(false);
      await runLocalAnalysis('Worker unavailable — used local clustering. ');
      return;
    }

    const worker = activeWorker;
    let settled = false;

    const finishWorker = () => {
      worker.terminate();
      if (activeWorker === worker) activeWorker = null;
      isAnalyzing = false;
      setProgress(false);
    };

    worker.addEventListener('message', async (event: MessageEvent) => {
      const msg = event.data as {
        type: string;
        stage?: string;
        percent?: number;
        detail?: string;
        extractions?: ChunkExtraction[];
        backend?: string;
        message?: string;
      };

      if (msg.type === 'progress') {
        setProgress(
          true,
          msg.stage === 'downloading'
            ? 'Downloading LFM2-350M-Extract…'
            : msg.stage === 'analyzing'
              ? 'Analyzing Gist top to bottom…'
              : 'Building clusters & GraphML…',
          msg.percent ?? 10,
          msg.detail ?? ''
        );
        return;
      }

      if (settled) return;
      settled = true;

      if (msg.type === 'result' && Array.isArray(msg.extractions)) {
        const graph = buildKnowledgeGraphFromExtractions(notes, msg.extractions, {
          analyzer: `LFM2-350M-Extract (${msg.backend ?? 'on-device'})`,
          modelId: LFM2_MODEL_ID,
        });
        finishWorker();
        await finalizeAndPersistGraph(
          graph,
          `LFM2 mapped ${graph.nodes.length} nodes into ${graph.clusters.length} clusters.`
        );
        return;
      }

      if (msg.type === 'cancelled') {
        finishWorker();
        showToast('Analysis cancelled.');
        return;
      }

      // Error -> automatic graceful fallback to local semantic clustering
      finishWorker();
      await runLocalAnalysis('LFM2 unavailable — used local clustering. ');
    });

    worker.addEventListener('error', async () => {
      if (settled) return;
      settled = true;
      finishWorker();
      await runLocalAnalysis('LFM2 unavailable — used local clustering. ');
    });

    worker.postMessage({ type: 'analyze', chunks });
  };

  // Wire pointer pan/drag/wheel zoom on SVG canvas
  svg?.addEventListener('pointerdown', (e) => {
    if (draggingNodeId) return;
    draggingPan = true;
    dragMoved = false;
    pointerStart = { x: e.clientX, y: e.clientY };
    startViewBox = { ...layout.viewBox };
    svg.setPointerCapture?.(e.pointerId);
  });

  window.addEventListener('pointermove', (e) => {
    if (draggingNodeId && svg && currentGraph) {
      const dist = Math.hypot(e.clientX - pointerStart.x, e.clientY - pointerStart.y);
      if (dist > 3) dragMoved = true;
      const world = clientToWorld(e.clientX, e.clientY);
      layout.positions.set(draggingNodeId, world);

      const nodeEl = svg.querySelector<SVGGElement>(`.graph-node[data-node-id="${CSS.escape(draggingNodeId)}"]`);
      nodeEl?.setAttribute('transform', `translate(${world.x.toFixed(1)}, ${world.y.toFixed(1)})`);

      svg.querySelectorAll<SVGLineElement>(`.graph-edge[data-source="${CSS.escape(draggingNodeId)}"]`).forEach((l) => {
        l.setAttribute('x1', world.x.toFixed(1));
        l.setAttribute('y1', world.y.toFixed(1));
      });
      svg.querySelectorAll<SVGLineElement>(`.graph-edge[data-target="${CSS.escape(draggingNodeId)}"]`).forEach((l) => {
        l.setAttribute('x2', world.x.toFixed(1));
        l.setAttribute('y2', world.y.toFixed(1));
      });

      const node = currentGraph.nodes.find((n) => n.id === draggingNodeId);
      const cluster = node ? currentGraph.clusters.find((c) => c.id === node.cluster) : null;
      if (cluster) updateClusterHullDom(cluster);
      return;
    }

    if (draggingPan && svg) {
      const rect = svg.getBoundingClientRect();
      const dx = e.clientX - pointerStart.x;
      const dy = e.clientY - pointerStart.y;
      if (Math.hypot(dx, dy) > 3) dragMoved = true;
      const scaleX = startViewBox.w / Math.max(1, rect.width);
      const scaleY = startViewBox.h / Math.max(1, rect.height);
      layout.viewBox.x = startViewBox.x - dx * scaleX;
      layout.viewBox.y = startViewBox.y - dy * scaleY;
      applyViewBox();
    }
  });

  window.addEventListener('pointerup', () => {
    if (draggingNodeId) {
      const id = draggingNodeId;
      draggingNodeId = null;
      if (!dragMoved) selectNode(id);
    }
    if (draggingPan) {
      draggingPan = false;
      if (!dragMoved && selectedNodeId) {
        selectNode(null);
      }
    }
  });

  svg?.addEventListener(
    'wheel',
    (e) => {
      if (!currentGraph) return;
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.12 : 0.89;
      const cursor = clientToWorld(e.clientX, e.clientY);
      const newW = Math.min(WORLD_W * 3, Math.max(220, layout.viewBox.w * factor));
      const newH = Math.min(WORLD_H * 3, Math.max(160, layout.viewBox.h * factor));
      const rx = (cursor.x - layout.viewBox.x) / layout.viewBox.w;
      const ry = (cursor.y - layout.viewBox.y) / layout.viewBox.h;
      layout.viewBox = {
        x: cursor.x - rx * newW,
        y: cursor.y - ry * newH,
        w: newW,
        h: newH,
      };
      applyViewBox();
    },
    { passive: false }
  );

  const zoomBy = (factor: number) => {
    const cx = layout.viewBox.x + layout.viewBox.w / 2;
    const cy = layout.viewBox.y + layout.viewBox.h / 2;
    const newW = Math.min(WORLD_W * 3, Math.max(220, layout.viewBox.w * factor));
    const newH = Math.min(WORLD_H * 3, Math.max(160, layout.viewBox.h * factor));
    layout.viewBox = { x: cx - newW / 2, y: cy - newH / 2, w: newW, h: newH };
    applyViewBox();
  };

  zoomInBtn?.addEventListener('click', () => zoomBy(0.8));
  zoomOutBtn?.addEventListener('click', () => zoomBy(1.25));
  zoomFitBtn?.addEventListener('click', () => {
    const activeCluster = currentGraph?.clusters.find((c) => c.id === activeClusterId);
    fitViewToNodes(activeCluster?.nodeIds);
  });

  // Buttons
  analyzeLfm2Btn?.addEventListener('click', () => void runLfm2Analysis());
  analyzeLocalBtn?.addEventListener('click', () => void runLocalAnalysis());
  emptyScanBtn?.addEventListener('click', () => void runLocalAnalysis());
  cancelAnalyzeBtn?.addEventListener('click', () => {
    activeWorker?.postMessage({ type: 'cancel' });
    activeWorker?.terminate();
    activeWorker = null;
    isAnalyzing = false;
    setProgress(false);
    showToast('Analysis cancelled.');
  });

  inspectorCloseBtn?.addEventListener('click', () => selectNode(null));
  inspectorOpenNoteBtn?.addEventListener('click', () => {
    const filename = inspectorOpenNoteBtn.dataset.filename;
    if (filename) options.onOpenNoteByFilename(filename);
  });

  copyXmlBtn?.addEventListener('click', async () => {
    if (!currentXml) return;
    const ok = await copyToClipboard(currentXml);
    showToast(ok ? 'Copied knowledge-graph.graphml.' : 'Could not access clipboard.');
  });

  downloadXmlBtn?.addEventListener('click', () => {
    if (!currentXml) return;
    const blob = new Blob([currentXml], { type: 'application/graphml+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = GRAPHML_FILENAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Downloaded ${GRAPHML_FILENAME}`);
  });

  saveXmlBtn?.addEventListener('click', () => {
    if (currentXml) void saveGraphMLToGist(currentXml, false);
  });

  wrapXmlBtn?.addEventListener('click', () => {
    if (!graphmlCodeWrap) return;
    const wrapped = graphmlCodeWrap.classList.toggle('is-wrapped');
    wrapXmlBtn.setAttribute('aria-pressed', String(wrapped));
    wrapXmlBtn.textContent = wrapped ? 'No wrap' : 'Wrap';
  });

  // Hydrate from cached GraphML if present before remote sync completes
  const cached = loadCachedGraphML();
  if (cached) {
    setGraphMLXml(cached, false);
  } else {
    renderGraphSvg();
    renderXmlPanel();
  }

  return {
    setGraphMLXml,
    updateConfig: (next: JotmarkConfig) => {
      config = next;
    },
    refreshIfLoaded: () => {
      if (currentGraph) {
        const activeCluster = currentGraph.clusters.find((c) => c.id === activeClusterId);
        fitViewToNodes(activeCluster?.nodeIds);
      }
    },
    clear: () => {
      activeWorker?.terminate();
      activeWorker = null;
      currentXml = '';
      currentGraph = null;
      activeClusterId = null;
      selectedNodeId = null;
      hoveredNodeId = null;
      clearCachedGraphML();
      if (engineBadge) engineBadge.hidden = true;
      renderClusterBar();
      renderGraphSvg();
      renderInspector();
      renderXmlPanel();
    },
  };
}

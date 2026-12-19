import { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import {
  Filter,
  ChevronDown,
  ChevronUp,
  Search,
  Maximize2,
  Minimize2,
  Crosshair,
  ZoomIn,
  ZoomOut,
  Info,
  X,
  ExternalLink,
  Network,
  BookOpen,
  CalendarCheck,
  Sparkles,
} from 'lucide-react';
import { useNotes, usePublicNotes, usePlanProgress } from '../../lib/hooks';
import { DEFAULT_PLAN_ID, getReadingPlan } from '../../lib/readingPlan';
import { CURATED_DATASETS, getCuratedDataset } from '../../lib/datasets';
import { useTheme } from '../theme-provider';
import {
  buildCanonLayoutGraph,
  buildCuratedDatasetGraph,
  buildNotesForceGraph,
  extractBookName,
  type GraphLink,
  type GraphNode,
} from './graphLayouts';
import { GraphDetailPanel } from './GraphDetailPanel';

interface GraphViewProps {
  onNodeClick?: (noteId: string) => void;
  publicMode?: boolean;
  initialDatasetId?: string | null;
  initialNodeId?: string | null;
  onDatasetChange?: (datasetId: string | null, nodeId?: string | null) => void;
}

const SHORT_DATASET_LABELS: Record<string, string> = {
  'genealogy-jesus': 'Genealogy',
  'timeline-eras': 'Timeline',
  'kings-israel-judah': 'Kings',
};

export function GraphView({
  onNodeClick,
  publicMode = false,
  initialDatasetId = null,
  initialNodeId = null,
  onDatasetChange,
}: GraphViewProps) {
  const { theme } = useTheme();
  const { notes: privateNotes, loading: privateLoading } = useNotes();
  const { publicNotes, loading: publicLoading } = usePublicNotes();
  const plan = useMemo(() => getReadingPlan(DEFAULT_PLAN_ID), []);
  const { completedDays } = usePlanProgress(plan.planId);

  const notes = publicMode ? publicNotes : privateNotes;
  const loading = publicMode ? publicLoading : privateLoading;

  const containerRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<any>(null);
  const userZoomedRef = useRef(false);
  const lastClickRef = useRef<{ id: string; at: number } | null>(null);

  const [dimensions, setDimensions] = useState({ width: 800, height: 600 });
  const [isClient, setIsClient] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Dataset & Layout Mode State
  const [activeDatasetId, setActiveDatasetId] = useState<string | null>(
    initialDatasetId && getCuratedDataset(initialDatasetId) ? initialDatasetId : null,
  );
  const [pendingFocusNodeId, setPendingFocusNodeId] = useState<string | null>(initialNodeId);
  const [notesLayout, setNotesLayout] = useState<'force' | 'canon'>('force');
  const [planOverlay, setPlanOverlay] = useState(false);
  const [curatedFreeForce, setCuratedFreeForce] = useState(false);

  // Sync external deep-link props
  useEffect(() => {
    if (initialDatasetId !== undefined) {
      setActiveDatasetId(
        initialDatasetId && getCuratedDataset(initialDatasetId) ? initialDatasetId : null,
      );
    }
    if (initialNodeId) {
      setPendingFocusNodeId(initialNodeId);
    }
  }, [initialDatasetId, initialNodeId]);

  const activeDataset = useMemo(
    () => (activeDatasetId ? getCuratedDataset(activeDatasetId) : undefined),
    [activeDatasetId],
  );

  // Filter State (My Notes)
  const [showVerses, setShowVerses] = useState(false);
  const [showTags, setShowTags] = useState(true);
  const [showPreachers, setShowPreachers] = useState(true);
  const [showSeries, setShowSeries] = useState(true);

  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [selectedPreachers, setSelectedPreachers] = useState<Set<string>>(new Set());
  const [selectedBooks, setSelectedBooks] = useState<Set<string>>(new Set());

  // Interaction State
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [isolatedNoteId, setIsolatedNoteId] = useState<string | null>(null);
  const [hoveredNode, setHoveredNode] = useState<GraphNode | null>(null);
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);
  const [isLegendOpen, setIsLegendOpen] = useState(true);
  const [isAboutOpen, setIsAboutOpen] = useState(false);

  // Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  useEffect(() => {
    setIsClient(true);
  }, []);

  // Container resize observer with debounced re-fit (only if user hasn't manually zoomed/panned)
  useEffect(() => {
    if (!containerRef.current) return;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver((entries) => {
      if (entries[0]) {
        setDimensions({
          width: entries[0].contentRect.width,
          height: entries[0].contentRect.height,
        });
        if (!userZoomedRef.current && fgRef.current?.zoomToFit) {
          if (resizeTimer) clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {
            if (!userZoomedRef.current) {
              fgRef.current?.zoomToFit?.(350, 60, () => true);
            }
          }, 220);
        }
      }
    });
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      if (resizeTimer) clearTimeout(resizeTimer);
    };
  }, []);

  // Track browser fullscreen changes
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Dynamic filter lists for My Notes
  const allTags = useMemo(
    () =>
      Array.from(
        new Set(
          notes.flatMap((n) => (n.tags || []).map((t) => (typeof t === 'string' ? t.toLowerCase() : ''))),
        ),
      )
        .filter(Boolean)
        .sort(),
    [notes],
  );
  const allPreachers = useMemo(
    () => Array.from(new Set(notes.map((n) => n.preacher))).filter(Boolean).sort(),
    [notes],
  );
  const allBooks = useMemo(
    () =>
      Array.from(new Set(notes.flatMap((n) => (n.verses || []).map(extractBookName))))
        .filter(Boolean)
        .sort(),
    [notes],
  );

  // Build active graph data
  const builtGraph = useMemo(() => {
    if (activeDataset) {
      return buildCuratedDatasetGraph(activeDataset, curatedFreeForce);
    }
    if (notesLayout === 'canon') {
      return buildCanonLayoutGraph(notes, plan, completedDays, planOverlay);
    }
    return buildNotesForceGraph({
      notes,
      showVerses,
      showTags,
      showPreachers,
      showSeries,
      planOverlay,
      selectedTags,
      selectedPreachers,
      selectedBooks,
      isolatedNoteId,
    });
  }, [
    activeDataset,
    curatedFreeForce,
    notesLayout,
    notes,
    plan,
    completedDays,
    planOverlay,
    showVerses,
    showTags,
    showPreachers,
    showSeries,
    selectedTags,
    selectedPreachers,
    selectedBooks,
    isolatedNoteId,
  ]);

  const graphData = useMemo(
    () => ({ nodes: builtGraph.nodes, links: builtGraph.links }),
    [builtGraph],
  );

  const selectedNode = useMemo(
    () => builtGraph.nodes.find((n) => n.id === selectedNodeId) || null,
    [builtGraph.nodes, selectedNodeId],
  );

  // Tune D3 forces dynamically for large screens when using free-force layout
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg || typeof fg.d3Force !== 'function') return;

    const count = Math.max(1, builtGraph.nodes.length);
    const areaFactor = Math.sqrt(Math.max(1, (dimensions.width * dimensions.height) / (800 * 600)));
    const chargeStrength = -Math.min(420, (120 + count * 1.4) * areaFactor);
    const linkDist = Math.min(130, 55 + areaFactor * 20);

    const charge = fg.d3Force('charge');
    if (charge && typeof charge.strength === 'function') {
      charge.strength(chargeStrength);
    }
    const link = fg.d3Force('link');
    if (link && typeof link.distance === 'function') {
      link.distance(linkDist);
    }
    if (typeof fg.d3ReheatSimulation === 'function' && !activeDataset && notesLayout === 'force') {
      fg.d3ReheatSimulation();
    }
  }, [builtGraph.nodes.length, dimensions.width, dimensions.height, activeDataset, notesLayout]);

  // Reset userZoomed flag on dataset/layout switch and auto-fit deterministic layouts
  useEffect(() => {
    userZoomedRef.current = false;
    const isDeterministic = Boolean(activeDataset && !curatedFreeForce) || notesLayout === 'canon';
    if (isDeterministic && fgRef.current?.zoomToFit) {
      const t = setTimeout(() => {
        if (!pendingFocusNodeId) {
          fgRef.current?.zoomToFit?.(400, 60, () => true);
        }
      }, 120);
      return () => clearTimeout(t);
    }
  }, [activeDataset, curatedFreeForce, notesLayout, pendingFocusNodeId]);

  const flyToNode = useCallback((node: GraphNode) => {
    setSelectedNodeId(node.id);
    if (node.x != null && node.y != null && fgRef.current?.centerAt) {
      userZoomedRef.current = true;
      fgRef.current.centerAt(node.x, node.y, 450);
      fgRef.current.zoom?.(2.2, 450);
    }
  }, []);

  // Focus a pending deep-linked or cross-linked node once dataset is loaded
  useEffect(() => {
    if (!pendingFocusNodeId) return;
    const target = builtGraph.nodes.find((n) => n.id === pendingFocusNodeId);
    if (target) {
      setSelectedNodeId(target.id);
      const t = setTimeout(() => {
        if (target.x != null && target.y != null && fgRef.current?.centerAt) {
          userZoomedRef.current = true;
          fgRef.current.centerAt(target.x, target.y, 450);
          fgRef.current.zoom?.(2.0, 450);
        }
      }, 180);
      setPendingFocusNodeId(null);
      return () => clearTimeout(t);
    }
  }, [pendingFocusNodeId, builtGraph.nodes]);

  // Notify URL sync on dataset/node changes
  useEffect(() => {
    onDatasetChange?.(activeDatasetId, selectedNodeId);
  }, [activeDatasetId, selectedNodeId, onDatasetChange]);

  // Search results
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return builtGraph.nodes
      .filter(
        (n) =>
          n.name.toLowerCase().includes(q) ||
          (n.subtitle && n.subtitle.toLowerCase().includes(q)) ||
          (n.curatedNode?.detail && n.curatedNode.detail.toLowerCase().includes(q)),
      )
      .slice(0, 8);
  }, [builtGraph.nodes, searchQuery]);

  // Keyboard shortcuts: Esc clears focus/selection, +/- zooms
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        setSelectedNodeId(null);
        setIsolatedNoteId(null);
        setIsSearchOpen(false);
        setIsAboutOpen(false);
        return;
      }

      if (isInput) return;

      if (e.key === '+' || e.key === '=') {
        const cur = fgRef.current?.zoom?.();
        if (typeof cur === 'number') {
          userZoomedRef.current = true;
          fgRef.current.zoom(cur * 1.3, 250);
        }
      } else if (e.key === '-' || e.key === '_') {
        const cur = fgRef.current?.zoom?.();
        if (typeof cur === 'number') {
          userZoomedRef.current = true;
          fgRef.current.zoom(cur / 1.3, 250);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleEngineStop = useCallback(() => {
    if (!userZoomedRef.current && !pendingFocusNodeId && fgRef.current?.zoomToFit) {
      fgRef.current.zoomToFit(400, 60, () => true);
    }
  }, [pendingFocusNodeId]);

  const handleFitView = () => {
    userZoomedRef.current = false;
    fgRef.current?.zoomToFit?.(400, 60, () => true);
  };

  const handleZoomBy = (factor: number) => {
    const cur = fgRef.current?.zoom?.();
    if (typeof cur === 'number') {
      userZoomedRef.current = true;
      fgRef.current.zoom(cur * factor, 250);
    }
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen unsupported or denied
    }
  };

  const handleSwitchDataset = (datasetId: string | null, nodeId?: string) => {
    setActiveDatasetId(datasetId);
    setSelectedNodeId(null);
    setIsolatedNoteId(null);
    setIsAboutOpen(false);
    setSearchQuery('');
    setPendingFocusNodeId(nodeId || null);
  };

  const handleNodeClick = (rawNode: any) => {
    const node = rawNode as GraphNode;
    const now = Date.now();
    const isDoubleClick =
      lastClickRef.current &&
      lastClickRef.current.id === node.id &&
      now - lastClickRef.current.at < 350;
    lastClickRef.current = { id: node.id, at: now };

    if (isDoubleClick && (node.group === 'note' || node.group === 'plan-note') && node.internalId) {
      // Double-click isolates note neighborhood (or opens if already isolated)
      if (isolatedNoteId === node.internalId && onNodeClick) {
        onNodeClick(node.internalId);
      } else {
        setIsolatedNoteId(node.internalId);
      }
      return;
    }

    // Single-click selects and opens side detail panel
    setSelectedNodeId(node.id);
  };

  // Connected notes for non-note hub nodes (book, tag, preacher, series)
  const selectedHubNotes = useMemo(() => {
    if (!selectedNode || selectedNode.curatedNode || selectedNode.note) return [];
    const neighborIds = builtGraph.neighbors.get(selectedNode.id);
    if (!neighborIds) return [];
    const noteIds = new Set<string>();
    for (const nid of neighborIds) {
      if (nid.startsWith('note_')) noteIds.add(nid.slice(5));
    }
    return notes.filter((n) => n.docId && noteIds.has(n.docId));
  }, [selectedNode, builtGraph.neighbors, notes]);

  // Active highlight set for hover or selection
  const activeHighlightId = hoveredNode?.id || selectedNodeId;
  const activeNeighborSet = useMemo(
    () => (activeHighlightId ? builtGraph.neighbors.get(activeHighlightId) || new Set<string>() : null),
    [activeHighlightId, builtGraph.neighbors],
  );

  const isDark =
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  const drawNode = (rawNode: any, ctx: CanvasRenderingContext2D, globalScale: number) => {
    const node = rawNode as GraphNode;
    if (node.x == null || node.y == null) return;

    const isHighlighted =
      !activeHighlightId ||
      node.id === activeHighlightId ||
      activeNeighborSet?.has(node.id);

    const isSelected = node.id === selectedNodeId;
    const isHovered = node.id === hoveredNode?.id;
    const radius = Math.sqrt(node.val || 4) * 3.1;

    ctx.save?.();
    if (!isHighlighted) {
      ctx.globalAlpha = 0.18;
    }

    // Optional outer ring for Messiah, Named Women, or Selected/Hovered nodes
    if (node.ringColor || isSelected || isHovered) {
      ctx.beginPath();
      ctx.arc(node.x, node.y, radius + 2.5 / Math.max(0.5, globalScale), 0, 2 * Math.PI, false);
      ctx.fillStyle = isSelected ? '#2563eb' : node.ringColor || '#94a3b8';
      ctx.fill();
    }

    // Node body
    ctx.beginPath();
    ctx.arc(node.x, node.y, radius, 0, 2 * Math.PI, false);
    ctx.fillStyle = node.color;
    ctx.fill();

    // Zoom-aware label decluttering
    const isImportant =
      isSelected ||
      isHovered ||
      node.val >= 9 ||
      node.degree >= 5 ||
      Boolean(activeDataset) ||
      (notesLayout === 'canon' && node.group === 'verse');
    const zoomThreshold = activeDataset ? 0.35 : 0.5;

    if (globalScale > zoomThreshold || isImportant) {
      const label = node.name;
      const fontSize = Math.max(9, Math.min(13, 11.5 / globalScale));
      ctx.font = `${isSelected || isHovered ? '700' : '600'} ${fontSize}px Sans-Serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';

      const textY = node.y + radius + 3.5 / globalScale;
      ctx.lineWidth = 3 / globalScale;
      ctx.strokeStyle = isDark ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.9)';
      ctx.strokeText(label, node.x, textY);

      ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a';
      ctx.fillText(label, node.x, textY);
    }

    ctx.restore?.();
  };

  const drawCanvasBackground = (ctx: CanvasRenderingContext2D, globalScale: number) => {
    const fontSize = Math.max(11, 13 / globalScale);
    ctx.font = `700 ${fontSize}px Sans-Serif`;
    ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.55)' : 'rgba(71, 85, 105, 0.55)';

    if (activeDataset?.layout === 'two-lane-timeline' && !curatedFreeForce) {
      ctx.textAlign = 'left';
      ctx.fillText('ISRAEL (NORTH)', -520, -245);
      ctx.fillText('UNITED KINGDOM', -960, -90);
      ctx.fillText('JUDAH (SOUTH · DAVIDIC LINE)', -520, 245);
    } else if (!activeDataset && notesLayout === 'canon') {
      ctx.textAlign = 'center';
      ctx.fillText('OLD TESTAMENT (39 BOOKS)', 0, -270);
      ctx.fillText('NEW TESTAMENT (27 BOOKS)', 0, 50);
    }
  };

  const getLinkColor = (rawLink: any) => {
    const link = rawLink as GraphLink;
    const s = typeof link.source === 'string' ? link.source : (link.source as unknown as GraphNode).id;
    const t = typeof link.target === 'string' ? link.target : (link.target as unknown as GraphNode).id;

    if (activeHighlightId) {
      const touches = s === activeHighlightId || t === activeHighlightId;
      if (!touches) return 'rgba(150, 150, 150, 0.06)';
      return link.isPlanPath ? '#0d9488' : '#3b82f6';
    }
    if (link.isPlanPath) return 'rgba(13, 148, 136, 0.75)';
    return isDark ? 'rgba(148, 163, 184, 0.28)' : 'rgba(100, 116, 139, 0.25)';
  };

  if (loading && !activeDataset) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 bg-background overflow-hidden" ref={containerRef}>
      {/* Top Floating Toolbar: Dataset Picker + Search + Controls */}
      <div className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
        {/* Dataset Picker Pills */}
        <div className="flex flex-wrap items-center gap-1 bg-card/90 backdrop-blur border border-border rounded-xl p-1 shadow-sm pointer-events-auto">
          <button
            type="button"
            onClick={() => handleSwitchDataset(null)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
              !activeDatasetId
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted'
            }`}
          >
            <Network className="w-3.5 h-3.5" /> My Notes
          </button>
          {CURATED_DATASETS.map((ds) => (
            <button
              key={ds.id}
              type="button"
              onClick={() => handleSwitchDataset(ds.id)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                activeDatasetId === ds.id
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              {SHORT_DATASET_LABELS[ds.id] || ds.title}
            </button>
          ))}
        </div>

        {/* Center/Right: Search + Layout Toggles + Controls */}
        <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
          {/* Search Box */}
          <div className="relative">
            <div className="flex items-center bg-card/90 backdrop-blur border border-border rounded-xl px-2.5 py-1.5 shadow-sm">
              <Search className="w-3.5 h-3.5 text-muted-foreground mr-1.5 shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onFocus={() => setIsSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchIndex(0);
                  setIsSearchOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' && searchResults.length > 0) {
                    e.preventDefault();
                    setSearchIndex((i) => (i + 1) % searchResults.length);
                  } else if (e.key === 'ArrowUp' && searchResults.length > 0) {
                    e.preventDefault();
                    setSearchIndex((i) => (i - 1 + searchResults.length) % searchResults.length);
                  } else if (e.key === 'Enter' && searchResults[searchIndex]) {
                    e.preventDefault();
                    flyToNode(searchResults[searchIndex]);
                    setIsSearchOpen(false);
                  }
                }}
                placeholder="Find node..."
                aria-label="Search graph nodes"
                className="bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none w-32 sm:w-44"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setIsSearchOpen(false);
                  }}
                  aria-label="Clear search"
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {isSearchOpen && searchResults.length > 0 && (
              <div className="absolute right-0 mt-1 w-64 bg-card border border-border rounded-xl shadow-xl overflow-hidden z-40">
                {searchResults.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      flyToNode(item);
                      setIsSearchOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2 text-xs flex items-center gap-2 transition-colors ${
                      idx === searchIndex ? 'bg-primary/10 text-primary' : 'hover:bg-muted text-foreground'
                    }`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: item.color }}
                    />
                    <div className="min-w-0">
                      <p className="font-semibold truncate">{item.name}</p>
                      {item.subtitle && (
                        <p className="text-[10px] text-muted-foreground truncate">{item.subtitle}</p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* My Notes Layout + Plan Overlay Toggles */}
          {!activeDataset && (
            <>
              <div className="flex items-center bg-card/90 backdrop-blur border border-border rounded-xl p-0.5 shadow-sm">
                <button
                  type="button"
                  onClick={() => setNotesLayout('force')}
                  className={`px-2 py-1 rounded-lg text-xs font-semibold transition-colors ${
                    notesLayout === 'force'
                      ? 'bg-secondary text-secondary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Force
                </button>
                <button
                  type="button"
                  onClick={() => setNotesLayout('canon')}
                  className={`px-2 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1 ${
                    notesLayout === 'canon'
                      ? 'bg-secondary text-secondary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <BookOpen className="w-3 h-3" /> Canon
                </button>
              </div>

              <button
                type="button"
                onClick={() => setPlanOverlay((v) => !v)}
                className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition-colors inline-flex items-center gap-1 shadow-sm ${
                  planOverlay
                    ? 'bg-teal-600 text-white border-teal-600'
                    : 'bg-card/90 text-foreground border-border hover:bg-muted'
                }`}
              >
                <CalendarCheck className="w-3.5 h-3.5" /> Plan Path
              </button>

              {notesLayout === 'force' && (
                <button
                  type="button"
                  onClick={() => setIsFilterPanelOpen(!isFilterPanelOpen)}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border shadow-sm transition-all text-xs font-semibold ${
                    isFilterPanelOpen
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card/90 text-foreground border-border hover:bg-muted'
                  }`}
                >
                  <Filter className="w-3.5 h-3.5" /> Filters
                </button>
              )}
            </>
          )}

          {/* Curated Dataset Info + Layout Toggle */}
          {activeDataset && (
            <>
              <button
                type="button"
                onClick={() => setCuratedFreeForce((v) => !v)}
                className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition-colors shadow-sm ${
                  curatedFreeForce
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-card/90 text-foreground border-border hover:bg-muted'
                }`}
              >
                {curatedFreeForce ? 'Pinned Layout' : 'Free Force'}
              </button>
              <button
                type="button"
                onClick={() => setIsAboutOpen((v) => !v)}
                className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1 shadow-sm transition-colors ${
                  isAboutOpen
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-card/90 text-foreground border-border hover:bg-muted'
                }`}
              >
                <Info className="w-3.5 h-3.5" /> About
              </button>
            </>
          )}

          {/* Camera Controls */}
          <div className="flex items-center bg-card/90 backdrop-blur border border-border rounded-xl p-0.5 shadow-sm">
            <button
              type="button"
              onClick={() => handleZoomBy(1.3)}
              title="Zoom in (+)"
              aria-label="Zoom in"
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleZoomBy(1 / 1.3)}
              title="Zoom out (-)"
              aria-label="Zoom out"
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleFitView}
              title="Fit to screen"
              aria-label="Fit to screen"
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
            >
              <Crosshair className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleToggleFullscreen}
              title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Collapsible Legend (Bottom-Left on desktop so top toolbar stays clean) */}
      <div className="absolute top-16 left-3 z-10">
        <button
          type="button"
          onClick={() => setIsLegendOpen(!isLegendOpen)}
          className="flex items-center justify-between w-44 gap-2 bg-card/85 backdrop-blur px-3 py-2 rounded-xl border border-border shadow-sm transition-all hover:bg-muted"
        >
          <span className="font-bold text-xs text-foreground">Legend</span>
          {isLegendOpen ? (
            <ChevronUp className="w-4 h-4 text-muted-foreground" />
          ) : (
            <ChevronDown className="w-4 h-4 text-muted-foreground" />
          )}
        </button>

        {isLegendOpen && (
          <div className="mt-2 bg-card/85 backdrop-blur p-3.5 rounded-xl border border-border shadow-sm w-48 space-y-2">
            <h2 className="text-sm font-bold text-foreground">
              {activeDataset ? activeDataset.title : 'Graph Explorer'}
            </h2>
            {activeDataset?.id === 'kings-israel-judah' ? (
              <div className="flex flex-col gap-1 text-xs font-medium">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-emerald-500" /> Good reign
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-amber-500" /> Mixed reign
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-red-500" /> Evil reign
                </div>
              </div>
            ) : activeDataset?.id === 'genealogy-jesus' ? (
              <div className="flex flex-col gap-1 text-xs font-medium">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#f97316' }} /> Lineage
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#ec4899' }} /> Four Named Women
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#f59e0b' }} /> Jesus (Messiah)
                </div>
              </div>
            ) : activeDataset ? (
              <div className="flex flex-col gap-1 text-xs font-medium">
                {Object.entries(activeDataset.nodeTypes).map(([key, cfg]) => (
                  <div key={key} className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-full" style={{ backgroundColor: cfg.color }} />{' '}
                    {cfg.label}
                  </div>
                ))}
              </div>
            ) : notesLayout === 'canon' ? (
              <div className="flex flex-col gap-1 text-xs font-medium">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-emerald-500" /> 100% Covered
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-blue-500" /> 50–99% Covered
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-yellow-500" /> 1–49% Covered
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-slate-400" /> Unread Book
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#f97316' }} /> Sermon Note
                </div>
                {planOverlay && (
                  <div className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#0d9488' }} /> Plan Reflection
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-1 text-xs font-medium">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#f97316' }} /> Notes
                </div>
                {planOverlay && (
                  <div className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#0d9488' }} /> Plan Reflections
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#3b82f6' }} /> Preachers
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#a855f7' }} /> Series
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#22c55e' }} /> Tags
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: '#eab308' }} /> Verses
                </div>
              </div>
            )}
            <p className="text-[10px] text-muted-foreground italic">
              Click any node for details · Double-click a note to isolate · Esc clears.
            </p>
          </div>
        )}
      </div>

      {/* Curated Dataset About / Provenance Popover */}
      {activeDataset && isAboutOpen && (
        <div className="absolute top-16 right-4 z-30 w-80 max-h-[70vh] overflow-y-auto bg-card/95 backdrop-blur border border-border rounded-2xl shadow-xl p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="font-bold text-sm text-foreground">{activeDataset.title}</h3>
              <p className="text-[11px] text-muted-foreground">
                {activeDataset.nodes.length} nodes · {activeDataset.edges.length} connections
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAboutOpen(false)}
              className="p-1 rounded-full hover:bg-muted text-muted-foreground"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs text-foreground/90 leading-relaxed">{activeDataset.description}</p>
          {activeDataset.notes && (
            <p className="text-[11px] text-muted-foreground bg-muted/50 p-2.5 rounded-lg leading-relaxed">
              {activeDataset.notes}
            </p>
          )}
          <div className="space-y-1 pt-1 border-t border-border">
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Sources &amp; Provenance
            </h4>
            <ul className="space-y-1">
              {activeDataset.sources.map((src) => (
                <li key={src.url}>
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    {src.title} ({src.publisher}) <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Filter Panel (My Notes Force Mode) */}
      {!activeDataset && notesLayout === 'force' && (
        <div
          className={`absolute top-16 right-4 z-20 bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85 p-4 rounded-xl border border-border shadow-lg max-h-[70vh] overflow-y-auto w-64 flex flex-col gap-4 transition-all origin-top-right ${
            isFilterPanelOpen ? 'scale-100 opacity-100' : 'scale-95 opacity-0 pointer-events-none'
          }`}
        >
          <div className="flex justify-between items-center">
            <h3 className="font-bold text-sm text-foreground">Visibility</h3>
            {isolatedNoteId && (
              <button
                type="button"
                onClick={() => setIsolatedNoteId(null)}
                className="text-[10px] bg-secondary text-secondary-foreground px-2 py-1 rounded hover:opacity-80"
              >
                Clear Focus
              </button>
            )}
          </div>

          <div className="flex flex-col gap-2 border-b border-border pb-4">
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                className="rounded"
                checked={showVerses}
                onChange={(e) => setShowVerses(e.target.checked)}
              />{' '}
              Show Verses
            </label>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                className="rounded"
                checked={showTags}
                onChange={(e) => setShowTags(e.target.checked)}
              />{' '}
              Show Tags
            </label>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                className="rounded"
                checked={showPreachers}
                onChange={(e) => setShowPreachers(e.target.checked)}
              />{' '}
              Show Preachers
            </label>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                className="rounded"
                checked={showSeries}
                onChange={(e) => setShowSeries(e.target.checked)}
              />{' '}
              Show Series
            </label>
          </div>

          {allTags.length > 0 && (
            <div className="flex flex-col gap-2">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Filter by Tag
              </h4>
              <div className="flex flex-wrap gap-1">
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      const newSet = new Set(selectedTags);
                      if (newSet.has(tag)) newSet.delete(tag);
                      else newSet.add(tag);
                      setSelectedTags(newSet);
                    }}
                    className={`text-[10px] px-2 py-1 rounded-full transition-colors font-medium border ${
                      selectedTags.has(tag)
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-transparent text-muted-foreground border-border hover:bg-muted'
                    }`}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            </div>
          )}

          {allPreachers.length > 0 && (
            <div className="flex flex-col gap-2">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Filter by Preacher
              </h4>
              <div className="flex flex-wrap gap-1">
                {allPreachers.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      const newSet = new Set(selectedPreachers);
                      if (newSet.has(p)) newSet.delete(p);
                      else newSet.add(p);
                      setSelectedPreachers(newSet);
                    }}
                    className={`text-[10px] px-2 py-1 rounded-full transition-colors font-medium border ${
                      selectedPreachers.has(p)
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-transparent text-muted-foreground border-border hover:bg-muted'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          {allBooks.length > 0 && (
            <div className="flex flex-col gap-2">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Filter by Book
              </h4>
              <div className="flex flex-wrap gap-1">
                {allBooks.map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => {
                      const newSet = new Set(selectedBooks);
                      if (newSet.has(b)) newSet.delete(b);
                      else newSet.add(b);
                      setSelectedBooks(newSet);
                    }}
                    className={`text-[10px] px-2 py-1 rounded-full transition-colors font-medium border ${
                      selectedBooks.has(b)
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-transparent text-muted-foreground border-border hover:bg-muted'
                    }`}
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Hover Tooltip Banner */}
      {hoveredNode && !selectedNode && (
        <div className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 z-20 bg-card/95 backdrop-blur border border-border px-4 py-2 rounded-xl shadow-lg max-w-sm text-center">
          <p className="text-xs font-bold text-foreground">{hoveredNode.name}</p>
          {hoveredNode.subtitle && (
            <p className="text-[11px] text-muted-foreground">{hoveredNode.subtitle}</p>
          )}
          {hoveredNode.note && hoveredNode.note.verses.length > 0 && (
            <p className="text-[10px] text-primary mt-0.5 truncate">
              {hoveredNode.note.verses.join(' · ')}
            </p>
          )}
        </div>
      )}

      {/* Isolation Banner */}
      {isolatedNoteId && (
        <div className="absolute bottom-6 left-4 z-20 bg-primary/95 backdrop-blur text-primary-foreground px-4 py-2 rounded-full shadow-lg flex items-center gap-3">
          <span className="text-xs font-semibold line-clamp-1 max-w-[180px]">
            Isolated: {notes.find((n) => n.docId === isolatedNoteId)?.title}
          </span>
          <button
            type="button"
            onClick={() => setIsolatedNoteId(null)}
            title="Clear Focus"
            className="text-xs bg-primary-foreground/20 hover:bg-primary-foreground/30 px-2 py-0.5 rounded-full font-bold"
          >
            Clear
          </button>
        </div>
      )}

      {/* Side Detail Panel (single-click selection) */}
      {selectedNode && (
        <GraphDetailPanel
          key={selectedNode.id}
          node={selectedNode}
          activeDataset={activeDataset}
          userNotes={privateNotes}
          publicNotes={publicNotes}
          connectedNotes={selectedHubNotes}
          onClose={() => setSelectedNodeId(null)}
          onOpenNote={onNodeClick}
          onIsolateNote={
            !activeDataset && notesLayout === 'force'
              ? (id) => setIsolatedNoteId((cur) => (cur === id ? null : id))
              : undefined
          }
          onNavigateDataset={(dsId, nodeId) => handleSwitchDataset(dsId, nodeId)}
        />
      )}

      {isClient && dimensions.width > 0 && (
        <ForceGraph2D
          ref={fgRef}
          width={dimensions.width}
          height={dimensions.height}
          graphData={graphData}
          nodeLabel={() => ''}
          nodeCanvasObject={drawNode}
          onRenderFramePre={drawCanvasBackground}
          nodeColor="color"
          linkColor={getLinkColor}
          linkWidth={(rawLink: any) => {
            const link = rawLink as GraphLink;
            if (link.isPlanPath) return 2.2;
            const s = typeof link.source === 'string' ? link.source : (link.source as unknown as GraphNode)?.id;
            const t = typeof link.target === 'string' ? link.target : (link.target as unknown as GraphNode)?.id;
            if (activeHighlightId && (s === activeHighlightId || t === activeHighlightId)) return 2;
            return 1;
          }}
          linkDirectionalArrowLength={activeDataset ? 4 : 0}
          linkDirectionalArrowRelPos={0.9}
          onNodeClick={handleNodeClick}
          onNodeHover={(node: any) => setHoveredNode((node as GraphNode) || null)}
          onBackgroundClick={() => {
            setSelectedNodeId(null);
            setIsSearchOpen(false);
          }}
          onZoom={() => {
            userZoomedRef.current = true;
          }}
          onEngineStop={handleEngineStop}
          nodeRelSize={4}
          d3VelocityDecay={0.18}
          d3AlphaDecay={0.025}
          cooldownTicks={activeDataset && !curatedFreeForce ? 0 : notesLayout === 'canon' ? 0 : 120}
        />
      )}
    </div>
  );
}

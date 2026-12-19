import { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import ForceGraph2D, { type ForceGraphMethods } from 'react-force-graph-2d';
import {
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
  List,
  Layers,
  Clock,
  Compass,
  PlusCircle,
  RotateCcw,
} from 'lucide-react';
import { useNotes, usePublicNotes, usePlanProgress } from '../../lib/hooks';
import { DEFAULT_PLAN_ID, getReadingPlan } from '../../lib/readingPlan';
import { CURATED_DATASETS, getCuratedDataset, type CuratedNode } from '../../lib/datasets';
import { BIBLE_BOOK_META, getBookMeta } from '../../lib/bibleBooks';
import { useTheme } from '../theme-provider';
import {
  GRAPH_COLORS,
  buildCuratedDatasetGraph,
  buildEgoGraph,
  buildFullNotesIndex,
  canonBookColor,
  getCurrentPlanEraId,
  isPlanReflectionNote,
  type GraphLink,
  type GraphNode,
} from './graphLayouts';
import { GraphDetailPanel } from './GraphDetailPanel';
import { TimelineSpineView } from './TimelineSpineView';
import { KingsGanttView } from './KingsGanttView';
import { GenealogyStoryView } from './GenealogyStoryView';
import { NotesCanonView, type CanonBookSelection } from './NotesCanonView';
import { NotesSeriesView, type SeriesClusterSelection } from './NotesSeriesView';
import { NotesTimelineView } from './NotesTimelineView';
import type { Note } from '../../lib/types';

export type MyNotesMode = 'canon' | 'series' | 'timeline' | 'explore';

const EGO_STORAGE_KEY = 'sanctuary_graph_ego_v1';

function readPersistedEgoState(): { rootId: string | null; hopDepth: number } {
  if (typeof window === 'undefined') return { rootId: null, hopDepth: 1 };
  try {
    const raw = window.sessionStorage.getItem(EGO_STORAGE_KEY);
    if (!raw) return { rootId: null, hopDepth: 1 };
    const parsed = JSON.parse(raw) as { rootId?: unknown; hopDepth?: unknown };
    return {
      rootId: typeof parsed.rootId === 'string' && parsed.rootId ? parsed.rootId : null,
      hopDepth:
        typeof parsed.hopDepth === 'number' && parsed.hopDepth >= 1 && parsed.hopDepth <= 3
          ? parsed.hopDepth
          : 1,
    };
  } catch {
    return { rootId: null, hopDepth: 1 };
  }
}

function writePersistedEgoState(rootId: string | null, hopDepth: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(EGO_STORAGE_KEY, JSON.stringify({ rootId, hopDepth }));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

interface GraphViewProps {
  onNodeClick?: (noteId: string) => void;
  publicMode?: boolean;
  advancedViews?: boolean;
  initialDatasetId?: string | null;
  initialNodeId?: string | null;
  onDatasetChange?: (datasetId: string | null, nodeId?: string | null) => void;
}

const SHORT_DATASET_LABELS: Record<string, string> = {
  'genealogy-jesus': 'Genealogy',
  'timeline-eras': 'Timeline',
  'kings-israel-judah': 'Kings',
};

const DEFAULT_SIMPLE_DATASET_ID = 'timeline-eras';

export function GraphView({
  onNodeClick,
  publicMode = false,
  advancedViews = true,
  initialDatasetId = null,
  initialNodeId = null,
  onDatasetChange,
}: GraphViewProps) {
  const { theme } = useTheme();
  const { notes: privateNotes, loading: privateLoading } = useNotes();
  const { publicNotes, loading: publicLoading } = usePublicNotes();
  const plan = useMemo(() => getReadingPlan(DEFAULT_PLAN_ID), []);
  const { completedDays, startDate } = usePlanProgress(plan.planId);

  const notes = publicMode ? publicNotes : privateNotes;
  const loading = publicMode ? publicLoading : privateLoading;

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined);
  const userZoomedRef = useRef(false);
  const programmaticUntilRef = useRef(0);

  const [dimensions, setDimensions] = useState(() => ({
    width: typeof window !== 'undefined' ? Math.max(320, window.innerWidth) : 800,
    height: typeof window !== 'undefined' ? Math.max(360, window.innerHeight - 160) : 600,
  }));
  const isClient = typeof window !== 'undefined';
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  // On mobile (<640px), Genealogy defaults to the Story List; in Advanced mode users may opt into the canvas tree
  const [mobileGenealogyCanvas, setMobileGenealogyCanvas] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsMobileViewport(window.innerWidth < 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Dataset & My Notes Mode State (Simple mode shows curated datasets only; Advanced mode defaults to calm Canon grid)
  const [activeDatasetId, setActiveDatasetId] = useState<string | null>(() => {
    if (initialDatasetId && getCuratedDataset(initialDatasetId)) return initialDatasetId;
    return advancedViews ? null : DEFAULT_SIMPLE_DATASET_ID;
  });
  const [pendingFocusNodeId, setPendingFocusNodeId] = useState<string | null>(initialNodeId);
  const [syncedInitialKey, setSyncedInitialKey] = useState(
    `${initialDatasetId ?? ''}|${initialNodeId ?? ''}|${String(advancedViews)}`,
  );
  const currentInitialKey = `${initialDatasetId ?? ''}|${initialNodeId ?? ''}|${String(advancedViews)}`;
  if (currentInitialKey !== syncedInitialKey) {
    setSyncedInitialKey(currentInitialKey);
    if (initialDatasetId && getCuratedDataset(initialDatasetId)) {
      setActiveDatasetId(initialDatasetId);
    } else if (!advancedViews) {
      setActiveDatasetId(DEFAULT_SIMPLE_DATASET_ID);
    } else if (initialDatasetId === null) {
      setActiveDatasetId(null);
    }
    if (initialNodeId) {
      setPendingFocusNodeId(initialNodeId);
    }
  }
  const [myNotesMode, setMyNotesMode] = useState<MyNotesMode>('canon');
  const [planOverlay, setPlanOverlay] = useState(false);
  const [selectedPreacher, setSelectedPreacher] = useState<string | null>(null);
  const [curatedFreeForce, setCuratedFreeForce] = useState(false);

  // Ego Explore state (persisted in sessionStorage across tab/dataset switches)
  const [egoRootId, setEgoRootId] = useState<string | null>(() => readPersistedEgoState().rootId);
  const [egoHopDepth, setEgoHopDepth] = useState<number>(() => readPersistedEgoState().hopDepth);

  useEffect(() => {
    writePersistedEgoState(egoRootId, egoHopDepth);
  }, [egoRootId, egoHopDepth]);

  // Detail Panel Selection State
  const [selectedPanelNode, setSelectedPanelNode] = useState<GraphNode | null>(null);
  const [selectedPanelNotes, setSelectedPanelNotes] = useState<Note[]>([]);

  // Hover, Legend & About State (Legend defaults closed so it never occludes Column I or canvas content)
  const [hoveredNode, setHoveredNode] = useState<GraphNode | null>(null);
  const [isLegendOpen, setIsLegendOpen] = useState(false);
  const [isAboutOpen, setIsAboutOpen] = useState(false);

  // Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  const effectiveDatasetId = activeDatasetId || (!advancedViews ? DEFAULT_SIMPLE_DATASET_ID : null);

  const activeDataset = useMemo(
    () => (effectiveDatasetId ? getCuratedDataset(effectiveDatasetId) : undefined),
    [effectiveDatasetId],
  );

  const currentPlanEra = useMemo(
    () => getCurrentPlanEraId(plan, startDate),
    [plan, startDate],
  );

  // On mobile (<640px), Genealogy uses the readable Story List (canvas remains optional in Advanced mode).
  // Desktop (>=640px) keeps the 3-column ForceGraph2D tree unchanged.
  const usesGenealogyStory =
    activeDataset?.id === 'genealogy-jesus' &&
    isMobileViewport &&
    (!advancedViews || !mobileGenealogyCanvas);

  // Is the current view rendered via ForceGraph2D canvas?
  // Timeline, Kings, and mobile Genealogy Story use dedicated non-canvas layouts.
  const usesCanvas =
    (activeDataset?.id === 'genealogy-jesus' && !usesGenealogyStory) ||
    (!activeDataset && myNotesMode === 'explore');

  // Measure canvas container for ForceGraph2D views
  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;

    const updateSize = (w: number, h: number) => {
      if (w > 0 && h > 0) {
        setDimensions((prev) =>
          Math.abs(prev.width - w) > 1 || Math.abs(prev.height - h) > 1
            ? { width: Math.round(w), height: Math.round(h) }
            : prev,
        );
      }
    };

    const rect = el.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    const observer = new ResizeObserver((entries) => {
      if (entries[0]) {
        updateSize(entries[0].contentRect.width, entries[0].contentRect.height);
      }
    });
    observer.observe(el);

    const onOrientationChange = () => {
      userZoomedRef.current = false;
      const r = el.getBoundingClientRect();
      updateSize(r.width, r.height);
    };
    window.addEventListener('orientationchange', onOrientationChange);

    return () => {
      observer.disconnect();
      window.removeEventListener('orientationchange', onOrientationChange);
    };
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      userZoomedRef.current = false;
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Full notes index for unified search + hub lookups
  const fullNotesIndex = useMemo(
    () => buildFullNotesIndex(notes, planOverlay),
    [notes, planOverlay],
  );

  // Ego Graph (My Notes -> Explore)
  const egoResult = useMemo(
    () =>
      !activeDataset && myNotesMode === 'explore'
        ? buildEgoGraph(notes, egoRootId, egoHopDepth, planOverlay)
        : null,
    [activeDataset, myNotesMode, notes, egoRootId, egoHopDepth, planOverlay],
  );

  // Active ForceGraph2D dataset (Genealogy or My Notes Explore)
  const canvasGraph = useMemo(() => {
    if (activeDataset && activeDataset.id === 'genealogy-jesus') {
      return buildCuratedDatasetGraph(activeDataset, curatedFreeForce, dimensions);
    }
    if (egoResult) {
      return egoResult.graph;
    }
    return {
      nodes: [],
      links: [],
      neighbors: new Map<string, Set<string>>(),
      isDeterministic: true,
      guides: [],
    };
  }, [activeDataset, curatedFreeForce, dimensions, egoResult]);

  const canvasGraphData = useMemo(
    () => ({ nodes: canvasGraph.nodes, links: canvasGraph.links }),
    [canvasGraph],
  );

  const egoRootNode = useMemo(
    () =>
      egoResult?.resolvedRootId
        ? canvasGraph.nodes.find((n) => n.id === egoResult.resolvedRootId) || null
        : null,
    [egoResult, canvasGraph.nodes],
  );

  const markProgrammaticZoom = useCallback((ms: number) => {
    programmaticUntilRef.current = Date.now() + ms;
  }, []);

  // Programmatic fit-to-canvas for all ForceGraph2D views
  const fitAllNodes = useCallback(
    (duration = 320) => {
      const fg = fgRef.current;
      if (!fg || !usesCanvas || dimensions.width <= 0 || dimensions.height <= 0) return;

      markProgrammaticZoom(duration + 250);

      if (
        canvasGraph.isDeterministic &&
        canvasGraph.bounds &&
        typeof fg.centerAt === 'function' &&
        typeof fg.zoom === 'function'
      ) {
        const { minX, maxX, minY, maxY } = canvasGraph.bounds;
        const spanX = Math.max(1, maxX - minX);
        const spanY = Math.max(1, maxY - minY);
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const padPx = dimensions.width < 640 ? 18 : 28;
        const availW = Math.max(100, dimensions.width - padPx * 2);
        const availH = Math.max(100, dimensions.height - padPx * 2);
        const targetZoom = Math.max(0.18, Math.min(2.2, Math.min(availW / spanX, availH / spanY)));

        fg.centerAt(cx, cy, duration);
        fg.zoom(targetZoom, duration);
        return;
      }

      if (typeof fg.zoomToFit === 'function') {
        const pad = dimensions.width < 640 ? 28 : 56;
        fg.zoomToFit(duration, pad, () => true);
      }
    },
    [usesCanvas, canvasGraph.isDeterministic, canvasGraph.bounds, dimensions.width, dimensions.height, markProgrammaticZoom],
  );

  // Reset manual zoom on view/dataset/ego switch
  useEffect(() => {
    userZoomedRef.current = false;
  }, [activeDatasetId, myNotesMode, curatedFreeForce, egoRootId, egoHopDepth]);

  // Auto-fit on load, switch, and resize until user manually pans/zooms
  useEffect(() => {
    if (!usesCanvas || userZoomedRef.current || pendingFocusNodeId) return;
    const raf = requestAnimationFrame(() => {
      if (!userZoomedRef.current && !pendingFocusNodeId) {
        fitAllNodes(0);
      }
    });
    const t = setTimeout(() => {
      if (!userZoomedRef.current && !pendingFocusNodeId) {
        fitAllNodes(260);
      }
    }, 90);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [usesCanvas, fitAllNodes, pendingFocusNodeId, activeDatasetId, myNotesMode, egoRootId, egoHopDepth]);

  // Helper to resolve connected notes for any hub node in My Notes
  const getConnectedNotesForNodeId = useCallback(
    (nodeId: string): Note[] => {
      const neighborIds = fullNotesIndex.neighbors.get(nodeId);
      if (!neighborIds) return [];
      const docIds = new Set<string>();
      for (const nid of neighborIds) {
        if (nid.startsWith('note_')) docIds.add(nid.slice(5));
      }
      return notes
        .filter((n) => n.docId && docIds.has(n.docId))
        .sort((a, b) => b.sermonDate.getTime() - a.sermonDate.getTime());
    },
    [fullNotesIndex.neighbors, notes],
  );

  // Focus a pending deep-linked or cross-linked curated node
  useEffect(() => {
    if (!pendingFocusNodeId || !activeDataset) return;
    const cn = activeDataset.nodes.find((n) => n.id === pendingFocusNodeId);
    if (!cn) return;

    if (
      activeDataset.id === 'timeline-eras' ||
      activeDataset.id === 'kings-israel-judah' ||
      usesGenealogyStory
    ) {
      const nodeColor =
        activeDataset.id === 'kings-israel-judah'
          ? cn.verdict === 'good'
            ? GRAPH_COLORS.verdictGood
            : cn.verdict === 'mixed'
              ? GRAPH_COLORS.verdictMixed
              : GRAPH_COLORS.verdictEvil
          : activeDataset.id === 'genealogy-jesus'
            ? cn.highlight === 'messiah'
              ? GRAPH_COLORS.messiah
              : cn.highlight === 'named-woman' || cn.id === 'mary'
                ? GRAPH_COLORS.namedWoman
                : GRAPH_COLORS.note
            : GRAPH_COLORS.era;
      const t = setTimeout(() => {
        setSelectedPanelNode({
          id: cn.id,
          name: cn.name,
          subtitle: cn.dates || cn.era,
          group: 'curated',
          color: nodeColor,
          curatedNode: cn,
          val: 6,
          degree: 0,
        });
        setSelectedPanelNotes([]);
        setPendingFocusNodeId(null);
      }, 0);
      return () => clearTimeout(t);
    }

    const target = canvasGraph.nodes.find((n) => n.id === pendingFocusNodeId);
    if (target) {
      const tSelect = setTimeout(() => {
        setSelectedPanelNode(target);
        setSelectedPanelNotes([]);
        setPendingFocusNodeId(null);
      }, 0);
      const tCam = setTimeout(() => {
        const nx = target.fx ?? target.x;
        const ny = target.fy ?? target.y;
        if (nx != null && ny != null && fgRef.current?.centerAt) {
          userZoomedRef.current = true;
          markProgrammaticZoom(650);
          fgRef.current.centerAt(nx, ny, 450);
          fgRef.current.zoom?.(1.8, 450);
        }
      }, 150);
      return () => {
        clearTimeout(tSelect);
        clearTimeout(tCam);
      };
    }
  }, [pendingFocusNodeId, activeDataset, usesGenealogyStory, canvasGraph.nodes, markProgrammaticZoom]);

  // URL sync
  useEffect(() => {
    onDatasetChange?.(effectiveDatasetId, selectedPanelNode?.id || null);
  }, [effectiveDatasetId, selectedPanelNode?.id, onDatasetChange]);

  // Unified search across current dataset OR all My Notes entities (note/book/series/tag/preacher)
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];

    if (activeDataset) {
      return activeDataset.nodes
        .filter(
          (n) =>
            n.name.toLowerCase().includes(q) ||
            (n.dates?.toLowerCase().includes(q) ?? false) ||
            n.detail.toLowerCase().includes(q) ||
            (n.books || []).some((b) => b.toLowerCase().includes(q)),
        )
        .slice(0, 8)
        .map((cn) => ({
          id: cn.id,
          name: cn.name,
          subtitle: cn.dates || cn.era,
          color:
            cn.verdict === 'good'
              ? GRAPH_COLORS.verdictGood
              : cn.verdict === 'evil'
                ? GRAPH_COLORS.verdictEvil
                : cn.verdict === 'mixed'
                  ? GRAPH_COLORS.verdictMixed
                  : activeDataset.nodeTypes[cn.type]?.color || GRAPH_COLORS.era,
          curatedNode: cn,
        }));
    }

    const trimmed = searchQuery.trim();
    const aliasMeta = getBookMeta(trimmed);
    const seenIds = new Set<string>();
    const results: Array<{
      id: string;
      name: string;
      subtitle?: string;
      color: string;
      graphNode: GraphNode;
    }> = [];

    const existingById = new Map(fullNotesIndex.nodes.map((n) => [n.id, n]));

    const pushBook = (bookName: string) => {
      const id = `verse_${bookName}`;
      if (seenIds.has(id)) return;
      seenIds.add(id);
      const existing = existingById.get(id);
      const graphNode: GraphNode = existing || {
        id,
        name: bookName,
        subtitle: 'Bible Book',
        group: 'verse',
        color: GRAPH_COLORS.bookUnread,
        val: 5,
        degree: 0,
      };
      results.push({
        id,
        name: bookName,
        subtitle: existing ? `Bible Book · ${existing.degree} notes` : 'Bible Book',
        color: graphNode.color,
        graphNode,
      });
    };

    // 1. Exact/alias Bible book match first (e.g. "Psalms", "Psalm", "1 Cor", "Song of Songs")
    if (aliasMeta) {
      pushBook(aliasMeta.name);
    }

    // 2. Partial match on canonical 66 books
    for (const meta of BIBLE_BOOK_META) {
      if (results.length >= 4) break;
      if (
        meta.name.toLowerCase().includes(q) ||
        meta.shortName.toLowerCase() === q ||
        meta.osis.toLowerCase() === q
      ) {
        pushBook(meta.name);
      }
    }

    // 3. Matching notes, series, preachers, tags, and indexed books
    for (const n of fullNotesIndex.nodes) {
      if (results.length >= 8) break;
      if (seenIds.has(n.id)) continue;
      if (
        n.name.toLowerCase().includes(q) ||
        (n.subtitle && n.subtitle.toLowerCase().includes(q))
      ) {
        seenIds.add(n.id);
        results.push({
          id: n.id,
          name: n.name,
          subtitle:
            n.group === 'verse'
              ? 'Bible Book'
              : n.group === 'series'
                ? 'Series'
                : n.group === 'preacher'
                  ? 'Preacher'
                  : n.group === 'tag'
                    ? 'Tag'
                    : n.subtitle,
          color: n.color,
          graphNode: n,
        });
      }
    }

    return results.slice(0, 8);
  }, [searchQuery, activeDataset, fullNotesIndex.nodes]);

  // Keyboard shortcuts: Esc clears selection/popovers, +/- zooms canvas
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        setSelectedPanelNode(null);
        setSelectedPanelNotes([]);
        setIsSearchOpen(false);
        setIsAboutOpen(false);
        return;
      }

      if (isInput || !usesCanvas) return;

      if (e.key === '+' || e.key === '=') {
        const cur = fgRef.current?.zoom?.();
        if (typeof cur === 'number') {
          userZoomedRef.current = true;
          markProgrammaticZoom(350);
          fgRef.current?.zoom?.(cur * 1.3, 250);
        }
      } else if (e.key === '-' || e.key === '_') {
        const cur = fgRef.current?.zoom?.();
        if (typeof cur === 'number') {
          userZoomedRef.current = true;
          markProgrammaticZoom(350);
          fgRef.current?.zoom?.(cur / 1.3, 250);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [usesCanvas, markProgrammaticZoom]);

  const handleEngineStop = useCallback(() => {
    if (usesCanvas && !userZoomedRef.current && !pendingFocusNodeId) {
      fitAllNodes(320);
    }
  }, [usesCanvas, pendingFocusNodeId, fitAllNodes]);

  const handleFitView = () => {
    userZoomedRef.current = false;
    fitAllNodes(320);
  };

  const handleZoomBy = (factor: number) => {
    const cur = fgRef.current?.zoom?.();
    if (typeof cur === 'number') {
      userZoomedRef.current = true;
      markProgrammaticZoom(350);
      fgRef.current?.zoom?.(cur * factor, 250);
    }
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && rootRef.current?.requestFullscreen) {
        await rootRef.current.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen unsupported or denied
    }
  };

  const handleSwitchDataset = (datasetId: string | null, nodeId?: string) => {
    userZoomedRef.current = false;
    setActiveDatasetId(datasetId);
    setSelectedPanelNode(null);
    setSelectedPanelNotes([]);
    setIsAboutOpen(false);
    setSearchQuery('');
    setPendingFocusNodeId(nodeId || null);
  };

  const handleSwitchMyNotesMode = (mode: MyNotesMode) => {
    userZoomedRef.current = false;
    setMyNotesMode(mode);
    setSelectedPanelNode(null);
    setSelectedPanelNotes([]);
  };

  const handleExploreConnections = (nodeId: string) => {
    userZoomedRef.current = false;
    setActiveDatasetId(null);
    setMyNotesMode('explore');
    setEgoRootId(nodeId);
    setEgoHopDepth(1);
    setSearchQuery('');
    setIsSearchOpen(false);
    setSelectedPanelNode(null);
    setSelectedPanelNotes([]);
  };

  const handleSelectSearchResult = (item: (typeof searchResults)[number]) => {
    setIsSearchOpen(false);
    setSearchQuery('');
    if ('curatedNode' in item && item.curatedNode) {
      const cn = item.curatedNode;
      if (activeDataset?.id === 'timeline-eras') {
        handleSelectTimelineEra(cn);
      } else if (activeDataset?.id === 'kings-israel-judah') {
        handleSelectKing(cn);
      } else if (usesGenealogyStory) {
        handleSelectGenealogyPerson(cn);
      } else {
        const node = canvasGraph.nodes.find((n) => n.id === cn.id);
        if (node) {
          setSelectedPanelNode(node);
          setSelectedPanelNotes([]);
          const nx = node.fx ?? node.x;
          const ny = node.fy ?? node.y;
          if (nx != null && ny != null && fgRef.current?.centerAt) {
            userZoomedRef.current = true;
            markProgrammaticZoom(650);
            fgRef.current.centerAt(nx, ny, 450);
            fgRef.current.zoom?.(1.8, 450);
          }
        }
      }
      return;
    }

    if ('graphNode' in item && item.graphNode) {
      const gn = item.graphNode;
      if (myNotesMode === 'explore') {
        handleExploreConnections(gn.id);
        return;
      }
      if (gn.group === 'note' || gn.group === 'plan-note') {
        setSelectedPanelNode(gn);
        setSelectedPanelNotes([]);
      } else if (gn.group === 'verse' && myNotesMode === 'canon') {
        setSelectedPanelNode(gn);
        setSelectedPanelNotes(getConnectedNotesForNodeId(gn.id));
      } else if (gn.group === 'series' && myNotesMode === 'series') {
        setSelectedPanelNode(gn);
        setSelectedPanelNotes(getConnectedNotesForNodeId(gn.id));
      } else {
        // Jump into Explore ego graph for tags/preachers or cross-mode entities
        handleExploreConnections(gn.id);
      }
    }
  };

  const handleSelectGenealogyPerson = (cn: CuratedNode) => {
    const color =
      cn.highlight === 'messiah'
        ? GRAPH_COLORS.messiah
        : cn.highlight === 'named-woman' || cn.id === 'mary'
          ? GRAPH_COLORS.namedWoman
          : cn.id === 'nathan'
            ? '#8b5cf6'
            : GRAPH_COLORS.note;
    setSelectedPanelNode({
      id: cn.id,
      name: cn.name,
      subtitle: cn.dates || cn.era,
      group: 'curated',
      color,
      curatedNode: cn,
      val: 6,
      degree: 0,
    });
    setSelectedPanelNotes([]);
  };

  const handleSelectKing = (cn: CuratedNode) => {
    setSelectedPanelNode({
      id: cn.id,
      name: cn.name,
      subtitle: cn.dates,
      group: 'curated',
      color:
        cn.verdict === 'good'
          ? GRAPH_COLORS.verdictGood
          : cn.verdict === 'mixed'
            ? GRAPH_COLORS.verdictMixed
            : GRAPH_COLORS.verdictEvil,
      curatedNode: cn,
      val: 6,
      degree: 0,
    });
    setSelectedPanelNotes([]);
  };

  const handleSelectTimelineEra = (cn: CuratedNode) => {
    setSelectedPanelNode({
      id: cn.id,
      name: cn.name,
      subtitle: cn.dates,
      group: 'curated',
      color: cn.id === currentPlanEra.eraId ? GRAPH_COLORS.planNote : GRAPH_COLORS.era,
      curatedNode: cn,
      val: 6,
      degree: 0,
    });
    setSelectedPanelNotes([]);
  };

  const handleSelectCanonBook = (sel: CanonBookSelection) => {
    setSelectedPanelNode({
      id: `verse_${sel.bookName}`,
      name: sel.bookName,
      subtitle: `${sel.coveredChapters}/${sel.totalChapters} chapters covered (${sel.percent}%)`,
      group: 'verse',
      color: canonBookColor(sel.percent),
      val: 6,
      degree: sel.notes.length,
    });
    setSelectedPanelNotes(sel.notes);
  };

  const handleSelectSeriesCluster = (sel: SeriesClusterSelection) => {
    setSelectedPanelNode({
      id: `series_${sel.seriesTitle}`,
      name: sel.seriesTitle,
      subtitle: `${sel.notes.length} ${sel.notes.length === 1 ? 'note' : 'notes'} · ${sel.dateRange}`,
      group: 'series',
      color: GRAPH_COLORS.series,
      val: 6,
      degree: sel.notes.length,
    });
    // Chronological date order per spec
    setSelectedPanelNotes(sel.notes);
  };

  const handleSelectTimelineNote = (note: Note) => {
    const isPlan = isPlanReflectionNote(note);
    setSelectedPanelNode({
      id: `note_${note.docId}`,
      name: note.title,
      subtitle: note.sermonDate.toLocaleDateString(),
      group: isPlan ? 'plan-note' : 'note',
      color: isPlan ? GRAPH_COLORS.planNote : GRAPH_COLORS.note,
      internalId: note.docId,
      note,
      val: 5,
      degree: 0,
    });
    setSelectedPanelNotes([]);
  };

  const handleCanvasNodeClick = (rawNode: unknown) => {
    const node = rawNode as GraphNode;
    setSelectedPanelNode(node);
    if (!node.curatedNode && !node.note) {
      setSelectedPanelNotes(getConnectedNotesForNodeId(node.id));
    } else {
      setSelectedPanelNotes([]);
    }
  };

  const selectedNodeId = selectedPanelNode?.id || null;
  const activeHighlightId = hoveredNode?.id || selectedNodeId;
  const activeNeighborSet = useMemo(
    () => (activeHighlightId ? canvasGraph.neighbors.get(activeHighlightId) || new Set<string>() : null),
    [activeHighlightId, canvasGraph.neighbors],
  );

  const isDark =
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  const drawNode = (rawNode: unknown, ctx: CanvasRenderingContext2D, globalScale: number) => {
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

    if (node.ringColor || isSelected || isHovered) {
      ctx.beginPath();
      ctx.arc(node.x, node.y, radius + 2.5 / Math.max(0.5, globalScale), 0, 2 * Math.PI, false);
      ctx.fillStyle = isSelected ? '#2563eb' : node.ringColor || '#94a3b8';
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(node.x, node.y, radius, 0, 2 * Math.PI, false);
    ctx.fillStyle = node.color;
    ctx.fill();

    // In Connections graph and Curated datasets, show labels clearly for root, hubs, hover, selected, and 1-hop neighbors
    const isNarrowConnections =
      !activeDataset && myNotesMode === 'explore' && dimensions.width < 480;
    const showLabel =
      isSelected ||
      isHovered ||
      node.isEgoRoot ||
      Boolean(activeDataset) ||
      (!activeDataset &&
        myNotesMode === 'explore' &&
        (egoHopDepth === 1 ||
          (canvasGraph.nodes.length <= 24 && globalScale > 0.65) ||
          globalScale > 0.85 ||
          node.degree >= 3));

    if (showLabel) {
      const fullLabel = node.name;
      const isWideGenealogy = activeDataset?.id === 'genealogy-jesus' && dimensions.width >= 900;
      const fontSize = isWideGenealogy
        ? Math.max(11.5, Math.min(15, 13 / Math.max(0.7, globalScale)))
        : isNarrowConnections
          ? Math.max(9, Math.min(11.5, 10.5 / Math.max(0.75, globalScale)))
          : Math.max(9.5, Math.min(13, 11.5 / Math.max(0.75, globalScale)));
      ctx.font = `${isSelected || isHovered || node.isEgoRoot ? '700' : '600'} ${fontSize}px Sans-Serif`;
      ctx.lineWidth = Math.max(2, 3 / Math.max(0.6, globalScale));
      ctx.strokeStyle = isDark ? 'rgba(15, 23, 42, 0.9)' : 'rgba(255, 255, 255, 0.94)';
      ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a';

      // Wrap long labels cleanly onto up to 2 lines (avoid truncating mid-title in Explore)
      const wrapTwoLines = (text: string, maxCharsPerLine: number): string[] => {
        if (text.length <= maxCharsPerLine) return [text];
        const words = text.split(/\s+/);
        const lines: string[] = [];
        let current = '';
        for (const word of words) {
          const next = current ? `${current} ${word}` : word;
          if (next.length <= maxCharsPerLine || !current) {
            current = next;
          } else {
            lines.push(current);
            current = word;
            if (lines.length === 1) break;
          }
        }
        const consumed = lines.join(' ');
        const rest = consumed ? text.slice(consumed.length).trim() : current;
        if (lines.length === 0) {
          return [text.slice(0, maxCharsPerLine - 1) + '…'];
        }
        if (rest) {
          lines.push(rest.length > maxCharsPerLine + 4 ? `${rest.slice(0, maxCharsPerLine + 2)}…` : rest);
        }
        return lines;
      };

      const labelLines =
        !activeDataset && myNotesMode === 'explore'
          ? wrapTwoLines(fullLabel, isNarrowConnections ? 18 : 24)
          : [fullLabel.length > 36 && !isSelected && !isHovered ? `${fullLabel.slice(0, 34)}…` : fullLabel];
      const lineHeight = fontSize * 1.18;

      const nx = node.x;
      const ny = node.y;
      const placement = node.labelPlacement || 'below';

      if (placement === 'right') {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const textX = nx + radius + 5;
        ctx.strokeText(labelLines[0], textX, ny);
        ctx.fillText(labelLines[0], textX, ny);
      } else if (placement === 'above-angled') {
        ctx.save();
        ctx.translate(nx, ny - radius - 5);
        ctx.rotate(-0.72);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.strokeText(labelLines[0], 0, 0);
        ctx.fillText(labelLines[0], 0, 0);
        ctx.restore();
      } else if (placement === 'below-angled') {
        ctx.save();
        ctx.translate(nx, ny + radius + 5);
        ctx.rotate(0.72);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.strokeText(labelLines[0], 0, 0);
        ctx.fillText(labelLines[0], 0, 0);
        ctx.restore();
      } else if (placement === 'above') {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        labelLines.forEach((ln, idx) => {
          const textY = ny - radius - 4 - (labelLines.length - 1 - idx) * lineHeight;
          ctx.strokeText(ln, nx, textY);
          ctx.fillText(ln, nx, textY);
        });
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        labelLines.forEach((ln, idx) => {
          const textY = ny + radius + 3.5 + idx * lineHeight;
          ctx.strokeText(ln, nx, textY);
          ctx.fillText(ln, nx, textY);
        });
      }
    }

    ctx.restore?.();
  };

  const drawCanvasBackground = (ctx: CanvasRenderingContext2D, globalScale: number) => {
    if (canvasGraph.guides.length === 0) return;

    ctx.save?.();
    const fontSize = Math.max(10, Math.min(13, 12 / Math.max(0.7, globalScale)));
    ctx.font = `700 ${fontSize}px Sans-Serif`;
    ctx.textBaseline = 'middle';

    for (const g of canvasGraph.guides) {
      if (g.kind === 'hline' && g.x2 != null && g.y2 != null) {
        ctx.beginPath();
        ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(100, 116, 139, 0.16)';
        ctx.lineWidth = 1.5;
        ctx.moveTo(g.x, g.y);
        ctx.lineTo(g.x2, g.y2);
        ctx.stroke();
      } else if (g.kind === 'vline' && g.x2 != null && g.y2 != null) {
        ctx.beginPath();
        ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(100, 116, 139, 0.12)';
        ctx.lineWidth = 1;
        ctx.setLineDash?.([4, 4]);
        ctx.moveTo(g.x, g.y);
        ctx.lineTo(g.x2, g.y2);
        ctx.stroke();
        ctx.setLineDash?.([]);
      } else if (g.kind === 'label' && g.text) {
        ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.72)' : 'rgba(71, 85, 105, 0.72)';
        ctx.textAlign = g.align || 'center';
        ctx.fillText(g.text, g.x, g.y);
      }
    }
    ctx.restore?.();
  };

  const getLinkColor = (rawLink: unknown) => {
    const link = rawLink as GraphLink;
    const s = typeof link.source === 'string' ? link.source : (link.source as unknown as GraphNode).id;
    const t = typeof link.target === 'string' ? link.target : (link.target as unknown as GraphNode).id;

    if (activeHighlightId) {
      const touches = s === activeHighlightId || t === activeHighlightId;
      if (!touches) return 'rgba(150, 150, 150, 0.06)';
      return link.isPlanPath ? GRAPH_COLORS.planNote : '#3b82f6';
    }
    if (link.isPlanPath) return 'rgba(13, 148, 136, 0.75)';
    return isDark ? 'rgba(148, 163, 184, 0.3)' : 'rgba(100, 116, 139, 0.28)';
  };

  if (loading && !activeDataset) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className="flex flex-col flex-1 min-h-0 w-full h-full bg-background overflow-hidden"
    >
      {/* Responsive Non-Overlapping Toolbar — all modes wrap cleanly so Kings is never hidden off-screen */}
      <div className="shrink-0 border-b border-border bg-background/95 dark:bg-card/95 backdrop-blur-sm px-3 py-2 z-20 flex flex-col md:flex-row md:flex-wrap md:items-center md:justify-between gap-2">
        {/* Row 1 (Mobile) / Left (Desktop): Dataset Switcher + Legend Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex flex-wrap items-center gap-1 bg-muted/60 border border-border rounded-xl p-1 min-w-0">
            {advancedViews && (
              <button
                type="button"
                onClick={() => handleSwitchDataset(null)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 shrink-0 ${
                  !effectiveDatasetId
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-foreground/75 hover:text-foreground hover:bg-background/60'
                }`}
              >
                <Network className="w-3.5 h-3.5" /> My Notes
              </button>
            )}
            {CURATED_DATASETS.map((ds) => (
              <button
                key={ds.id}
                type="button"
                onClick={() => handleSwitchDataset(ds.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1 shrink-0 ${
                  effectiveDatasetId === ds.id
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-foreground/75 hover:text-foreground hover:bg-background/60'
                }`}
              >
                <Sparkles className="w-3 h-3" />
                {SHORT_DATASET_LABELS[ds.id] || ds.title}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setIsLegendOpen((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1 shrink-0 transition-colors ${
              isLegendOpen
                ? 'bg-primary/15 text-primary border-primary/40'
                : 'bg-card text-foreground border-border hover:bg-muted'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            <span>Legend</span>
          </button>
        </div>

        {/* Row 2 (Mobile) / Right (Desktop): Mode Switcher + Search + Context Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* My Notes Segmented Modes: Canon | Series | Over time | Connections (advanced mode only) */}
          {advancedViews && !activeDataset && (
            <div
              role="tablist"
              aria-label="My Notes views"
              className="flex flex-wrap items-center bg-muted/60 border border-border rounded-xl p-0.5 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={myNotesMode === 'canon'}
                onClick={() => handleSwitchMyNotesMode('canon')}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1 shrink-0 ${
                  myNotesMode === 'canon'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-foreground/70 hover:text-foreground'
                }`}
              >
                <BookOpen className="w-3 h-3" /> Canon
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={myNotesMode === 'series'}
                onClick={() => handleSwitchMyNotesMode('series')}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1 shrink-0 ${
                  myNotesMode === 'series'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-foreground/70 hover:text-foreground'
                }`}
              >
                <Layers className="w-3 h-3" /> Series
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={myNotesMode === 'timeline'}
                onClick={() => handleSwitchMyNotesMode('timeline')}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1 shrink-0 ${
                  myNotesMode === 'timeline'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-foreground/70 hover:text-foreground'
                }`}
              >
                <Clock className="w-3 h-3" /> Over time
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={myNotesMode === 'explore'}
                onClick={() => handleSwitchMyNotesMode('explore')}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1 shrink-0 ${
                  myNotesMode === 'explore'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-foreground/70 hover:text-foreground'
                }`}
              >
                <Compass className="w-3 h-3" /> Connections
              </button>
            </div>
          )}

          {/* Plan Path Overlay toggle (advanced mode only) */}
          {advancedViews && !activeDataset && (myNotesMode === 'canon' || myNotesMode === 'timeline' || myNotesMode === 'explore') && (
            <button
              type="button"
              onClick={() => setPlanOverlay((v) => !v)}
              className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition-colors inline-flex items-center gap-1 shrink-0 ${
                planOverlay
                  ? 'bg-teal-600 text-white border-teal-600'
                  : 'bg-card text-foreground border-border hover:bg-muted'
              }`}
            >
              <CalendarCheck className="w-3.5 h-3.5" /> Plan Path
            </button>
          )}

          {/* Search Box */}
          <div className="relative flex-1 min-w-[130px] md:flex-none">
            <div className="flex items-center bg-card border border-border rounded-xl px-2.5 py-1.5">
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
                    handleSelectSearchResult(searchResults[searchIndex]);
                  }
                }}
                placeholder={activeDataset ? 'Find in graph...' : 'Find note, book, series...'}
                aria-label="Search graph nodes"
                className="bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none w-full md:w-44"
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
              <div className="absolute left-0 md:left-auto md:right-0 mt-1 w-64 bg-card border border-border rounded-xl shadow-xl overflow-hidden z-40">
                {searchResults.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectSearchResult(item)}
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

          {/* Curated Dataset Controls */}
          {activeDataset && (
            <>
              {activeDataset.id === 'genealogy-jesus' && isMobileViewport && advancedViews && (
                <button
                  type="button"
                  onClick={() => setMobileGenealogyCanvas((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition-colors shrink-0 ${
                    mobileGenealogyCanvas
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card text-foreground border-border hover:bg-muted'
                  }`}
                >
                  {mobileGenealogyCanvas ? 'Story List' : 'Canvas Tree'}
                </button>
              )}
              {activeDataset.id === 'genealogy-jesus' && !usesGenealogyStory && (
                <button
                  type="button"
                  onClick={() => setCuratedFreeForce((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition-colors shrink-0 ${
                    curatedFreeForce
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card text-foreground border-border hover:bg-muted'
                  }`}
                >
                  {curatedFreeForce ? 'Pinned' : 'Free Force'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsAboutOpen((v) => !v)}
                className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1 shrink-0 transition-colors ${
                  isAboutOpen
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-card text-foreground border-border hover:bg-muted'
                }`}
              >
                <Info className="w-3.5 h-3.5" /> About
              </button>
            </>
          )}

          {/* Camera Controls (shown on canvas views + Fullscreen always on desktop) */}
          <div className="flex items-center bg-card border border-border rounded-xl p-0.5 shrink-0">
            {usesCanvas && (
              <>
                <button
                  type="button"
                  onClick={() => handleZoomBy(1.3)}
                  title="Zoom in (+)"
                  aria-label="Zoom in"
                  className="p-1.5 rounded-lg text-foreground/80 hover:text-foreground hover:bg-muted"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleZoomBy(1 / 1.3)}
                  title="Zoom out (-)"
                  aria-label="Zoom out"
                  className="p-1.5 rounded-lg text-foreground/80 hover:text-foreground hover:bg-muted"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleFitView}
                  title="Fit to screen"
                  aria-label="Fit to screen"
                  className="p-1.5 rounded-lg text-foreground/80 hover:text-foreground hover:bg-muted"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleToggleFullscreen}
              title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              className="hidden sm:inline-flex p-1.5 rounded-lg text-foreground/80 hover:text-foreground hover:bg-muted"
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Inline Per-View Legend Strip (always visible, never only in popup) */}
      <div
        data-testid="inline-legend"
        aria-label="View legend"
        className="shrink-0 border-b border-border/70 bg-muted/30 px-3 py-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] font-medium text-muted-foreground"
      >
        {activeDataset?.id === 'kings-israel-judah' ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.verdictGood }} /> Good reign
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.verdictMixed }} /> Mixed reign
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.verdictEvil }} /> Evil reign
            </span>
          </>
        ) : activeDataset?.id === 'genealogy-jesus' ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.note }} /> Lineage
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.namedWoman }} /> Four Named Women
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.messiah }} /> Jesus (Messiah)
            </span>
          </>
        ) : activeDataset?.id === 'timeline-eras' ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.era }} /> Era Span
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.planNote }} /> You Are Here (Day {currentPlanEra.day})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rotate-45 bg-foreground inline-block" /> Key Event
            </span>
          </>
        ) : myNotesMode === 'canon' ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.bookFull }} /> 100% covered
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.bookMid }} /> 50–99%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.bookLow }} /> 1–49%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.bookUnread }} /> Unread
            </span>
          </>
        ) : myNotesMode === 'series' ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.series }} /> Sermon Series
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.planNote }} /> Reading Plan
            </span>
          </>
        ) : myNotesMode === 'timeline' ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.note }} /> Sermon Note
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.planNote }} /> Reading Plan
            </span>
          </>
        ) : (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.note }} /> Note
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.bookMid }} /> Book
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.series }} /> Series
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.preacher }} /> Preacher
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.tag }} /> Tag
            </span>
          </>
        )}
      </div>

      {/* Non-Overlapping Connections Bar (placed outside canvas so nodes are never hidden under bottom bars) */}
      {!activeDataset && myNotesMode === 'explore' && (
        <div
          data-testid="connections-bar"
          className="shrink-0 border-b border-border/70 bg-card/90 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="min-w-0">
            <span className="text-muted-foreground">Connections: </span>
            <strong className="text-foreground">{egoRootNode?.name || 'None'}</strong>
            <span className="text-muted-foreground">
              {' '}· {egoHopDepth === 1 ? 'Direct links' : `${egoHopDepth} steps out`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {egoResult && egoResult.totalAvailableNeighbors > 0 && (
              <button
                type="button"
                onClick={() => setEgoHopDepth((h) => Math.min(3, h + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 transition-colors"
              >
                <PlusCircle className="w-3.5 h-3.5" /> Show more links
              </button>
            )}
            {egoHopDepth > 1 && (
              <button
                type="button"
                onClick={() => setEgoHopDepth(1)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border text-xs font-semibold text-foreground hover:bg-muted transition-colors"
              >
                <RotateCcw className="w-3 h-3" /> Reset
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Content Container below toolbar */}
      <div
        ref={canvasWrapRef}
        onWheel={() => {
          if (usesCanvas) userZoomedRef.current = true;
        }}
        onPointerDown={(e) => {
          if (usesCanvas && (e.target as HTMLElement).tagName === 'CANVAS') {
            userZoomedRef.current = true;
          }
        }}
        className="relative flex-1 min-h-0 w-full overflow-hidden flex flex-col"
      >
        {/* Unified Consistent Color Legend Overlay */}
        {isLegendOpen && (
          <div className="absolute top-3 left-3 z-20 bg-card/95 backdrop-blur-sm p-3.5 rounded-xl border border-border shadow-md w-56 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-foreground leading-tight">
                {activeDataset ? activeDataset.title : 'Graph Explorer'}
              </h2>
              <button
                type="button"
                onClick={() => setIsLegendOpen(false)}
                aria-label="Close legend"
                className="p-0.5 rounded hover:bg-muted text-muted-foreground"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {activeDataset?.id === 'kings-israel-judah' ? (
              <div className="flex flex-col gap-1 text-xs font-medium">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.verdictGood }} /> Good reign
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.verdictMixed }} /> Mixed reign
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.verdictEvil }} /> Evil reign
                </div>
              </div>
            ) : activeDataset?.id === 'genealogy-jesus' ? (
              <div className="flex flex-col gap-1 text-xs font-medium">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.note }} /> Lineage
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.namedWoman }} /> Four Named Women
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.messiah }} /> Jesus (Messiah)
                </div>
              </div>
            ) : activeDataset?.id === 'timeline-eras' ? (
              <div className="flex flex-col gap-1 text-xs font-medium">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.era }} /> Historical Era Span
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.planNote }} /> You Are Here (Plan Day {currentPlanEra.day})
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rotate-45 bg-foreground inline-block" /> Key Event Marker
                </div>
              </div>
            ) : (
              /* Consistent My Notes Legend — same colors across Canon, Series, Timeline, and Explore */
              <div className="flex flex-col gap-1 text-xs font-medium">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.note }} /> Sermon Note / Count
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.planNote }} /> Plan Reflection / Path
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.series }} /> Series
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.preacher }} /> Preacher
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: GRAPH_COLORS.tag }} /> Tag
                </div>
                <div className="pt-1.5 mt-1 border-t border-border/70 space-y-1">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Canon Coverage
                  </p>
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GRAPH_COLORS.bookFull }} /> 100%
                    <span className="w-2.5 h-2.5 rounded-full ml-1" style={{ backgroundColor: GRAPH_COLORS.bookMid }} /> 50–99%
                    <span className="w-2.5 h-2.5 rounded-full ml-1" style={{ backgroundColor: GRAPH_COLORS.bookLow }} /> 1–49%
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Curated Dataset About / Provenance Popover */}
        {activeDataset && isAboutOpen && (
          <div className="absolute top-3 right-3 z-30 w-80 max-w-[calc(100%-1.5rem)] max-h-[75%] overflow-y-auto bg-card/95 backdrop-blur-sm border border-border rounded-2xl shadow-xl p-4 space-y-3">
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

        {/* PART A: Curated Timeline of Redemptive History Spine */}
        {activeDataset?.id === 'timeline-eras' && (
          <TimelineSpineView
            dataset={activeDataset}
            selectedNodeId={selectedNodeId}
            currentPlanEraId={currentPlanEra.eraId}
            currentPlanDay={currentPlanEra.day}
            searchQuery={searchQuery}
            onSelectEra={handleSelectTimelineEra}
          />
        )}

        {/* Mobile (<640px) Genealogy Story List — readable cards, zero pinch-zoom */}
        {usesGenealogyStory && activeDataset && (
          <GenealogyStoryView
            dataset={activeDataset}
            selectedNodeId={selectedNodeId}
            searchQuery={searchQuery}
            onSelectPerson={handleSelectGenealogyPerson}
          />
        )}

        {/* Deterministic Reign Span-Bar (Gantt) Layout for Kings of Israel & Judah */}
        {activeDataset?.id === 'kings-israel-judah' && (
          <KingsGanttView
            dataset={activeDataset}
            selectedNodeId={selectedNodeId}
            searchQuery={searchQuery}
            onSelectKing={handleSelectKing}
          />
        )}

        {/* PART B Mode 1: My Notes -> Canon (Default) */}
        {!activeDataset && myNotesMode === 'canon' && (
          <NotesCanonView
            notes={notes}
            plan={plan}
            completedDays={completedDays}
            planOverlay={planOverlay}
            selectedBookId={selectedNodeId}
            searchQuery={searchQuery}
            onSelectBook={handleSelectCanonBook}
          />
        )}

        {/* PART B Mode 2: My Notes -> Series */}
        {!activeDataset && myNotesMode === 'series' && (
          <NotesSeriesView
            notes={notes}
            selectedSeriesId={selectedNodeId}
            selectedPreacher={selectedPreacher}
            onSelectPreacher={setSelectedPreacher}
            searchQuery={searchQuery}
            onSelectSeries={handleSelectSeriesCluster}
          />
        )}

        {/* PART B Mode 3: My Notes -> Timeline */}
        {!activeDataset && myNotesMode === 'timeline' && (
          <NotesTimelineView
            notes={notes}
            planOverlay={planOverlay}
            selectedNoteId={selectedNodeId}
            selectedPreacher={selectedPreacher}
            onSelectPreacher={setSelectedPreacher}
            searchQuery={searchQuery}
            onSelectNote={handleSelectTimelineNote}
          />
        )}

        {/* PART B Mode 4 (Connections Graph) & Curated Canvas Datasets (Genealogy) */}
        {usesCanvas && (
          <>
            {/* Hover Tooltip Banner */}
            {hoveredNode && !selectedPanelNode && (
              <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 z-20 bg-card/95 backdrop-blur-sm border border-border px-4 py-2 rounded-xl shadow-lg max-w-sm text-center">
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

            {isClient && dimensions.width > 0 && dimensions.height > 0 && (
              <ForceGraph2D
                ref={fgRef}
                width={dimensions.width}
                height={dimensions.height}
                graphData={canvasGraphData}
                nodeLabel={() => ''}
                nodeCanvasObject={drawNode}
                onRenderFramePre={drawCanvasBackground}
                nodeColor="color"
                linkColor={getLinkColor}
                linkWidth={(rawLink: unknown) => {
                  const link = rawLink as GraphLink;
                  if (link.isPlanPath) return 2.2;
                  const s = typeof link.source === 'string' ? link.source : (link.source as unknown as GraphNode)?.id;
                  const t = typeof link.target === 'string' ? link.target : (link.target as unknown as GraphNode)?.id;
                  if (activeHighlightId && (s === activeHighlightId || t === activeHighlightId)) return 2;
                  return 1;
                }}
                linkDirectionalArrowLength={activeDataset ? 4 : 0}
                linkDirectionalArrowRelPos={0.9}
                onNodeClick={handleCanvasNodeClick}
                onNodeHover={(node: unknown) => setHoveredNode((node as GraphNode) || null)}
                onBackgroundClick={() => {
                  setSelectedPanelNode(null);
                  setSelectedPanelNotes([]);
                  setIsSearchOpen(false);
                }}
                onZoom={() => {
                  if (Date.now() > programmaticUntilRef.current) {
                    userZoomedRef.current = true;
                  }
                }}
                onEngineStop={handleEngineStop}
                nodeRelSize={4}
                d3VelocityDecay={0.22}
                d3AlphaDecay={0.04}
                cooldownTicks={canvasGraph.isDeterministic ? 1 : 90}
              />
            )}
          </>
        )}

        {/* Side Detail Panel (shared across ALL views and datasets) */}
        {selectedPanelNode && (
          <GraphDetailPanel
            key={selectedPanelNode.id}
            node={selectedPanelNode}
            activeDataset={activeDataset}
            userNotes={privateNotes}
            publicNotes={publicNotes}
            connectedNotes={selectedPanelNotes}
            onClose={() => {
              setSelectedPanelNode(null);
              setSelectedPanelNotes([]);
            }}
            onOpenNote={onNodeClick}
            onExploreConnections={!activeDataset ? handleExploreConnections : undefined}
            onNavigateDataset={(dsId, nodeId) => handleSwitchDataset(dsId, nodeId)}
          />
        )}
      </div>
    </div>
  );
}

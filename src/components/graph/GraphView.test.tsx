import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import type { Note } from '../../lib/types';
import { ThemeProvider } from '../theme-provider';

const useNotesMock = vi.hoisted(() => vi.fn());
const usePublicNotesMock = vi.hoisted(() => vi.fn());
const usePlanProgressMock = vi.hoisted(() => vi.fn());
const fetchBibleTextMock = vi.hoisted(() => vi.fn());

const fgCapture = vi.hoisted(() => ({
  props: null as Record<string, unknown> | null,
  zoomToFit: vi.fn(),
  centerAt: vi.fn(),
  zoom: vi.fn(() => 1),
  d3Force: vi.fn(() => ({ strength: vi.fn(), distance: vi.fn() })),
  d3ReheatSimulation: vi.fn(),
}));

vi.mock('../../lib/hooks', () => ({
  useNotes: useNotesMock,
  usePublicNotes: usePublicNotesMock,
  usePlanProgress: usePlanProgressMock,
}));
vi.mock('../../lib/bibleApi', () => ({
  fetchBibleText: fetchBibleTextMock,
}));

vi.mock('react-force-graph-2d', () => ({
  default: React.forwardRef(function ForceGraphMock(
    props: Record<string, unknown>,
    ref: React.ForwardedRef<typeof fgCapture>,
  ) {
    React.useLayoutEffect(() => {
      fgCapture.props = props;
    });
    React.useImperativeHandle(ref, () => fgCapture);
    return <div data-testid="force-graph-mock" />;
  }),
}));

import { GraphView } from './GraphView';

const sampleNotes: Note[] = [
  {
    docId: 'n1',
    userId: 'u1',
    title: 'Faith & Works',
    preacher: 'Pastor Bob',
    sermonDate: new Date(2026, 2, 1),
    verses: ['1 John 1:9', 'James 2:17'],
    tags: ['Faith', 'Grace'],
    seriesTitle: 'Foundations',
    content: '<p>Faith without works is dead</p>',
    isPublic: true,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2026, 2, 1),
  },
  {
    docId: 'n2',
    userId: 'u1',
    title: 'Living Hope',
    preacher: 'Pastor Alice',
    sermonDate: new Date(2026, 2, 8),
    verses: ['1 Peter 1:3', 'Matthew 1:1'],
    tags: ['Hope'],
    seriesTitle: 'Foundations',
    content: '<p>Born again to a living hope</p>',
    isPublic: true,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2026, 2, 8),
  },
  {
    docId: 'n3',
    userId: 'u1',
    title: 'Day 1 — Genesis 1 · Matthew 1',
    preacher: '',
    sermonDate: new Date(2027, 0, 1),
    verses: ['Genesis 1', 'Matthew 1'],
    tags: ['reading-plan', 'day-001'],
    seriesTitle: 'Two-Year Reading Plan',
    content: '<p>In the beginning</p>',
    isPublic: false,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2027, 0, 1),
    planId: 'two-year-volume-1',
    planDay: 1,
  },
  {
    docId: 'n4',
    userId: 'u1',
    title: 'Day 2 — Genesis 2 · Matthew 2',
    preacher: '',
    sermonDate: new Date(2027, 0, 2),
    verses: ['Genesis 2', 'Matthew 2'],
    tags: ['reading-plan', 'day-002'],
    seriesTitle: 'Two-Year Reading Plan',
    content: '<p>Creation complete</p>',
    isPublic: false,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2027, 0, 2),
    planId: 'two-year-volume-1',
    planDay: 2,
  },
];

type GraphData = {
  nodes: Array<{ id: string; name: string; group: string; color: string; internalId?: string; val: number }>;
  links: Array<{ source: string; target: string; isPlanPath?: boolean }>;
};

const renderGraph = (props: React.ComponentProps<typeof GraphView> = {}) =>
  render(
    <ThemeProvider defaultTheme="light">
      <GraphView {...props} />
    </ThemeProvider>,
  );

describe('GraphView', () => {
  beforeEach(() => {
    fgCapture.props = null;
    fgCapture.zoomToFit.mockClear();
    fgCapture.centerAt.mockClear();
    fgCapture.zoom.mockClear();
    fetchBibleTextMock.mockResolvedValue('<p>In the beginning</p>');
    useNotesMock.mockReturnValue({ notes: sampleNotes, loading: false });
    usePublicNotesMock.mockReturnValue({ publicNotes: sampleNotes.slice(0, 2), loading: false });
    usePlanProgressMock.mockReturnValue({
      progress: null,
      startDate: '2027-01-01',
      completedDays: [1, 2],
      loading: false,
    });
  });

  it('renders spinner while loading', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: true });
    const { container } = renderGraph();
    expect(container.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('builds graph nodes for private notes, respects publicMode, and toggles Plan Path overlay', async () => {
    const user = userEvent.setup();
    const { rerender } = renderGraph();
    const data = fgCapture.props!.graphData as GraphData;

    expect(data.nodes.filter((n) => n.group === 'note')).toHaveLength(4);
    expect(data.nodes.filter((n) => n.group === 'preacher')).toHaveLength(2);

    // Enable Plan Path overlay -> plan notes become plan-note with sequential day link
    await user.click(screen.getByRole('button', { name: /Plan Path/i }));
    const overlayData = fgCapture.props!.graphData as GraphData;
    expect(overlayData.nodes.filter((n) => n.group === 'plan-note')).toHaveLength(2);
    expect(overlayData.links.some((l) => l.isPlanPath)).toBe(true);

    rerender(
      <ThemeProvider defaultTheme="light">
        <GraphView publicMode />
      </ThemeProvider>,
    );
    const pubData = fgCapture.props!.graphData as GraphData;
    expect(pubData.nodes.filter((n) => n.group === 'note')).toHaveLength(2);
  });

  it('switches to Canon layout with all 66 canonical books', async () => {
    const user = userEvent.setup();
    renderGraph();

    await user.click(screen.getByRole('button', { name: /Canon/i }));
    const canonData = fgCapture.props!.graphData as GraphData;
    expect(canonData.nodes.filter((n) => n.group === 'verse')).toHaveLength(66);
    expect(canonData.nodes.filter((n) => n.group === 'note').length).toBeGreaterThanOrEqual(4);
  });

  it('opens side Detail Panel on single click, opens Note, isolates via button, and clears on Esc', async () => {
    const user = userEvent.setup();
    const onNodeClick = vi.fn();
    renderGraph({ onNodeClick });

    const data = fgCapture.props!.graphData as GraphData;
    const noteNode = data.nodes.find((n) => n.internalId === 'n1')!;
    const handleClick = fgCapture.props!.onNodeClick as (node: unknown) => void;

    act(() => handleClick(noteNode));
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();
    expect(screen.getByText('Faith & Works')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open Note' }));
    expect(onNodeClick).toHaveBeenCalledWith('n1');

    // Isolate Connections filters graph to connected notes (n1 + n2 share Foundations series)
    await user.click(screen.getByRole('button', { name: 'Isolate Connections' }));
    const isolated = fgCapture.props!.graphData as GraphData;
    expect(isolated.nodes.filter((n) => n.group === 'note').map((n) => n.internalId)).toEqual(['n1', 'n2']);

    // Esc clears selection and isolation
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: /Node details/i })).not.toBeInTheDocument();
    const restored = fgCapture.props!.graphData as GraphData;
    expect(restored.nodes.filter((n) => n.group === 'note')).toHaveLength(4);
  });

  it('switches to Curated Datasets (Genealogy, Timeline, Kings), shows linked notes, provenance, and cross-links', async () => {
    const user = userEvent.setup();
    renderGraph();

    // Switch to Kings of Israel & Judah
    await user.click(screen.getByRole('button', { name: /Kings/i }));
    const kingsData = fgCapture.props!.graphData as GraphData;
    expect(kingsData.nodes).toHaveLength(43);

    // Open About / Sources provenance popover
    await user.click(screen.getByRole('button', { name: /About/i }));
    expect(screen.getByText(/Sources & Provenance/i)).toBeInTheDocument();

    // Click David in Kings -> Detail Panel shows cross-link to Genealogy of Jesus
    const davidNode = kingsData.nodes.find((n) => n.id === 'david-k')!;
    const handleClick = fgCapture.props!.onNodeClick as (node: unknown) => void;
    act(() => handleClick(davidNode));

    const jumpBtn = screen.getByRole('button', { name: /View David in Genealogy of Jesus/i });
    await user.click(jumpBtn);

    // Now on Genealogy of Jesus (47 nodes) with David selected!
    const genData = fgCapture.props!.graphData as GraphData;
    expect(genData.nodes).toHaveLength(47);
    expect(screen.getByRole('heading', { name: 'David' })).toBeInTheDocument();

    // Click Abraham -> shows matched notes overlapping Genesis 12 or Matthew 1
    const abrahamNode = genData.nodes.find((n) => n.id === 'abraham')!;
    const latestClick = fgCapture.props!.onNodeClick as (node: unknown) => void;
    act(() => latestClick(abrahamNode));
    expect(screen.getByText(/My Notes on These Verses/i)).toBeInTheDocument();
    expect(screen.getByText('Living Hope')).toBeInTheDocument();
  });

  it('searches nodes and fits camera on onEngineStop', async () => {
    const user = userEvent.setup();
    renderGraph();

    const searchInput = screen.getByLabelText('Search graph nodes');
    await user.type(searchInput, 'Faith');
    await user.click(screen.getByRole('button', { name: /Faith & Works/i }));
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();

    const onEngineStop = fgCapture.props!.onEngineStop as () => void;
    act(() => onEngineStop());
    expect(fgCapture.zoomToFit).toHaveBeenCalled();
  });

  it('defaults Legend closed on mobile width (390px) and toggles cleanly', async () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      const user = userEvent.setup();
      renderGraph();

      expect(screen.queryByText('Graph Explorer')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Legend/i }));
      expect(screen.getByText('Graph Explorer')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Close legend/i }));
      expect(screen.queryByText('Graph Explorer')).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
    }
  });
});

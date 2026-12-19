import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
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
    title: 'Suffering Servant',
    preacher: 'Pastor Bob',
    sermonDate: new Date(2025, 4, 10),
    verses: ['Isaiah 53:1-12'],
    tags: ['gospel', 'isaiah'],
    seriesTitle: 'Isaiah Study',
    content: '<p>Pierced for our transgressions</p>',
    isPublic: true,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2025, 4, 10),
  },
  {
    docId: 'n2',
    userId: 'u1',
    title: 'Holy Holy Holy',
    preacher: 'Pastor Bob',
    sermonDate: new Date(2025, 3, 20),
    verses: ['Isaiah 6:1-8'],
    tags: ['holiness', 'isaiah'],
    seriesTitle: 'Isaiah Study',
    content: '<p>I saw the Lord sitting upon a throne</p>',
    isPublic: true,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2025, 3, 20),
  },
  {
    docId: 'n3',
    userId: 'u1',
    title: 'Day 1 — Genesis 1 · Matthew 1',
    preacher: '',
    sermonDate: new Date(2027, 0, 1),
    verses: ['Genesis 1', 'Matthew 1'],
    tags: ['reading-plan', 'day-001', 'genesis', 'matthew'],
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
    title: 'Living Hope',
    preacher: 'Pastor Alice',
    sermonDate: new Date(2026, 2, 8),
    verses: ['1 Peter 1:3', 'Matthew 1:1', 'Psalm 23:1'],
    tags: ['hope'],
    seriesTitle: 'Foundations',
    content: '<p>Born again to a living hope</p>',
    isPublic: true,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2026, 2, 8),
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

describe('GraphView (Part A Timeline Spine + Part B My Notes Modes)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    fgCapture.props = null;
    fgCapture.zoomToFit.mockClear();
    fgCapture.centerAt.mockClear();
    fgCapture.zoom.mockClear();
    fetchBibleTextMock.mockResolvedValue('<p>In the beginning</p>');
    useNotesMock.mockReturnValue({ notes: sampleNotes, loading: false });
    usePublicNotesMock.mockReturnValue({ publicNotes: sampleNotes.filter((n) => n.isPublic), loading: false });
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

  it('opens My Notes to calm Canon grid by default (no force hairball), lists Isaiah notes in panel on click, and opens note', async () => {
    const user = userEvent.setup();
    const onNodeClick = vi.fn();
    renderGraph({ onNodeClick });

    expect(screen.getByTestId('notes-canon-view')).toBeInTheDocument();
    expect(screen.queryByTestId('force-graph-mock')).not.toBeInTheDocument();
    // Individual note titles are NOT piled on the Canon canvas
    expect(screen.queryByText('Suffering Servant')).not.toBeInTheDocument();

    // Tap Isaiah tile -> Detail Panel lists both Isaiah notes
    await user.click(screen.getByTitle(/^Isaiah: 2 notes/i));
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();
    expect(screen.getByText('Suffering Servant')).toBeInTheDocument();
    expect(screen.getByText('Holy Holy Holy')).toBeInTheDocument();

    // Clicking note in panel calls onNodeClick
    await user.click(screen.getByText('Suffering Servant'));
    expect(onNodeClick).toHaveBeenCalledWith('n1');
  });

  it('switches to Series cluster cards with preacher filter and opens chronological notes in panel', async () => {
    const user = userEvent.setup();
    renderGraph();

    await user.click(screen.getByRole('tab', { name: /Series/i }));
    expect(screen.getByTestId('notes-series-view')).toBeInTheDocument();
    expect(screen.getByText('Isaiah Study')).toBeInTheDocument();
    expect(screen.getByText('Foundations')).toBeInTheDocument();

    // Filter by Pastor Alice -> only Foundations remains
    await user.click(screen.getByRole('button', { name: 'Pastor Alice' }));
    expect(screen.queryByText('Isaiah Study')).not.toBeInTheDocument();
    expect(screen.getByText('Foundations')).toBeInTheDocument();

    // Click Foundations -> panel lists Living Hope
    await user.click(screen.getByText('Foundations'));
    const panel = screen.getByRole('complementary', { name: /Node details/i });
    expect(within(panel).getByText('Living Hope')).toBeInTheDocument();
  });

  it('switches to My Notes Timeline with year gridlines, series lanes, Plan Path overlay, and detail panel', async () => {
    const user = userEvent.setup();
    renderGraph();

    await user.click(screen.getByRole('tab', { name: /Timeline/i }));
    expect(screen.getByTestId('notes-timeline-view')).toBeInTheDocument();
    expect(screen.getByTestId('notes-timeline-mobile')).toBeInTheDocument();
    expect(screen.getAllByText('Isaiah Study').length).toBeGreaterThan(0);
    // Earliest year region (2025) is explicitly labeled on the axis
    expect(screen.getByText('2025')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Plan Path/i }));
    // Click a crowded note dot -> opens overlapping-dot disambiguation picker, then selecting opens detail panel
    await user.click(screen.getByRole('button', { name: /^Suffering Servant \(/i }));
    expect(screen.getByText(/2 overlapping notes in Isaiah Study/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Suffering Servant ·/i }));
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();

    // Clicking "Series: Isaiah Study" in note detail panel re-centers Explore on that series
    await user.click(screen.getByRole('button', { name: /Series: Isaiah Study/i }));
    expect(screen.getByTestId('force-graph-mock')).toBeInTheDocument();
    expect(screen.getByText(/Ego graph:/i).parentElement?.textContent).toContain('Isaiah Study');
  });

  it('persists Explore ego center + hop depth across Canon round trip and supports Psalms search alias + clearing stale search', async () => {
    const user = userEvent.setup();
    renderGraph();

    // Search "Psalms" (even though sample note cites singular "Psalm 23:1") -> finds canonical Psalms book
    const searchInput = screen.getByLabelText(/Search graph nodes/i);
    await user.type(searchInput, 'Psalms');
    const psalmsOption = screen.getByRole('button', { name: /Psalms/i });
    await user.click(psalmsOption);

    // Search box clears cleanly on selection & opens Psalms detail panel
    expect((searchInput as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();
    expect(screen.getByText('Living Hope')).toBeInTheDocument();

    // Enter Explore for Psalms via "Explore Connections" and expand to 2 hops
    await user.type(searchInput, 'stale term');
    await user.click(screen.getByRole('button', { name: /Explore Connections/i }));
    expect((searchInput as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/Ego graph:/i).parentElement?.textContent).toContain('Psalms');

    await user.click(screen.getByRole('button', { name: /Expand \(\+1 hop\)/i }));
    expect(screen.getByText(/2 hops/i)).toBeInTheDocument();

    // Round trip: Explore -> Canon -> Explore preserves Psalms + 2 hops!
    await user.click(screen.getByRole('tab', { name: /Canon/i }));
    expect(screen.getByTestId('notes-canon-view')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Explore/i }));
    expect(screen.getByText(/Ego graph:/i).parentElement?.textContent).toContain('Psalms');
    expect(screen.getByText(/2 hops/i)).toBeInTheDocument();
  });

  it('opens Explore ego graph from Detail Panel ("Explore Connections") and expands hops deliberately', async () => {
    const user = userEvent.setup();
    renderGraph();

    // Select Isaiah in Canon -> click Explore Connections
    await user.click(screen.getByTitle(/^Isaiah: 2 notes/i));
    await user.click(screen.getByRole('button', { name: /Explore Connections/i }));

    expect(screen.getByTestId('force-graph-mock')).toBeInTheDocument();
    const hop1 = fgCapture.props!.graphData as GraphData;
    // Ego root (Isaiah) + its 2 direct Isaiah notes (1 hop = 3 nodes total, not the whole library!)
    expect(hop1.nodes).toHaveLength(3);

    // Click Expand (+1 hop) -> reveals Isaiah Study series, Pastor Bob, tags
    await user.click(screen.getByRole('button', { name: /Expand \(\+1 hop\)/i }));
    const hop2 = fgCapture.props!.graphData as GraphData;
    expect(hop2.nodes.length).toBeGreaterThan(3);

    // Esc clears any open panel cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: /Node details/i })).not.toBeInTheDocument();
  });

  it('renders Part A Timeline of Redemptive History spine with date ticks, key events, You Are Here marker, and opens era panel', async () => {
    const user = userEvent.setup();
    renderGraph();

    // Switch dataset pill to Timeline (curated dataset)
    await user.click(screen.getByRole('button', { name: 'Timeline' }));
    expect(screen.getByTestId('timeline-spine-view')).toBeInTheDocument();

    // Date grid ticks and key events rendered
    expect(screen.getAllByText('1000 BC').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Division/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/AD 70/i).length).toBeGreaterThan(0);

    // Click Patriarchs era card -> Detail Panel opens with cross-link to Genealogy
    await user.click(screen.getAllByRole('button', { name: /Patriarchs/i })[0]);
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Explore Genealogy of Jesus/i })).toBeInTheDocument();
  });

  it('renders Kings deterministic Gantt span-bar view (43 kings) and Genealogy cross-links with matched notes', async () => {
    const user = userEvent.setup();
    renderGraph();

    await user.click(screen.getByRole('button', { name: 'Kings' }));
    expect(screen.getByTestId('kings-gantt-view')).toBeInTheDocument();
    expect(screen.queryByTestId('force-graph-mock')).not.toBeInTheDocument();
    expect(screen.getByText('Israel (North)')).toBeInTheDocument();
    expect(screen.getByText('Judah (South)')).toBeInTheDocument();
    expect(screen.getByText('600 BC')).toBeInTheDocument();
    // Ish-bosheth callout pill renders cleanly above its bar (never clipped behind David)
    const ishLabel = screen.getByRole('button', { name: 'Ish-bosheth' });
    expect(ishLabel).toBeInTheDocument();
    expect(ishLabel.style.bottom).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /About/i }));
    expect(screen.getByText(/Sources & Provenance/i)).toBeInTheDocument();

    // Click David reign bar -> Detail Panel -> cross-link to Genealogy of Jesus
    await user.click(screen.getByRole('button', { name: /^David \(/i }));
    await user.click(screen.getByRole('button', { name: /View David in Genealogy of Jesus/i }));
    const genData = fgCapture.props!.graphData as GraphData;
    expect(genData.nodes).toHaveLength(47);

    const abrahamNode = genData.nodes.find((n) => n.id === 'abraham')!;
    const latestClick = fgCapture.props!.onNodeClick as (node: unknown) => void;
    act(() => latestClick(abrahamNode));
    expect(screen.getByText(/My Notes on These Verses/i)).toBeInTheDocument();
    expect(screen.getByText('Living Hope')).toBeInTheDocument();
  });

  it('defaults Legend closed on both desktop (1680px) and mobile (390px) and toggles cleanly', async () => {
    const origWidth = window.innerWidth;
    for (const width of [1680, 390]) {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      try {
        const user = userEvent.setup();
        const { unmount } = renderGraph();

        expect(screen.queryByText('Graph Explorer')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: /Legend/i }));
        expect(screen.getByText('Graph Explorer')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: /Close legend/i }));
        expect(screen.queryByText('Graph Explorer')).not.toBeInTheDocument();
        unmount();
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      }
    }
  });
});

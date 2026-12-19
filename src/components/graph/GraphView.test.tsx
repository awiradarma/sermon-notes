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

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ user: { uid: 'u1', email: 'andre@church.org' }, loading: false }),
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

describe('GraphView (Explore)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    fgCapture.props = null;
    fgCapture.zoomToFit.mockClear();
    fgCapture.centerAt.mockClear();
    fgCapture.zoom.mockClear();
    fetchBibleTextMock.mockResolvedValue({
      ref: 'Genesis 1:1',
      version: 'ESV',
      html: '<p>In the beginning</p>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });
    useNotesMock.mockReturnValue({ notes: sampleNotes, loading: false });
    usePublicNotesMock.mockReturnValue({ publicNotes: sampleNotes.filter((n) => n.isPublic), loading: false });
    usePlanProgressMock.mockReturnValue({
      progress: null,
      startDate: '2027-01-01',
      completedDays: [1, 2],
      loading: false,
    });
  });

  it('renders spinner while loading in advanced mode', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: true });
    const { container } = renderGraph({ advancedViews: true });
    expect(container.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('shows datasets only (Genealogy, Timeline, Kings) with inline legend in simple mode (advancedViews=false)', async () => {
    const user = userEvent.setup();
    renderGraph({ advancedViews: false });

    // My Notes and Plan Path are hidden in simple mode
    expect(screen.queryByRole('button', { name: /My Notes/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Plan Path/i })).not.toBeInTheDocument();

    // Defaults to Timeline dataset with inline legend visible
    expect(screen.getByTestId('timeline-spine-view')).toBeInTheDocument();
    expect(screen.getByTestId('inline-legend')).toHaveTextContent(/Era Span/i);

    // Genealogy and Kings are all accessible
    expect(screen.getByRole('button', { name: 'Genealogy' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Kings' }));
    expect(screen.getByTestId('kings-gantt-view')).toBeInTheDocument();
    expect(screen.getByTestId('inline-legend')).toHaveTextContent(/Good reign/i);
  });

  it('opens My Notes to calm Canon grid with plain-language explanation and inline legend in advanced mode', async () => {
    const user = userEvent.setup();
    const onNodeClick = vi.fn();
    renderGraph({ onNodeClick, advancedViews: true });

    expect(screen.getByTestId('notes-canon-view')).toBeInTheDocument();
    expect(screen.getByTestId('inline-legend')).toHaveTextContent(/100% covered/i);
    expect(screen.queryByTestId('force-graph-mock')).not.toBeInTheDocument();
    expect(screen.queryByText('Suffering Servant')).not.toBeInTheDocument();

    await user.click(screen.getByTitle(/^Isaiah: 2 notes/i));
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();
    expect(screen.getByText('Suffering Servant')).toBeInTheDocument();
    expect(screen.getByText('Holy Holy Holy')).toBeInTheDocument();

    await user.click(screen.getByText('Suffering Servant'));
    expect(onNodeClick).toHaveBeenCalledWith('n1');
  });

  it('switches to Series cluster cards with preacher filter and opens chronological notes in panel', async () => {
    const user = userEvent.setup();
    renderGraph({ advancedViews: true });

    await user.click(screen.getByRole('tab', { name: /Series/i }));
    expect(screen.getByTestId('notes-series-view')).toBeInTheDocument();
    expect(screen.getByText('Isaiah Study')).toBeInTheDocument();
    expect(screen.getByText('Foundations')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Pastor Alice' }));
    expect(screen.queryByText('Isaiah Study')).not.toBeInTheDocument();
    expect(screen.getByText('Foundations')).toBeInTheDocument();

    await user.click(screen.getByText('Foundations'));
    const panel = screen.getByRole('complementary', { name: /Node details/i });
    expect(within(panel).getByText('Living Hope')).toBeInTheDocument();
  });

  it('switches to Over time with monthly density bars, series lanes, Plan Path overlay, and detail panel', async () => {
    const user = userEvent.setup();
    renderGraph({ advancedViews: true });

    await user.click(screen.getByRole('tab', { name: /Over time/i }));
    expect(screen.getByTestId('notes-timeline-view')).toBeInTheDocument();
    expect(screen.getByTestId('over-time-density')).toBeInTheDocument();
    // Duplicate mobile By-Month list is removed
    expect(screen.queryByTestId('notes-timeline-mobile')).not.toBeInTheDocument();
    expect(screen.getAllByText('Isaiah Study').length).toBeGreaterThan(0);
    expect(screen.getByText('2025')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Plan Path/i }));
    await user.click(screen.getByRole('button', { name: /^Suffering Servant \(/i }));
    expect(screen.getByText(/2 overlapping notes in Isaiah Study/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Suffering Servant ·/i }));
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Series: Isaiah Study/i }));
    expect(screen.getByTestId('force-graph-mock')).toBeInTheDocument();
    expect(screen.getByTestId('connections-bar')).toHaveTextContent('Isaiah Study');
  });

  it('persists Connections center + step depth across Canon round trip and supports Psalms search alias', async () => {
    const user = userEvent.setup();
    renderGraph({ advancedViews: true });

    const searchInput = screen.getByLabelText(/Search graph nodes/i);
    await user.type(searchInput, 'Psalms');
    const psalmsOption = screen.getByRole('button', { name: /Psalms\s+Bible Book/i });
    await user.click(psalmsOption);

    expect((searchInput as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();
    expect(screen.getByText('Living Hope')).toBeInTheDocument();

    await user.type(searchInput, 'stale term');
    await user.click(screen.getByRole('button', { name: /Explore Connections/i }));
    expect((searchInput as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('connections-bar')).toHaveTextContent('Psalms');
    expect(screen.getByTestId('connections-bar')).toHaveTextContent('Direct links');

    await user.click(screen.getByRole('button', { name: /Show more links/i }));
    expect(screen.getByTestId('connections-bar')).toHaveTextContent('2 steps out');

    // Round trip: Connections -> Canon -> Connections preserves Psalms + 2 steps out
    await user.click(screen.getByRole('tab', { name: /Canon/i }));
    expect(screen.getByTestId('notes-canon-view')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Connections/i }));
    expect(screen.getByTestId('connections-bar')).toHaveTextContent('Psalms');
    expect(screen.getByTestId('connections-bar')).toHaveTextContent('2 steps out');
  });

  it('opens Connections graph from Detail Panel and expands steps deliberately without overlapping bottom bar', async () => {
    const user = userEvent.setup();
    renderGraph({ advancedViews: true });

    await user.click(screen.getByTitle(/^Isaiah: 2 notes/i));
    await user.click(screen.getByRole('button', { name: /Explore Connections/i }));

    expect(screen.getByTestId('force-graph-mock')).toBeInTheDocument();
    const hop1 = fgCapture.props!.graphData as GraphData;
    expect(hop1.nodes).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: /Show more links/i }));
    const hop2 = fgCapture.props!.graphData as GraphData;
    expect(hop2.nodes.length).toBeGreaterThan(3);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: /Node details/i })).not.toBeInTheDocument();
  });

  it('renders Timeline of Redemptive History spine with date ticks, key events, You Are Here marker, and era panel', async () => {
    const user = userEvent.setup();
    renderGraph({ advancedViews: true });

    await user.click(screen.getByRole('button', { name: 'Timeline' }));
    expect(screen.getByTestId('timeline-spine-view')).toBeInTheDocument();
    expect(screen.getAllByText('1000 BC').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Division/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/AD 70/i).length).toBeGreaterThan(0);

    await user.click(screen.getAllByRole('button', { name: /Patriarchs/i })[0]);
    expect(screen.getByRole('complementary', { name: /Node details/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Explore Genealogy of Jesus/i })).toBeInTheDocument();
  });

  it('renders Kings deterministic Gantt span-bar view (43 kings) and Genealogy cross-links with matched notes', async () => {
    const user = userEvent.setup();
    renderGraph({ advancedViews: true });

    await user.click(screen.getByRole('button', { name: 'Kings' }));
    expect(screen.getByTestId('kings-gantt-view')).toBeInTheDocument();
    expect(screen.getByText('Israel (North)')).toBeInTheDocument();
    expect(screen.getByText('Judah (South)')).toBeInTheDocument();
    expect(screen.getByText('600 BC')).toBeInTheDocument();

    const ishLabel = screen.getByRole('button', { name: 'Ish-bosheth' });
    expect(ishLabel).toBeInTheDocument();
    expect(ishLabel.style.bottom).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /About/i }));
    expect(screen.getByText(/Sources & Provenance/i)).toBeInTheDocument();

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

  it('defaults Legend popup closed while showing inline legend strip, and toggles Legend popup cleanly', async () => {
    const origWidth = window.innerWidth;
    for (const width of [1680, 390]) {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      try {
        const user = userEvent.setup();
        const { unmount } = renderGraph({ advancedViews: true });

        expect(screen.getByTestId('inline-legend')).toBeInTheDocument();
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

  it('replaces Genealogy canvas with readable 3-section Story List on mobile SE width (375px), badges 4 women + Mary, highlights Jesus in gold, and opens detail sheet on tap', async () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    try {
      const user = userEvent.setup();
      renderGraph({ advancedViews: false, initialDatasetId: 'genealogy-jesus' });

      // Story list renders instead of ForceGraph2D canvas
      const storyView = screen.getByTestId('genealogy-story-view');
      expect(storyView).toBeInTheDocument();
      expect(screen.queryByTestId('force-graph-mock')).not.toBeInTheDocument();

      // 3 sections of 14 generations each
      expect(screen.getByRole('heading', { name: /I\. Abraham → David/i })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /II\. Solomon → Exile/i })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /III\. Exile → Christ/i })).toBeInTheDocument();
      expect(screen.getAllByText('14 generations')).toHaveLength(3);

      // Four women (Tamar, Rahab, Ruth, Bathsheba) + Mary all badged "Named in Matthew 1"
      expect(within(storyView).getAllByText('Named in Matthew 1')).toHaveLength(5);
      for (const woman of ['Tamar', 'Rahab', 'Ruth', 'Bathsheba', 'Mary']) {
        const btn = within(storyView).getByRole('button', { name: new RegExp(`^${woman}\\b`, 'i') });
        expect(btn.className).toContain('min-h-[56px]');
        expect(within(btn).getByText('Named in Matthew 1')).toBeInTheDocument();
      }

      // Jesus climax card rendered in gold
      const jesusCard = screen.getByTestId('genealogy-jesus-card');
      expect(jesusCard).toHaveTextContent('Jesus');
      expect(jesusCard.className).toContain('border-amber-500');

      // Tap Tamar -> opens existing GraphDetailPanel sheet
      await user.click(within(storyView).getByRole('button', { name: /^Tamar\b/i }));
      const panel = screen.getByRole('complementary', { name: /Node details/i });
      expect(within(panel).getByRole('heading', { name: 'Tamar' })).toBeInTheDocument();
      expect(within(panel).getByText(/Named in Matthew 1/i)).toBeInTheDocument();

      // Tap Jesus -> opens detail panel for Jesus
      await user.click(jesusCard);
      expect(
        within(screen.getByRole('complementary', { name: /Node details/i })).getByRole('heading', {
          name: 'Jesus',
        }),
      ).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
    }
  });

  it('offers optional Canvas Tree toggle for Genealogy on mobile in Advanced mode while keeping desktop tree unchanged', async () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    try {
      const user = userEvent.setup();
      renderGraph({ advancedViews: true, initialDatasetId: 'genealogy-jesus' });

      expect(screen.getByTestId('genealogy-story-view')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Canvas Tree/i }));
      expect(screen.getByTestId('force-graph-mock')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Story List/i }));
      expect(screen.getByTestId('genealogy-story-view')).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
    }
  });
});

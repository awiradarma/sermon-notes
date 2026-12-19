import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Note } from '../../lib/types';

const authState = vi.hoisted(() => ({
  user: { uid: 'u1', email: 'andre@church.org' } as { uid: string; email: string } | null,
}));

const hooksMocks = vi.hoisted(() => ({
  useNotes: vi.fn(),
  usePlanProgress: vi.fn(),
}));

const bibleMocks = vi.hoisted(() => ({
  fetchBiblePassage: vi.fn(),
}));

const enrichmentMocks = vi.hoisted(() => ({
  fetchDayEnrichment: vi.fn(),
  fetchPlanDaysManifest: vi.fn(),
  formatDuration: (secs?: number) => (secs ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : ''),
}));

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ user: authState.user, loading: false }),
}));
vi.mock('../../lib/hooks', () => hooksMocks);
vi.mock('../../lib/bibleApi', () => bibleMocks);
vi.mock('../../lib/enrichment', () => enrichmentMocks);

import { PlanView } from './PlanView';

describe('PlanView', () => {
  const toggleDayComplete = vi.fn();
  const onWriteReflection = vi.fn();
  const onEditNote = vi.fn();
  const onRequestSignIn = vi.fn();

  beforeEach(() => {
    authState.user = { uid: 'u1', email: 'andre@church.org' };
    toggleDayComplete.mockReset().mockResolvedValue(undefined);
    onWriteReflection.mockReset();
    onEditNote.mockReset();
    onRequestSignIn.mockReset();

    hooksMocks.useNotes.mockReturnValue({ notes: [], loading: false });
    hooksMocks.usePlanProgress.mockReturnValue({
      progress: null,
      startDate: '2027-01-01',
      completedDays: [],
      loading: false,
      toggleDayComplete,
      updateStartDate: vi.fn(),
    });
    bibleMocks.fetchBiblePassage.mockResolvedValue('<p>In the beginning God created...</p>');
    enrichmentMocks.fetchDayEnrichment.mockResolvedValue(null);
    enrichmentMocks.fetchPlanDaysManifest.mockResolvedValue({ days: [] });
  });

  it('renders Day 1 (Genesis 1 + Matthew 1), expands inline Bible text, and toggles completion', async () => {
    const user = userEvent.setup();
    render(
      <PlanView
        initialDateIso="2027-01-01"
        onWriteReflection={onWriteReflection}
        onEditNote={onEditNote}
        onRequestSignIn={onRequestSignIn}
      />,
    );

    expect(screen.getByText(/Day 1 · Friday, January 1, 2027/i)).toBeInTheDocument();
    expect(screen.getByText('Genesis 1')).toBeInTheDocument();
    expect(screen.getByText('Matthew 1')).toBeInTheDocument();

    // Expand inline reading
    const readButtons = screen.getAllByRole('button', { name: 'Read' });
    await user.click(readButtons[0]);

    await waitFor(() => {
      expect(bibleMocks.fetchBiblePassage).toHaveBeenCalledWith(
        expect.objectContaining({ osis: 'GEN', chapterStart: 1, chapterEnd: 1 }),
      );
      expect(screen.getByText('In the beginning God created...')).toBeInTheDocument();
    });

    // Mark complete
    await user.click(screen.getByRole('button', { name: /Mark Complete/i }));
    expect(toggleDayComplete).toHaveBeenCalledWith(1);

    // Start reflection prefill
    await user.click(screen.getByRole('button', { name: /Write today's reflection/i }));
    expect(onWriteReflection).toHaveBeenCalledWith(
      expect.objectContaining({
        planId: 'two-year-volume-1',
        planDay: 1,
        seriesTitle: 'Two-Year Reading Plan',
        verses: ['Genesis 1', 'Matthew 1'],
        tags: expect.arrayContaining(['reading-plan', 'day-001', 'genesis', 'matthew']),
      }),
    );
  });

  it('renders enrichment podcast, Ligonier links, and GroupMe copy when present, and hides them when absent', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);

    enrichmentMocks.fetchDayEnrichment.mockResolvedValue({
      date: '2027-01-01',
      day: 1,
      podcast: {
        title: 'Day 1 — In the Beginning',
        audioUrl: '/api/plan-days/audio/abc123456789',
        durationSecs: 367,
      },
      sources: [
        {
          title: 'Have Dominion',
          publisher: 'Ligonier Ministries',
          url: 'https://learn.ligonier.org/devotionals/have-dominion',
        },
      ],
      discussionQuestions: ['Where has God placed you as His image bearer?'],
    });

    render(
      <PlanView
        initialDateIso="2027-01-01"
        onWriteReflection={onWriteReflection}
        onEditNote={onEditNote}
        onRequestSignIn={onRequestSignIn}
      />,
    );

    expect(await screen.findByText('Day 1 — In the Beginning')).toBeInTheDocument();
    expect(screen.getByText('6:07')).toBeInTheDocument();
    expect(screen.getByText('Have Dominion')).toBeInTheDocument();
    expect(screen.getByText('Where has God placed you as His image bearer?')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Copy for GroupMe/i }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('https://notes.foundonthe.net/plan/2027-01-01'),
    );
  });

  it('shows existing 1:1 reflection excerpt + Edit button when a note exists for the day', async () => {
    const existing: Note = {
      docId: 'ref-1',
      userId: 'u1',
      title: 'Day 1 — Genesis 1 · Matthew 1',
      preacher: '',
      sermonDate: new Date(2027, 0, 1),
      verses: ['Genesis 1', 'Matthew 1'],
      tags: ['reading-plan', 'day-001'],
      seriesTitle: 'Two-Year Reading Plan',
      content: '<p>God spoke creation into order.</p>',
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: new Date(2027, 0, 1),
      planId: 'two-year-volume-1',
      planDay: 1,
    };
    hooksMocks.useNotes.mockReturnValue({ notes: [existing], loading: false });

    const user = userEvent.setup();
    render(
      <PlanView
        initialDateIso="2027-01-01"
        onWriteReflection={onWriteReflection}
        onEditNote={onEditNote}
        onRequestSignIn={onRequestSignIn}
      />,
    );

    expect(screen.getByText('God spoke creation into order.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Edit Reflection/i }));
    expect(onEditNote).toHaveBeenCalledWith('ref-1');
  });

  it('shows signed-out readings + sign-in prompt and navigates Overview calendar', async () => {
    authState.user = null;
    const user = userEvent.setup();
    render(
      <PlanView
        initialDateIso="2027-01-01"
        onWriteReflection={onWriteReflection}
        onEditNote={onEditNote}
        onRequestSignIn={onRequestSignIn}
      />,
    );

    expect(screen.getByText(/Follow along with the Two-Year Bible Reading Plan/i)).toBeInTheDocument();
    expect(screen.getByText('Genesis 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Overview/i }));
    expect(screen.getByText('January 2027')).toBeInTheDocument();
    expect(screen.getByText('December 2027')).toBeInTheDocument();

    // Tap Day 29 in overview -> jumps to Genesis 30 + Mark 1
    await user.click(screen.getByRole('button', { name: /Genesis 30/i }));
    expect(screen.getByText('Genesis 30')).toBeInTheDocument();
    expect(screen.getByText('Mark 1')).toBeInTheDocument();
  });

  it('shows Day 1 -> Genealogy of Jesus cross-link and triggers onExploreDataset', async () => {
    const onExploreDataset = vi.fn();
    const user = userEvent.setup();
    render(
      <PlanView
        initialDateIso="2027-01-01"
        onWriteReflection={onWriteReflection}
        onEditNote={onEditNote}
        onRequestSignIn={onRequestSignIn}
        onExploreDataset={onExploreDataset}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Explore Genealogy of Jesus/i }));
    expect(onExploreDataset).toHaveBeenCalledWith('genealogy-jesus', 'jesus');
  });
});

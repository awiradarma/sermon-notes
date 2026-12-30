import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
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
  getPreferredBibleVersion: vi.fn(() => 'ESV' as const),
  normalizeBibleVersion: vi.fn((v?: string | null) => {
    const m: Record<string, 'ESV' | 'WEB' | 'ASV' | 'KJV'> = {
      esv: 'ESV',
      web: 'WEB',
      asv: 'ASV',
      kjv: 'KJV',
      '9879dbb7cfe39e4d-01': 'WEB',
      '06125adad2d5898a-01': 'ASV',
      'de4e12af7f28f599-01': 'KJV',
    };
    return (v && m[v.trim().toLowerCase()]) || 'ESV';
  }),
  reportFums: vi.fn(),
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

describe('PlanView (Today tab)', () => {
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
    bibleMocks.fetchBiblePassage.mockResolvedValue({
      ref: 'Genesis 1',
      version: 'ESV',
      html: '<p>In the beginning God created...</p>',
      copyright: 'Scripture quotations are from the ESV® Bible.',
      copyrightUrl: 'https://www.esv.org',
    });
    enrichmentMocks.fetchDayEnrichment.mockResolvedValue(null);
    enrichmentMocks.fetchPlanDaysManifest.mockResolvedValue({ days: [] });
  });

  it('shows pre-start preview banner and hides Streak 0 / 0% before start date, expands inline readings, and toggles Mark Complete', async () => {
    const user = userEvent.setup();
    render(
      <PlanView
        initialDateIso="2027-01-01"
        onWriteReflection={onWriteReflection}
        onEditNote={onEditNote}
        onRequestSignIn={onRequestSignIn}
      />,
    );

    expect(screen.getByText(/Starts Jan 1 — preview/i)).toBeInTheDocument();
    expect(screen.queryByText(/Streak 0/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/0%/)).not.toBeInTheDocument();

    expect(screen.getByText(/Day 1 · Friday, January 1, 2027/i)).toBeInTheDocument();
    expect(screen.getByText('Genesis 1')).toBeInTheDocument();
    expect(screen.getByText('Matthew 1')).toBeInTheDocument();

    // Expand inline reading
    const readButtons = screen.getAllByRole('button', { name: 'Read' });
    await user.click(readButtons[0]);

    await waitFor(() => {
      expect(bibleMocks.fetchBiblePassage).toHaveBeenCalledWith(
        expect.objectContaining({ osis: 'GEN', chapterStart: 1, chapterEnd: 1 }),
        expect.objectContaining({ version: 'ESV', planDate: '2027-01-01' }),
      );
      expect(screen.getByText('In the beginning God created...')).toBeInTheDocument();
      expect(screen.getByTestId('scripture-copyright-footer')).toHaveTextContent(/ESV/i);
      expect(screen.getByRole('link', { name: /esv\.org/i })).toHaveAttribute(
        'href',
        'https://www.esv.org/',
      );
    });

    // Mark complete lives in desktop sidebar (after reflection) and sticky mobile bar
    const mobileBar = screen.getByTestId('mobile-mark-complete-bar');
    await user.click(within(mobileBar).getByRole('button', { name: /Mark Complete/i }));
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

  it('orders sections as readings -> podcast -> discussion -> reflection -> collapsed Go deeper accordion', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const onExploreDataset = vi.fn();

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
        onExploreDataset={onExploreDataset}
      />,
    );

    expect(await screen.findByText('Day 1 — In the Beginning')).toBeInTheDocument();
    expect(screen.getByText('6:07')).toBeInTheDocument();
    expect(screen.getByText('Where has God placed you as His image bearer?')).toBeInTheDocument();

    // Verify DOM stack order: Readings < Podcast < Discussion < My Reflection < Go deeper
    const readingsSec = screen.getByRole('region', { name: 'Daily readings' });
    const podcastSec = screen.getByRole('region', { name: 'Daily Devotion Podcast' });
    const discussionSec = screen.getByRole('region', { name: 'Discussion Questions' });
    const reflectionSec = screen.getByRole('region', { name: 'My Reflection' });
    const goDeeperSec = screen.getByRole('region', { name: 'Go deeper' });

    expect(readingsSec.compareDocumentPosition(podcastSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(podcastSec.compareDocumentPosition(discussionSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(discussionSec.compareDocumentPosition(reflectionSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reflectionSec.compareDocumentPosition(goDeeperSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Go deeper starts collapsed
    expect(screen.queryByText('Have Dominion')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Explore Genealogy of Jesus/i })).not.toBeInTheDocument();

    // Expand Go deeper -> shows both Ligonier links and Explore links
    await user.click(screen.getByRole('button', { name: /Go deeper/i }));
    expect(screen.getByText('Have Dominion')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Explore Genealogy of Jesus/i }));
    expect(onExploreDataset).toHaveBeenCalledWith('genealogy-jesus', 'jesus');

    // GroupMe copy still works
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

  it('renders Overview with Jump to Today, Month jump selector, and icon legend', async () => {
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
    expect(
      screen.getByText(
        /Sign in to check off daily readings, track your streak, and write private or community reflections\. New here\? Registration needs the church invite code — ask Andre or your group leader\./i,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Sign In$/i }));
    expect(onRequestSignIn).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Genesis 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Overview/i }));
    expect(screen.getByRole('button', { name: /Jump to Today/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Jump to month')).toBeInTheDocument();
    expect(screen.getByText(/Completed \/ Unread/i)).toBeInTheDocument();
    expect(screen.getByText('Podcast')).toBeInTheDocument();
    expect(screen.getByText('Reflection')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'January 2027' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'December 2027' })).toBeInTheDocument();

    // Tap Day 29 in overview -> jumps to Genesis 30 + Mark 1
    await user.click(screen.getByRole('button', { name: /Genesis 30/i }));
    expect(screen.getByText('Genesis 30')).toBeInTheDocument();
    expect(screen.getByText('Mark 1')).toBeInTheDocument();
  });

  it('displays fallback banner when ESV is unavailable and falls back to WEB', async () => {
    const user = userEvent.setup();
    bibleMocks.fetchBiblePassage.mockResolvedValueOnce({
      ref: 'Genesis 1',
      version: 'WEB',
      html: '<p>In the beginning, God created the heavens and the earth.</p>',
      copyright: 'World English Bible (WEB) — Public Domain.',
      fumsToken: 'fums-web-fallback',
      fallback: true,
      fallbackFrom: 'ESV',
      fallbackReason: 'ESV unavailable, showing WEB',
    });

    render(
      <PlanView
        initialDateIso="2027-01-01"
        onWriteReflection={onWriteReflection}
        onEditNote={onEditNote}
        onRequestSignIn={onRequestSignIn}
      />,
    );

    const readButtons = screen.getAllByRole('button', { name: 'Read' });
    await user.click(readButtons[0]);

    await waitFor(() => {
      expect(screen.getByTestId('esv-fallback-notice')).toHaveTextContent(
        'ESV unavailable, showing WEB',
      );
      expect(
        screen.getByText('In the beginning, God created the heavens and the earth.'),
      ).toBeInTheDocument();
    });
  });
});

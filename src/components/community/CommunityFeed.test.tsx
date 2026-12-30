import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Note } from '../../lib/types';

const usePublicNotesMock = vi.hoisted(() => vi.fn());
const useNotesMock = vi.hoisted(() => vi.fn());
const useUserProfileMock = vi.hoisted(() => vi.fn());
const useAuthMock = vi.hoisted(() => vi.fn());
const fetchBibleTextMock = vi.hoisted(() => vi.fn());

vi.mock('../auth/AuthProvider', () => ({ useAuth: useAuthMock }));
vi.mock('../../lib/hooks', () => ({
  usePublicNotes: usePublicNotesMock,
  useNotes: useNotesMock,
  useUserProfile: useUserProfileMock,
}));
vi.mock('../../lib/bibleApi', () => ({
  fetchBibleText: fetchBibleTextMock,
  reportFums: vi.fn(),
}));

import { CommunityFeed } from './CommunityFeed';

const makeNote = (over: Partial<Note> = {}): Note => ({
  docId: 'p1',
  userId: 'u1',
  authorName: 'Sarah Jenkins',
  title: 'Sermon on the Mount',
  preacher: 'Pastor Grace',
  sermonDate: new Date(2026, 2, 20),
  verses: ['Matthew 5:1'],
  tags: ['beatitudes', 'matthew'],
  seriesTitle: 'Kingdom Living',
  content: '<p>Blessed are the meek</p>',
  isPublic: true,
  heartCount: 3,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 20),
  ...over,
});

describe('CommunityFeed', () => {
  let likeNote: ReturnType<typeof vi.fn>;
  let updateNote: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    likeNote = vi.fn().mockResolvedValue(undefined);
    updateNote = vi.fn().mockResolvedValue(undefined);
    useAuthMock.mockReturnValue({
      user: { uid: 'viewer-1', email: 'viewer@church.org' },
      loading: false,
    });
    useNotesMock.mockReturnValue({ notes: [], loading: false, updateNote });
    useUserProfileMock.mockReturnValue({
      profile: null,
      loading: false,
      displayName: 'Church Member',
      advancedViews: false,
      defaultReflectionPublic: false,
      updateUserProfile: vi.fn(),
    });
    fetchBibleTextMock.mockResolvedValue({
      ref: 'Matthew 5:1',
      version: 'ESV',
      html: '<p>Seeing the multitudes...</p>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });
    usePublicNotesMock.mockReturnValue({
      publicNotes: [
        makeNote(),
        makeNote({
          docId: 'p2',
          authorName: 'David Kim',
          title: 'Day 1 — Genesis 1 · Matthew 1',
          preacher: '',
          seriesTitle: 'Two-Year Reading Plan',
          sermonDate: new Date(2027, 0, 1),
          verses: ['Genesis 1'],
          tags: ['reading-plan', 'day-001'],
          planId: 'two-year-volume-1',
          planDay: 1,
          content: '<p>God created the heavens and the earth</p>',
          heartCount: 1,
        }),
      ],
      loading: false,
      likeNote,
    });
  });

  it('shows sign-in gate with invite-code mention and zero note content when signed out', async () => {
    const user = userEvent.setup();
    useAuthMock.mockReturnValue({ user: null, loading: false });
    const onRequestSignIn = vi.fn();
    render(<CommunityFeed onRequestSignIn={onRequestSignIn} />);

    expect(screen.getByTestId('community-signin-gate')).toBeInTheDocument();
    expect(screen.getByText(/Community is for Group Members/i)).toBeInTheDocument();
    expect(
      screen.getByText(
        /New here\? You'll need the church invite code to register — ask Andre or your group leader\./i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Sermon on the Mount')).not.toBeInTheDocument();
    expect(screen.queryByText('Day 1 — Genesis 1 · Matthew 1')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Sign In/i }));
    expect(onRequestSignIn).toHaveBeenCalledTimes(1);
  });

  it('renders spinner while loading', () => {
    usePublicNotesMock.mockReturnValue({ publicNotes: [], loading: true, likeNote });
    const { container } = render(<CommunityFeed />);
    expect(container.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('defaults to Reading Plan filter, displays author name distinct from preacher, and removes Library-style search/grouping', async () => {
    const user = userEvent.setup();
    render(<CommunityFeed />);

    // No Library-style search box or grouping combobox
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Search/i)).not.toBeInTheDocument();

    // Reading Plan is active by default
    expect(screen.getByText('Day 1 — Genesis 1 · Matthew 1')).toBeInTheDocument();
    expect(screen.getByText('By David Kim')).toBeInTheDocument();
    expect(screen.queryByText('Sermon on the Mount')).not.toBeInTheDocument();

    // Switch to All Notes -> shows both sermon note (with author distinct from preacher) and plan note
    await user.click(screen.getByRole('button', { name: /All Notes/i }));
    expect(screen.getByText('Sermon on the Mount')).toBeInTheDocument();
    expect(screen.getByText('By Sarah Jenkins')).toBeInTheDocument();
    expect(screen.getByText('Preacher: Pastor Grace')).toBeInTheDocument();
  });

  it('shows guided empty state when no reading-plan reflections are shared yet', async () => {
    const user = userEvent.setup();
    const onGoToToday = vi.fn();
    usePublicNotesMock.mockReturnValue({
      publicNotes: [makeNote()], // Only sermon note, no plan reflections
      loading: false,
      likeNote,
    });

    render(<CommunityFeed onGoToToday={onGoToToday} />);
    expect(
      screen.getByText(/No reading-plan reflections shared yet — publish yours from Today/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Go to Today/i }));
    expect(onGoToToday).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /View All Notes/i }));
    expect(screen.getByText('Sermon on the Mount')).toBeInTheDocument();
  });

  it('likes a note once, updates displayed count, and disables double-liking', async () => {
    const user = userEvent.setup();
    render(<CommunityFeed />);

    const likeBtn = screen.getByRole('button', { name: /Like note \(1\)/i });
    await user.click(likeBtn);

    expect(likeNote).toHaveBeenCalledTimes(1);
    expect(likeNote).toHaveBeenCalledWith('p2');
    expect(screen.getByRole('button', { name: /Like note \(2\)/i })).toBeDisabled();
  });

  it('opens full note modal with author name, fetches verses, collapses scripture, and closes on Escape or X', async () => {
    const user = userEvent.setup();
    render(<CommunityFeed />);

    await user.click(screen.getByRole('button', { name: /All Notes/i }));
    await user.click(screen.getByText('Blessed are the meek'));

    await waitFor(() => {
      expect(fetchBibleTextMock).toHaveBeenCalledWith('Matthew 5:1');
      expect(screen.getByText('Seeing the multitudes...')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Scripture Reference/i }));
    expect(screen.queryByText('Seeing the multitudes...')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText(/Scripture Reference/i)).not.toBeInTheDocument();

    await user.click(screen.getByText('God created the heavens and the earth'));
    await user.click(screen.getByRole('button', { name: 'Close note' }));
    expect(screen.queryByRole('button', { name: 'Close note' })).not.toBeInTheDocument();
  });

  it('sanitizes XSS payloads in public note content and fetched scripture HTML', async () => {
    const user = userEvent.setup();
    usePublicNotesMock.mockReturnValue({
      publicNotes: [
        makeNote({
          planId: 'two-year-volume-1',
          planDay: 1,
          content: '<p>Safe text</p><script>window.__xss=1</script><img src="x" onerror="window.__xss=2" />',
        }),
      ],
      loading: false,
      likeNote,
    });
    fetchBibleTextMock.mockResolvedValue({
      ref: 'Genesis 1:1',
      version: 'ESV',
      html: '<p>Scripture</p><script>window.__xss=3</script><iframe src="https://evil.test"></iframe>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });

    const { container } = render(<CommunityFeed />);
    expect(container.querySelector('script')).toBeNull();
    expect(container.innerHTML).not.toContain('onerror');
    expect(screen.getByText('Safe text')).toBeInTheDocument();

    await user.click(screen.getByText('Safe text'));
    await waitFor(() => expect(screen.getByText('Scripture')).toBeInTheDocument());
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('shows signed-in user real display name and backfills missing or generic authorName on their published notes', async () => {
    useAuthMock.mockReturnValue({ user: { uid: 'u-andre', email: 'andre@church.org' }, loading: false });
    useUserProfileMock.mockReturnValue({
      profile: { userId: 'u-andre', displayName: 'Andre W.', knownPreachers: [], themePreference: 'auto' },
      loading: false,
      displayName: 'Andre W.',
      advancedViews: true,
      defaultReflectionPublic: false,
      updateUserProfile: vi.fn(),
    });
    usePublicNotesMock.mockReturnValue({
      publicNotes: [
        makeNote({
          docId: 'legacy-1',
          userId: 'u-andre',
          authorName: undefined,
          planId: 'two-year-volume-1',
          planDay: 1,
          title: 'Day 1 Reflection',
        }),
        makeNote({
          docId: 'legacy-2',
          userId: 'u-andre',
          authorName: 'Church Member',
          planId: 'two-year-volume-1',
          planDay: 2,
          title: 'Day 2 Reflection',
        }),
        makeNote({
          docId: 'other-1',
          userId: 'u-other',
          authorName: undefined,
          planId: 'two-year-volume-1',
          planDay: 3,
          title: 'Other Member Reflection',
        }),
      ],
      loading: false,
      likeNote,
    });

    render(<CommunityFeed />);

    // Signed-in user's own legacy/generic cards show real display name immediately
    expect(screen.getAllByText('By Andre W.')).toHaveLength(2);
    // Unset author on another user's note falls back to generic label
    expect(screen.getByText('By Church Member')).toBeInTheDocument();

    // Backfills authorName in Firestore for both of the signed-in user's public notes
    await waitFor(() => {
      expect(updateNote).toHaveBeenCalledWith('legacy-1', { authorName: 'Andre W.' });
      expect(updateNote).toHaveBeenCalledWith('legacy-2', { authorName: 'Andre W.' });
    });
    expect(updateNote).not.toHaveBeenCalledWith('other-1', expect.anything());
  });
});

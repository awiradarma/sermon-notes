import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Note } from '../../lib/types';

const useAuthMock = vi.hoisted(() => vi.fn());
const useNotesMock = vi.hoisted(() => vi.fn());
const useUserProfileMock = vi.hoisted(() => vi.fn());
const fetchUserProfileMock = vi.hoisted(() => vi.fn());
const fetchBibleTextMock = vi.hoisted(() => vi.fn());

vi.mock('../auth/AuthProvider', () => ({ useAuth: useAuthMock }));
vi.mock('../../lib/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/hooks')>();
  return {
    useNotes: useNotesMock,
    useUserProfile: useUserProfileMock,
    fetchUserProfile: fetchUserProfileMock,
    resolveDisplayName: actual.resolveDisplayName,
  };
});
vi.mock('../../lib/bibleApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/bibleApi')>();
  return {
    ...actual,
    fetchBibleText: fetchBibleTextMock,
    reportFums: vi.fn(),
  };
});
vi.mock('./TipTapEditor', () => ({
  TipTapEditor: ({
    content,
    onChange,
    onFocusChange,
  }: {
    content: string;
    onChange: (html: string) => void;
    onFocusChange?: (focused: boolean) => void;
  }) => (
    <textarea
      aria-label="Sermon Body"
      value={content}
      onFocus={() => onFocusChange?.(true)}
      onBlur={() => onFocusChange?.(false)}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

import { EditorView } from './EditorView';

const existingNote: Note = {
  docId: 'existing-1',
  userId: 'u1',
  title: 'Grace Alone',
  preacher: 'Pastor Bob',
  sermonDate: new Date(2026, 2, 10, 12, 0, 0),
  seriesTitle: 'Ephesians',
  verses: ['Ephesians 2:8'],
  tags: ['grace', 'ephesians'],
  content: '<p>By grace you have been saved</p>',
  scriptureContent: '<p>For by grace...</p>',
  bibleVersion: '06125adad2d5898a-01', // ASV
  isPublic: true,
  heartCount: 2,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 10, 14, 30, 0),
};

const todayPrefill = {
  planId: 'two-year-volume-1',
  planDay: 1,
  title: 'Day 1 — Genesis 1 · Matthew 1',
  sermonDate: '2027-01-01',
  seriesTitle: 'Two-Year Reading Plan',
  verses: ['Genesis 1', 'Matthew 1'],
  tags: ['reading-plan', 'day-001', 'genesis', 'matthew'],
};

describe('EditorView', () => {
  let addNote: ReturnType<typeof vi.fn>;
  let updateNote: ReturnType<typeof vi.fn>;
  let removeNote: ReturnType<typeof vi.fn>;
  let generateNoteId: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.localStorage.clear();
    addNote = vi.fn().mockResolvedValue({ id: 'gen-1' });
    updateNote = vi.fn().mockResolvedValue(undefined);
    removeNote = vi.fn().mockResolvedValue(undefined);
    generateNoteId = vi.fn().mockReturnValue('gen-1');

    useAuthMock.mockReturnValue({ user: { uid: 'u1', email: 'u@test.com' }, loading: false });
    useNotesMock.mockReturnValue({
      notes: [existingNote],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });
    useUserProfileMock.mockReturnValue({
      profile: null,
      loading: false,
      displayName: 'Sarah Jenkins',
      advancedViews: false,
      defaultReflectionPublic: false,
      updateUserProfile: vi.fn(),
    });
    fetchUserProfileMock.mockResolvedValue({
      userId: 'u1',
      displayName: 'Sarah Jenkins',
      knownPreachers: ['Pastor Bob', 'Pastor Alice'],
      knownTags: ['grace', 'hope'],
      themePreference: 'auto',
    });
    fetchBibleTextMock.mockResolvedValue({
      ref: 'John 3:16',
      version: 'ESV',
      html: '<p>For God so loved the world</p>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });
  });

  it('requires a non-empty title before saving and never shows Delete on new unsaved notes', async () => {
    const user = userEvent.setup();
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});

    render(<EditorView />);
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent('Draft');
    expect(screen.queryByRole('button', { name: /Note options/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/i })).not.toBeInTheDocument();

    await user.click(screen.getByTestId('sticky-save-btn'));

    expect(alertSpy).toHaveBeenCalledWith('Title is required');
    expect(addNote).not.toHaveBeenCalled();
  });

  it('presents two choices (Sermon note shows Preacher/Series/Passage; Reflection hides them) and collapses cards to slim row once typing starts', async () => {
    const user = userEvent.setup();
    render(<EditorView todayReflectionPrefill={todayPrefill} />);

    const sermonChoice = screen.getByRole('button', { name: /Sermon note/i });
    const reflectionChoice = screen.getByRole('button', { name: /Reflection/i });
    expect(sermonChoice).toHaveAttribute('aria-pressed', 'true');
    expect(reflectionChoice).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('compact-type-toggle')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Preacher')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Series')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Verses/i)).toBeInTheDocument();

    // Switch to Reflection -> hides Preacher, Series, Passage inputs
    await user.click(reflectionChoice);
    expect(reflectionChoice).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByDisplayValue('Day 1 — Genesis 1 · Matthew 1')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Preacher')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Series')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Verses/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('reflection-readings-summary')).toHaveTextContent(
      'Genesis 1, Matthew 1',
    );
    expect(screen.getByLabelText(/Share with group/i)).not.toBeChecked();

    // Once typing starts in body, toggle cards collapse into the slim segmented row (~36px, h-9)
    await user.type(screen.getByLabelText('Sermon Body'), 'Key insight from Genesis 1');
    const compactToggle = screen.getByTestId('compact-type-toggle');
    expect(compactToggle).toBeInTheDocument();
    expect(compactToggle.className).toContain('h-9');

    // Switch back to Sermon note -> restores Preacher, Series, Passage fields
    await user.click(screen.getByRole('button', { name: /Sermon note/i }));
    expect(screen.getByPlaceholderText('Preacher')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Series')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Verses/i)).toBeInTheDocument();
  });

  it('on phones (SE 375px): defaults metadata & Scripture Reference collapsed (remembering per-user preference), keeps sticky Save reachable, and switches type in <=2 taps', async () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    try {
      const user = userEvent.setup();

      // 1. Existing note on phone opens with BOTH metadata and Scripture Reference collapsed (writing area >=50%)
      const first = render(<EditorView existingNoteId="existing-1" />);
      expect(screen.getByTestId('editor-metadata-panel')).toHaveAttribute('data-collapsed', 'true');
      expect(screen.getByTestId('scripture-ref-toggle')).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText('For by grace...')).not.toBeInTheDocument();
      expect(screen.getByTestId('sticky-save-btn')).toBeInTheDocument();
      expect(screen.getByLabelText('Sermon Body')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Grace Alone')).toBeInTheDocument();

      // User expands Scripture Reference -> preference remembered per user on next open
      await user.click(screen.getByTestId('scripture-ref-toggle'));
      expect(screen.getByTestId('scripture-ref-toggle')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText('For by grace...')).toBeInTheDocument();
      first.unmount();

      const reopened = render(<EditorView existingNoteId="existing-1" />);
      expect(screen.getByTestId('scripture-ref-toggle')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText('For by grace...')).toBeInTheDocument();
      reopened.unmount();

      // 2. Brand-new Sermon note on phone defaults collapsed with slim bar so writing area is >=50% initially
      render(<EditorView todayReflectionPrefill={todayPrefill} />);
      expect(screen.getByTestId('editor-metadata-panel')).toHaveAttribute('data-collapsed', 'true');
      expect(screen.getByTestId('details-toggle-btn')).toHaveTextContent(/Sermon note/i);
      expect(screen.getByTestId('sticky-save-btn')).toBeInTheDocument();

      // Expanding Details + filling title + focusing writing body auto-collapses Details
      await user.click(screen.getByTestId('details-toggle-btn'));
      expect(screen.getByTestId('editor-metadata-panel')).toHaveAttribute('data-collapsed', 'false');
      await user.type(screen.getByPlaceholderText('Sermon Title *'), 'Sunday Hope');
      fireEvent.focus(screen.getByLabelText('Sermon Body'));
      expect(screen.getByTestId('editor-metadata-panel')).toHaveAttribute('data-collapsed', 'true');

      // Switch type from collapsed state in 2 taps: tap 1 expands details, tap 2 switches to Reflection (auto-collapses)
      await user.click(screen.getByTestId('details-toggle-btn'));
      await user.click(screen.getByRole('button', { name: /Reflection/i }));
      expect(screen.getByTestId('editor-metadata-panel')).toHaveAttribute('data-collapsed', 'true');
      expect(screen.getByTestId('details-toggle-btn')).toHaveTextContent(/Reflection/i);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
    }
  });

  it('never creates duplicate notes when opening/closing New > Reflection 3x without typing, and reuses existing Day 1 reflection 1:1', async () => {
    vi.useFakeTimers();

    // Open New -> choose Reflection -> wait past autosave -> close/unmount 3 times without typing
    for (let i = 0; i < 3; i++) {
      const { unmount } = render(<EditorView todayReflectionPrefill={todayPrefill} />);
      fireEvent.click(screen.getByRole('button', { name: /Reflection/i }));
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      unmount();
    }
    expect(addNote).not.toHaveBeenCalled();
    expect(updateNote).not.toHaveBeenCalled();

    // When a Day 1 reflection already exists, choosing Reflection reuses it (updateNote, never addNote)
    const existingDay1: Note = {
      docId: 'day-1-existing',
      userId: 'u1',
      title: 'Day 1 — Genesis 1 · Matthew 1',
      preacher: '',
      sermonDate: new Date(2027, 0, 1, 12, 0, 0),
      seriesTitle: 'Two-Year Reading Plan',
      verses: ['Genesis 1', 'Matthew 1'],
      tags: ['reading-plan', 'day-001', 'genesis', 'matthew'],
      content: '<p>My real Day 1 takeaway</p>',
      isPublic: false,
      heartCount: 0,
      imageUrls: [],
      updatedAt: new Date(2027, 0, 1, 12, 0, 0),
      planId: 'two-year-volume-1',
      planDay: 1,
    };
    useNotesMock.mockReturnValue({
      notes: [existingNote, existingDay1],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    });

    render(<EditorView todayReflectionPrefill={todayPrefill} />);
    fireEvent.click(screen.getByRole('button', { name: /Reflection/i }));

    // Existing body content is loaded instead of a blank duplicate
    expect(screen.getByDisplayValue('<p>My real Day 1 takeaway</p>')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Sermon Body'), {
      target: { value: '<p>Updated Day 1 takeaway</p>' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('sticky-save-btn'));
    });

    expect(addNote).not.toHaveBeenCalled();
    expect(updateNote).toHaveBeenCalledWith(
      'day-1-existing',
      expect.objectContaining({ content: '<p>Updated Day 1 takeaway</p>' }),
    );
  });

  it('auto-saves dirty titled drafts after debounce and updates indicator & compact toggle', async () => {
    vi.useFakeTimers();
    const onNoteCreated = vi.fn();

    render(
      <EditorView todayReflectionPrefill={todayPrefill} onNoteCreated={onNoteCreated} />,
    );

    fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), {
      target: { value: 'Debounced Draft' },
    });

    expect(addNote).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(2600);
    });

    expect(addNote).toHaveBeenCalledTimes(1);
    expect(onNoteCreated).toHaveBeenCalledWith('gen-1');
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent(/Saved/i);
    // After first save, toggle cards collapse to the slim segmented row
    expect(screen.getByTestId('compact-type-toggle')).toBeInTheDocument();
  });

  it('creates a new note with authorName, auto-tags Bible books, adds/removes manual tags, and saves', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onNoteCreated = vi.fn();

    render(<EditorView onSaved={onSaved} onNoteCreated={onNoteCreated} />);

    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'God So Loved');
    await user.type(screen.getByPlaceholderText('Preacher'), 'Pastor John');
    await user.type(screen.getByPlaceholderText('Series'), 'Gospel of John');
    await user.type(screen.getByPlaceholderText(/Verses/i), 'John 3:16, 1 Corinthians 13:4');

    expect(await screen.findByText('#john')).toBeInTheDocument();
    expect(screen.getByText('#1corinthians')).toBeInTheDocument();

    const tagInput = screen.getByPlaceholderText('Add tag...');
    await user.type(tagInput, '#love{Enter}');
    expect(screen.getByText('#love')).toBeInTheDocument();
    await user.type(tagInput, 'love{Enter}');
    expect(screen.getAllByText('#love')).toHaveLength(1);

    const loveChip = screen.getByText('#love');
    await user.click(loveChip.querySelector('button')!);
    expect(screen.queryByText('#love')).not.toBeInTheDocument();

    await user.click(screen.getByLabelText(/Share with group/i));
    await user.type(screen.getByLabelText('Sermon Body'), '<p>Key takeaway</p>');

    await user.click(screen.getByTestId('sticky-save-btn'));

    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1));
    expect(onNoteCreated).toHaveBeenCalledWith('gen-1');
    expect(onSaved).toHaveBeenCalledTimes(1);

    const [payload, id] = addNote.mock.calls[0];
    expect(id).toBe('gen-1');
    expect(payload).toMatchObject({
      title: 'God So Loved',
      authorName: 'Sarah Jenkins',
      preacher: 'Pastor John',
      seriesTitle: 'Gospel of John',
      verses: ['John 3:16', '1 Corinthians 13:4'],
      tags: ['john', '1corinthians'],
      content: '<p>Key takeaway</p>',
      isPublic: true,
    });
  });

  it('alerts and logs when saving fails', async () => {
    addNote.mockRejectedValueOnce(new Error('network error'));
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup();

    render(<EditorView />);
    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'Failing Note');
    await user.click(screen.getByTestId('sticky-save-btn'));

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Failed to save'));
    expect(errSpy).toHaveBeenCalled();
  });

  it('loads an existing note with saved scripture and last-saved indicator without redundant auto-fetch', async () => {
    vi.useFakeTimers();
    render(<EditorView existingNoteId="existing-1" />);

    expect(screen.getByDisplayValue('Grace Alone')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Pastor Bob')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2026-03-10')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Ephesians')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Ephesians 2:8')).toBeInTheDocument();
    expect(screen.getByText('Scripture Reference (ASV)')).toBeInTheDocument();
    expect(screen.getByText('For by grace...')).toBeInTheDocument();
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent(/Saved/i);

    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(fetchBibleTextMock).not.toHaveBeenCalled();
  });

  it('uses updateNote when saving an existing note so heartCount is preserved', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();

    render(<EditorView existingNoteId="existing-1" onSaved={onSaved} />);
    const titleInput = screen.getByDisplayValue('Grace Alone');
    await user.clear(titleInput);
    await user.type(titleInput, 'Grace Alone Updated');
    await user.click(screen.getByTestId('sticky-save-btn'));

    await waitFor(() => expect(updateNote).toHaveBeenCalledTimes(1));
    expect(addNote).not.toHaveBeenCalled();
    expect(updateNote).toHaveBeenCalledWith(
      'existing-1',
      expect.objectContaining({ title: 'Grace Alone Updated' }),
    );
    expect(updateNote.mock.calls[0][1]).not.toHaveProperty('heartCount');
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('sanitizes XSS payloads in fetched scripture HTML', async () => {
    vi.useFakeTimers();
    fetchBibleTextMock.mockResolvedValueOnce({
      ref: 'John 3:16',
      version: 'ESV',
      html: '<p>Safe verse</p><script>window.__xss=1</script><img src=x onerror=alert(1) />',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });

    const { container } = render(<EditorView />);
    fireEvent.change(screen.getByPlaceholderText(/Verses/i), { target: { value: 'John 3:16' } });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText('Safe verse')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(container.innerHTML).not.toContain('onerror');
  });

  it('debounces scripture fetching when verses change and supports manual refresh & collapse', async () => {
    vi.useFakeTimers();
    localStorage.setItem('preferredBibleId', 'de4e12af7f28f599-01'); // KJV
    fetchBibleTextMock.mockResolvedValueOnce({
      ref: 'John 3:16',
      version: 'KJV',
      html: '<p>For God so loved the world</p>',
      copyright: 'KJV Public Domain',
      fumsToken: 'tok-kjv',
    });

    render(<EditorView />);

    const versesInput = screen.getByPlaceholderText(/Verses/i);
    fireEvent.change(versesInput, { target: { value: 'John 3:16' } });

    expect(fetchBibleTextMock).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    expect(fetchBibleTextMock).toHaveBeenCalledWith('John 3:16');
    expect(screen.getByText('For God so loved the world')).toBeInTheDocument();
    expect(screen.getByText('Scripture Reference (KJV)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(KJV\)/i }));
    expect(screen.queryByText('For God so loved the world')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(KJV\)/i }));
    expect(screen.getByText('For God so loved the world')).toBeInTheDocument();

    fetchBibleTextMock.mockResolvedValueOnce(null);
    await act(async () => {
      fireEvent.click(screen.getByTitle('Fetch Scripture'));
    });
    expect(screen.getByText(/Failed to load scripture/i)).toBeInTheDocument();
  });

  it('uses "Hide details" / "Show details" labels and collapses metadata on scroll when unfocused', () => {
    const { container } = render(<EditorView />);
    const toggleBtn = screen.getByTestId('details-toggle-btn');

    expect(toggleBtn).toHaveAttribute('aria-label', 'Hide details');
    expect(toggleBtn).toHaveTextContent('Hide details');

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-label', 'Sermon note — Show details');
    expect(toggleBtn).toHaveTextContent(/Show details/i);

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent('Hide details');

    // Scroll collapse
    const scroller = container.firstElementChild as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollTop', { value: 150, configurable: true });
    fireEvent.scroll(scroller);
    expect(screen.getByTestId('editor-metadata-panel')).toHaveAttribute('data-collapsed', 'true');
  });

  it('places Delete exclusively inside the overflow menu on existing notes and triggers Back cleanly', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onCancel = vi.fn();
    const confirmSpy = vi.spyOn(window, 'confirm');

    render(<EditorView existingNoteId="existing-1" onSaved={onSaved} onCancel={onCancel} />);

    expect(screen.queryByRole('menuitem', { name: /Delete note/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Back/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    confirmSpy.mockReturnValueOnce(false);
    await user.click(screen.getByRole('button', { name: /Note options/i }));
    await user.click(screen.getByRole('menuitem', { name: /Delete note/i }));
    expect(removeNote).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    await user.click(screen.getByRole('button', { name: /Note options/i }));
    await user.click(screen.getByRole('menuitem', { name: /Delete note/i }));
    expect(removeNote).toHaveBeenCalledWith('existing-1');
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('auto-saves dirty notes with a title on unmount, and skips when clean or untitled', async () => {
    const onNoteCreated = vi.fn();
    const { unmount } = render(<EditorView onNoteCreated={onNoteCreated} />);

    fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), {
      target: { value: 'Auto Saved Draft' },
    });
    unmount();

    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1));
    expect(addNote.mock.calls[0][0]).toMatchObject({ title: 'Auto Saved Draft' });
    expect(onNoteCreated).toHaveBeenCalledWith('gen-1');

    addNote.mockClear();
    const second = render(<EditorView />);
    second.unmount();
    expect(addNote).not.toHaveBeenCalled();
  });

  it('allows an unverified email/password user to check Share with group and publish without a hard block', async () => {
    useAuthMock.mockReturnValue({
      user: { uid: 'u-yahoo', email: 'member@yahoo.com', emailVerified: false },
      loading: false,
    });
    const user = userEvent.setup();
    render(<EditorView />);

    const shareCheckbox = screen.getByLabelText(/Share with group/i);
    expect(shareCheckbox).toBeEnabled();

    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'Shared By Unverified User');
    await user.click(shareCheckbox);
    expect(shareCheckbox).toBeChecked();

    await user.click(screen.getByTestId('sticky-save-btn'));
    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1));
    expect(addNote.mock.calls[0][0]).toMatchObject({
      title: 'Shared By Unverified User',
      isPublic: true,
    });
  });
});

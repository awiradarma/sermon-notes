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
vi.mock('../../lib/bibleApi', () => ({ fetchBibleText: fetchBibleTextMock }));
vi.mock('./TipTapEditor', () => ({
  TipTapEditor: ({ content, onChange }: { content: string; onChange: (html: string) => void }) => (
    <textarea
      aria-label="Sermon Body"
      value={content}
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

describe('EditorView', () => {
  let addNote: ReturnType<typeof vi.fn>;
  let updateNote: ReturnType<typeof vi.fn>;
  let removeNote: ReturnType<typeof vi.fn>;
  let generateNoteId: ReturnType<typeof vi.fn>;

  beforeEach(() => {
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
    fetchBibleTextMock.mockResolvedValue('<p>For God so loved the world</p>');
  });

  it('requires a non-empty title before saving and never shows Delete on new unsaved notes', async () => {
    const user = userEvent.setup();
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});

    render(<EditorView />);
    expect(screen.getByTestId('last-saved-indicator')).toHaveTextContent('Unsaved draft');
    expect(screen.queryByRole('button', { name: /Note options/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Save Notes/i }));

    expect(alertSpy).toHaveBeenCalledWith('Title is required');
    expect(addNote).not.toHaveBeenCalled();
  });

  it('presents two big choices: Sermon note shows Preacher/Series/Passage; Reflection hides them', async () => {
    const user = userEvent.setup();
    const todayPrefill = {
      planId: 'two-year-volume-1',
      planDay: 1,
      title: 'Day 1 — Genesis 1 · Matthew 1',
      sermonDate: '2027-01-01',
      seriesTitle: 'Two-Year Reading Plan',
      verses: ['Genesis 1', 'Matthew 1'],
      tags: ['reading-plan', 'day-001', 'genesis', 'matthew'],
    };

    render(<EditorView todayReflectionPrefill={todayPrefill} />);

    // Defaults to Sermon note with Preacher, Series, and Passage fields visible
    const sermonChoice = screen.getByRole('button', { name: /Sermon note/i });
    const reflectionChoice = screen.getByRole('button', { name: /Reflection/i });
    expect(sermonChoice).toHaveAttribute('aria-pressed', 'true');
    expect(reflectionChoice).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByPlaceholderText('Preacher')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Series')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Verses/i)).toBeInTheDocument();

    // Switch to Reflection -> hides Preacher, Series, Passage inputs; shows prefilled readings pill & private default
    await user.click(reflectionChoice);
    expect(reflectionChoice).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByDisplayValue('Day 1 — Genesis 1 · Matthew 1')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Preacher')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Series')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Verses/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('reflection-readings-summary')).toHaveTextContent(
      'Genesis 1, Matthew 1',
    );
    expect(screen.getByLabelText(/Publish to Community/i)).not.toBeChecked();

    // Switch back to Sermon note -> restores Preacher, Series, Passage fields
    await user.click(sermonChoice);
    expect(screen.getByPlaceholderText('Preacher')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Series')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Verses/i)).toBeInTheDocument();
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

    await user.click(screen.getByLabelText(/Publish to Community/i));
    await user.type(screen.getByLabelText('Sermon Body'), '<p>Key takeaway</p>');

    await user.click(screen.getByRole('button', { name: /Save Notes/i }));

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
    await user.click(screen.getByRole('button', { name: /Save Notes/i }));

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
    await user.click(screen.getByRole('button', { name: /Save Notes/i }));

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
    fetchBibleTextMock.mockResolvedValueOnce(
      '<p>Safe verse</p><script>window.__xss=1</script><img src=x onerror=alert(1) />',
    );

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

  it('toggles sermon header details manually and collapses on scroll when unfocused', () => {
    const { container } = render(<EditorView />);
    const toggleBtn = screen.getByRole('button', { name: /Hide Sermon Details/i });

    fireEvent.click(toggleBtn);
    expect(screen.getByRole('button', { name: /Show Sermon Details/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Show Sermon Details/i }));
    expect(screen.getByRole('button', { name: /Hide Sermon Details/i })).toBeInTheDocument();

    const scroller = container.firstElementChild as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollTop', { value: 150, configurable: true });
    fireEvent.scroll(scroller);
    expect(screen.getByRole('button', { name: /Show Sermon Details/i })).toBeInTheDocument();
  });

  it('places Delete exclusively inside the overflow menu on existing notes and triggers Back cleanly', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onCancel = vi.fn();
    const confirmSpy = vi.spyOn(window, 'confirm');

    render(<EditorView existingNoteId="existing-1" onSaved={onSaved} onCancel={onCancel} />);

    // Delete is hidden until overflow menu is opened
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
});

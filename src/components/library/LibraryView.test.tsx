import { Profiler } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Note } from '../../lib/types';
import { emitNoteSyncStatus, resetNoteSyncStatus } from '../../lib/noteSyncStatus';

const useNotesMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/hooks', () => ({ useNotes: useNotesMock }));

import { LibraryView } from './LibraryView';
import { AppShell } from '../layout/AppShell';
import { ThemeProvider } from '../theme-provider';

const makeNote = (over: Partial<Note> = {}): Note => ({
  docId: 'n1',
  userId: 'u1',
  title: 'Walking by Faith',
  preacher: 'Pastor Bob',
  sermonDate: new Date(2026, 2, 15), // March 2026
  verses: ['Hebrews 11:1', 'Romans 8:28'],
  tags: ['faith', 'hebrews'],
  seriesTitle: 'Faith Series',
  content: '<p>Notes here</p>',
  isPublic: false,
  heartCount: 0,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 15),
  ...over,
});

describe('LibraryView (Notes)', () => {
  let removeNote: ReturnType<typeof vi.fn>;
  let updateNote: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetNoteSyncStatus();
    removeNote = vi.fn().mockResolvedValue(undefined);
    updateNote = vi.fn().mockResolvedValue(undefined);
    useNotesMock.mockReturnValue({
      notes: [
        makeNote({
          docId: 'n1',
          title: 'Walking by Faith',
          preacher: 'Pastor Bob',
          seriesTitle: 'Faith Series',
          verses: ['Hebrews 11:1', 'Isaiah 40:28-31'],
          sermonDate: new Date(2026, 2, 15),
          tags: ['faith'],
          isPublic: true,
        }),
        makeNote({
          docId: 'n2',
          title: 'Grace Abounds',
          preacher: 'Pastor Alice',
          seriesTitle: '',
          verses: ['Ephesians 2:8'],
          sermonDate: new Date(2026, 1, 10),
          tags: ['grace'],
          isPublic: false,
        }),
      ],
      loading: false,
      removeNote,
      updateNote,
    });
  });

  it('renders spinner while loading', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: true, removeNote, updateNote });
    const { container } = render(<LibraryView onOpenNote={vi.fn()} />);
    expect(container.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('renders empty state when user has no notes', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: false, removeNote, updateNote });
    render(<LibraryView onOpenNote={vi.fn()} />);
    expect(screen.getByText('No Notes Yet')).toBeInTheDocument();
  });

  it('shows Notes heading, Public/Private labels, and opens read view on tap', async () => {
    const user = userEvent.setup();
    const onOpenNote = vi.fn();
    render(<LibraryView onOpenNote={onOpenNote} />);

    expect(screen.getByRole('heading', { name: 'Notes' })).toBeInTheDocument();
    expect(screen.getByText('2 notes')).toBeInTheDocument();
    expect(screen.getByText('Public')).toBeInTheDocument();
    expect(screen.getByText('Private')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select' })).not.toBeInTheDocument();

    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings.indexOf('March 2026')).toBeLessThan(headings.indexOf('February 2026'));

    await user.click(screen.getByText('Walking by Faith'));
    expect(onOpenNote).toHaveBeenCalledWith('n1');
  });

  it('searches passage text (e.g. "Isaiah 40"), title, preacher, tag, series, and renders no-results empty state', async () => {
    const user = userEvent.setup();
    render(<LibraryView onOpenNote={vi.fn()} />);
    const search = screen.getByPlaceholderText(/Search title, passage, preacher, series, tags/i);

    await user.type(search, 'Isaiah 40');
    expect(screen.getByText('1 note')).toBeInTheDocument();
    expect(screen.getByText('Walking by Faith')).toBeInTheDocument();
    expect(screen.queryByText('Grace Abounds')).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'alice');
    expect(screen.getByText('Grace Abounds')).toBeInTheDocument();
    expect(screen.queryByText('Walking by Faith')).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'nonexistent-xyz');
    expect(screen.getByText(/No notes match/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Clear search/i }));
    expect(screen.getByText('2 notes')).toBeInTheDocument();
  });

  it('uses Standalone vocabulary everywhere when grouping by series or preacher', async () => {
    const user = userEvent.setup();
    render(<LibraryView onOpenNote={vi.fn()} />);
    const select = screen.getByRole('combobox', { name: /Group notes by/i });

    await user.selectOptions(select, 'series');
    expect(screen.getByRole('heading', { name: 'Faith Series' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Standalone' })).toBeInTheDocument();
    expect(screen.queryByText('Uncategorized')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Faith Series 1$/i }));
    expect(screen.queryByText('Walking by Faith')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Faith Series 1$/i }));
    expect(screen.getByText('Walking by Faith')).toBeInTheDocument();

    await user.selectOptions(select, 'preacher');
    expect(screen.getByRole('heading', { name: 'Pastor Alice' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pastor Bob' })).toBeInTheDocument();
  });

  it('supports bulk add tag, bulk set series, and confirmed bulk delete in advanced mode', async () => {
    const user = userEvent.setup();
    const onOpenNote = vi.fn();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<LibraryView onOpenNote={onOpenNote} advancedViews={true} />);

    await user.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getByText('0 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete Selected/i })).toBeDisabled();

    await user.click(screen.getByText('Walking by Faith'));
    expect(onOpenNote).not.toHaveBeenCalled();
    expect(screen.getByText('1 selected')).toBeInTheDocument();

    // Bulk add tag
    await user.type(screen.getByLabelText('Bulk add tag'), 'sunday');
    await user.click(screen.getByRole('button', { name: 'Add Tag' }));
    expect(updateNote).toHaveBeenCalledWith('n1', { tags: ['faith', 'sunday'] });

    // Bulk set series
    await user.type(screen.getByLabelText('Bulk set series'), 'New Series');
    await user.click(screen.getByRole('button', { name: 'Set Series' }));
    expect(updateNote).toHaveBeenCalledWith('n1', { seriesTitle: 'New Series' });

    // Select all & bulk delete
    await user.click(screen.getByRole('button', { name: /Select All/i }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Delete Selected/i }));

    expect(confirmSpy).toHaveBeenCalledWith('Are you sure you want to delete 2 notes?');
    expect(removeNote).toHaveBeenCalledTimes(2);
  });

  it('preserves NoteCard DOM nodes across re-renders so mid-tap updates never drop clicks', () => {
    const firstOnOpen = vi.fn();
    const { rerender } = render(<LibraryView onOpenNote={firstOnOpen} />);

    const cardBefore = screen.getByText('Walking by Faith').closest('[role="button"]');
    expect(cardBefore).not.toBeNull();

    // Parent re-render with fresh callback + advancedViews toggle must keep exact same DOM node
    rerender(<LibraryView onOpenNote={vi.fn()} advancedViews={true} />);
    const cardAfter = screen.getByText('Walking by Faith').closest('[role="button"]');
    expect(cardAfter).toBe(cardBefore);
  });

  it.each([
    { width: 375, height: 667 },
    { width: 390, height: 844 },
  ])(
    'at phone width $width×$height inside AppShell: has no blocking overlays/pointer-events-none and keeps both note cards and other tabs tappable',
    async ({ width, height }) => {
      const origW = window.innerWidth;
      const origH = window.innerHeight;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
      try {
        const user = userEvent.setup();
        const setActiveTab = vi.fn();
        const onOpenNote = vi.fn();
        const { container } = render(
          <ThemeProvider>
            <AppShell activeTab="home" setActiveTab={setActiveTab}>
              <LibraryView onOpenNote={onOpenNote} />
            </AppShell>
          </ThemeProvider>,
        );

        // No stuck loading spinner or full-screen overlay covering main/nav
        expect(container.querySelector('.animate-spin')).toBeNull();
        expect(container.querySelector('.inset-0')).toBeNull();

        // Mobile bottom nav is mounted, above main (z-50), and NOT pointer-events-none
        const mobileNav = screen.getByRole('navigation', { name: 'Mobile navigation' });
        expect(mobileNav.className).toContain('z-50');
        expect(mobileNav.className).not.toContain('pointer-events-none');

        // Note cards and mobile bottom tabs both respond cleanly to taps
        await user.click(screen.getByText('Walking by Faith'));
        expect(onOpenNote).toHaveBeenCalledWith('n1');

        await user.click(screen.getAllByRole('button', { name: /Today/i })[1]);
        expect(setActiveTab).toHaveBeenCalledWith('plan');

        await user.click(screen.getAllByRole('button', { name: /Community/i })[1]);
        expect(setActiveTab).toHaveBeenCalledWith('community');
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: origW });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: origH });
      }
    },
  );

  it('refutes AppShell/LibraryView render loop from emitNoteSyncStatus and verifies search-focus isKeyboardVisible behavior', async () => {
    const setActiveTab = vi.fn();
    const onOpenNote = vi.fn();
    const onLibraryRender = vi.fn();

    render(
      <ThemeProvider>
        <AppShell activeTab="home" setActiveTab={setActiveTab}>
          <Profiler id="library" onRender={onLibraryRender}>
            <LibraryView onOpenNote={onOpenNote} />
          </Profiler>
        </AppShell>
      </ThemeProvider>,
    );
    const rendersBeforeSync = onLibraryRender.mock.calls.length;

    // Repeated pending/synced sync status emissions must NOT re-render AppShell or LibraryView
    act(() => {
      emitNoteSyncStatus({ hasPendingWrites: true });
      emitNoteSyncStatus({ hasPendingWrites: true }); // idempotent repeat
      emitNoteSyncStatus({ hasPendingWrites: false });
      emitNoteSyncStatus({ hasPendingWrites: true });
      emitNoteSyncStatus({ hasPendingWrites: false });
    });
    expect(onLibraryRender.mock.calls.length).toBe(rendersBeforeSync);

    // Focusing Notes Search input triggers isKeyboardVisible -> hides bottom nav (opacity-0 + pointer-events-none),
    // never blocks note cards inside <main>, and blurring restores bottom nav cleanly
    const mobileNav = screen.getByRole('navigation', { name: 'Mobile navigation' });
    const searchInput = screen.getByLabelText('Search notes');
    act(() => {
      searchInput.focus();
      fireEvent.focusIn(searchInput);
    });
    expect(mobileNav.className).toContain('opacity-0');
    expect(mobileNav.className).toContain('pointer-events-none');

    // Note cards remain clickable even while isKeyboardVisible is true
    fireEvent.click(screen.getByText('Walking by Faith'));
    expect(onOpenNote).toHaveBeenCalledWith('n1');

    // Blurring search input restores bottom nav after 100ms timeout
    searchInput.blur();
    fireEvent.focusOut(searchInput);
    await waitFor(() => {
      expect(mobileNav.className).toContain('opacity-100');
      expect(mobileNav.className).not.toContain('pointer-events-none');
    });
  });
});

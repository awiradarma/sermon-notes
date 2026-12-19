import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Note } from '../../lib/types';

const useNotesMock = vi.hoisted(() => vi.fn());
const fetchBibleTextMock = vi.hoisted(() => vi.fn());

vi.mock('../../lib/hooks', () => ({
  useNotes: useNotesMock,
}));

vi.mock('../../lib/bibleApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/bibleApi')>();
  return {
    ...actual,
    fetchBibleText: fetchBibleTextMock,
    reportFums: vi.fn(),
  };
});

import { NoteReadView } from './NoteReadView';

const legacyNote: Note = {
  docId: 'old-note-1',
  userId: 'u1',
  title: 'Comfort My People',
  preacher: 'Pastor Mark',
  sermonDate: new Date(2026, 2, 1),
  seriesTitle: 'Isaiah',
  verses: ['Isaiah 40-41:20'],
  scriptureContent: '<p>Legacy stored WEB passage text</p>',
  bibleVersion: '9879dbb7cfe39e4d-01', // legacy WEB ID
  content: '<p>God comforts His people.</p>',
  tags: ['isaiah'],
  isPublic: false,
  heartCount: 0,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 1),
};

describe('NoteReadView stored translation handling', () => {
  beforeEach(() => {
    localStorage.clear();
    useNotesMock.mockReturnValue({ notes: [legacyNote], loading: false });
    fetchBibleTextMock.mockReset();
  });

  it('re-fetches an old note stored in WEB when the user prefers ESV and shows ESV + copyright', async () => {
    const user = userEvent.setup();
    fetchBibleTextMock.mockResolvedValueOnce({
      ref: 'Isaiah 40-41:20',
      version: 'ESV',
      html: '<p>Comfort, comfort my people, says your God.</p>',
      copyright: 'Scripture quotations are from the ESV® Bible.',
      copyrightUrl: 'https://www.esv.org',
    });

    render(
      <NoteReadView
        noteId="old-note-1"
        preferredBibleId="ESV"
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

    // Initially clearly labeled as stored WEB version before expanding
    expect(screen.getByText(/Scripture Reference \(WEB · saved\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Scripture Reference/i }));

    await waitFor(() => {
      expect(fetchBibleTextMock).toHaveBeenCalledWith('Isaiah 40-41:20', { version: 'ESV' });
      expect(screen.getByText('Comfort, comfort my people, says your God.')).toBeInTheDocument();
      expect(screen.getByText(/Scripture Reference \(ESV\)/i)).toBeInTheDocument();
      expect(screen.getByTestId('scripture-copyright-footer')).toBeInTheDocument();
    });
  });

  it('falls back to stored WEB text clearly labeled as saved when re-fetch is unavailable', async () => {
    const user = userEvent.setup();
    fetchBibleTextMock.mockResolvedValueOnce(null);

    render(
      <NoteReadView
        noteId="old-note-1"
        preferredBibleId="ESV"
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Scripture Reference/i }));

    await waitFor(() => {
      expect(screen.getByText('Legacy stored WEB passage text')).toBeInTheDocument();
      expect(screen.getByText(/Scripture Reference \(WEB · saved\)/i)).toBeInTheDocument();
    });
  });
});

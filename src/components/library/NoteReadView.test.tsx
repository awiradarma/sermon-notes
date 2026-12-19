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

const makeNote = (overrides: Partial<Note> = {}): Note => ({
  docId: 'note-1',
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
  ...overrides,
});

describe('NoteReadView Scripture Reference panel (bug fix + test matrix)', () => {
  beforeEach(() => {
    localStorage.clear();
    fetchBibleTextMock.mockReset();
  });

  it('never hangs on async network fetches (regression for v1.8.1 effect cleanup bug)', async () => {
    const user = userEvent.setup();
    const note = makeNote({
      docId: 'day-1-note',
      title: 'Day 1 — Genesis 1 · Matthew 1',
      verses: ['Genesis 1', 'Matthew 1'],
      scriptureContent: null,
      bibleVersion: 'ESV',
    });
    useNotesMock.mockReturnValue({ notes: [note], loading: false });

    // Simulate real async latency (setTimeout) that previously triggered React cleanup cancellation
    fetchBibleTextMock.mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                ref: 'Genesis 1; Matthew 1',
                version: 'ESV',
                html: '<p>In the beginning, God created the heavens and the earth.</p>',
                copyright: 'Scripture quotations are from the ESV® Bible.',
                copyrightUrl: 'https://www.esv.org',
              }),
            25,
          ),
        ),
    );

    render(
      <NoteReadView
        noteId="day-1-note"
        preferredBibleId="ESV"
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Scripture Reference/i }));
    expect(screen.getByText(/Loading scripture/i)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.queryByText(/Loading scripture/i)).not.toBeInTheDocument();
      expect(
        screen.getByText('In the beginning, God created the heavens and the earth.'),
      ).toBeInTheDocument();
      expect(screen.getByTestId('scripture-copyright-footer')).toBeInTheDocument();
    });
  });

  const matrixCases: Array<{
    label: string;
    verses: string[];
    storedVersion: string | null;
    storedContent: string | null;
    preferred: 'ESV' | 'WEB' | 'ASV' | 'KJV';
  }> = [
    {
      label: 'single verse (Prov 4:23) — ESV',
      verses: ['Prov 4:23'],
      storedVersion: null,
      storedContent: null,
      preferred: 'ESV',
    },
    {
      label: 'verse range (Luke 1:57-80) — legacy ASV saved -> ESV',
      verses: ['Luke 1:57-80'],
      storedVersion: '06125adad2d5898a-01',
      storedContent: '<p>Saved ASV Luke 1:57-80</p>',
      preferred: 'ESV',
    },
    {
      label: 'verse range (Phil 2:3-11) — legacy WEB saved -> KJV',
      verses: ['Phil 2:3-11'],
      storedVersion: '9879dbb7cfe39e4d-01',
      storedContent: '<p>Saved WEB Phil 2:3-11</p>',
      preferred: 'KJV',
    },
    {
      label: 'single chapter (Jer 39) — ESV',
      verses: ['Jer 39'],
      storedVersion: 'ESV',
      storedContent: null,
      preferred: 'ESV',
    },
    {
      label: 'multi-chapter (Isa 28-31) — ESV',
      verses: ['Isa 28-31'],
      storedVersion: null,
      storedContent: null,
      preferred: 'ESV',
    },
    {
      label: 'multi-chapter (Isa 38-39) — legacy ASV saved -> ESV',
      verses: ['Isa 38-39'],
      storedVersion: '06125adad2d5898a-01',
      storedContent: '<p>Saved ASV Isa 38-39</p>',
      preferred: 'ESV',
    },
    {
      label: 'multi-chapter mixed range (Isa 40-41:20) — legacy WEB saved -> ESV',
      verses: ['Isa 40-41:20'],
      storedVersion: '9879dbb7cfe39e4d-01',
      storedContent: '<p>Saved WEB Isa 40-41:20</p>',
      preferred: 'ESV',
    },
    {
      label: 'multi-chapter (Isa 49-50) — ESV',
      verses: ['Isa 49-50'],
      storedVersion: null,
      storedContent: null,
      preferred: 'ESV',
    },
    {
      label: 'multi-chapter (Isa 63-64) — legacy KJV saved -> WEB',
      verses: ['Isa 63-64'],
      storedVersion: 'de4e12af7f28f599-01',
      storedContent: '<p>Saved KJV Isa 63-64</p>',
      preferred: 'WEB',
    },
  ];

  it.each(matrixCases)(
    'loads Scripture Reference cleanly across matrix: $label',
    async ({ verses, storedVersion, storedContent, preferred }) => {
      const user = userEvent.setup();
      const note = makeNote({
        docId: `matrix-${verses.join('-')}`,
        verses,
        bibleVersion: storedVersion,
        scriptureContent: storedContent,
      });
      useNotesMock.mockReturnValue({ notes: [note], loading: false });

      fetchBibleTextMock.mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  ref: verses.join('; '),
                  version: preferred,
                  html: `<p>Loaded ${preferred}: ${verses.join('; ')}</p>`,
                  copyright: `${preferred} Copyright`,
                  ...(preferred === 'ESV' ? { copyrightUrl: 'https://www.esv.org' } : {}),
                }),
              10,
            ),
          ),
      );

      render(
        <NoteReadView
          noteId={note.docId!}
          preferredBibleId={preferred}
          onBack={vi.fn()}
          onEdit={vi.fn()}
        />,
      );

      await user.click(screen.getByRole('button', { name: /Scripture Reference/i }));

      await waitFor(() => {
        expect(fetchBibleTextMock).toHaveBeenCalledWith(verses.join('; '), { version: preferred });
        expect(screen.queryByText(/Loading scripture/i)).not.toBeInTheDocument();
        expect(screen.getByText(`Loaded ${preferred}: ${verses.join('; ')}`)).toBeInTheDocument();
        expect(
          screen.getByText(new RegExp(`Scripture Reference \\(${preferred}\\)`, 'i')),
        ).toBeInTheDocument();
      });
    },
  );

  it('shows error state + Retry button when upstream fails/times out on a note without stored text', async () => {
    const user = userEvent.setup();
    const note = makeNote({
      docId: 'fail-note',
      verses: ['Prov 4:23'],
      scriptureContent: null,
      bibleVersion: null,
    });
    useNotesMock.mockReturnValue({ notes: [note], loading: false });

    fetchBibleTextMock.mockResolvedValueOnce(null).mockResolvedValueOnce({
      ref: 'Proverbs 4:23',
      version: 'ESV',
      html: '<p>Keep your heart with all vigilance.</p>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });

    render(
      <NoteReadView
        noteId="fail-note"
        preferredBibleId="ESV"
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Scripture Reference/i }));

    await waitFor(() => {
      expect(screen.getByTestId('scripture-load-error')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Retry/i }));

    await waitFor(() => {
      expect(screen.getByText('Keep your heart with all vigilance.')).toBeInTheDocument();
    });
  });

  it('falls back to stored WEB text clearly labeled as saved when re-fetch is unavailable', async () => {
    const user = userEvent.setup();
    const note = makeNote();
    useNotesMock.mockReturnValue({ notes: [note], loading: false });
    fetchBibleTextMock.mockResolvedValueOnce(null);

    render(
      <NoteReadView
        noteId="note-1"
        preferredBibleId="ESV"
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Scripture Reference/i }));

    await waitFor(() => {
      expect(screen.getByText('Legacy stored WEB passage text')).toBeInTheDocument();
      expect(screen.getByText(/Scripture Reference \(WEB · saved\)/i)).toBeInTheDocument();
      expect(screen.getByTestId('scripture-stored-fallback-notice')).toBeInTheDocument();
    });
  });

  it('re-fetches automatically when preferred translation changes while Scripture panel is open', async () => {
    const user = userEvent.setup();
    const note = makeNote({
      docId: 'switch-note',
      verses: ['Jer 39'],
      scriptureContent: null,
      bibleVersion: null,
    });
    useNotesMock.mockReturnValue({ notes: [note], loading: false });

    fetchBibleTextMock
      .mockResolvedValueOnce({
        ref: 'Jeremiah 39',
        version: 'ESV',
        html: '<p>ESV Jeremiah 39</p>',
        copyright: 'ESV Copyright',
        copyrightUrl: 'https://www.esv.org',
      })
      .mockResolvedValueOnce({
        ref: 'Jeremiah 39',
        version: 'KJV',
        html: '<p>KJV Jeremiah 39</p>',
        copyright: 'KJV Public Domain',
      });

    const { rerender } = render(
      <NoteReadView
        noteId="switch-note"
        preferredBibleId="ESV"
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Scripture Reference/i }));
    await waitFor(() => expect(screen.getByText('ESV Jeremiah 39')).toBeInTheDocument());

    rerender(
      <NoteReadView
        noteId="switch-note"
        preferredBibleId="KJV"
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(fetchBibleTextMock).toHaveBeenCalledWith('Jer 39', { version: 'KJV' });
      expect(screen.getByText('KJV Jeremiah 39')).toBeInTheDocument();
    });
  });
});

import { useMemo } from 'react';
import type { Note } from '../../lib/types';
import { BIBLE_BOOK_META } from '../../lib/bibleBooks';
import { computeCanonCoverage, type ReadingPlan } from '../../lib/readingPlan';
import {
  GRAPH_COLORS,
  canonBookColor,
  extractBookName,
  isPlanReflectionNote,
} from './graphLayouts';

export interface CanonBookSelection {
  bookName: string;
  shortName: string;
  osis: string;
  notes: Note[];
  coveredChapters: number;
  totalChapters: number;
  percent: number;
}

interface NotesCanonViewProps {
  notes: Note[];
  plan: ReadingPlan;
  completedDays: number[];
  planOverlay: boolean;
  selectedBookId: string | null;
  searchQuery?: string;
  onSelectBook: (selection: CanonBookSelection) => void;
}

export function NotesCanonView({
  notes,
  plan,
  completedDays,
  planOverlay,
  selectedBookId,
  searchQuery = '',
  onSelectBook,
}: NotesCanonViewProps) {
  const query = searchQuery.trim().toLowerCase();

  const coverage = useMemo(
    () => computeCanonCoverage(notes, plan, completedDays),
    [notes, plan, completedDays],
  );

  const coverageByBook = useMemo(
    () => new Map(coverage.books.map((b) => [b.book.toLowerCase(), b])),
    [coverage.books],
  );

  const notesByBook = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const note of notes) {
      const books = new Set((note.verses || []).map(extractBookName).filter(Boolean));
      for (const b of books) {
        const key = b.toLowerCase();
        const list = map.get(key) || [];
        list.push(note);
        map.set(key, list);
      }
    }
    // Sort each book's notes newest-first
    for (const list of map.values()) {
      list.sort((a, b) => b.sermonDate.getTime() - a.sermonDate.getTime());
    }
    return map;
  }, [notes]);

  const planChaptersByBook = useMemo(() => {
    const map = new Map<string, number>();
    for (const dayNum of completedDays) {
      const entry = plan.days[dayNum - 1];
      if (!entry) continue;
      for (const r of entry.readings) {
        const key = r.book.toLowerCase();
        map.set(key, (map.get(key) || 0) + (r.chapterEnd - r.chapterStart + 1));
      }
    }
    return map;
  }, [completedDays, plan.days]);

  const booksWithData = useMemo(() => {
    return BIBLE_BOOK_META.map((meta) => {
      const key = meta.name.toLowerCase();
      const cov = coverageByBook.get(key);
      const bookNotes = notesByBook.get(key) || [];
      const planReflections = bookNotes.filter(isPlanReflectionNote).length;
      const planCompleted = (planChaptersByBook.get(key) || 0) > 0;
      const matchesSearch =
        !query ||
        meta.name.toLowerCase().includes(query) ||
        meta.shortName.toLowerCase().includes(query) ||
        bookNotes.some(
          (n) =>
            n.title.toLowerCase().includes(query) ||
            (n.seriesTitle?.toLowerCase().includes(query) ?? false) ||
            (n.tags || []).some((t) => t.toLowerCase().includes(query)),
        );

      return {
        meta,
        bookNotes,
        planReflections,
        hasPlanActivity: planReflections > 0 || planCompleted,
        coveredChapters: cov?.coveredChapters ?? 0,
        percent: cov?.percent ?? 0,
        matchesSearch,
      };
    });
  }, [coverageByBook, notesByBook, planChaptersByBook, query]);

  const otBooks = booksWithData.filter((b) => b.meta.testament === 'OT');
  const ntBooks = booksWithData.filter((b) => b.meta.testament === 'NT');

  const renderSection = (title: string, items: typeof booksWithData) => (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
          {title}
        </h3>
        <span className="text-xs text-muted-foreground">
          {items.filter((i) => i.bookNotes.length > 0).length} of {items.length} books with notes
        </span>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-6 md:grid-cols-10 xl:grid-cols-[repeat(13,minmax(0,1fr))] gap-2">
        {items.map(({ meta, bookNotes, planReflections, hasPlanActivity, coveredChapters, percent, matchesSearch }) => {
          const isSelected = selectedBookId === `verse_${meta.name}`;
          const color = canonBookColor(percent);
          const count = bookNotes.length;
          // Calm visual node dot sized by note count (8px .. 18px)
          const dotSize = count > 0 ? Math.min(18, 9 + Math.round(Math.sqrt(count) * 2.8)) : 7;

          return (
            <button
              key={meta.osis}
              type="button"
              onClick={() =>
                onSelectBook({
                  bookName: meta.name,
                  shortName: meta.shortName,
                  osis: meta.osis,
                  notes: bookNotes,
                  coveredChapters,
                  totalChapters: meta.chapters,
                  percent,
                })
              }
              title={`${meta.name}: ${count} ${count === 1 ? 'note' : 'notes'} · ${coveredChapters}/${meta.chapters} chapters (${percent}%)`}
              aria-label={`${meta.name}, ${count} ${count === 1 ? 'note' : 'notes'}, ${coveredChapters} of ${meta.chapters} chapters covered`}
              className={`relative rounded-xl border p-2.5 text-left transition-all flex flex-col justify-between min-h-[76px] ${
                isSelected
                  ? 'border-primary ring-2 ring-primary/30 bg-primary/5 shadow-md'
                  : planOverlay && hasPlanActivity
                    ? 'border-teal-500/60 bg-teal-500/5 hover:border-teal-500'
                    : count > 0
                      ? 'border-border bg-card hover:border-primary/50 hover:shadow-sm'
                      : 'border-border/70 bg-muted/25 hover:bg-muted/50'
              } ${!matchesSearch ? 'opacity-20' : ''}`}
            >
              {/* Top row: visual coverage/sized node dot + note count badge */}
              <div className="flex items-center justify-between gap-1 w-full">
                <span
                  style={{
                    width: `${dotSize}px`,
                    height: `${dotSize}px`,
                    backgroundColor: color,
                  }}
                  className="rounded-full shrink-0 transition-transform"
                />
                {count > 0 && (
                  <span
                    style={{
                      backgroundColor:
                        planOverlay && planReflections > 0 && planReflections === count
                          ? GRAPH_COLORS.planNote
                          : GRAPH_COLORS.note,
                    }}
                    className="text-[10px] font-bold text-white px-1.5 py-0.5 rounded-full leading-none shrink-0"
                  >
                    {count}
                  </span>
                )}
              </div>

              {/* Bottom row: clean book label + compact chapter coverage */}
              <div className="mt-2 min-w-0">
                <p className="text-xs font-bold text-foreground truncate leading-tight">
                  {meta.shortName}
                </p>
                <div className="flex items-center justify-between gap-1 mt-0.5">
                  <span className="text-[10px] text-muted-foreground">
                    {coveredChapters}/{meta.chapters}
                  </span>
                  {planOverlay && hasPlanActivity && (
                    <span
                      title="Reading Plan activity"
                      style={{ backgroundColor: GRAPH_COLORS.planNote }}
                      className="w-2 h-2 rounded-full shrink-0"
                    />
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );

  return (
    <div
      data-testid="notes-canon-view"
      className="flex-1 min-h-0 w-full h-full overflow-y-auto bg-background px-3 py-4 sm:px-5 lg:px-8 pb-20"
    >
      <div className="max-w-[1600px] mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            Chapters you&apos;ve covered across your sermon notes and completed reading plan days. Tap any book for full name &amp; notes ·{' '}
            <strong className="text-foreground">
              {coverage.coveredChapters.toLocaleString()} / {coverage.totalChapters.toLocaleString()} ch ({coverage.percent}%)
            </strong>
          </span>
        </div>

        {renderSection('Old Testament (39 Books)', otBooks)}
        {renderSection('New Testament (27 Books)', ntBooks)}
      </div>
    </div>
  );
}

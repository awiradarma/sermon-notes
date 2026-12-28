import { memo, useState, useMemo, useCallback } from 'react';
import { useNotes } from '../../lib/hooks';
import { doesDraftDifferFromNote, listEditorDrafts } from '../../lib/draftStorage';
import type { Note } from '../../lib/types';
import {
  Calendar,
  User,
  FolderOpen,
  Globe,
  Lock,
  CheckSquare,
  Square,
  Trash2,
  CheckCircle2,
  ChevronUp,
  ChevronDown,
  Tag,
  SearchX,
  Smartphone,
} from 'lucide-react';
import { getGroupTheme } from '../../lib/theme';

interface NoteCardProps {
  note: Note;
  isSelected: boolean;
  isPendingSync: boolean;
  hasUnsavedDraft: boolean;
  effectiveSelectionMode: boolean;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
}

const NoteCard = memo(function NoteCard({
  note,
  isSelected,
  isPendingSync,
  hasUnsavedDraft,
  effectiveSelectionMode,
  onSelect,
  onOpen,
}: NoteCardProps) {
  const docId = note.docId!;
  const handleActivate = () => {
    if (effectiveSelectionMode) onSelect(docId);
    else onOpen(docId);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleActivate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleActivate();
        }
      }}
      className={`bg-card border rounded-xl p-5 shadow-sm transition-all cursor-pointer flex flex-col gap-3 group relative overflow-hidden text-left ${
        isSelected
          ? 'border-primary ring-1 ring-primary'
          : 'border-border hover:shadow-md hover:border-primary/50'
      }`}
    >
      {effectiveSelectionMode && (
        <div className="absolute top-3 right-3 z-10">
          {isSelected ? (
            <CheckCircle2 className="w-5 h-5 text-primary fill-primary-foreground" />
          ) : (
            <Square className="w-5 h-5 text-muted-foreground opacity-50" />
          )}
        </div>
      )}

      <div className="flex justify-between items-start gap-2">
        <h3 className="font-bold text-lg text-foreground line-clamp-2 leading-tight group-hover:text-primary transition-colors">
          {note.title}
        </h3>
        {!effectiveSelectionMode && (
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            {isPendingSync ? (
              <span
                data-testid="note-pending-sync-badge"
                title="Saved on this phone — will sync when online"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-500/15 px-2 py-0.5 rounded-full shrink-0"
              >
                <Smartphone className="w-3 h-3" /> Saved on this phone
              </span>
            ) : hasUnsavedDraft ? (
              <span
                data-testid="note-unsaved-draft-badge"
                title="Unsaved local draft on this phone differs from synced note"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-500/15 px-2 py-0.5 rounded-full shrink-0"
              >
                <Smartphone className="w-3 h-3" /> Unsaved changes
              </span>
            ) : null}
            {note.isPublic ? (
              <span
                title="Public — visible in Community"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary bg-primary/10 px-2 py-0.5 rounded-full shrink-0"
              >
                <Globe className="w-3 h-3" /> Public
              </span>
            ) : (
              <span
                title="Private — only visible to you"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted-foreground bg-muted px-2 py-0.5 rounded-full shrink-0"
              >
                <Lock className="w-3 h-3" /> Private
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground font-medium">
        <span className="flex items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5" /> {note.sermonDate.toLocaleDateString('default')}
        </span>
        {note.preacher && (
          <span className="flex items-center gap-1.5">
            <User className="w-3.5 h-3.5" /> {note.preacher}
          </span>
        )}
        <span className="flex items-center gap-1.5">
          <FolderOpen className="w-3.5 h-3.5" /> {note.seriesTitle?.trim() || 'Standalone'}
        </span>
      </div>

      {(note.verses.length > 0 || note.tags.length > 0) && (
        <div className="flex flex-wrap gap-1.5 mt-auto pt-2">
          {note.verses.slice(0, 3).map((v) => (
            <span
              key={v}
              className="px-2 py-0.5 bg-secondary text-secondary-foreground rounded text-[10px] uppercase font-bold tracking-wider"
            >
              {v}
            </span>
          ))}
          {note.tags.map((t) => (
            <span
              key={t}
              className="px-2 py-0.5 text-primary bg-primary/5 rounded-full text-[10px] font-semibold"
            >
              #{t}
            </span>
          ))}
        </div>
      )}
    </div>
  );
});

export function LibraryView({
  onOpenNote,
  onEditNote,
  advancedViews = false,
}: {
  onOpenNote?: (noteId: string) => void;
  onEditNote?: (noteId: string) => void;
  advancedViews?: boolean;
}) {
  const { notes, loading, removeNote, updateNote, pendingNoteIds } = useNotes();
  const [filter, setFilter] = useState('');
  const [groupBy, setGroupBy] = useState<'month' | 'series' | 'preacher'>('month');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  // Selection State (only used in advancedViews mode)
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [bulkSeriesInput, setBulkSeriesInput] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const handleOpen = useCallback(
    (noteId: string) => {
      if (onOpenNote) onOpenNote(noteId);
      else if (onEditNote) onEditNote(noteId);
    },
    [onOpenNote, onEditNote],
  );

  // Detect any existing notes that have a differing unsaved local draft on this phone (labeling only; never auto-deletes)
  const unsavedDraftNoteIds = useMemo(() => {
    const result = new Set<string>();
    const uid = notes[0]?.userId;
    if (!uid) return result;
    const drafts = listEditorDrafts(uid);
    if (drafts.length === 0) return result;
    const byId = new Map<string, Note>();
    for (const n of notes) {
      if (n.docId) byId.set(n.docId, n);
    }
    for (const draft of drafts) {
      const synced = byId.get(draft.noteId);
      if (synced && doesDraftDifferFromNote(draft, synced)) {
        result.add(draft.noteId);
      }
    }
    return result;
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term) return notes;
    return notes.filter(
      (n) =>
        n.title.toLowerCase().includes(term) ||
        (n.preacher || '').toLowerCase().includes(term) ||
        (n.verses || []).some((v) => v.toLowerCase().includes(term)) ||
        (n.tags || []).some((t) => t.toLowerCase().includes(term)) ||
        Boolean(n.seriesTitle && n.seriesTitle.toLowerCase().includes(term)),
    );
  }, [notes, filter]);

  const groupedNotes = useMemo(() => {
    const map = new Map<string, Note[]>();
    filteredNotes.forEach((n) => {
      let g = 'Standalone';
      if (groupBy === 'month') {
        const d = n.sermonDate;
        g = d.toLocaleString('default', { month: 'long', year: 'numeric' });
      } else if (groupBy === 'series') {
        g = n.seriesTitle?.trim() || 'Standalone';
      } else if (groupBy === 'preacher') {
        g = n.preacher?.trim() || 'Standalone';
      }
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(n);
    });

    return Array.from(map.entries())
      .map(([groupTitle, items]) => ({ groupTitle, items }))
      .sort((a, b) => {
        if (groupBy === 'month') {
          return b.items[0].sermonDate.getTime() - a.items[0].sermonDate.getTime();
        }
        if (a.groupTitle === 'Standalone') return 1;
        if (b.groupTitle === 'Standalone') return -1;
        return a.groupTitle.localeCompare(b.groupTitle);
      });
  }, [groupBy, filteredNotes]);

  const toggleGroup = (groupTitle: string) => {
    const newSet = new Set(collapsedGroups);
    if (newSet.has(groupTitle)) newSet.delete(groupTitle);
    else newSet.add(groupTitle);
    setCollapsedGroups(newSet);
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === filteredNotes.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredNotes.map((n) => n.docId!)));
    }
  };

  const toggleSelectNote = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleBulkAddTag = async () => {
    const tag = bulkTagInput.trim().replace(/^#/, '');
    if (!tag || selectedIds.size === 0 || !updateNote) return;
    setBulkBusy(true);
    try {
      const selectedNotes = notes.filter((n) => n.docId && selectedIds.has(n.docId));
      for (const note of selectedNotes) {
        const existingLower = new Set((note.tags || []).map((t) => t.toLowerCase()));
        if (!existingLower.has(tag.toLowerCase())) {
          await updateNote(note.docId!, { tags: [...(note.tags || []), tag] });
        }
      }
      setBulkTagInput('');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkSetSeries = async () => {
    const series = bulkSeriesInput.trim();
    if (!series || selectedIds.size === 0 || !updateNote) return;
    setBulkBusy(true);
    try {
      for (const id of selectedIds) {
        await updateNote(id, { seriesTitle: series });
      }
      setBulkSeriesInput('');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    if (window.confirm(`Are you sure you want to delete ${selectedIds.size} notes?`)) {
      setBulkBusy(true);
      try {
        for (const id of selectedIds) {
          await removeNote(id);
        }
        setSelectedIds(new Set());
        setIsSelectionMode(false);
      } finally {
        setBulkBusy(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (notes.length === 0) {
    return (
      <div className="flex flex-col h-full items-center justify-center p-8 text-center bg-card rounded-xl mx-4 mt-8 outline outline-1 outline-border">
        <h2 className="text-2xl font-bold text-foreground mb-2">No Notes Yet</h2>
        <p className="text-muted-foreground max-w-md">
          Your notes are empty. Tap the + New button to capture your first sermon note or reflection.
        </p>
      </div>
    );
  }

  const effectiveSelectionMode = advancedViews && isSelectionMode;

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full overflow-y-auto bg-background animate-in fade-in duration-500">
      <div className="w-full max-w-[1600px] mx-auto px-4 py-4 md:px-6 md:py-6 lg:px-8">
        <div className="flex flex-col md:flex-row gap-4 justify-between items-center mb-6 bg-card p-4 rounded-xl border border-border shadow-sm">
          <div className="flex flex-col w-full">
            <h2 className="text-3xl font-bold text-foreground tracking-tight">Notes</h2>
            <p className="text-sm text-muted-foreground">
              {filteredNotes.length} {filteredNotes.length === 1 ? 'note' : 'notes'}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto">
            <input
              type="text"
              placeholder="Search title, passage, preacher, series, tags..."
              aria-label="Search notes"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="w-full sm:w-64 md:w-72 rounded-lg border border-input bg-background/50 px-4 py-2 text-sm focus:ring-2 focus:ring-primary focus:border-primary outline-none transition-all shadow-inner"
            />
            <div className="flex gap-2 w-full sm:w-auto">
              <select
                value={groupBy}
                aria-label="Group notes by"
                onChange={(e) => setGroupBy(e.target.value as 'month' | 'series' | 'preacher')}
                className="flex-1 sm:flex-none rounded-lg border border-input bg-background/50 px-3 py-2 text-sm focus:ring-primary focus:border-primary outline-none"
              >
                <option value="month">By Month</option>
                <option value="series">By Series</option>
                <option value="preacher">By Preacher</option>
              </select>
              {advancedViews && (
                <button
                  type="button"
                  onClick={() => {
                    setIsSelectionMode(!isSelectionMode);
                    setSelectedIds(new Set());
                  }}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isSelectionMode
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground hover:bg-muted/80'
                  }`}
                >
                  {isSelectionMode ? 'Cancel' : 'Select'}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Bulk Actions Bar (Advanced mode only: Tag + Series + Delete) */}
        {effectiveSelectionMode && (
          <div className="flex flex-col gap-3 bg-primary/5 border border-primary/20 p-4 rounded-xl mb-6 animate-in slide-in-from-top duration-300">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="flex items-center gap-2 text-sm font-semibold text-primary"
                >
                  {selectedIds.size === filteredNotes.length ? (
                    <CheckSquare className="w-4 h-4" />
                  ) : (
                    <Square className="w-4 h-4" />
                  )}
                  {selectedIds.size === filteredNotes.length ? 'Deselect All' : 'Select All'}
                </button>
                <span className="text-sm font-medium text-muted-foreground">
                  {selectedIds.size} selected
                </span>
              </div>
              <button
                type="button"
                onClick={handleBulkDelete}
                disabled={selectedIds.size === 0 || bulkBusy}
                className="flex items-center gap-2 bg-destructive text-destructive-foreground px-3.5 py-1.5 rounded-lg text-xs font-bold shadow-sm hover:bg-destructive/90 disabled:opacity-50 disabled:grayscale transition-all"
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete Selected
              </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-primary/15">
              <div className="flex items-center gap-1.5 flex-1">
                <Tag className="w-4 h-4 text-muted-foreground shrink-0" />
                <input
                  type="text"
                  value={bulkTagInput}
                  onChange={(e) => setBulkTagInput(e.target.value)}
                  placeholder="Add tag to selected..."
                  aria-label="Bulk add tag"
                  className="flex-1 bg-background border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary"
                />
                <button
                  type="button"
                  onClick={handleBulkAddTag}
                  disabled={selectedIds.size === 0 || !bulkTagInput.trim() || bulkBusy}
                  className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 shrink-0"
                >
                  Add Tag
                </button>
              </div>
              <div className="flex items-center gap-1.5 flex-1">
                <FolderOpen className="w-4 h-4 text-muted-foreground shrink-0" />
                <input
                  type="text"
                  value={bulkSeriesInput}
                  onChange={(e) => setBulkSeriesInput(e.target.value)}
                  placeholder="Set series for selected..."
                  aria-label="Bulk set series"
                  className="flex-1 bg-background border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary"
                />
                <button
                  type="button"
                  onClick={handleBulkSetSeries}
                  disabled={selectedIds.size === 0 || !bulkSeriesInput.trim() || bulkBusy}
                  className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 shrink-0"
                >
                  Set Series
                </button>
              </div>
            </div>
          </div>
        )}

        {/* No-results empty state */}
        {filteredNotes.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-10 text-center bg-card rounded-2xl border border-border shadow-sm my-4">
            <SearchX className="w-10 h-10 text-muted-foreground mb-3" />
            <h3 className="text-lg font-bold text-foreground mb-1">
              No notes match &ldquo;{filter.trim()}&rdquo;
            </h3>
            <p className="text-sm text-muted-foreground max-w-md mb-4">
              Try a different title, Bible passage (like &ldquo;Isaiah 40&rdquo;), preacher, series, or tag.
            </p>
            <button
              type="button"
              onClick={() => setFilter('')}
              className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-8 pb-20">
            {groupedNotes.map((group) => {
              const isCollapsed = collapsedGroups.has(group.groupTitle);
              const themeClass = getGroupTheme(group.groupTitle);

              return (
                <div
                  key={group.groupTitle}
                  className={`flex flex-col gap-4 rounded-[1.5rem] p-5 transition-colors border shadow-sm ${themeClass}`}
                >
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.groupTitle)}
                    className="flex items-center justify-between text-left group transition-all"
                  >
                    <div className="flex items-center gap-3">
                      <h3 className="text-xl font-extrabold text-foreground/90 tracking-tight">
                        {group.groupTitle}
                      </h3>
                      <span className="text-xs font-bold px-2 py-1 bg-black/5 dark:bg-white/10 text-foreground/70 rounded-full">
                        {group.items.length}
                      </span>
                    </div>
                    <div className="p-1.5 bg-black/5 dark:bg-white/10 rounded-full text-foreground/50 group-hover:bg-black/10 transition-colors">
                      {isCollapsed ? (
                        <ChevronDown className="w-5 h-5" />
                      ) : (
                        <ChevronUp className="w-5 h-5" />
                      )}
                    </div>
                  </button>

                  {!isCollapsed && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 lg:gap-5 mt-2">
                      {group.items.map((n) => (
                        <NoteCard
                          key={n.docId!}
                          note={n}
                          isSelected={selectedIds.has(n.docId!)}
                          isPendingSync={Boolean(n.docId && pendingNoteIds?.has(n.docId))}
                          hasUnsavedDraft={Boolean(n.docId && unsavedDraftNoteIds.has(n.docId))}
                          effectiveSelectionMode={effectiveSelectionMode}
                          onSelect={toggleSelectNote}
                          onOpen={handleOpen}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

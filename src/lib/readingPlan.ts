import volume1Data from './plans/two-year-volume-1.json';
import { BIBLE_BOOK_META, parseVerseChapters, TOTAL_BIBLE_CHAPTERS } from './bibleBooks';
import type { Note } from './types';

export interface PlanReading {
  book: string;
  osis: string;
  chapterStart: number;
  chapterEnd: number;
  verseStart?: number;
  verseEnd?: number;
  label: string;
}

export interface PlanDay {
  day: number;
  readings: PlanReading[];
  label?: string;
  isRestDay?: boolean;
}

export interface ReadingPlan {
  planId: string;
  title: string;
  volume: number;
  startDate: string; // default ISO YYYY-MM-DD
  source?: string;
  days: PlanDay[];
}

export const DEFAULT_PLAN_ID = 'two-year-volume-1';
export const PLAN_SERIES_TITLE = 'Two-Year Reading Plan';
export const PLAN_TAG = 'reading-plan';

const PLAN_REGISTRY: Record<string, ReadingPlan | null> = {
  'two-year-volume-1': volume1Data as ReadingPlan,
  // Volume 2 (2028) loader slot — drop JSON data here when ready (with Feb 29, 2028 rest day)
  'two-year-volume-2': null,
};

export function getReadingPlan(planId: string = DEFAULT_PLAN_ID): ReadingPlan {
  const plan = PLAN_REGISTRY[planId];
  if (plan) return plan;
  return PLAN_REGISTRY[DEFAULT_PLAN_ID]!;
}

export function listAvailablePlans(): ReadingPlan[] {
  return Object.values(PLAN_REGISTRY).filter((p): p is ReadingPlan => p !== null);
}

/**
 * Formats a local Date into YYYY-MM-DD without UTC drift.
 */
export function formatLocalIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parses an ISO YYYY-MM-DD string into a local midnight Date.
 * Returns null for invalid dates.
 */
export function parseLocalIsoDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    return null;
  }
  return dt;
}

/**
 * Computes exact whole calendar days between two YYYY-MM-DD strings using UTC
 * calendar coordinates so DST spring-forward/fall-back never shifts days by ±1.
 */
export function diffCalendarDays(startIso: string, targetIso: string): number {
  const s = parseLocalIsoDate(startIso);
  const t = parseLocalIsoDate(targetIso);
  if (!s || !t) return 0;
  const utcStart = Date.UTC(s.getFullYear(), s.getMonth(), s.getDate());
  const utcTarget = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
  return Math.round((utcTarget - utcStart) / 86_400_000);
}

/**
 * Adds N calendar days to an ISO YYYY-MM-DD string and returns YYYY-MM-DD.
 */
export function addCalendarDays(startIso: string, offsetDays: number): string {
  const s = parseLocalIsoDate(startIso);
  if (!s) return startIso;
  const utc = Date.UTC(s.getFullYear(), s.getMonth(), s.getDate() + offsetDays);
  const dt = new Date(utc);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Maps a calendar ISO date to a 1-based plan day number (clamped to [1, totalDays]).
 * Uses pure startDate arithmetic — never day-of-year (safe across leap year 2028).
 */
export function getDayForDate(
  plan: ReadingPlan,
  targetIso: string,
  startDate: string = plan.startDate,
): { day: number; rawDay: number; status: 'before-start' | 'active' | 'after-end' } {
  const totalDays = plan.days.length;
  const rawDay = diffCalendarDays(startDate, targetIso) + 1;
  if (rawDay < 1) {
    return { day: 1, rawDay, status: 'before-start' };
  }
  if (rawDay > totalDays) {
    return { day: totalDays, rawDay, status: 'after-end' };
  }
  return { day: rawDay, rawDay, status: 'active' };
}

/**
 * Maps a 1-based plan day number to its ISO calendar date YYYY-MM-DD.
 */
export function getDateForDay(
  day: number,
  startDate: string,
): string {
  return addCalendarDays(startDate, day - 1);
}

export function formatReadableDate(iso: string): string {
  const dt = parseLocalIsoDate(iso);
  if (!dt) return iso;
  return dt.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatShortDate(iso: string): string {
  const dt = parseLocalIsoDate(iso);
  if (!dt) return iso;
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

export function formatDayTag(day: number): string {
  return `day-${String(day).padStart(3, '0')}`;
}

export function isRestDay(dayEntry: PlanDay): boolean {
  return Boolean(dayEntry.isRestDay || dayEntry.readings.length === 0);
}

/**
 * Formats a PlanReading into an api.bible passageId (OSIS format):
 *  - Genesis 1            -> GEN.1
 *  - Genesis 9-10         -> GEN.9-GEN.10
 *  - Luke 1:1-38          -> LUK.1.1-LUK.1.38
 *  - Exodus 11:1-12:20    -> EXO.11.1-EXO.12.20
 */
export function toApiBiblePassageId(reading: PlanReading): string {
  const { osis, chapterStart, chapterEnd, verseStart, verseEnd } = reading;
  if (verseStart != null && verseEnd != null) {
    return `${osis}.${chapterStart}.${verseStart}-${osis}.${chapterEnd}.${verseEnd}`;
  }
  if (chapterStart === chapterEnd) {
    return `${osis}.${chapterStart}`;
  }
  return `${osis}.${chapterStart}-${osis}.${chapterEnd}`;
}

export const DEFAULT_YOUVERSION_VERSION_ID = 59; // ESV

const API_BIBLE_TO_YOUVERSION: Record<string, number> = {
  ESV: 59,                    // ESV
  KJV: 1,                     // KJV
  ASV: 12,                    // ASV
  WEB: 206,                   // WEBUS (World English Bible)
  'de4e12af7f28f599-01': 1,   // Legacy KJV ID
  '06125adad2d5898a-01': 12,  // Legacy ASV ID
  '9879dbb7cfe39e4d-01': 206, // Legacy WEB ID
};

export function resolveYouVersionId(preferredBibleId?: string | null): number {
  if (!preferredBibleId) return DEFAULT_YOUVERSION_VERSION_ID;
  const trimmed = preferredBibleId.trim();
  return (
    API_BIBLE_TO_YOUVERSION[trimmed] ??
    API_BIBLE_TO_YOUVERSION[trimmed.toUpperCase()] ??
    DEFAULT_YOUVERSION_VERSION_ID
  );
}

/**
 * External Bible.com link for a reading.
 * Maps from the user's explicit Preferred Translation where a YouVersion
 * equivalent exists, falling back to ESV (59).
 */
export function toBibleComUrl(
  reading: PlanReading,
  preferredBibleId?: string | null,
): string {
  const versionId = resolveYouVersionId(preferredBibleId);
  return `https://www.bible.com/bible/${versionId}/${reading.osis}.${reading.chapterStart}`;
}

export interface PlanStats {
  totalDays: number;
  completedCount: number;
  percentComplete: number;
  scheduledDay: number;
  scheduleStatus: 'before-start' | 'active' | 'after-end';
  currentStreak: number;
  longestStreak: number;
  daysBehind: number;
  nextUnreadDay: number | null;
  projectedFinishDate: string | null;
}

/**
 * Computes progress, streaks, catch-up state, and projected finish date.
 * - Streak counts consecutive plan days completed ending at today (or yesterday,
 *   giving grace when today isn't completed yet).
 * - Rest/catch-up days are completable; if a rest day sits between completed days
 *   and isn't checked off, it does not break the streak.
 */
export function computePlanStats(
  plan: ReadingPlan,
  completedDays: number[],
  startDate: string = plan.startDate,
  todayIso: string = formatLocalIsoDate(),
): PlanStats {
  const totalDays = plan.days.length;
  const validSet = new Set(
    completedDays.filter((d) => Number.isInteger(d) && d >= 1 && d <= totalDays),
  );
  const completedCount = validSet.size;
  const percentComplete = totalDays > 0 ? Math.round((completedCount / totalDays) * 100) : 0;

  const { day: scheduledDay, rawDay, status: scheduleStatus } = getDayForDate(
    plan,
    todayIso,
    startDate,
  );

  // Longest streak across the whole plan (rest days don't break an active run)
  let longestStreak = 0;
  let run = 0;
  for (let d = 1; d <= totalDays; d++) {
    const entry = plan.days[d - 1];
    if (validSet.has(d)) {
      run++;
      if (run > longestStreak) longestStreak = run;
    } else if (entry && isRestDay(entry)) {
      // Rest day neither increments (unless checked) nor breaks a streak
    } else {
      run = 0;
    }
  }

  // Current streak ending at today (or yesterday if today isn't completed yet)
  let currentStreak = 0;
  const anchorDay =
    scheduleStatus === 'before-start'
      ? Math.max(0, ...Array.from(validSet))
      : scheduledDay;

  if (anchorDay >= 1) {
    let cursor = anchorDay;
    // Grace for today not yet completed: step back to yesterday if cursor is today and unread
    if (scheduleStatus !== 'before-start' && !validSet.has(cursor)) {
      cursor--;
    }
    while (cursor >= 1) {
      const entry = plan.days[cursor - 1];
      if (validSet.has(cursor)) {
        currentStreak++;
        cursor--;
      } else if (entry && isRestDay(entry)) {
        cursor--;
      } else {
        break;
      }
    }
  }

  // Catch-up: unread non-rest days strictly up to today (or before today if today not done yet)
  // If user is on Day 5 and Days 1..3 are done, Day 4 is unread -> 1 day behind (nextUnread = 4).
  let daysBehind = 0;
  let nextUnreadDay: number | null = null;
  if (scheduleStatus !== 'before-start') {
    const limit = Math.min(totalDays, rawDay);
    for (let d = 1; d <= limit; d++) {
      if (!validSet.has(d)) {
        if (nextUnreadDay === null) nextUnreadDay = d;
        // Count prior days (before today) as "behind" so a fresh morning doesn't nag
        if (d < rawDay) daysBehind++;
      }
    }
  } else {
    for (let d = 1; d <= totalDays; d++) {
      if (!validSet.has(d)) {
        nextUnreadDay = d;
        break;
      }
    }
  }

  // Projected finish date at current pace
  let projectedFinishDate: string | null = null;
  if (completedCount >= totalDays) {
    projectedFinishDate = todayIso;
  } else if (completedCount > 0) {
    const elapsedDays = Math.max(1, diffCalendarDays(startDate, todayIso) + 1);
    const pacePerDay = completedCount / elapsedDays;
    if (pacePerDay > 0) {
      const remaining = totalDays - completedCount;
      const daysNeeded = Math.ceil(remaining / pacePerDay);
      projectedFinishDate = addCalendarDays(todayIso, daysNeeded);
    }
  }

  return {
    totalDays,
    completedCount,
    percentComplete,
    scheduledDay,
    scheduleStatus,
    currentStreak,
    longestStreak,
    daysBehind,
    nextUnreadDay,
    projectedFinishDate,
  };
}

export interface BookCoverage {
  book: string;
  shortName: string;
  osis: string;
  testament: 'OT' | 'NT';
  totalChapters: number;
  coveredChapters: number;
  percent: number;
}

export interface CanonCoverageSummary {
  totalChapters: number;
  coveredChapters: number;
  percent: number;
  otTotal: number;
  otCovered: number;
  ntTotal: number;
  ntCovered: number;
  books: BookCoverage[];
}

/**
 * Merges chapters covered by sermon notes (`Note.verses`) with chapters covered
 * by completed reading plan days (`completedDays × plan`), deduplicated by
 * canonical book + chapter.
 */
export function computeCanonCoverage(
  notes: Pick<Note, 'verses'>[],
  plan?: ReadingPlan | null,
  completedDays: number[] = [],
): CanonCoverageSummary {
  const coveredByBook = new Map<string, Set<number>>();

  const markChapter = (book: string, ch: number) => {
    let set = coveredByBook.get(book);
    if (!set) {
      set = new Set();
      coveredByBook.set(book, set);
    }
    set.add(ch);
  };

  for (const note of notes) {
    for (const verseRef of note.verses || []) {
      for (const parsed of parseVerseChapters(verseRef)) {
        markChapter(parsed.book, parsed.chapter);
      }
    }
  }

  if (plan && completedDays.length > 0) {
    for (const dayNum of completedDays) {
      const entry = plan.days[dayNum - 1];
      if (!entry) continue;
      for (const reading of entry.readings) {
        for (let ch = reading.chapterStart; ch <= reading.chapterEnd; ch++) {
          markChapter(reading.book, ch);
        }
      }
    }
  }

  let otTotal = 0;
  let otCovered = 0;
  let ntTotal = 0;
  let ntCovered = 0;

  const books: BookCoverage[] = BIBLE_BOOK_META.map((meta) => {
    const count = coveredByBook.get(meta.name)?.size ?? 0;
    const clamped = Math.min(meta.chapters, count);
    if (meta.testament === 'OT') {
      otTotal += meta.chapters;
      otCovered += clamped;
    } else {
      ntTotal += meta.chapters;
      ntCovered += clamped;
    }
    return {
      book: meta.name,
      shortName: meta.shortName,
      osis: meta.osis,
      testament: meta.testament,
      totalChapters: meta.chapters,
      coveredChapters: clamped,
      percent: Math.round((clamped / meta.chapters) * 100),
    };
  });

  const coveredChapters = otCovered + ntCovered;
  return {
    totalChapters: TOTAL_BIBLE_CHAPTERS,
    coveredChapters,
    percent: Math.round((coveredChapters / TOTAL_BIBLE_CHAPTERS) * 100),
    otTotal,
    otCovered,
    ntTotal,
    ntCovered,
    books,
  };
}

function plainTextContent(html?: string | null): string {
  if (!html) return '';
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function resolvePlanDayKey(note: Note): { planId: string; day: number } | null {
  if (note.planId && typeof note.planDay === 'number' && note.planDay >= 1) {
    return { planId: note.planId, day: note.planDay };
  }
  if (note.tags?.includes(PLAN_TAG)) {
    const dayTag = note.tags.find((t) => /^day-\d{3}$/.test(t));
    if (dayTag) {
      return { planId: note.planId || DEFAULT_PLAN_ID, day: Number(dayTag.slice(4)) };
    }
  }
  return null;
}

function rankPlanDayNotes(a: Note, b: Note): number {
  const aText = plainTextContent(a.content);
  const bText = plainTextContent(b.content);
  const aHasBody = aText.length > 0 ? 1 : 0;
  const bHasBody = bText.length > 0 ? 1 : 0;
  if (aHasBody !== bHasBody) return bHasBody - aHasBody;
  if (aText.length !== bText.length) return bText.length - aText.length;
  if (a.isPublic !== b.isPublic) return a.isPublic ? -1 : 1;
  if ((a.heartCount || 0) !== (b.heartCount || 0)) return (b.heartCount || 0) - (a.heartCount || 0);
  const aUpdated = a.updatedAt instanceof Date ? a.updatedAt.getTime() : 0;
  const bUpdated = b.updatedAt instanceof Date ? b.updatedAt.getTime() : 0;
  return bUpdated - aUpdated;
}

/**
 * Finds the user's 1:1 daily reflection note for a given plan day.
 * If duplicates exist before cleanup, prefers the edited / richest note.
 */
export function findPlanDayNote(notes: Note[], planId: string, day: number): Note | undefined {
  const dayTag = formatDayTag(day);
  const matches = notes.filter(
    (n) =>
      (n.planId === planId && n.planDay === day) ||
      (n.tags?.includes(PLAN_TAG) && n.tags?.includes(dayTag)),
  );
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];
  return [...matches].sort(rankPlanDayNotes)[0];
}

/**
 * Identifies duplicate plan-day reflections that are safe to delete automatically:
 * - Groups notes by (planId, planDay)
 * - Keeps the single best note (edited content > blank, longer > shorter, public > private, higher hearts, newer)
 * - Only marks duplicates as safe-to-delete when their body text is empty OR identical to the keeper's body text,
 *   so distinct user-written text is NEVER silently discarded.
 */
export function findSafeDuplicatePlanNoteIds(notes: Note[]): string[] {
  const groups = new Map<string, Note[]>();
  for (const note of notes) {
    if (!note.docId) continue;
    const keyInfo = resolvePlanDayKey(note);
    if (!keyInfo) continue;
    const key = `${keyInfo.planId}::${keyInfo.day}`;
    const list = groups.get(key) || [];
    list.push(note);
    groups.set(key, list);
  }

  const toDelete: string[] = [];
  for (const group of groups.values()) {
    if (group.length <= 1) continue;
    const sorted = [...group].sort(rankPlanDayNotes);
    const keeper = sorted[0];
    const keeperText = plainTextContent(keeper.content);

    for (const candidate of sorted.slice(1)) {
      const candText = plainTextContent(candidate.content);
      if (candText.length === 0 || candText === keeperText) {
        toDelete.push(candidate.docId!);
      }
    }
  }

  return toDelete;
}

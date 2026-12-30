import { useState, useEffect, useMemo } from 'react';
import {
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  Circle,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  BookOpen,
  ExternalLink,
  Headphones,
  MessageSquare,
  Copy,
  Check,
  PenSquare,
  Globe,
  Lock,
  Flame,
  Coffee,
  Loader2,
  BookMarked,
  LogIn,
  Compass,
  ArrowRight,
} from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useNotes, usePlanProgress } from '../../lib/hooks';
import {
  fetchBiblePassage,
  getPreferredBibleVersion,
  normalizeBibleVersion,
  reportFums,
  type ScriptureResult,
} from '../../lib/bibleApi';
import {
  ScriptureCopyrightFooter,
  ScriptureFallbackBanner,
} from '../common/ScriptureFooter';
import { sanitizeHtml, toSafeHttpsUrl } from '../../lib/sanitize';
import { getCuratedLinksForPlanDay } from '../../lib/datasets';
import {
  DEFAULT_PLAN_ID,
  PLAN_SERIES_TITLE,
  PLAN_TAG,
  computePlanStats,
  findPlanDayNote,
  formatDayTag,
  formatLocalIsoDate,
  formatReadableDate,
  formatShortDate,
  getDateForDay,
  getDayForDate,
  getReadingPlan,
  isRestDay,
  parseLocalIsoDate,
  toBibleComUrl,
  type PlanDay,
  type PlanReading,
} from '../../lib/readingPlan';
import {
  fetchDayEnrichment,
  fetchPlanDaysManifest,
  formatDuration,
  type DayEnrichment,
} from '../../lib/enrichment';
import type { PlanReflectionPrefill } from '../editor/EditorView';

interface PlanViewProps {
  planId?: string;
  initialDateIso?: string | null;
  initialDay?: number | null;
  preferredBibleId?: string | null;
  onDateChange?: (dateIso: string, day: number) => void;
  onWriteReflection: (prefill: PlanReflectionPrefill) => void;
  onEditNote: (noteId: string) => void;
  onOpenNote?: (noteId: string) => void;
  onRequestSignIn: () => void;
  onExploreDataset?: (datasetId: string, nodeId?: string) => void;
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function PlanView({
  planId = DEFAULT_PLAN_ID,
  initialDateIso,
  initialDay,
  preferredBibleId: preferredBibleIdProp,
  onDateChange,
  onWriteReflection,
  onEditNote,
  onOpenNote,
  onRequestSignIn,
  onExploreDataset,
}: PlanViewProps) {
  const { user } = useAuth();
  const plan = useMemo(() => getReadingPlan(planId), [planId]);
  const { startDate, completedDays, loading: progressLoading, toggleDayComplete } =
    usePlanProgress(plan.planId);
  const { notes } = useNotes();

  const todayIso = useMemo(() => formatLocalIsoDate(), []);
  const todayInfo = useMemo(
    () => getDayForDate(plan, todayIso, startDate),
    [plan, todayIso, startDate],
  );

  // Resolve initial day from deep link (date or day number) or default to today's scheduled day
  const resolveRequestedDay = () => {
    if (initialDay && initialDay >= 1 && initialDay <= plan.days.length) {
      return initialDay;
    }
    if (initialDateIso) {
      return getDayForDate(plan, initialDateIso, startDate).day;
    }
    return todayInfo.day;
  };

  const [selectedDay, setSelectedDay] = useState<number>(resolveRequestedDay);
  const [subView, setSubView] = useState<'today' | 'overview'>('today');
  const [goDeeperOpen, setGoDeeperOpen] = useState(false);

  // Re-sync selectedDay if deep-link props change externally
  useEffect(() => {
    if (initialDay && initialDay >= 1 && initialDay <= plan.days.length) {
      setSelectedDay(initialDay);
    } else if (initialDateIso) {
      setSelectedDay(getDayForDate(plan, initialDateIso, startDate).day);
    }
  }, [initialDateIso, initialDay, plan, startDate]);

  const selectedDateIso = useMemo(
    () => getDateForDay(selectedDay, startDate),
    [selectedDay, startDate],
  );
  const dayEntry: PlanDay = plan.days[selectedDay - 1] || plan.days[0];
  const restDay = isRestDay(dayEntry);

  const stats = useMemo(
    () => computePlanStats(plan, completedDays, startDate, todayIso),
    [plan, completedDays, startDate, todayIso],
  );

  const isPreStart = stats.scheduleStatus === 'before-start';
  const completedSet = useMemo(() => new Set(completedDays), [completedDays]);
  const effectiveBibleVersion = preferredBibleIdProp
    ? normalizeBibleVersion(preferredBibleIdProp)
    : getPreferredBibleVersion();
  const isCompleted = completedSet.has(selectedDay);

  const existingReflection = useMemo(
    () => (user ? findPlanDayNote(notes, plan.planId, selectedDay) : undefined),
    [user, notes, plan.planId, selectedDay],
  );

  const curatedLinks = useMemo(() => getCuratedLinksForPlanDay(dayEntry), [dayEntry]);

  // Inline Bible passage expansion state
  const [expandedReadings, setExpandedReadings] = useState<Record<string, boolean>>({});
  const [passageResults, setPassageResults] = useState<Record<string, ScriptureResult | null>>({});
  const [loadingReadings, setLoadingReadings] = useState<Record<string, boolean>>({});

  // Daily enrichment + manifest state
  const [enrichment, setEnrichment] = useState<DayEnrichment | null>(null);
  const [manifestDates, setManifestDates] = useState<Set<string>>(new Set());
  const [copiedGroupMe, setCopiedGroupMe] = useState(false);
  const [toggling, setToggling] = useState(false);

  // Reset inline reading collapse & Go Deeper accordion when switching days
  useEffect(() => {
    setExpandedReadings({});
    setCopiedGroupMe(false);
    setGoDeeperOpen(false);
  }, [selectedDay]);

  // Notify parent for URL sync
  useEffect(() => {
    onDateChange?.(selectedDateIso, selectedDay);
  }, [selectedDateIso, selectedDay, onDateChange]);

  // Fetch enrichment JSON for selected calendar date (missing = hidden gracefully)
  useEffect(() => {
    let active = true;
    setEnrichment(null);
    fetchDayEnrichment(selectedDateIso).then((data) => {
      if (active) setEnrichment(data);
    });
    return () => {
      active = false;
    };
  }, [selectedDateIso]);

  // Fetch manifest once for overview podcast indicators
  useEffect(() => {
    let active = true;
    fetchPlanDaysManifest().then((manifest) => {
      if (active && manifest?.days) {
        setManifestDates(new Set(manifest.days.map((d) => d.date)));
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleToggleReading = async (reading: PlanReading) => {
    const toggleKey = `${selectedDay}:${reading.label}`;
    const resultKey = `${selectedDay}:${effectiveBibleVersion}:${reading.label}`;
    const willOpen = !expandedReadings[toggleKey];
    setExpandedReadings((prev) => ({ ...prev, [toggleKey]: willOpen }));

    if (!user) return;

    const existing = passageResults[resultKey];
    if (willOpen && existing === undefined) {
      setLoadingReadings((prev) => ({ ...prev, [resultKey]: true }));
      const result = await fetchBiblePassage(reading, {
        version: effectiveBibleVersion,
        planDate: selectedDateIso,
      });
      setPassageResults((prev) => ({ ...prev, [resultKey]: result }));
      setLoadingReadings((prev) => ({ ...prev, [resultKey]: false }));
    } else if (willOpen && existing?.fumsToken) {
      reportFums(existing.fumsToken);
    }
  };

  const handleRetryReading = async (reading: PlanReading) => {
    if (!user) return;
    const resultKey = `${selectedDay}:${effectiveBibleVersion}:${reading.label}`;
    setLoadingReadings((prev) => ({ ...prev, [resultKey]: true }));
    const result = await fetchBiblePassage(reading, {
      version: effectiveBibleVersion,
      planDate: selectedDateIso,
    });
    setPassageResults((prev) => ({ ...prev, [resultKey]: result }));
    setLoadingReadings((prev) => ({ ...prev, [resultKey]: false }));
  };

  const handleToggleComplete = async () => {
    if (!user) {
      onRequestSignIn();
      return;
    }
    setToggling(true);
    try {
      await toggleDayComplete(selectedDay);
    } catch (err) {
      console.error('Failed to update reading progress:', err);
    } finally {
      setToggling(false);
    }
  };

  const handleStartReflection = () => {
    if (!user) {
      onRequestSignIn();
      return;
    }
    const readingsLabels = dayEntry.readings.map((r) => r.label);
    const titleSuffix =
      readingsLabels.length > 0
        ? readingsLabels.join(' · ')
        : dayEntry.label || 'Catch-up / Rest';
    const bookTags = Array.from(
      new Set(dayEntry.readings.map((r) => r.book.toLowerCase().replace(/\s+/g, ''))),
    );
    onWriteReflection({
      planId: plan.planId,
      planDay: selectedDay,
      title: `Day ${selectedDay} — ${titleSuffix}`,
      sermonDate: selectedDateIso,
      seriesTitle: PLAN_SERIES_TITLE,
      verses: readingsLabels,
      tags: [PLAN_TAG, formatDayTag(selectedDay), ...bookTags],
    });
  };

  const handleCopyGroupMe = async () => {
    const readingsText =
      dayEntry.readings.length > 0
        ? dayEntry.readings.map((r) => r.label).join(' · ')
        : dayEntry.label || 'Catch-up / Rest';
    const shareUrl = `https://notes.foundonthe.net/plan/${selectedDateIso}`;
    const questions = enrichment?.discussionQuestions || [];
    const lines = [
      `Day ${selectedDay} (${formatShortDate(selectedDateIso)}) — ${readingsText}`,
      '',
      ...questions.map((q, i) => `${i + 1}. ${q}`),
      '',
      shareUrl,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedGroupMe(true);
      setTimeout(() => setCopiedGroupMe(false), 2500);
    } catch (err) {
      console.error('Clipboard copy failed:', err);
    }
  };

  // Pre-compute map of day -> Note for overview indicators
  const notesByDay = useMemo(() => {
    const map = new Map<number, string>();
    for (const n of notes) {
      if (n.planId === plan.planId && n.planDay) {
        map.set(n.planDay, n.docId!);
      } else if (n.tags?.includes(PLAN_TAG)) {
        const dayTag = n.tags.find((t) => /^day-\d{3}$/.test(t));
        if (dayTag) {
          map.set(Number(dayTag.slice(4)), n.docId!);
        }
      }
    }
    return map;
  }, [notes, plan.planId]);

  // Group all plan days by calendar month for Overview view
  const monthGroups = useMemo(() => {
    const groups: Array<{
      monthKey: string;
      monthLabel: string;
      items: Array<{ dayEntry: PlanDay; dateIso: string }>;
    }> = [];
    const indexByKey = new Map<string, number>();

    for (const entry of plan.days) {
      const dateIso = getDateForDay(entry.day, startDate);
      const dt = parseLocalIsoDate(dateIso);
      const monthKey = dateIso.slice(0, 7);
      const monthLabel = dt
        ? dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
        : monthKey;

      let idx = indexByKey.get(monthKey);
      if (idx === undefined) {
        idx = groups.length;
        indexByKey.set(monthKey, idx);
        groups.push({ monthKey, monthLabel, items: [] });
      }
      groups[idx].items.push({ dayEntry: entry, dateIso });
    }
    return groups;
  }, [plan.days, startDate]);

  const jumpToDay = (day: number) => {
    const clamped = Math.max(1, Math.min(plan.days.length, day));
    setSelectedDay(clamped);
    setSubView('today');
  };

  const handleJumpToMonth = (monthKey: string) => {
    if (!monthKey) return;
    const el = document.getElementById(`plan-month-${monthKey}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const hasStudySources = Boolean(enrichment?.sources && enrichment.sources.length > 0);
  const hasExploreLinks = Boolean(onExploreDataset && curatedLinks.length > 0);
  const hasGoDeeper = hasStudySources || hasExploreLinks;

  const markCompleteButton = (fullWidth = false) => (
    <button
      type="button"
      onClick={handleToggleComplete}
      disabled={toggling}
      className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all ${
        fullWidth ? 'w-full' : ''
      } ${
        isCompleted
          ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm'
          : 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm'
      }`}
    >
      {isCompleted ? (
        <>
          <CheckCircle2 className="w-4 h-4" /> Completed
        </>
      ) : (
        <>
          <Circle className="w-4 h-4" /> Mark Complete
        </>
      )}
    </button>
  );

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full overflow-y-auto bg-background">
      <div
        className={`w-full max-w-[1600px] mx-auto px-4 py-4 md:px-6 md:py-6 lg:px-8 ${
          subView === 'today' ? 'pb-36 lg:pb-16' : 'pb-24'
        }`}
      >
        {/* Top Plan Header & Sub-View Switcher */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wider text-primary mb-1">
              <CalendarCheck className="w-4 h-4" />
              <span>{plan.title}</span>
              {isPreStart && (
                <span className="normal-case tracking-normal px-2 py-0.5 rounded-full bg-primary/10 text-primary text-xs font-semibold">
                  Starts {formatShortDate(startDate)} — preview
                </span>
              )}
            </div>
            <h2 className="text-2xl md:text-3xl font-extrabold text-foreground tracking-tight">
              Day {selectedDay} · {formatReadableDate(selectedDateIso)}
            </h2>
            <p className="text-sm text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Day {selectedDay} of {stats.totalDays}
              </span>
              {user && !progressLoading && !isPreStart && (
                <>
                  <span>·</span>
                  <span>
                    {stats.completedCount}/{stats.totalDays} ({stats.percentComplete}%)
                  </span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 font-medium text-foreground">
                    <Flame className="w-3.5 h-3.5 text-orange-500" />
                    Streak {stats.currentStreak}
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex items-center gap-1 bg-muted p-1 rounded-xl self-start sm:self-center shrink-0">
            <button
              type="button"
              onClick={() => setSubView('today')}
              className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors flex items-center gap-1.5 ${
                subView === 'today'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <BookOpen className="w-4 h-4" /> Daily
            </button>
            <button
              type="button"
              onClick={() => setSubView('overview')}
              className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors flex items-center gap-1.5 ${
                subView === 'overview'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <CalendarDays className="w-4 h-4" /> Overview
            </button>
          </div>
        </div>

        {/* Signed-out callout */}
        {!user && (
          <div className="mb-6 bg-primary/5 border border-primary/20 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-foreground">
                Follow along with the Two-Year Bible Reading Plan
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Sign in to check off daily readings, track your streak, and write private or community reflections. New here? Registration needs the church invite code — ask Andre or your group leader.
              </p>
            </div>
            <button
              type="button"
              onClick={onRequestSignIn}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors shrink-0"
            >
              <LogIn className="w-4 h-4" /> Sign In
            </button>
          </div>
        )}

        {/* Catch-up banner (gentle, restrained; never shown pre-start) */}
        {user && !progressLoading && !isPreStart && stats.daysBehind > 0 && stats.nextUnreadDay !== null && (
          <div className="mb-6 bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-sm text-foreground">
              You&apos;re <strong>{stats.daysBehind} {stats.daysBehind === 1 ? 'day' : 'days'}</strong> behind — next unread is{' '}
              <strong>Day {stats.nextUnreadDay}</strong>.
            </p>
            <button
              type="button"
              onClick={() => jumpToDay(stats.nextUnreadDay!)}
              className="px-3.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 transition-colors self-start sm:self-center shrink-0"
            >
              Jump to Day {stats.nextUnreadDay}
            </button>
          </div>
        )}

        {subView === 'today' ? (
          <div className="space-y-6 lg:space-y-0 lg:grid lg:grid-cols-12 lg:gap-8 lg:items-start">
            {/* Left Column on Desktop (First on Mobile): Day Controls + Reading Cards */}
            <div className="space-y-6 lg:col-span-7">
              {/* Calm Day Navigation Bar (Mark Complete moved to sticky mobile bar / desktop sidebar) */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-card border border-border rounded-2xl p-3 shadow-sm">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => jumpToDay(selectedDay - 1)}
                    disabled={selectedDay <= 1}
                    aria-label="Previous day"
                    className="p-2 rounded-lg border border-border hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpToDay(selectedDay + 1)}
                    disabled={selectedDay >= plan.days.length}
                    aria-label="Next day"
                    className="p-2 rounded-lg border border-border hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  {selectedDay !== todayInfo.day && (
                    <button
                      type="button"
                      onClick={() => jumpToDay(todayInfo.day)}
                      className="px-3 py-1.5 rounded-lg bg-secondary text-secondary-foreground text-xs font-semibold hover:opacity-90 transition-opacity"
                    >
                      Jump to Today (Day {todayInfo.day})
                    </button>
                  )}
                </div>

                {isCompleted && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 px-2.5 py-1 rounded-full bg-emerald-500/10">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Completed
                  </span>
                )}
              </div>

              {/* Readings or Rest Day */}
              <section className="space-y-3" aria-label="Daily readings">
                {restDay ? (
                  <div className="bg-card border border-border rounded-2xl p-6 text-center shadow-sm">
                    <Coffee className="w-8 h-8 text-primary mx-auto mb-2" />
                    <h3 className="text-lg font-bold text-foreground">
                      {dayEntry.label || 'Catch-up / Rest Day'}
                    </h3>
                    <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">
                      No new chapters scheduled today. Use this day to catch up on any missed readings or meditate on a favorite passage.
                    </p>
                  </div>
                ) : (
                  dayEntry.readings.map((reading) => {
                    const key = `${selectedDay}:${reading.label}`;
                    const resultKey = `${selectedDay}:${effectiveBibleVersion}:${reading.label}`;
                    const isOpen = !!expandedReadings[key];
                    const isLoading = !!loadingReadings[resultKey];
                    const result = passageResults[resultKey];
                    const bibleComHref = toBibleComUrl(reading, effectiveBibleVersion);

                    return (
                      <div
                        key={key}
                        className="bg-card border border-border rounded-2xl shadow-sm overflow-hidden"
                      >
                        <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                              <BookMarked className="w-5 h-5" />
                            </div>
                            <div>
                              <h3 className="text-lg font-bold text-foreground">{reading.label}</h3>
                              <p className="text-xs text-muted-foreground">
                                {reading.book} · {result?.version || effectiveBibleVersion}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggleReading(reading)}
                              className="px-3.5 py-2 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 text-sm font-semibold transition-colors"
                            >
                              {isOpen ? 'Hide Text' : 'Read'}
                            </button>
                            <a
                              href={bibleComHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                            >
                              Bible.com <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        </div>

                        {isOpen && (
                          <div className="border-t border-border bg-background/60 p-5 sm:p-6">
                            {!user ? (
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-muted-foreground">
                                <p>
                                  Sign in to read Scripture inline, or open{' '}
                                  <a
                                    href={bibleComHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary underline"
                                  >
                                    {reading.label} on Bible.com
                                  </a>
                                  .
                                </p>
                                <button
                                  type="button"
                                  onClick={onRequestSignIn}
                                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 shrink-0"
                                >
                                  <LogIn className="w-3.5 h-3.5" /> Sign In
                                </button>
                              </div>
                            ) : isLoading ? (
                              <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
                                <Loader2 className="w-4 h-4 animate-spin" /> Loading passage...
                              </div>
                            ) : result ? (
                              <div>
                                <ScriptureFallbackBanner
                                  fallback={result.fallback}
                                  fallbackReason={result.fallbackReason}
                                />
                                <div
                                  className="prose dark:prose-invert prose-sm max-w-[72ch] leading-relaxed"
                                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(result.html) }}
                                />
                                <ScriptureCopyrightFooter scripture={result} />
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                                <p>
                                  Could not load passage text right now. You can read{' '}
                                  <a
                                    href={bibleComHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary underline"
                                  >
                                    {reading.label} on Bible.com
                                  </a>
                                  .
                                </p>
                                <button
                                  type="button"
                                  onClick={() => handleRetryReading(reading)}
                                  className="px-3 py-1 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors"
                                >
                                  Retry
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </section>
            </div>

            {/* Right Column on Desktop (Follows Readings on Mobile):
                Podcast -> Discussion Questions -> My Reflection -> Desktop Mark Complete -> Collapsed Go Deeper Accordion */}
            <div className="space-y-6 lg:col-span-5">
              {/* 1. Daily Podcast Card (shown only when enrichment has podcast) */}
              {enrichment?.podcast && (
                <section className="bg-card border border-border rounded-2xl p-5 shadow-sm space-y-3" aria-label="Daily Devotion Podcast">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
                        <Headphones className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Daily Devotion Podcast
                        </p>
                        <h3 className="font-bold text-foreground">{enrichment.podcast.title}</h3>
                      </div>
                    </div>
                    {enrichment.podcast.durationSecs ? (
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-muted text-muted-foreground shrink-0">
                        {formatDuration(enrichment.podcast.durationSecs)}
                      </span>
                    ) : null}
                  </div>

                  <audio
                    controls
                    preload="metadata"
                    src={enrichment.podcast.audioUrl}
                    className="w-full"
                  >
                    Your browser does not support the audio player.
                  </audio>
                </section>
              )}

              {/* 2. Discussion Questions + Copy for GroupMe */}
              {enrichment?.discussionQuestions && enrichment.discussionQuestions.length > 0 && (
                <section className="bg-card border border-border rounded-2xl p-5 shadow-sm space-y-3" aria-label="Discussion Questions">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-bold text-foreground flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-primary" /> Discussion Questions
                    </h3>
                    <button
                      type="button"
                      onClick={handleCopyGroupMe}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-semibold text-foreground hover:bg-muted transition-colors"
                    >
                      {copiedGroupMe ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" /> Copied!
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" /> Copy for GroupMe
                        </>
                      )}
                    </button>
                  </div>
                  <ol className="list-decimal list-inside space-y-2 text-sm text-foreground/90 max-w-[72ch]">
                    {enrichment.discussionQuestions.map((q, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {q}
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {/* 3. My Reflection (1:1 per day) */}
              <section className="bg-card border border-border rounded-2xl p-5 shadow-sm space-y-3" aria-label="My Reflection">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-bold text-foreground flex items-center gap-2">
                    <PenSquare className="w-4 h-4 text-primary" /> My Reflection
                  </h3>
                  {existingReflection && (
                    <span
                      title={
                        existingReflection.isPublic
                          ? 'Public — visible in Community'
                          : 'Private — only visible to you'
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground"
                    >
                      {existingReflection.isPublic ? (
                        <>
                          <Globe className="w-3.5 h-3.5 text-primary" /> Public
                        </>
                      ) : (
                        <>
                          <Lock className="w-3.5 h-3.5" /> Private
                        </>
                      )}
                    </span>
                  )}
                </div>

                {existingReflection ? (
                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={() =>
                        onOpenNote
                          ? onOpenNote(existingReflection.docId!)
                          : onEditNote(existingReflection.docId!)
                      }
                      className="text-left block w-full group"
                    >
                      <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
                        {existingReflection.title}
                      </p>
                      <p className="text-sm text-muted-foreground line-clamp-3 max-w-[72ch] mt-1">
                        {stripHtml(existingReflection.content) || 'No written notes yet.'}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditNote(existingReflection.docId!)}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors"
                    >
                      <PenSquare className="w-4 h-4" /> Edit Reflection
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-sm text-muted-foreground">
                      Capture a personal takeaway from Day {selectedDay}. Private by default — share with group anytime.
                    </p>
                    <button
                      type="button"
                      onClick={handleStartReflection}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors shrink-0"
                    >
                      <PenSquare className="w-4 h-4" /> Write today&apos;s reflection
                    </button>
                  </div>
                )}
              </section>

              {/* 4. Mark Complete — Desktop sidebar (after Reflection) */}
              <div className="hidden lg:block" data-testid="desktop-mark-complete">
                {markCompleteButton(true)}
              </div>

              {/* 5. Collapsed "Go deeper" Accordion (Ligonier links + Explore-in-Graph buttons) */}
              {hasGoDeeper && (
                <section className="bg-card border border-border rounded-2xl shadow-sm overflow-hidden" aria-label="Go deeper">
                  <button
                    type="button"
                    onClick={() => setGoDeeperOpen((open) => !open)}
                    aria-expanded={goDeeperOpen}
                    className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-muted/40 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BookOpen className="w-4 h-4 text-primary shrink-0" />
                      <div className="min-w-0">
                        <span className="font-bold text-sm text-foreground block">Go deeper</span>
                        <span className="text-xs text-muted-foreground block truncate">
                          {[
                            hasStudySources ? `${enrichment!.sources!.length} study ${enrichment!.sources!.length === 1 ? 'article' : 'articles'}` : null,
                            hasExploreLinks ? `${curatedLinks.length} Bible ${curatedLinks.length === 1 ? 'map' : 'maps'}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </div>
                    </div>
                    {goDeeperOpen ? (
                      <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
                    )}
                  </button>

                  {goDeeperOpen && (
                    <div className="border-t border-border px-5 py-4 space-y-4">
                      {hasStudySources && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                            Study Resources
                          </h4>
                          <ul className="divide-y divide-border">
                            {enrichment!.sources!
                              .map((src) => ({ ...src, safeUrl: toSafeHttpsUrl(src.url) }))
                              .filter((src): src is typeof src & { safeUrl: string } => Boolean(src.safeUrl))
                              .map((src) => (
                              <li key={src.safeUrl} className="py-2.5 first:pt-0 last:pb-0">
                                <a
                                  href={src.safeUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="flex items-center justify-between gap-3 group"
                                >
                                  <div>
                                    <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
                                      {src.title}
                                    </p>
                                    <p className="text-xs text-muted-foreground">{src.publisher}</p>
                                  </div>
                                  <ExternalLink className="w-4 h-4 text-muted-foreground group-hover:text-primary shrink-0" />
                                </a>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {hasExploreLinks && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                            <Compass className="w-3.5 h-3.5 text-primary" /> Explore Bible Context
                          </h4>
                          <div className="flex flex-col gap-2">
                            {curatedLinks.map((link) => (
                              <button
                                key={`${link.datasetId}:${link.nodeId || ''}`}
                                type="button"
                                onClick={() => onExploreDataset!(link.datasetId, link.nodeId)}
                                className="flex items-center justify-between gap-2 text-left px-3.5 py-2.5 rounded-xl border border-border bg-background/60 hover:bg-primary/5 hover:border-primary/40 text-sm font-semibold text-foreground transition-colors"
                              >
                                <span>{link.label}</span>
                                <ArrowRight className="w-4 h-4 text-primary shrink-0" />
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          </div>
        ) : (
          /* Overview / Calendar View grouped by month */
          <div className="space-y-6">
            {/* Overview Controls: Jump to Today + Month Jump + Icon Legend */}
            <div className="bg-card border border-border rounded-2xl p-4 shadow-sm flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => jumpToDay(todayInfo.day)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors"
                >
                  <CalendarCheck className="w-4 h-4" /> Jump to Today (Day {todayInfo.day})
                </button>

                <div className="flex items-center gap-2">
                  <label htmlFor="overview-month-jump" className="text-xs font-semibold text-muted-foreground">
                    Month:
                  </label>
                  <select
                    id="overview-month-jump"
                    aria-label="Jump to month"
                    defaultValue=""
                    onChange={(e) => handleJumpToMonth(e.target.value)}
                    className="rounded-lg border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground focus:ring-primary focus:border-primary outline-none"
                  >
                    <option value="" disabled>
                      Jump to month…
                    </option>
                    {monthGroups.map((g) => (
                      <option key={g.monthKey} value={g.monthKey}>
                        {g.monthLabel}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Icon Legend */}
              <div
                aria-label="Overview icon legend"
                className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-2.5 border-t border-border/70 text-xs text-muted-foreground"
              >
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <Circle className="w-3.5 h-3.5 text-muted-foreground/50" />
                  Completed / Unread
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Headphones className="w-3.5 h-3.5 text-purple-500" />
                  Podcast
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <PenSquare className="w-3.5 h-3.5 text-primary" />
                  Reflection
                </span>
              </div>
            </div>

            {monthGroups.map((group) => {
              const monthDone = group.items.filter((i) => completedSet.has(i.dayEntry.day)).length;
              return (
                <section
                  key={group.monthKey}
                  id={`plan-month-${group.monthKey}`}
                  className="bg-card border border-border rounded-2xl p-4 sm:p-5 shadow-sm scroll-mt-4"
                >
                  <div className="flex items-center justify-between mb-3 pb-2 border-b border-border">
                    <h3 className="text-lg font-bold text-foreground">{group.monthLabel}</h3>
                    {user && !isPreStart && (
                      <span className="text-xs font-semibold text-muted-foreground">
                        {monthDone} / {group.items.length} done
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3">
                    {group.items.map(({ dayEntry: entry, dateIso }) => {
                      const done = completedSet.has(entry.day);
                      const hasNote = notesByDay.has(entry.day);
                      const hasPodcast = manifestDates.has(dateIso);
                      const isCurrent = entry.day === selectedDay;
                      const isToday = dateIso === todayIso;

                      return (
                        <button
                          key={entry.day}
                          type="button"
                          onClick={() => jumpToDay(entry.day)}
                          className={`text-left p-3 rounded-xl border transition-all flex items-start justify-between gap-2 ${
                            isCurrent
                              ? 'border-primary bg-primary/5 ring-1 ring-primary'
                              : done
                                ? 'border-emerald-500/30 bg-emerald-500/5 hover:border-emerald-500/50'
                                : 'border-border hover:border-primary/40 hover:bg-muted/40'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                              <span>Day {entry.day}</span>
                              <span>·</span>
                              <span>{formatShortDate(dateIso)}</span>
                              {isToday && (
                                <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[10px] font-bold">
                                  Today
                                </span>
                              )}
                            </div>
                            <p className="text-sm font-medium text-foreground truncate mt-0.5">
                              {isRestDay(entry)
                                ? entry.label || 'Catch-up / Rest'
                                : entry.readings.map((r) => r.label).join(' · ')}
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0 pt-0.5">
                            {hasPodcast && (
                              <span title="Podcast available" className="text-purple-500">
                                <Headphones className="w-3.5 h-3.5" />
                              </span>
                            )}
                            {hasNote && (
                              <span title="Has reflection" className="text-primary">
                                <PenSquare className="w-3.5 h-3.5" />
                              </span>
                            )}
                            {done ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                            ) : (
                              <Circle className="w-4 h-4 text-muted-foreground/40" />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>

      {/* Mobile Sticky Bottom Action Bar for Mark Complete (sits cleanly above mobile bottom nav) */}
      {subView === 'today' && (
        <div
          data-testid="mobile-mark-complete-bar"
          className="lg:hidden fixed left-0 right-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 border-t border-border bg-background/95 dark:bg-card/95 backdrop-blur-sm px-4 py-2.5 shadow-[0_-2px_10px_rgba(0,0,0,0.06)]"
        >
          {markCompleteButton(true)}
        </div>
      )}
    </div>
  );
}

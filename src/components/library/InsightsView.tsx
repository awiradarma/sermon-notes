import { useMemo } from 'react';
import { useNotes, usePlanProgress } from '../../lib/hooks';
import {
  DEFAULT_PLAN_ID,
  computeCanonCoverage,
  computePlanStats,
  formatShortDate,
  getReadingPlan,
  parseLocalIsoDate,
} from '../../lib/readingPlan';
import {
  BarChart3,
  LineChart,
  BookMarked,
  User as UserIcon,
  CalendarDays,
  Flame,
  CalendarCheck,
  Trophy,
  BookOpen,
  ArrowRight,
} from 'lucide-react';

const WEEK_MS = 1000 * 60 * 60 * 24 * 7;

// Import/source tags excluded from Top Tags so meaningful topics surface
const EXCLUDED_TOP_TAGS = new Set(['crossway', 'import', 'imported', 'capacities']);

interface InsightsViewProps {
  onExploreCanon?: () => void;
  onGoToToday?: () => void;
}

export function InsightsView({ onExploreCanon, onGoToToday }: InsightsViewProps) {
  const { notes, loading: notesLoading } = useNotes();
  const plan = useMemo(() => getReadingPlan(DEFAULT_PLAN_ID), []);
  const { completedDays, startDate, loading: planLoading } = usePlanProgress(plan.planId);

  const loading = notesLoading || planLoading;

  const stats = useMemo(() => {
    if (!notes.length) return null;

    let totalWords = 0;
    const preacherCount: Record<string, number> = {};
    const tagCount = new Map<string, { label: string; count: number }>();
    let currentStreak = 0;

    // Week streak based on consecutive calendar weeks with at least one note
    const sortedDates = [...notes].map((n) => n.sermonDate.getTime()).sort((a, b) => b - a);
    let lastWeek = -1;
    for (const current of sortedDates) {
      const week = Math.floor(current / WEEK_MS);
      if (lastWeek === -1) {
        currentStreak = 1;
        lastWeek = week;
      } else if (lastWeek - week === 1) {
        currentStreak++;
        lastWeek = week;
      } else if (lastWeek - week > 1) {
        break;
      }
    }

    // Accurate Avg per Week: total notes divided by calendar week span from earliest to latest note
    const minTs = sortedDates[sortedDates.length - 1];
    const maxTs = sortedDates[0];
    const spanWeeks = Math.max(1, (maxTs - minTs) / WEEK_MS);
    const avgPerWeek = Math.round((notes.length / spanWeeks) * 10) / 10;

    notes.forEach((n) => {
      const words = n.content ? n.content.split(/\s+/).filter(Boolean).length : 0;
      totalWords += words;

      if (n.preacher) {
        preacherCount[n.preacher] = (preacherCount[n.preacher] || 0) + 1;
      }

      // Case-insensitive tag deduplication per note & overall, excluding import tags
      const seenInNote = new Set<string>();
      (n.tags || []).forEach((rawTag) => {
        const key = rawTag.trim().toLowerCase();
        if (!key || EXCLUDED_TOP_TAGS.has(key) || seenInNote.has(key)) return;
        seenInNote.add(key);
        const existing = tagCount.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          tagCount.set(key, { label: key, count: 1 });
        }
      });
    });

    const topPreachers = Object.entries(preacherCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    const topTags: Array<[string, number]> = Array.from(tagCount.values())
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 5)
      .map((entry) => [entry.label, entry.count]);

    return {
      totalNotes: notes.length,
      totalWords,
      currentStreak,
      avgPerWeek,
      topPreachers,
      topTags,
    };
  }, [notes]);

  const planStats = useMemo(
    () => computePlanStats(plan, completedDays, startDate),
    [plan, completedDays, startDate],
  );

  const canonCoverage = useMemo(
    () => computeCanonCoverage(notes, plan, completedDays),
    [notes, plan, completedDays],
  );

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!stats && completedDays.length === 0) {
    return (
      <div className="flex flex-col h-full items-center justify-center p-8 text-center bg-card rounded-xl mx-4 mt-8 outline outline-1 outline-border">
        <h2 className="text-2xl font-bold text-foreground mb-2">No Insights Yet</h2>
        <p className="text-muted-foreground max-w-md">
          Start writing notes or checking off Reading Plan days to see your personalized insights and Canon Coverage here.
        </p>
      </div>
    );
  }

  const formatFinish = (iso: string | null) => {
    if (!iso) return '—';
    const dt = parseLocalIsoDate(iso);
    if (!dt) return iso;
    return `${formatShortDate(iso)}, ${dt.getFullYear()}`;
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full overflow-y-auto bg-background animate-in fade-in duration-500">
      <div className="w-full max-w-[1600px] mx-auto px-4 py-4 md:px-6 md:py-6 lg:px-8">
        <div className="flex flex-col gap-2 mb-8">
          <h2 className="text-3xl font-extrabold text-foreground tracking-tight flex items-center gap-2">
            <LineChart className="w-8 h-8 text-primary" /> Insights
          </h2>
          <p className="text-muted-foreground">
            Reading plan progress, Scripture coverage, and note statistics.
          </p>
        </div>

        {/* Reading Plan Progress Section (always shown) */}
        <section className="mb-8 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
              <CalendarCheck className="w-5 h-5 text-primary" /> Reading Plan Progress
            </h3>
            {onGoToToday && (
              <button
                type="button"
                onClick={onGoToToday}
                className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
              >
                Open Today <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-card border border-border p-5 rounded-2xl shadow-sm">
              <div className="w-10 h-10 rounded-full bg-emerald-500/10 flex items-center justify-center mb-3">
                <CalendarCheck className="w-5 h-5 text-emerald-600" />
              </div>
              <p className="text-3xl font-bold text-foreground">{planStats.percentComplete}%</p>
              <p className="text-sm font-medium text-muted-foreground">
                Plan Complete ({planStats.completedCount}/{planStats.totalDays})
              </p>
            </div>

            <div className="bg-card border border-border p-5 rounded-2xl shadow-sm">
              <div className="w-10 h-10 rounded-full bg-orange-500/10 flex items-center justify-center mb-3">
                <Flame className="w-5 h-5 text-orange-500" />
              </div>
              <p className="text-3xl font-bold text-foreground">{planStats.currentStreak}</p>
              <p className="text-sm font-medium text-muted-foreground">Plan Day Streak</p>
            </div>

            <div className="bg-card border border-border p-5 rounded-2xl shadow-sm">
              <div className="w-10 h-10 rounded-full bg-amber-500/10 flex items-center justify-center mb-3">
                <Trophy className="w-5 h-5 text-amber-500" />
              </div>
              <p className="text-3xl font-bold text-foreground">{planStats.longestStreak}</p>
              <p className="text-sm font-medium text-muted-foreground">Longest Streak</p>
            </div>

            <div className="bg-card border border-border p-5 rounded-2xl shadow-sm">
              <div className="w-10 h-10 rounded-full bg-blue-500/10 flex items-center justify-center mb-3">
                <CalendarDays className="w-5 h-5 text-blue-500" />
              </div>
              <p className="text-xl font-bold text-foreground leading-9">
                {planStats.scheduleStatus === 'before-start' && planStats.completedCount === 0
                  ? `Starts ${formatShortDate(startDate)}`
                  : formatFinish(planStats.projectedFinishDate)}
              </p>
              <p className="text-sm font-medium text-muted-foreground">
                {planStats.scheduleStatus === 'before-start' && planStats.completedCount === 0
                  ? 'Plan Start'
                  : 'Projected Finish'}
              </p>
            </div>
          </div>
        </section>

        {/* Canon Coverage Summary Card (no duplicate 66-book tiles; links to Explore -> Canon) */}
        <section className="mb-8 bg-card border border-border p-5 sm:p-6 rounded-2xl shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-primary" /> Canon Coverage
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                Chapters covered across your notes and completed reading plan days.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-bold text-foreground">
                {canonCoverage.coveredChapters.toLocaleString()} /{' '}
                {canonCoverage.totalChapters.toLocaleString()} chapters ({canonCoverage.percent}%)
              </span>
              {onExploreCanon && (
                <button
                  type="button"
                  onClick={onExploreCanon}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors"
                >
                  Open Canon View <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-primary rounded-full transition-all"
              style={{ width: `${canonCoverage.percent}%` }}
            />
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs font-semibold text-muted-foreground">
            <span>
              Old Testament: {canonCoverage.otCovered} / {canonCoverage.otTotal} chapters
            </span>
            <span>
              New Testament: {canonCoverage.ntCovered} / {canonCoverage.ntTotal} chapters
            </span>
          </div>
        </section>

        {/* Note Insights */}
        {stats && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
              <div className="bg-card border border-border p-5 rounded-2xl shadow-sm hover:shadow-md transition-shadow">
                <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center mb-4">
                  <BookMarked className="w-5 h-5 text-primary" />
                </div>
                <p className="text-3xl font-bold text-foreground">{stats.totalNotes}</p>
                <p className="text-sm font-medium text-muted-foreground">Total Notes</p>
              </div>

              <div className="bg-card border border-border p-5 rounded-2xl shadow-sm hover:shadow-md transition-shadow">
                <div className="w-10 h-10 rounded-full bg-blue-500/10 flex items-center justify-center mb-4">
                  <BarChart3 className="w-5 h-5 text-blue-500" />
                </div>
                <p className="text-3xl font-bold text-foreground">
                  {stats.totalWords.toLocaleString()}
                </p>
                <p className="text-sm font-medium text-muted-foreground">Words Written</p>
              </div>

              <div className="bg-card border border-border p-5 rounded-2xl shadow-sm hover:shadow-md transition-shadow">
                <div className="w-10 h-10 rounded-full bg-orange-500/10 flex items-center justify-center mb-4">
                  <Flame className="w-5 h-5 text-orange-500" />
                </div>
                <p className="text-3xl font-bold text-foreground">{stats.currentStreak}</p>
                <p className="text-sm font-medium text-muted-foreground">Week Streak</p>
              </div>

              <div className="bg-card border border-border p-5 rounded-2xl shadow-sm hover:shadow-md transition-shadow">
                <div className="w-10 h-10 rounded-full bg-purple-500/10 flex items-center justify-center mb-4">
                  <CalendarDays className="w-5 h-5 text-purple-500" />
                </div>
                <p className="text-3xl font-bold text-foreground">{stats.avgPerWeek}</p>
                <p className="text-sm font-medium text-muted-foreground">Avg per Week</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pb-20">
              <div className="bg-card border border-border p-6 rounded-2xl shadow-sm">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2 mb-6">
                  <UserIcon className="w-5 h-5 text-primary" /> Preacher Frequency
                </h3>
                <div className="space-y-4">
                  {stats.topPreachers.length > 0 ? (
                    stats.topPreachers.map(([name, count], i) => (
                      <div key={name} className="flex items-center gap-4">
                        <span className="w-6 text-center font-bold text-muted-foreground text-sm">
                          {i + 1}
                        </span>
                        <div className="flex-1">
                          <div className="flex justify-between text-sm mb-1">
                            <span className="font-semibold text-foreground">{name}</span>
                            <span className="text-muted-foreground">
                              {count} {count === 1 ? 'note' : 'notes'}
                            </span>
                          </div>
                          <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                            <div
                              className="h-full bg-primary rounded-full transition-all"
                              style={{ width: `${(count / stats.totalNotes) * 100}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      No preachers recorded.
                    </p>
                  )}
                </div>
              </div>

              <div className="bg-card border border-border p-6 rounded-2xl shadow-sm">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2 mb-6">
                  <BookMarked className="w-5 h-5 text-primary" /> Top Tags &amp; Books
                </h3>
                <div className="flex flex-wrap gap-2">
                  {stats.topTags.length > 0 ? (
                    stats.topTags.map(([tag, count]) => (
                      <div
                        key={tag}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-primary/5 text-primary rounded-lg border border-primary/10"
                      >
                        <span className="font-bold">#{tag}</span>
                        <span className="text-xs bg-primary/20 px-1.5 py-0.5 rounded-md font-semibold">
                          {count}
                        </span>
                      </div>
                    ))
                  ) : (
                    <p className="text-sm text-muted-foreground text-center w-full py-4">
                      No tags created.
                    </p>
                  )}
                </div>

                {stats.topTags.length > 0 && (
                  <div className="mt-8 pt-6 border-t border-border">
                    <h4 className="text-sm font-semibold text-muted-foreground mb-3">
                      Tag Cloud Preview
                    </h4>
                    <div className="flex flex-wrap gap-3 items-center justify-center py-4">
                      {stats.topTags.map(([tag], index) => {
                        const sizes = [
                          'text-2xl font-black text-primary',
                          'text-xl font-extrabold text-foreground',
                          'text-lg font-bold text-foreground/80',
                          'text-base font-semibold text-foreground/60',
                          'text-sm font-medium text-foreground/40',
                        ];
                        return (
                          <span
                            key={tag}
                            className={
                              sizes[Math.min(index, sizes.length - 1)] +
                              ' transition-transform hover:scale-110 cursor-default'
                            }
                          >
                            {tag}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

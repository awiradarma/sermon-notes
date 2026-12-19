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
} from 'lucide-react';

function coverageTileClasses(percent: number): string {
  if (percent >= 100) {
    return 'bg-emerald-600/20 border-emerald-600/50 text-emerald-900 dark:text-emerald-200';
  }
  if (percent >= 50) {
    return 'bg-primary/20 border-primary/40 text-foreground';
  }
  if (percent > 0) {
    return 'bg-primary/10 border-primary/20 text-foreground';
  }
  return 'bg-muted/40 border-border text-muted-foreground';
}

export function InsightsView() {
  const { notes, loading: notesLoading } = useNotes();
  const plan = useMemo(() => getReadingPlan(DEFAULT_PLAN_ID), []);
  const { completedDays, startDate, loading: planLoading } = usePlanProgress(plan.planId);

  const loading = notesLoading || planLoading;

  const stats = useMemo(() => {
    if (!notes.length) return null;

    let totalWords = 0;
    const preacherCount: Record<string, number> = {};
    const tagCount: Record<string, number> = {};
    let currentStreak = 0;

    // Simplistic streak calc based on weeks (Sunday to Sunday)
    const sortedDates = [...notes].map((n) => n.sermonDate.getTime()).sort((a, b) => b - a);
    let lastWeek = -1;
    for (const current of sortedDates) {
      const week = Math.floor(current / (1000 * 60 * 60 * 24 * 7));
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

    notes.forEach((n) => {
      const words = n.content ? n.content.split(/\s+/).filter(Boolean).length : 0;
      totalWords += words;

      if (n.preacher) {
        preacherCount[n.preacher] = (preacherCount[n.preacher] || 0) + 1;
      }

      n.tags.forEach((t) => {
        tagCount[t] = (tagCount[t] || 0) + 1;
      });
    });

    const topPreachers = Object.entries(preacherCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    const topTags = Object.entries(tagCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    return {
      totalNotes: notes.length,
      totalWords,
      currentStreak,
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

  const otBooks = useMemo(
    () => canonCoverage.books.filter((b) => b.testament === 'OT'),
    [canonCoverage.books],
  );
  const ntBooks = useMemo(
    () => canonCoverage.books.filter((b) => b.testament === 'NT'),
    [canonCoverage.books],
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
          <LineChart className="w-8 h-8 text-primary" /> Analytics &amp; Insights
        </h2>
        <p className="text-muted-foreground">
          Reading plan progress, Scripture coverage, and sermon note statistics.
        </p>
      </div>

      {/* Reading Plan Progress Section */}
      {completedDays.length > 0 && (
        <section className="mb-8 space-y-4">
          <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
            <CalendarCheck className="w-5 h-5 text-primary" /> Reading Plan Progress
          </h3>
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
                {formatFinish(planStats.projectedFinishDate)}
              </p>
              <p className="text-sm font-medium text-muted-foreground">Projected Finish</p>
            </div>
          </div>
        </section>
      )}

      {/* Canon Coverage (66-Book OT/NT Grid) */}
      <section className="mb-8 bg-card border border-border p-5 sm:p-6 rounded-2xl shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-primary" /> Canon Coverage
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Chapters covered across sermon notes and completed reading plan days (deduplicated).
            </p>
          </div>
          <div className="text-sm font-bold text-foreground">
            {canonCoverage.coveredChapters.toLocaleString()} /{' '}
            {canonCoverage.totalChapters.toLocaleString()} chapters ({canonCoverage.percent}%)
          </div>
        </div>

        <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
          <div
            className="h-full bg-primary rounded-full transition-all"
            style={{ width: `${canonCoverage.percent}%` }}
          />
        </div>

        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground mb-2">
              <span>Old Testament (39 books)</span>
              <span>
                {canonCoverage.otCovered} / {canonCoverage.otTotal} ch
              </span>
            </div>
            <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-10 xl:grid-cols-[repeat(13,minmax(0,1fr))] gap-1.5 sm:gap-2">
              {otBooks.map((b) => (
                <div
                  key={b.osis}
                  title={`${b.book}: ${b.coveredChapters}/${b.totalChapters} chapters (${b.percent}%)`}
                  className={`rounded-lg border px-2 py-2 text-center transition-colors ${coverageTileClasses(b.percent)}`}
                >
                  <div className="text-[11px] xl:text-xs font-bold truncate">{b.shortName}</div>
                  <div className="text-[10px] xl:text-[11px] opacity-80">
                    {b.coveredChapters}/{b.totalChapters}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground mb-2">
              <span>New Testament (27 books)</span>
              <span>
                {canonCoverage.ntCovered} / {canonCoverage.ntTotal} ch
              </span>
            </div>
            <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-9 xl:grid-cols-[repeat(14,minmax(0,1fr))] gap-1.5 sm:gap-2">
              {ntBooks.map((b) => (
                <div
                  key={b.osis}
                  title={`${b.book}: ${b.coveredChapters}/${b.totalChapters} chapters (${b.percent}%)`}
                  className={`rounded-lg border px-2 py-2 text-center transition-colors ${coverageTileClasses(b.percent)}`}
                >
                  <div className="text-[11px] xl:text-xs font-bold truncate">{b.shortName}</div>
                  <div className="text-[10px] xl:text-[11px] opacity-80">
                    {b.coveredChapters}/{b.totalChapters}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Existing Sermon Note Insights */}
      {stats && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
            <div className="bg-card border border-border p-5 rounded-2xl shadow-sm hover:shadow-md transition-shadow">
              <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center mb-4">
                <BookMarked className="w-5 h-5 text-primary" />
              </div>
              <p className="text-3xl font-bold text-foreground">{stats.totalNotes}</p>
              <p className="text-sm font-medium text-muted-foreground">Total Sermons</p>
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
              <p className="text-3xl font-bold text-foreground">
                {Math.round(stats.totalNotes / Math.max(1, stats.currentStreak || 1))}
              </p>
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
                          <span className="text-muted-foreground">{count} sermons</span>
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
                <BookMarked className="w-5 h-5 text-primary" /> Common Tags &amp; Books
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
            </div>
          </div>
        </>
      )}
      </div>
    </div>
  );
}

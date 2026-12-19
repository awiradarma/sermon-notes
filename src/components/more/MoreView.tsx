import {
  Compass,
  LineChart,
  Settings,
  Download,
  ChevronRight,
  LogIn,
} from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { useNotes, usePlanProgress } from '../../lib/hooks';
import { DEFAULT_PLAN_ID } from '../../lib/readingPlan';
import { exportUserDataJson } from '../../lib/exportData';

interface MoreViewProps {
  advancedViews: boolean;
  onNavigate: (tab: string) => void;
}

export function MoreView({ advancedViews, onNavigate }: MoreViewProps) {
  const { user } = useAuth();
  const { notes } = useNotes();
  const { progress } = usePlanProgress(DEFAULT_PLAN_ID);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto w-full bg-background">
      <div className="w-full max-w-2xl mx-auto px-4 py-6 md:px-8 md:py-8 pb-24 space-y-6">
        <div>
          <h2 className="text-3xl font-bold text-foreground tracking-tight">More</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Bible reference tools, preferences, and account options.
          </p>
        </div>

        <div className="bg-card border border-border rounded-2xl divide-y divide-border shadow-sm overflow-hidden">
          <button
            type="button"
            onClick={() => onNavigate('graph')}
            className="w-full flex items-center justify-between gap-4 p-4 sm:p-5 text-left hover:bg-muted/50 transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <Compass className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-base font-bold text-foreground">Explore</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {advancedViews
                    ? 'My Notes views (Canon, Series, Over time, Connections) & Bible datasets'
                    : 'Genealogy of Jesus, Timeline of Redemptive History, and Kings of Israel & Judah'}
                </p>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 text-muted-foreground shrink-0" />
          </button>

          {advancedViews && user && (
            <button
              type="button"
              onClick={() => onNavigate('insights')}
              className="w-full flex items-center justify-between gap-4 p-4 sm:p-5 text-left hover:bg-muted/50 transition-colors"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <LineChart className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-bold text-foreground">Insights</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Reading plan progress, sermon frequency, preachers, and tags
                  </p>
                </div>
              </div>
              <ChevronRight className="w-5 h-5 text-muted-foreground shrink-0" />
            </button>
          )}

          {advancedViews && user && (
            <button
              type="button"
              onClick={() => exportUserDataJson(notes, progress)}
              className="w-full flex items-center justify-between gap-4 p-4 sm:p-5 text-left hover:bg-muted/50 transition-colors"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <Download className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-bold text-foreground">Export Data (JSON)</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Download a backup of all your notes and reading plan progress
                  </p>
                </div>
              </div>
              <ChevronRight className="w-5 h-5 text-muted-foreground shrink-0" />
            </button>
          )}

          {user ? (
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="w-full flex items-center justify-between gap-4 p-4 sm:p-5 text-left hover:bg-muted/50 transition-colors"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-muted text-foreground flex items-center justify-center shrink-0">
                  <Settings className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-bold text-foreground">Settings</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Display name, reflection privacy, theme, Bible translation, and advanced views
                  </p>
                </div>
              </div>
              <ChevronRight className="w-5 h-5 text-muted-foreground shrink-0" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="w-full flex items-center justify-between gap-4 p-4 sm:p-5 text-left hover:bg-muted/50 transition-colors"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <LogIn className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-bold text-foreground">Sign In</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Sign in to take sermon notes, track readings, and manage settings
                  </p>
                </div>
              </div>
              <ChevronRight className="w-5 h-5 text-muted-foreground shrink-0" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

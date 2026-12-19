import { useState, useEffect } from 'react';
import { LogOut, Download, CalendarCheck, Check } from 'lucide-react';
import { auth } from '../../lib/firebase';
import { useAuth } from '../auth/AuthProvider';
import { useNotes, usePlanProgress } from '../../lib/hooks';
import { DEFAULT_PLAN_ID } from '../../lib/readingPlan';

interface SettingsViewProps {
  preferredBibleId: string;
  onSaveBiblePrefs: (bibleId: string) => void;
}

export function SettingsView({ preferredBibleId, onSaveBiblePrefs }: SettingsViewProps) {
  const { user } = useAuth();
  const { notes } = useNotes();
  const { progress, startDate, updateStartDate } = usePlanProgress(DEFAULT_PLAN_ID);

  const [draftStartDate, setDraftStartDate] = useState(startDate);
  const [savingStartDate, setSavingStartDate] = useState(false);
  const [savedStartDate, setSavedStartDate] = useState(false);

  useEffect(() => {
    setDraftStartDate(startDate);
  }, [startDate]);

  const handleSaveStartDate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draftStartDate)) return;
    setSavingStartDate(true);
    try {
      await updateStartDate(draftStartDate);
      setSavedStartDate(true);
      setTimeout(() => setSavedStartDate(false), 2500);
    } catch (err) {
      console.error('Failed to save plan start date:', err);
    } finally {
      setSavingStartDate(false);
    }
  };

  const handleExportData = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      appVersion: import.meta.env.VITE_APP_VERSION || '1.0.0',
      notes: notes.map((n) => ({
        ...n,
        sermonDate: n.sermonDate instanceof Date ? n.sermonDate.toISOString() : n.sermonDate,
        updatedAt: n.updatedAt instanceof Date ? n.updatedAt.toISOString() : n.updatedAt,
      })),
      planProgress: progress
        ? {
            ...progress,
            lastCompletedAt:
              progress.lastCompletedAt instanceof Date
                ? progress.lastCompletedAt.toISOString()
                : progress.lastCompletedAt ?? null,
            updatedAt:
              progress.updatedAt instanceof Date
                ? progress.updatedAt.toISOString()
                : progress.updatedAt,
          }
        : null,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sanctuary-notes-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto w-full bg-background">
      <div className="w-full max-w-2xl mx-auto px-4 py-6 md:px-8 md:py-8 pb-24">
      <h2 className="text-3xl font-bold mb-6 text-foreground tracking-tight">Settings</h2>

      <div className="bg-card border border-border rounded-2xl p-6 shadow-sm space-y-6">
        <div>
          <h3 className="text-lg font-semibold mb-4 text-foreground border-b border-border pb-2">
            Account
          </h3>
          <div className="flex justify-between items-center">
            <p className="text-muted-foreground text-sm">
              Valid profile: <br />
              <span className="text-foreground font-medium text-base">{user?.email}</span>
            </p>
            <p className="text-muted-foreground text-sm text-right">
              App Version: <br />
              <span className="text-foreground font-medium text-base">
                v{import.meta.env.VITE_APP_VERSION || '1.0.0'}
              </span>
            </p>
          </div>
        </div>

        {/* Reading Plan Start Date */}
        <form onSubmit={handleSaveStartDate} className="pt-4 border-t border-border space-y-3">
          <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <CalendarCheck className="w-4 h-4 text-primary" /> Two-Year Reading Plan
          </h4>
          <div>
            <label
              htmlFor="plan-start-date"
              className="block text-sm font-medium text-foreground mb-1"
            >
              Plan Start Date
            </label>
            <div className="flex gap-2">
              <input
                id="plan-start-date"
                type="date"
                value={draftStartDate}
                onChange={(e) => setDraftStartDate(e.target.value)}
                className="flex-1 bg-background border border-input rounded-lg px-3 py-2 text-sm focus:ring-primary focus:border-primary outline-none"
                required
              />
              <button
                type="submit"
                disabled={savingStartDate || draftStartDate === startDate}
                className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
              >
                {savedStartDate ? (
                  <>
                    <Check className="w-4 h-4" /> Saved
                  </>
                ) : (
                  'Save'
                )}
              </button>
            </div>
            <p className="text-xs text-muted-foreground mt-1.5">
              Defaults to Jan 1, 2027. Adjust if you started early or joined later.
            </p>
          </div>
        </form>

        {/* Bible API Integration */}
        <div className="pt-4 border-t border-border">
          <h4 className="text-sm font-semibold mb-2 text-foreground">Bible API Integration</h4>
          <p className="text-xs text-muted-foreground mb-3">
            Bible passages are auto-populated using <code>api.bible</code>.
          </p>

          <div className="mt-3">
            <label
              htmlFor="preferred-bible-select"
              className="block text-sm font-medium text-foreground mb-1"
            >
              Preferred Translation
            </label>
            <select
              id="preferred-bible-select"
              value={preferredBibleId}
              onChange={(e) => onSaveBiblePrefs(e.target.value)}
              className="w-full bg-background border border-input rounded-lg px-3 py-2 text-sm focus:ring-primary focus:border-primary outline-none"
            >
              <option value="9879dbb7cfe39e4d-01">WEB (World English Bible)</option>
              <option value="06125adad2d5898a-01">ASV (American Standard Version)</option>
              <option value="de4e12af7f28f599-01">KJV (King James Version)</option>
            </select>
            <p className="text-xs text-muted-foreground mt-2">
              Any existing generated notes will keep their original translation.
            </p>
          </div>
        </div>

        {/* Data Export */}
        <div className="pt-4 border-t border-border space-y-2">
          <h4 className="text-sm font-semibold text-foreground">Data Backup</h4>
          <p className="text-xs text-muted-foreground">
            Download all your notes and reading plan progress as a JSON file.
          </p>
          <button
            type="button"
            onClick={handleExportData}
            className="flex w-full justify-center items-center gap-2 text-foreground font-medium p-2.5 bg-muted/60 hover:bg-muted rounded-xl transition-colors border border-border text-sm"
          >
            <Download className="w-4 h-4" /> Export Data (JSON)
          </button>
        </div>

        <button
          type="button"
          onClick={() => auth.signOut()}
          className="flex w-full justify-center items-center gap-2 text-muted-foreground font-medium p-3 hover:bg-destructive/10 hover:text-destructive rounded-xl transition-colors border border-border"
        >
          <LogOut className="w-5 h-5" /> Sign Out from Sanctuary
        </button>
      </div>
      </div>
    </div>
  );
}

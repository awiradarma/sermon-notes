import { useState, useEffect } from 'react';
import {
  LogOut,
  Download,
  CalendarCheck,
  Check,
  User as UserIcon,
  Lock,
  Globe,
  Sun,
  Moon,
  Monitor,
  SlidersHorizontal,
  CloudOff,
  HelpCircle,
} from 'lucide-react';
import { sendEmailVerification } from 'firebase/auth';
import { auth, signOutAndClearLocalData } from '../../lib/firebase';
import { formatResendVerificationError } from '../../lib/authErrors';
import { useAuth } from '../auth/AuthProvider';
import { useNotes, usePlanProgress, useUserProfile } from '../../lib/hooks';
import { DEFAULT_PLAN_ID } from '../../lib/readingPlan';
import { exportUserDataJson } from '../../lib/exportData';
import { useTheme, type Theme } from '../theme-provider';
import { setManualReconnect, useFirestoreNetworkState } from '../../lib/firestoreNetwork';
import { BIBLE_VERSIONS, normalizeBibleVersion } from '../../lib/bibleApi';

interface SettingsViewProps {
  preferredBibleId: string;
  onSaveBiblePrefs: (bibleId: string) => void;
}

export function SettingsView({ preferredBibleId, onSaveBiblePrefs }: SettingsViewProps) {
  const { user, emailVerified: ctxEmailVerified, refreshUser } = useAuth();
  const { notes, updateNote } = useNotes();
  const { progress, startDate, updateStartDate } = usePlanProgress(DEFAULT_PLAN_ID);
  const {
    displayName,
    advancedViews,
    defaultReflectionPublic,
    updateUserProfile,
  } = useUserProfile();
  const { theme, setTheme } = useTheme();
  const { manualReconnect } = useFirestoreNetworkState();

  const [draftDisplayName, setDraftDisplayName] = useState(displayName);
  const [savingName, setSavingName] = useState(false);
  const [savedName, setSavedName] = useState(false);

  const [draftStartDate, setDraftStartDate] = useState(startDate);
  const [savingStartDate, setSavingStartDate] = useState(false);
  const [savedStartDate, setSavedStartDate] = useState(false);
  const [sendingVerification, setSendingVerification] = useState(false);
  const [verificationSent, setVerificationSent] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [verificationCheckMsg, setVerificationCheckMsg] = useState<string | null>(null);
  const [verifiedConfirmed, setVerifiedConfirmed] = useState(false);
  const [reloadingAuth, setReloadingAuth] = useState(false);
  const isEmailUnverified =
    !verifiedConfirmed &&
    (typeof ctxEmailVerified === 'boolean'
      ? !ctxEmailVerified && user?.emailVerified === false
      : user?.emailVerified === false);

  useEffect(() => {
    setDraftDisplayName(displayName);
  }, [displayName]);

  useEffect(() => {
    setDraftStartDate(startDate);
  }, [startDate]);

  const handleSaveDisplayName = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftDisplayName.trim();
    if (!trimmed) return;
    setSavingName(true);
    try {
      await updateUserProfile({ displayName: trimmed });
      // Backfill authorName on existing published (and owned) notes so Community cards immediately update
      if (updateNote) {
        const notesToBackfill = notes.filter(
          (n) => n.docId && (n.isPublic || !n.authorName) && n.authorName !== trimmed,
        );
        await Promise.allSettled(
          notesToBackfill.map((n) => updateNote(n.docId!, { authorName: trimmed })),
        );
      }
      setSavedName(true);
      setTimeout(() => setSavedName(false), 2500);
    } catch (err) {
      console.error('Failed to save display name:', err);
    } finally {
      setSavingName(false);
    }
  };

  const handleSetReflectionPrivacy = async (isPublicDefault: boolean) => {
    try {
      await updateUserProfile({ defaultReflectionPublic: isPublicDefault });
    } catch (err) {
      console.error('Failed to update reflection privacy:', err);
    }
  };

  const handleThemeChange = (next: Theme) => {
    setTheme(next);
    const pref = next === 'system' ? 'auto' : next;
    updateUserProfile({ themePreference: pref }).catch(console.error);
  };

  const handleToggleAdvancedViews = async () => {
    try {
      await updateUserProfile({ advancedViews: !advancedViews });
    } catch (err) {
      console.error('Failed to update advanced views preference:', err);
    }
  };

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

  return (
    <div className="flex-1 min-h-0 overflow-y-auto w-full bg-background">
      <div className="w-full max-w-2xl mx-auto px-4 py-6 md:px-8 md:py-8 pb-24">
        <h2 className="text-3xl font-bold mb-6 text-foreground tracking-tight">Settings</h2>

        <div className="bg-card border border-border rounded-2xl p-6 shadow-sm space-y-6">
          {/* Account */}
          <div>
            <h3 className="text-lg font-semibold mb-4 text-foreground border-b border-border pb-2">
              Account
            </h3>
            <div className="flex justify-between items-center gap-4">
              <p className="text-muted-foreground text-sm min-w-0 truncate">
                Signed in as: <br />
                <span className="text-foreground font-medium text-base">{user?.email}</span>
              </p>
              <p className="text-muted-foreground text-sm text-right shrink-0">
                App Version: <br />
                <span className="text-foreground font-medium text-base">
                  v{import.meta.env.VITE_APP_VERSION || '1.0.0'}
                </span>
              </p>
            </div>
          </div>

          {/* Display Name */}
          <form onSubmit={handleSaveDisplayName} className="pt-4 border-t border-border space-y-2.5">
            <label
              htmlFor="settings-display-name"
              className="text-sm font-semibold text-foreground flex items-center gap-2"
            >
              <UserIcon className="w-4 h-4 text-primary" /> Display Name
            </label>
            <div className="flex gap-2">
              <input
                id="settings-display-name"
                type="text"
                value={draftDisplayName}
                onChange={(e) => setDraftDisplayName(e.target.value)}
                placeholder="Your name"
                className="flex-1 bg-background border border-input rounded-lg px-3 py-2 text-sm focus:ring-primary focus:border-primary outline-none"
                required
              />
              <button
                type="submit"
                disabled={savingName || draftDisplayName.trim() === displayName}
                className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
              >
                {savedName ? (
                  <>
                    <Check className="w-4 h-4" /> Saved
                  </>
                ) : (
                  'Save'
                )}
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              Shown as the author name on reflections and notes you share to Community.
            </p>
          </form>

          {/* Reflection Privacy Default */}
          <div className="pt-4 border-t border-border space-y-2.5">
            <h4 className="text-sm font-semibold text-foreground">Default Reflection Privacy</h4>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Default reflection privacy">
              <button
                type="button"
                onClick={() => handleSetReflectionPrivacy(false)}
                aria-pressed={!defaultReflectionPublic}
                className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-sm font-semibold transition-colors ${
                  !defaultReflectionPublic
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-background text-foreground border-border hover:bg-muted'
                }`}
              >
                <Lock className="w-4 h-4" /> Private
              </button>
              <button
                type="button"
                onClick={() => handleSetReflectionPrivacy(true)}
                aria-pressed={defaultReflectionPublic}
                className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-sm font-semibold transition-colors ${
                  defaultReflectionPublic
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-background text-foreground border-border hover:bg-muted'
                }`}
              >
                <Globe className="w-4 h-4" /> Public
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              New reading-plan reflections start {defaultReflectionPublic ? 'shared with group' : 'private (recommended)'}. You can change sharing on any note individually.
            </p>
            {verifiedConfirmed && (
              <div
                role="status"
                data-testid="email-verified-confirmation"
                className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs font-medium text-emerald-800 dark:text-emerald-300 flex items-center gap-2"
              >
                <Check className="w-4 h-4 shrink-0" />
                <span>Email verified! You&apos;re all set for account recovery.</span>
              </div>
            )}
            {isEmailUnverified && user && (
              <div
                role="status"
                data-testid="email-verification-banner"
                className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300 space-y-2"
              >
                <p>
                  Verify your email so you can recover your account if you forget your password.
                  Check your spam/junk folder if you don&apos;t see it.
                </p>
                {verificationCheckMsg && (
                  <p
                    role="status"
                    data-testid="verification-check-feedback"
                    className="font-medium text-amber-900 dark:text-amber-200"
                  >
                    {verificationCheckMsg}
                  </p>
                )}
                {verificationError && (
                  <p role="alert" className="text-destructive font-medium">
                    {verificationError}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={sendingVerification || reloadingAuth}
                    onClick={async () => {
                      setSendingVerification(true);
                      setVerificationError(null);
                      setVerificationCheckMsg(null);
                      setVerificationSent(false);
                      try {
                        await sendEmailVerification(user);
                        setVerificationSent(true);
                      } catch (err) {
                        setVerificationError(formatResendVerificationError(err));
                      } finally {
                        setSendingVerification(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold hover:bg-amber-700 disabled:opacity-60"
                  >
                    {sendingVerification
                      ? 'Sending...'
                      : verificationSent
                        ? 'Verification email sent'
                        : 'Resend verification email'}
                  </button>
                  <button
                    type="button"
                    disabled={reloadingAuth || sendingVerification}
                    onClick={async () => {
                      setReloadingAuth(true);
                      setVerificationError(null);
                      setVerificationCheckMsg(null);
                      try {
                        let isNowVerified = false;
                        if (typeof refreshUser === 'function') {
                          isNowVerified = await refreshUser();
                        } else {
                          const target = auth?.currentUser ?? user;
                          if (typeof target?.reload === 'function') {
                            await target.reload();
                          }
                          isNowVerified = (auth?.currentUser ?? target)?.emailVerified === true;
                        }
                        if (isNowVerified) {
                          setVerifiedConfirmed(true);
                        } else {
                          setVerificationCheckMsg(
                            'Still not verified yet — check inbox/spam, or resend.',
                          );
                        }
                      } catch {
                        setVerificationError(
                          'Could not check verification status right now. Please try again.',
                        );
                      } finally {
                        setReloadingAuth(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg border border-amber-600/40 font-semibold hover:bg-amber-500/10 disabled:opacity-60"
                  >
                    {reloadingAuth ? 'Checking...' : "I've verified"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Theme Control */}
          <div className="pt-4 border-t border-border space-y-2.5">
            <h4 className="text-sm font-semibold text-foreground">Appearance</h4>
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Theme preference">
              {(
                [
                  { id: 'light', label: 'Light', icon: Sun },
                  { id: 'dark', label: 'Dark', icon: Moon },
                  { id: 'system', label: 'System', icon: Monitor },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleThemeChange(id)}
                  aria-pressed={theme === id}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-sm font-semibold transition-colors ${
                    theme === id
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background text-foreground border-border hover:bg-muted'
                  }`}
                >
                  <Icon className="w-4 h-4" /> {label}
                </button>
              ))}
            </div>
          </div>

          {/* Advanced Views Toggle (Phase A/B B1) */}
          <div className="pt-4 border-t border-border">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-primary" /> Advanced views
                </h4>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Show My Notes visualizations (Canon, Series, Over time, Connections), Insights, bulk note actions, Plan Path overlay, and quick export in More.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={advancedViews}
                aria-label="Advanced views"
                onClick={handleToggleAdvancedViews}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 ${
                  advancedViews ? 'bg-primary' : 'bg-muted-foreground/30'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background shadow ring-0 transition duration-200 ${
                    advancedViews ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Manual Reconnect Toggle (offline battery control) */}
          <div className="pt-4 border-t border-border flex items-start justify-between gap-4">
            <div className="space-y-1">
              <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <CloudOff className="w-4 h-4 text-primary" /> Manual reconnect
              </h4>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Syncs automatically once when you open the app online. If you go offline during a session, syncing stays paused to save battery until you tap &ldquo;Sync now&rdquo; in the header.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={manualReconnect}
              aria-label="Manual reconnect"
              onClick={() => setManualReconnect(!manualReconnect)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 ${manualReconnect ? 'bg-primary' : 'bg-muted-foreground/30'}`}
            >
              <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background shadow ring-0 transition duration-200 ${manualReconnect ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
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

          {/* Bible Translation */}
          <div className="pt-4 border-t border-border">
            <h4 className="text-sm font-semibold mb-2 text-foreground">Bible Translation</h4>
            <p className="text-xs text-muted-foreground mb-3">
              ESV is the default translation for our church group. You can switch to another translation anytime.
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
                value={normalizeBibleVersion(preferredBibleId)}
                onChange={(e) => onSaveBiblePrefs(e.target.value)}
                className="w-full bg-background border border-input rounded-lg px-3 py-2 text-sm focus:ring-primary focus:border-primary outline-none"
              >
                {BIBLE_VERSIONS.map((v) => (
                  <option key={v.code} value={v.code}>
                    {v.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground mt-2">
                Your preferred translation applies across Today, Notes, Community, and Explore.
              </p>
            </div>
          </div>

          {/* Data Export (always available in Settings in both simple & advanced mode) */}
          <div className="pt-4 border-t border-border space-y-2">
            <h4 className="text-sm font-semibold text-foreground">Data Backup</h4>
            <p className="text-xs text-muted-foreground">
              Download all your notes and reading plan progress as a JSON file.
            </p>
            <button
              type="button"
              onClick={() => exportUserDataJson(notes, progress)}
              className="flex w-full justify-center items-center gap-2 text-foreground font-medium p-2.5 bg-muted/60 hover:bg-muted rounded-xl transition-colors border border-border text-sm"
            >
              <Download className="w-4 h-4" /> Export Data (JSON)
            </button>
          </div>

          {/* Help / About */}
          <div className="pt-4 border-t border-border flex items-start gap-2.5 text-xs text-muted-foreground">
            <HelpCircle className="w-4 h-4 text-primary shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong className="text-foreground">About SanctuaryNotes</strong> (v
              {import.meta.env.VITE_APP_VERSION || '1.0.0'}): Built for Sunday sermon notes and our
              church&apos;s Two-Year Bible Reading Plan. Notes stay private unless you choose to
              share them. Need help? Ask your group leader anytime.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              void signOutAndClearLocalData();
            }}
            className="flex w-full justify-center items-center gap-2 text-muted-foreground font-medium p-3 hover:bg-destructive/10 hover:text-destructive rounded-xl transition-colors border border-border"
          >
            <LogOut className="w-5 h-5" /> Sign Out from Sanctuary
          </button>
        </div>
      </div>
    </div>
  );
}
